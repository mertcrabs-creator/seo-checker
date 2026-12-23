import { config } from '../../config.js';
import { query } from '../../db/pool.js';
import { badRequest, notFound } from '../../utils/httpError.js';
import { hasApiKey } from '../apiKeyService.js';
import { enabledProviders, PROVIDERS, sourceHost } from '../ai/providers.js';
import { slugify } from '../audit/keywordExtractor.js';
import { anyIso2 } from '../rankings/countryLanguages.js';

/**
 * Yapay zekâ görünürlüğü (prompt takibi): tanımlı sorular düzenli olarak (varsayılan haftalık) ChatGPT, Claude,
 * Perplexity ve Gemini'ye web araması açık şekilde sorulur. Her yanıtta markanın anılıp anılmadığı, kaçıncı sırada
 * anıldığı, sitenin kaynak gösterilip gösterilmediği ve rakiplerin durumu kaydedilir.
 */

const bare = (h) => String(h || '').toLowerCase().replace(/^www\./, '');
const label = (host) => bare(host).split('.')[0];
// Büyük/küçük harf, aksan, boşluk ve tire farkı yok sayılır: "Smile Hair Clinic" = "smilehairclinic"
const compact = (s) =>
  String(s || '').toLowerCase().replace(/ı/g, 'i').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]/gu, '');
const sameSite = (host, site) => Boolean(host) && (host === site || host.endsWith(`.${site}`));

/** Markanın aranacağı adlar: kullanıcı tanımlıysa onlar + alan adı etiketi (çok kısaysa yanlış pozitif vermesin diye atlanır). */
function brandTerms(hostname, custom = []) {
  const terms = custom.map(compact).filter(Boolean);
  const own = compact(label(hostname));
  if (own.length >= 4) terms.push(own);
  return [...new Set(terms)];
}

const firstIndex = (text, terms) => terms.reduce((best, t) => {
  const i = text.indexOf(t);
  return i >= 0 && (best < 0 || i < best) ? i : best;
}, -1);

/** Yanıtı marka ve rakiplere göre değerlendirir. */
export function analyze(answer, sources, own, rivals) {
  const text = compact(answer);
  const hosts = sources.map(sourceHost);
  const entries = [own, ...rivals].map((b) => ({
    name: b.name,
    domain: b.domain,
    own: b === own,
    position: firstIndex(text, b.terms),
    cited: hosts.some((h) => sameSite(h, b.domain)),
  }));
  const mentioned = entries.filter((e) => e.position >= 0).sort((a, b) => a.position - b.position);
  const ownEntry = entries[0];
  const rank = mentioned.indexOf(ownEntry);
  return {
    mentioned: ownEntry.position >= 0,
    mentionRank: rank >= 0 ? rank + 1 : null,
    cited: ownEntry.cited,
    brands: entries
      .filter((e) => e.position >= 0 || e.cited)
      .map(({ position, ...e }) => ({ ...e, mentioned: position >= 0, rank: position >= 0 ? mentioned.findIndex((m) => m.domain === e.domain) + 1 : null })),
    sources: sources.map((s, i) => ({ ...s, host: hosts[i], own: sameSite(hosts[i], own.domain), competitor: rivals.some((r) => sameSite(hosts[i], r.domain)) })),
  };
}

async function brandContext(domain) {
  const [{ rows: [d] }, { rows: comps }] = await Promise.all([
    query('SELECT hostname, ai_brand_terms FROM domains WHERE id = $1', [domain.id]),
    query('SELECT hostname FROM competitors WHERE domain_id = $1', [domain.id]),
  ]);
  const custom = d?.ai_brand_terms || [];
  const own = { name: custom[0] || label(domain.hostname), domain: bare(domain.hostname), terms: brandTerms(domain.hostname, custom) };
  const rivals = comps.map((c) => ({ name: label(c.hostname), domain: bare(c.hostname), terms: brandTerms(c.hostname) }));
  return { own, rivals, custom };
}

async function runOne(domain, p, ctx) {
  const iso2 = p.country ? anyIso2(p.country) : null;
  await Promise.all(enabledProviders().map(async (provider) => {
    try {
      const r = await provider.ask(p.prompt, { iso2 });
      const a = analyze(r.answer, r.sources, ctx.own, ctx.rivals);
      await query(
        `INSERT INTO ai_prompt_results (domain_id, prompt_id, provider, model, answer, mentioned, mention_rank, cited, sources, brands)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [domain.id, p.id, provider.key, r.model, r.answer, a.mentioned, a.mentionRank, a.cited, JSON.stringify(a.sources), JSON.stringify(a.brands)],
      );
    } catch (err) {
      console.warn('[ai-visibility]', provider.key, err.message);
      await query(
        `INSERT INTO ai_prompt_results (domain_id, prompt_id, provider, model, status, error) VALUES ($1, $2, $3, $4, 'error', $5)`,
        [domain.id, p.id, provider.key, provider.cfg().model || null, String(err.message).slice(0, 500)],
      );
    }
  }));
  await query('UPDATE ai_prompts SET last_checked_at = now() WHERE id = $1', [p.id]);
}

/** Vadesi gelen soruları tüm etkin asistanlara sorar (zamanlayıcı veya "şimdi kontrol et"). */
export async function runChecks(domain, { force = false } = {}) {
  if (!enabledProviders().length) return { checked: 0 };
  const { rows } = await query(
    `SELECT id, prompt, country FROM ai_prompts
      WHERE domain_id = $1 AND ($2::boolean OR last_checked_at IS NULL OR last_checked_at < now() - make_interval(days => $3::int))
      ORDER BY last_checked_at NULLS FIRST LIMIT $4`,
    [domain.id, force, config.ai.intervalDays, config.ai.promptLimit],
  );
  const ctx = await brandContext(domain);
  for (const p of rows) await runOne(domain, p, ctx);
  return { checked: rows.length };
}

export async function addPrompts(domain, items) {
  const { rows: [c] } = await query('SELECT count(*)::int AS n FROM ai_prompts WHERE domain_id = $1', [domain.id]);
  const room = config.ai.promptLimit - c.n;
  if (room <= 0) throw badRequest(`En fazla ${config.ai.promptLimit} soru takip edilebilir`);
  const list = items.slice(0, room);
  const { rowCount } = await query(
    `INSERT INTO ai_prompts (domain_id, prompt, country)
     SELECT $1::uuid, * FROM unnest($2::text[], $3::text[]) ON CONFLICT DO NOTHING`,
    [domain.id, list.map((i) => i.prompt), list.map((i) => i.country || null)],
  );
  return { added: rowCount, skipped: items.length - list.length };
}

export async function removePrompt(domain, id) {
  const { rowCount } = await query('DELETE FROM ai_prompts WHERE id = $1 AND domain_id = $2', [id, domain.id]);
  if (!rowCount) throw notFound('Soru bulunamadı');
}

export async function setBrandTerms(domain, terms) {
  const clean = [...new Set(terms.map((t) => t.trim()).filter(Boolean))];
  await query('UPDATE domains SET ai_brand_terms = $2 WHERE id = $1', [domain.id, clean]);
  return { terms: clean };
}

/** Takip için öneri: Search Console'da en çok gösterim alan, marka dışı, 3+ kelimelik sorgular (soru gibi okunanlar önce). */
export async function suggestPrompts(domain) {
  if (!domain.gsc_property) return [];
  const brand = slugify(label(domain.hostname)).replace(/-/g, '');
  const { rows } = await query(
    `SELECT DISTINCT ON (q.query) q.query, q.country, q.impressions
       FROM gsc_query_country q
      WHERE q.domain_id = $1 AND q.impressions >= 20 AND array_length(regexp_split_to_array(trim(q.query), '\\s+'), 1) >= 3
        AND NOT EXISTS (SELECT 1 FROM ai_prompts p WHERE p.domain_id = q.domain_id AND lower(p.prompt) = lower(q.query))
      ORDER BY q.query, q.impressions DESC`,
    [domain.id],
  );
  const question = /\?|^(what|how|which|best|is|are|can|why|where|who|ne|nasıl|hangi|nerede|neden|kaç|en iyi)\b|\b(nedir|mi|mı|mu|mü|fiyat|price|cost|best|en iyi|yorum|review)\b/i;
  return rows
    .filter((r) => brand.length < 4 || !slugify(r.query).replace(/-/g, '').includes(brand))
    .sort((a, b) => Number(question.test(b.query)) - Number(question.test(a.query)) || b.impressions - a.impressions)
    .slice(0, 30);
}

/** Her (soru, asistan) için en son başarılı veya hatalı sonuç. */
async function latestResults(domainId, withAnswer = false) {
  const { rows } = await query(
    `SELECT DISTINCT ON (prompt_id, provider) id, prompt_id, provider, model, status, error, mentioned, mention_rank, cited,
            sources, brands, checked_at${withAnswer ? ', answer' : ''}
       FROM ai_prompt_results WHERE domain_id = $1
      ORDER BY prompt_id, provider, checked_at DESC`,
    [domainId],
  );
  return rows;
}

const rate = (n, d) => (d ? n / d : null);

export async function aiOverview(domain) {
  const providers = PROVIDERS.map((p) => ({ key: p.key, label: p.label, enabled: hasApiKey(p.key), model: p.cfg().model || null }));
  const active = providers.filter((p) => p.enabled);
  const [{ rows: prompts }, latest, ctx, { rows: history }] = await Promise.all([
    query('SELECT id, prompt, country, created_at, last_checked_at FROM ai_prompts WHERE domain_id = $1 ORDER BY created_at', [domain.id]),
    latestResults(domain.id),
    brandContext(domain),
    // Haftalık trend: her hafta, asistan başına anılma ve kaynak gösterilme oranı
    query(
      `SELECT date_trunc('week', checked_at)::date::text AS week, provider, count(*)::int AS checks,
              count(*) FILTER (WHERE mentioned)::int AS mentioned, count(*) FILTER (WHERE cited)::int AS cited
         FROM ai_prompt_results WHERE domain_id = $1 AND status = 'ok' AND checked_at > now() - interval '26 weeks'
        GROUP BY 1, 2 ORDER BY 1`,
      [domain.id],
    ),
  ]);

  const ok = latest.filter((r) => r.status === 'ok');
  const byPrompt = new Map();
  for (const r of latest) {
    const e = byPrompt.get(r.prompt_id) || {};
    e[r.provider] = { status: r.status, error: r.error, mentioned: r.mentioned, rank: r.mention_rank, cited: r.cited, checkedAt: r.checked_at, model: r.model };
    byPrompt.set(r.prompt_id, e);
  }

  // Görünürlük payı: son yanıtlarda markanın (siz + rakipler) anılma oranı
  const sov = new Map([[ctx.own.domain, { name: ctx.own.name, domain: ctx.own.domain, own: true, competitor: false, mentions: 0, cited: 0, firstPlace: 0 }]]);
  for (const r of ctx.rivals) sov.set(r.domain, { name: r.name, domain: r.domain, own: false, competitor: true, mentions: 0, cited: 0, firstPlace: 0 });
  // En çok kaynak gösterilen siteler (rakip olarak eklenmemiş dizinler, forumlar, haber siteleri dahil)
  const hosts = new Map();
  for (const r of ok) {
    for (const b of r.brands || []) {
      const e = sov.get(b.domain);
      if (!e) continue;
      if (b.mentioned) e.mentions++;
      if (b.cited) e.cited++;
      if (b.rank === 1) e.firstPlace++;
    }
    for (const h of new Set((r.sources || []).map((s) => s.host).filter(Boolean))) {
      const key = bare(h);
      const e = hosts.get(key) || { domain: key, count: 0, own: sameSite(key, ctx.own.domain), competitor: ctx.rivals.some((c) => sameSite(key, c.domain)) };
      e.count++;
      hosts.set(key, e);
    }
  }

  const ranks = ok.filter((r) => r.mention_rank).map((r) => r.mention_rank);
  return {
    providers,
    limit: config.ai.promptLimit,
    intervalDays: config.ai.intervalDays,
    // Aylık tahmini istek: soru × etkin asistan × (30 / aralık)
    monthlyEstimate: Math.round(prompts.length * active.length * (30 / config.ai.intervalDays)),
    brand: { name: ctx.own.name, domain: ctx.own.domain, terms: ctx.own.terms, custom: ctx.custom },
    competitors: ctx.rivals.map((r) => r.domain),
    summary: {
      prompts: prompts.length,
      checks: ok.length,
      mentionRate: rate(ok.filter((r) => r.mentioned).length, ok.length),
      citationRate: rate(ok.filter((r) => r.cited).length, ok.length),
      avgRank: ranks.length ? Number((ranks.reduce((a, b) => a + b, 0) / ranks.length).toFixed(1)) : null,
      errors: latest.filter((r) => r.status === 'error').length,
    },
    byProvider: active.map((p) => {
      const list = ok.filter((r) => r.provider === p.key);
      return { key: p.key, label: p.label, checks: list.length, mentionRate: rate(list.filter((r) => r.mentioned).length, list.length), citationRate: rate(list.filter((r) => r.cited).length, list.length) };
    }),
    shareOfVoice: [...sov.values()].map((e) => ({ ...e, rate: rate(e.mentions, ok.length) })).sort((a, b) => b.mentions - a.mentions || a.own - b.own),
    topSources: [...hosts.values()].sort((a, b) => b.count - a.count).slice(0, 20),
    history,
    rows: prompts.map((p) => ({ ...p, results: byPrompt.get(p.id) || {} })),
  };
}

/** Tek sorunun ayrıntısı: her asistanın son yanıtı (tam metin, kaynaklar, anılan markalar) ve geçmişi. */
export async function promptDetail(domain, promptId) {
  const { rows: [p] } = await query('SELECT id, prompt, country, last_checked_at FROM ai_prompts WHERE id = $1 AND domain_id = $2', [promptId, domain.id]);
  if (!p) throw notFound('Soru bulunamadı');
  const [{ rows: latest }, { rows: history }] = await Promise.all([
    query(
      `SELECT DISTINCT ON (provider) provider, model, status, error, answer, mentioned, mention_rank, cited, sources, brands, checked_at
         FROM ai_prompt_results WHERE prompt_id = $1 ORDER BY provider, checked_at DESC`,
      [p.id],
    ),
    query(
      `SELECT provider, checked_at, mentioned, mention_rank, cited FROM ai_prompt_results
        WHERE prompt_id = $1 AND status = 'ok' ORDER BY checked_at DESC LIMIT 60`,
      [p.id],
    ),
  ]);
  return { prompt: p, results: latest, history };
}

/** Zamanlayıcı: etkin asistan varsa vadesi gelen sorusu olan alan adları. */
export async function dueDomains(limit = 2) {
  if (!enabledProviders().length) return [];
  const { rows } = await query(
    `SELECT DISTINCT d.* FROM domains d JOIN ai_prompts p ON p.domain_id = d.id
      WHERE p.last_checked_at IS NULL OR p.last_checked_at < now() - make_interval(days => $1::int)
      LIMIT $2`,
    [config.ai.intervalDays, limit],
  );
  return rows;
}
