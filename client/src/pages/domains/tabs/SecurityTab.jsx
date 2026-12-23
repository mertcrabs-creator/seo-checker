import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bug, CheckCircle2, ChevronDown, ChevronRight, Circle, EyeOff, FileWarning, Globe, Play, Search, ShieldAlert, ShieldCheck, ShieldX, Shuffle, Wrench,
} from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage } from '../../../api/client';
import { securityApi } from '../../../api/endpoints';
import { Pagination } from '../../../components/ui/DataTable';
import { Alert, EmptyState, ScoreRing, SeverityBadge, Skeleton, Spinner } from '../../../components/ui/Feedback';
import { useToast } from '../../../components/ui/Toast';
import { useDebounce } from '../../../hooks/useDebounce';
import { fmt, safeHref, shortUrl } from '../../../utils/format';

const VERDICT = {
  clean: { label: 'Temiz', cls: 'badge-good', Icon: ShieldCheck, text: 'Zararlı yazılım veya saldırı belirtisi bulunmadı.' },
  at_risk: { label: 'Risk var', cls: 'badge-warning', Icon: ShieldAlert, text: 'Enfeksiyon belirtisi yok ama incelenmesi gereken güvenlik sorunları var.' },
  infected: { label: 'Enfeksiyon belirtisi', cls: 'badge-critical', Icon: ShieldX, text: 'Sitede zararlı kod, spam enjeksiyonu veya kara liste kaydı tespit edildi. Bulguları hemen inceleyin.' },
};

const CATEGORY_ICONS = {
  malicious_code: Bug, seo_spam: EyeOff, redirect: Shuffle, third_party: Globe, exposure: FileWarning, reputation: ShieldAlert,
};

const PHASES = [
  { key: 'pages', label: 'Sayfalar taranıyor' },
  { key: 'scripts', label: 'JavaScript dosyaları inceleniyor' },
  { key: 'cloaking', label: 'Cloaking ve koşullu yönlendirme testi' },
  { key: 'files', label: 'Açık dosya ve arka kapı kontrolü' },
  { key: 'reputation', label: 'Kara liste sorgulaması' },
];

const SOURCES = {
  safe_browsing: 'Google Safe Browsing', virustotal: 'VirusTotal', spamhaus_dbl: 'Spamhaus DBL', surbl: 'SURBL', uribl: 'URIBL',
};
const REP_STATUS = {
  clean: { label: 'Temiz', cls: 'badge-good' },
  listed: { label: 'Listede', cls: 'badge-critical' },
  unknown: { label: 'Sonuç yok', cls: 'badge-neutral' },
  disabled: { label: 'Anahtar yok', cls: 'badge-neutral' },
  error: { label: 'Hata', cls: 'badge-warning' },
};
const FLAG_LABELS = { ip: 'IP adresi', insecure: 'HTTP', safe_browsing: 'Safe Browsing', tld: 'Şüpheli uzantı' };

const SEVERITIES = [
  { key: '', label: 'Tümü' }, { key: 'critical', label: 'Kritik' }, { key: 'warning', label: 'Uyarı' }, { key: 'notice', label: 'Bilgi' },
];

function repDetail(r) {
  if (r.error) return r.error;
  if (r.source === 'safe_browsing') return r.status === 'disabled' ? 'Safe Browsing anahtarı girilmemiş' : `${fmt.num(r.checked)} adres kontrol edildi${r.matches?.length ? `, ${r.matches.length} eşleşme` : ''}`;
  if (r.source === 'virustotal') {
    if (r.status === 'disabled') return 'VirusTotal anahtarı girilmemiş';
    if (!r.stats) return '';
    const total = r.stats.malicious + r.stats.suspicious + r.stats.harmless + r.stats.undetected;
    return `${r.stats.malicious} zararlı, ${r.stats.suspicious} şüpheli / ${total} motor`;
  }
  return r.detail || '';
}

function ScanProgress({ scan }) {
  const current = PHASES.findIndex((p) => p.key === scan.phase);
  const pct = scan.pages_total ? Math.min(1, scan.pages_scanned / scan.pages_total) : 0;
  return (
    <div className="card card-pad" style={{ display: 'grid', gap: 14 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h3 className="row" style={{ gap: 8, fontSize: 15 }}><Spinner size={16} /> Güvenlik taraması sürüyor</h3>
        <span className="muted" style={{ fontSize: 12 }}>{scan.started_at ? `Başladı: ${fmt.dateTime(scan.started_at)}` : 'Sırada'}</span>
      </div>
      <div className="bar-cell">
        <div className="bar-track"><div className="bar-fill" style={{ width: `${(scan.phase === 'pages' ? pct : current > 0 ? 1 : 0) * 100}%` }} /></div>
        <span className="num muted" style={{ fontSize: 12, minWidth: 110, textAlign: 'right' }}>
          {fmt.num(scan.pages_scanned)} / {fmt.num(scan.pages_total || scan.pages_scanned)} sayfa
        </span>
      </div>
      <div style={{ display: 'grid', gap: 6 }}>
        {PHASES.map((p, i) => {
          const done = current > i;
          const active = current === i;
          return (
            <div key={p.key} className="row" style={{ gap: 8, fontSize: 13, color: done ? 'var(--good-ink)' : active ? 'var(--text)' : 'var(--text-3)' }}>
              {done ? <CheckCircle2 size={15} /> : active ? <Spinner size={13} /> : <Circle size={15} />}
              {p.label}
              {p.key === 'scripts' && (done || active) && scan.scripts_scanned > 0 && <span className="muted">({fmt.num(scan.scripts_scanned)} dosya)</span>}
            </div>
          );
        })}
      </div>
      <p className="hint">Tarama arka planda çalışır, bu sayfadan ayrılabilirsiniz. Bittiğinde kritik bulgu varsa bildirim alırsınız.</p>
    </div>
  );
}

const FindingRow = memo(function FindingRow({ f }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="issue">
      <button className="issue-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {open ? <ChevronDown size={18} className="muted" /> : <ChevronRight size={18} className="muted" />}
        <SeverityBadge severity={f.severity} />
        <span className="issue-title">{f.title}</span>
        <span className="badge badge-neutral" style={{ flex: 'none' }}>{f.category_label}</span>
        <span className="num muted" style={{ flex: 'none', minWidth: 74, textAlign: 'right' }}>
          {f.occurrences > 1 ? `${fmt.num(f.occurrences)} yerde` : f.url ? '1 yerde' : 'Site geneli'}
        </span>
      </button>
      {open && (
        <div className="issue-body">
          <p className="text-2">{f.description}</p>
          {f.evidence && (
            <div style={{ display: 'grid', gap: 4 }}>
              <span className="hint">Kanıt</span>
              <code style={{
                display: 'block', fontSize: 12, padding: '10px 12px', borderRadius: 8, background: 'var(--surface-2)', border: '1px solid var(--border)',
                whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: 160, overflow: 'auto',
              }}
              >
                {f.evidence}
              </code>
            </div>
          )}
          <div className="issue-fix">
            <Wrench size={16} />
            <div><strong>Nasıl çözülür: </strong>{f.fix}</div>
          </div>
          {!!f.sample_urls?.length && (
            <div className="url-list">
              {f.sample_urls.map((u) => (
                <div key={u}>
                  <a href={safeHref(u)} target="_blank" rel="noopener noreferrer nofollow" className="truncate" title={u}>{shortUrl(u)}</a>
                </div>
              ))}
              {f.occurrences > f.sample_urls.length && <div className="muted">… ve {fmt.num(f.occurrences - f.sample_urls.length)} yer daha</div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

function Findings({ domainId, scanId, categories, category, setCategory }) {
  const [severity, setSeverity] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const q = useDebounce(search.trim(), 300);
  useEffect(() => setPage(1), [severity, category, q, scanId]);
  const params = { page, pageSize: 25, ...(scanId && { scanId }), ...(severity && { severity }), ...(category && { category }), ...(q && { search: q }) };
  const { data, isLoading, isError, error, isFetching } = useQuery({
    queryKey: ['security', domainId, 'findings', params],
    queryFn: () => securityApi.findings(domainId, params),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="card">
      <div className="card-head" style={{ paddingBottom: 14, display: 'grid', gap: 12 }}>
        <h3 style={{ fontSize: 15 }}>Bulgular</h3>
        <div className="toolbar" style={{ padding: 0 }}>
          <div className="segmented">
            {SEVERITIES.map((s) => <button key={s.key} className={severity === s.key ? 'active' : ''} onClick={() => setSeverity(s.key)}>{s.label}</button>)}
          </div>
          <select className="select select-sm" style={{ width: 190 }} value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Kategori">
            <option value="">Tüm kategoriler</option>
            {Object.entries(categories).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <div className="input-icon">
            <Search size={16} />
            <input className="input input-sm" placeholder="URL veya kanıt ara…" value={search} onChange={(e) => setSearch(e.target.value)} maxLength={200} />
          </div>
          {isFetching && !isLoading && <Spinner size={14} />}
        </div>
      </div>
      <div style={{ borderTop: '1px solid var(--border)' }}>
        {isLoading ? (
          <div className="card-pad"><Skeleton height={180} /></div>
        ) : isError ? (
          <div className="card-pad"><Alert type="error">{errorMessage(error)}</Alert></div>
        ) : !data.rows.length ? (
          <EmptyState icon={ShieldCheck} title={severity || category || q ? 'Bu filtrede bulgu yok' : 'Hiç bulgu yok'}>
            {severity || category || q ? 'Filtreleri değiştirmeyi deneyin.' : 'Tarama, kontrol edilen hiçbir kuralda sorun bulmadı.'}
          </EmptyState>
        ) : (
          data.rows.map((f) => <FindingRow key={f.id} f={f} />)
        )}
      </div>
      {!!data?.total && data.total > 25 && <Pagination page={page} pageSize={25} total={data.total} onPage={setPage} />}
    </div>
  );
}

/** Alan adı bazlı virüs / zararlı yazılım taraması: içerik imzaları, cloaking, açık dosyalar ve kara listeler. */
export default function SecurityTab({ domain }) {
  const id = domain.id;
  const qc = useQueryClient();
  const toast = useToast();
  const [category, setCategory] = useState('');
  const [scanId, setScanId] = useState(null);

  const summary = useQuery({
    queryKey: ['security', id, 'summary'],
    queryFn: () => securityApi.summary(id),
    refetchInterval: (q) => (q.state.data?.running ? 3000 : false),
  });
  const running = Boolean(summary.data?.running);

  // Tarama bittiğinde bulguları tazele ve en son taramaya dön
  const [prevRunning, setPrevRunning] = useState(false);
  if (running !== prevRunning) {
    if (prevRunning && !running) {
      qc.invalidateQueries({ queryKey: ['security', id] });
      setScanId(null);
    }
    setPrevRunning(running);
  }

  const start = useMutation({
    mutationFn: () => securityApi.scan(id),
    onSuccess: () => {
      toast.success('Güvenlik taraması başladı');
      qc.invalidateQueries({ queryKey: ['security', id, 'summary'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (summary.isLoading) return <Skeleton height={320} />;
  if (summary.isError) return <Alert type="error">{errorMessage(summary.error)}</Alert>;
  const s = summary.data;
  const latest = s.latest;

  const startBtn = (
    <button className="btn btn-primary btn-sm" onClick={() => start.mutate()} disabled={running || start.isPending}>
      {running || start.isPending ? <><Spinner size={15} /> Taranıyor…</> : <><Play size={15} /> {latest ? 'Yeniden tara' : 'Taramayı başlat'}</>}
    </button>
  );

  const header = (
    <div className="card card-pad row" style={{ justifyContent: 'space-between', gap: 12 }}>
      <div style={{ display: 'grid', gap: 4, minWidth: 0, flex: '1 1 380px' }}>
        <h3 className="row" style={{ gap: 8, fontSize: 15 }}><ShieldCheck size={17} /> Virüs & zararlı yazılım taraması</h3>
        <p className="text-2" style={{ fontSize: 13 }}>
          {domain.hostname} üzerinde en fazla {fmt.num(s.maxPages)} sayfa ve sitenin kendi JavaScript dosyaları zararlı kod, spam enjeksiyonu,
          gizli yönlendirme ve açık dosyalar için taranır; alan adı kara listelerde sorgulanır.
          {s.intervalDays ? ` Otomatik tarama: ${s.intervalDays} günde bir.` : ' Otomatik tarama kapalı.'}
        </p>
      </div>
      {startBtn}
    </div>
  );

  const sourcesNote = (!s.sources.safeBrowsing || !s.sources.virusTotal) && (
    <Alert type="info">
      İçerik taraması anahtarsız çalışır. Kara liste kontrolünü genişletmek için yönetici hesabıyla <Link to="/settings">Ayarlar</Link> sayfasından
      {!s.sources.safeBrowsing && <> Safe Browsing (Google Cloud → “Safe Browsing API”, ücretsiz)</>}
      {!s.sources.safeBrowsing && !s.sources.virusTotal && ' ve'}
      {!s.sources.virusTotal && <> VirusTotal (virustotal.com, ücretsiz plan)</>} anahtarını girin.
    </Alert>
  );

  if (!latest) {
    return (
      <div className="stack">
        {header}
        {running && <ScanProgress scan={s.running} />}
        {s.failed && !running && <Alert type="error">Son tarama başarısız oldu: {s.failed.error}</Alert>}
        {!running && (
          <div className="card">
            <EmptyState icon={ShieldCheck} title="Henüz güvenlik taraması yapılmadı" action={startBtn}>
              Enjekte edilmiş JavaScript, kripto madencileri, kart skimmer’ları, gizli iframe ve spam bağlantıları, Googlebot’a farklı içerik gösterme,
              arama ziyaretçilerini başka siteye yönlendirme, açıkta kalmış .env/.git/yedek dosyaları ve web shell’ler kontrol edilir.
            </EmptyState>
          </div>
        )}
        {sourcesNote}
      </div>
    );
  }

  const v = VERDICT[latest.verdict] || VERDICT.at_risk;
  const sum = latest.summary || {};
  const viewingOld = scanId && scanId !== latest.id;

  return (
    <div className="stack">
      {header}
      {running && <ScanProgress scan={s.running} />}
      {s.failed && !running && <Alert type="error">Son tarama başarısız oldu ({fmt.dateTime(s.failed.finished_at)}): {s.failed.error}. Aşağıda önceki başarılı tarama gösteriliyor.</Alert>}
      {latest.verdict === 'infected' && <Alert type="error"><strong>{v.label}:</strong> {v.text}</Alert>}

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
        <div className="card card-pad row" style={{ gap: 20, flexWrap: 'nowrap' }}>
          <ScoreRing score={latest.score} size={120} label="Güvenlik" />
          <div style={{ display: 'grid', gap: 6, minWidth: 0 }}>
            <span className={`badge ${v.cls}`} style={{ justifySelf: 'start' }}><v.Icon size={13} /> {v.label}</span>
            <span className="text-2" style={{ fontSize: 12.5 }}>{v.text}</span>
            <span className="muted" style={{ fontSize: 12 }}>
              {fmt.dateTime(latest.finished_at)} · {latest.trigger === 'scheduled' ? 'otomatik' : 'elle'}
            </span>
            <span className="muted" style={{ fontSize: 12 }}>
              {fmt.num(latest.pages_scanned)} sayfa · {fmt.num(latest.scripts_scanned)} JS dosyası
              {sum.fetchErrors ? ` · ${fmt.num(sum.fetchErrors)} sayfaya ulaşılamadı` : ''}
            </span>
          </div>
        </div>

        <div className="card card-pad" style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
          <h3 style={{ fontSize: 15 }}>Bulgu özeti</h3>
          {['critical', 'warning', 'notice'].map((k) => (
            <div key={k} className="row" style={{ justifyContent: 'space-between' }}>
              <SeverityBadge severity={k} />
              <strong className="num">{fmt.num(sum[k] || 0)}</strong>
            </div>
          ))}
        </div>

        <div className="card card-pad" style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
          <h3 style={{ fontSize: 15 }}>Kara listeler</h3>
          {(latest.reputation || []).map((r) => {
            const st = REP_STATUS[r.status] || REP_STATUS.unknown;
            const detail = repDetail(r);
            return (
              <div key={r.source} className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap', gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13 }}>{SOURCES[r.source] || r.source}</div>
                  {detail && <div className="hint truncate" style={{ maxWidth: 240 }} title={detail}>{detail}</div>}
                </div>
                <span className={`badge ${st.cls}`} style={{ flex: 'none' }}>{st.label}</span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
        {Object.entries(s.categories).map(([key, label]) => {
          const c = sum.byCategory?.[key] || {};
          const Icon = CATEGORY_ICONS[key] || ShieldAlert;
          const total = (c.critical || 0) + (c.warning || 0) + (c.notice || 0);
          const tone = c.critical ? 'var(--critical)' : c.warning ? 'var(--warning)' : 'var(--good)';
          return (
            <button
              key={key} type="button" className="card stat" onClick={() => setCategory(category === key ? '' : key)}
              style={{ textAlign: 'left', cursor: 'pointer', outline: category === key ? '2px solid var(--primary)' : undefined }}
              aria-pressed={category === key} title="Bulguları bu kategoriye göre filtrele"
            >
              <span className="stat-label"><span className="stat-icon" style={{ color: tone }}><Icon size={16} /></span>{label}</span>
              <span className="stat-value num">{fmt.num(total)}</span>
              <span className="stat-foot">
                {total ? [c.critical && `${c.critical} kritik`, c.warning && `${c.warning} uyarı`, c.notice && `${c.notice} bilgi`].filter(Boolean).join(' · ') : 'Sorun yok'}
              </span>
            </button>
          );
        })}
      </div>

      {viewingOld && (
        <Alert type="info">
          Geçmiş bir taramanın bulguları gösteriliyor. <button className="btn btn-ghost btn-sm" onClick={() => setScanId(null)}>Son taramaya dön</button>
        </Alert>
      )}
      <Findings domainId={id} scanId={scanId} categories={s.categories} category={category} setCategory={setCategory} />

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))' }}>
        <div className="card">
          <div className="card-head" style={{ paddingBottom: 12 }}>
            <div style={{ display: 'grid', gap: 2 }}>
              <h3 style={{ fontSize: 15 }}>Harici script kaynakları</h3>
              <span className="hint">Sayfalara JavaScript yükleyen dış sunucular. Tanımadığınız bir kaynak enjeksiyon belirtisi olabilir.</span>
            </div>
          </div>
          <div className="table-wrap" style={{ maxHeight: 360, overflow: 'auto' }}>
            <table className="table">
              <thead><tr><th>Sunucu</th><th className="r">Sayfa</th><th className="r">Durum</th></tr></thead>
              <tbody>
                {(latest.third_party || []).slice(0, 100).map((t) => (
                  <tr key={t.host}>
                    <td><span className="cell-main truncate" style={{ display: 'block', maxWidth: 260 }} title={t.sample}>{t.host}</span></td>
                    <td className="r num">{fmt.num(t.pages)}</td>
                    <td className="r">
                      {t.flags.length
                        ? t.flags.map((fl) => <span key={fl} className={`badge ${fl === 'safe_browsing' || fl === 'ip' ? 'badge-critical' : 'badge-warning'}`} style={{ marginLeft: 4 }}>{FLAG_LABELS[fl] || fl}</span>)
                        : <span className="muted">—</span>}
                    </td>
                  </tr>
                ))}
                {!latest.third_party?.length && <tr><td colSpan={3} className="muted">Harici script yok</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card">
          <div className="card-head" style={{ paddingBottom: 12 }}>
            <div style={{ display: 'grid', gap: 2 }}>
              <h3 style={{ fontSize: 15 }}>Tarama geçmişi</h3>
              <span className="hint">Bir taramaya tıklayarak o tarihteki bulguları görüntüleyin.</span>
            </div>
          </div>
          <div className="table-wrap" style={{ maxHeight: 360, overflow: 'auto' }}>
            <table className="table">
              <thead><tr><th>Tarih</th><th>Sonuç</th><th className="r">Puan</th><th className="r">Kritik / Uyarı</th></tr></thead>
              <tbody>
                {s.history.map((h) => {
                  const hv = VERDICT[h.verdict] || VERDICT.at_risk;
                  const selected = (scanId || latest.id) === h.id;
                  return (
                    <tr key={h.id} className="clickable" onClick={() => setScanId(h.id === latest.id ? null : h.id)} style={selected ? { background: 'var(--surface-hover)' } : undefined}>
                      <td>{fmt.dateTime(h.finished_at)}<div className="cell-sub">{h.trigger === 'scheduled' ? 'Otomatik' : 'Elle'} · {fmt.num(h.pages_scanned)} sayfa</div></td>
                      <td><span className={`badge ${hv.cls}`}>{hv.label}</span></td>
                      <td className="r num">{h.score ?? '—'}</td>
                      <td className="r num">{fmt.num(h.critical)} / {fmt.num(h.warning)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {sourcesNote}
    </div>
  );
}