import { config } from '../config.js';
import { bulkInsert } from '../db/bulk.js';
import { query, withTransaction } from '../db/pool.js';
import { addDays, fetchAll, isoDate, SYNC_STATEMENT_TIMEOUT_MS } from './gscFetch.js';

/**
 * Google'ın yapay zekâ özelliklerindeki performans (AI Overviews, AI Mode vb.): Search Console API'sinde
 * scope = generativeAi. Bu kapsamda pozisyon dönmez; sorgu kırılımı da yoktur.
 * https://developers.google.com/webmaster-tools/v1/searchanalytics/query
 */
export const AI_DATA_START = '2026-05-18'; // Google bundan öncesini sunmuyor
export const AI_SEARCH_TYPES = ['web', 'webMultimodal', 'discover'];
const REFRESH_DAYS = 7; // son günler kesinleşene kadar yeniden çekilir

// Keşfet raporunda cihaz kırılımı yok
const dimensionsFor = (type) => ['page', 'country', ...(type === 'discover' ? [] : ['device'])];
const later = (a, b) => (a > b ? a : b);

/** Sayfa/ülke/cihaz satırlarının saklandığı ilk gün (GSC_SYNC_DAYS); günlük toplamlar baştan beri tutulur. */
export const breakdownStart = () => later(AI_DATA_START, isoDate(addDays(new Date(), -config.gscSyncDays)));

async function syncType(domainId, userId, property, type, from, endDate) {
  const body = { type, scope: 'generativeAi', endDate };
  const keepFrom = breakdownStart();
  const dimFrom = later(from, keepFrom);

  const rows = (await fetchAll(userId, property, { ...body, startDate: from, dimensions: ['date'] }))
    .map((r) => [domainId, 'total', type, r.keys[0], '', Math.round(r.clicks), Math.round(r.impressions)]);
  // Toplamı boş olan aramada kırılım da boştur: gereksiz istek atılmaz
  if (rows.length) {
    for (const dim of dimensionsFor(type)) {
      const data = await fetchAll(userId, property, { ...body, startDate: dimFrom, dimensions: ['date', dim] });
      for (const r of data) {
        const key = dim === 'country' ? r.keys[1].toUpperCase() : r.keys[1];
        rows.push([domainId, dim, type, r.keys[0], key, Math.round(r.clicks), Math.round(r.impressions)]);
      }
    }
  }

  await withTransaction(async (client) => {
    await client.query(
      `DELETE FROM gsc_ai_daily WHERE domain_id = $1 AND search_type = $2
          AND (date >= $3 OR (dimension <> 'total' AND date < $4))`,
      [domainId, type, from, keepFrom],
    );
    await bulkInsert(
      client,
      'gsc_ai_daily',
      ['domain_id', 'dimension', 'search_type', 'date', 'key', 'clicks', 'impressions'],
      ['uuid', 'text', 'text', 'date', 'text', 'int', 'int'],
      rows,
    );
  }, { statementTimeoutMs: SYNC_STATEMENT_TIMEOUT_MS });
}

/**
 * Bir arama türü hata verirse diğerleri yine yazılır. Hata ekranda gösterilir; gsc_ai_synced_at yalnızca
 * tümü başarılıysa ilerler, böylece sonraki senkron eksik günleri de çeker.
 */
export async function syncGoogleAi(domainId, userId) {
  const { rows: [d] } = await query('SELECT gsc_property, gsc_ai_synced_at FROM domains WHERE id = $1 AND user_id = $2', [domainId, userId]);
  if (!d?.gsc_property) return;
  const endDate = isoDate(addDays(new Date(), -1));
  const from = d.gsc_ai_synced_at ? later(AI_DATA_START, isoDate(addDays(d.gsc_ai_synced_at, -REFRESH_DAYS))) : AI_DATA_START;

  const errors = [];
  for (const type of AI_SEARCH_TYPES) {
    try {
      await syncType(domainId, userId, d.gsc_property, type, from, endDate);
    } catch (err) {
      console.warn(`[sync] Google yapay zekâ verisi (${type})`, err.message);
      errors.push(`${type}: ${err.message}`);
    }
  }
  await query(
    'UPDATE domains SET gsc_ai_error = $2::text, gsc_ai_synced_at = CASE WHEN $2::text IS NULL THEN now() ELSE gsc_ai_synced_at END WHERE id = $1',
    [domainId, errors.length ? errors.join(' · ').slice(0, 500) : null],
  );
}
