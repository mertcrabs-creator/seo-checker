import { parentPort } from 'node:worker_threads';
import { analyzePage } from './pageAnalyzer.js';

// `content` sadece tek sayfa analizi içindir; taramada gövde metni geri taşınmaz
parentPort.on('message', ({ res, siteHost }) => {
  try {
    const { content, ...analysis } = analyzePage(res, siteHost);
    parentPort.postMessage({ analysis });
  } catch (err) {
    parentPort.postMessage({ error: err.message });
  }
});
