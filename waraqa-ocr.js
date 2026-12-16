/**
 * Waraqa v1 Browser Manager — handles offline Cache Storage downloads,
 * streaming progress, and a parallel Web Worker pool for fast multi-page Arabic OCR.
 */

const ORT_VERSION = '1.31.1';
const ORT_CDN_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const HF_BASE = 'https://huggingface.co/ieasybooks-org/waraqa/resolve/main/';

export const WARAQA_CACHE_NAME = 'arabocr-waraqa-v1';
const WARAQA_META_KEY = 'arabocr-waraqa-meta-v1';

const CACHE_KEYS = {
  lines: 'https://arabocr.local/waraqa/lines.onnx',
  'v1-int8': 'https://arabocr.local/waraqa/v1-int8.onnx',
  v1: 'https://arabocr.local/waraqa/v1.onnx'
};

export const WARAQA_VARIANTS = {
  'v1-int8': {
    id: 'v1-int8',
    label: 'Waraqa v1 INT8 (~19 MB · Fastest)',
    readerPath: 'models/v1-int8.onnx',
    linesPath: 'book/lines.onnx',
    approxMb: 19.2
  },
  v1: {
    id: 'v1',
    label: 'Waraqa v1 FP16 (~29 MB · Full Precision)',
    readerPath: 'models/v1.onnx',
    linesPath: 'book/lines.onnx',
    approxMb: 29.1
  }
};

let activeDownloadController = null;
let workerPool = [];
let poolVariant = null;
let nextJobId = 1;

// ---------- Cache & Storage Helpers ----------
export async function getWaraqaCacheStatus(variant = 'v1-int8') {
  if (typeof caches === 'undefined') {
    return { cached: false, linesCached: false, readerCached: false, sizeMb: 0 };
  }
  try {
    const cache = await caches.open(WARAQA_CACHE_NAME);
    const [linesResp, int8Resp, fp16Resp] = await Promise.all([
      cache.match(CACHE_KEYS.lines),
      cache.match(CACHE_KEYS['v1-int8']),
      cache.match(CACHE_KEYS.v1)
    ]);

    const linesSize = Number(linesResp?.headers.get('content-length') || 0);
    const int8Size = Number(int8Resp?.headers.get('content-length') || 0);
    const fp16Size = Number(fp16Resp?.headers.get('content-length') || 0);

    const readerCached = variant === 'v1' ? Boolean(fp16Resp) : Boolean(int8Resp);
    const linesCached = Boolean(linesResp);
    const totalBytes = linesSize + int8Size + fp16Size;

    return {
      cached: linesCached && readerCached,
      linesCached,
      readerCached,
      int8Cached: linesCached && Boolean(int8Resp),
      fp16Cached: linesCached && Boolean(fp16Resp),
      sizeMb: Math.round((totalBytes / (1024 * 1024)) * 10) / 10
    };
  } catch {
    return { cached: false, linesCached: false, readerCached: false, sizeMb: 0 };
  }
}

async function fetchStreamToBlob(url, signal, onChunk) {
  const resp = await fetch(url, { mode: 'cors', signal });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} downloading ${url}`);
  }
  const total = Number(resp.headers.get('content-length') || 0);
  if (!resp.body || !resp.body.getReader) {
    const blob = await resp.blob();
    onChunk?.(blob.size, blob.size);
    return { blob, size: blob.size };
  }

  const reader = resp.body.getReader();
  const chunks = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    onChunk?.(received, total);
  }
  return {
    blob: new Blob(chunks, { type: 'application/octet-stream' }),
    size: received
  };
}

async function precacheOrtWasmRuntime(signal) {
  const urls = [
    `${ORT_CDN_BASE}ort.wasm.min.mjs`,
    `${ORT_CDN_BASE}ort-wasm-simd-threaded.mjs`,
    `${ORT_CDN_BASE}ort-wasm-simd-threaded.wasm`
  ];
  await Promise.allSettled(
    urls.map((u) => fetch(u, { mode: 'cors', signal }).catch(() => null))
  );
}

export function cancelWaraqaDownload() {
  if (activeDownloadController) {
    activeDownloadController.abort();
    activeDownloadController = null;
  }
}

export async function downloadWaraqaModels(variant = 'v1-int8', onProgress) {
  cancelWaraqaDownload();
  activeDownloadController = new AbortController();
  const { signal } = activeDownloadController;

  const spec = WARAQA_VARIANTS[variant] || WARAQA_VARIANTS['v1-int8'];

  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(() => {});
  }

  try {
    const cache = await caches.open(WARAQA_CACHE_NAME);

    onProgress?.('Caching ONNX Runtime Web WASM for offline use...', 3);
    await precacheOrtWasmRuntime(signal);

    // 1. Download line detector (4.8 MB) if not already cached
    const existingLines = await cache.match(CACHE_KEYS.lines);
    if (!existingLines) {
      onProgress?.('Downloading Waraqa line detector (4.8 MB)...', 8);
      const linesRes = await fetchStreamToBlob(`${HF_BASE}${spec.linesPath}`, signal, (rec, tot) => {
        const recMb = (rec / (1024 * 1024)).toFixed(1);
        const totMb = tot ? (tot / (1024 * 1024)).toFixed(1) : '4.8';
        const pct = tot ? 8 + Math.round((rec / tot) * 22) : 18;
        onProgress?.(`Downloading line detector (${recMb} / ${totMb} MB)...`, pct);
      });
      await cache.put(
        CACHE_KEYS.lines,
        new Response(linesRes.blob, {
          headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(linesRes.size) }
        })
      );
    }

    // 2. Download Arabic line reader (14.4 MB INT8 or 24.3 MB FP16)
    const readerKey = CACHE_KEYS[spec.id];
    onProgress?.(`Downloading ${spec.label}...`, 32);
    const readerRes = await fetchStreamToBlob(`${HF_BASE}${spec.readerPath}`, signal, (rec, tot) => {
      const recMb = (rec / (1024 * 1024)).toFixed(1);
      const totMb = tot ? (tot / (1024 * 1024)).toFixed(1) : String(spec.approxMb);
      const pct = tot ? 32 + Math.round((rec / tot) * 65) : 65;
      onProgress?.(`Downloading Waraqa ${spec.id} (${recMb} / ${totMb} MB)...`, pct);
    });
    await cache.put(
      readerKey,
      new Response(readerRes.blob, {
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(readerRes.size) }
      })
    );

    localStorage.setItem(
      WARAQA_META_KEY,
      JSON.stringify({ variant: spec.id, downloadedAt: new Date().toISOString() })
    );

    await terminateWaraqaPool();
    onProgress?.('Waraqa v1 cached locally for offline use!', 100);
    return await getWaraqaCacheStatus(spec.id);
  } finally {
    activeDownloadController = null;
  }
}

export async function deleteWaraqaCache() {
  await terminateWaraqaPool();
  if (typeof caches !== 'undefined') {
    await caches.delete(WARAQA_CACHE_NAME);
  }
  try {
    localStorage.removeItem(WARAQA_META_KEY);
  } catch {
    // ignore
  }
}

// ---------- Parallel Web Worker Pool ----------
class WaraqaWorkerClient {
  constructor() {
    this.worker = new Worker('./waraqa-worker.js', { type: 'module' });
    this.pending = new Map();

    this.worker.onmessage = (e) => {
      const msg = e.data;
      const entry = this.pending.get(msg.jobId);
      if (!entry) return;

      if (msg.type === 'progress') {
        entry.onProgress?.(msg.stage, msg.progress);
        return;
      }

      this.pending.delete(msg.jobId);
      if (msg.type === 'error') {
        entry.reject(new Error(msg.message));
      } else {
        entry.resolve(msg.result ?? true);
      }
    };

    this.worker.onerror = (err) => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error(err.message || 'Waraqa worker crashed'));
      }
      this.pending.clear();
    };
  }

  init(variant) {
    const jobId = nextJobId++;
    return new Promise((resolve, reject) => {
      this.pending.set(jobId, { resolve, reject });
      this.worker.postMessage({ type: 'init', variant, jobId });
    });
  }

  recognizeRgba({ rgbaBuffer, width, height, variant, includeBoxes = false, onProgress }) {
    const jobId = nextJobId++;
    return new Promise((resolve, reject) => {
      this.pending.set(jobId, { resolve, reject, onProgress });
      this.worker.postMessage(
        { type: 'recognize', rgbaBuffer, width, height, variant, includeBoxes, jobId },
        [rgbaBuffer]
      );
    });
  }

  terminate() {
    for (const [, entry] of this.pending) {
      entry.reject(new Error('OCR cancelled'));
    }
    this.pending.clear();
    this.worker.terminate();
  }
}

export async function terminateWaraqaPool() {
  const old = workerPool;
  workerPool = [];
  poolVariant = null;
  for (const client of old) {
    client.terminate();
  }
}

export async function ensureWaraqaPool(variant = 'v1-int8', count = 1, onStatus) {
  const status = await getWaraqaCacheStatus(variant);
  if (!status.cached) {
    await downloadWaraqaModels(variant, onStatus);
  }

  if (poolVariant && poolVariant !== variant) {
    await terminateWaraqaPool();
  }

  const desired = Math.max(1, count);
  if (workerPool.length < desired) {
    onStatus?.(`Starting ${desired} Waraqa worker${desired === 1 ? '' : 's'}...`, 12);
    const toCreate = desired - workerPool.length;
    const created = Array.from({ length: toCreate }, () => new WaraqaWorkerClient());
    await Promise.all(created.map((c) => c.init(variant)));
    workerPool.push(...created);
    poolVariant = variant;
  }

  return workerPool.slice(0, desired);
}

export function getWaraqaPoolCount() {
  return workerPool.length;
}
