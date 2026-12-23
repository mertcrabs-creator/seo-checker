import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { heavyJobLimiter } from '../middleware/security.js';
import { validate } from '../middleware/validate.js';
import { monthlyReport } from '../services/reports/monthlyReportService.js';
import { getScreenshots, queueScreenshots } from '../services/reports/screenshotService.js';
import { badRequest } from '../utils/httpError.js';

/** /api/domains/:id/reports — req.domain üst yönlendiricide yüklenir. */
const router = Router();
const requireGsc = (req, _res, next) => next(req.domain.gsc_property ? undefined : badRequest('Aylık rapor için Search Console bağlantısı gerekli'));
const monthQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Ay YYYY-AA biçiminde olmalı').optional() });
const shotBody = z.object({ month: monthQuery.shape.month, force: z.boolean().optional() });

// Rapor her açıldığında eksik/başarısız/eski ekran görüntüleri otomatik kuyruğa alınır (kuyruk tekrarları eler)
router.get('/monthly', requireGsc, validate({ query: monthQuery }), async (req, res) => {
  const report = await monthlyReport(req.domain, req.valid.query.month);
  if (report.screenshotUrls?.length) {
    const queued = await queueScreenshots(req.domain.id, report.screenshotUrls).catch(() => 0);
    if (queued) report.screenshots = await getScreenshots(req.domain.id, report.screenshotUrls);
    report.screenshotsPending = Object.values(report.screenshots || {}).filter((s) => s.status === 'queued' || s.status === 'running').length;
  }
  res.json(report);
});

// URL'ler istemciden alınmaz: raporun odak sayfaları sunucuda yeniden hesaplanır (yalnızca bu mülkün sayfaları)
router.post('/monthly/screenshots', heavyJobLimiter, requireGsc, validate({ body: shotBody }), async (req, res) => {
  const report = await monthlyReport(req.domain, req.valid.body.month);
  const urls = report.screenshotUrls || [];
  const queued = await queueScreenshots(req.domain.id, urls, { force: req.valid.body.force });
  res.status(202).json({ queued, total: urls.length });
});

// Yoklama için hafif uç: görüntü verisi olmadan yalnızca bekleyen iş sayısı
router.get('/monthly/screenshots/status', requireGsc, async (req, res) => {
  const { rows: [r] } = await query(
    // Süreç yeniden başlarsa takılı kalan kayıtlar yoklamayı sonsuza dek sürdürmesin
    `SELECT count(*) FILTER (WHERE status IN ('queued', 'running') AND updated_at > now() - interval '15 minutes')::int AS pending
       FROM report_screenshots WHERE domain_id = $1`,
    [req.domain.id],
  );
  res.json({ pending: r.pending });
});

export default router;
