/**
 * Client-side Falcon-OCR ONNX Runtime Web engine (WebGPU + WASM fallback)
 * with local browser Cache Storage persistence for 100% offline PWA execution.
 *
 * Implements the exact TII Falcon-OCR early-fusion preprocessing, hybrid attention mask,
 * 2D spatial + temporal RoPE positions, GPT-2 ByteLevel BPE decoding, and KV-cache
 * autoregressive decoding matching `acid1burn/falcon_ocr_kv_token_q8.onnx` /
 * `ningpp/Falcon-OCR-ONNX` (and any future Falcon-OCR-Arabic ONNX export sharing
 * the same `falcon_ocr` architecture).
 */

export const ORT_VERSION = '1.31.1';
export const ORT_CDN_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const ORT_MODULE_URL = `${ORT_CDN_BASE}ort.webgpu.min.mjs`;
const MODEL_CACHE_NAME = 'arabocr-models-v1';
const MODEL_META_KEY = 'arabocr-falcon-model-meta-v1';

const CACHE_KEY_PREFIX = 'https://arabocr.local/models/falcon/';
const CACHE_KEYS = {
  onnx: `${CACHE_KEY_PREFIX}model.onnx`,
  config: `${CACHE_KEY_PREFIX}config.json`,
  tokenizer: `${CACHE_KEY_PREFIX}tokenizer.json`
};

export const FALCON_PRESETS = {
  'falcon-ocr-q8': {
    id: 'falcon-ocr-q8',
    name: 'Falcon-OCR v1.5 (INT8 ONNX · ~434 MB)',
    repo: 'acid1burn/falcon_ocr_kv_token_q8.onnx',
    onnxFile: 'falcon_ocr_kv_token_q8.onnx',
    approxSizeMb: 434,
    license: 'Apache-2.0',
    notes:
      'Quantized INT8 export of TII Falcon-OCR (270M early-fusion VLM with 6,766 Arabic BPE tokens). Ready to download and run offline.'
  }
};

const CATEGORY_PROMPTS = {
  plain: 'Extract the text content from this image.',
  text: 'Extract the text content from this image.',
  table: 'Extract the table content from this image.',
  formula: 'Extract the formula content from this image.'
};

// Exact fallback prompt token IDs verified against Falcon-OCR tokenizer.json
const FALLBACK_PROMPT_IDS = {
  plain: [46021, 790, 2757, 3463, 1211, 1112, 6883, 537, 709, 257],
  text: [46021, 790, 2757, 3463, 1211, 1112, 6883, 537, 709, 257],
  table: [46021, 790, 4336, 3463, 1211, 1112, 6883, 537, 709, 257],
  formula: [46021, 790, 12211, 3463, 1211, 1112, 6883, 537, 709, 257]
};

// Runtime singleton state
let ortModule = null;
let ortSession = null;
let activeBackend = null;
let loadedConfig = null;
let loadedTokenizer = null;
let activeAbortController = null;

// ---------- GPT-2 ByteLevel BPE Helpers ----------
function buildByteLevelTables() {
  const bs = [];
  for (let i = 33; i <= 126; i++) bs.push(i);
  for (let i = 161; i <= 172; i++) bs.push(i);
  for (let i = 174; i <= 255; i++) bs.push(i);

  const cs = bs.slice();
  let n = 0;
  for (let b = 0; b < 256; b++) {
    if (!bs.includes(b)) {
      bs.push(b);
      cs.push(256 + n);
      n++;
    }
  }

  const byteToChar = new Map();
  const charToByte = new Map();
  for (let i = 0; i < bs.length; i++) {
    const ch = String.fromCharCode(cs[i]);
    byteToChar.set(bs[i], ch);
    charToByte.set(ch, bs[i]);
  }
  return { byteToChar, charToByte };
}

const { byteToChar: BYTE_TO_CHAR, charToByte: CHAR_TO_BYTE } = buildByteLevelTables();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });
const UTF8_ENCODER = new TextEncoder();

class FalconTokenizer {
  constructor(tokenizerJson) {
    this.vocab = tokenizerJson?.model?.vocab || {};
    this.idToPiece = new Array(Object.keys(this.vocab).length);
    for (const [piece, id] of Object.entries(this.vocab)) {
      this.idToPiece[id] = piece;
    }

    this.addedByContent = new Map();
    this.addedIds = new Set();
    for (const item of tokenizerJson?.added_tokens || []) {
      this.addedByContent.set(item.content, item.id);
      this.addedIds.add(item.id);
      this.idToPiece[item.id] = item.content;
    }

    this.mergeRanks = new Map();
    const merges = tokenizerJson?.model?.merges || [];
    for (let i = 0; i < merges.length; i++) {
      const m = merges[i];
      const key = Array.isArray(m) ? `${m[0]}\u0000${m[1]}` : m.replace(' ', '\u0000');
      this.mergeRanks.set(key, i);
    }
  }

  getSpecialId(tokenStr, fallback = null) {
    if (this.addedByContent.has(tokenStr)) return this.addedByContent.get(tokenStr);
    if (Object.prototype.hasOwnProperty.call(this.vocab, tokenStr)) return this.vocab[tokenStr];
    return fallback;
  }

  encodePiece(str) {
    const bytes = UTF8_ENCODER.encode(str);
    let symbols = Array.from(bytes, (b) => BYTE_TO_CHAR.get(b));
    if (symbols.length === 0) return [];

    while (symbols.length > 1) {
      let bestRank = Infinity;
      let bestIdx = -1;
      for (let i = 0; i < symbols.length - 1; i++) {
        const rank = this.mergeRanks.get(`${symbols[i]}\u0000${symbols[i + 1]}`);
        if (rank !== undefined && rank < bestRank) {
          bestRank = rank;
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break;
      const merged = symbols[bestIdx] + symbols[bestIdx + 1];
      const next = [];
      let i = 0;
      while (i < symbols.length) {
        if (
          i < symbols.length - 1 &&
          symbols[i] === symbols[bestIdx] &&
          symbols[i + 1] === symbols[bestIdx + 1]
        ) {
          next.push(merged);
          i += 2;
        } else {
          next.push(symbols[i]);
          i += 1;
        }
      }
      symbols = next;
    }

    const ids = [];
    for (const sym of symbols) {
      const id = this.vocab[sym];
      if (id !== undefined) ids.push(id);
    }
    return ids;
  }

  encodeCategoryPrompt(category = 'plain') {
    const key = CATEGORY_PROMPTS[category] ? category : 'plain';
    const text = `${CATEGORY_PROMPTS[key]}\n`;
    const ocrPlainId = this.getSpecialId('<|OCR_PLAIN|>', 257);

    // Split matching Falcon-OCR pre-tokenizer for English instructions
    const chunks = text.match(/\.|[A-Za-z]+| [A-Za-z]+|\n|[^A-Za-z.\n]+/g) || [];
    const ids = [];
    for (const chunk of chunks) {
      const encoded = this.encodePiece(chunk);
      if (!encoded.length) {
        return FALLBACK_PROMPT_IDS[key] || FALLBACK_PROMPT_IDS.plain;
      }
      ids.push(...encoded);
    }
    ids.push(ocrPlainId);
    return ids;
  }

  decode(ids) {
    const byteChunks = [];
    for (const id of ids) {
      if (this.addedIds.has(id)) continue;
      const piece = this.idToPiece[id];
      if (!piece) continue;
      for (let i = 0; i < piece.length; i++) {
        const b = CHAR_TO_BYTE.get(piece[i]);
        if (b !== undefined) {
          byteChunks.push(b);
        } else {
          // Non-byte-level fallback character
          const raw = UTF8_ENCODER.encode(piece[i]);
          for (const rb of raw) byteChunks.push(rb);
        }
      }
    }
    return UTF8_DECODER.decode(new Uint8Array(byteChunks))
      .replace(/<\|end_of_query\|>/g, '')
      .replace(/<\|end_of_text\|>/g, '')
      .trim();
  }
}

// ---------- Storage & Hardware Inspection ----------
export async function detectWebGpuSupport() {
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    return { supported: false, reason: 'WebGPU not available in this browser (will use WASM CPU)' };
  }
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      return { supported: false, reason: 'No WebGPU adapter found (will use WASM CPU)' };
    }
    const maxBufferSize = adapter.limits?.maxBufferSize || 0;
    return {
      supported: true,
      maxBufferSize,
      reason: `WebGPU available (max buffer ${Math.round(maxBufferSize / (1024 * 1024))} MB)`
    };
  } catch (err) {
    return { supported: false, reason: `WebGPU check failed: ${err.message}` };
  }
}

export async function getStorageSummary() {
  let estimate = { usage: 0, quota: 0 };
  if (navigator.storage && navigator.storage.estimate) {
    try {
      estimate = await navigator.storage.estimate();
    } catch {
      // ignore
    }
  }
  const persisted =
    navigator.storage && navigator.storage.persisted
      ? await navigator.storage.persisted().catch(() => false)
      : false;
  return {
    usageMb: Math.round((estimate.usage || 0) / (1024 * 1024)),
    quotaMb: Math.round((estimate.quota || 0) / (1024 * 1024)),
    persisted
  };
}

export async function requestPersistentStorage() {
  if (navigator.storage && navigator.storage.persist) {
    try {
      return await navigator.storage.persist();
    } catch {
      return false;
    }
  }
  return false;
}

export async function getCachedFalconInfo() {
  if (typeof caches === 'undefined') return { cached: false };
  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    const [onnxResp, cfgResp, tokResp] = await Promise.all([
      cache.match(CACHE_KEYS.onnx),
      cache.match(CACHE_KEYS.config),
      cache.match(CACHE_KEYS.tokenizer)
    ]);

    if (!onnxResp || !cfgResp || !tokResp) {
      return { cached: false };
    }

    let meta = null;
    try {
      meta = JSON.parse(localStorage.getItem(MODEL_META_KEY) || 'null');
    } catch {
      meta = null;
    }

    const sizeBytes =
      meta?.sizeBytes || Number(onnxResp.headers.get('content-length') || 0);

    return {
      cached: true,
      name: meta?.name || 'Falcon-OCR (Local ONNX)',
      source: meta?.source || 'Cached locally',
      sizeBytes,
      downloadedAt: meta?.downloadedAt || null
    };
  } catch {
    return { cached: false };
  }
}

export async function deleteCachedFalconModel() {
  await disposeFalconSession();
  if (typeof caches !== 'undefined') {
    await caches.delete(MODEL_CACHE_NAME);
  }
  try {
    localStorage.removeItem(MODEL_META_KEY);
  } catch {
    // ignore
  }
}

export async function disposeFalconSession() {
  if (ortSession) {
    try {
      await ortSession.release();
    } catch {
      // ignore
    }
    ortSession = null;
    activeBackend = null;
  }
  loadedConfig = null;
  loadedTokenizer = null;
}

// ---------- Streaming Download into Browser Cache Storage ----------
async function fetchWithProgress(url, signal, onChunk) {
  const resp = await fetch(url, { mode: 'cors', signal });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} while downloading ${url}`);
  }
  const contentLength = Number(resp.headers.get('content-length') || 0);

  if (!resp.body || !resp.body.getReader) {
    const blob = await resp.blob();
    if (onChunk) onChunk(blob.size, blob.size);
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
    if (onChunk) onChunk(received, contentLength);
  }

  const blob = new Blob(chunks, {
    type: resp.headers.get('content-type') || 'application/octet-stream'
  });
  return { blob, size: received };
}

/**
 * Downloads ONNX Runtime Web assets so Falcon-OCR can execute completely offline
 * even before its first run.
 */
async function precacheOrtRuntime(signal) {
  const runtimeFiles = [
    `${ORT_CDN_BASE}ort.webgpu.min.mjs`,
    `${ORT_CDN_BASE}ort-wasm-simd-threaded.jsep.mjs`,
    `${ORT_CDN_BASE}ort-wasm-simd-threaded.jsep.wasm`,
    `${ORT_CDN_BASE}ort-wasm-simd-threaded.mjs`,
    `${ORT_CDN_BASE}ort-wasm-simd-threaded.wasm`
  ];
  await Promise.allSettled(
    runtimeFiles.map((url) => fetch(url, { mode: 'cors', signal }).catch(() => null))
  );
}

/**
 * Downloads a Falcon-OCR ONNX model (default preset or custom Hugging Face repo)
 * into browser Cache Storage for offline execution.
 */
export async function downloadFalconModel({
  repo = FALCON_PRESETS['falcon-ocr-q8'].repo,
  onnxFile = FALCON_PRESETS['falcon-ocr-q8'].onnxFile,
  label = FALCON_PRESETS['falcon-ocr-q8'].name,
  onProgress
} = {}) {
  cancelFalconDownload();
  activeAbortController = new AbortController();
  const { signal } = activeAbortController;

  await requestPersistentStorage();

  const cleanRepo = repo.trim().replace(/^https?:\/\/huggingface\.co\//i, '').replace(/\/+$/, '');
  const baseUrl = `https://huggingface.co/${cleanRepo}/resolve/main/`;

  const configUrl = `${baseUrl}config.json`;
  const tokenizerUrl = `${baseUrl}tokenizer.json`;
  const onnxUrl = onnxFile.startsWith('http') ? onnxFile : `${baseUrl}${onnxFile.replace(/^\/+/, '')}`;

  try {
    const cache = await caches.open(MODEL_CACHE_NAME);

    onProgress?.({ stage: 'Fetching ONNX Runtime Web for offline use...', percent: 2, receivedMb: 0, totalMb: 0 });
    await precacheOrtRuntime(signal);

    onProgress?.({ stage: 'Downloading config.json...', percent: 4, receivedMb: 0, totalMb: 0 });
    const cfg = await fetchWithProgress(configUrl, signal);
    await cache.put(
      CACHE_KEYS.config,
      new Response(cfg.blob, {
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(cfg.size) }
      })
    );

    onProgress?.({ stage: 'Downloading tokenizer.json...', percent: 7, receivedMb: 0, totalMb: 0 });
    const tok = await fetchWithProgress(tokenizerUrl, signal);
    await cache.put(
      CACHE_KEYS.tokenizer,
      new Response(tok.blob, {
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(tok.size) }
      })
    );

    onProgress?.({ stage: `Downloading ${onnxFile}...`, percent: 10, receivedMb: 0, totalMb: 0 });
    const onnx = await fetchWithProgress(onnxUrl, signal, (received, total) => {
      const receivedMb = received / (1024 * 1024);
      const totalMb = total > 0 ? total / (1024 * 1024) : 0;
      const pct = total > 0 ? Math.min(98, 10 + Math.round((received / total) * 88)) : 50;
      onProgress?.({
        stage: `Downloading ${onnxFile} (${receivedMb.toFixed(1)}${totalMb ? ` / ${totalMb.toFixed(0)}` : ''} MB)...`,
        percent: pct,
        receivedMb,
        totalMb
      });
    });

    onProgress?.({ stage: 'Saving model to browser offline storage...', percent: 99, receivedMb: onnx.size / (1024 * 1024), totalMb: onnx.size / (1024 * 1024) });
    await cache.put(
      CACHE_KEYS.onnx,
      new Response(onnx.blob, {
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(onnx.size) }
      })
    );

    const totalBytes = cfg.size + tok.size + onnx.size;
    localStorage.setItem(
      MODEL_META_KEY,
      JSON.stringify({
        name: label || cleanRepo,
        source: `${cleanRepo}/${onnxFile}`,
        sizeBytes: totalBytes,
        downloadedAt: new Date().toISOString()
      })
    );

    await disposeFalconSession();
    onProgress?.({ stage: 'Falcon-OCR cached locally for offline use!', percent: 100, receivedMb: totalBytes / (1024 * 1024), totalMb: totalBytes / (1024 * 1024) });
    return await getCachedFalconInfo();
  } finally {
    activeAbortController = null;
  }
}

export function cancelFalconDownload() {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
}

/**
 * Imports user-selected local files (.onnx, config.json, tokenizer.json) into browser Cache Storage
 * so custom/future Falcon-OCR-Arabic ONNX exports can run 100% offline.
 */
export async function importLocalFalconFiles({ onnxFile, configFile, tokenizerFile }) {
  if (!onnxFile || !configFile || !tokenizerFile) {
    throw new Error('Please select all three files: model .onnx, config.json, and tokenizer.json');
  }

  await requestPersistentStorage();
  const cache = await caches.open(MODEL_CACHE_NAME);

  await cache.put(
    CACHE_KEYS.config,
    new Response(configFile, {
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(configFile.size) }
    })
  );
  await cache.put(
    CACHE_KEYS.tokenizer,
    new Response(tokenizerFile, {
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(tokenizerFile.size) }
    })
  );
  await cache.put(
    CACHE_KEYS.onnx,
    new Response(onnxFile, {
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(onnxFile.size) }
    })
  );

  const totalBytes = onnxFile.size + configFile.size + tokenizerFile.size;
  localStorage.setItem(
    MODEL_META_KEY,
    JSON.stringify({
      name: `Local: ${onnxFile.name}`,
      source: onnxFile.name,
      sizeBytes: totalBytes,
      downloadedAt: new Date().toISOString()
    })
  );

  await disposeFalconSession();
  return await getCachedFalconInfo();
}

// ---------- ONNX Runtime Web Session Loader ----------
async function ensureOrtLoaded() {
  if (ortModule) return ortModule;
  const ort = await import(ORT_MODULE_URL);
  ort.env.wasm.wasmPaths = ORT_CDN_BASE;
  // Use multi-threading only when Cross-Origin Isolated (SharedArrayBuffer available)
  ort.env.wasm.numThreads =
    typeof self !== 'undefined' && self.crossOriginIsolated
      ? Math.min(4, navigator.hardwareConcurrency || 2)
      : 1;
  ort.env.wasm.simd = true;
  ortModule = ort;
  return ort;
}

export async function ensureFalconSession({ backendPreference = 'auto', onStatus } = {}) {
  if (ortSession && loadedConfig && loadedTokenizer) {
    return { ort: ortModule, session: ortSession, config: loadedConfig, tokenizer: loadedTokenizer, backend: activeBackend };
  }

  const info = await getCachedFalconInfo();
  if (!info.cached) {
    throw new Error('FALCON_NOT_DOWNLOADED');
  }

  onStatus?.('Loading ONNX Runtime Web...', 8);
  const ort = await ensureOrtLoaded();

  onStatus?.('Reading cached Falcon-OCR model from browser storage...', 18);
  const cache = await caches.open(MODEL_CACHE_NAME);
  const [cfgResp, tokResp, onnxResp] = await Promise.all([
    cache.match(CACHE_KEYS.config),
    cache.match(CACHE_KEYS.tokenizer),
    cache.match(CACHE_KEYS.onnx)
  ]);

  const config = await cfgResp.json();
  const tokJson = await tokResp.json();
  const tokenizer = new FalconTokenizer(tokJson);
  const onnxBuffer = await onnxResp.arrayBuffer();

  const webgpu = await detectWebGpuSupport();
  const tryWebGpu =
    backendPreference === 'webgpu' ||
    (backendPreference === 'auto' && webgpu.supported && (webgpu.maxBufferSize === 0 || webgpu.maxBufferSize >= 256 * 1024 * 1024));

  const providerAttempts = tryWebGpu
    ? [
        { name: 'webgpu', providers: ['webgpu'] },
        { name: 'wasm', providers: ['wasm'] }
      ]
    : [{ name: 'wasm', providers: ['wasm'] }];

  let lastErr = null;
  for (const attempt of providerAttempts) {
    try {
      onStatus?.(
        `Initializing Falcon-OCR session (${attempt.name.toUpperCase()})...`,
        attempt.name === 'webgpu' ? 35 : 45
      );
      const session = await ort.InferenceSession.create(new Uint8Array(onnxBuffer), {
        executionProviders: attempt.providers,
        graphOptimizationLevel: 'all'
      });
      ortSession = session;
      activeBackend = attempt.name;
      loadedConfig = config;
      loadedTokenizer = tokenizer;
      return { ort, session, config, tokenizer, backend: activeBackend };
    } catch (err) {
      console.warn(`Falcon-OCR ${attempt.name} init failed:`, err);
      lastErr = err;
    }
  }

  throw new Error(
    `Could not initialize Falcon-OCR in browser (${lastErr?.message || 'insufficient memory'}). Try lowering max image size or using Tesseract.js on this device.`
  );
}

// ---------- Exact Falcon-OCR Image Preprocessing & Tensor Builder ----------
function computeResizedDims(origW, origH, minDim, maxDim, patchSize) {
  let newW = origW;
  let newH = origH;
  const aspect = origW / Math.max(1, origH);

  if (!(minDim <= origW && origW <= maxDim && minDim <= origH && origH <= maxDim)) {
    const isVertical = origW < origH;
    if (origW < minDim || origH < minDim) {
      if (isVertical) {
        newW = minDim;
        newH = Math.round(newW / aspect);
      } else {
        newH = minDim;
        newW = Math.round(newH * aspect);
      }
    } else {
      if (isVertical) {
        newW = maxDim;
        newH = Math.round(newW / aspect);
      } else {
        newH = maxDim;
        newW = Math.round(newH * aspect);
      }
    }

    if (newW > maxDim) {
      newW = maxDim;
      newH = Math.round(newW / aspect);
    }
    if (newH > maxDim) {
      newH = maxDim;
      newW = Math.round(newH * aspect);
    }
  }

  // Round to nearest multiple of patchSize (16), within [patchSize, maxDim]
  const snappedW = Math.max(
    patchSize,
    Math.min(Math.floor(maxDim / patchSize) * patchSize, Math.round(newW / patchSize) * patchSize)
  );
  const snappedH = Math.max(
    patchSize,
    Math.min(Math.floor(maxDim / patchSize) * patchSize, Math.round(newH / patchSize) * patchSize)
  );

  return { width: snappedW, height: snappedH };
}

function buildFalconInputs(canvas, config, tokenizer, { category = 'plain', maxDim = 672 } = {}) {
  const patchSize = Number(config.spatial_patch_size || 16);
  const channels = Number(config.channel_size || 3);
  const patchDim = patchSize * patchSize * channels;

  const minDim = Math.min(224, maxDim);
  const { width, height } = computeResizedDims(canvas.width, canvas.height, minDim, maxDim, patchSize);

  const resized = document.createElement('canvas');
  resized.width = width;
  resized.height = height;
  const ctx = resized.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, width, height);

  const rgba = ctx.getImageData(0, 0, width, height).data;
  const gridW = width / patchSize;
  const gridH = height / patchSize;
  const nPatches = gridW * gridH;

  // Build prompt token sequence
  const imageClsId = Number(config.image_cls_token_id ?? 244);
  const regIds = [
    Number(config.image_reg_1_token_id ?? 245),
    Number(config.image_reg_2_token_id ?? 246),
    Number(config.image_reg_3_token_id ?? 247),
    Number(config.image_reg_4_token_id ?? 248)
  ];
  const imgId = Number(config.img_id ?? 227);
  const imgEndId = Number(config.img_end_id ?? 230);

  const promptIds = tokenizer.encodeCategoryPrompt(category);
  const imageStartIdx = 1 + regIds.length; // 5
  const imgEndIdx = imageStartIdx + nPatches;
  const seqLen = imgEndIdx + 1 + promptIds.length;

  const tokens = new BigInt64Array(seqLen);
  tokens[0] = BigInt(imageClsId);
  for (let i = 0; i < regIds.length; i++) tokens[1 + i] = BigInt(regIds[i]);
  for (let i = 0; i < nPatches; i++) tokens[imageStartIdx + i] = BigInt(imgId);
  tokens[imgEndIdx] = BigInt(imgEndId);
  for (let i = 0; i < promptIds.length; i++) tokens[imgEndIdx + 1 + i] = BigInt(promptIds[i]);

  // Image patches [1, seqLen, patchDim]
  const imagePatches = new Float32Array(seqLen * patchDim);
  for (let ph = 0; ph < gridH; ph++) {
    for (let pw = 0; pw < gridW; pw++) {
      const patchIndex = ph * gridW + pw;
      const tokenPos = imageStartIdx + patchIndex;
      let outOffset = tokenPos * patchDim;
      for (let py = 0; py < patchSize; py++) {
        const y = ph * patchSize + py;
        for (let px = 0; px < patchSize; px++) {
          const x = pw * patchSize + px;
          const pIdx = (y * width + x) * 4;
          imagePatches[outOffset++] = rgba[pIdx] / 127.5 - 1.0;
          imagePatches[outOffset++] = rgba[pIdx + 1] / 127.5 - 1.0;
          imagePatches[outOffset++] = rgba[pIdx + 2] / 127.5 - 1.0;
        }
      }
    }
  }

  // Temporal RoPE pos_t [1, seqLen]
  // image_cls + reg1..4 + img_id*nPatches + img_end all share t=0; prompt tokens get 1..promptIds.length
  const posT = new BigInt64Array(seqLen);
  for (let i = 0; i <= imgEndIdx; i++) posT[i] = 0n;
  for (let i = 0; i < promptIds.length; i++) posT[imgEndIdx + 1 + i] = BigInt(i + 1);

  // Spatial 2D RoPE pos_hw [1, seqLen, 2]
  const posHw = new Float32Array(seqLen * 2);
  posHw.fill(NaN);
  const xlim = Math.sqrt(gridW / gridH);
  const ylim = Math.sqrt(gridH / gridW);
  for (let ph = 0; ph < gridH; ph++) {
    const yPos = gridH > 1 ? -ylim + (2 * ylim * ph) / (gridH - 1) : 0;
    for (let pw = 0; pw < gridW; pw++) {
      const xPos = gridW > 1 ? -xlim + (2 * xlim * pw) / (gridW - 1) : 0;
      const tokenPos = imageStartIdx + ph * gridW + pw;
      posHw[tokenPos * 2] = yPos;
      posHw[tokenPos * 2 + 1] = xPos;
    }
  }

  // Hybrid Attention Mask [1, seqLen, seqLen]
  // Bidirectional for [0 .. imgEndIdx - 1] (image_cls .. last img_id), causal everywhere else
  const attentionMask = new Uint8Array(seqLen * seqLen);
  for (let q = 0; q < seqLen; q++) {
    const qInImg = q < imgEndIdx;
    const rowOff = q * seqLen;
    for (let k = 0; k < seqLen; k++) {
      if (q >= k || (qInImg && k < imgEndIdx)) {
        attentionMask[rowOff + k] = 1;
      }
    }
  }

  return {
    seqLen,
    lastPosT: promptIds.length,
    patchDim,
    tokens,
    imagePatches,
    posT,
    posHw,
    attentionMask
  };
}

function hasRepetitionLoop(ids) {
  const n = ids.length;
  if (n < 28) return false;
  for (let period = 1; period <= 12; period++) {
    if (n < period * 4) continue;
    let repeated = true;
    for (let i = 0; i < period * 3; i++) {
      if (ids[n - 1 - i] !== ids[n - 1 - i - period]) {
        repeated = false;
        break;
      }
    }
    if (repeated) return true;
  }
  return false;
}

// ---------- Main Recognition API ----------
export async function runFalconOcrOnCanvas(
  canvas,
  {
    category = 'plain',
    maxDim = 672,
    maxNewTokens = 512,
    backendPreference = 'auto',
    shouldCancel = () => false,
    onProgress,
    onPartialText
  } = {}
) {
  const { ort, session, config, tokenizer, backend } = await ensureFalconSession({
    backendPreference,
    onStatus: (text, pct) => onProgress?.(text, pct)
  });

  if (shouldCancel()) return { text: '', cancelled: true, backend };

  onProgress?.(`Preparing image patches for Falcon-OCR (${backend.toUpperCase()})...`, 50);
  const built = buildFalconInputs(canvas, config, tokenizer, { category, maxDim });

  const nLayers = Number(config.n_layers || 22);
  const nHeads = Number(config.n_heads || 16);
  const headDim = Number(config.head_dim || 64);
  const eosId = Number(config.eos_id ?? 11);
  const endOfQueryId = tokenizer.getSpecialId('<|end_of_query|>', 263);
  const stopIds = new Set([eosId, endOfQueryId]);

  const emptyPast = new ort.Tensor('float32', new Float32Array(0), [
    nLayers,
    2,
    1,
    nHeads,
    0,
    headDim
  ]);

  onProgress?.(`Running Falcon-OCR prefill (${built.seqLen} tokens on ${backend.toUpperCase()})...`, 58);

  const prefillFeeds = {
    tokens: new ort.Tensor('int64', built.tokens, [1, built.seqLen]),
    image_patches: new ort.Tensor('float32', built.imagePatches, [1, built.seqLen, built.patchDim]),
    pos_t: new ort.Tensor('int64', built.posT, [1, built.seqLen]),
    pos_hw: new ort.Tensor('float32', built.posHw, [1, built.seqLen, 2]),
    attention_mask: new ort.Tensor('bool', built.attentionMask, [1, built.seqLen, built.seqLen]),
    past_key_values: emptyPast
  };

  let outputs = await session.run(prefillFeeds);
  let nextTokenTensor = outputs.next_token;
  let pastKv = outputs.present_key_values;

  const generatedIds = [];
  let currentLength = built.seqLen;
  let currentPosT = built.lastPosT;

  const decodePatchTensor = new ort.Tensor('float32', new Float32Array(built.patchDim), [1, 1, built.patchDim]);
  const decodePosHwTensor = new ort.Tensor('float32', new Float32Array([NaN, NaN]), [1, 1, 2]);

  try {
    for (let step = 0; step < maxNewTokens; step++) {
      const tokenId = Number(nextTokenTensor.data[0]);
      nextTokenTensor.dispose?.();

      if (stopIds.has(tokenId)) break;
      generatedIds.push(tokenId);

      if (hasRepetitionLoop(generatedIds)) break;

      if (step % 4 === 0) {
        const partial = tokenizer.decode(generatedIds);
        onPartialText?.(partial);
        const pct = Math.min(97, 60 + Math.round((step / maxNewTokens) * 37));
        onProgress?.(`Falcon-OCR decoding (${generatedIds.length} tokens · ${backend.toUpperCase()})...`, pct);
        // Yield to UI thread so Cancel & touch interactions stay responsive
        await new Promise((r) => setTimeout(r, 0));
      }

      if (shouldCancel()) {
        return { text: tokenizer.decode(generatedIds), cancelled: true, backend };
      }

      currentLength += 1;
      currentPosT += 1;

      const stepMask = new Uint8Array(currentLength);
      stepMask.fill(1);

      const decodeFeeds = {
        tokens: new ort.Tensor('int64', new BigInt64Array([BigInt(tokenId)]), [1, 1]),
        image_patches: decodePatchTensor,
        pos_t: new ort.Tensor('int64', new BigInt64Array([BigInt(currentPosT)]), [1, 1]),
        pos_hw: decodePosHwTensor,
        attention_mask: new ort.Tensor('bool', stepMask, [1, 1, currentLength]),
        past_key_values: pastKv
      };

      const prevPast = pastKv;
      outputs = await session.run(decodeFeeds);
      prevPast.dispose?.();

      nextTokenTensor = outputs.next_token;
      pastKv = outputs.present_key_values;
    }
  } finally {
    pastKv?.dispose?.();
    decodePatchTensor.dispose?.();
    decodePosHwTensor.dispose?.();
  }

  const finalText = tokenizer.decode(generatedIds);
  onProgress?.('Falcon-OCR complete', 100);
  return { text: finalText, cancelled: false, backend, tokenCount: generatedIds.length };
}
