import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

// Eski ortam değişkenleri artık yok sayılmalı
process.env.ANTHROPIC_API_KEY = 'env-key-anthropic';
process.env.SERPAPI_KEY = 'env-key-serpapi';
const { pool, query, skip } = await import('./helpers.js');
const { apiKey, deleteApiKey, googleApiKey, hasApiKey, listApiKeys, loadApiKeys, saveApiKey } = await import('../src/services/apiKeyService.js');
const { enabledProviders, PROVIDERS } = await import('../src/services/ai/providers.js');
const { apiKeyBody } = await import('../src/validation/schemas.js');
const claude = PROVIDERS.find((p) => p.key === 'claude');

beforeEach(async () => {
  if (skip) return;
  await query('TRUNCATE api_keys');
  await loadApiKeys();
});
after(() => pool.end());

const headersOf = (mock, i = 0) => new Headers(mock.mock.calls[i].arguments[1].headers);

test('ortam değişkeni okunmaz; kaydedilen anahtar hemen etkinleşir', { skip }, async () => {
  assert.deepEqual(enabledProviders(), []);
  assert.equal(hasApiKey('serpapi'), false);
  await saveApiKey('gemini', { key: 'gemini-test-1234' });
  assert.deepEqual(enabledProviders().map((p) => p.key), ['gemini']);
  await deleteApiKey('gemini');
  assert.deepEqual(enabledProviders(), []);
});

test('anahtar şifreli saklanır, listede yalnızca son 4 karakteri görünür', { skip }, async () => {
  await saveApiKey('dataforseo', { login: 'a@example.com', password: 'cok-gizli-9876' });
  const { rows: [row] } = await query('SELECT * FROM api_keys');
  assert.doesNotMatch(JSON.stringify(row), /gizli|example/);
  const list = await listApiKeys();
  assert.doesNotMatch(JSON.stringify(list), /gizli/);
  const item = list.find((k) => k.provider === 'dataforseo');
  assert.equal(item.configured, true);
  assert.equal(item.fields.find((f) => f.name === 'password').last4, '9876');
  assert.equal(item.fields.find((f) => f.name === 'login').value, 'a@example.com');
});

test('boş bırakılan anahtar korunur, isteğe bağlı alan silinebilir, eksik ve hatalı değer reddedilir', { skip }, async () => {
  await assert.rejects(saveApiKey('claude', { workspaceId: 'wrkspc_a' }), /API anahtarı zorunlu/);
  await saveApiKey('claude', { key: 'claude-test-1', workspaceId: 'wrkspc_a' });
  await saveApiKey('claude', { key: '', workspaceId: '' });
  assert.equal(apiKey('claude'), 'claude-test-1');
  assert.equal(apiKey('claude', 'workspaceId'), '');
  await assert.rejects(saveApiKey('claude', { workspaceId: 'default' }), /wrkspc_/);
  await assert.rejects(saveApiKey('telegram', { token: '1:abc/../x', chatId: '5' }), /Bot token/);
  await assert.rejects(saveApiKey('telegram', { token: '1:abc' }), /Sohbet kimliği zorunlu/);
  assert.equal(apiKeyBody.safeParse({ values: { key: 'abc\ndef' } }).success, false);
  assert.equal(apiKeyBody.parse({ values: { key: '  abc ' } }).values.key, 'abc');
});

test('şifresi çözülemeyen kayıt diğer anahtarları etkilemez', { skip }, async () => {
  await saveApiKey('pagespeed', { key: 'pagespeed-test' });
  await query("INSERT INTO api_keys (provider, values_enc) VALUES ('crux', $1)", ['A'.repeat(60)]);
  const list = await listApiKeys();
  assert.equal(list.find((k) => k.provider === 'crux').unreadable, true);
  assert.equal(googleApiKey('crux'), 'pagespeed-test');
});

test('Claude isteği güncel anahtar ve workspace ile gider', { skip }, async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    id: 'msg_1', type: 'message', role: 'assistant', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Merhaba' }],
  }));
  await saveApiKey('claude', { key: 'claude-test-1' });
  assert.equal((await claude.ask('soru', {})).answer, 'Merhaba');
  await saveApiKey('claude', { key: 'claude-test-2', workspaceId: 'wrkspc_test' });
  await claude.ask('soru', {});
  assert.equal(headersOf(fetchMock).get('authorization'), 'Bearer claude-test-1');
  assert.equal(headersOf(fetchMock).has('anthropic-workspace-id'), false);
  assert.equal(headersOf(fetchMock, 1).get('authorization'), 'Bearer claude-test-2');
  assert.equal(headersOf(fetchMock, 1).get('anthropic-workspace-id'), 'wrkspc_test');
});

test("workspace'e bağlı olmayan anahtarda ne yapılacağını söyler", { skip }, async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    type: 'error',
    error: { type: 'invalid_request_error', message: 'This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header with the ID of the workspace to use.' },
  }, { status: 400 }));
  await saveApiKey('claude', { key: 'claude-test-1' });
  await assert.rejects(claude.ask('soru', {}), /Ayarlar.*Workspace ID/);
});
