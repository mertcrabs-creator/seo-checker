import Anthropic from '@anthropic-ai/sdk';
import { config } from '../../config.js';
import { apiKey, hasApiKey } from '../apiKeyService.js';

/**
 * Yapay zekâ asistanlarına web araması açık şekilde soru sorar ve yanıtı ortak biçime çevirir:
 * { answer, sources: [{ url, title }] }. Kaynaklar, asistanın yanıtta atıf yaptığı sayfalardır
 * (atıf yoksa aramada okuduğu sonuçlar). Soru, gerçek bir kullanıcının sorduğu gibi sistem talimatı olmadan gönderilir.
 */

const TIMEOUT_MS = 180_000;
const MAX_ANSWER = 20_000;

const providerError = (label, message) => Object.assign(new Error(`${label}: ${message}`), { code: 'EPROVIDER' });

/** Dış API çağrısı; hata gövdesinden kısa bir özet döner (anahtar asla loglanmaz). */
async function postJson(label, url, headers, body) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw providerError(label, err.name === 'TimeoutError' ? 'zaman aşımı' : 'bağlantı kurulamadı');
  }
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 300);
    try {
      const j = JSON.parse(text);
      detail = j.error?.message || j.message || j.detail || detail;
    } catch { /* düz metin */ }
    throw providerError(label, `HTTP ${res.status} ${String(detail).slice(0, 300)}`);
  }
  return JSON.parse(text);
}

const uniqueSources = (list) => {
  const seen = new Map();
  for (const s of list) {
    if (!s?.url || !/^https?:\/\//i.test(s.url) || seen.has(s.url)) continue;
    seen.set(s.url, { url: s.url, title: s.title ? String(s.title).slice(0, 300) : null });
  }
  return [...seen.values()].slice(0, 40);
};
const result = (answer, sources) => ({ answer: String(answer || '').trim().slice(0, MAX_ANSWER), sources: uniqueSources(sources) });

// ------------------------------------------------------------------ Claude (Anthropic SDK)
// Anahtar panelden değişebildiği için istemci her soruda güncel anahtarla kurulur
const claudeClient = (workspaceId) => new Anthropic({
  apiKey: apiKey('claude'),
  timeout: TIMEOUT_MS,
  maxRetries: 2,
  // Tek bir workspace'e bağlı olmayan anahtarlar hangi workspace'in kullanılacağını ister
  ...(workspaceId && { defaultHeaders: { 'anthropic-workspace-id': workspaceId } }),
});

function claudeErrorMessage(err, workspaceId) {
  if (err.status === 400 && !workspaceId && /anthropic-workspace-id/.test(err.message)) {
    return "API anahtarı bir workspace'e bağlı değil. Ayarlar → API anahtarları bölümünde Claude için Workspace ID girin veya workspace'e bağlı bir anahtar kaydedin.";
  }
  return `HTTP ${err.status ?? '-'} ${err.message}`.slice(0, 400);
}

async function askClaude(prompt, { iso2 }) {
  const tool = { type: 'web_search_20260209', name: 'web_search', max_uses: 5 };
  if (iso2) tool.user_location = { type: 'approximate', country: iso2 };
  const workspaceId = apiKey('claude', 'workspaceId');
  const client = claudeClient(workspaceId);
  const messages = [{ role: 'user', content: prompt }];
  const blocks = [];
  let res;
  // Sunucu tarafı araç döngüsü uzarsa pause_turn döner; yanıtı geri gönderip devam ettirilir
  for (let turn = 0; turn < 4; turn++) {
    try {
      res = await client.beta.messages.create({
        model: config.ai.claude.model,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low' },
        tools: [tool],
        messages,
      });
    } catch (err) {
      if (err instanceof Anthropic.APIError) throw providerError('Claude', claudeErrorMessage(err, workspaceId));
      throw err;
    }
    blocks.push(...res.content);
    if (res.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: res.content });
  }
  if (res.stop_reason === 'refusal') throw providerError('Claude', 'yanıt vermeyi reddetti');

  const cited = [];
  const searched = [];
  for (const b of blocks) {
    if (b.type === 'text') for (const c of b.citations || []) if (c.type === 'web_search_result_location') cited.push(c);
    // Hata durumunda content bir liste değil, hata nesnesidir
    if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) searched.push(...b.content.filter((r) => r.type === 'web_search_result'));
  }
  const answer = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return { ...result(answer, cited.length ? cited : searched), model: res.model };
}

// ------------------------------------------------------------------ ChatGPT (OpenAI Responses API)
async function askOpenAI(prompt, { iso2 }) {
  const tool = { type: 'web_search' };
  if (iso2) tool.user_location = { type: 'approximate', country: iso2 };
  const data = await postJson('ChatGPT', 'https://api.openai.com/v1/responses', { Authorization: `Bearer ${apiKey('chatgpt')}` }, {
    model: config.ai.openai.model,
    input: prompt,
    tools: [tool],
  });
  const parts = (data.output || []).filter((o) => o.type === 'message').flatMap((m) => m.content || []).filter((c) => c.type === 'output_text');
  const cites = parts.flatMap((p) => (p.annotations || []).filter((a) => a.type === 'url_citation'));
  return { ...result(parts.map((p) => p.text).join('\n'), cites), model: data.model || config.ai.openai.model };
}

// ------------------------------------------------------------------ Perplexity (Agent API)
async function askPerplexity(prompt, { iso2 }) {
  const tool = { type: 'web_search' };
  if (iso2) tool.user_location = { country: iso2 };
  const body = { input: prompt, tools: [tool] };
  if (config.ai.perplexity.model) body.model = config.ai.perplexity.model;
  else body.effort = 'fast';
  const data = await postJson('Perplexity', 'https://api.perplexity.ai/v1/agent', { Authorization: `Bearer ${apiKey('perplexity')}` }, body);
  const output = data.output || [];
  const searched = output.filter((o) => o.type === 'search_results').flatMap((o) => o.results || []);
  if (!searched.length && Array.isArray(data.results)) searched.push(...data.results);
  const parts = output.filter((o) => o.type === 'message').flatMap((m) => m.content || []).filter((c) => c.type === 'output_text');
  const cites = parts.flatMap((p) => (p.annotations || []).filter((a) => a.url));
  return { ...result(parts.map((p) => p.text).join('\n') || data.output_text, cites.length ? cites : searched), model: data.model || 'perplexity' };
}

// ------------------------------------------------------------------ Gemini (Interactions API + Google Search)
async function askGemini(prompt) {
  const data = await postJson('Gemini', 'https://generativelanguage.googleapis.com/v1beta/interactions', { 'x-goog-api-key': apiKey('gemini') }, {
    model: config.ai.gemini.model,
    input: prompt,
    tools: [{ type: 'google_search' }],
    store: false,
  });
  const outputs = (data.steps || []).filter((s) => s.type === 'model_output');
  const parts = outputs.flatMap((s) => (Array.isArray(s.content) ? s.content : [{ type: 'text', text: s.text }])).filter((c) => c?.type === 'text');
  const cites = parts.flatMap((p) => (p.annotations || []).filter((a) => a.type === 'url_citation'));
  return { ...result(parts.map((p) => p.text).join('\n') || data.output_text, cites), model: data.model || config.ai.gemini.model };
}

export const PROVIDERS = [
  { key: 'chatgpt', label: 'ChatGPT', cfg: () => config.ai.openai, ask: askOpenAI },
  { key: 'claude', label: 'Claude', cfg: () => config.ai.claude, ask: askClaude },
  { key: 'perplexity', label: 'Perplexity', cfg: () => config.ai.perplexity, ask: askPerplexity },
  { key: 'gemini', label: 'Gemini', cfg: () => config.ai.gemini, ask: askGemini },
];

export const enabledProviders = () => PROVIDERS.filter((p) => hasApiKey(p.key));

/** Gemini atıfları Google yönlendirme adresi olabilir; o durumda başlık alan adını taşır. */
export function sourceHost(source) {
  try {
    const host = new URL(source.url).hostname.toLowerCase();
    if (/(^|\.)vertexaisearch\.cloud\.google\.com$|(^|\.)google\.com$/.test(host) && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(source.title || '')) {
      return source.title.toLowerCase();
    }
    return host;
  } catch {
    return null;
  }
}
