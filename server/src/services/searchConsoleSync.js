import { config } from '../config.js';
import { bulkInsert } from '../db/bulk.js';
import { query, withTransaction } from '../db/pool.js';
import { afterSync } from './alertService.js';
import { GSC_BASE, googleApi } from './googleService.js';

const ROW_LIMIT = 25_000;
const MAX_PAGES = 20; // boyut başına en fazla 500k satır
// Büyük sitelerde kelime × ülke verisi 1M satıra ulaşır; silme/yazma 30 sn varsayılan sınırı aşar
const SYNC_STATEMENT_TIMEOUT_MS = 15 * 60_000;

const isoDate = (d) => d.toISOString().slice(0, 10);
const addDays = (d, n) => new Date(d.getTime() + n * 86_400_000);

async function fetchAll(userId, property, body, maxPages = MAX_PAGES) {
  const url = `${GSC_BASE}/sites/${encodeURIComponent(property)}/searchAnalytics/query`;
  const rows = [];
  for (let page = 0; page < maxPages; page++) {
    const data = await googleApi(userId, url, {
      method: 'POST',
      body: { ...body, rowLimit: ROW_LIMIT, startRow: page * ROW_LIMIT, dataState: 'all' },
    });
    const batch = data.rows || [];
    rows.push(...batch);
    if (batch.length < ROW_LIMIT) break;
  }
  return rows;
}

const metrics = (r) => [Math.round(r.clicks), Math.round(r.impressions), Number(r.position.toFixed(2))];

/** Adımın süresini loglar; hata olursa mesajın başına adım adını ekler (sync_error'da hangi sorgunun takıldığı görünsün). */
async function step(label, fn) {
  const t0 = Date.now();
  try {
    const result = await fn();
    console.log(`[sync] ${label}: ${Date.now() - t0} ms`);
    return result;
  } catch (err) {
    console.error(`[sync] ${label} başarısız (${Date.now() - t0} ms): ${err.message}`);
    err.message = `${label}: ${err.message}`;
    err.syncStep = label;
    throw err;
  }
}

const DIMENSION_TABLES = [
  { dim: 'query', table: 'gsc_query_daily', col: 'query' },
  { dim: 'page', table: 'gsc_page_daily', col: 'page' },
  { dim: 'country', table: 'gsc_country_daily', col: 'country' },
  { dim: 'device', table: 'gsc_device_daily', col: 'device' },
];

/**
 * Artımlı senkron: pencere (GSC_SYNC_DAYS) zaten doluysa yalnızca son günler yeniden çekilir ve yazılır.
 * Her senkronda 90 günün tamamını silip yazmak büyük sitelerde yüz binlerce satır demekti: sorgu zaman aşımı,
 * ölü satır şişmesi ve veritabanı boyut sınırı. GSC verisi ~3 günde kesinleştiği için son günler her seferinde yenilenir.
 */
const REFRESH_DAYS = 5;

async function syncWindow(domainId, startDate) {
  const { rows: [have] } = await query(
    'SELECT min(date)::text AS first, max(date)::text AS last FROM gsc_daily WHERE domain_id = $1',
    [domainId],
  );
  // Pencerenin başı eksikse (ilk senkron, GSC_SYNC_DAYS artırıldı) tamamı çekilir
  if (!have?.last || have.first > isoDate(addDays(new Date(`${startDate}T00:00:00Z`), 3))) return startDate;
  const from = isoDate(addDays(new Date(`${have.last}T00:00:00Z`), -REFRESH_DAYS));
  return from > startDate ? from : startDate;
}

export async function syncDomain(domainId, userId) {
  const { rows } = await step('mülk okuma', () => query('SELECT gsc_property FROM domains WHERE id = $1 AND user_id = $2', [domainId, userId]));
  const property = rows[0]?.gsc_property;
  if (!property) throw new Error('Search Console mülkü seçilmemiş');

  const end = addDays(new Date(), -1);
  const startDate = isoDate(addDays(end, -(config.gscSyncDays - 1)));
  const endDate = isoDate(end);
  const qpStart = isoDate(addDays(end, -27));
  const fetchStart = await syncWindow(domainId, startDate);

  // Google kotası için sıralı çekiyoruz
  const range = { startDate: fetchStart, endDate };
  const daily = await fetchAll(userId, property, { ...range, dimensions: ['date'] });
  const byDim = {};
  for (const { dim } of DIMENSION_TABLES) {
    byDim[dim] = await fetchAll(userId, property, { ...range, dimensions: ['date', dim] });
  }
  const queryPage = await fetchAll(userId, property, { startDate: qpStart, endDate, dimensions: ['query', 'page'] });
  // Lokasyon bazlı sıralamalar: günlük kelime × ülke (en büyük boyut; 1M satıra kadar)
  const queryCountry = await step('Google kelime×ülke çekme', () =>
    fetchAll(userId, property, { ...range, dimensions: ['date', 'query', 'country'] }, 40));

  // Yenilenen günler + pencereden çıkan eski günler silinir (saklama süresi GSC_SYNC_DAYS)
  const clearDaily = (client, table) =>
    client.query(`DELETE FROM ${table} WHERE domain_id = $1 AND (date < $2 OR date >= $3)`, [domainId, startDate, fetchStart]);

  await withTransaction(async (client) => {
    console.log(`[sync] ${property}: ${fetchStart} sonrası yenileniyor, satırlar: günlük ${daily.length}, ` +
      `${DIMENSION_TABLES.map(({ dim }) => `${dim} ${byDim[dim].length}`).join(', ')}, kelime×sayfa ${queryPage.length}, kelime×ülke ${queryCountry.length}`);
    await step('gsc_daily silme', () => clearDaily(client, 'gsc_daily'));
    await step('gsc_daily ekleme', () => bulkInsert(
      client,
      'gsc_daily',
      ['domain_id', 'date', 'clicks', 'impressions', 'position'],
      ['uuid', 'date', 'int', 'int', 'real'],
      daily.map((r) => [domainId, r.keys[0], ...metrics(r)]),
    ));

    for (const { dim, table, col } of DIMENSION_TABLES) {
      await step(`${table} silme`, () => clearDaily(client, table));
      await step(`${table} ekleme`, () => bulkInsert(
        client,
        table,
        ['domain_id', 'date', col, 'clicks', 'impressions', 'position'],
        ['uuid', 'date', 'text', 'int', 'int', 'real'],
        byDim[dim].map((r) => [domainId, r.keys[0], dim === 'country' ? r.keys[1].toUpperCase() : r.keys[1], ...metrics(r)]),
      ));
    }

    await step('gsc_query_page silme', () => client.query('DELETE FROM gsc_query_page WHERE domain_id = $1', [domainId]));
    await step('gsc_query_page ekleme', () => bulkInsert(
      client,
      'gsc_query_page',
      ['domain_id', 'query', 'page', 'clicks', 'impressions', 'position'],
      ['uuid', 'text', 'text', 'int', 'int', 'real'],
      queryPage.map((r) => [domainId, r.keys[0], r.keys[1], ...metrics(r)]),
    ));

    await step('gsc_query_country_daily silme', () => clearDaily(client, 'gsc_query_country_daily'));
    await step('gsc_query_country_daily ekleme', () => bulkInsert(
      client,
      'gsc_query_country_daily',
      ['domain_id', 'date', 'query', 'country', 'clicks', 'impressions', 'position'],
      ['uuid', 'date', 'text', 'text', 'int', 'int', 'real'],
      queryCountry.map((r) => [domainId, r.keys[0], r.keys[1], r.keys[2].toUpperCase(), ...metrics(r)]),
    ));

    // Sıralamalar sekmesi için son 28 gün / önceki 28 gün özeti (verideki son güne göre; GSC 2-3 gün gecikmeli).
    // Artımlı senkronda bellekte yalnızca son günler var: özet 56 günlük pencereyi tutan tablodan çıkarılmalı.
    // Tek geçişte FILTER ile toplanır: aynı işlemde yeni yazılan satırlar için planlayıcı istatistiği olmadığından
    // cur/prev JOIN'i iç içe döngüye düşüp yüz binlerce satırda dakikalarca takılıyordu.
    await step('gsc_query_country silme', () => client.query('DELETE FROM gsc_query_country WHERE domain_id = $1', [domainId]));
    await step('gsc_query_country özet', () => client.query(
      `WITH b AS (SELECT max(date) AS e FROM gsc_query_country_daily WHERE domain_id = $1),
       agg AS (
         SELECT query, country,
                SUM(clicks) FILTER (WHERE date > b.e - 28)::int AS clicks,
                SUM(impressions) FILTER (WHERE date > b.e - 28)::int AS impressions,
                SUM(position * impressions) FILTER (WHERE date > b.e - 28)
                  / NULLIF(SUM(impressions) FILTER (WHERE date > b.e - 28), 0) AS position,
                SUM(clicks) FILTER (WHERE date <= b.e - 28)::int AS prev_clicks,
                SUM(impressions) FILTER (WHERE date <= b.e - 28)::int AS prev_impressions,
                SUM(position * impressions) FILTER (WHERE date <= b.e - 28)
                  / NULLIF(SUM(impressions) FILTER (WHERE date <= b.e - 28), 0) AS prev_position,
                bool_or(date > b.e - 28) AS in_cur
           FROM gsc_query_country_daily, b WHERE domain_id = $1 AND date > b.e - 56 GROUP BY query, country
       )
       INSERT INTO gsc_query_country (domain_id, query, country, clicks, impressions, position, prev_clicks, prev_impressions, prev_position)
       SELECT $1, query, country, clicks, impressions, COALESCE(position, 0), prev_clicks, prev_impressions, prev_position
         FROM agg WHERE in_cur`,
      [domainId],
    ));

    await step('domains durum güncelleme', () => client.query(
      "UPDATE domains SET sync_status = 'idle', sync_error = NULL, last_synced_at = now() WHERE id = $1",
      [domainId],
    ));
  }, { statementTimeoutMs: SYNC_STATEMENT_TIMEOUT_MS });
}

/**
 * İçerik erimesi için aylık sayfa performansı: Search Console'un sakladığı 16 aya kadar takvim ayları.
 * Eksik aylar ve son iki ay (tamamlanmamış olabilir) her senkronda yenilenir; günlük tablolar 90 günle sınırlı olduğu için ayrı tutulur.
 */
const MONTHS = 16;
export async function syncPageMonthly(domainId, userId) {
  const { rows } = await query('SELECT gsc_property FROM domains WHERE id = $1 AND user_id = $2', [domainId, userId]);
  const property = rows[0]?.gsc_property;
  if (!property) return;
  const end = addDays(new Date(), -1);
  const { rows: have } = await query('SELECT DISTINCT month::text AS m FROM gsc_page_monthly WHERE domain_id = $1', [domainId]);
  const existing = new Set(have.map((r) => r.m));
  for (let i = 0; i < MONTHS; i++) {
    const first = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - i, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
    const month = isoDate(first);
    if (i >= 2 && existing.has(month)) continue;
    const data = await fetchAll(userId, property, { startDate: month, endDate: isoDate(last < end ? last : end), dimensions: ['page'] }, 4);
    await withTransaction(async (client) => {
      await client.query('DELETE FROM gsc_page_monthly WHERE domain_id = $1 AND month = $2', [domainId, month]);
      await bulkInsert(
        client,
        'gsc_page_monthly',
        ['domain_id', 'month', 'page', 'clicks', 'impressions', 'position'],
        ['uuid', 'date', 'text', 'int', 'int', 'real'],
        data.map((r) => [domainId, month, r.keys[0], ...metrics(r)]),
      );
    }, { statementTimeoutMs: SYNC_STATEMENT_TIMEOUT_MS });
  }
}

export async function runSync(domainId, userId) {
  try {
    await query('UPDATE domains SET sync_attempted_at = now() WHERE id = $1', [domainId]);
    await syncDomain(domainId, userId);
    // Aylık geçmiş ana senkronu bozmasın (kota/zaman aşımı durumunda bir sonraki senkronda tamamlanır)
    await syncPageMonthly(domainId, userId).catch((err) => console.warn('[sync] aylık sayfa verisi', err.message));
    await afterSync(domainId);
  } catch (err) {
    // Adım dışında kalan hatalar da etiketlensin; etiketsiz mesaj görülürse sunucuda eski kod çalışıyordur
    if (!err.syncStep) console.error('[sync] adım dışı hata', err.stack);
    const message = err.syncStep ? err.message : `adım dışı: ${err.message}`;
    await query("UPDATE domains SET sync_status = 'failed', sync_error = $2 WHERE id = $1", [domainId, message.slice(0, 500)]);
    throw err;
  }
}
