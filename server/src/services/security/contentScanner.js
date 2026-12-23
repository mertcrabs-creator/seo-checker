import net from 'node:net';
import * as cheerio from 'cheerio';
import { normalizeUrl } from '../audit/pageAnalyzer.js';

/**
 * Zararlı yazılım taramasının saf (ağ/DB erişimi olmayan) kısmı: HTML ve JavaScript metninden bulgu üretir.
 * Her bulgu { code, evidence, key } döner; `key` aynı sorunun farklı sayfalardaki tekrarlarını birleştirmek içindir.
 */

// ------------------------------------------------------------------ Alan adı yardımcıları
const SECOND_LEVEL = /^(com|net|org|gov|edu|co|ac|gen|web|biz|info|av|bel|k12|pol|tsk|name|tv|bbs|dr|ltd|plc|me|or|ne|go)\.[a-z]{2}$/;

/** Kayıtlı alan adı (ör. blog.ornek.com.tr → ornek.com.tr). Kamuya açık sonek listesinin pratik bir yaklaşımı. */
export function baseDomain(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h || net.isIP(h)) return h;
  const parts = h.split('.');
  if (parts.length <= 2) return h;
  const lastTwo = parts.slice(-2).join('.');
  return parts.slice(SECOND_LEVEL.test(lastTwo) ? -3 : -2).join('.');
}

export const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};

export const isOwnHost = (host, ownBase) => Boolean(host) && baseDomain(host) === ownBase;

// ------------------------------------------------------------------ İmzalar
export const SPAM_TERMS = /\b(viagra|cialis|levitra|kamagra|tramadol|xanax|phentermine|replica (?:watch|watches|rolex)|payday loans?|casino|canlı casino|slot (?:oyna|siteleri|oyunları|games?)|canlı bahis|bahis siteleri|kaçak bahis|deneme bonusu|free ?spins?|bet siteleri|escort|porno|porn|xxx|sex ?shop)\b/gi;
const DEFACE = /h[a4]ck[e3]d\s+by|defaced\s+by|owned\s+by\s+\S+\s+(?:team|crew)|was\s+here\s+h[a4]ck/i;
const KANA = /[぀-ヿ]/g;
const HIDDEN_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?\s*(?:;|$)|font-size\s*:\s*0(?:px)?\s*(?:;|$)|(?:left|top|text-indent)\s*:\s*-\d{3,}px|(?:width|height)\s*:\s*0(?:px)?\s*;[^"]*overflow\s*:\s*hidden/i;
const SUSPICIOUS_TLD = /\.(tk|ml|ga|cf|gq|top|xyz|pw|click|su|icu|buzz|cyou|rest|monster|cam|work|loan|zip|mov|bond|sbs)$/i;
export const hasSuspiciousTld = (host) => SUSPICIOUS_TLD.test(host);

/** Gizli iframe veya gizli bağlantılarda olağan sayılan servisler (GTM noscript, reCAPTCHA, sosyal ağ ikonları). */
const BENIGN_HIDDEN = new Set([
  'googletagmanager.com', 'doubleclick.net', 'google.com', 'googlesyndication.com', 'gstatic.com', 'recaptcha.net', 'facebook.com',
  'hotjar.com', 'bing.com', 'clarity.ms', 'yandex.ru', 'yandex.com.tr', 'twitter.com', 'x.com', 'instagram.com', 'linkedin.com',
  'youtube.com', 'pinterest.com', 'tiktok.com', 'whatsapp.com', 'wa.me', 't.me', 'apple.com', 'linktr.ee', 'cloudflare.com',
]);
/** Kart alanı okuyan meşru ödeme sağlayıcıları (skimmer kuralında dış adres sayılmaz). */
const PAYMENT_HOSTS = new Set([
  'stripe.com', 'stripe.network', 'braintreegateway.com', 'braintree-api.com', 'paypal.com', 'paypalobjects.com', 'adyen.com', 'checkout.com',
  'squareup.com', 'klarna.com', 'iyzipay.com', 'iyzico.com', 'paytr.com', 'param.com.tr', 'sipay.com.tr', 'payu.com', 'mollie.com',
  'authorize.net', 'worldpay.com', 'google.com', 'gstatic.com', 'apple.com', 'shopify.com', 'shopifycdn.com',
]);

const JS_RULES = [
  { code: 'cryptominer', re: /coinhive|coin-hive|cryptonight|coinimp|crypto-?loot|webminerpool|deepminer|jsecoin|minero\.cc|monerominer|webmr\.js|\bminer\.start\s*\(/i },
  { code: 'js_eval_decode', re: /\b(?:eval|Function|setTimeout|setInterval)\s*\(\s*(?:window\.|self\.)?(?:atob|unescape|decodeURIComponent|escape|String\.fromCharCode)\s*\(/ },
  { code: 'js_eval_decode', re: /\bnew\s+Function\s*\(\s*(?:window\.)?(?:atob|unescape|decodeURIComponent)\s*\(/ },
  { code: 'js_packer', re: /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)/ },
  { code: 'js_charcode_chain', re: /String\.fromCharCode\s*\(\s*(?:\d{2,3}\s*,\s*){40,}/ },
  { code: 'js_hex_blob', re: /(?:\\x[0-9a-f]{2}){60,}|(?:\\u00[0-9a-f]{2}){60,}/i },
  { code: 'js_atob_blob', re: /atob\s*\(\s*['"`][A-Za-z0-9+/=]{400,}['"`]/ },
  { code: 'js_document_write_script', re: /document\.write(?:ln)?\s*\(\s*(?:unescape\s*\(|['"`][^'"`]{0,200}<script[^>]+src)/i },
];

const REFERRER_REDIRECT = /document\.referrer[\s\S]{0,400}?(?:google|bing|yahoo|yandex|duckduckgo)[\s\S]{0,400}?location|(?:google|bing|yahoo|yandex)[\s\S]{0,200}?document\.referrer[\s\S]{0,400}?location/i;
const JS_LOCATION = /(?:(?:window|document|top|self|parent)\.)?location(?:\.href)?\s*=\s*['"`](https?:\/\/[^'"`\s]+)['"`]|location\.(?:replace|assign)\s*\(\s*['"`](https?:\/\/[^'"`\s]+)['"`]/g;
const CARD_FIELD = /cc_?number|card_?number|cardnumber|cc-number|card-number|\bcvv\b|\bcvc\b|card\[number\]|billing\[cc|payment\[cc_/i;
const EXFIL = /new\s+Image\s*\(\s*\)|sendBeacon|fetch\s*\(|XMLHttpRequest|new\s+WebSocket/;
const OBFUSCATION = /atob\s*\(|btoa\s*\(|fromCharCode|\\x[0-9a-f]{2}/i;
const URL_LITERAL = /https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi;

/** Eşleşmenin çevresinden tek satırlık kanıt parçası. */
export function snippet(text, index, len = 160) {
  const start = Math.max(0, index - 40);
  return text.slice(start, start + len).replace(/\s+/g, ' ').trim();
}

const shortKey = (s) => s.replace(/\s+/g, '').slice(0, 80);

/**
 * JavaScript metninde zararlı kod imzaları (satır içi script veya site üzerindeki .js dosyası).
 * @returns {{code:string, evidence:string, key:string}[]}
 */
export function analyzeJs(code, ownBase) {
  const out = [];
  if (!code) return out;
  const seen = new Set();
  for (const rule of JS_RULES) {
    if (seen.has(rule.code)) continue;
    const m = rule.re.exec(code);
    if (!m) continue;
    seen.add(rule.code);
    const evidence = snippet(code, m.index);
    out.push({ code: rule.code, evidence, key: shortKey(evidence) });
  }

  const ref = REFERRER_REDIRECT.exec(code);
  if (ref) {
    const evidence = snippet(code, ref.index, 220);
    out.push({ code: 'js_referrer_redirect', evidence, key: shortKey(evidence) });
  }

  if (CARD_FIELD.test(code) && EXFIL.test(code) && OBFUSCATION.test(code)) {
    for (const m of code.matchAll(URL_LITERAL)) {
      const host = m[1].toLowerCase();
      if (isOwnHost(host, ownBase) || PAYMENT_HOSTS.has(baseDomain(host))) continue;
      out.push({ code: 'skimmer', evidence: `Veri gönderilen adres: ${host} · ${snippet(code, m.index, 120)}`, key: host });
      break;
    }
  }
  return out;
}

const parseDim = (v) => {
  const n = Number.parseInt(String(v ?? '').trim(), 10);
  return Number.isFinite(n) ? n : null;
};

function isHiddenEl($, el) {
  for (let cur = $(el); cur.length && cur[0].type === 'tag'; cur = cur.parent()) {
    if (cur.attr('hidden') !== undefined) return true;
    if (HIDDEN_STYLE.test(cur.attr('style') || '')) return true;
    if (cur.is('body,html')) break;
  }
  return false;
}

/**
 * Bir HTML sayfasını analiz eder.
 * @param {string} html
 * @param {string} pageUrl  sayfanın son (yönlendirme sonrası) adresi
 * @param {string} ownBase  sitenin kayıtlı alan adı
 * @param {{skipSpamKeywords?: boolean}} opts  site konusu bahis/ilaç vb. ise yoğunluk kuralı atlanır
 * @returns {{findings:object[], links:string[], scripts:{url:string,host:string,own:boolean,insecure:boolean}[],
 *   iframes:string[], title:string, spamCount:number, lang:string}}
 */
export function analyzeHtml(html, pageUrl, ownBase, opts = {}) {
  const $ = cheerio.load(html);
  const findings = [];
  const add = (code, evidence, key = code) => findings.push({ code, evidence: String(evidence).slice(0, 500), key: String(key).slice(0, 200) });
  const pageHttps = pageUrl.startsWith('https:');
  const lang = ($('html').attr('lang') || '').toLowerCase();
  const title = $('title').first().text().trim().slice(0, 300);

  // Tahrif (deface)
  const heading = `${title} ${$('h1').first().text()}`;
  const deface = DEFACE.exec(heading);
  if (deface) add('defacement', snippet(heading, deface.index), 'deface');

  // Meta refresh → dış site
  $('meta[http-equiv]').each((_, el) => {
    if (String($(el).attr('http-equiv')).toLowerCase() !== 'refresh') return;
    const m = /url\s*=\s*['"]?([^'";\s]+)/i.exec($(el).attr('content') || '');
    const target = m && normalizeUrl(m[1], pageUrl);
    if (target && !isOwnHost(hostOf(target), ownBase)) add('meta_refresh_external', `→ ${target}`, hostOf(target));
  });

  // CMS sürümü
  const gen = $('meta[name="generator" i]').attr('content') || '';
  if (/\d+\.\d+/.test(gen)) add('generator_version', gen.slice(0, 120), 'generator');

  // Script'ler
  const scripts = [];
  const inline = [];
  $('script').each((_, el) => {
    const src = $(el).attr('src');
    if (src) {
      const url = normalizeUrl(src, pageUrl);
      if (!url) return;
      const host = hostOf(url);
      scripts.push({ url, host, own: isOwnHost(host, ownBase), insecure: pageHttps && url.startsWith('http:') });
    } else {
      const type = ($(el).attr('type') || '').toLowerCase();
      if (!type || type.includes('javascript') || type === 'module') inline.push($(el).html() || '');
    }
  });
  for (const s of scripts) {
    if (s.own) {
      if (s.insecure) add('insecure_script', s.url, s.url);
      continue;
    }
    if (net.isIP(s.host)) add('script_ip_host', s.url, s.host);
    else if (SUSPICIOUS_TLD.test(s.host)) add('script_suspicious_tld', s.url, s.host);
    if (s.insecure) add('insecure_script', s.url, s.host);
  }

  // Satır içi script'ler
  const inlineText = inline.join('\n;\n');
  for (const f of analyzeJs(inlineText, ownBase)) findings.push(f);
  for (const m of inlineText.matchAll(JS_LOCATION)) {
    const target = m[1] || m[2];
    const host = hostOf(target);
    if (host && !isOwnHost(host, ownBase)) {
      add('js_redirect_external', snippet(inlineText, m.index), host);
      break;
    }
  }

  // Gizli iframe
  const iframes = [];
  $('iframe[src]').each((_, el) => {
    const url = normalizeUrl($(el).attr('src'), pageUrl);
    if (!url) return;
    iframes.push(url);
    const host = hostOf(url);
    if (isOwnHost(host, ownBase) || BENIGN_HIDDEN.has(baseDomain(host))) return;
    const w = parseDim($(el).attr('width'));
    const h = parseDim($(el).attr('height'));
    const tiny = (w !== null && w <= 1) || (h !== null && h <= 1);
    if (tiny || isHiddenEl($, el)) add('hidden_iframe', `<iframe src="${url}"${w !== null ? ` width="${w}"` : ''}${h !== null ? ` height="${h}"` : ''}>`, host);
  });

  // Bağlantılar: iç bağlantılar taramaya, gizli dış bağlantılar spam analizine
  const links = [];
  const hiddenExternal = [];
  const hiddenSpam = [];
  $('a[href]').each((_, el) => {
    const url = normalizeUrl($(el).attr('href'), pageUrl);
    if (!url) return;
    const host = hostOf(url);
    if (isOwnHost(host, ownBase)) {
      links.push(url);
      return;
    }
    if (BENIGN_HIDDEN.has(baseDomain(host)) || !isHiddenEl($, el)) return;
    const text = `${$(el).text()} ${url}`;
    SPAM_TERMS.lastIndex = 0;
    if (SPAM_TERMS.test(text)) hiddenSpam.push(`${$(el).text().trim().slice(0, 60)} → ${host}`);
    else hiddenExternal.push(host);
  });
  if (hiddenSpam.length >= 2) add('hidden_spam_links', `${hiddenSpam.length} gizli bağlantı: ${hiddenSpam.slice(0, 4).join(' · ')}`, 'hidden_spam');
  if (new Set(hiddenExternal).size >= 5) add('hidden_links', `${hiddenExternal.length} gizli dış bağlantı: ${[...new Set(hiddenExternal)].slice(0, 6).join(', ')}`, 'hidden_links');

  // Görünür metin: spam terimleri ve Japonca spam
  $('script,style,noscript,template,svg').remove();
  const text = $('body').text().replace(/\s+/g, ' ');
  const terms = text.match(SPAM_TERMS) || [];
  if (!opts.skipSpamKeywords && terms.length >= 6) {
    const uniq = [...new Set(terms.map((t) => t.toLowerCase()))];
    const i = text.search(SPAM_TERMS);
    add('spam_keywords', `${terms.length} geçiş (${uniq.slice(0, 6).join(', ')}): “${snippet(text, i, 140)}”`, uniq.sort().join(','));
  }
  const kana = (text.match(KANA) || []).length;
  if (kana >= 150 && !lang.startsWith('ja')) {
    const i = text.search(KANA);
    add('japanese_spam', `${kana} Japonca karakter (sayfa dili: ${lang || 'belirtilmemiş'}): “${snippet(text, i, 100)}”`, 'kana');
  }

  return { findings, links, scripts, iframes, title, spamCount: terms.length, lang };
}

/** Basit metin karşılaştırması için: başlık + spam terim sayısı. */
export function pageFingerprint(html) {
  const $ = cheerio.load(html || '');
  $('script,style,noscript').remove();
  const text = $('body').text();
  return { title: $('title').first().text().trim().slice(0, 200), spam: (text.match(SPAM_TERMS) || []).length, length: text.length };
}