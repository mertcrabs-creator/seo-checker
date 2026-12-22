import { GSC_BASE, googleApi } from './googleService.js';

const ROW_LIMIT = 25_000;
const MAX_PAGES = 20; // boyut başına en fazla 500k satır
// Büyük sitelerde kelime × ülke verisi 1M satıra ulaşır; silme/yazma 30 sn varsayılan sınırı aşar
export const SYNC_STATEMENT_TIMEOUT_MS = 15 * 60_000;

export const isoDate = (d) => d.toISOString().slice(0, 10);
export const addDays = (d, n) => new Date(d.getTime() + n * 86_400_000);

export async function fetchAll(userId, property, body, maxPages = MAX_PAGES) {
  const url = `${GSC_BASE}/sites/${encodeURIComponent(property)}/searchAnalytics/query`;
  const rows = [];
  for (let page = 0; page < maxPages; page++) {
    const data = await googleApi(userId, url, {
      method: 'POST',
      body: { ...body, rowLimit: ROW_LIMIT, startRow: page * ROW_LIMIT, dataState: 'all' },
    });
    const batch = data.rows || [];
    rows.push(...batch);
    if (batch.length < ROW_LIMIT) break;
  }
  return rows;
}
