import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRight, ArrowUpRight, CheckCircle2, Globe, Lightbulb, Printer, RefreshCw, Search, Sparkles, Target, TrendingUp,
} from 'lucide-react';
import { useParams } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { domainApi, reportApi } from '../../api/endpoints';
import { Delta, Spinner } from '../../components/ui/Feedback';
import { countryName, DEVICE_LABELS, fmt, relativeChange, safeHref } from '../../utils/format';

const CTA_URL = import.meta.env.VITE_REPORT_CTA_URL || 'https://crabsmedia.com';
const PRIORITY = {
  high: { label: 'Yüksek öncelik', cls: 'mr-prio-high' },
  medium: { label: 'Orta öncelik', cls: 'mr-prio-medium' },
  low: { label: 'Düşük öncelik', cls: 'mr-prio-low' },
};
const signed = (v) => (v > 0 ? `+${fmt.num(v)}` : fmt.num(v));

function Section({ eyebrow, title, intro, children, breakBefore }) {
  return (
    <section className={`mr-section${breakBefore ? ' mr-break' : ''}`}>
      <header className="mr-section-head">
        {eyebrow && <div className="mr-eyebrow">{eyebrow}</div>}
        <h2>{title}</h2>
        {intro && <p className="mr-intro">{intro}</p>}
      </header>
      {children}
    </section>
  );
}

function Kpi({ label, value, mom, yoy, invert, mode, prevLabel }) {
  return (
    <div className="mr-kpi">
      <small>{label}</small>
      <strong className="num">{value}</strong>
      <div className="mr-kpi-deltas">
        <span><Delta value={mom} invert={invert} mode={mode} /> <em>{prevLabel}’a göre</em></span>
        {yoy !== undefined && yoy !== null && <span><Delta value={yoy} invert={invert} mode={mode} /> <em>geçen yıla göre</em></span>}
      </div>
    </div>
  );
}

function ChartTip({ active, payload, label, labelFormat }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="chart-tooltip">
      <div className="tt-title">{labelFormat ? labelFormat(label) : label}</div>
      {payload.map((p) => (
        <div key={p.dataKey} className="tt-row">
          <span className="row" style={{ gap: 6 }}><span className="dot" style={{ background: p.color }} /> {p.name}</span>
          <strong>{fmt.num(p.value)}</strong>
        </div>
      ))}
    </div>
  );
}

const hostOf = (url) => url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0];

/** Sayfa önizlemesi. Görüntü henüz yoksa boş/uyarı kutusu yerine markalı bir tarayıcı çerçevesi gösterilir. */
function Shot({ shot, url, path }) {
  const bar = <div className="mr-shot-bar"><span /><span /><span /><em>{url.replace(/^https?:\/\//, '')}</em></div>;
  if (shot?.image) {
    return (
      <figure className="mr-shot">
        {bar}
        <img src={shot.image} alt={`${url} ekran görüntüsü`} loading="lazy" />
      </figure>
    );
  }
  const busy = !shot || shot.status === 'queued' || shot.status === 'running';
  return (
    <figure className="mr-shot mr-shot-placeholder">
      {bar}
      <div className="mr-shot-ph">
        <Globe size={26} />
        <strong>{hostOf(url)}</strong>
        <span className="mr-shot-ph-path">{path || url}</span>
        {busy && <span className="mr-shot-ph-state no-print"><Spinner size={12} /> Önizleme hazırlanıyor</span>}
      </div>
    </figure>
  );
}

const PageLink = ({ url, path }) => (
  <a href={safeHref(url)} target="_blank" rel="noreferrer" className="mr-path" title={url}>{path}</a>
);

function PageTable({ rows, tone }) {
  return (
    <table className="table mr-table">
      <thead>
        <tr><th>Sayfa</th><th className="r">Önceki ay</th><th className="r">Bu ay</th><th className="r">Fark</th><th className="r">Pozisyon</th></tr>
      </thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.url}>
            <td><PageLink url={p.url} path={p.path} />{p.isNew && <span className="mr-tag">Yeni</span>}</td>
            <td className="r num">{fmt.num(p.prevClicks)}</td>
            <td className="r num">{fmt.num(p.clicks)}</td>
            <td className={`r num ${tone === 'up' ? 'mr-up' : 'mr-soft'}`}>{signed(p.delta)}</td>
            <td className="r num">{fmt.pos(p.prevPosition)} → {fmt.pos(p.position)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function QueryTable({ rows, tone }) {
  return (
    <table className="table mr-table">
      <thead><tr><th>Anahtar kelime</th><th className="r">Tıklama</th><th className="r">Fark</th><th className="r">Pozisyon</th></tr></thead>
      <tbody>
        {rows.map((q) => (
          <tr key={q.query}>
            <td className="mr-q">{q.query}</td>
            <td className="r num">{fmt.num(q.clicks)}</td>
            <td className={`r num ${tone === 'up' ? 'mr-up' : 'mr-soft'}`}>{signed(q.delta)}</td>
            <td className="r num">{fmt.pos(q.prevPosition)} → {fmt.pos(q.position)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function BreakdownTable({ rows, label, name }) {
  return (
    <table className="table mr-table">
      <thead><tr><th>{label}</th><th className="r">Tıklama</th><th className="r">Değişim</th><th className="r">TO</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <td>{name(r.key)}</td>
            <td className="r num">{fmt.num(r.clicks)}</td>
            <td className="r"><Delta value={r.change} /></td>
            <td className="r num">{fmt.pct(r.ctr)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ActionCard({ card, index, shot }) {
  const prio = PRIORITY[card.priority];
  return (
    <article className="mr-action">
      <div className="mr-action-head">
        <span className="mr-action-no">{index + 1}</span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <PageLink url={card.url} path={card.path} />
          <div className="mr-cause"><Lightbulb size={14} /> {card.cause.label}</div>
        </div>
        <span className={`mr-prio ${prio.cls}`}>{prio.label}</span>
      </div>
      <div className="mr-action-body">
        <Shot shot={shot} url={card.url} path={card.path} />
        <div className="mr-action-detail">
          <div className="mr-mini-metrics">
            <div><small>Tıklama</small><strong className="num">{fmt.num(card.prevClicks)} → {fmt.num(card.clicks)}</strong><span className="mr-soft">{signed(card.delta)}</span></div>
            <div><small>Gösterim</small><strong className="num">{fmt.compact(card.impressions)}</strong><Delta value={relativeChange(card.impressions, card.prevImpressions)} /></div>
            <div><small>Pozisyon</small><strong className="num">{fmt.pos(card.prevPosition)} → {fmt.pos(card.position)}</strong></div>
            <div><small>TO</small><strong className="num">{fmt.pct(card.ctr)}</strong><Delta value={relativeChange(card.ctr, card.prevCtr)} /></div>
          </div>
          <p className="mr-diagnosis">{card.cause.detail}</p>
          {!!card.findings.length && (
            <ul className="mr-findings">{card.findings.map((f) => <li key={f}>{f}</li>)}</ul>
          )}
          {!!card.queries.length && (
            <div className="mr-queries">
              <Search size={13} /> Ana sorgular: {card.queries.map((q) => <span key={q.query} className="mr-chip">{q.query} <em>#{fmt.pos(q.position)}</em></span>)}
            </div>
          )}
          <div className="mr-todo">
            <div className="mr-todo-title"><Target size={14} /> Büyüme adımları</div>
            <ol>{card.actions.map((a) => <li key={a}>{a}</li>)}</ol>
          </div>
          <div className="mr-recover">Geri kazanım hedefi: <strong>~{fmt.num(card.recoverable)} tıklama/ay</strong></div>
        </div>
      </div>
    </article>
  );
}

/** Aylık müşteri raporu; tarayıcının "PDF olarak kaydet" özelliğiyle A4 olarak dışa aktarılır. */
export default function MonthlyReport() {
  const { id } = useParams();
  const qc = useQueryClient();
  const [month, setMonth] = useState();
  const domain = useQuery({ queryKey: ['domain', id], queryFn: () => domainApi.get(id) });
  const report = useQuery({ queryKey: ['report', id, 'monthly', month || 'latest'], queryFn: () => reportApi.monthly(id, month ? { month } : {}) });
  const r = report.data;

  const [polling, setPolling] = useState(false);
  const status = useQuery({
    queryKey: ['report', id, 'shots-status'],
    queryFn: () => reportApi.screenshotStatus(id),
    enabled: polling,
    refetchInterval: polling ? 5000 : false,
  });
  const lastPending = useRef(0);
  useEffect(() => {
    const pending = status.data?.pending;
    if (pending === undefined) return;
    // Her tamamlanan görüntüde rapor yenilenir; kuyruk boşalınca yoklama durur
    if (pending < lastPending.current || pending === 0) qc.invalidateQueries({ queryKey: ['report', id, 'monthly'] });
    lastPending.current = pending;
    if (pending === 0) setPolling(false);
  }, [status.data, id, qc]);

  const capture = useMutation({
    mutationFn: () => reportApi.captureScreenshots(id, { month: r?.month, force: true }),
    onSuccess: (res) => {
      if (res.queued) {
        lastPending.current = res.queued;
        setPolling(true);
      }
      qc.invalidateQueries({ queryKey: ['report', id, 'monthly'] });
    },
  });

  // Eksik görüntüler rapor istendiğinde sunucuda otomatik kuyruğa alınır; burada yalnızca tamamlanmaları beklenir
  useEffect(() => {
    if (r?.screenshotsPending > 0 && !polling) {
      lastPending.current = r.screenshotsPending;
      setPolling(true);
    }
  }, [r?.screenshotsPending]); // eslint-disable-line react-hooks/exhaustive-deps

  const d = domain.data?.domain;
  if (report.isError) return <div className="center-screen">{report.error?.response?.data?.error?.message || report.error?.message || 'Rapor oluşturulamadı'}</div>;
  // isLoading duraklatılmış/iptal edilmiş sorguda false olur; veri gelene kadar bekleme ekranı
  if (domain.isLoading || !r) return <div className="center-screen"><Spinner /></div>;
  if (!d) return <div className="center-screen">Alan adı bulunamadı</div>;
  if (r.empty) return <div className="center-screen">Search Console verisi henüz senkronize edilmedi.</div>;
  if (r.insufficient || !r.totals) return <div className="center-screen">Aylık karşılaştırma için en az iki tam aylık veri gerekiyor.</div>;

  const c = r.totals.current;
  const p = r.totals.previous;
  const shots = r.screenshots || {};
  const pendingShots = polling && status.data?.pending > 0;
  const headline = r.headline || { text: `${fmt.num(c.clicks)} organik tıklama`, tone: 'neutral' };
  const opportunity = r.recoverable + r.quickPotential;

  return (
    <div className="report mreport">
      {/* Kapak */}
      <header className="mr-cover">
        <div className="mr-cover-top">
          <img src="/crabsmedia-logo-white.png" alt="Crabs Media" height="34" style={{ height: 34, width: 'auto' }} />
          <div className="mr-toolbar no-print">
            <select className="select select-sm" value={r.month} onChange={(e) => setMonth(e.target.value)} aria-label="Rapor ayı">
              {r.months.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
            <button className="btn btn-secondary btn-sm" onClick={() => capture.mutate()} disabled={capture.isPending || pendingShots}>
              {pendingShots ? <><Spinner size={14} /> Görüntüler alınıyor ({status.data.pending})</> : <><RefreshCw size={15} /> Görüntüleri yenile</>}
            </button>
            <button className="btn btn-secondary btn-sm" onClick={() => window.print()}><Printer size={15} /> PDF olarak kaydet</button>
          </div>
        </div>
        <div className="mr-cover-eyebrow">Aylık SEO Performans Raporu</div>
        <h1>{d.hostname}</h1>
        <div className="mr-cover-meta">{r.monthLabel} · {r.prevLabel} ile karşılaştırmalı · Oluşturulma {fmt.dateTime(new Date())}</div>
        <div className="mr-cover-headline">
          {headline.tone === 'good' ? <TrendingUp size={22} /> : <Sparkles size={22} />} {headline.text}
        </div>
      </header>

      {/* Yönetici özeti */}
      <Section eyebrow="01 · Yönetici özeti" title={`${r.monthLabel} bir bakışta`}>
        <div className="mr-kpis">
          <Kpi label="Tıklama" value={fmt.num(c.clicks)} mom={relativeChange(c.clicks, p?.clicks)} yoy={r.totals.yoyChange?.clicks} prevLabel={r.prevLabel} />
          <Kpi label="Gösterim" value={fmt.compact(c.impressions)} mom={relativeChange(c.impressions, p?.impressions)} yoy={r.totals.yoyChange?.impressions} prevLabel={r.prevLabel} />
          <Kpi label="Tıklama oranı" value={fmt.pct(c.ctr)} mom={relativeChange(c.ctr, p?.ctr)} prevLabel={r.prevLabel} />
          <Kpi label="Ort. pozisyon" value={fmt.pos(c.position)} mom={c.position !== null && p?.position !== null ? c.position - p.position : null} invert mode="abs" prevLabel={r.prevLabel} />
        </div>
        <ul className="mr-highlights">
          {r.highlights.map((h) => (
            <li key={h.text} className={`mr-hl-${h.tone}`}>
              {h.tone === 'good' ? <ArrowUpRight size={16} /> : h.tone === 'opportunity' ? <Lightbulb size={16} /> : <ArrowRight size={16} />}
              <span>{h.text}</span>
            </li>
          ))}
        </ul>
        {opportunity > 0 && (
          <div className="mr-callout">
            <Lightbulb size={20} />
            <div>
              <strong>Önümüzdeki dönem için ~{fmt.num(opportunity)} tıklama/ay ek büyüme potansiyeli tespit edildi.</strong>
              <span> {fmt.num(r.recoverable)} tıklama toparlanma potansiyeli olan sayfalardan, {fmt.num(r.quickPotential)} tıklama ise ilk 3’e çok yakın kelimelerden gelebilir. Aşağıdaki yol haritası bu potansiyeli hedefler.</span>
            </div>
          </div>
        )}
        {r.source === 'monthly' && <p className="hint">Bu ay için günlük veri saklama süresinin dışında olduğundan değerler sayfa bazlı aylık toplamlardan hesaplandı; anahtar kelime, cihaz ve ülke kırılımları gösterilmiyor.</p>}
      </Section>

      {/* Trend */}
      <Section eyebrow="02 · Trend" title="Performans trendi">
        <div className={r.dailySeries ? 'mr-grid-2' : ''}>
          {r.dailySeries && (
            <figure className="mr-chart">
              <figcaption>Günlük tıklama: {r.monthLabel} ve {r.prevLabel}</figcaption>
              <ResponsiveContainer width="100%" height={230}>
                <LineChart data={r.dailySeries} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                  <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                  <XAxis dataKey="day" tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={{ stroke: 'var(--chart-axis)' }} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} tickFormatter={fmt.compact} />
                  <Tooltip content={<ChartTip labelFormat={(v) => `${v}. gün`} />} />
                  <Legend iconType="plainline" wrapperStyle={{ fontSize: 12, color: 'var(--text-2)' }} />
                  <Line type="monotone" dataKey="prevClicks" name={r.prevLabel} stroke="#c8913e" strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
                  <Line type="monotone" dataKey="clicks" name={r.monthLabel} stroke="#962791" strokeWidth={2} dot={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </figure>
          )}
          <figure className="mr-chart">
            <figcaption>Son 13 ay aylık tıklama (sayfa bazlı toplam)</figcaption>
            <ResponsiveContainer width="100%" height={230}>
              <BarChart data={r.trend} margin={{ top: 8, right: 8, left: -12, bottom: 0 }} barCategoryGap={4}>
                <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--text-3)' }} axisLine={{ stroke: 'var(--chart-axis)' }} tickLine={false} tickFormatter={(v) => `${v.slice(0, 3)} ${v.slice(-2)}`} interval={0} />
                <YAxis tick={{ fontSize: 11, fill: 'var(--text-3)' }} axisLine={false} tickLine={false} tickFormatter={fmt.compact} />
                <Tooltip content={<ChartTip />} cursor={{ fill: 'var(--surface-hover)' }} />
                <Bar dataKey="clicks" name="Tıklama" radius={[4, 4, 0, 0]} isAnimationActive={false}>
                  {r.trend.map((t) => <Cell key={t.month} fill={t.month === r.month ? '#962791' : '#dbb0d7'} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </figure>
        </div>
      </Section>

      {/* Kazananlar */}
      <Section
        eyebrow="03 · Başarılar"
        title="Ayın yükselen sayfaları"
        intro={`${fmt.num(r.pageSummary.up)} sayfada belirgin artış oldu; toplam +${fmt.num(r.pageSummary.gained)} tıklama kazanıldı${r.pageSummary.newPages ? `, ${r.pageSummary.newPages} yeni sayfa trafik almaya başladı` : ''}.`}
        breakBefore
      >
        {r.winners.length ? (
          <>
            <PageTable rows={r.winners} tone="up" />
            {!!r.winners.length && (
              <div className="mr-grid-2 mr-win-shots">
                {r.winners.slice(0, 4).map((w) => (
                  <div key={w.url} className="mr-win-shot">
                    <Shot shot={shots[w.url]} url={w.url} path={w.path} />
                    <div className="mr-win-caption"><CheckCircle2 size={14} /> <PageLink url={w.url} path={w.path} /> <span className="mr-up">{signed(w.delta)} tıklama</span></div>
                  </div>
                ))}
              </div>
            )}
            <p className="hint">Bu sayfalardaki başarılı yaklaşım (içerik yapısı, başlık kalıbı, iç bağlantılar) benzer sayfalara uygulanarak çarpan etkisi yaratılabilir.</p>
          </>
        ) : <p className="text-2">Sayfalar bu ay istikrarlı bir performans sergiledi; aşağıdaki fırsatlar bir sonraki yükseliş dalgasını hedefliyor.</p>}
      </Section>

      {/* Kayıplar */}
      <Section
        eyebrow="04 · Gelişim alanları"
        title="Toparlanma potansiyeli olan sayfalar"
        intro={`${fmt.num(r.pageSummary.down)} sayfada toplam ~${fmt.num(r.pageSummary.lost)} tıklamalık geri kazanım fırsatı tespit edildi. Bu sayfalar geçmişte trafik getirdiği için Google tarafından zaten tanınıyor; doğru dokunuşlarla hızla toparlanabilir.`}
      >
        {r.losers.length ? <PageTable rows={r.losers} tone="down" /> : <p className="text-2">Bu ay toparlanma gerektiren sayfa yok; tüm sayfalar performansını korudu. Harika!</p>}
      </Section>

      {/* Aksiyon kartları */}
      {!!r.actionCards.length && (
        <Section
          eyebrow="05 · Büyüme planı"
          title="Bu sayfaları nasıl büyüteceğiz?"
          intro="Her sayfa Search Console verisi ve son teknik tarama ile analiz edildi; fırsat büyüklüğüne göre önceliklendirilmiş somut adımlar aşağıdadır."
          breakBefore
        >
          <div className="mr-actions">
            {r.actionCards.map((card, i) => <ActionCard key={card.url} card={card} index={i} shot={shots[card.url]} />)}
          </div>
        </Section>
      )}

      {/* Anahtar kelimeler */}
      {r.queries && (
        <Section
          eyebrow="06 · Anahtar kelimeler"
          title="Aramalarda öne çıkanlar ve büyüme alanları"
          intro={`Görünür olunan kelime sayısı ${fmt.num(r.queries.summary.prev_total)} → ${fmt.num(r.queries.summary.total)}; ilk 3’te ${fmt.num(r.queries.summary.prev_top3)} → ${fmt.num(r.queries.summary.top3)}, ilk 10’da ${fmt.num(r.queries.summary.prev_top10)} → ${fmt.num(r.queries.summary.top10)} kelime.`}
          breakBefore
        >
          <div className="mr-grid-2">
            <div>
              <h3 className="mr-h3 mr-up"><TrendingUp size={16} /> Tıklaması artan kelimeler</h3>
              {r.queries.winners.length ? <QueryTable rows={r.queries.winners} tone="up" /> : <p className="text-2">—</p>}
            </div>
            <div>
              <h3 className="mr-h3 mr-brand"><Target size={16} /> Odaklanılacak kelimeler</h3>
              {r.queries.losers.length ? <QueryTable rows={r.queries.losers} tone="down" /> : <p className="text-2">—</p>}
            </div>
          </div>
        </Section>
      )}

      {(r.devices?.length || r.countries?.length) ? (
        <Section eyebrow="07 · Kırılımlar" title="Cihaz ve ülke bazında performans">
          <div className="mr-grid-2">
            {!!r.devices?.length && <BreakdownTable rows={r.devices} label="Cihaz" name={(k) => DEVICE_LABELS[k] || k} />}
            {!!r.countries?.length && <BreakdownTable rows={r.countries} label="Ülke" name={(k) => countryName(k)} />}
          </div>
        </Section>
      ) : null}

      {!!r.quickWins.length && (
        <Section
          eyebrow="08 · Fırsatlar"
          title="Hızlı kazanım: ilk 3’e çok yakın kelimeler"
          intro="Bu sorgularda sayfalar 4–15. sırada; küçük içerik ve başlık iyileştirmeleriyle ilk 3’e taşınırsa tahmini ek tıklama aşağıdadır."
        >
          <table className="table mr-table">
            <thead><tr><th>Sorgu</th><th>Sayfa</th><th className="r">Gösterim</th><th className="r">Pozisyon</th><th className="r">Potansiyel</th></tr></thead>
            <tbody>
              {r.quickWins.map((q) => (
                <tr key={`${q.query}|${q.page}`}>
                  <td className="mr-q">{q.query}</td>
                  <td><PageLink url={q.page} path={q.path} /></td>
                  <td className="r num">{fmt.num(q.impressions)}</td>
                  <td className="r num">{fmt.pos(q.position)}</td>
                  <td className="r num mr-up">+{fmt.num(q.potential)}/ay</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {/* Aksiyon planı + CTA */}
      <Section eyebrow="09 · Aksiyon planı" title="Önümüzdeki 30 gün için yol haritası" breakBefore>
        <ol className="mr-plan">
          {r.plan.map((step, i) => (
            <li key={step.title}>
              <span className="mr-plan-no">{i + 1}</span>
              <div>
                <div className="mr-plan-title">{step.title} <span className={`mr-prio ${PRIORITY[step.priority].cls}`}>{PRIORITY[step.priority].label}</span></div>
                <div className="text-2">{step.action}</div>
                <div className="mr-plan-impact"><Target size={13} /> {step.impact}</div>
              </div>
            </li>
          ))}
        </ol>
      </Section>

      <aside className="mr-cta">
        <div>
          <div className="mr-cta-eyebrow">Sonraki adım</div>
          <h2>{opportunity > 0 ? `~${fmt.num(opportunity)} tıklamalık fırsatı birlikte değerlendirelim` : 'Büyümeyi birlikte hızlandıralım'}</h2>
          <p>Crabs Media SEO ekibi bu plandaki aksiyonları önceliklendirip uygular, sonuçları bir sonraki aylık raporda ölçer. 30 dakikalık strateji görüşmesinde planı birlikte netleştirelim.</p>
        </div>
        <a className="mr-cta-btn" href={CTA_URL} target="_blank" rel="noreferrer">Strateji görüşmesi planla <ArrowRight size={18} /></a>
      </aside>

      <footer className="mr-footer">
        Veri kaynağı: Google Search Console ({r.source === 'daily' ? 'günlük' : 'aylık sayfa'} verisi, {fmt.dateShort(r.dataThrough)} tarihine kadar) · Hazırlayan: Crabs Media
      </footer>
    </div>
  );
}
