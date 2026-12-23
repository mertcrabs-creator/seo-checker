import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.ANTHROPIC_API_KEY = 'test-key';
process.env.ANTHROPIC_WORKSPACE_ID = ' wrkspc_test ';
await import('./helpers.js');
const { PROVIDERS } = await import('../src/services/ai/providers.js');
const claude = PROVIDERS.find((p) => p.key === 'claude');

test('workspace kimliği Claude isteğine başlık olarak eklenir', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    id: 'msg_1', type: 'message', role: 'assistant', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Merhaba' }],
  }));
  assert.equal((await claude.ask('soru', {})).answer, 'Merhaba');
  assert.equal(new Headers(fetchMock.mock.calls[0].arguments[1].headers).get('anthropic-workspace-id'), 'wrkspc_test');
});
