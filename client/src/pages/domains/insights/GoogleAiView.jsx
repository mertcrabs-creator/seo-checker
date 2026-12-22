import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChartSpline, Eye, MousePointerClick, Percent, PieChart } from 'lucide-react';
import { useState } from 'react';
import { errorMessage } from '../../../api/client';
import { insightApi } from '../../../api/endpoints';
import TrendChart, { METRICS } from '../../../components/charts/TrendChart';
import { Alert, Delta, EmptyState, Skeleton } from '../../../components/ui/Feedback';
import { countryName, DAY_OPTIONS, DEVICE_LABELS, fmt, relativeChange } from '../../../utils/format';
import { PageLink, Tiles, Tip } from './common';

const TYPES = [
  { key: 'all', label: 'Tümü' },
  { key: 'web', label: 'Web araması' },
  { key: 'webMultimodal', label: 'Lens ve görselle arama' },
  { key: 'discover', label: 'Keşfet' },
];
const typeLabel = (key) => TYPES.find((t) => t.key === key)?.label || key;

function BreakdownTable({ title, sub, head, rows, render, change = true }) {
  return (
    <div className="card">
      <div className="card-head"><div><h3>{title}</h3>{sub && <p>{sub}</p>}</div></div>
      <div className="table-wrap" style={{ marginTop: 10 }}>
        <table className="table">
          <thead><tr><th>{head}</th><th className="r">Gösterim</th>{change && <th className="r">Değişim</th>}<th className="r">Tıklama</th><th className="r">TO</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td className="cell-main">{render(r.key)}</td>
                <td className="r num">{fmt.num(r.impressions)}</td>
                {change && <td className="r"><Delta value={relativeChange(r.impressions, r.prev_impressions)} /></td>}
                <td className="r num">{fmt.num(r.clicks)}</td>
                <td className="r num">{fmt.pct(r.ctr)}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={change ? 5 : 4} className="muted">Veri yok</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Google'ın yapay zekâ özelliklerinde (AI Overviews, AI Mode) sitenin gösterim ve tıklamaları: Search Console verisi. */
export default function GoogleAiView({ domain }) {
  const [days, setDays] = useState(28);
  const [type, setType] = useState('all');
  const [metric, setMetric] = useState('impressions');
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['gsc', domain.id, 'google-ai', days, type],
    queryFn: () => insightApi.googleAi(domain.id, { days, type }),
    placeholderData: keepPreviousData,
    // İlk çekim ana senkron bittikten sonra arka planda tamamlanır
    refetchInterval: (q) => (q.state.data && !q.state.data.syncedAt && !q.state.data.error ? 15_000 : false),
  });

  if (isLoading) return <Skeleton height={320} />;
  if (isError) return <Alert type="error">{errorMessage(error)}</Alert>;

  const failed = data.error && <Alert type="warning">Google yapay zekâ verisinin bir kısmı son senkronda alınamadı: {data.error}</Alert>;
  if (!data.range) {
    return (
      <div className="stack">
        {failed}
        <div className="card">
          {data.syncedAt ? (
            <EmptyState icon={ChartSpline} title="Google yapay zekâ sonuçlarında gösterim yok">
              Search Console, {fmt.dateShort(data.dataStart)} 2026’dan bu yana bu site için yapay zekâ gösterimi bildirmedi.
            </EmptyState>
          ) : (
            <EmptyState icon={ChartSpline} title="Yapay zekâ verisi henüz çekilmedi">
              Bir sonraki Search Console senkronunda otomatik gelir. Hemen çekmek için üstteki “Verileri güncelle” düğmesini kullanın.
            </EmptyState>
          )}
        </div>
      </div>
    );
  }

  const { current: c, previous: p, webShare, range } = data;
  const foot = (value) => (p ? <><Delta value={value} /> önceki döneme göre</> : 'önceki dönem için veri yok');
  const listSub = `${fmt.dateShort(range.listStart)} – ${fmt.dateShort(range.end)}`;
  return (
    <div className="stack">
      {failed}
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="segmented" role="tablist" aria-label="Arama türü" style={{ flexWrap: 'wrap' }}>
          {TYPES.map((t) => <button key={t.key} role="tab" aria-selected={type === t.key} className={type === t.key ? 'active' : ''} onClick={() => setType(t.key)}>{t.label}</button>)}
        </div>
        <select className="select select-sm" style={{ width: 150 }} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Tarih aralığı">
          {DAY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
      <Tiles items={[
        { label: 'Yapay zekâ gösterimi', value: fmt.num(c.impressions), icon: Eye, foot: foot(relativeChange(c.impressions, p?.impressions)) },
        { label: 'Yapay zekâ tıklaması', value: fmt.num(c.clicks), icon: MousePointerClick, foot: foot(relativeChange(c.clicks, p?.clicks)) },
        { label: 'TO (CTR)', value: fmt.pct(c.ctr), icon: Percent, foot: p ? `önceki dönem ${fmt.pct(p.ctr)}` : 'önceki dönem için veri yok' },
        { label: 'Web gösterimindeki payı', value: fmt.pct(webShare.impressions), icon: PieChart, foot: `web tıklamalarının ${fmt.pct(webShare.clicks)} kadarı` },
      ]} />
      <div className="card">
        <div className="card-head">
          <div>
            <h3 className="row" style={{ gap: 8 }}><ChartSpline size={17} /> Google yapay zekâ sonuçlarında görünürlük</h3>
            <p>{fmt.dateShort(range.start)} – {fmt.dateShort(range.end)} · Search Console</p>
          </div>
          <div className="segmented" role="tablist" aria-label="Metrik">
            {['impressions', 'clicks', 'ctr'].map((k) => <button key={k} role="tab" aria-selected={metric === k} className={metric === k ? 'active' : ''} onClick={() => setMetric(k)}>{METRICS[k].label}</button>)}
          </div>
        </div>
        <Tip>
          AI Overviews ve AI Mode gibi Google yapay zekâ özelliklerindeki gösterim ve tıklamalar. Google bu veride hangi sorguda çıktığınızı ve
          pozisyonu paylaşmıyor; veri {fmt.dateShort(data.dataStart)} 2026’da başlıyor ve Gemini uygulamasını kapsamıyor.
        </Tip>
        <div className="card-body"><TrendChart data={data.daily} metric={metric} /></div>
      </div>
      <BreakdownTable title="Yapay zekâ sonuçlarında çıkan sayfalar" sub={`${listSub} · en çok gösterim alan ${fmt.num(data.pages.length)} sayfa`} head="Sayfa" rows={data.pages} render={(k) => <PageLink url={k} max={420} />} />
      <div className="grid grid-2">
        <BreakdownTable title="Ülkeler" sub={listSub} head="Ülke" rows={data.countries} render={countryName} />
        <div className="stack">
          <BreakdownTable title="Arama türü" head="Tür" rows={data.byType} render={typeLabel} change={false} />
          <BreakdownTable title="Cihazlar" sub={type === 'discover' ? 'Keşfet için cihaz kırılımı yok' : listSub} head="Cihaz" rows={data.devices} render={(k) => DEVICE_LABELS[k] || k} />
        </div>
      </div>
    </div>
  );
}
