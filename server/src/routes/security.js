import { Router } from 'express';
import { heavyJobLimiter } from '../middleware/security.js';
import { validate } from '../middleware/validate.js';
import * as malware from '../services/security/malwareService.js';
import { securityFindingsQuery } from '../validation/schemas.js';

/** /api/domains/:id/security — virüs / zararlı yazılım taraması. Alan adı erişimi üst router'da (loadDomain) doğrulanır. */
const router = Router({ mergeParams: true });

router.get('/summary', async (req, res) => {
  res.json(await malware.summary(req.domain));
});

router.get('/findings', validate({ query: securityFindingsQuery }), async (req, res) => {
  res.json(await malware.listFindings(req.domain, req.valid.query));
});

/** Taramayı arka planda başlatır; ilerleme /summary ile izlenir. */
router.post('/scan', heavyJobLimiter, async (req, res) => {
  const scan = await malware.startScan(req.domain, 'manual');
  res.status(202).json(scan);
});

export default router;
