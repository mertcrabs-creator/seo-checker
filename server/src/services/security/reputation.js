import { Resolver } from 'node:dns/promises';
import { apiKey, googleApiKey } from '../apiKeyService.js';

/**
 * Dış itibar kaynakları. Her kontrol { source, status, ... } döner:
 * status: clean | listed | unknown (sonuç alınamadı) | disabled (anahtar yok) | error
 * Hiçbiri taramayı bozmaz; hata durumunda nedeni sonuçta taşınır.
 */

const errText = (err) => String(err?.message || err).slice(0, 300);

// ------------------------------------------------------------------ Google Safe Browsing (Lookup API v4, ücretsiz)
const SB_TYPES = ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION'];
export const SB_LABELS = {
  MALWARE: 'Zararlı yazılım', SOCIAL_ENGINEERING: 'Kimlik avı / sosyal mühendislik',
  UNWANTED_SOFTWARE: 'İstenmeyen yazılım', POTENTIALLY_HARMFUL_APPLICATION: 'Zararlı olabilecek uygulama',
};

/** @returns {Promise<{source:'safe_browsing', status:string, checked:number, matches:{url:string,threat:string}[], error?:string}>} */
export async function safeBrowsing(urls) {
  const key = googleApiKey('safebrowsing');
  if (!key) return { source: 'safe_browsing', status: 'disabled', checked: 0, matches: [] };
  const list = [...new Set(urls)].slice(0, 2000);
  const matches = [];
  try {
    for (let i = 0; i < list.length; i += 500) {
      const res = await fetch(`https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client: { clientId: 'crabrank-seo', clientVersion: '1.0' },
          threatInfo: {
            threatTypes: SB_TYPES, platformTypes: ['ANY_PLATFORM'], threatEntryTypes: ['URL'],
            threatEntries: list.slice(i, i + 500).map((url) => ({ url })),
          },
        }),
        signal: AbortSignal.timeout(20_000),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = body?.error?.message || `HTTP ${res.status}`;
        const hint = res.status === 403 ? ' (Google Cloud Console’da "Safe Browsing API"yi etkinleştirin)' : '';
        return { source: 'safe_browsing', status: 'error', checked: i, matches, error: `${msg}${hint}`.slice(0, 300) };
      }
      for (const m of body.matches || []) matches.push({ url: m.threat?.url, threat: m.threatType });
    }
    return { source: 'safe_browsing', status: matches.length ? 'listed' : 'clean', checked: list.length, matches };
  } catch (err) {
    return { source: 'safe_browsing', status: 'error', checked: 0, matches, error: errText(err) };
  }
}

// ------------------------------------------------------------------ VirusTotal (ücretsiz plan: dakikada 4, günde 500 istek)
/** @returns {Promise<{source:'virustotal', status:string, stats?:object, engines?:{engine:string,category:string,result:string}[], reputation?:number, analyzedAt?:string, error?:string}>} */
export async function virusTotal(domain) {
  const key = apiKey('virustotal');
  if (!key) return { source: 'virustotal', status: 'disabled' };
  try {
    const res = await fetch(`https://www.virustotal.com/api/v3/domains/${encodeURIComponent(domain)}`, {
      headers: { 'x-apikey': key, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 404) return { source: 'virustotal', status: 'unknown', error: 'Alan adı VirusTotal veritabanında yok' };
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { source: 'virustotal', status: 'error', error: (body?.error?.message || `HTTP ${res.status}`).slice(0, 300) };
    const a = body.data?.attributes || {};
    const stats = a.last_analysis_stats || {};
    const engines = Object.entries(a.last_analysis_results || {})
      .filter(([, r]) => r.category === 'malicious' || r.category === 'suspicious')
      .map(([engine, r]) => ({ engine, category: r.category, result: r.result || r.category }))
      .slice(0, 50);
    return {
      source: 'virustotal',
      status: stats.malicious > 0 || stats.suspicious > 1 ? 'listed' : 'clean',
      stats: {
        malicious: stats.malicious || 0, suspicious: stats.suspicious || 0, harmless: stats.harmless || 0, undetected: stats.undetected || 0,
      },
      engines,
      reputation: a.reputation ?? null,
      analyzedAt: a.last_analysis_date ? new Date(a.last_analysis_date * 1000).toISOString() : null,
    };
  } catch (err) {
    return { source: 'virustotal', status: 'error', error: errText(err) };
  }
}

// ------------------------------------------------------------------ DNS kara listeleri (ücretsiz, anahtarsız)
/**
 * Yanıt kodları listeye göre yorumlanır. Spamhaus ve URIBL, genel DNS çözümleyicilerinden (8.8.8.8, 1.1.1.1 vb.)
 * gelen sorguları reddeder; bu durumda sonuç "unknown" olur (sunucunun kendi çözümleyicisi gerekir).
 */
const DNSBL = [
  {
    source: 'spamhaus_dbl', zone: 'dbl.spamhaus.org',
    parse: (ip) => {
      if (/^127\.255\.255\./.test(ip)) return { status: 'unknown', detail: 'Sorgu reddedildi (genel DNS çözümleyicisi kullanılıyor olabilir)' };
      const map = { 2: 'Spam alan adı', 4: 'Kimlik avı', 5: 'Zararlı yazılım', 6: 'Botnet C&C', 102: 'Spam (ele geçirilmiş site)', 103: 'Yönlendirici (ele geçirilmiş)', 104: 'Kimlik avı (ele geçirilmiş site)', 105: 'Zararlı yazılım (ele geçirilmiş site)', 106: 'Botnet C&C (ele geçirilmiş site)' };
      const code = Number(ip.split('.')[3]);
      return /^127\.0\.1\./.test(ip) ? { status: 'listed', detail: map[code] || `Listede (${ip})` } : { status: 'unknown', detail: `Beklenmeyen yanıt ${ip}` };
    },
  },
  {
    source: 'surbl', zone: 'multi.surbl.org',
    parse: (ip) => {
      const bits = Number(ip.split('.')[3]);
      if (ip === '127.0.0.1') return { status: 'unknown', detail: 'Sorgu reddedildi (kota veya erişim engeli)' };
      const kinds = [[8, 'Kimlik avı'], [16, 'Zararlı yazılım'], [64, 'Kötüye kullanım / spam'], [128, 'Ele geçirilmiş site']].filter(([b]) => bits & b).map(([, l]) => l);
      return kinds.length ? { status: 'listed', detail: kinds.join(', ') } : { status: 'clean' };
    },
  },
  {
    source: 'uribl', zone: 'multi.uribl.com',
    parse: (ip) => {
      const bits = Number(ip.split('.')[3]);
      if (ip === '127.0.0.1') return { status: 'unknown', detail: 'Sorgu reddedildi (genel DNS çözümleyicisi kullanılıyor olabilir)' };
      // 2 = black (spam/zararlı), 4 = grey (toplu e-posta gönderen), 8 = red (yeni spam); yalnızca black zararlı sayılır
      if (bits & 2) return { status: 'listed', detail: 'URIBL black listesi' };
      return { status: 'clean', detail: bits & 4 ? 'Grey listede (toplu e-posta gönderen; zararlı değil)' : undefined };
    },
  },
];

export async function dnsBlacklists(domain) {
  const resolver = new Resolver({ timeout: 5000, tries: 1 });
  return Promise.all(
    DNSBL.map(async ({ source, zone, parse }) => {
      try {
        const ips = await resolver.resolve4(`${domain}.${zone}`);
        return { source, ...parse(ips[0]) };
      } catch (err) {
        if (err.code === 'ENOTFOUND' || err.code === 'ENODATA') return { source, status: 'clean' };
        return { source, status: 'error', error: err.code || errText(err) };
      }
    }),
  );
}
