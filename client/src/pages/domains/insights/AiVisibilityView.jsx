import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AtSign, Link2, MessagesSquare, Plus, RefreshCw, Save, Trash2, Trophy } from 'lucide-react';
import { useState } from 'react';
import { errorMessage } from '../../../api/client';
import { domainApi, insightApi } from '../../../api/endpoints';
import { Alert, EmptyState, Modal, Skeleton, Spinner } from '../../../components/ui/Feedback';
import { useToast } from '../../../components/ui/Toast';
import { countryName, fmt, safeHref } from '../../../utils/format';
import { Tiles, Tip } from './common';

const FALLBACK_COUNTRIES = ['TUR', 'USA', 'GBR', 'DEU', 'FRA', 'NLD', 'ITA', 'ESP', 'AUS', 'CAN', 'IRL', 'BEL', 'AUT', 'CHE', 'SAU', 'ARE', 'RUS', 'AZE'].map((key) => ({ key }));

/** Tek asistanın son sonucu: anıldıysa sırası, kaynak gösterildiyse link simgesi. */
function ResultCell({ r }) {
  if (!r) return <span className="muted">bekliyor</span>;
  if (r.status === 'error') return <span className="badge badge-warning" title={r.error}>Hata</span>;
  return (
    <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
      {r.mentioned
        ? <span className={`badge ${r.rank === 1 ? 'badge-good' : 'badge-notice'}`} title={`Yanıtta anılan markalar arasında ${r.rank}. sırada`}>#{r.rank}</span>
        : <span className="badge badge-neutral" title="Markanız yanıtta geçmiyor">Yok</span>}
      {r.cited && <span title="Siteniz kaynak gösterildi" aria-label="Kaynak gösterildi" style={{ color: 'var(--good-ink)' }}><Link2 size={14} /></span>}
    </span>
  );
}

function BrandCard({ domain, brand, onSaved }) {
  const toast = useToast();
  const [value, setValue] = useState(brand.custom.join(', '));
  const save = useMutation({
    mutationFn: () => insightApi.setAiBrand(domain.id, value.split(',').map((s) => s.trim()).filter(Boolean)),
    onSuccess: () => { toast.success('Marka adları kaydedildi'); onSaved(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="card">
      <div className="card-head"><h3 className="row" style={{ gap: 8 }}><AtSign size={17} /> Marka adları</h3></div>
      <Tip>
        Yanıtlarda markanızı bu adlarla ararız. Büyük/küçük harf, boşluk ve tire fark etmez (“Smile Hair Clinic” = “smilehairclinic”).
        Boş bırakırsanız alan adından türetilir: <strong>{brand.terms.join(', ') || '—'}</strong>
      </Tip>
      <form className="toolbar" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <input className="input input-sm" style={{ maxWidth: 420 }} placeholder="Ör. Smile Hair Clinic, Smile Hair" value={value} onChange={(e) => setValue(e.target.value)} aria-label="Marka adları (virgülle ayırın)" />
        <button className="btn btn-secondary btn-sm" disabled={save.isPending}>{save.isPending ? <Spinner size={14} /> : <Save size={15} />} Kaydet</button>
      </form>
    </div>
  );
}

function AddForm({ domain, onAdded }) {
  const toast = useToast();
  const [prompt, setPrompt] = useState('');
  const [country, setCountry] = useState('');
  const countries = useQuery({ queryKey: ['gsc', domain.id, 'breakdown', 28], queryFn: () => domainApi.breakdown(domain.id, { days: 28 }), enabled: Boolean(domain.gsc_property) });
  const list = countries.data?.countries?.length ? countries.data.countries : FALLBACK_COUNTRIES;
  const suggestions = useQuery({ queryKey: ['insights', domain.id, 'ai-suggestions'], queryFn: () => insightApi.aiSuggestions(domain.id), enabled: Boolean(domain.gsc_property) });
  const add = useMutation({
    mutationFn: (items) => insightApi.addAiPrompts(domain.id, items),
    onSuccess: (r) => {
      toast.success(r.skipped ? `${r.added} soru eklendi, ${r.skipped} soru limit nedeniyle eklenmedi` : `${r.added} soru eklendi`);
      setPrompt('');
      onAdded();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const item = (text, c) => ({ prompt: text, ...(c ? { country: c } : {}) });
  return (
    <div className="card">
      <div className="card-head"><h3>Soru ekle</h3></div>
      <Tip>Potansiyel hastanın yapay zekâya soracağı gibi yazın: “İstanbul’da en iyi saç ekimi kliniği hangisi?”, “best hair transplant clinic in Turkey”. Her dil için ayrı soru ekleyin.</Tip>
      <form className="toolbar" onSubmit={(e) => { e.preventDefault(); if (prompt.trim()) add.mutate([item(prompt.trim(), country)]); }}>
        <input className="input input-sm" style={{ maxWidth: 420 }} placeholder="Takip edilecek soru" value={prompt} onChange={(e) => setPrompt(e.target.value)} aria-label="Soru" />
        <select className="select select-sm" style={{ width: 200 }} value={country} onChange={(e) => setCountry(e.target.value)} aria-label="Arama konumu">
          <option value="">Konum belirtme</option>
          {list.map((c) => <option key={c.key} value={c.key}>{countryName(c.key)}</option>)}
        </select>
        <button className="btn btn-primary btn-sm" disabled={!prompt.trim() || add.isPending}>{add.isPending ? <Spinner size={14} /> : <Plus size={15} />} Ekle</button>
      </form>
      {suggestions.data?.suggestions?.length > 0 && (
        <div style={{ padding: '0 20px 16px' }}>
          <div className="hint" style={{ marginBottom: 6 }}>Öneriler (Search Console’da en çok gösterim alan, marka dışı uzun sorgular):</div>
          <div className="row" style={{ gap: 6 }}>
            {suggestions.data.suggestions.slice(0, 16).map((s) => (
              <button key={`${s.query}|${s.country}`} type="button" className="badge badge-neutral" style={{ cursor: 'pointer', border: 0 }} disabled={add.isPending}
                onClick={() => add.mutate([item(s.query, s.country)])} title={`${countryName(s.country)} · ${fmt.num(s.impressions)} gösterim`}>
                <Plus size={11} /> {s.query} <span className="muted">· {s.country}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Sorunun ayrıntısı: her asistanın tam yanıtı, kaynakları ve anılan markalar. */
function PromptModal({ domain, promptId, providers, onClose }) {
  const { data, isLoading, isError, error } = useQuery({ queryKey: ['insights', domain.id, 'ai-prompt', promptId], queryFn: () => insightApi.aiPrompt(domain.id, promptId) });
  const [tab, setTab] = useState(null);
  const results = data?.results || [];
  const active = results.find((r) => r.provider === tab) || results[0];
  const labelOf = (k) => providers.find((p) => p.key === k)?.label || k;
  return (
    <Modal title={data?.prompt.prompt || 'Soru'} onClose={onClose} width={860}>
      {isLoading ? <Skeleton height={240} /> : isError ? <Alert type="error">{errorMessage(error)}</Alert> : !results.length ? (
        <EmptyState icon={MessagesSquare} title="Henüz yanıt yok">Kontrol çalıştığında her asistanın yanıtı burada görünür.</EmptyState>
      ) : (
        <div className="stack">
          <div className="segmented" role="tablist" aria-label="Asistan">
            {results.map((r) => (
              <button key={r.provider} role="tab" aria-selected={r.provider === active.provider} className={r.provider === active.provider ? 'active' : ''} onClick={() => setTab(r.provider)}>
                {labelOf(r.provider)}
              </button>
            ))}
          </div>
          <div className="hint">{active.model || ''} · {fmt.dateTime(active.checked_at)}{data.prompt.country ? ` · ${countryName(data.prompt.country)}` : ''}</div>
          {active.status === 'error' ? <Alert type="error">{active.error}</Alert> : (
            <>
              <div className="row" style={{ gap: 6 }}>
                {active.mentioned ? <span className="badge badge-good">Markanız {active.mention_rank}. sırada anıldı</span> : <span className="badge badge-warning">Markanız anılmadı</span>}
                {active.cited ? <span className="badge badge-good">Siteniz kaynak gösterildi</span> : <span className="badge badge-neutral">Kaynak gösterilmedi</span>}
                {active.brands.filter((b) => !b.own && b.mentioned).map((b) => <span key={b.domain} className="badge badge-notice" title={b.domain}>Rakip: {b.name} #{b.rank}</span>)}
              </div>
              <div style={{ whiteSpace: 'pre-wrap', fontSize: 13.5, lineHeight: 1.55, maxHeight: 360, overflow: 'auto', padding: 12, background: 'var(--surface-2)', borderRadius: 8 }}>{active.answer}</div>
              {active.sources.length > 0 && (
                <div>
                  <div className="hint" style={{ marginBottom: 4 }}>Kaynaklar ({active.sources.length})</div>
                  <div className="url-list" style={{ maxHeight: 220 }}>
                    {active.sources.map((s) => (
                      <div key={s.url} style={s.own ? { background: 'var(--good-soft)' } : s.competitor ? { background: 'var(--warning-soft)' } : undefined}>
                        <a href={safeHref(s.url)} target="_blank" rel="noopener noreferrer" className="truncate" title={s.url}>{s.title || s.url}</a>
                        <span className="muted" style={{ flex: 'none' }}>{s.own ? 'siz' : s.competitor ? `rakip · ${s.host}` : s.host}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

/** Yapay zekâ görünürlüğü: önemli sorularda ChatGPT, Claude, Perplexity ve Gemini markanızı anıyor ve kaynak gösteriyor mu. */
export default function AiVisibilityView({ domain }) {
  const qc = useQueryClient();
  const toast = useToast();
  const key = ['insights', domain.id, 'ai-visibility'];
  const { data, isLoading, isError, error } = useQuery({ queryKey: key, queryFn: () => insightApi.aiVisibility(domain.id), refetchInterval: (q) => (q.state.data?.running ? 5000 : false) });
  const [open, setOpen] = useState(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['insights', domain.id] });
  const check = useMutation({ mutationFn: (force) => insightApi.checkAi(domain.id, force), onSuccess: () => { toast.success('Kontrol başladı'); refresh(); }, onError: (e) => toast.error(errorMessage(e)) });
  const remove = useMutation({ mutationFn: (id) => insightApi.removeAiPrompt(domain.id, id), onSuccess: refresh, onError: (e) => toast.error(errorMessage(e)) });

  if (isLoading) return <Skeleton height={320} />;
  if (isError) return <Alert type="error">{errorMessage(error)}</Alert>;
  const active = data.providers.filter((p) => p.enabled);
  if (!active.length) {
    return (
      <div className="card">
        <EmptyState icon={MessagesSquare} title="Yapay zekâ API anahtarı gerekli">
          Soruları asistanlara sormak için sunucu <code>.env</code> dosyasına en az birini ekleyin: <code>OPENAI_API_KEY</code> (ChatGPT),
          <code> ANTHROPIC_API_KEY</code> (Claude), <code>PERPLEXITY_API_KEY</code>, <code>GEMINI_API_KEY</code>. Yalnızca anahtarı tanımlı asistanlar sorgulanır.
        </EmptyState>
      </div>
    );
  }
  const s = data.summary;
  const running = data.running || check.isPending;
  const maxSov = Math.max(1, ...data.shareOfVoice.map((d) => d.mentions));
  const weeks = [...new Set(data.history.map((h) => h.week))].slice(-8);
  return (
    <div className="stack">
      <Tiles items={[
        { label: 'Anılma oranı', value: fmt.pct(s.mentionRate), icon: MessagesSquare, tone: s.mentionRate !== null && s.mentionRate < 0.3 ? 'warning' : undefined, foot: `${s.checks} güncel yanıtta` },
        { label: 'Kaynak gösterilme', value: fmt.pct(s.citationRate), icon: Link2, foot: 'Sitenize link verilen yanıtlar' },
        { label: 'Ortalama sıra', value: s.avgRank ?? '—', icon: Trophy, foot: 'Anıldığınız yanıtlarda markalar arasında' },
        { label: 'Takip edilen soru', value: `${s.prompts}/${data.limit}`, icon: Plus, foot: `aylık ~${fmt.num(data.monthlyEstimate)} istek (${active.length} asistan)` },
      ]} />

      {data.byProvider.some((p) => p.checks) && (
        <div className="card">
          <div className="card-head"><h3>Asistan bazında</h3></div>
          <div className="card-body" style={{ display: 'grid', gap: 8 }}>
            {data.byProvider.map((p) => (
              <div key={p.key} className="bar-cell">
                <span style={{ width: 110 }}>{p.label}</span>
                <div className="bar-track"><div className="bar-fill" style={{ width: `${(p.mentionRate || 0) * 100}%` }} /></div>
                <span className="num" style={{ fontSize: 12, minWidth: 210, textAlign: 'right' }}>anılma {fmt.pct(p.mentionRate)} · kaynak {fmt.pct(p.citationRate)} · {p.checks} yanıt</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <AddForm domain={domain} onAdded={refresh} />
        <BrandCard key={data.brand.custom.join('|')} domain={domain} brand={data.brand} onSaved={refresh} />
      </div>

      {s.errors > 0 && <Alert type="warning">{s.errors} yanıt hata verdi. Ayrıntı için ilgili hücrenin üzerine gelin; genelde API anahtarı, kota veya model adı ayarından kaynaklanır.</Alert>}

      <div className="card">
        <div className="card-head">
          <div>
            <h3>Takip edilen sorular <span className="muted">({s.prompts}/{data.limit})</span></h3>
            <p>Her soru {data.intervalDays} günde bir otomatik olarak web araması açık şekilde sorulur. #1 = yanıtta ilk anılan marka sizsiniz.</p>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button className="btn btn-secondary btn-sm" onClick={() => check.mutate(false)} disabled={running || !s.prompts}>
              <RefreshCw size={15} className={running ? 'spin' : ''} /> {running ? 'Soruluyor' : 'Vadesi gelenleri sor'}
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => check.mutate(true)} disabled={running || !s.prompts} title="Tüm soruları şimdi yeniden sorar (API maliyeti oluşturur)">Tümünü sor</button>
          </div>
        </div>
        <div className="table-wrap" style={{ marginTop: 10 }}>
          {data.rows.length ? (
            <table className="table">
              <thead><tr><th>Soru</th>{active.map((p) => <th key={p.key}>{p.label}</th>)}<th className="r">Kontrol</th><th /></tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} className="clickable" onClick={() => setOpen(r.id)}>
                    <td><div className="cell-main">{r.prompt}</div>{r.country && <div className="cell-sub">{countryName(r.country)}</div>}</td>
                    {active.map((p) => <td key={p.key}><ResultCell r={r.results[p.key]} /></td>)}
                    <td className="r muted" style={{ whiteSpace: 'nowrap' }}>{r.last_checked_at ? fmt.dateTime(r.last_checked_at) : '—'}</td>
                    <td className="r"><button className="btn btn-ghost btn-sm btn-icon" onClick={(e) => { e.stopPropagation(); remove.mutate(r.id); }} aria-label="Takipten çıkar" title="Takipten çıkar"><Trash2 size={14} /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <EmptyState icon={MessagesSquare} title="Henüz takip edilen soru yok">Yukarıdan veya önerilerden müşterilerinizin soracağı 10–20 soruyu ekleyin.</EmptyState>}
        </div>
      </div>

      {s.checks > 0 && (
        <div className="grid grid-2" style={{ alignItems: 'start' }}>
          <div className="card">
            <div className="card-head"><h3>Görünürlük payı</h3></div>
            <Tip>Güncel yanıtların kaçında hangi markanın anıldığı. Rakipler “Rakipler” sekmesinde eklediğiniz sitelerdir.</Tip>
            <div className="card-body" style={{ display: 'grid', gap: 8 }}>
              {data.shareOfVoice.map((d) => (
                <div key={d.domain} className="bar-cell">
                  <span className="truncate" style={{ width: 170, fontWeight: d.own ? 600 : 400 }} title={d.domain}>{d.name}{d.own ? ' (siz)' : ''}</span>
                  <div className="bar-track"><div className="bar-fill" style={{ width: `${(d.mentions / maxSov) * 100}%`, background: d.own ? 'var(--good)' : 'var(--warning)' }} /></div>
                  <span className="num" style={{ fontSize: 12, minWidth: 150, textAlign: 'right' }}>{fmt.pct(d.rate)} · {d.firstPlace} kez ilk sırada</span>
                </div>
              ))}
              {data.competitors.length === 0 && <p className="hint">Karşılaştırma için “Rakipler” sekmesinden rakip ekleyin.</p>}
            </div>
          </div>
          <div className="card">
            <div className="card-head"><h3>En çok kaynak gösterilen siteler</h3></div>
            <Tip>Asistanların bu sorularda bilgi aldığı siteler. Rakip olmayan dizin, forum ve haber sitelerinde yer almak da görünürlüğü artırır.</Tip>
            <div className="url-list" style={{ margin: '10px 20px 20px', maxHeight: 320 }}>
              {data.topSources.map((h) => (
                <div key={h.domain} style={h.own ? { background: 'var(--good-soft)' } : h.competitor ? { background: 'var(--warning-soft)' } : undefined}>
                  <span className="truncate">{h.domain}{h.own ? ' (siz)' : h.competitor ? ' (rakip)' : ''}</span>
                  <span className="muted num" style={{ flex: 'none' }}>{h.count} yanıt</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {weeks.length > 1 && (
        <div className="card">
          <div className="card-head"><h3>Haftalık anılma oranı</h3></div>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Asistan</th>{weeks.map((w) => <th key={w} className="r">{fmt.dateShort(w)}</th>)}</tr></thead>
              <tbody>
                {active.map((p) => (
                  <tr key={p.key}>
                    <td>{p.label}</td>
                    {weeks.map((w) => {
                      const h = data.history.find((x) => x.week === w && x.provider === p.key);
                      return <td key={w} className="r num">{h ? fmt.pct(h.mentioned / h.checks) : '—'}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {open && <PromptModal domain={domain} promptId={open} providers={data.providers} onClose={() => setOpen(null)} />}
    </div>
  );
}
