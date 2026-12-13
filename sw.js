const APP_CACHE = 'arabocr-shell-v2';
const RUNTIME_CACHE = 'arabocr-runtime-v2';
const MODEL_CACHE_PREFIX = 'arabocr-models-';

const APP_SHELL_URLS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './pdf-sample.js',
  './falcon-ocr.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
];

const CORE_CDN_URLS = [
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs',
  'https://cdn.jsdelivr.net/npm/tesseract.js@6/dist/tesseract.min.js'
];

const CACHEABLE_CDN_HOSTS = new Set([
  'cdn.jsdelivr.net',
  'tessdata.projectnaptha.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com'
]);

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shellCache = await caches.open(APP_CACHE);
      await shellCache.addAll(APP_SHELL_URLS);

      // Best-effort precache of core CDN libraries (don't fail install if offline)
      const runtimeCache = await caches.open(RUNTIME_CACHE);
      await Promise.allSettled(
        CORE_CDN_URLS.map(async (url) => {
          try {
            const resp = await fetch(url, { mode: 'cors' });
            if (resp.ok) await runtimeCache.put(url, resp);
          } catch {
            // Ignore during offline install
          }
        })
      );

      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (key === APP_CACHE || key === RUNTIME_CACHE) return null;
          if (key.startsWith(MODEL_CACHE_PREFIX)) return null; // Preserve downloaded Falcon models
          return caches.delete(key);
        })
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Let falcon-ocr.js handle large Hugging Face model downloads directly with streaming progress
  if (url.hostname === 'huggingface.co' || url.hostname.endsWith('.hf.co') || url.hostname.endsWith('.xethub.hf.co')) {
    return;
  }

  // Same-origin requests: Stale-While-Revalidate / Network-first with cache fallback
  if (url.origin === self.location.origin) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_CACHE);
        try {
          const networkResp = await fetch(req);
          if (networkResp && networkResp.ok) {
            cache.put(req, networkResp.clone());
          }
          return networkResp;
        } catch {
          const cached = await cache.match(req, { ignoreSearch: true });
          if (cached) return cached;
          if (req.mode === 'navigate') {
            return cache.match('./index.html');
          }
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        }
      })()
    );
    return;
  }

  // Immutable CDN dependencies (PDF.js, Tesseract.js, ONNX Runtime Web, Google Fonts): Cache-first
  if (CACHEABLE_CDN_HOSTS.has(url.hostname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(RUNTIME_CACHE);
        const cached = await cache.match(req);
        if (cached) return cached;

        try {
          const networkResp = await fetch(req);
          if (networkResp && (networkResp.ok || networkResp.type === 'opaque')) {
            cache.put(req, networkResp.clone());
          }
          return networkResp;
        } catch {
          return new Response('Offline CDN resource not cached yet', {
            status: 503,
            statusText: 'Offline'
          });
        }
      })()
    );
  }
});
