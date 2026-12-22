import { query } from '../../db/pool.js';
import { AI_DATA_START, breakdownStart } from '../googleAiSync.js';

const LIST_LIMIT = 100;
const LAG_DAYS = 5;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const later = (a, b) => (a > b ? a : b);
const withCtr = (r) => ({ ...r, ctr: r.impressions ? r.clicks / r.impressions : null });

/** Google yapay zekâ özelliklerindeki tıklama/gösterim: toplam, günlük seri, arama türü, sayfa, ülke, cihaz. */
export async function googleAiReport(domain, { days, type }) {
  const { rows: [m] } = await query(
    `SELECT d.gsc_ai_synced_at AS synced_at, d.gsc_ai_error AS error,
            (SELECT max(date) FROM gsc_daily WHERE domain_id = d.id) AS gsc_end,
            (SELECT max(date) FROM gsc_ai_daily WHERE domain_id = d.id AND dimension = 'total') AS ai_end
       FROM domains d WHERE d.id = $1`,
    [domain.id],
  );
  const base = { syncedAt: m.synced_at, error: m.error, dataStart: AI_DATA_START };
  if (!m.ai_end) return { ...base, range: null };

  // Yapay zekâ verisi genel veriden birkaç gün geç gelebilir: gelmemiş günler sıfır gibi görünmesin.
  // Son gösterim daha eskiyse gecikme değil gerçek sıfırdır.
  const end = !m.gsc_end || m.ai_end >= addDays(m.gsc_end, -LAG_DAYS) ? m.ai_end : m.gsc_end;
  const start = later(AI_DATA_START, addDays(end, -(days - 1)));
  const prevStart = addDays(end, -(2 * days - 1));
  const prevEnd = addDays(end, -days);
  const hasPrev = prevStart >= AI_DATA_START;
  const keepFrom = breakdownStart();
  const listStart = later(start, keepFrom);
  const listHasPrev = hasPrev && prevStart >= keepFrom;
  const types = type === 'all' ? null : [type];

  const list = async (dimension) => (await query(
    `SELECT key, SUM(clicks) FILTER (WHERE date >= $3)::int AS clicks, SUM(impressions) FILTER (WHERE date >= $3)::int AS impressions,
            COALESCE(SUM(impressions) FILTER (WHERE date <= $6), 0)::int AS prev_impressions
       FROM gsc_ai_daily
      WHERE domain_id = $1 AND dimension = $2 AND date BETWEEN LEAST($3::date, $5::date) AND $4 AND ($7::text[] IS NULL OR search_type = ANY($7))
      GROUP BY key HAVING SUM(impressions) FILTER (WHERE date >= $3) > 0
      ORDER BY impressions DESC, clicks DESC, key LIMIT ${LIST_LIMIT}`,
    [domain.id, dimension, listStart, end, prevStart, prevEnd, types],
  )).rows.map((r) => withCtr({ ...r, prev_impressions: listHasPrev ? r.prev_impressions : null }));

  const { rows: daily } = await query(
    `SELECT g.day::date AS date, COALESCE(SUM(a.clicks), 0)::int AS clicks, COALESCE(SUM(a.impressions), 0)::int AS impressions
       FROM generate_series($2::date, $3::date, interval '1 day') AS g(day)
       LEFT JOIN gsc_ai_daily a ON a.domain_id = $1 AND a.dimension = 'total' AND a.date = g.day::date AND ($4::text[] IS NULL OR a.search_type = ANY($4))
      GROUP BY g.day ORDER BY g.day`,
    [domain.id, start, end, types],
  );
  const { rows: byType } = await query(
    `SELECT search_type AS key, COALESCE(SUM(clicks) FILTER (WHERE date >= $2), 0)::int AS clicks,
            COALESCE(SUM(impressions) FILTER (WHERE date >= $2), 0)::int AS impressions,
            COALESCE(SUM(clicks) FILTER (WHERE date <= $5), 0)::int AS prev_clicks,
            COALESCE(SUM(impressions) FILTER (WHERE date <= $5), 0)::int AS prev_impressions
       FROM gsc_ai_daily WHERE domain_id = $1 AND dimension = 'total' AND date BETWEEN LEAST($2::date, $4::date) AND $3
      GROUP BY search_type ORDER BY impressions DESC`,
    [domain.id, start, end, prevStart, prevEnd],
  );
  // gsc_daily yalnızca web aramasını ve onun içindeki yapay zekâ sonuçlarını kapsar: pay da web ile hesaplanır
  const { rows: [overall] } = await query(
    'SELECT COALESCE(SUM(clicks), 0)::int AS clicks, COALESCE(SUM(impressions), 0)::int AS impressions FROM gsc_daily WHERE domain_id = $1 AND date BETWEEN $2 AND $3',
    [domain.id, later(start, keepFrom), end],
  );
  const { rows: [web] } = await query(
    `SELECT COALESCE(SUM(clicks), 0)::int AS clicks, COALESCE(SUM(impressions), 0)::int AS impressions
       FROM gsc_ai_daily WHERE domain_id = $1 AND dimension = 'total' AND search_type = 'web' AND date BETWEEN $2 AND $3`,
    [domain.id, later(start, keepFrom), end],
  );

  const selected = byType.filter((t) => !types || types.includes(t.key));
  const sum = (k) => selected.reduce((s, t) => s + t[k], 0);
  return {
    ...base,
    range: { start, end, listStart },
    current: withCtr({ clicks: sum('clicks'), impressions: sum('impressions') }),
    previous: hasPrev ? withCtr({ clicks: sum('prev_clicks'), impressions: sum('prev_impressions') }) : null,
    webShare: {
      impressions: overall.impressions ? web.impressions / overall.impressions : null,
      clicks: overall.clicks ? web.clicks / overall.clicks : null,
    },
    daily: daily.map(withCtr),
    byType: byType.map(({ key, clicks, impressions }) => withCtr({ key, clicks, impressions })),
    pages: await list('page'),
    countries: await list('country'),
    devices: await list('device'),
  };
}
