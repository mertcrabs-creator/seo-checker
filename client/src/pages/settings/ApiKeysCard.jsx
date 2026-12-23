import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink, KeySquare } from 'lucide-react';
import { useState } from 'react';
import { errorMessage } from '../../api/client';
import { adminApi } from '../../api/endpoints';
import { Alert, Modal, Skeleton, Spinner } from '../../components/ui/Feedback';
import { useToast } from '../../components/ui/Toast';

const GCP = 'https://console.cloud.google.com/apis/credentials';

/** Sunucudaki sağlayıcı kodlarının (apiKeyService.js) arayüz karşılığı */
const GROUPS = [
  ['Yapay zekâ soru takibi', [
    ['claude', 'Claude', 'Soruları Claude’a sorar', 'https://platform.claude.com/settings/keys'],
    ['chatgpt', 'ChatGPT', 'Soruları ChatGPT’ye sorar', 'https://platform.openai.com/api-keys'],
    ['perplexity', 'Perplexity', 'Soruları Perplexity’ye sorar', 'https://www.perplexity.ai/account/api/keys'],
    ['gemini', 'Gemini', 'Soruları Gemini’ye sorar', 'https://aistudio.google.com/apikey'],
  ]],
  ['Google sonuçları ve bağlantılar', [
    ['serpapi', 'SerpApi', 'Canlı Google sıralaması ve AI Overview takibi', 'https://serpapi.com/manage-api-key'],
    ['dataforseo', 'DataForSEO', 'Lokasyon bazlı sıralamalar (kullandıkça öde)', 'https://app.dataforseo.com/api-access'],
    ['bing', 'Bing Webmaster Tools', 'Backlink keşfi', 'https://www.bing.com/webmasters'],
    ['openpagerank', 'Open PageRank', 'Bağlantı veren sitelerin otoritesi', 'https://keywordseverywhere.com/account/openpagerank'],
  ]],
  ['Hız ve güvenlik', [
    ['pagespeed', 'PageSpeed Insights', 'Hız testleri; girilmezse düşük kotayla çalışır', GCP],
    ['crux', 'Chrome UX Report', 'Core Web Vitals geçmişi; boşsa PageSpeed anahtarı denenir', GCP],
    ['safebrowsing', 'Google Safe Browsing', 'Kara liste kontrolü; boşsa PageSpeed anahtarı denenir', GCP],
    ['virustotal', 'VirusTotal', 'Zararlı yazılım itibar kontrolü', 'https://www.virustotal.com/gui/my-apikey'],
  ]],
  ['Bildirim', [
    ['telegram', 'Telegram', 'Uyarıları Telegram’a gönderir', 'https://t.me/BotFather'],
  ]],
];

const FIELD_HINTS = {
  'claude.workspaceId': <>Yalnızca anahtar bir workspace’e bağlı değilse gerekir. <a href="https://platform.claude.com/settings/workspaces" target="_blank" rel="noopener noreferrer">Workspaces</a> sayfasında bulunur, “wrkspc_” ile başlar.</>,
  'telegram.chatId': 'Sohbet kimliğinizi @userinfobot gösterir.',
};

function KeyForm({ item, name, url, onClose }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [values, setValues] = useState(() => Object.fromEntries(item.fields.map((f) => [f.name, f.value || ''])));
  const done = (message) => {
    toast.success(message);
    // Anahtarın açtığı ekranlar (soru takibi, SERP, sıralamalar…) güncel durumu göstersin
    qc.invalidateQueries();
    onClose();
  };
  const save = useMutation({ mutationFn: () => adminApi.saveApiKey(item.provider, { values }), onSuccess: () => done(`${name} kaydedildi`) });
  const remove = useMutation({ mutationFn: () => adminApi.removeApiKey(item.provider), onSuccess: () => done(`${name} anahtarı silindi`) });
  const busy = save.isPending || remove.isPending;
  const error = save.error || remove.error;
  const valid = item.fields.every((f) => !f.required || values[f.name].trim() || f.last4);

  return (
    <form style={{ display: 'grid', gap: 14 }} autoComplete="off" onSubmit={(e) => { e.preventDefault(); if (valid && !busy) save.mutate(); }}>
      {error && <Alert type="error">{errorMessage(error)}</Alert>}
      {item.fields.map((f) => (
        <div className="field" key={f.name}>
          <label htmlFor={`ak-${f.name}`}>{f.label}{!f.required && ' (isteğe bağlı)'}</label>
          <input
            id={`ak-${f.name}`} className="input" type={f.secret ? 'password' : 'text'} autoComplete={f.secret ? 'new-password' : 'off'} spellCheck={false} maxLength={500}
            value={values[f.name]} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
            placeholder={f.last4 ? `Kayıtlı: ••••${f.last4} (değiştirmeyecekseniz boş bırakın)` : ''}
          />
          {FIELD_HINTS[`${item.provider}.${f.name}`] && <span className="hint">{FIELD_HINTS[`${item.provider}.${f.name}`]}</span>}
        </div>
      ))}
      <a className="hint row" style={{ gap: 5 }} href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> Anahtarı nereden alırım?</a>
      <div className="row">
        <button className="btn btn-primary" disabled={!valid || busy}>{save.isPending ? <Spinner size={16} /> : 'Kaydet'}</button>
        {item.updatedAt && (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => window.confirm(`${name} anahtarı silinsin mi?`) && remove.mutate()}>Anahtarı sil</button>
        )}
      </div>
    </form>
  );
}

/** Yalnızca admin görür; anahtarlar sunucudan maskeli gelir. */
export default function ApiKeysCard() {
  const { data, isLoading, isError, error } = useQuery({ queryKey: ['api-keys'], queryFn: adminApi.apiKeys });
  const [open, setOpen] = useState(null);
  const byProvider = Object.fromEntries((data?.keys || []).map((k) => [k.provider, k]));

  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h3 className="row" style={{ gap: 8 }}><KeySquare size={17} /> API anahtarları</h3>
          <p>Şifreli saklanır ve kaydedince hemen kullanılır. Hepsi isteğe bağlıdır; yalnızca anahtarı girilen servisler çalışır.</p>
        </div>
      </div>
      <div className="card-body" style={{ display: 'grid', gap: 20 }}>
        {isLoading ? <Skeleton height={320} /> : isError ? <Alert type="error">{errorMessage(error)}</Alert> : GROUPS.map(([title, items]) => (
          <section key={title}>
            <h4 className="text-2" style={{ margin: '0 0 4px', fontSize: 13 }}>{title}</h4>
            {items.map(([provider, name, about, url]) => {
              const item = byProvider[provider];
              if (!item) return null;
              const last4 = item.fields.find((f) => f.last4)?.last4;
              return (
                <div key={provider} className="row" style={{ justifyContent: 'space-between', gap: 12, padding: '10px 0', borderTop: '1px solid var(--border)' }}>
                  <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                    <strong>{name}</strong>
                    <div className="hint">{about}</div>
                  </div>
                  <div className="row" style={{ gap: 10 }}>
                    {item.configured && <span className="badge badge-good"><CheckCircle2 size={13} /> ••••{last4}</span>}
                    {item.unreadable && <span className="badge badge-warning">Yeniden girin</span>}
                    <button className="btn btn-secondary btn-sm" onClick={() => setOpen({ item, name, url })} aria-label={`${name} anahtarını ${item.configured ? 'değiştir' : 'gir'}`}>
                      {item.configured ? 'Değiştir' : 'Anahtar gir'}
                    </button>
                  </div>
                </div>
              );
            })}
          </section>
        ))}
      </div>
      {open && <Modal title={`${open.name} anahtarı`} onClose={() => setOpen(null)}><KeyForm {...open} onClose={() => setOpen(null)} /></Modal>}
    </div>
  );
}
