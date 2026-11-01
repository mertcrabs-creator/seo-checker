import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

/**
 * HTML ayrıştırma CPU yoğundur: ana thread'de yapılırsa binlerce sayfalık tarama boyunca API yanıtları
 * ve ölçülen yanıt süreleri gecikir. Analiz küçük bir worker havuzunda çalışır; bozuk bir sayfa
 * yalnızca kendi worker'ını düşürür, boşta kalan worker'lar kapanıp belleği geri verir.
 */
const SIZE = Math.min(4, Math.max(1, availableParallelism() - 1));
const TASK_TIMEOUT_MS = 60_000;
const IDLE_MS = 60_000;
const WORKER_URL = new URL('./analyzeWorker.js', import.meta.url);

const idle = [];
const waiting = [];
let total = 0;
let idleTimer = null;

function finish(worker) {
  const { task } = worker;
  worker.task = null;
  clearTimeout(task.timer);
  return task;
}

function spawn() {
  const worker = new Worker(WORKER_URL, { resourceLimits: { maxOldGenerationSizeMb: 256 } });
  total++;
  worker.unref();
  worker.on('message', ({ analysis, error }) => {
    const task = finish(worker);
    if (error) task.reject(new Error(error));
    else task.resolve(analysis);
    worker.unref();
    idle.push(worker);
    pump();
  });
  worker.on('error', (err) => {
    worker.failure = err;
  });
  worker.on('exit', () => {
    total--;
    const at = idle.indexOf(worker);
    if (at >= 0) idle.splice(at, 1);
    if (worker.task) finish(worker).reject(worker.failure || new Error('Sayfa analizi yarıda kesildi'));
    pump();
  });
  return worker;
}

function pump() {
  while (waiting.length) {
    const worker = idle.pop() || (total < SIZE ? spawn() : null);
    if (!worker) return;
    const task = waiting.shift();
    clearTimeout(idleTimer);
    worker.task = task;
    worker.ref();
    task.timer = setTimeout(() => {
      worker.failure = new Error('Sayfa analizi zaman aşımına uğradı');
      worker.terminate();
    }, TASK_TIMEOUT_MS);
    worker.postMessage(task.message);
  }
  if (total && idle.length === total) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => idle.splice(0).forEach((w) => w.terminate()), IDLE_MS);
    idleTimer.unref();
  }
}

/** analyzePage ile aynı sonucu ({ data, issues, links, anchors, keywords }) worker'da üretir. */
export function analyzeInWorker({ body, finalUrl, headers, ttfb, decodedBytes }, siteHost) {
  return new Promise((resolve, reject) => {
    waiting.push({ message: { res: { body, finalUrl, headers, ttfb, decodedBytes }, siteHost }, resolve, reject });
    pump();
  });
}
