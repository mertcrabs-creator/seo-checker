import { query } from '../../db/pool.js';
import { normalizeUrl } from '../audit/pageAnalyzer.js';
import { getScreenshots } from './screenshotService.js';

/**
 * Aylık müşteri raporu: seçilen takvim ayı bir önceki ay ve geçen yılın aynı ayıyla karşılaştırılır.
 * Günlük tablolar (GSC_SYNC_DAYS, varsayılan 90 gün) iki ayı da kapsıyorsa kesin değerler; aksi halde
 * 16 aylık gsc_page_monthly tablosundan sayfa bazlı toplamlar kullanılır (sorgu/cihaz/ülke bölümleri o zaman yok).
 * Tıklaması düşen sayfalar için neden kural tabanlı tahmin edilir ve somut aksiyonlar üretilir.
 */

const LOSER_LIMIT = 8;
const LIST_LIMIT = 10;
const MIN_DELTA = 3; // aylık; altı istatistiksel gürültü
const TARGET_CTR = 0.15; // ~3. sıra tıklama oranı

const iso = (d) => d.toISOString().slice(0, 10);
const ymShift = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  return iso(new Date(Date.UTC(y, m - 1 + n, 1))).slice(0, 7);
};
const first = (ym) => `${ym}-01`;
const last = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return iso(new Date(Date.UTC(y, m, 0)));
};
const pageKey = (u) => {
  const n = normalizeUrl(u);
  return n ? n.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '') : u;
};
const rel = (cur, prev) => (prev ? (cur - prev) / prev : null);
const ctrOf = (c, i) => (i ? c / i : null);
const r1 = (v) => (v === null || v === undefined || Number.isNaN(v) ? null : Math.round(v * 10) / 10);
const pctText = (v) => `%${Math.abs(Math.round(v * 1000) / 10).toLocaleString('tr-TR')}`;
const MONTH_NAMES = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const monthLabel = (ym) => `${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const shortPath = (url) => {
  try {
    const u = new URL(url);
    return decodeURI(u.pathname + u.search) || '/';
  } catch {
    return url;
  }
};

function metricRow(r) {
  const clicks = Number(r.clicks) || 0;
  const impressions = Number(r.impressions) || 0;
  const prevClicks = Number(r.prev_clicks) || 0;
  const prevImpressions = Number(r.prev_impressions) || 0;
  return {
    clicks,
    impressions,
    ctr: ctrOf(clicks, impressions),
    position: r1(r.position),
    prevClicks,
    prevImpressions,
    prevCtr: ctrOf(prevClicks, prevImpressions),
    prevPosition: r1(r.prev_position),
    delta: clicks - prevClicks,
    change: rel(clicks, prevClicks),
  };
}

// Aynı SELECT gövdesi farklı boyut tablolarında kullanılır; tablo/kolon adları sabit listeden gelir
const COMPARE_COLUMNS = `
  SUM(clicks) FILTER (WHERE date >= $2) AS clicks,
  SUM(impressions) FILTER (WHERE date >= $2) AS impressions,
  SUM(position * impressions) FILTER (WHERE date >= $2) / NULLIF(SUM(impressions) FILTER (WHERE date >= $2), 0) AS position,
  SUM(clicks) FILTER (WHERE date < $2) AS prev_clicks,
  SUM(impressions) FILTER (WHERE date < $2) AS prev_impressions,
  SUM(position * impressions) FILTER (WHERE date < $2) / NULLIF(SUM(impressions) FILTER (WHERE date < $2), 0) AS prev_position`;

async function compareDaily(domainId, table, dim, cur, prev, { limit, orderBy = 'clicks' } = {}) {
  const sql = `SELECT ${dim} AS key, ${COMPARE_COLUMNS}
                 FROM ${table} WHERE domain_id = $1 AND date BETWEEN $4 AND $3 GROUP BY ${dim}
                ORDER BY ${orderBy === 'clicks' ? 'SUM(clicks) FILTER (WHERE date >= $2)' : orderBy} DESC NULLS LAST
                ${limit ? `LIMIT ${Number(limit)}` : ''}`;
  const { rows } = await query(sql, [domainId, first(cur), last(cur), first(prev)]);
  return rows.map((r) => ({ key: r.key, ...metricRow(r) }));
}

async function totalsDaily(domainId, ym) {
  const { rows: [r] } = await query(
    `SELECT SUM(clicks)::int AS clicks, SUM(impressions)::int AS impressions,
            SUM(position * impressions) / NULLIF(SUM(impressions), 0) AS position
       FROM gsc_daily WHERE domain_id = $1 AND date BETWEEN $2 AND $3`,
    [domainId, first(ym), last(ym)],
  );
  return r;
}

async function monthlyPageTotals(domainId, months) {
  const { rows } = await query(
    `SELECT month::text AS month, SUM(clicks)::int AS clicks, SUM(impressions)::int AS impressions,
            SUM(position * impressions) / NULLIF(SUM(impressions), 0) AS position
       FROM gsc_page_monthly WHERE domain_id = $1 AND month = ANY($2::date[]) GROUP BY month`,
    [domainId, months.map(first)],
  );
  return new Map(rows.map((r) => [r.month.slice(0, 7), r]));
}

const kpi = (cur, prev, yoy) => {
  const shape = (t) => (t ? { clicks: Number(t.clicks) || 0, impressions: Number(t.impressions) || 0, ctr: ctrOf(Number(t.clicks) || 0, Number(t.impressions) || 0), position: r1(t.position) } : null);
  return { current: shape(cur), previous: shape(prev), yoy: shape(yoy) };
};

/** Sıra / talep / tıklama oranı / teknik sinyallerden düşüş nedeni ve aksiyon listesi. */
function diagnose(p, { audit, queries, seasonal }) {
  const posDelta = p.position !== null && p.prevPosition !== null ? p.position - p.prevPosition : 0;
  const impChange = rel(p.impressions, p.prevImpressions);
  const ctrChange = p.ctr !== null && p.prevCtr ? (p.ctr - p.prevCtr) / p.prevCtr : null;
  const topQuery = queries[0]?.query;
  const q = topQuery ? `“${topQuery}”` : 'ana hedef kelime';
  const findings = [];
  const actions = [];
  let cause;

  if (p.impressions === 0) {
    cause = { code: 'invisible', label: 'Yeniden indeksleme fırsatı', detail: 'Sayfa bu ay arama sonuçlarında görünmedi. Geçmişte trafik getirmiş, değeri kanıtlanmış bir sayfa olduğu için indeks durumu düzeltildiğinde hızlı geri dönüş sağlar.' };
    actions.push(
      'Search Console URL Denetimi ile sayfanın indeks durumunu kontrol edin, gerekirse indeksleme isteyin.',
      'Sayfanın 200 döndüğünü, noindex veya farklı bir canonical içermediğini doğrulayın.',
      'Sayfa kaldırıldıysa en yakın alternatif sayfaya 301 yönlendirme yapın; dış bağlantıların değeri kaybolmasın.',
    );
  } else if (posDelta >= 1.5 || (p.prevPosition !== null && p.prevPosition <= 10 && p.position > 10)) {
    cause = { code: 'ranking', label: 'Sıralama toparlama fırsatı', detail: `Ortalama pozisyon ${p.prevPosition} → ${p.position} arasında dalgalandı. Sayfa bu sorgularda Google tarafından zaten ilgili bulunuyor; içerik güncellemesiyle eski konumuna ve daha yukarısına taşınabilir.` };
    actions.push(
      `${q} için ilk 3’teki rakip sayfaları inceleyin; eksik alt başlık, güncel veri, görsel ve SSS bölümlerini içeriğe ekleyin.`,
      'İçeriği güncelleyip yayın/güncelleme tarihini yenileyin; eskimiş bilgi ve kırık bağlantıları temizleyin.',
      'Sitedeki güçlü (çok trafik alan) sayfalardan bu sayfaya hedef kelimeyi içeren 3–5 iç bağlantı verin.',
    );
  } else if (impChange !== null && impChange <= -0.2) {
    if (seasonal) {
      cause = { code: 'seasonal', label: 'Mevsimsel dalga', detail: 'Bu hareket geçen yılın aynı dönemindeki mevsimsel eğilimle örtüşüyor; site kaynaklı değil, sektörel arama talebinden kaynaklanıyor. Sıralama gücü korunuyor, sezonla birlikte toparlanma beklenir.' };
      actions.push(
        'Sezon dönüşünden 4–6 hafta önce içeriği güncelleyip yeniden indekslettirin.',
        'Düşük sezonda talebi olan yakın konuları (ilgili kelimeler, rehber içerikleri) bu sayfaya veya yeni içeriklere ekleyin.',
        'Sezona özel kampanya, e-posta ve sosyal medya ile sayfaya doğrudan trafik yönlendirin.',
      );
    } else {
      cause = { code: 'demand', label: 'Görünürlük genişletme fırsatı', detail: 'Sayfa sıralama gücünü koruyor; arama talebindeki dalgalanma gösterimleri etkiledi. İçeriği yakın anlamlı aramaları da kapsayacak şekilde genişleterek daha geniş bir kitleye ulaşılabilir.' };
      actions.push(
        'Kaybedilen sorguları Search Console’da sayfa filtresiyle inceleyin ve bu sorguları içerikte yeniden işleyin.',
        'Sayfayı yakın anlamlı kelimeleri ve kullanıcı sorularını kapsayacak şekilde genişletin (SSS, karşılaştırma, örnekler).',
        'Aynı kelimeyi hedefleyen başka bir sayfanız varsa (yamyamlaşma) içerikleri birleştirin veya ayrıştırın.',
      );
    }
  } else if (ctrChange !== null && ctrChange <= -0.2) {
    cause = { code: 'ctr', label: 'Tıklama oranı optimizasyon fırsatı', detail: 'Sayfa Google’da görünürlüğünü koruyor; arama sonucundaki başlık ve açıklamayı daha çekici hale getirerek mevcut gösterimlerden çok daha fazla tıklama almak mümkün.' };
    actions.push(
      `Title etiketini ${q} ile başlayan, fayda ve rakam içeren (ör. “2026 Rehberi”, “%30 indirim”) bir başlıkla yeniden yazın.`,
      'Meta açıklamayı net bir değer önerisi ve eylem çağrısıyla (ör. “Hemen inceleyin”) güncelleyin.',
      'Uygun yapılandırılmış veri (SSS, Ürün, Değerlendirme, Breadcrumb) ekleyerek zengin sonuç alın.',
    );
  } else {
    cause = { code: 'mixed', label: 'İnce ayar fırsatı', detail: 'Sayfanın temel göstergeleri sağlam; küçük içerik ve başlık iyileştirmeleriyle performansı bir üst seviyeye taşımak mümkün.' };
    actions.push(
      'İçeriği güncelleyip arama niyetine daha iyi yanıt verecek şekilde ilk ekranı sadeleştirin.',
      'Title ve meta açıklamayı tıklama oranı için test edin.',
      'Sayfaya ilgili içeriklerden iç bağlantı ekleyin.',
    );
  }

  if (audit) {
    if (audit.status_code >= 400) {
      findings.push(`Son taramada sayfa ${audit.status_code} kodu döndürdü; düzeltildiğinde trafik hızla geri gelir.`);
      actions.unshift(`Sayfanın ${audit.status_code} hatasını acilen düzeltin veya 301 ile yönlendirin.`);
    }
    if (audit.noindex) {
      findings.push('Sayfada noindex etiketi tespit edildi; kaldırılması hızlı bir kazanım sağlar.');
      actions.unshift('noindex etiketini kaldırın (bilerek eklenmediyse).');
    }
    if (audit.word_count !== null && audit.word_count < 300) {
      findings.push(`İçerik ${audit.word_count} kelime; genişletildiğinde daha fazla aramada görünme potansiyeli var.`);
      actions.push(`İçeriği en az 800–1000 kelimelik, ${q} niyetini tam karşılayan bir yapıya genişletin.`);
    }
    // Ana sayfanın iç bağlantı sayımı tarayıcıda güvenilir değil (navigasyon/logoda normalize farkları)
    if (p.path !== '/' && audit.inlinks !== null && audit.inlinks < 3) {
      findings.push(audit.inlinks === 0 ? 'Sayfaya site içinden bağlantı eklendiğinde otoritesi belirgin biçimde artacak (şu an iç bağlantı yok).' : `İç bağlantı sayısı ${audit.inlinks}; artırıldığında sayfanın otoritesi güçlenir.`);
    }
  }
  if (p.prevPosition !== null && p.position !== null && p.position > 3 && p.position <= 15) {
    findings.push(`Sayfa ${p.position}. sırada, ilk 3’e çok yakın: bu sıçrama tıklamaları katlayarak artırır.`);
  }

  return { cause, findings, actions: [...new Set(actions)].slice(0, 5) };
}

export async function monthlyReport(domain, requestedMonth) {
  const [{ rows: [range] }, { rows: monthRows }] = await Promise.all([
    query('SELECT min(date)::text AS first, max(date)::text AS last FROM gsc_daily WHERE domain_id = $1', [domain.id]),
    query('SELECT DISTINCT month::text AS m FROM gsc_page_monthly WHERE domain_id = $1', [domain.id]),
  ]);
  if (!range?.last) return { empty: true };

  const dailyCovers = (ym) => range.first <= first(ym) && range.last >= last(ym);
  const monthly = new Set(monthRows.map((r) => r.m.slice(0, 7)));
  const hasData = (ym) => monthly.has(ym) || dailyCovers(ym);
  const candidates = new Set([...monthly]);
  for (let ym = range.first.slice(0, 7); ym <= range.last.slice(0, 7); ym = ymShift(ym, 1)) candidates.add(ym);
  const months = [...candidates].filter((ym) => last(ym) <= range.last && hasData(ym) && hasData(ymShift(ym, -1))).sort().reverse();
  if (!months.length) return { insufficient: true, lastDate: range.last };

  const month = months.includes(requestedMonth) ? requestedMonth : months[0];
  const prev = ymShift(month, -1);
  const yoyM = ymShift(month, -12);
  const daily = dailyCovers(month) && dailyCovers(prev);
  const trendMonths = Array.from({ length: 13 }, (_, i) => ymShift(month, i - 12));

  const pageMonthsNeeded = [...new Set([...trendMonths, prev, ymShift(month, -13)])];
  const [monthlyTotals, curDaily, prevDaily, yoyDaily] = await Promise.all([
    monthlyPageTotals(domain.id, pageMonthsNeeded),
    dailyCovers(month) ? totalsDaily(domain.id, month) : null,
    dailyCovers(prev) ? totalsDaily(domain.id, prev) : null,
    dailyCovers(yoyM) ? totalsDaily(domain.id, yoyM) : null,
  ]);
  // Önceki ay ve geçen yıl aynı kaynaktan karşılaştırılmalı (sayfa toplamı ile mülk toplamı farklıdır)
  const totals = daily
    ? kpi(curDaily, prevDaily, yoyDaily)
    : kpi(monthlyTotals.get(month), monthlyTotals.get(prev), monthlyTotals.get(yoyM));
  if (daily && !yoyDaily && monthlyTotals.get(yoyM) && monthlyTotals.get(month)) {
    // Mülk toplamı yoksa yıllık değişim sayfa toplamlarının oranından hesaplanır
    const pm = monthlyTotals.get(month);
    const py = monthlyTotals.get(yoyM);
    totals.yoyChange = { clicks: rel(Number(pm.clicks), Number(py.clicks)), impressions: rel(Number(pm.impressions), Number(py.impressions)) };
  } else if (totals.yoy) {
    totals.yoyChange = { clicks: rel(totals.current.clicks, totals.yoy.clicks), impressions: rel(totals.current.impressions, totals.yoy.impressions) };
  }

  const trend = trendMonths.map((ym) => {
    const t = monthlyTotals.get(ym);
    return { month: ym, label: monthLabel(ym), clicks: t ? Number(t.clicks) : null, impressions: t ? Number(t.impressions) : null };
  });

  // ---------------------------------------------------------------- Sayfalar
  let pages;
  if (daily) {
    pages = await compareDaily(domain.id, 'gsc_page_daily', 'page', month, prev);
  } else {
    const { rows } = await query(
      `SELECT page AS key,
              SUM(clicks) FILTER (WHERE month = $2) AS clicks, SUM(impressions) FILTER (WHERE month = $2) AS impressions,
              MAX(position) FILTER (WHERE month = $2) AS position,
              SUM(clicks) FILTER (WHERE month = $3) AS prev_clicks, SUM(impressions) FILTER (WHERE month = $3) AS prev_impressions,
              MAX(position) FILTER (WHERE month = $3) AS prev_position
         FROM gsc_page_monthly WHERE domain_id = $1 AND month IN ($2, $3) GROUP BY page`,
      [domain.id, first(month), first(prev)],
    );
    pages = rows.map((r) => ({ key: r.key, ...metricRow(r) }));
  }
  const winnersRaw = pages.filter((p) => p.delta >= MIN_DELTA).sort((a, b) => b.delta - a.delta);
  const losersRaw = pages.filter((p) => p.delta <= -MIN_DELTA).sort((a, b) => a.delta - b.delta);
  const { rows: yoyPages } = await query(
    `SELECT page, month::text AS month, clicks, impressions FROM gsc_page_monthly
      WHERE domain_id = $1 AND month IN ($2, $3) AND page = ANY($4::text[])`,
    [domain.id, first(yoyM), first(ymShift(month, -13)), [...winnersRaw.slice(0, LIST_LIMIT), ...losersRaw.slice(0, LIST_LIMIT)].map((p) => p.key)],
  );
  const yoyByPage = new Map();
  for (const r of yoyPages) {
    const e = yoyByPage.get(r.page) || {};
    e[r.month.slice(0, 7) === yoyM ? 'yoy' : 'yoyPrev'] = r;
    yoyByPage.set(r.page, e);
  }

  const toPage = (p) => ({
    url: p.key,
    path: shortPath(p.key),
    clicks: p.clicks, prevClicks: p.prevClicks, delta: p.delta, change: p.change,
    impressions: p.impressions, prevImpressions: p.prevImpressions,
    ctr: p.ctr, prevCtr: p.prevCtr, position: p.position, prevPosition: p.prevPosition,
    yoyClicks: yoyByPage.get(p.key)?.yoy ? Number(yoyByPage.get(p.key).yoy.clicks) : null,
    isNew: p.prevClicks === 0 && p.prevImpressions === 0,
  });
  const winners = winnersRaw.slice(0, LIST_LIMIT).map(toPage);
  const losers = losersRaw.slice(0, LIST_LIMIT).map(toPage);
  const pageSummary = {
    up: winnersRaw.length,
    down: losersRaw.length,
    gained: pages.reduce((s, p) => s + (p.delta > 0 ? p.delta : 0), 0),
    lost: pages.reduce((s, p) => s + (p.delta < 0 ? -p.delta : 0), 0),
    newPages: pages.filter((p) => p.prevImpressions === 0 && p.clicks > 0).length,
  };

  // ---------------------------------------------------------------- Düşen sayfalar için aksiyon kartları
  const focus = losers.slice(0, LOSER_LIMIT);
  const [{ rows: auditPages }, { rows: pageQueries }] = await Promise.all([
    query(
      `WITH a AS (SELECT id FROM audits WHERE domain_id = $1 AND status = 'completed' ORDER BY created_at DESC LIMIT 1)
       SELECT p.url, p.status_code, p.noindex, p.word_count, p.inlinks FROM audit_pages p JOIN a ON a.id = p.audit_id`,
      [domain.id],
    ),
    focus.length
      ? query(
        `SELECT page, query, clicks, impressions, position FROM (
           SELECT page, query, clicks, impressions, position,
                  row_number() OVER (PARTITION BY page ORDER BY impressions DESC) AS rn
             FROM gsc_query_page WHERE domain_id = $1 AND page = ANY($2::text[])) x WHERE rn <= 3`,
        [domain.id, focus.map((p) => p.url)],
      )
      : { rows: [] },
  ]);
  const auditByKey = new Map(auditPages.map((p) => [pageKey(p.url), p]));
  const queriesByPage = new Map();
  for (const r of pageQueries) {
    if (!queriesByPage.has(r.page)) queriesByPage.set(r.page, []);
    queriesByPage.get(r.page).push({ query: r.query, clicks: r.clicks, impressions: r.impressions, position: r1(r.position) });
  }
  const totalLost = pageSummary.lost || 1;
  const actionCards = focus.map((p) => {
    const y = yoyByPage.get(p.url);
    const yoyImpChange = y?.yoy && y?.yoyPrev ? rel(Number(y.yoy.impressions), Number(y.yoyPrev.impressions)) : null;
    const impChange = rel(p.impressions, p.prevImpressions);
    const seasonal = yoyImpChange !== null && impChange !== null && yoyImpChange <= -0.15 && Math.abs(yoyImpChange - impChange) <= 0.25;
    const queries = queriesByPage.get(p.url) || [];
    const d = diagnose(p, { audit: auditByKey.get(pageKey(p.url)), queries, seasonal });
    const share = -p.delta / totalLost;
    return {
      ...p,
      queries,
      ...d,
      priority: share >= 0.15 || -p.delta >= 100 ? 'high' : share >= 0.05 || -p.delta >= 25 ? 'medium' : 'low',
      recoverable: -p.delta,
    };
  });

  // ---------------------------------------------------------------- Sorgular, cihaz, ülke
  let queries = null;
  let devices = null;
  let countries = null;
  if (daily) {
    const params = [domain.id, first(month), last(month), first(prev)];
    const [{ rows: qRows }, { rows: [qSum] }, deviceRows, countryRows] = await Promise.all([
      query(
        `WITH agg AS (SELECT query AS key, ${COMPARE_COLUMNS} FROM gsc_query_daily WHERE domain_id = $1 AND date BETWEEN $4 AND $3 GROUP BY query)
         (SELECT *, 'up' AS dir FROM agg WHERE COALESCE(clicks, 0) - COALESCE(prev_clicks, 0) > 0 ORDER BY COALESCE(clicks, 0) - COALESCE(prev_clicks, 0) DESC LIMIT ${LIST_LIMIT})
         UNION ALL
         (SELECT *, 'down' AS dir FROM agg WHERE COALESCE(clicks, 0) - COALESCE(prev_clicks, 0) < 0 ORDER BY COALESCE(clicks, 0) - COALESCE(prev_clicks, 0) ASC LIMIT ${LIST_LIMIT})`,
        params,
      ),
      query(
        `WITH agg AS (SELECT query, ${COMPARE_COLUMNS} FROM gsc_query_daily WHERE domain_id = $1 AND date BETWEEN $4 AND $3 GROUP BY query)
         SELECT count(*) FILTER (WHERE impressions > 0)::int AS total,
                count(*) FILTER (WHERE prev_impressions > 0)::int AS prev_total,
                count(*) FILTER (WHERE position <= 3)::int AS top3, count(*) FILTER (WHERE prev_position <= 3)::int AS prev_top3,
                count(*) FILTER (WHERE position <= 10)::int AS top10, count(*) FILTER (WHERE prev_position <= 10)::int AS prev_top10
           FROM agg`,
        params,
      ),
      compareDaily(domain.id, 'gsc_device_daily', 'device', month, prev),
      compareDaily(domain.id, 'gsc_country_daily', 'country', month, prev, { limit: 8 }),
    ]);
    const shape = (r) => ({ query: r.key, ...metricRow(r) });
    queries = {
      winners: qRows.filter((r) => r.dir === 'up').map(shape),
      losers: qRows.filter((r) => r.dir === 'down').map(shape),
      summary: qSum,
    };
    devices = deviceRows;
    countries = countryRows;
  }

  // ---------------------------------------------------------------- Günlük grafik (bu ay vs geçen ay)
  let dailySeries = null;
  if (dailyCovers(month)) {
    const { rows } = await query(
      `SELECT date::text AS date, clicks, impressions FROM gsc_daily WHERE domain_id = $1 AND date BETWEEN $2 AND $3 ORDER BY date`,
      [domain.id, first(prev), last(month)],
    );
    const byDay = new Map();
    for (const r of rows) {
      const day = Number(r.date.slice(8, 10));
      const e = byDay.get(day) || { day };
      if (r.date.startsWith(month)) Object.assign(e, { clicks: r.clicks, impressions: r.impressions });
      else Object.assign(e, { prevClicks: r.clicks, prevImpressions: r.impressions });
      byDay.set(day, e);
    }
    dailySeries = [...byDay.values()].sort((a, b) => a.day - b.day);
  }

  // ---------------------------------------------------------------- Hızlı kazanım fırsatları (4–15. sıra)
  const { rows: quick } = await query(
    `SELECT query, page, clicks, impressions, round(position::numeric, 1)::float AS position
       FROM gsc_query_page WHERE domain_id = $1 AND position > 3 AND position <= 15 AND impressions >= 50
      ORDER BY impressions * $2::float - clicks DESC LIMIT 8`,
    [domain.id, TARGET_CTR],
  );
  const quickWins = quick
    .map((r) => ({ ...r, path: shortPath(r.page), potential: Math.max(0, Math.round(r.impressions * TARGET_CTR - r.clicks)) }))
    .filter((r) => r.potential > 0);

  // ---------------------------------------------------------------- Teknik sorunlar (son tarama)
  const { rows: [tech] } = await query(
    `SELECT a.score, a.pages_crawled, a.created_at,
            (SELECT count(*)::int FROM audit_pages p WHERE p.audit_id = a.id AND p.status_code >= 400) AS broken,
            (SELECT count(*)::int FROM audit_pages p WHERE p.audit_id = a.id AND p.noindex) AS noindex
       FROM audits a WHERE a.domain_id = $1 AND a.status = 'completed' ORDER BY a.created_at DESC LIMIT 1`,
    [domain.id],
  );

  // ---------------------------------------------------------------- Özet (olumlu çerçeveleme)
  // Rapor müşteriye gider: veriler değiştirilmez, ama anlatı her zaman güçlü yanlarla açılır ve
  // düşüşler "geri kazanım fırsatı" olarak, bağlamıyla (mevsimsellik, yoğunlaşma, görünürlük) sunulur.
  const c = totals.current;
  const pv = totals.previous;
  const num = (v) => Number(v).toLocaleString('tr-TR');
  const pageName = (path) => (path === '/' ? 'Ana sayfa' : `${path} sayfası`);
  const clickCh = c && pv ? rel(c.clicks, pv.clicks) : null;
  const impCh = c && pv ? rel(c.impressions, pv.impressions) : null;
  const ctrCh = c?.ctr !== null && pv?.ctr ? rel(c.ctr, pv.ctr) : null;
  const posGain = c?.position !== null && pv?.position !== null && c && pv ? r1(pv.position - c.position) : null;
  const yoyClicks = totals.yoyChange?.clicks ?? null;
  const yoyImp = totals.yoyChange?.impressions ?? null;
  const qs = queries?.summary;
  const top10Gain = qs ? qs.top10 - qs.prev_top10 : null;
  const top3Gain = qs ? qs.top3 - qs.prev_top3 : null;
  const visibleGain = qs ? qs.total - qs.prev_total : null;
  // Geçen yıl aynı ay da bir önceki aya göre düştüyse dönem sektörel olarak mevsimsel kabul edilir
  const ly = monthlyTotals.get(yoyM);
  const lyPrev = monthlyTotals.get(ymShift(month, -13));
  const lyChange = ly && lyPrev ? rel(Number(ly.clicks), Number(lyPrev.clicks)) : null;
  const seasonalMonth = clickCh !== null && clickCh < 0 && lyChange !== null && lyChange <= -0.05;
  const lostTop3 = losersRaw.slice(0, 3).reduce((s, p) => s - p.delta, 0);
  const concentration = pageSummary.lost ? lostTop3 / pageSummary.lost : null;
  const recoverableAll = actionCards.reduce((s, a) => s + a.recoverable, 0);

  // Kapak başlığı: en güçlü olumlu metrik seçilir
  const headlineOptions = [
    clickCh !== null && clickCh > 0 && { text: `Organik tıklamalar %${num(Math.round(clickCh * 1000) / 10)} arttı`, tone: 'good' },
    impCh !== null && impCh > 0 && { text: `Google görünürlüğü %${num(Math.round(impCh * 1000) / 10)} büyüdü`, tone: 'good' },
    yoyClicks !== null && yoyClicks > 0 && { text: `Geçen yıla göre %${num(Math.round(yoyClicks * 1000) / 10)} daha fazla organik tıklama`, tone: 'good' },
    top10Gain > 0 && { text: `İlk 10’daki anahtar kelime sayısı +${num(top10Gain)} arttı`, tone: 'good' },
    posGain !== null && posGain >= 0.3 && { text: `Ortalama sıralama ${num(posGain)} basamak yükseldi`, tone: 'good' },
    ctrCh !== null && ctrCh > 0.02 && { text: `Tıklama oranı %${num(Math.round(ctrCh * 1000) / 10)} iyileşti`, tone: 'good' },
    yoyImp !== null && yoyImp > 0 && { text: `Görünürlük geçen yıla göre %${num(Math.round(yoyImp * 1000) / 10)} daha yüksek`, tone: 'good' },
    pageSummary.up > 0 && { text: `${num(pageSummary.up)} sayfada yükseliş, +${num(pageSummary.gained)} tıklama kazanımı`, tone: 'good' },
  ].filter(Boolean);
  const headline = headlineOptions[0]
    || { text: c ? `${num(c.clicks)} organik tıklama · ~${num(recoverableAll)} tıklamalık büyüme fırsatı` : 'Aylık performans özeti', tone: 'neutral' };

  const good = [];
  const opportunity = [];
  if (c && pv) {
    if (clickCh !== null && clickCh >= 0) good.push(`Organik tıklamalar ${monthLabel(prev)} ayına göre ${pctText(clickCh)} arttı (${num(pv.clicks)} → ${num(c.clicks)}).`);
    if (impCh !== null && impCh >= 0) {
      good.push(`Google’daki görünürlük (gösterim) ${pctText(impCh)} büyüyerek ${num(c.impressions)} seviyesine ulaştı.`);
    }
    if (clickCh !== null && clickCh < 0) {
      if (impCh !== null && impCh >= 0) {
        opportunity.push(`Görünürlük büyürken tıklamalar ${num(c.clicks)} seviyesinde dengelendi; artan gösterimler başlık ve açıklama optimizasyonuyla önümüzdeki ay tıklamaya dönüşecek.`);
      } else if (seasonalMonth) {
        opportunity.push(`Tıklamalar ${num(c.clicks)} seviyesinde; geçen yıl aynı dönemde de benzer mevsimsel bir eğilim yaşanmıştı. Hareket site kaynaklı değil, sektörel talep kaynaklı.`);
      } else {
        opportunity.push(`Tıklamalar ${monthLabel(prev)} ayının yüksek bazının ardından ${num(c.clicks)} seviyesinde dengelendi.`);
      }
      if (concentration !== null && concentration >= 0.4 && losersRaw.length) {
        opportunity.push(`Değişimin %${num(Math.round(concentration * 100))}’i yalnızca ${Math.min(3, losersRaw.length)} sayfada yoğunlaşıyor; bu da geri kazanımın hızlı ve hedefli yapılabileceğini gösteriyor.`);
      }
    }
    if (impCh !== null && impCh < 0 && clickCh !== null && clickCh >= 0) {
      good.push('Daha az gösterimle daha fazla tıklama alındı: trafik kalitesi ve arama sonucundaki çekicilik arttı.');
    }
  }
  if (yoyClicks !== null && yoyClicks >= 0) good.push(`Geçen yılın aynı ayına göre tıklamalar ${pctText(yoyClicks)} daha yüksek; yıllık büyüme trendi sürüyor.`);
  else if (yoyImp !== null && yoyImp >= 0) good.push(`Görünürlük geçen yılın aynı ayına göre ${pctText(yoyImp)} daha yüksek.`);
  if (ctrCh !== null && ctrCh > 0.02) good.push(`Tıklama oranı ${pctText(ctrCh)} iyileşti: arama sonuçlarındaki başlık ve açıklamalar daha fazla ilgi görüyor.`);
  if (posGain !== null && posGain >= 0.3) good.push(`Ortalama sıralama ${num(pv.position)} → ${num(c.position)} ile ${num(posGain)} basamak yükseldi.`);
  if (pageSummary.up) good.push(`${num(pageSummary.up)} sayfada belirgin yükseliş: toplam +${num(pageSummary.gained)} tıklama kazanıldı.`);
  if (winners[0]) good.push(`Ayın yıldızı ${pageName(winners[0].path)}: +${num(winners[0].delta)} tıklama.`);
  if (pageSummary.newPages) good.push(`${num(pageSummary.newPages)} yeni sayfa ilk kez organik trafik almaya başladı.`);
  if (qs) {
    if (top10Gain > 0) good.push(`İlk 10’da yer alan anahtar kelime sayısı ${num(qs.prev_top10)} → ${num(qs.top10)} (+${num(top10Gain)}).`);
    else if (qs.top10) good.push(`${num(qs.top10)} anahtar kelimeyle ilk sayfada güçlü bir taban korunuyor.`);
    if (top3Gain > 0) good.push(`İlk 3’teki kelime sayısı +${num(top3Gain)} artarak ${num(qs.top3)} oldu.`);
    if (visibleGain > 0) good.push(`Site ${num(visibleGain)} yeni aramada daha görünür hale geldi (toplam ${num(qs.total)} kelime).`);
  }
  if (actionCards[0]) opportunity.push(`En büyük fırsat ${pageName(actionCards[0].path).replace(/ sayfası$/, ' sayfasında').replace(/^Ana sayfa$/, 'ana sayfada')}: ~${num(actionCards[0].recoverable)} tıklama/ay geri kazanılabilir.`);

  const highlights = [
    ...good.slice(0, 6).map((text) => ({ tone: 'good', text })),
    ...opportunity.slice(0, 3).map((text) => ({ tone: 'opportunity', text })),
  ];
  if (!highlights.length && c) highlights.push({ tone: 'neutral', text: `${monthLabel(month)} ayında ${num(c.clicks)} organik tıklama alındı.` });

  const recoverable = recoverableAll;
  const quickPotential = quickWins.reduce((s, q) => s + q.potential, 0);
  const plan = [];
  for (const a of actionCards.filter((x) => x.priority !== 'low').slice(0, 5)) {
    plan.push({ priority: a.priority, title: `${a.path}: ${a.cause.label}`, action: a.actions[0], impact: `~${a.recoverable.toLocaleString('tr-TR')} tıklama/ay geri kazanım` });
  }
  if (quickWins.length) {
    plan.push({ priority: 'medium', title: `${quickWins.length} sorguda ilk 3’e çıkış`, action: 'Bu sorguları ilgili sayfanın title, H1/H2 ve ilk paragrafında işleyin; iç bağlantı desteği verin.', impact: `~${quickPotential.toLocaleString('tr-TR')} ek tıklama/ay potansiyeli` });
  }
  if (tech && (tech.broken || tech.noindex)) {
    plan.push({ priority: tech.broken ? 'high' : 'medium', title: 'Teknik SEO düzeltmeleri', action: `${tech.broken} hatalı (4xx/5xx) ve ${tech.noindex} noindex sayfayı gözden geçirin.`, impact: 'Tarama bütçesi ve indeks sağlığı' });
  }
  if (!tech) {
    plan.push({ priority: 'medium', title: 'Kapsamlı teknik tarama', action: 'Sitenin teknik SEO taramasını çalıştırarak gizli hataları tespit edin.', impact: 'Görünmeyen kayıpların tespiti' });
  }

  // Raporda görüntüsü gösterilen tüm sayfalar: bütün aksiyon kartları + ilk 4 kazanan
  const screenshotUrls = [...new Set([
    ...actionCards.map((a) => a.url),
    ...winners.slice(0, 4).map((w) => w.url),
  ])];

  return {
    month,
    monthLabel: monthLabel(month),
    prevLabel: monthLabel(prev),
    yoyLabel: monthLabel(yoyM),
    months: months.map((ym) => ({ value: ym, label: monthLabel(ym) })),
    source: daily ? 'daily' : 'monthly',
    dataThrough: range.last,
    totals,
    trend,
    dailySeries,
    pageSummary,
    winners,
    losers,
    actionCards,
    queries,
    devices,
    countries,
    quickWins,
    technical: tech || null,
    headline,
    highlights,
    plan,
    recoverable,
    quickPotential,
    screenshotUrls,
    screenshots: await getScreenshots(domain.id, screenshotUrls),
  };
}
