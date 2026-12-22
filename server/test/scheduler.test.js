import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { pool, query, resetWithUser, skip } from './helpers.js';

const { dueSyncs } = await import('../src/services/scheduler.js');
const { runSync } = await import('../src/services/searchConsoleSync.js');

let userId;
beforeEach(async () => { if (!skip) userId = await resetWithUser(); });
after(() => pool.end());

const addDomain = async (hostname, lastSynced) => (await query(
  `INSERT INTO domains (user_id, hostname, gsc_property, last_synced_at) VALUES ($1, $2, 'sc-domain:' || $2, now() - $3::interval) RETURNING id`,
  [userId, hostname, lastSynced],
)).rows[0].id;

test('hata veren siteler diğerlerinin sırasını kapatmaz', { skip }, async (t) => {
  const failing = [];
  const healthy = [];
  for (let i = 0; i < 6; i++) failing.push(await addDomain(`hatali${i}.com`, '10 days'));
  for (let i = 0; i < 6; i++) healthy.push(await addDomain(`saglam${i}.com`, '2 days'));
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.includes('hatali')) return Response.json({ error: { message: 'User does not have sufficient permission' } }, { status: 403 });
    return Response.json({ rows: [] });
  });

  for (let tick = 0; tick < 3; tick++) {
    for (const d of await dueSyncs(5)) await runSync(d.id, d.user_id).catch(() => {});
  }

  const { rows } = await query("SELECT id FROM domains WHERE last_synced_at > now() - interval '1 hour'");
  assert.deepEqual(rows.map((r) => r.id).sort(), healthy.sort());
  const { rows: [f] } = await query("SELECT count(*) AS n FROM domains WHERE sync_status = 'failed' AND id = ANY($1::uuid[])", [failing]);
  assert.equal(f.n, 6);
  assert.deepEqual(await dueSyncs(5), []);
});

test('hatalı site 6 saat sonra yeniden denenir', { skip }, async () => {
  const id = await addDomain('hatali.com', '10 days');
  await query("UPDATE domains SET sync_status = 'failed', sync_attempted_at = now() - interval '5 hours'");
  assert.equal((await dueSyncs(5)).length, 0);
  await query("UPDATE domains SET sync_attempted_at = now() - interval '7 hours'");
  assert.equal((await dueSyncs(5))[0].id, id);
});
