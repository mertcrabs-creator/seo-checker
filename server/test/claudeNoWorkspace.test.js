import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.ANTHROPIC_API_KEY = 'test-key';
process.env.ANTHROPIC_WORKSPACE_ID = '';
await import('./helpers.js');
const { PROVIDERS } = await import('../src/services/ai/providers.js');
const claude = PROVIDERS.find((p) => p.key === 'claude');

test("workspace'e bağlı olmayan anahtarda ne yapılacağını söyler, başlık göndermez", async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    type: 'error',
    error: { type: 'invalid_request_error', message: 'This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header with the ID of the workspace to use.' },
  }, { status: 400 }));
  await assert.rejects(claude.ask('soru', {}), /ANTHROPIC_WORKSPACE_ID/);
  assert.equal(new Headers(fetchMock.mock.calls[0].arguments[1].headers).has('anthropic-workspace-id'), false);
});
