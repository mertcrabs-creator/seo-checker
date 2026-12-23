/**
 * Bir kerelik aktarım: eskiden .env'de duran dış servis anahtarlarını şifreleyip veritabanına yazar.
 * Panelde zaten kayıtlı olanlara dokunmaz, anahtarları ekrana yazmaz. Kullanım: npm run keys:import
 */
import { pool } from '../src/db/pool.js';
import { hasApiKey, loadApiKeys, saveApiKey } from '../src/services/apiKeyService.js';

const ENV = {
  claude: { key: 'ANTHROPIC_API_KEY', workspaceId: 'ANTHROPIC_WORKSPACE_ID' },
  chatgpt: { key: 'OPENAI_API_KEY' },
  perplexity: { key: 'PERPLEXITY_API_KEY' },
  gemini: { key: 'GEMINI_API_KEY' },
  serpapi: { key: 'SERPAPI_KEY' },
  dataforseo: { login: 'DATAFORSEO_LOGIN', password: 'DATAFORSEO_PASSWORD' },
  bing: { key: 'BING_WEBMASTER_API_KEY' },
  openpagerank: { key: 'OPEN_PAGERANK_API_KEY' },
  pagespeed: { key: 'PAGESPEED_API_KEY' },
  crux: { key: 'CRUX_API_KEY' },
  safebrowsing: { key: 'SAFE_BROWSING_API_KEY' },
  virustotal: { key: 'VIRUSTOTAL_API_KEY' },
  telegram: { token: 'TELEGRAM_BOT_TOKEN', chatId: 'TELEGRAM_CHAT_ID' },
};

try {
  await loadApiKeys();
  for (const [provider, vars] of Object.entries(ENV)) {
    const values = Object.fromEntries(Object.entries(vars).map(([field, name]) => [field, process.env[name]?.trim()]).filter(([, v]) => v));
    if (!Object.keys(values).length) continue;
    if (hasApiKey(provider)) {
      console.log(`${provider}: panelde zaten kayıtlı, atlandı`);
      continue;
    }
    try {
      await saveApiKey(provider, values);
      console.log(`${provider}: aktarıldı`);
    } catch (err) {
      console.log(`${provider}: aktarılamadı (${err.message}), panelden girin`);
    }
  }
} finally {
  await pool.end();
}
