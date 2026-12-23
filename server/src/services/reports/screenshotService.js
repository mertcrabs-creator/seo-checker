import { apiKey, hasApiKey } from '../apiKeyService.js';
import { query } from '../../db/pool.js';
import { pagespeedQueue } from '../jobQueue.js';

/**
 * Rapor için sayfa ekran görüntüsü. Kendi headless tarayıcımız olmadığından sırayla birkaç kaynak denenir;
 * biri başarısız olursa (kota, zaman aşımı, bot koruması, Lighthouse hatası) bir sonrakine geçilir:
 *   1) PageSpeed API Lighthouse "final-screenshot" (masaüstü, sonra mobil)
 *   2) WordPress mShots   3) thum.io   4) Microlink
 * Sonuç data URI olarak saklanır; böylece rapor/PDF harici servise bağımlı kalmaz.
 */
const PSI_URL = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';
const FRESH_MS = 7 * 24 * 3600 * 1000;
const FAILED_RETRY_MS = 3 * 60 * 1000;
const MAX_BYTES = 1.5 * 1024 * 1024;
const MIN_BYTES = 6 * 1024; // daha küçükse büyük ihtimalle "yükleniyor" / hata görseli
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function psi(url, strategy) {
  const params = new URLSearchParams({ url, strategy, category: 'performance', locale: 'tr' });
  if (hasApiKey('pagespeed')) params.set('key', apiKey('pagespeed'));
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${PSI_URL}?${params}`, { signal: AbortSignal.timeout(90_000) });
    const data = await res.json().catch(() => ({}));
    if ((res.status === 429 || res.status >= 500) && attempt === 0) {
      await sleep(4000);
      continue;
    }
    if (!res.ok) throw new Error(data?.error?.message || `PageSpeed ${res.status}`);
    const image = data.lighthouseResult?.audits?.['final-screenshot']?.details?.data;
    if (typeof image !== 'string' || !image.startsWith('data:image/')) throw new Error('PageSpeed görüntü döndürmedi');
    return image;
  }
  throw new Error('PageSpeed yanıt vermedi');
}

/** Görsel adresini indirip data URI'ye çevirir; görsel değilse veya yer tutucu boyutundaysa null. */
async function download(src, timeout = 60_000) {
  const res = await fetch(src, { headers: { 'user-agent': UA, accept: 'image/*' }, redirect: 'follow', signal: AbortSignal.timeout(timeout) });
  const type = (res.headers.get('content-type') || '').split(';')[0].trim();
  if (!res.ok || !/^image\/(jpeg|png|webp)$/.test(type)) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < MIN_BYTES || buf.length > MAX_BYTES) return null;
  return `data:${type};base64,${buf.toString('base64')}`;
}

async function mshots(url) {
  // İlk istekte görüntü üretilir, bu sırada GIF yer tutucu döner; hazır olana kadar yoklanır
  const src = `https://s.wordpress.com/mshots/v1/${encodeURIComponent(url)}?w=1280&h=800`;
  for (let i = 0; i < 8; i++) {
    const image = await download(src, 30_000).catch(() => null);
    if (image) return image;
    await sleep(6000);
  }
  throw new Error('mShots zaman aşımı');
}

async function thumio(url) {
  const image = await download(`https://image.thum.io/get/width/1280/crop/800/noanimate/${url}`, 90_000);
  if (!image) throw new Error('thum.io görüntü döndürmedi');
  return image;
}

async function microlink(url) {
  const params = new URLSearchParams({ url, screenshot: 'true', meta: 'false', embed: 'screenshot.url', 'viewport.width': '1280', 'viewport.height': '800', type: 'jpeg' });
  const image = await download(`https://api.microlink.io/?${params}`, 90_000);
  if (!image) throw new Error('Microlink görüntü döndürmedi');
  return image;
}

const PROVIDERS = [
  ['psi-desktop', (u) => psi(u, 'desktop')],
  ['mshots', mshots],
  ['thumio', thumio],
  ['psi-mobile', (u) => psi(u, 'mobile')],
  ['microlink', microlink],
];

async function capture(domainId, url) {
  await query("UPDATE report_screenshots SET status = 'running', updated_at = now() WHERE domain_id = $1 AND url = $2", [domainId, url]);
  const errors = [];
  for (const [name, fn] of PROVIDERS) {
    try {
      const image = await fn(url);
      await query(
        "UPDATE report_screenshots SET status = 'completed', image = $3, error = NULL, captured_at = now(), updated_at = now() WHERE domain_id = $1 AND url = $2",
        [domainId, url, image],
      );
      return;
    } catch (err) {
      errors.push(`${name}: ${err.message}`);
    }
  }
  // Eski bir görüntü varsa korunur (status completed kalır), yoksa failed olarak işaretlenip sonra tekrar denenir
  await query(
    `UPDATE report_screenshots SET status = CASE WHEN image IS NOT NULL THEN 'completed' ELSE 'failed' END,
            error = $3, updated_at = now() WHERE domain_id = $1 AND url = $2`,
    [domainId, url, errors.join(' | ').slice(0, 500)],
  );
}

export async function getScreenshots(domainId, urls) {
  if (!urls.length) return {};
  try {
    const { rows } = await query(
      'SELECT url, status, image, captured_at, updated_at FROM report_screenshots WHERE domain_id = $1 AND url = ANY($2::text[])',
      [domainId, urls],
    );
    return Object.fromEntries(rows.map((r) => [r.url, r]));
  } catch (err) {
    // Migration henüz uygulanmadıysa rapor görüntüsüz de açılabilsin
    if (err.code === '42P01') return {};
    throw err;
  }
}

/** Görüntü yeniden alınmalı mı: hiç yok, eski veya başarısız denemenin üzerinden biraz zaman geçmiş. */
function needsCapture(s, force) {
  if (!s) return true;
  if (s.status === 'failed') return Date.now() - new Date(s.updated_at).getTime() > FAILED_RETRY_MS;
  if (s.status === 'queued' || s.status === 'running') return true; // süreç yeniden başladıysa kuyruk kaybolmuştur
  if (force || !s.image) return true;
  return Date.now() - new Date(s.captured_at).getTime() > FRESH_MS;
}

/** Eksik, başarısız veya bir haftadan eski görüntüleri kuyruğa alır; kuyruğa alınan sayıyı döner. */
export async function queueScreenshots(domainId, urls, { force = false } = {}) {
  const existing = await getScreenshots(domainId, urls);
  let queued = 0;
  for (const url of urls) {
    const key = `shot:${domainId}:${url}`;
    if (pagespeedQueue.has(key) || !needsCapture(existing[url], force)) continue;
    // Mevcut görüntü yenilenirken eskisi gösterilmeye devam eder (image silinmez)
    await query(
      `INSERT INTO report_screenshots (domain_id, url, status) VALUES ($1, $2, 'queued')
       ON CONFLICT (domain_id, url) DO UPDATE SET status = 'queued', updated_at = now()`,
      [domainId, url],
    );
    pagespeedQueue.add(key, () => capture(domainId, url));
    queued++;
  }
  return queued;
}
