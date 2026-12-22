import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { pool, query, resetWithUser, skip } from './helpers.js';

const { syncGoogleAi } = await import('../src/services/googleAiSync.js');
const { googleAiReport } = await import('../src/services/insights/googleAiService.js');

const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
let userId;
let domain;
beforeEach(async () => {
  if (skip) return;
  userId = await resetWithUser();
  ({ rows: [domain] } = await query(
    "INSERT INTO domains (user_id, hostname, gsc_property) VALUES ($1, 'site.com', 'sc-domain:site.com') RETURNING id", [userId]));
});
after(() => pool.end());

const KEYS = { page: 'https://site.com/a', country: 'tur', device: 'MOBILE' };
/** Google'ın yanıtı: bu kapsamda position alanı yok. Her istek `calls` içine yazılır. */
function mockGoogle(t, { failType, clicks = 1 } = {}) {
  const calls = [];
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const b = JSON.parse(body);
    calls.push(b);
    if (b.type === failType) return Response.json({ error: { message: 'desteklenmiyor' } }, { status: 400 });
    if (b.type === 'webMultimodal') return Response.json({});
    const dim = b.dimensions[1];
    return Response.json({
      rows: [day(3), day(40)].filter((d) => d >= b.startDate && d <= b.endDate)
        .map((d) => ({ keys: dim ? [d, KEYS[dim]] : [d], clicks, impressions: 10, ctr: clicks / 10 })),
    });
  });
  return calls;
}

test('yapay zekâ kapsamıyla çeker ve dönem karşılaştırmalı raporlar', { skip }, async (t) => {
  const calls = mockGoogle(t);
  await query('INSERT INTO gsc_daily (domain_id, date, clicks, impressions, position) VALUES ($1, $2, 4, 100, 5)', [domain.id, day(3)]);
  await syncGoogleAi(domain.id, userId);

  assert.ok(calls.every((c) => c.scope === 'generativeAi'));
  assert.deepEqual(calls.filter((c) => c.type === 'discover').map((c) => c.dimensions.at(-1)), ['date', 'page', 'country']);
  assert.equal(calls.filter((c) => c.type === 'webMultimodal').length, 1);

  const r = await googleAiReport(domain, { days: 28, type: 'all' });
  assert.equal(r.error, null);
  assert.equal(r.daily.length, 28);
  assert.deepEqual(r.current, { clicks: 2, impressions: 20, ctr: 0.1 });
  assert.deepEqual(r.previous, { clicks: 2, impressions: 20, ctr: 0.1 });
  assert.equal(r.webShare.impressions, 0.1);
  assert.equal(r.webShare.clicks, 0.25);
  assert.deepEqual(r.pages, [{ key: KEYS.page, clicks: 2, impressions: 20, prev_impressions: 20, ctr: 0.1 }]);
  assert.equal(r.countries[0].key, 'TUR');
  const web = await googleAiReport(domain, { days: 28, type: 'web' });
  assert.equal(web.current.impressions, 10);
  assert.equal(web.byType.length, 2);
});

test('sonraki senkron yalnızca son günleri yeniler, satırları çoğaltmaz', { skip }, async (t) => {
  mockGoogle(t);
  await syncGoogleAi(domain.id, userId);
  const count = async () => (await query('SELECT count(*) AS n FROM gsc_ai_daily')).rows[0].n;
  const before = await count();
  t.mock.restoreAll();
  const calls = mockGoogle(t, { clicks: 5 });
  await syncGoogleAi(domain.id, userId);
  assert.ok(calls.every((c) => c.startDate >= day(8)));
  assert.equal(await count(), before);
  const { rows } = await query("SELECT date, clicks FROM gsc_ai_daily WHERE dimension = 'total' AND search_type = 'web' ORDER BY date");
  assert.deepEqual(rows, [{ date: day(40), clicks: 1 }, { date: day(3), clicks: 5 }]);
});

test('bir arama türü hata verirse diğerleri yazılır ve hata görünür', { skip }, async (t) => {
  mockGoogle(t, { failType: 'discover' });
  await syncGoogleAi(domain.id, userId);
  const r = await googleAiReport(domain, { days: 28, type: 'all' });
  assert.match(r.error, /^discover: desteklenmiyor/);
  assert.equal(r.syncedAt, null);
  assert.equal(r.current.impressions, 10);
});

test('hiç gösterim yoksa çekilmiş ama boş olarak döner', { skip }, async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  await syncGoogleAi(domain.id, userId);
  const r = await googleAiReport(domain, { days: 28, type: 'all' });
  assert.equal(r.range, null);
  assert.ok(r.syncedAt);
});
