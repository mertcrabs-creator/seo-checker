import { query } from '../db/pool.js';
import { decrypt, encrypt } from '../utils/crypto.js';
import { badRequest } from '../utils/httpError.js';

/**
 * Dış servis anahtarları (kurulum geneli): panelden girilir, veritabanında şifreli durur, ortam değişkeninden okunmaz.
 * Çözülmüş hâlleri bellekte tutulur; açılışta yüklenir, kaydedince yenilenir (yeniden başlatma gerekmez).
 * secret alanların arayüze yalnızca son 4 karakteri döner.
 */
const key = { name: 'key', label: 'API anahtarı', secret: true, required: true };

export const API_KEY_PROVIDERS = {
  claude: [key, { name: 'workspaceId', label: 'Workspace ID', pattern: /^wrkspc_[A-Za-z0-9_-]+$/, hint: '"wrkspc_" ile başlamalı' }],
  chatgpt: [key],
  perplexity: [key],
  gemini: [key],
  serpapi: [key],
  dataforseo: [{ name: 'login', label: 'API kullanıcı adı', required: true }, { name: 'password', label: 'API şifresi', secret: true, required: true }],
  bing: [key],
  openpagerank: [key],
  pagespeed: [key],
  crux: [key],
  safebrowsing: [key],
  virustotal: [key],
  telegram: [
    { name: 'token', label: 'Bot token', secret: true, required: true, pattern: /^\d+:[A-Za-z0-9_-]+$/, hint: '123456:ABC… biçiminde olmalı' },
    { name: 'chatId', label: 'Sohbet kimliği', required: true, pattern: /^(-?\d+|@\w+)$/, hint: 'sayı veya @kanaladi olmalı' },
  ],
};

let cache = new Map();

export const apiKey = (provider, field = 'key') => cache.get(provider)?.values[field] || '';
export const hasApiKey = (provider) => API_KEY_PROVIDERS[provider].every((f) => !f.required || apiKey(provider, f.name));

/** Google Cloud anahtarları: ayrı anahtar girilmemişse aynı projedeki PageSpeed anahtarı denenir (API o projede etkin olmalı). */
export const googleApiKey = (provider) => apiKey(provider) || apiKey('pagespeed');

export async function loadApiKeys() {
  const { rows } = await query('SELECT provider, values_enc, updated_at FROM api_keys');
  cache = new Map(rows.map((r) => {
    let values = {};
    try {
      values = JSON.parse(decrypt(r.values_enc));
    } catch {
      console.error(`[api-keys] ${r.provider} anahtarı çözülemedi (ENCRYPTION_KEY değişmiş olabilir), panelden yeniden girilmeli`);
    }
    return [r.provider, { values, updatedAt: r.updated_at }];
  }));
}

export async function listApiKeys() {
  await loadApiKeys();
  return Object.entries(API_KEY_PROVIDERS).map(([provider, fields]) => ({
    provider,
    configured: hasApiKey(provider),
    unreadable: cache.has(provider) && !hasApiKey(provider),
    updatedAt: cache.get(provider)?.updatedAt || null,
    fields: fields.map(({ name, label, secret = false, required = false }) => {
      const value = apiKey(provider, name);
      return { name, label, secret, required, ...(secret ? { last4: value ? value.slice(-4) : null } : { value }) };
    }),
  }));
}

/** Gönderilmeyen veya boş bırakılan zorunlu alan kayıtlı değerini korur; isteğe bağlı alan boş gönderilirse silinir. */
export async function saveApiKey(provider, input) {
  await loadApiKeys();
  const values = {};
  for (const f of API_KEY_PROVIDERS[provider]) {
    const sent = input[f.name];
    const value = sent || (f.required || sent === undefined ? apiKey(provider, f.name) : '');
    if (!value && f.required) throw badRequest(`${f.label} zorunlu`);
    if (sent && f.pattern && !f.pattern.test(sent)) throw badRequest(`${f.label} ${f.hint}`);
    if (value) values[f.name] = value;
  }
  await query(
    `INSERT INTO api_keys (provider, values_enc) VALUES ($1, $2)
     ON CONFLICT (provider) DO UPDATE SET values_enc = EXCLUDED.values_enc, updated_at = now()`,
    [provider, encrypt(JSON.stringify(values))],
  );
  await loadApiKeys();
}

export async function deleteApiKey(provider) {
  await query('DELETE FROM api_keys WHERE provider = $1', [provider]);
  await loadApiKeys();
}
