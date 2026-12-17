import * as pdfjsLib from 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
import { buildSampleArabicPdf } from './pdf-sample.js';
import { buildShamelaHtml } from './shamela-export.js';
import {
  WARAQA_VARIANTS,
  getWaraqaCacheStatus,
  downloadWaraqaModels,
  cancelWaraqaDownload,
  deleteWaraqaCache,
  ensureWaraqaPool,
  terminateWaraqaPool,
  getWaraqaPoolCount
} from './waraqa-ocr.js';

pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';

const DEFAULT_TITLE = 'ArabOCR PDF — Offline Arabic PDF & Image OCR (Waraqa v1 + Tesseract.js)';

// ---------- Application State ----------
const state = {
  docType: null, // 'pdf' | 'images'
  pdfDoc: null,
  imagePages: [], // [{ img, width, height, name, url }]
  pdfName: '',
  currentPage: 1,
  numPages: 0,
  zoom: 1.1,
  renderTask: null,
  pageViewportSize: { width: 0, height: 0 },

  // OCR engine & PWA settings
  engine: 'waraqa', // 'waraqa' | 'tesseract'
  waraqaVariant: 'v1', // 'v1' (FP16 · Best) | 'v1-int8' (INT8 · Compact)
  waraqaCached: false,
  waraqaDownloading: false,
  deferredInstallPrompt: null,
  swReady: false,

  // Side-by-side 2-tool comparison state
  compare: {
    running: false,
    cancelled: false,
    rawMode: false,
    sourcePage: null,
    isCrop: false,
    cropRect: null,
    previewCanvas: null,
    resultA: null, // { toolId, label, text, words, hasWordBoxes, elapsedSec }
    resultB: null
  },

  // Mobile / tablet UI state
  mobileTab: 'viewer', // 'pages' | 'viewer' | 'ocr'
  rangeSelectMode: false,

  // Multi-page selection
  selectedPages: new Set(),

  // Region selection (normalized 0..1 coordinates on current page)
  selectMode: false,
  isDragging: false,
  dragStart: null,
  selectionRect: null, // { page, nx, ny, nw, nh }

  // Parallel Tesseract worker pool
  workerPool: [],
  poolLang: null,
  isOcrRunning: false,
  cancelRequested: false,
  workerProgress: new Map(), // workerIndex -> 0..1

  // Background keep-alive handles (AudioContext, Web Lock, Wake Lock)
  keepAlive: {
    audioCtx: null,
    audioSource: null,
    wakeLock: null,
    releaseWebLock: null
  },

  // OCR results: Map<pageNum, { page, text, words }>
  pageResults: new Map(),
  activeResultMode: null, // 'selection' | 'pages' | 'single-page-words'
  pagesViewMode: 'single', // 'single' | 'list' | 'combined'
  activeResultPage: null,
  expandedResultPages: new Set(),
  pagesSearchQuery: '',
  hideEmptyPages: true,

  // Word Editor state
  wordEditor: {
    sourceLabel: '',
    sourcePage: null,
    isCrop: false,
    hasWordBoxes: false,
    cropRect: null,
    cropCanvas: null,
    originalWords: [],
    words: [],
    trimmedBefore: [],
    trimmedAfter: [],
    selStart: -1,
    selEnd: -1,
    anchorIndex: -1,
    undoStack: [],
    editingInlineIndex: -1,
    hasPushedInputUndo: false
  }
};

// ---------- DOM Elements ----------
const el = {
  docName: document.getElementById('doc-name'),
  pdfFileInput: document.getElementById('pdf-file-input'),
  btnSamplePdf: document.getElementById('btn-sample-pdf'),
  btnSamplePdfEmpty: document.getElementById('btn-sample-pdf-empty'),
  btnOpenOfflineEmpty: document.getElementById('btn-open-offline-empty'),

  btnToggleSidebar: document.getElementById('btn-toggle-sidebar'),
  btnCloseSidebar: document.getElementById('btn-close-sidebar'),
  sidebar: document.getElementById('sidebar'),
  sidebarBackdrop: document.getElementById('sidebar-backdrop'),
  workspace: document.querySelector('.workspace'),

  btnPrevPage: document.getElementById('btn-prev-page'),
  btnNextPage: document.getElementById('btn-next-page'),
  inputPageNum: document.getElementById('input-page-num'),
  totalPages: document.getElementById('total-pages'),
  btnZoomOut: document.getElementById('btn-zoom-out'),
  btnZoomIn: document.getElementById('btn-zoom-in'),
  btnZoomFit: document.getElementById('btn-zoom-fit'),
  zoomLabel: document.getElementById('zoom-label'),
  btnToggleSelect: document.getElementById('btn-toggle-select'),

  selectEngine: document.getElementById('select-engine'),
  waraqaVariantField: document.getElementById('waraqa-variant-field'),
  selectWaraqaVariant: document.getElementById('select-waraqa-variant'),
  tesseractLangField: document.getElementById('tesseract-lang-field'),
  selectLang: document.getElementById('select-lang'),
  selectOcrScale: document.getElementById('select-ocr-scale'),
  selectWorkers: document.getElementById('select-workers'),
  chkEnhance: document.getElementById('chk-enhance'),

  btnOpenOffline: document.getElementById('btn-open-offline'),
  offlineStatusDot: document.getElementById('offline-status-dot'),
  btnInstallPwa: document.getElementById('btn-install-pwa'),
  btnOpenTutorial: document.getElementById('btn-open-tutorial'),
  btnOpenTutorialEmpty: document.getElementById('btn-open-tutorial-empty'),
  tutorialModal: document.getElementById('tutorial-modal'),
  btnCloseTutorial: document.getElementById('btn-close-tutorial'),
  btnTutorialDone: document.getElementById('btn-tutorial-done'),
  btnTutorialTrySample: document.getElementById('btn-tutorial-try-sample'),
  tutorialBody: document.getElementById('tutorial-body'),

  selectedPagesBadge: document.getElementById('selected-pages-badge'),
  inputPageRange: document.getElementById('input-page-range'),
  btnApplyRange: document.getElementById('btn-apply-range'),
  btnSelectAllPages: document.getElementById('btn-select-all-pages'),
  btnSelectNonePages: document.getElementById('btn-select-none-pages'),
  btnSelectCurrentPage: document.getElementById('btn-select-current-page'),
  pageList: document.getElementById('page-list'),

  viewerPane: document.getElementById('viewer-pane'),
  selectModeBanner: document.getElementById('select-mode-banner'),
  btnExitSelectMode: document.getElementById('btn-exit-select-mode'),
  dropEmptyState: document.getElementById('drop-empty-state'),
  canvasScroll: document.getElementById('canvas-scroll'),
  pageStage: document.getElementById('page-stage'),
  pdfCanvas: document.getElementById('pdf-canvas'),
  selectionOverlay: document.getElementById('selection-overlay'),
  selectionBox: document.getElementById('selection-box'),
  selectionFloatingBar: document.getElementById('selection-floating-bar'),
  btnFloatingOcr: document.getElementById('btn-floating-ocr'),
  btnFloatingClear: document.getElementById('btn-floating-clear'),

  btnOcrSelection: document.getElementById('btn-ocr-selection'),
  btnOcrPages: document.getElementById('btn-ocr-pages'),
  btnOcrAll: document.getElementById('btn-ocr-all'),
  btnOpenCompare: document.getElementById('btn-open-compare'),

  ocrProgressBox: document.getElementById('ocr-progress-box'),
  ocrStatusText: document.getElementById('ocr-status-text'),
  ocrProgressBar: document.getElementById('ocr-progress-bar'),
  ocrProgressMeta: document.getElementById('ocr-progress-meta'),
  btnCancelOcr: document.getElementById('btn-cancel-ocr'),

  ocrEmptyState: document.getElementById('ocr-empty-state'),
  wordEditorView: document.getElementById('word-editor-view'),
  wordEditorTitle: document.getElementById('word-editor-title'),
  wordEditorMeta: document.getElementById('word-editor-meta'),
  btnBackToPages: document.getElementById('btn-back-to-pages'),
  btnRerunCrop: document.getElementById('btn-rerun-crop'),

  cropPreviewSection: document.getElementById('crop-preview-section'),
  showBoxesLabel: document.getElementById('show-boxes-label'),
  chkShowBoxes: document.getElementById('chk-show-boxes'),
  cropPreviewCanvas: document.getElementById('crop-preview-canvas'),

  inputEditWord: document.getElementById('input-edit-word'),
  btnInsertBefore: document.getElementById('btn-insert-before'),
  btnInsertAfter: document.getElementById('btn-insert-after'),
  btnToggleRangeMode: document.getElementById('btn-toggle-range-mode'),
  btnTrimBefore: document.getElementById('btn-trim-before'),
  btnTrimAfter: document.getElementById('btn-trim-after'),
  btnKeepSelected: document.getElementById('btn-keep-selected'),
  btnDeleteWords: document.getElementById('btn-delete-words'),
  btnUndoWords: document.getElementById('btn-undo-words'),
  btnRestoreWords: document.getElementById('btn-restore-words'),

  wordChipsContainer: document.getElementById('word-chips-container'),
  textareaWordOutput: document.getElementById('textarea-word-output'),
  wordOutputCount: document.getElementById('word-output-count'),
  btnCopySelection: document.getElementById('btn-copy-selection'),
  btnSaveSelection: document.getElementById('btn-save-selection'),
  btnExportShamelaSelection: document.getElementById('btn-export-shamela-selection'),

  pagesResultView: document.getElementById('pages-result-view'),
  pagesResultTitle: document.getElementById('pages-result-title'),
  pagesResultMeta: document.getElementById('pages-result-meta'),
  pagesViewTabs: document.getElementById('pages-view-tabs'),
  pagesSingleContainer: document.getElementById('pages-single-container'),
  btnResultPrev: document.getElementById('btn-result-prev'),
  btnResultNext: document.getElementById('btn-result-next'),
  selectResultPage: document.getElementById('select-result-page'),
  btnSingleEditWords: document.getElementById('btn-single-edit-words'),
  btnSingleCopy: document.getElementById('btn-single-copy'),
  textareaSinglePage: document.getElementById('textarea-single-page'),
  pagesListWrapper: document.getElementById('pages-list-wrapper'),
  inputPagesSearch: document.getElementById('input-pages-search'),
  chkHideEmptyPages: document.getElementById('chk-hide-empty-pages'),
  btnCopyAll: document.getElementById('btn-copy-all'),
  btnSaveAll: document.getElementById('btn-save-all'),
  btnExportShamela: document.getElementById('btn-export-shamela'),
  pagesCardsContainer: document.getElementById('pages-cards-container'),
  pagesCombinedContainer: document.getElementById('pages-combined-container'),
  textareaCombinedOutput: document.getElementById('textarea-combined-output'),

  // Mobile bottom tabs
  mobileTabBar: document.getElementById('mobile-tab-bar'),
  mobilePagesPill: document.getElementById('mobile-pages-pill'),
  mobileOcrPill: document.getElementById('mobile-ocr-pill'),

  // Offline & Speed modal
  offlineModal: document.getElementById('offline-modal'),
  btnCloseOffline: document.getElementById('btn-close-offline'),
  waraqaCacheBadge: document.getElementById('waraqa-cache-badge'),
  selectWaraqaVariantModal: document.getElementById('select-waraqa-variant-modal'),
  selectEngineModal: document.getElementById('select-engine-modal'),
  waraqaDownloadProgress: document.getElementById('waraqa-download-progress'),
  waraqaDlStatus: document.getElementById('waraqa-dl-status'),
  waraqaDlBar: document.getElementById('waraqa-dl-bar'),
  btnCancelWaraqaDl: document.getElementById('btn-cancel-waraqa-dl'),
  btnDownloadWaraqa: document.getElementById('btn-download-waraqa'),
  btnDeleteWaraqa: document.getElementById('btn-delete-waraqa'),
  cpuInfoText: document.getElementById('cpu-info-text'),
  poolStatusBadge: document.getElementById('pool-status-badge'),
  selectWorkersModal: document.getElementById('select-workers-modal'),
  selectOcrScaleModal: document.getElementById('select-ocr-scale-modal'),
  chkBgKeepalive: document.getElementById('chk-bg-keepalive'),
  chkEnhanceModal: document.getElementById('chk-enhance-modal'),

  pwaStatusText: document.getElementById('pwa-status-text'),
  networkBadge: document.getElementById('network-badge'),
  storageUsageText: document.getElementById('storage-usage-text'),
  btnModalInstallPwa: document.getElementById('btn-modal-install-pwa'),
  btnPrecacheTesseract: document.getElementById('btn-precache-tesseract'),
  iosPwaHint: document.getElementById('ios-pwa-hint'),

  // Side-by-Side 2-Tool Compare modal
  compareModal: document.getElementById('compare-modal'),
  compareModalSubtitle: document.getElementById('compare-modal-subtitle'),
  btnCloseCompare: document.getElementById('btn-close-compare'),
  selectCompareA: document.getElementById('select-compare-a'),
  selectCompareB: document.getElementById('select-compare-b'),
  selectCompareTarget: document.getElementById('select-compare-target'),
  btnRunCompare: document.getElementById('btn-run-compare'),
  btnCancelCompare: document.getElementById('btn-cancel-compare'),
  compareProgressBox: document.getElementById('compare-progress-box'),
  compareStatusText: document.getElementById('compare-status-text'),
  compareProgressBar: document.getElementById('compare-progress-bar'),
  compareOptionsBar: document.getElementById('compare-options-bar'),
  compareSimilarityBadge: document.getElementById('compare-similarity-badge'),
  compareDiffCountBadge: document.getElementById('compare-diff-count-badge'),
  chkCompareIgnoreTashkeel: document.getElementById('chk-compare-ignore-tashkeel'),
  btnCompareToggleRaw: document.getElementById('btn-compare-toggle-raw'),
  compareEmptyState: document.getElementById('compare-empty-state'),
  comparePanes: document.getElementById('compare-panes'),
  compareLabelA: document.getElementById('compare-label-a'),
  compareMetaA: document.getElementById('compare-meta-a'),
  compareDiffA: document.getElementById('compare-diff-a'),
  compareRawA: document.getElementById('compare-raw-a'),
  btnCompareEditA: document.getElementById('btn-compare-edit-a'),
  btnCompareCopyA: document.getElementById('btn-compare-copy-a'),
  btnCompareSaveA: document.getElementById('btn-compare-save-a'),
  compareLabelB: document.getElementById('compare-label-b'),
  compareMetaB: document.getElementById('compare-meta-b'),
  compareDiffB: document.getElementById('compare-diff-b'),
  compareRawB: document.getElementById('compare-raw-b'),
  btnCompareEditB: document.getElementById('btn-compare-edit-b'),
  btnCompareCopyB: document.getElementById('btn-compare-copy-b'),
  btnCompareSaveB: document.getElementById('btn-compare-save-b'),

  // Shamela (.htm) Export modal
  shamelaModal: document.getElementById('shamela-modal'),
  btnCloseShamela: document.getElementById('btn-close-shamela'),
  inputShamelaTitle: document.getElementById('input-shamela-title'),
  inputShamelaAuthor: document.getElementById('input-shamela-author'),
  selectShamelaPagenums: document.getElementById('select-shamela-pagenums'),
  inputShamelaCategory: document.getElementById('input-shamela-category'),
  inputShamelaPublisher: document.getElementById('input-shamela-publisher'),
  inputShamelaEdition: document.getElementById('input-shamela-edition'),
  chkShamelaReflow: document.getElementById('chk-shamela-reflow'),
  chkShamelaJunk: document.getElementById('chk-shamela-junk'),
  chkShamelaHeadings: document.getElementById('chk-shamela-headings'),
  chkShamelaInfocard: document.getElementById('chk-shamela-infocard'),
  btnShamelaDownload: document.getElementById('btn-shamela-download'),
  btnShamelaOpenTab: document.getElementById('btn-shamela-open-tab'),
  btnShamelaCopyHtml: document.getElementById('btn-shamela-copy-html'),
  shamelaPreviewMeta: document.getElementById('shamela-preview-meta'),
  shamelaPreviewFrame: document.getElementById('shamela-preview-frame'),

  toast: document.getElementById('toast')
};

// ---------- Utilities ----------
let toastTimer = null;
function showToast(message) {
  el.toast.textContent = message;
  el.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.classList.add('hidden');
  }, 2600);
}

function uid() {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `w-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function cloneWords(arr) {
  return arr.map((w) => ({
    ...w,
    bbox: w.bbox ? { ...w.bbox } : null
  }));
}

function textToWords(text) {
  const words = [];
  const rawLines = (text || '').trim().split(/\r?\n/);
  rawLines.forEach((lineStr, li) => {
    lineStr
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .forEach((token) => {
        words.push({
          id: uid(),
          text: token,
          originalText: token,
          confidence: 100,
          bbox: null,
          lineIndex: li,
          edited: false
        });
      });
  });
  return words;
}

async function copyToClipboard(text) {
  if (!text) {
    showToast('Nothing to copy');
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast('Copied Arabic text to clipboard');
  } catch {
    const tmp = document.createElement('textarea');
    tmp.value = text;
    document.body.appendChild(tmp);
    tmp.select();
    document.execCommand('copy');
    tmp.remove();
    showToast('Copied Arabic text to clipboard');
  }
}

function downloadTextFile(filename, text) {
  if (!text) {
    showToast('Nothing to save');
    return;
  }
  const blob = new Blob(['\uFEFF' + text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast(`Saved ${filename}`);
}

function sanitizeBaseName(name) {
  return (name || 'document')
    .replace(/\.(pdf|png|jpe?g|webp|gif|bmp|avif)$/i, '')
    .replace(/[^\w\u0600-\u06FF-]+/g, '_');
}

function parsePageRange(input, maxPage) {
  const result = new Set();
  const parts = input.split(/[,،\s]+/).filter(Boolean);
  for (const part of parts) {
    const match = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!match) continue;
    let start = parseInt(match[1], 10);
    let end = match[2] ? parseInt(match[2], 10) : start;
    if (start > end) [start, end] = [end, start];
    for (let p = Math.max(1, start); p <= Math.min(maxPage, end); p++) {
      result.add(p);
    }
  }
  return result;
}

function isMobileViewport() {
  return window.innerWidth < 768;
}

function isIosOrIpadOs() {
  const ua = navigator.userAgent || '';
  return (
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

function getRecommendedWorkerCount() {
  const cores = navigator.hardwareConcurrency || 4;
  if (isMobileViewport() || isIosOrIpadOs()) {
    return Math.min(2, Math.max(1, cores));
  }
  return Math.min(4, Math.max(2, Math.floor(cores / 2)));
}

function getConfiguredWorkerCount(pageCount = Infinity) {
  const raw = el.selectWorkers.value;
  const desired = raw === 'auto' ? getRecommendedWorkerCount() : Math.max(1, parseInt(raw, 10) || 1);
  return Math.max(1, Math.min(desired, pageCount));
}

function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '';
  if (sec < 60) return `${Math.max(1, Math.round(sec))}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${s}s`;
}

// ---------- Background Tab / Window Keep-Alive ----------
/**
 * Prevents browsers (Chrome, Safari, Edge, Firefox) from pausing or throttling
 * OCR when the user switches to another tab or another OS window:
 * 1. Plays an inaudible (-100 dB) looping silent buffer via Web Audio API during active OCR,
 *    which exempts the tab from background throttling & tab freezing.
 * 2. Holds a Web Lock (`navigator.locks`) so Chromium Page Lifecycle does not freeze the tab.
 * 3. Acquires a Screen Wake Lock so laptops/iPads don't sleep mid-batch.
 * All resources are released immediately when OCR completes or is cancelled.
 */
async function acquireBackgroundKeepAlive() {
  if (!el.chkBgKeepalive.checked) return;

  // 1. Silent Web Audio keep-alive (must be invoked from a user gesture)
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx && !state.keepAlive.audioCtx) {
      const ctx = new AudioCtx();
      const buffer = ctx.createBuffer(1, Math.max(1, ctx.sampleRate), ctx.sampleRate);
      // Tiny sub-audible DC-free signal so browser audio pipeline treats playback as active
      const ch = buffer.getChannelData(0);
      ch[0] = 1e-6;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      const gain = ctx.createGain();
      gain.gain.value = 0.00001; // -100 dB (completely inaudible)
      src.connect(gain);
      gain.connect(ctx.destination);
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      src.start();
      state.keepAlive.audioCtx = ctx;
      state.keepAlive.audioSource = src;
    }
  } catch {
    // Ignore if browser blocks audio
  }

  // 2. Web Locks API — prevents tab freezing while held
  try {
    if (navigator.locks && !state.keepAlive.releaseWebLock) {
      navigator.locks
        .request('arabocr-active-ocr', () => new Promise((resolve) => {
          state.keepAlive.releaseWebLock = resolve;
        }))
        .catch(() => {});
    }
  } catch {
    // Ignore
  }

  // 3. Screen Wake Lock — prevents sleep on mobile/iPad/laptop
  try {
    if (navigator.wakeLock && !state.keepAlive.wakeLock && document.visibilityState === 'visible') {
      state.keepAlive.wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch {
    // Ignore if unavailable
  }
}

async function releaseBackgroundKeepAlive() {
  if (state.keepAlive.audioSource) {
    try {
      state.keepAlive.audioSource.stop();
    } catch {
      // ignore
    }
    state.keepAlive.audioSource = null;
  }
  if (state.keepAlive.audioCtx) {
    try {
      await state.keepAlive.audioCtx.close();
    } catch {
      // ignore
    }
    state.keepAlive.audioCtx = null;
  }
  if (state.keepAlive.releaseWebLock) {
    try {
      state.keepAlive.releaseWebLock();
    } catch {
      // ignore
    }
    state.keepAlive.releaseWebLock = null;
  }
  if (state.keepAlive.wakeLock) {
    try {
      await state.keepAlive.wakeLock.release();
    } catch {
      // ignore
    }
    state.keepAlive.wakeLock = null;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (!state.isOcrRunning && document.title !== DEFAULT_TITLE) {
      document.title = DEFAULT_TITLE;
    } else if (state.isOcrRunning && el.chkBgKeepalive.checked && navigator.wakeLock && !state.keepAlive.wakeLock) {
      navigator.wakeLock.request('screen').then((lock) => {
        state.keepAlive.wakeLock = lock;
      }).catch(() => {});
    }
  }
});

// ---------- Mobile Tabs & Tablet Drawer ----------
function setMobileTab(tab) {
  state.mobileTab = tab;
  el.workspace.dataset.mobileTab = tab;
  el.mobileTabBar.querySelectorAll('.mobile-tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  if (tab === 'ocr') {
    el.mobileOcrPill.classList.add('hidden');
  }
  if (tab === 'viewer' && hasDocument() && state.pageViewportSize.width === 0) {
    fitZoomToWidth();
  }
}

function setTabletDrawerOpen(open) {
  el.sidebar.classList.toggle('drawer-open', open);
  el.sidebarBackdrop.classList.toggle('hidden', !open);
}

// ---------- PWA Service Worker & Offline Settings ----------
async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) {
    el.pwaStatusText.textContent = 'Service Workers not supported in this browser.';
    return;
  }
  try {
    const reg = await navigator.serviceWorker.register('./sw.js');
    state.swReady = true;
    el.pwaStatusText.textContent = reg.active
      ? 'Offline PWA active — app shell & cached Tesseract Arabic data work without internet.'
      : 'Service Worker installed — reload once to finalize offline shell.';
    updateTopStatusDot();
  } catch (err) {
    console.warn('Service Worker registration failed:', err);
    el.pwaStatusText.textContent = 'Serve over HTTPS or localhost to activate offline PWA caching.';
  }
}

function updateNetworkStatus() {
  const online = navigator.onLine;
  el.networkBadge.textContent = online ? 'Online' : 'Offline Mode';
  el.networkBadge.classList.toggle('success', online);
  el.networkBadge.classList.toggle('warn', !online);
  updateTopStatusDot();
}

function updateTopStatusDot() {
  el.offlineStatusDot.classList.remove('ready', 'offline');
  if (!navigator.onLine) {
    el.offlineStatusDot.classList.add('offline');
  } else if (state.swReady) {
    el.offlineStatusDot.classList.add('ready');
  }
}

function updateEngineUI() {
  const isWaraqa = state.engine === 'waraqa';
  el.selectEngine.value = state.engine;
  el.selectEngineModal.value = state.engine;
  el.selectWaraqaVariant.value = state.waraqaVariant;
  el.selectWaraqaVariantModal.value = state.waraqaVariant;
  el.waraqaVariantField.classList.toggle('hidden', !isWaraqa);
  el.tesseractLangField.classList.toggle('hidden', isWaraqa);
}

async function refreshOfflineModalState() {
  updateNetworkStatus();
  updateEngineUI();

  const waraqaStatus = await getWaraqaCacheStatus(state.waraqaVariant);
  state.waraqaCached = waraqaStatus.cached;
  const spec = WARAQA_VARIANTS[state.waraqaVariant] || WARAQA_VARIANTS.v1;

  if (waraqaStatus.cached) {
    el.waraqaCacheBadge.textContent = `Cached Offline · ${waraqaStatus.sizeMb} MB`;
    el.waraqaCacheBadge.classList.add('success');
    el.btnDownloadWaraqa.textContent = `Re-download ${spec.id} (~${Math.round(spec.approxMb)} MB)`;
    el.btnDeleteWaraqa.classList.remove('hidden');
  } else {
    el.waraqaCacheBadge.textContent = 'Not Downloaded';
    el.waraqaCacheBadge.classList.remove('success');
    el.btnDownloadWaraqa.textContent = `Download Waraqa ${spec.id} (~${Math.round(spec.approxMb)} MB)`;
    el.btnDeleteWaraqa.classList.toggle('hidden', waraqaStatus.sizeMb === 0);
  }

  const cores = navigator.hardwareConcurrency || 4;
  const activeCount = getConfiguredWorkerCount();
  el.cpuInfoText.textContent = `${cores} logical CPU cores detected · Running up to ${activeCount} parallel worker${activeCount === 1 ? '' : 's'} for multi-page OCR.`;

  const waraqaWarm = getWaraqaPoolCount();
  if (state.engine === 'waraqa' && waraqaWarm > 0) {
    el.poolStatusBadge.textContent = `${waraqaWarm} Waraqa Warm`;
  } else if (state.engine === 'tesseract' && state.workerPool.length > 0) {
    el.poolStatusBadge.textContent = `${state.workerPool.length} Warm (${state.poolLang})`;
  } else {
    el.poolStatusBadge.textContent = `${activeCount}x Parallel Ready`;
  }

  let storageText = 'Browser Storage: available';
  if (navigator.storage && navigator.storage.estimate) {
    try {
      const est = await navigator.storage.estimate();
      const usedMb = Math.round((est.usage || 0) / (1024 * 1024));
      const quotaMb = Math.round((est.quota || 0) / (1024 * 1024));
      storageText = `Browser Storage: ${usedMb} MB used` + (quotaMb ? ` / ${quotaMb} MB quota` : '');
    } catch {
      // ignore
    }
  }
  el.storageUsageText.textContent = storageText;

  const standalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  el.iosPwaHint.classList.toggle('hidden', standalone || !isIosOrIpadOs());
}

async function handleDownloadWaraqa() {
  if (state.waraqaDownloading) return;
  if (!navigator.onLine) {
    showToast('You are offline — connect to download Waraqa v1');
    return;
  }
  state.waraqaDownloading = true;
  el.waraqaDownloadProgress.classList.remove('hidden');
  el.btnDownloadWaraqa.disabled = true;
  el.waraqaDlBar.style.width = '3%';
  el.waraqaDlStatus.textContent = 'Starting Waraqa download...';

  try {
    await downloadWaraqaModels(state.waraqaVariant, (stage, pct) => {
      el.waraqaDlStatus.textContent = stage;
      el.waraqaDlBar.style.width = `${pct}%`;
    });
    showToast('Waraqa v1 cached locally for offline Arabic OCR!');
    await refreshOfflineModalState();
  } catch (err) {
    if (err.name === 'AbortError') {
      showToast('Waraqa download cancelled');
    } else {
      console.error('Waraqa download failed:', err);
      showToast(`Download failed: ${err.message}`);
    }
  } finally {
    state.waraqaDownloading = false;
    el.btnDownloadWaraqa.disabled = false;
    el.waraqaDownloadProgress.classList.add('hidden');
  }
}

async function handleDeleteWaraqa() {
  if (state.isOcrRunning) {
    showToast('Wait for active OCR to finish first');
    return;
  }
  await deleteWaraqaCache();
  showToast('Deleted Waraqa v1 cache from browser storage');
  await refreshOfflineModalState();
}

function openOfflineModal() {
  el.offlineModal.classList.remove('hidden');
  refreshOfflineModalState();
}

function closeOfflineModal() {
  el.offlineModal.classList.add('hidden');
}

async function handlePrecacheTesseractArabic() {
  if (state.isOcrRunning) {
    showToast('Wait for active OCR to finish first');
    return;
  }
  el.btnPrecacheTesseract.disabled = true;
  el.btnPrecacheTesseract.textContent = 'Downloading Tesseract Arabic...';
  try {
    await ensureWorkerPool('ara', 1);
    el.btnPrecacheTesseract.textContent = 'Tesseract Arabic Cached Offline ✓';
    showToast('Tesseract Arabic traineddata cached for offline use');
    await refreshOfflineModalState();
  } catch (err) {
    console.error('Failed to precache Tesseract Arabic:', err);
    el.btnPrecacheTesseract.textContent = 'Pre-download Tesseract Arabic (~14 MB)';
    showToast('Could not download Tesseract Arabic right now');
  } finally {
    el.btnPrecacheTesseract.disabled = false;
  }
}

// ---------- PDF & Image Loading & Rendering ----------
function hasDocument() {
  return Boolean(state.pdfDoc || state.imagePages.length > 0);
}

function revokeImagePages() {
  for (const item of state.imagePages) {
    if (item.url) URL.revokeObjectURL(item.url);
  }
  state.imagePages = [];
}

function isPdfFile(file) {
  return file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || ''));
}

function isImageFile(file) {
  return (
    file &&
    (file.type.startsWith('image/') ||
      /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name || ''))
  );
}

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        name: file.name || 'pasted-image.png',
        url
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Could not decode image "${file.name}"`));
    };
    img.src = url;
  });
}

function updateOcrAllButtonLabel() {
  if (state.docType === 'images') {
    el.btnOcrAll.textContent = state.numPages === 1 ? 'OCR Full Image' : 'OCR All Images';
  } else {
    el.btnOcrAll.textContent = 'OCR Whole PDF';
  }
}

async function handleIncomingFiles(fileList) {
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return;

  const pdfFile = files.find(isPdfFile);
  const imageFiles = files.filter(isImageFile);

  if (pdfFile) {
    const buf = await pdfFile.arrayBuffer();
    await loadPdfData(new Uint8Array(buf), pdfFile.name);
    return;
  }

  if (imageFiles.length > 0) {
    await loadImageFiles(imageFiles);
    return;
  }

  showToast('Please choose a PDF or image file (PNG, JPG, WebP)');
}

async function loadImageFiles(files) {
  try {
    showToast(`Loading ${files.length === 1 ? files[0].name : `${files.length} images`}...`);
    const loaded = [];
    for (const file of files) {
      loaded.push(await loadImageElement(file));
    }
    if (!loaded.length) return;

    revokeImagePages();
    state.docType = 'images';
    state.pdfDoc = null;
    state.imagePages = loaded;
    state.numPages = loaded.length;
    state.pdfName = loaded.length === 1 ? loaded[0].name : `${loaded.length} images`;
    state.currentPage = 1;
    state.selectedPages = new Set(Array.from({ length: loaded.length }, (_, i) => i + 1));
    state.selectionRect = null;
    state.pageResults.clear();
    state.activeResultPage = null;
    state.expandedResultPages.clear();
    state.pagesSearchQuery = '';
    el.inputPagesSearch.value = '';

    el.docName.textContent = state.pdfName;
    el.totalPages.textContent = String(state.numPages);
    el.inputPageNum.max = String(state.numPages);
    el.inputPageNum.value = '1';

    el.dropEmptyState.classList.add('hidden');
    el.canvasScroll.classList.remove('hidden');

    setPdfControlsEnabled(true);
    updateOcrAllButtonLabel();
    setSelectMode(false);
    clearSelectionBoxUI();
    renderPageList();
    updateSelectedPagesUI();
    showIdleOcrState();

    if (isMobileViewport()) setMobileTab('viewer');

    await fitZoomToWidth();
    showToast(
      loaded.length === 1
        ? `Loaded image "${loaded[0].name}"`
        : `Loaded ${loaded.length} images`
    );
  } catch (err) {
    console.error('Failed to load image(s):', err);
    showToast('Could not open image file');
  }
}

async function loadPdfData(uint8Array, fileName) {
  try {
    showToast(`Loading ${fileName}...`);
    const loadingTask = pdfjsLib.getDocument({ data: uint8Array });
    const pdfDoc = await loadingTask.promise;

    revokeImagePages();
    state.docType = 'pdf';
    state.pdfDoc = pdfDoc;
    state.pdfName = fileName;
    state.numPages = pdfDoc.numPages;
    state.currentPage = 1;
    state.selectedPages = new Set([1]);
    state.selectionRect = null;
    state.pageResults.clear();
    state.activeResultPage = null;
    state.expandedResultPages.clear();
    state.pagesSearchQuery = '';
    el.inputPagesSearch.value = '';

    el.docName.textContent = fileName;
    el.totalPages.textContent = String(pdfDoc.numPages);
    el.inputPageNum.max = String(pdfDoc.numPages);
    el.inputPageNum.value = '1';

    el.dropEmptyState.classList.add('hidden');
    el.canvasScroll.classList.remove('hidden');

    setPdfControlsEnabled(true);
    updateOcrAllButtonLabel();
    setSelectMode(false);
    clearSelectionBoxUI();
    renderPageList();
    updateSelectedPagesUI();
    showIdleOcrState();

    if (isMobileViewport()) setMobileTab('viewer');

    await fitZoomToWidth();
    showToast(`Loaded "${fileName}" (${pdfDoc.numPages} pages)`);
  } catch (err) {
    console.error('Failed to load PDF:', err);
    showToast('Could not open PDF file');
  }
}

function setPdfControlsEnabled(enabled) {
  const controls = [
    el.btnPrevPage,
    el.btnNextPage,
    el.inputPageNum,
    el.btnZoomOut,
    el.btnZoomIn,
    el.btnZoomFit,
    el.btnToggleSelect,
    el.inputPageRange,
    el.btnApplyRange,
    el.btnSelectAllPages,
    el.btnSelectNonePages,
    el.btnSelectCurrentPage,
    el.btnOcrSelection,
    el.btnOcrPages,
    el.btnOcrAll,
    el.btnOpenCompare
  ];
  controls.forEach((c) => {
    c.disabled = !enabled;
  });
}

async function renderCurrentPage() {
  if (!hasDocument()) return;

  if (state.renderTask) {
    try {
      state.renderTask.cancel();
    } catch {
      // ignore
    }
    state.renderTask = null;
  }

  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

  if (state.docType === 'images') {
    const entry = state.imagePages[state.currentPage - 1];
    if (!entry) return;
    const viewW = Math.max(1, Math.round(entry.width * state.zoom));
    const viewH = Math.max(1, Math.round(entry.height * state.zoom));

    el.pdfCanvas.width = Math.floor(viewW * dpr);
    el.pdfCanvas.height = Math.floor(viewH * dpr);
    el.pdfCanvas.style.width = `${viewW}px`;
    el.pdfCanvas.style.height = `${viewH}px`;

    state.pageViewportSize = { width: viewW, height: viewH };

    const ctx = el.pdfCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, viewW, viewH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(entry.img, 0, 0, viewW, viewH);
  } else {
    const page = await state.pdfDoc.getPage(state.currentPage);
    const viewport = page.getViewport({ scale: state.zoom });

    el.pdfCanvas.width = Math.floor(viewport.width * dpr);
    el.pdfCanvas.height = Math.floor(viewport.height * dpr);
    el.pdfCanvas.style.width = `${viewport.width}px`;
    el.pdfCanvas.style.height = `${viewport.height}px`;

    state.pageViewportSize = { width: viewport.width, height: viewport.height };

    const ctx = el.pdfCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, viewport.width, viewport.height);

    const renderTask = page.render({ canvasContext: ctx, viewport });
    state.renderTask = renderTask;

    try {
      await renderTask.promise;
    } catch (err) {
      if (err?.name !== 'RenderingCancelledException') {
        console.error('Render error:', err);
      }
      return;
    }
  }

  el.inputPageNum.value = String(state.currentPage);
  el.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
  el.btnPrevPage.disabled = state.currentPage <= 1;
  el.btnNextPage.disabled = state.currentPage >= state.numPages;

  updatePageListActiveState();
  renderSelectionBoxUI();

  // Keep single-page OCR reader synced when flipping pages in the PDF viewer
  if (state.activeResultMode === 'pages' && state.pageResults.has(state.currentPage)) {
    state.activeResultPage = state.currentPage;
    syncSinglePageResultUI();
    if (state.pagesViewMode === 'list') {
      el.pagesCardsContainer.querySelectorAll('.page-result-card').forEach((card) => {
        card.classList.toggle('active-pdf-page', Number(card.dataset.page) === state.currentPage);
      });
    }
  }
}

async function fitZoomToWidth() {
  if (!hasDocument()) return;
  let baseWidth = 600;
  if (state.docType === 'images') {
    const entry = state.imagePages[state.currentPage - 1];
    if (!entry) return;
    baseWidth = entry.width;
  } else {
    const page = await state.pdfDoc.getPage(state.currentPage);
    baseWidth = page.getViewport({ scale: 1 }).width;
  }

  const scrollWidth = el.canvasScroll.clientWidth || window.innerWidth;
  const pad = isMobileViewport() ? 22 : 44;
  const availableWidth = Math.max(260, scrollWidth - pad);
  state.zoom = Math.min(2.5, Math.max(0.15, availableWidth / baseWidth));
  await renderCurrentPage();
}

async function goToPage(pageNum) {
  if (!hasDocument()) return;
  const clamped = Math.max(1, Math.min(state.numPages, pageNum));
  if (clamped === state.currentPage && state.pageViewportSize.width > 0) return;
  state.currentPage = clamped;
  await renderCurrentPage();
}

function renderPageList() {
  el.pageList.innerHTML = '';
  for (let p = 1; p <= state.numPages; p++) {
    const item = document.createElement('div');
    item.className = 'page-item';
    item.dataset.page = String(p);
    if (p === state.currentPage) item.classList.add('current');

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = state.selectedPages.has(p);
    checkbox.setAttribute('aria-label', `Select page ${p} for OCR`);
    checkbox.addEventListener('click', (e) => {
      e.stopPropagation();
      if (checkbox.checked) state.selectedPages.add(p);
      else state.selectedPages.delete(p);
      updateSelectedPagesUI();
    });

    const label = document.createElement('span');
    label.className = 'page-item-label';
    if (state.docType === 'images') {
      const imgEntry = state.imagePages[p - 1];
      label.textContent = `${p}. ${imgEntry?.name || `Image ${p}`}`;
      label.title = imgEntry?.name || `Image ${p}`;
      label.style.overflow = 'hidden';
      label.style.textOverflow = 'ellipsis';
      label.style.whiteSpace = 'nowrap';
    } else {
      label.textContent = `Page ${p}`;
    }

    item.appendChild(checkbox);
    item.appendChild(label);

    if (state.pageResults.has(p)) {
      const dot = document.createElement('span');
      dot.className = 'page-ocr-dot';
      dot.title = 'OCR completed';
      item.appendChild(dot);
    }

    item.addEventListener('click', () => {
      goToPage(p);
      setTabletDrawerOpen(false);
      if (isMobileViewport()) setMobileTab('viewer');
    });
    el.pageList.appendChild(item);
  }
}

function updatePageListActiveState() {
  el.pageList.querySelectorAll('.page-item').forEach((node) => {
    const p = Number(node.dataset.page);
    node.classList.toggle('current', p === state.currentPage);
    const cb = node.querySelector('input[type="checkbox"]');
    if (cb) cb.checked = state.selectedPages.has(p);
  });
}

function updateSelectedPagesUI() {
  const count = state.selectedPages.size;
  el.selectedPagesBadge.textContent = `${count} selected`;
  el.btnOcrPages.textContent = count > 0 ? `OCR Selected (${count})` : 'OCR Current';
  el.mobilePagesPill.textContent = String(count);
  el.mobilePagesPill.classList.toggle('hidden', count === 0);
  updatePageListActiveState();
}

// ---------- Region Selection Tool (Mouse, Touch & Apple Pencil) ----------
function setSelectMode(enabled) {
  state.selectMode = enabled;
  el.btnToggleSelect.classList.toggle('active', enabled);
  el.selectionOverlay.classList.toggle('active', enabled);
  el.selectModeBanner.classList.toggle('hidden', !enabled);
  if (enabled && isMobileViewport()) {
    setMobileTab('viewer');
  }
}

function clearSelectionBoxUI() {
  el.selectionBox.classList.add('hidden');
  el.selectionFloatingBar.classList.add('hidden');
}

function renderSelectionBoxUI() {
  const rect = state.selectionRect;
  if (!rect || rect.page !== state.currentPage) {
    clearSelectionBoxUI();
    return;
  }

  const { width, height } = state.pageViewportSize;
  const left = rect.nx * width;
  const top = rect.ny * height;
  const boxW = rect.nw * width;
  const boxH = rect.nh * height;

  el.selectionBox.style.left = `${left}px`;
  el.selectionBox.style.top = `${top}px`;
  el.selectionBox.style.width = `${boxW}px`;
  el.selectionBox.style.height = `${boxH}px`;
  el.selectionBox.classList.remove('hidden');

  if (!state.isDragging) {
    const barTop = Math.min(height - 46, top + boxH + 8);
    const barLeft = Math.max(4, Math.min(width - 185, left));
    el.selectionFloatingBar.style.left = `${barLeft}px`;
    el.selectionFloatingBar.style.top = `${Math.max(4, barTop)}px`;
    el.selectionFloatingBar.classList.remove('hidden');
  } else {
    el.selectionFloatingBar.classList.add('hidden');
  }
}

function getRelativeOverlayPoint(event) {
  const bounds = el.selectionOverlay.getBoundingClientRect();
  const x = Math.max(0, Math.min(bounds.width, event.clientX - bounds.left));
  const y = Math.max(0, Math.min(bounds.height, event.clientY - bounds.top));
  return { x, y, width: bounds.width, height: bounds.height };
}

el.selectionOverlay.addEventListener('pointerdown', (e) => {
  if (!state.selectMode || !hasDocument()) return;
  if (e.target.closest('#selection-floating-bar')) return;

  e.preventDefault();
  el.selectionOverlay.setPointerCapture(e.pointerId);
  const pt = getRelativeOverlayPoint(e);
  state.isDragging = true;
  state.dragStart = pt;
  state.selectionRect = {
    page: state.currentPage,
    nx: pt.x / pt.width,
    ny: pt.y / pt.height,
    nw: 0,
    nh: 0
  };
  renderSelectionBoxUI();
});

el.selectionOverlay.addEventListener('pointermove', (e) => {
  if (!state.isDragging || !state.dragStart) return;
  e.preventDefault();
  const pt = getRelativeOverlayPoint(e);
  const x0 = Math.min(state.dragStart.x, pt.x);
  const y0 = Math.min(state.dragStart.y, pt.y);
  const x1 = Math.max(state.dragStart.x, pt.x);
  const y1 = Math.max(state.dragStart.y, pt.y);

  state.selectionRect = {
    page: state.currentPage,
    nx: x0 / pt.width,
    ny: y0 / pt.height,
    nw: (x1 - x0) / pt.width,
    nh: (y1 - y0) / pt.height
  };
  renderSelectionBoxUI();
});

el.selectionOverlay.addEventListener('pointerup', (e) => {
  if (!state.isDragging) return;
  state.isDragging = false;
  try {
    el.selectionOverlay.releasePointerCapture(e.pointerId);
  } catch {
    // ignore
  }

  const rect = state.selectionRect;
  const pxW = rect ? rect.nw * state.pageViewportSize.width : 0;
  const pxH = rect ? rect.nh * state.pageViewportSize.height : 0;

  if (pxW < 14 || pxH < 14) {
    state.selectionRect = null;
    clearSelectionBoxUI();
    return;
  }

  renderSelectionBoxUI();
  runSelectionOcr(rect);
});

// ---------- Fast Offscreen PDF Page Rendering & Preprocessing ----------
function createOffscreenOrDomCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

async function canvasToBlobFast(canvas, mime = 'image/jpeg', quality = 0.94) {
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: mime, quality });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Canvas encoding failed'))),
      mime,
      quality
    );
  });
}

/**
 * Renders a PDF page (or cropped region) for OCR.
 * For full pages during parallel batch runs, uses OffscreenCanvas -> JPEG Blob
 * so pages render fast off-DOM and transfer cleanly to background Tesseract workers.
 */
async function renderPageForOcr(pageNum, { cropRect = null, returnDomCanvas = false, scaleOverride = null } = {}) {
  let targetCanvas = null;

  if (state.docType === 'images') {
    const entry = state.imagePages[pageNum - 1];
    if (!entry) throw new Error(`Image ${pageNum} not found`);

    const imgW = entry.width;
    const imgH = entry.height;

    if (cropRect) {
      const sx = Math.max(0, Math.floor(cropRect.nx * imgW));
      const sy = Math.max(0, Math.floor(cropRect.ny * imgH));
      const sw = Math.max(8, Math.min(imgW - sx, Math.ceil(cropRect.nw * imgW)));
      const sh = Math.max(8, Math.min(imgH - sy, Math.ceil(cropRect.nh * imgH)));

      // Gently upscale small screenshot crops so Arabic letters & dots are crisp for Tesseract
      const cropUpscale = Math.max(sw, sh) < 900 ? 2 : 1;
      const dstW = Math.round(sw * cropUpscale);
      const dstH = Math.round(sh * cropUpscale);
      const pad = 18;

      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = dstW + pad * 2;
      cropCanvas.height = dstH + pad * 2;
      const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: el.chkEnhance.checked });
      cropCtx.fillStyle = '#ffffff';
      cropCtx.fillRect(0, 0, cropCanvas.width, cropCanvas.height);
      cropCtx.imageSmoothingEnabled = true;
      cropCtx.imageSmoothingQuality = 'high';
      cropCtx.drawImage(entry.img, sx, sy, sw, sh, pad, pad, dstW, dstH);
      targetCanvas = cropCanvas;
    } else {
      // Cap huge phone photos (~12MP+) for fast OCR while gently upscaling small screenshots
      const maxEdge = Math.max(imgW, imgH);
      let scale = 1;
      if (scaleOverride && scaleOverride < 1.5) {
        scale = Math.min(1, 900 / maxEdge);
      } else if (maxEdge > 2600) {
        scale = 2600 / maxEdge;
      } else if (maxEdge < 1000) {
        scale = Math.min(2, 1400 / maxEdge);
      }

      const dstW = Math.max(1, Math.round(imgW * scale));
      const dstH = Math.max(1, Math.round(imgH * scale));
      const pad = 12;
      const canvas = returnDomCanvas
        ? Object.assign(document.createElement('canvas'), { width: dstW + pad * 2, height: dstH + pad * 2 })
        : createOffscreenOrDomCanvas(dstW + pad * 2, dstH + pad * 2);
      const ctx = canvas.getContext('2d', { willReadFrequently: el.chkEnhance.checked });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(entry.img, 0, 0, imgW, imgH, pad, pad, dstW, dstH);
      targetCanvas = canvas;
    }
  } else {
    const ocrScale = scaleOverride || parseFloat(el.selectOcrScale.value) || 2;
    const page = await state.pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: ocrScale });

    const fullW = Math.ceil(viewport.width);
    const fullH = Math.ceil(viewport.height);
    const fullCanvas = returnDomCanvas
      ? Object.assign(document.createElement('canvas'), { width: fullW, height: fullH })
      : createOffscreenOrDomCanvas(fullW, fullH);

    const fullCtx = fullCanvas.getContext('2d', { willReadFrequently: el.chkEnhance.checked });
    fullCtx.fillStyle = '#ffffff';
    fullCtx.fillRect(0, 0, fullW, fullH);

    await page.render({ canvasContext: fullCtx, viewport }).promise;

    targetCanvas = fullCanvas;

    if (cropRect) {
      const sx = Math.max(0, Math.floor(cropRect.nx * fullW));
      const sy = Math.max(0, Math.floor(cropRect.ny * fullH));
      const sw = Math.max(10, Math.min(fullW - sx, Math.ceil(cropRect.nw * fullW)));
      const sh = Math.max(10, Math.min(fullH - sy, Math.ceil(cropRect.nh * fullH)));

      const pad = 18;
      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = sw + pad * 2;
      cropCanvas.height = sh + pad * 2;
      const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: el.chkEnhance.checked });
      cropCtx.fillStyle = '#ffffff';
      cropCtx.fillRect(0, 0, cropCanvas.width, cropCanvas.height);
      cropCtx.drawImage(fullCanvas, sx, sy, sw, sh, pad, pad, sw, sh);
      targetCanvas = cropCanvas;
    }
  }

  if (el.chkEnhance.checked) {
    enhanceCanvasForOcr(targetCanvas);
  }

  if (returnDomCanvas) {
    return targetCanvas;
  }

  const blob = await canvasToBlobFast(targetCanvas, cropRect ? 'image/png' : 'image/jpeg', 0.94);
  // Release canvas memory immediately
  targetCanvas.width = 1;
  targetCanvas.height = 1;
  return blob;
}

function enhanceCanvasForOcr(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data;

  let minLum = 255;
  let maxLum = 0;
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    if (lum < minLum) minLum = lum;
    if (lum > maxLum) maxLum = lum;
  }

  const range = Math.max(1, maxLum - minLum);
  const contrast = 1.25;

  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    let norm = ((lum - minLum) / range) * 255;
    norm = (norm - 128) * contrast + 128;
    const clamped = Math.max(0, Math.min(255, Math.round(norm)));
    d[i] = clamped;
    d[i + 1] = clamped;
    d[i + 2] = clamped;
  }

  ctx.putImageData(imgData, 0, 0);
}

// ---------- Parallel Tesseract.js v6 Worker Pool ----------
let singleRunLogger = null;

async function terminateWorkerPool() {
  const old = state.workerPool;
  state.workerPool = [];
  state.poolLang = null;
  state.workerProgress.clear();
  await Promise.allSettled(old.map((w) => w.terminate().catch(() => {})));
}

function formatTesseractStatus(status) {
  switch (status) {
    case 'loading tesseract core':
      return 'Loading OCR engine';
    case 'initializing tesseract':
      return 'Initializing engine';
    case 'loading language traineddata':
      return 'Loading Arabic traineddata (cached offline after 1st load)';
    case 'initializing api':
      return 'Preparing Arabic recognizer';
    case 'recognizing text':
      return 'Recognizing Arabic text';
    default:
      return status || 'Processing';
  }
}

/**
 * Ensures at least `neededCount` warm Tesseract.js workers for `desiredLang`.
 * Warms worker #0 first so `ara.traineddata.gz` downloads only once into IndexedDB,
 * then spawns any additional parallel workers concurrently from local cache.
 */
async function ensureWorkerPool(desiredLang, neededCount, onStatus) {
  const lang = desiredLang || el.selectLang.value || 'ara';
  const count = Math.max(1, neededCount);

  if (state.poolLang && state.poolLang !== lang) {
    await terminateWorkerPool();
  }

  const createIndexedWorker = async (workerIdx) => {
    const worker = await window.Tesseract.createWorker(lang, 1, {
      logger: (m) => {
        if (m.status === 'recognizing text' && typeof m.progress === 'number') {
          state.workerProgress.set(workerIdx, m.progress);
        }
        if (singleRunLogger && workerIdx === 0) {
          singleRunLogger(m);
        }
      }
    });
    return worker;
  };

  // Create first worker alone so traineddata is cached once before parallel workers open it
  if (state.workerPool.length === 0) {
    onStatus?.(`Loading Tesseract (${lang})...`, 5);
    const first = await createIndexedWorker(0);
    if (state.cancelRequested) {
      await first.terminate().catch(() => {});
      return [];
    }
    state.workerPool.push(first);
    state.poolLang = lang;
  }

  const missing = count - state.workerPool.length;
  if (missing > 0) {
    onStatus?.(`Starting ${count} parallel OCR workers...`, 12);
    const startIdx = state.workerPool.length;
    const spawned = await Promise.all(
      Array.from({ length: missing }, (_, i) => createIndexedWorker(startIdx + i))
    );
    if (state.cancelRequested) {
      await Promise.allSettled(spawned.map((w) => w.terminate().catch(() => {})));
      return [];
    }
    state.workerPool.push(...spawned);
  }

  return state.workerPool.slice(0, count);
}

function extractWordsFromTesseract(data) {
  const words = [];
  let lineIndex = 0;

  if (Array.isArray(data?.blocks)) {
    for (const block of data.blocks) {
      for (const para of block.paragraphs || []) {
        for (const line of para.lines || []) {
          let added = false;
          for (const w of line.words || []) {
            const text = (w.text || '').trim();
            if (!text) continue;
            words.push({
              id: uid(),
              text,
              originalText: text,
              confidence: typeof w.confidence === 'number' ? w.confidence : 100,
              bbox: w.bbox ? { ...w.bbox } : null,
              lineIndex,
              edited: false
            });
            added = true;
          }
          if (added) lineIndex++;
        }
      }
    }
  }

  if (words.length === 0 && data?.text?.trim()) {
    return textToWords(data.text);
  }

  return words;
}

function wordsToText(words) {
  if (!words.length) return '';
  let out = '';
  let prevLine = words[0].lineIndex;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (i > 0) {
      out += w.lineIndex !== prevLine ? '\n' : ' ';
    }
    out += w.text;
    prevLine = w.lineIndex;
  }
  return out;
}

function setOcrRunning(running) {
  state.isOcrRunning = running;
  state.cancelRequested = false;
  el.ocrProgressBox.classList.toggle('hidden', !running);
  if (!running) {
    el.ocrProgressMeta.textContent = '';
    singleRunLogger = null;
  }
  el.btnOcrSelection.disabled = running || !hasDocument();
  el.btnOcrPages.disabled = running || !hasDocument();
  el.btnOcrAll.disabled = running || !hasDocument();
  el.btnOpenCompare.disabled = running || !hasDocument();
  el.btnRerunCrop.disabled = running;
}

function updateProgress(text, percent, metaText = '') {
  el.ocrStatusText.textContent = text;
  el.ocrProgressBar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  el.ocrProgressMeta.textContent = metaText;
}

async function cancelActiveOcr() {
  if (!state.isOcrRunning) return;
  state.cancelRequested = true;
  updateProgress('Cancelling OCR workers...', 0, '');
  cancelWaraqaDownload();
  await Promise.all([terminateWorkerPool(), terminateWaraqaPool()]);
  await releaseBackgroundKeepAlive();
  document.title = DEFAULT_TITLE;
}

async function renderPageToRgba(pageNum, { cropRect = null, keepCanvas = false, scaleOverride = null } = {}) {
  const canvas = await renderPageForOcr(pageNum, {
    cropRect,
    returnDomCanvas: true,
    scaleOverride
  });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const width = canvas.width;
  const height = canvas.height;
  if (!keepCanvas) {
    canvas.width = 1;
    canvas.height = 1;
  }
  return {
    rgbaBuffer: imgData.data.buffer,
    width,
    height,
    canvas: keepCanvas ? canvas : null
  };
}

// ---------- Selection (Image Crop) OCR ----------
async function runSelectionOcr(rect) {
  if (!hasDocument() || state.isOcrRunning) return;
  if (!rect) {
    setSelectMode(true);
    showToast('Drag a rectangle on the page to select text for OCR');
    return;
  }

  await acquireBackgroundKeepAlive();
  if (isMobileViewport()) setMobileTab('ocr');
  setOcrRunning(true);

  try {
    updateProgress('Cropping high-resolution region...', 10);
    // Crops are small so use at least 2.5x scale for razor-sharp Arabic letters & dots
    const cropScale = Math.max(2.5, parseFloat(el.selectOcrScale.value) || 2);

    let cropCanvas = null;
    let words = [];
    let engineBadge = '';

    if (state.engine === 'waraqa') {
      const rendered = await renderPageToRgba(rect.page, {
        cropRect: rect,
        keepCanvas: true,
        scaleOverride: cropScale
      });
      cropCanvas = rendered.canvas;
      if (state.cancelRequested) return;

      const workers = await ensureWaraqaPool(state.waraqaVariant, 1, (stage, pct) => {
        updateProgress(stage, pct);
      });
      if (state.cancelRequested || !workers.length) return;

      const res = await workers[0].recognizeRgba({
        rgbaBuffer: rendered.rgbaBuffer,
        width: rendered.width,
        height: rendered.height,
        variant: state.waraqaVariant,
        includeBoxes: true,
        onProgress: (stage, frac) => {
          updateProgress(`Page ${rect.page} Selection — ${stage}`, Math.round(frac * 100));
        }
      });
      if (state.cancelRequested) return;

      words = (res.words || []).map((w) => ({
        id: uid(),
        text: w.text,
        originalText: w.text,
        confidence: typeof w.confidence === 'number' ? w.confidence : 100,
        bbox: w.bbox ? { ...w.bbox } : null,
        lineIndex: w.lineIndex,
        edited: false
      }));
      engineBadge = `Waraqa ${state.waraqaVariant}`;
    } else {
      cropCanvas = await renderPageForOcr(rect.page, {
        cropRect: rect,
        returnDomCanvas: true,
        scaleOverride: cropScale
      });
      if (state.cancelRequested) return;

      const lang = el.selectLang.value || 'ara';
      singleRunLogger = (m) => {
        if (!state.isOcrRunning) return;
        const pct = typeof m.progress === 'number' ? Math.round(m.progress * 100) : 0;
        updateProgress(`Page ${rect.page} Selection — ${formatTesseractStatus(m.status)} (${pct}%)`, pct);
      };

      const workers = await ensureWorkerPool(lang, 1, updateProgress);
      if (state.cancelRequested || !workers.length) return;

      const ret = await workers[0].recognize(cropCanvas, {}, { blocks: true });
      if (state.cancelRequested) return;

      words = extractWordsFromTesseract(ret.data);
      engineBadge = `Tesseract (${lang})`;
    }

    openWordEditor({
      sourceLabel: `Page ${rect.page} Selection · ${engineBadge}`,
      sourcePage: rect.page,
      isCrop: true,
      hasWordBoxes: words.some((w) => !!w.bbox),
      cropRect: { ...rect },
      cropCanvas,
      words
    });

    showToast(
      words.length > 0
        ? `Recognized ${words.length} word${words.length === 1 ? '' : 's'} — edit or trim before copying`
        : 'No text detected in selected area'
    );
  } catch (err) {
    if (!state.cancelRequested) {
      console.error('Selection OCR failed:', err);
      showToast(`OCR failed: ${err.message || 'check console'}`);
    } else {
      showToast('OCR cancelled');
    }
  } finally {
    await releaseBackgroundKeepAlive();
    setOcrRunning(false);
    document.title = DEFAULT_TITLE;
    refreshOfflineModalState();
  }
}

// ---------- Fast Parallel Multi-Page & Whole-PDF OCR ----------
async function runPagesOcr(pageNumbers, titleLabel) {
  if (!hasDocument() || state.isOcrRunning || !pageNumbers.length) return;

  const sortedPages = [...pageNumbers].sort((a, b) => a - b);
  const total = sortedPages.length;
  const isWaraqa = state.engine === 'waraqa';
  const lang = el.selectLang.value || 'ara';
  const poolSize = getConfiguredWorkerCount(total);

  // Start background keep-alive immediately inside the user click gesture
  await acquireBackgroundKeepAlive();
  if (isMobileViewport()) setMobileTab('ocr');
  setOcrRunning(true);
  state.workerProgress.clear();

  const startedAt = performance.now();
  let completed = 0;

  // Lightweight live progress updater driven by worker events (no rAF dependency)
  const refreshBatchProgress = () => {
    if (!state.isOcrRunning) return;
    let inFlightFraction = 0;
    for (const v of state.workerProgress.values()) {
      inFlightFraction += Math.max(0, Math.min(1, v));
    }
    const effectiveDone = Math.min(total, completed + inFlightFraction);
    const pct = Math.min(99, Math.round((effectiveDone / total) * 100));

    const elapsedSec = (performance.now() - startedAt) / 1000;
    const engineTag = isWaraqa ? `Waraqa ${state.waraqaVariant}` : 'Tesseract';
    let meta = `${engineTag} · ${poolSize} worker${poolSize === 1 ? '' : 's'}`;
    if (completed > 0 && elapsedSec > 0.3) {
      const rate = completed / elapsedSec;
      const remainingSec = (total - completed) / rate;
      meta += ` · ${rate.toFixed(1)} pg/s · ~${formatDuration(remainingSec)} left`;
    }
    if (el.chkBgKeepalive.checked) {
      meta += ' · BG active';
    }

    updateProgress(
      `Recognizing ${completed}/${total} page${total === 1 ? '' : 's'} (${pct}%)...`,
      pct,
      meta
    );
    document.title = `[${completed}/${total} · ${pct}%] ArabOCR PDF`;
  };

  try {
    let workers = [];
    if (isWaraqa) {
      updateProgress(`Preparing ${poolSize} parallel Waraqa worker${poolSize === 1 ? '' : 's'}...`, 4);
      workers = await ensureWaraqaPool(state.waraqaVariant, poolSize, (stage, pct) => {
        updateProgress(stage, pct);
      });
    } else {
      updateProgress(`Preparing ${poolSize} parallel Tesseract worker${poolSize === 1 ? '' : 's'}...`, 4);
      workers = await ensureWorkerPool(lang, poolSize, updateProgress);
    }
    if (state.cancelRequested || !workers.length) return;

    // Serialize PDF.js page renders (safe one-at-a-time on main thread, ~25ms/page)
    let renderChain = Promise.resolve();
    const renderQueuePage = (pageNum) => {
      const job = renderChain.then(() => {
        if (state.cancelRequested) return null;
        if (isWaraqa) {
          return renderPageToRgba(pageNum, { keepCanvas: false });
        }
        return renderPageForOcr(pageNum, { returnDomCanvas: false });
      });
      renderChain = job.catch(() => {});
      return job;
    };

    // Lookahead buffer: stay up to `poolSize * 2` pages ahead in rendering so workers never wait
    const preRendered = new Map();
    let nextRenderIdx = 0;
    const fillLookahead = () => {
      while (
        !state.cancelRequested &&
        nextRenderIdx < total &&
        preRendered.size < poolSize * 2
      ) {
        const p = sortedPages[nextRenderIdx++];
        preRendered.set(p, renderQueuePage(p));
      }
    };
    fillLookahead();

    let nextJobIdx = 0;
    let lastUiRenderAt = 0;

    const progressTimer = setInterval(refreshBatchProgress, 350);

    try {
      const workerLoop = async (worker, workerIdx) => {
        while (!state.cancelRequested) {
          const myIdx = nextJobIdx++;
          if (myIdx >= total) break;

          const pageNum = sortedPages[myIdx];
          fillLookahead();

          const payloadPromise = preRendered.get(pageNum) || renderQueuePage(pageNum);
          preRendered.delete(pageNum);

          const pagePayload = await payloadPromise;
          if (state.cancelRequested || !pagePayload) break;

          state.workerProgress.set(workerIdx, 0);
          let text = '';

          if (isWaraqa) {
            const res = await worker.recognizeRgba({
              rgbaBuffer: pagePayload.rgbaBuffer,
              width: pagePayload.width,
              height: pagePayload.height,
              variant: state.waraqaVariant,
              includeBoxes: false,
              onProgress: (_stage, frac) => {
                state.workerProgress.set(workerIdx, frac);
              }
            });
            text = (res.text || '').trim();
          } else {
            const ret = await worker.recognize(pagePayload);
            text = (ret.data?.text || '').trim();
          }

          state.workerProgress.set(workerIdx, 0);
          if (state.cancelRequested) break;

          const words = textToWords(text);

          state.pageResults.set(pageNum, {
            page: pageNum,
            text,
            words
          });

          completed++;
          refreshBatchProgress();

          const now = performance.now();
          if (completed === total || completed <= 3 || now - lastUiRenderAt > 600) {
            lastUiRenderAt = now;
            renderPageList();
            renderMultiPageResults(sortedPages, titleLabel);
          }
        }
      };

      await Promise.all(workers.map((w, idx) => workerLoop(w, idx)));
    } finally {
      clearInterval(progressTimer);
    }

    renderPageList();
    if (completed > 0) {
      renderMultiPageResults(sortedPages, titleLabel);
    }

    const totalSec = (performance.now() - startedAt) / 1000;
    if (state.cancelRequested) {
      showToast(`Cancelled after ${completed}/${total} page(s)`);
      document.title = DEFAULT_TITLE;
    } else {
      showToast(
        `Finished ${completed} page${completed === 1 ? '' : 's'} in ${formatDuration(totalSec)} (${isWaraqa ? 'Waraqa v1' : 'Tesseract'} · ${poolSize}w)`
      );
      document.title = document.visibilityState === 'hidden' ? `✓ OCR Done (${completed}p) — ArabOCR PDF` : DEFAULT_TITLE;
    }
  } catch (err) {
    if (!state.cancelRequested) {
      console.error('Multi-page OCR failed:', err);
      showToast(`OCR failed: ${err.message || 'check console'}`);
    } else {
      showToast('OCR cancelled');
    }
    document.title = DEFAULT_TITLE;
  } finally {
    await releaseBackgroundKeepAlive();
    setOcrRunning(false);
    refreshOfflineModalState();
  }
}

// ---------- View Switching ----------
function showIdleOcrState() {
  state.activeResultMode = null;
  el.ocrEmptyState.classList.remove('hidden');
  el.wordEditorView.classList.add('hidden');
  el.pagesResultView.classList.add('hidden');
}

function showWordEditorView() {
  el.ocrEmptyState.classList.add('hidden');
  el.pagesResultView.classList.add('hidden');
  el.wordEditorView.classList.remove('hidden');
  if (isMobileViewport() && state.mobileTab !== 'ocr') {
    el.mobileOcrPill.textContent = String(state.wordEditor.words.length || '!');
    el.mobileOcrPill.classList.remove('hidden');
  }
}

function showPagesResultView() {
  state.activeResultMode = 'pages';
  el.ocrEmptyState.classList.add('hidden');
  el.wordEditorView.classList.add('hidden');
  el.pagesResultView.classList.remove('hidden');
}

// ---------- Word Editor (Edit, Trim Before/After, Touch Range Mode) ----------
function openWordEditor({
  sourceLabel,
  sourcePage,
  isCrop,
  hasWordBoxes = false,
  cropRect = null,
  cropCanvas = null,
  words
}) {
  const we = state.wordEditor;
  we.sourceLabel = sourceLabel;
  we.sourcePage = sourcePage;
  we.isCrop = isCrop;
  we.hasWordBoxes = hasWordBoxes;
  we.cropRect = cropRect;
  we.cropCanvas = cropCanvas;
  we.originalWords = cloneWords(words);
  we.words = cloneWords(words);
  we.trimmedBefore = [];
  we.trimmedAfter = [];
  we.selStart = words.length > 0 ? 0 : -1;
  we.selEnd = words.length > 0 ? 0 : -1;
  we.anchorIndex = words.length > 0 ? 0 : -1;
  we.undoStack = [];
  we.editingInlineIndex = -1;
  we.hasPushedInputUndo = false;

  state.activeResultMode = isCrop ? 'selection' : 'single-page-words';

  el.wordEditorTitle.textContent = sourceLabel;
  el.btnRerunCrop.classList.toggle('hidden', !isCrop);
  el.btnBackToPages.classList.toggle('hidden', isCrop || state.pageResults.size === 0);
  el.cropPreviewSection.classList.toggle('hidden', !cropCanvas);
  el.showBoxesLabel.classList.toggle('hidden', !hasWordBoxes);

  showWordEditorView();
  syncWordEditorUI();
}

function pushUndoSnapshot() {
  const we = state.wordEditor;
  we.undoStack.push({
    words: cloneWords(we.words),
    trimmedBefore: cloneWords(we.trimmedBefore),
    trimmedAfter: cloneWords(we.trimmedAfter),
    selStart: we.selStart,
    selEnd: we.selEnd,
    anchorIndex: we.anchorIndex
  });
  if (we.undoStack.length > 40) we.undoStack.shift();
}

function undoWordEditor() {
  const we = state.wordEditor;
  const snap = we.undoStack.pop();
  if (!snap) return;
  we.words = snap.words;
  we.trimmedBefore = snap.trimmedBefore;
  we.trimmedAfter = snap.trimmedAfter;
  we.selStart = snap.selStart;
  we.selEnd = snap.selEnd;
  we.anchorIndex = snap.anchorIndex;
  we.editingInlineIndex = -1;
  we.hasPushedInputUndo = false;
  syncWordEditorUI();
}

function restoreAllWords() {
  const we = state.wordEditor;
  pushUndoSnapshot();
  we.words = cloneWords(we.originalWords);
  we.trimmedBefore = [];
  we.trimmedAfter = [];
  we.selStart = we.words.length > 0 ? 0 : -1;
  we.selEnd = we.words.length > 0 ? 0 : -1;
  we.anchorIndex = we.selStart;
  we.editingInlineIndex = -1;
  we.hasPushedInputUndo = false;
  syncWordEditorUI();
  showToast('Restored all original OCR words');
}

function selectWordIndex(idx, extendRange = false) {
  const we = state.wordEditor;
  if (idx < 0 || idx >= we.words.length) return;
  we.editingInlineIndex = -1;
  we.hasPushedInputUndo = false;

  const useRange = extendRange || state.rangeSelectMode;

  if (useRange && we.anchorIndex >= 0 && we.anchorIndex < we.words.length) {
    if (state.rangeSelectMode && we.selStart !== we.selEnd) {
      we.selStart = idx;
      we.selEnd = idx;
      we.anchorIndex = idx;
    } else {
      we.selStart = Math.min(we.anchorIndex, idx);
      we.selEnd = Math.max(we.anchorIndex, idx);
    }
  } else {
    we.selStart = idx;
    we.selEnd = idx;
    we.anchorIndex = idx;
  }
  syncWordEditorUI({ skipTextareaSync: false });
}

function trimWordsBefore() {
  const we = state.wordEditor;
  if (we.selStart <= 0) return;
  pushUndoSnapshot();
  const removed = we.words.slice(0, we.selStart);
  we.trimmedBefore.push(...removed);
  we.words = we.words.slice(we.selStart);
  const span = we.selEnd - we.selStart;
  we.selStart = 0;
  we.selEnd = span;
  we.anchorIndex = 0;
  we.editingInlineIndex = -1;
  syncWordEditorUI();
  showToast(`Removed ${removed.length} word${removed.length === 1 ? '' : 's'} before selection`);
}

function trimWordsAfter() {
  const we = state.wordEditor;
  if (we.selEnd < 0 || we.selEnd >= we.words.length - 1) return;
  pushUndoSnapshot();
  const removed = we.words.slice(we.selEnd + 1);
  we.trimmedAfter = [...removed, ...we.trimmedAfter];
  we.words = we.words.slice(0, we.selEnd + 1);
  we.editingInlineIndex = -1;
  syncWordEditorUI();
  showToast(`Removed ${removed.length} word${removed.length === 1 ? '' : 's'} after selection`);
}

function keepOnlySelectedWords() {
  const we = state.wordEditor;
  if (we.selStart < 0 || we.selEnd < we.selStart) return;
  if (we.selStart === 0 && we.selEnd === we.words.length - 1) return;

  pushUndoSnapshot();
  const before = we.words.slice(0, we.selStart);
  const after = we.words.slice(we.selEnd + 1);
  we.trimmedBefore.push(...before);
  we.trimmedAfter = [...after, ...we.trimmedAfter];
  we.words = we.words.slice(we.selStart, we.selEnd + 1);
  we.selStart = 0;
  we.selEnd = we.words.length - 1;
  we.anchorIndex = 0;
  we.editingInlineIndex = -1;
  syncWordEditorUI();
  showToast(`Kept ${we.words.length} selected word${we.words.length === 1 ? '' : 's'}`);
}

function deleteSelectedWords() {
  const we = state.wordEditor;
  if (we.selStart < 0 || we.selEnd < we.selStart) return;
  pushUndoSnapshot();
  const delCount = we.selEnd - we.selStart + 1;
  we.words.splice(we.selStart, delCount);
  if (we.words.length === 0) {
    we.selStart = -1;
    we.selEnd = -1;
    we.anchorIndex = -1;
  } else {
    const nextIdx = Math.min(we.selStart, we.words.length - 1);
    we.selStart = nextIdx;
    we.selEnd = nextIdx;
    we.anchorIndex = nextIdx;
  }
  we.editingInlineIndex = -1;
  syncWordEditorUI();
  showToast(`Deleted ${delCount} word${delCount === 1 ? '' : 's'}`);
}

function insertWordRelative(offset) {
  const we = state.wordEditor;
  if (we.selStart < 0) return;
  pushUndoSnapshot();
  const insertAt = offset < 0 ? we.selStart : we.selEnd + 1;
  const refWord = we.words[offset < 0 ? we.selStart : we.selEnd];
  const newWord = {
    id: uid(),
    text: 'كلمة',
    originalText: '',
    confidence: 100,
    bbox: null,
    lineIndex: refWord ? refWord.lineIndex : 0,
    edited: true
  };
  we.words.splice(insertAt, 0, newWord);
  we.selStart = insertAt;
  we.selEnd = insertAt;
  we.anchorIndex = insertAt;
  we.editingInlineIndex = -1;
  we.hasPushedInputUndo = true;
  syncWordEditorUI();
  el.inputEditWord.focus();
  el.inputEditWord.select();
}

function restoreTrimmedBefore() {
  const we = state.wordEditor;
  if (!we.trimmedBefore.length) return;
  pushUndoSnapshot();
  const restoredCount = we.trimmedBefore.length;
  we.words = [...we.trimmedBefore, ...we.words];
  we.trimmedBefore = [];
  if (we.selStart >= 0) {
    we.selStart += restoredCount;
    we.selEnd += restoredCount;
    we.anchorIndex += restoredCount;
  }
  syncWordEditorUI();
}

function restoreTrimmedAfter() {
  const we = state.wordEditor;
  if (!we.trimmedAfter.length) return;
  pushUndoSnapshot();
  we.words = [...we.words, ...we.trimmedAfter];
  we.trimmedAfter = [];
  syncWordEditorUI();
}

function syncWordEditorUI({ skipTextareaSync = false } = {}) {
  const we = state.wordEditor;
  const hasSel = we.selStart >= 0 && we.selEnd >= we.selStart && we.words.length > 0;
  const isSingleSel = hasSel && we.selStart === we.selEnd;
  const beforeCount = hasSel ? we.selStart : 0;
  const afterCount = hasSel ? we.words.length - 1 - we.selEnd : 0;

  const trimmedTotal = we.trimmedBefore.length + we.trimmedAfter.length;
  el.wordEditorMeta.textContent =
    `${we.words.length} active word${we.words.length === 1 ? '' : 's'}` +
    (trimmedTotal > 0 ? ` (${trimmedTotal} trimmed)` : '');

  if (isSingleSel) {
    el.inputEditWord.disabled = false;
    el.inputEditWord.placeholder = 'عدّل الكلمة المحددة...';
    if (document.activeElement !== el.inputEditWord) {
      el.inputEditWord.value = we.words[we.selStart].text;
    }
  } else if (hasSel) {
    el.inputEditWord.disabled = true;
    el.inputEditWord.value = '';
    el.inputEditWord.placeholder = `${we.selEnd - we.selStart + 1} كلمات محددة`;
  } else {
    el.inputEditWord.disabled = true;
    el.inputEditWord.value = '';
    el.inputEditWord.placeholder = 'اختر كلمة لتعديلها...';
  }

  el.btnInsertBefore.disabled = !hasSel;
  el.btnInsertAfter.disabled = !hasSel;

  el.btnTrimBefore.disabled = beforeCount === 0;
  el.btnTrimBefore.innerHTML =
    beforeCount > 0 ? `&#9986; Trim Before (${beforeCount})` : `&#9986; Trim Before`;

  el.btnTrimAfter.disabled = afterCount === 0;
  el.btnTrimAfter.innerHTML =
    afterCount > 0 ? `Trim After (${afterCount}) &#9986;` : `Trim After &#9986;`;

  el.btnKeepSelected.disabled = !hasSel || (beforeCount === 0 && afterCount === 0);
  el.btnDeleteWords.disabled = !hasSel;
  el.btnUndoWords.disabled = we.undoStack.length === 0;
  el.btnRestoreWords.disabled =
    we.trimmedBefore.length === 0 &&
    we.trimmedAfter.length === 0 &&
    we.words.length === we.originalWords.length &&
    we.words.every((w, i) => w.text === we.originalWords[i]?.text);

  renderWordChips();
  drawCropPreview();

  if (!skipTextareaSync) {
    const finalText = wordsToText(we.words);
    el.textareaWordOutput.value = finalText;
    el.wordOutputCount.textContent = `${finalText.length} chars`;

    if (!we.isCrop && we.sourcePage && state.pageResults.has(we.sourcePage)) {
      const entry = state.pageResults.get(we.sourcePage);
      entry.text = finalText;
      entry.words = cloneWords(we.words);
    }
  }
}

function renderWordChips() {
  const we = state.wordEditor;
  const container = el.wordChipsContainer;
  container.innerHTML = '';

  if (we.trimmedBefore.length > 0) {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'trimmed-pill';
    pill.dir = 'ltr';
    pill.textContent = `↩ ${we.trimmedBefore.length} trimmed before (restore)`;
    pill.addEventListener('click', restoreTrimmedBefore);
    container.appendChild(pill);
  }

  if (we.words.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'empty-hint';
    empty.dir = 'ltr';
    empty.textContent = we.originalWords.length
      ? 'All words removed. Tap "Restore All" or a trimmed badge to recover them.'
      : 'No Arabic words were recognized in this region.';
    container.appendChild(empty);
  } else {
    let prevLine = we.words[0].lineIndex;

    we.words.forEach((word, idx) => {
      if (idx > 0 && word.lineIndex !== prevLine) {
        const br = document.createElement('div');
        br.className = 'word-line-break';
        container.appendChild(br);
      }
      prevLine = word.lineIndex;

      if (we.editingInlineIndex === idx) {
        const input = document.createElement('input');
        input.type = 'text';
        input.dir = 'rtl';
        input.className = 'word-chip-inline-input';
        input.value = word.text;
        input.size = Math.max(4, word.text.length + 2);

        const commit = () => {
          const val = input.value.trim();
          we.editingInlineIndex = -1;
          if (val !== word.text) {
            pushUndoSnapshot();
            if (!val) {
              we.words.splice(idx, 1);
              const next = Math.min(idx, we.words.length - 1);
              we.selStart = next;
              we.selEnd = next;
              we.anchorIndex = next;
            } else {
              word.text = val;
              word.edited = true;
            }
          }
          syncWordEditorUI();
        };

        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            we.editingInlineIndex = -1;
            syncWordEditorUI();
          }
        });
        input.addEventListener('blur', commit);
        container.appendChild(input);
        requestAnimationFrame(() => {
          input.focus();
          input.select();
        });
        return;
      }

      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'word-chip';
      chip.textContent = word.text;
      chip.title = `Word #${idx + 1} · Confidence: ${Math.round(word.confidence)}% (Double-tap to edit)`;

      if (word.confidence < 72 && !word.edited) chip.classList.add('low-conf');
      if (word.edited) chip.classList.add('edited');
      if (idx >= we.selStart && idx <= we.selEnd) chip.classList.add('selected');

      chip.addEventListener('click', (e) => {
        selectWordIndex(idx, e.shiftKey);
      });

      chip.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        we.selStart = idx;
        we.selEnd = idx;
        we.anchorIndex = idx;
        we.editingInlineIndex = idx;
        renderWordChips();
      });

      container.appendChild(chip);
    });
  }

  if (we.trimmedAfter.length > 0) {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'trimmed-pill';
    pill.dir = 'ltr';
    pill.textContent = `${we.trimmedAfter.length} trimmed after (restore) ↪`;
    pill.addEventListener('click', restoreTrimmedAfter);
    container.appendChild(pill);
  }
}

function drawCropPreview() {
  const we = state.wordEditor;
  const src = we.cropCanvas;
  if (!src) return;

  const canvas = el.cropPreviewCanvas;
  canvas.width = src.width;
  canvas.height = src.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(src, 0, 0);

  if (!we.hasWordBoxes || !el.chkShowBoxes.checked) return;

  const dimmed = [...we.trimmedBefore, ...we.trimmedAfter];
  for (const w of dimmed) {
    if (!w.bbox) continue;
    const { x0, y0, x1, y1 } = w.bbox;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.52)';
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  }

  we.words.forEach((w, idx) => {
    if (!w.bbox) return;
    const { x0, y0, x1, y1 } = w.bbox;
    const isSelected = idx >= we.selStart && idx <= we.selEnd;

    if (isSelected) {
      ctx.fillStyle = 'rgba(20, 184, 166, 0.28)';
      ctx.strokeStyle = '#0d9488';
      ctx.lineWidth = Math.max(2, Math.round(src.width / 320));
    } else if (w.confidence < 72 && !w.edited) {
      ctx.fillStyle = 'rgba(245, 158, 11, 0.12)';
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.8)';
      ctx.lineWidth = 1.5;
    } else {
      ctx.fillStyle = 'rgba(59, 130, 246, 0.08)';
      ctx.strokeStyle = 'rgba(59, 130, 246, 0.45)';
      ctx.lineWidth = 1.2;
    }

    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
  });
}

el.cropPreviewCanvas.addEventListener('click', (e) => {
  const we = state.wordEditor;
  if (!we.cropCanvas || !we.hasWordBoxes || !we.words.length) return;

  const rect = el.cropPreviewCanvas.getBoundingClientRect();
  const scaleX = el.cropPreviewCanvas.width / rect.width;
  const scaleY = el.cropPreviewCanvas.height / rect.height;
  const x = (e.clientX - rect.left) * scaleX;
  const y = (e.clientY - rect.top) * scaleY;

  const hitIdx = we.words.findIndex(
    (w) => w.bbox && x >= w.bbox.x0 && x <= w.bbox.x1 && y >= w.bbox.y0 && y <= w.bbox.y1
  );

  if (hitIdx >= 0) {
    selectWordIndex(hitIdx, e.shiftKey);
  }
});

// ---------- Multi-Page Result Rendering (Single Page / Collapsible List / Combined) ----------
let lastMultiPageNumbers = [];
let lastMultiPageTitle = 'Document OCR Result';

function getCompletedEntries() {
  return lastMultiPageNumbers.map((p) => state.pageResults.get(p)).filter(Boolean);
}

async function openPageEntryInWordEditor(entry) {
  if (!entry) return;
  let previewCanvas = null;
  try {
    previewCanvas = await renderPageForOcr(entry.page, {
      returnDomCanvas: true,
      scaleOverride: 1.1
    });
  } catch {
    previewCanvas = null;
  }
  openWordEditor({
    sourceLabel: `Page ${entry.page} — Word Editor`,
    sourcePage: entry.page,
    isCrop: false,
    hasWordBoxes: false,
    cropCanvas: previewCanvas,
    words: entry.words
  });
}

function setPagesViewMode(mode) {
  state.pagesViewMode = mode;
  el.pagesViewTabs.querySelectorAll('.pages-tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.pagesMode === mode);
  });
  el.pagesSingleContainer.classList.toggle('hidden', mode !== 'single');
  el.pagesListWrapper.classList.toggle('hidden', mode !== 'list');
  el.pagesCombinedContainer.classList.toggle('hidden', mode !== 'combined');
  renderMultiPageResults();
}

function syncSinglePageResultUI() {
  const entries = getCompletedEntries();
  if (!entries.length) {
    el.selectResultPage.innerHTML = '';
    el.textareaSinglePage.value = '';
    el.btnResultPrev.disabled = true;
    el.btnResultNext.disabled = true;
    el.btnSingleEditWords.disabled = true;
    el.btnSingleCopy.disabled = true;
    return;
  }

  // Prefer currently selected result page -> current PDF page -> first non-empty page -> first page
  let activePage = state.activeResultPage;
  if (!activePage || !entries.some((e) => e.page === activePage)) {
    if (entries.some((e) => e.page === state.currentPage)) {
      activePage = state.currentPage;
    } else {
      const firstNonEmpty = entries.find((e) => e.words.length > 0);
      activePage = (firstNonEmpty || entries[0]).page;
    }
    state.activeResultPage = activePage;
  }

  const activeIdx = entries.findIndex((e) => e.page === activePage);
  const entry = entries[activeIdx];

  // Rebuild dropdown cleanly
  el.selectResultPage.innerHTML = '';
  for (const e of entries) {
    const opt = document.createElement('option');
    opt.value = String(e.page);
    opt.textContent = `Page ${e.page} (${e.words.length}w)`;
    if (e.page === activePage) opt.selected = true;
    el.selectResultPage.appendChild(opt);
  }

  el.btnResultPrev.disabled = activeIdx <= 0;
  el.btnResultNext.disabled = activeIdx >= entries.length - 1;
  el.btnSingleEditWords.disabled = !entry;
  el.btnSingleCopy.disabled = !entry || !entry.text;

  // Avoid disrupting cursor if user is actively editing this exact page
  if (
    document.activeElement !== el.textareaSinglePage ||
    Number(el.textareaSinglePage.dataset.page) !== entry.page
  ) {
    el.textareaSinglePage.value = entry.text;
    el.textareaSinglePage.dataset.page = String(entry.page);
  }
}

function renderCollapsiblePagesList(entries) {
  const query = (state.pagesSearchQuery || '').trim();
  const normQuery = query ? normalizeCompareToken(query, true) : '';
  const hideEmpty = state.hideEmptyPages;

  const filtered = entries.filter((entry) => {
    if (hideEmpty && entry.words.length === 0) return false;
    if (normQuery) {
      const hay = normalizeCompareToken(entry.text, true);
      return hay.includes(normQuery) || String(entry.page) === query;
    }
    return true;
  });

  el.pagesCardsContainer.innerHTML = '';

  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-hint';
    empty.textContent = query
      ? `No recognized pages match "${query}".`
      : 'All recognized pages so far are empty. Uncheck "Hide empty" to view them.';
    el.pagesCardsContainer.appendChild(empty);
    return;
  }

  for (const entry of filtered) {
    const isExpanded = state.expandedResultPages.has(entry.page);
    const card = document.createElement('div');
    card.className = 'page-result-card';
    card.dataset.page = String(entry.page);
    if (entry.page === state.currentPage) card.classList.add('active-pdf-page');

    const header = document.createElement('div');
    header.className = 'page-result-card-header';

    const left = document.createElement('div');
    left.className = 'page-result-card-left';

    const chevron = document.createElement('span');
    chevron.className = 'page-chevron';
    chevron.textContent = isExpanded ? '▾' : '▸';

    const title = document.createElement('span');
    title.className = 'page-result-card-title';
    title.textContent = `Page ${entry.page} (${entry.words.length} words)`;

    left.appendChild(chevron);
    left.appendChild(title);

    const actions = document.createElement('div');
    actions.className = 'page-result-card-actions';

    const btnJump = document.createElement('button');
    btnJump.type = 'button';
    btnJump.className = 'btn btn-ghost btn-xs';
    btnJump.textContent = 'View';
    btnJump.title = 'Jump to this page in PDF viewer & Current Page tab';
    btnJump.addEventListener('click', (e) => {
      e.stopPropagation();
      state.activeResultPage = entry.page;
      goToPage(entry.page);
      setPagesViewMode('single');
    });

    const btnWords = document.createElement('button');
    btnWords.type = 'button';
    btnWords.className = 'btn btn-accent btn-xs';
    btnWords.textContent = 'Edit Words';
    btnWords.addEventListener('click', (e) => {
      e.stopPropagation();
      openPageEntryInWordEditor(entry);
    });

    const btnCopy = document.createElement('button');
    btnCopy.type = 'button';
    btnCopy.className = 'btn btn-ghost btn-xs';
    btnCopy.textContent = 'Copy';
    btnCopy.addEventListener('click', (e) => {
      e.stopPropagation();
      copyToClipboard(entry.text);
    });

    actions.appendChild(btnJump);
    actions.appendChild(btnWords);
    actions.appendChild(btnCopy);
    header.appendChild(left);
    header.appendChild(actions);

    const toggleExpand = () => {
      if (state.expandedResultPages.has(entry.page)) {
        state.expandedResultPages.delete(entry.page);
      } else {
        state.expandedResultPages.add(entry.page);
      }
      renderCollapsiblePagesList(getCompletedEntries());
    };
    header.addEventListener('click', toggleExpand);

    card.appendChild(header);

    if (isExpanded) {
      const ta = document.createElement('textarea');
      ta.className = 'rtl-textarea';
      ta.dir = 'rtl';
      ta.value = entry.text;
      ta.addEventListener('input', () => {
        entry.text = ta.value;
        entry.words = textToWords(ta.value);
        updateCombinedTextarea(getCompletedEntries());
      });
      card.appendChild(ta);
    } else if (entry.text) {
      const snippet = document.createElement('div');
      snippet.className = 'page-card-snippet';
      snippet.dir = 'rtl';
      snippet.textContent = entry.text.replace(/\s+/g, ' ').slice(0, 140);
      snippet.addEventListener('click', toggleExpand);
      card.appendChild(snippet);
    }

    el.pagesCardsContainer.appendChild(card);
  }
}

function renderMultiPageResults(pageNumbers = lastMultiPageNumbers, titleLabel = lastMultiPageTitle) {
  lastMultiPageNumbers = pageNumbers;
  lastMultiPageTitle = titleLabel;

  const entries = getCompletedEntries();

  el.pagesResultTitle.textContent = titleLabel;
  const totalWords = entries.reduce((sum, e) => sum + e.words.length, 0);
  el.pagesResultMeta.textContent = `${entries.length} page${entries.length === 1 ? '' : 's'} · ${totalWords} words`;

  if (state.pagesViewMode === 'single') {
    syncSinglePageResultUI();
  } else if (state.pagesViewMode === 'list') {
    renderCollapsiblePagesList(entries);
  }

  updateCombinedTextarea(entries);
  showPagesResultView();
}

function updateCombinedTextarea(entries) {
  if (document.activeElement === el.textareaCombinedOutput) return;
  const combined = entries.map((e) => `===== صفحة ${e.page} =====\n${e.text}`).join('\n\n');
  el.textareaCombinedOutput.value = combined;
}

function getCombinedPagesText() {
  if (state.pagesViewMode === 'combined') {
    return el.textareaCombinedOutput.value;
  }
  const entries = getCompletedEntries();
  return entries.map((e) => `===== صفحة ${e.page} =====\n${e.text}`).join('\n\n');
}

// ---------- Event Wiring ----------
el.pdfFileInput.addEventListener('change', async (e) => {
  if (!e.target.files?.length) return;
  await handleIncomingFiles(e.target.files);
  el.pdfFileInput.value = '';
});

async function handleLoadSamplePdf() {
  try {
    if (document.fonts && document.fonts.ready) {
      await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 800))]);
    }
    const bytes = buildSampleArabicPdf();
    await loadPdfData(bytes, 'sample-arabic-document.pdf');
  } catch (err) {
    console.error('Failed to build sample PDF:', err);
    showToast('Could not generate sample PDF');
  }
}

el.btnSamplePdf.addEventListener('click', handleLoadSamplePdf);
el.btnSamplePdfEmpty.addEventListener('click', handleLoadSamplePdf);
el.btnOpenOfflineEmpty.addEventListener('click', openOfflineModal);

// Keep topbar & modal settings synced
function syncSettingsFromToolbar() {
  state.engine = el.selectEngine.value;
  state.waraqaVariant = el.selectWaraqaVariant.value;
  el.selectEngineModal.value = state.engine;
  el.selectWaraqaVariantModal.value = state.waraqaVariant;
  el.selectWorkersModal.value = el.selectWorkers.value;
  el.selectOcrScaleModal.value = el.selectOcrScale.value;
  el.chkEnhanceModal.checked = el.chkEnhance.checked;
  localStorage.setItem('arabocr-ocr-engine', state.engine);
  localStorage.setItem('arabocr-waraqa-variant', state.waraqaVariant);
  localStorage.setItem('arabocr-workers', el.selectWorkers.value);
  localStorage.setItem('arabocr-scale', el.selectOcrScale.value);
  localStorage.setItem('arabocr-enhance', el.chkEnhance.checked ? '1' : '0');
  updateEngineUI();
  refreshOfflineModalState();
}

function syncSettingsFromModal() {
  state.engine = el.selectEngineModal.value;
  state.waraqaVariant = el.selectWaraqaVariantModal.value;
  el.selectEngine.value = state.engine;
  el.selectWaraqaVariant.value = state.waraqaVariant;
  el.selectWorkers.value = el.selectWorkersModal.value;
  el.selectOcrScale.value = el.selectOcrScaleModal.value;
  el.chkEnhance.checked = el.chkEnhanceModal.checked;
  localStorage.setItem('arabocr-ocr-engine', state.engine);
  localStorage.setItem('arabocr-waraqa-variant', state.waraqaVariant);
  localStorage.setItem('arabocr-workers', el.selectWorkers.value);
  localStorage.setItem('arabocr-scale', el.selectOcrScale.value);
  localStorage.setItem('arabocr-enhance', el.chkEnhance.checked ? '1' : '0');
  localStorage.setItem('arabocr-bg-keepalive', el.chkBgKeepalive.checked ? '1' : '0');
  updateEngineUI();
  refreshOfflineModalState();
}

[el.selectEngine, el.selectWaraqaVariant, el.selectWorkers, el.selectOcrScale, el.chkEnhance].forEach((node) => {
  node.addEventListener('change', syncSettingsFromToolbar);
});
[
  el.selectEngineModal,
  el.selectWaraqaVariantModal,
  el.selectWorkersModal,
  el.selectOcrScaleModal,
  el.chkEnhanceModal,
  el.chkBgKeepalive
].forEach((node) => {
  node.addEventListener('change', syncSettingsFromModal);
});

el.btnDownloadWaraqa.addEventListener('click', handleDownloadWaraqa);
el.btnCancelWaraqaDl.addEventListener('click', cancelWaraqaDownload);
el.btnDeleteWaraqa.addEventListener('click', handleDeleteWaraqa);

// Tablet drawer & mobile bottom tab bar
el.btnToggleSidebar.addEventListener('click', () => setTabletDrawerOpen(true));
el.btnCloseSidebar.addEventListener('click', () => setTabletDrawerOpen(false));
el.sidebarBackdrop.addEventListener('click', () => setTabletDrawerOpen(false));

el.mobileTabBar.querySelectorAll('.mobile-tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => setMobileTab(btn.dataset.tab));
});

// Offline & Speed Modal
el.btnOpenOffline.addEventListener('click', openOfflineModal);
el.btnCloseOffline.addEventListener('click', closeOfflineModal);
el.offlineModal.addEventListener('click', (e) => {
  if (e.target === el.offlineModal) closeOfflineModal();
});
el.btnPrecacheTesseract.addEventListener('click', handlePrecacheTesseractArabic);

// PWA Install Prompt
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  state.deferredInstallPrompt = e;
  el.btnInstallPwa.classList.remove('hidden');
  el.btnModalInstallPwa.classList.remove('hidden');
});

async function triggerPwaInstall() {
  if (!state.deferredInstallPrompt) return;
  state.deferredInstallPrompt.prompt();
  const choice = await state.deferredInstallPrompt.userChoice;
  if (choice.outcome === 'accepted') {
    showToast('ArabOCR PDF installed!');
  }
  state.deferredInstallPrompt = null;
  el.btnInstallPwa.classList.add('hidden');
  el.btnModalInstallPwa.classList.add('hidden');
}

el.btnInstallPwa.addEventListener('click', triggerPwaInstall);
el.btnModalInstallPwa.addEventListener('click', triggerPwaInstall);

window.addEventListener('online', () => {
  updateNetworkStatus();
  showToast('Back online');
});
window.addEventListener('offline', () => {
  updateNetworkStatus();
  showToast('Offline mode — cached PDFs & Tesseract Arabic still work');
});

// Drag-and-drop PDF on viewer
['dragenter', 'dragover'].forEach((evt) => {
  el.viewerPane.addEventListener(evt, (e) => {
    e.preventDefault();
    el.viewerPane.classList.add('drag-over');
  });
});

['dragleave', 'drop'].forEach((evt) => {
  el.viewerPane.addEventListener(evt, (e) => {
    e.preventDefault();
    el.viewerPane.classList.remove('drag-over');
  });
});

el.viewerPane.addEventListener('drop', async (e) => {
  if (!e.dataTransfer?.files?.length) return;
  await handleIncomingFiles(e.dataTransfer.files);
});

// Paste image(s) directly from clipboard (Cmd+V / Ctrl+V)
window.addEventListener('paste', async (e) => {
  const activeTag = document.activeElement?.tagName;
  if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;

  const items = Array.from(e.clipboardData?.items || []);
  const pastedImages = [];
  for (const item of items) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const f = item.getAsFile();
      if (f) pastedImages.push(f);
    }
  }
  if (pastedImages.length > 0) {
    e.preventDefault();
    await loadImageFiles(pastedImages);
  }
});

// Viewer navigation & zoom
el.btnPrevPage.addEventListener('click', () => goToPage(state.currentPage - 1));
el.btnNextPage.addEventListener('click', () => goToPage(state.currentPage + 1));
el.inputPageNum.addEventListener('change', () => {
  const num = parseInt(el.inputPageNum.value, 10);
  if (!Number.isNaN(num)) goToPage(num);
});

el.btnZoomIn.addEventListener('click', () => {
  state.zoom = Math.min(3, +(state.zoom + 0.2).toFixed(2));
  renderCurrentPage();
});
el.btnZoomOut.addEventListener('click', () => {
  state.zoom = Math.max(0.4, +(state.zoom - 0.2).toFixed(2));
  renderCurrentPage();
});
el.btnZoomFit.addEventListener('click', fitZoomToWidth);

// Region selection toggles
el.btnToggleSelect.addEventListener('click', () => setSelectMode(!state.selectMode));
el.btnExitSelectMode.addEventListener('click', () => setSelectMode(false));

el.btnFloatingOcr.addEventListener('click', () => {
  if (state.selectionRect) runSelectionOcr(state.selectionRect);
});
el.btnFloatingClear.addEventListener('click', () => {
  state.selectionRect = null;
  clearSelectionBoxUI();
});

// Sidebar page selection controls
el.btnApplyRange.addEventListener('click', () => {
  if (!hasDocument()) return;
  const parsed = parsePageRange(el.inputPageRange.value, state.numPages);
  if (parsed.size === 0) {
    showToast('Enter pages like 1, 3-5');
    return;
  }
  state.selectedPages = parsed;
  updateSelectedPagesUI();
  showToast(`Selected ${parsed.size} page${parsed.size === 1 ? '' : 's'}`);
});

el.inputPageRange.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el.btnApplyRange.click();
});

el.btnSelectAllPages.addEventListener('click', () => {
  state.selectedPages = new Set(Array.from({ length: state.numPages }, (_, i) => i + 1));
  updateSelectedPagesUI();
});
el.btnSelectNonePages.addEventListener('click', () => {
  state.selectedPages.clear();
  updateSelectedPagesUI();
});
el.btnSelectCurrentPage.addEventListener('click', () => {
  state.selectedPages = new Set([state.currentPage]);
  updateSelectedPagesUI();
});

// Top-level OCR mode buttons
el.btnOcrSelection.addEventListener('click', () => {
  if (state.selectionRect && state.selectionRect.page === state.currentPage) {
    runSelectionOcr(state.selectionRect);
  } else {
    setSelectMode(true);
    showToast('Drag a rectangle over the text you want to OCR');
  }
});

el.btnOcrPages.addEventListener('click', () => {
  const pages = state.selectedPages.size > 0 ? [...state.selectedPages] : [state.currentPage];
  const label = pages.length === 1 ? `Page ${pages[0]} OCR` : `Selected Pages (${pages.length})`;
  runPagesOcr(pages, label);
});

el.btnOcrAll.addEventListener('click', () => {
  const all = Array.from({ length: state.numPages }, (_, i) => i + 1);
  const label =
    state.docType === 'images'
      ? all.length === 1
        ? `Full Image (${state.pdfName})`
        : `All Images (${all.length})`
      : `Whole PDF (${all.length} pages)`;
  runPagesOcr(all, label);
});

el.btnCancelOcr.addEventListener('click', cancelActiveOcr);

// Word Editor controls
el.btnToggleRangeMode.addEventListener('click', () => {
  state.rangeSelectMode = !state.rangeSelectMode;
  el.btnToggleRangeMode.classList.toggle('active', state.rangeSelectMode);
  el.btnToggleRangeMode.textContent = state.rangeSelectMode ? 'Range: On' : 'Range: Off';
  if (state.rangeSelectMode) {
    showToast('Range Mode ON — tap start word, then tap end word');
  }
});

el.inputEditWord.addEventListener('input', () => {
  const we = state.wordEditor;
  if (we.selStart < 0 || we.selStart !== we.selEnd) return;
  if (!we.hasPushedInputUndo) {
    pushUndoSnapshot();
    we.hasPushedInputUndo = true;
  }
  we.words[we.selStart].text = el.inputEditWord.value;
  we.words[we.selStart].edited = true;
  syncWordEditorUI();
});

el.inputEditWord.addEventListener('keydown', (e) => {
  const we = state.wordEditor;
  if (e.key === 'Enter' && we.selStart >= 0 && we.selStart < we.words.length - 1) {
    e.preventDefault();
    selectWordIndex(we.selStart + 1, false);
    el.inputEditWord.focus();
    el.inputEditWord.select();
  }
});

el.btnInsertBefore.addEventListener('click', () => insertWordRelative(-1));
el.btnInsertAfter.addEventListener('click', () => insertWordRelative(1));
el.btnTrimBefore.addEventListener('click', trimWordsBefore);
el.btnTrimAfter.addEventListener('click', trimWordsAfter);
el.btnKeepSelected.addEventListener('click', keepOnlySelectedWords);
el.btnDeleteWords.addEventListener('click', deleteSelectedWords);
el.btnUndoWords.addEventListener('click', undoWordEditor);
el.btnRestoreWords.addEventListener('click', restoreAllWords);
el.chkShowBoxes.addEventListener('change', drawCropPreview);

el.btnRerunCrop.addEventListener('click', () => {
  if (state.wordEditor.cropRect) {
    runSelectionOcr(state.wordEditor.cropRect);
  }
});

el.btnBackToPages.addEventListener('click', () => renderMultiPageResults());

el.textareaWordOutput.addEventListener('input', () => {
  el.wordOutputCount.textContent = `${el.textareaWordOutput.value.length} chars`;
});

el.btnCopySelection.addEventListener('click', () => copyToClipboard(el.textareaWordOutput.value));

el.btnSaveSelection.addEventListener('click', () => {
  const base = sanitizeBaseName(state.pdfName);
  const pageTag = state.wordEditor.sourcePage ? `-p${state.wordEditor.sourcePage}` : '';
  const kindTag = state.wordEditor.isCrop ? '-selection' : '-words';
  downloadTextFile(`${base}${pageTag}${kindTag}.txt`, el.textareaWordOutput.value);
});

// Multi-page result view controls
el.pagesViewTabs.querySelectorAll('.pages-tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => setPagesViewMode(btn.dataset.pagesMode));
});

el.selectResultPage.addEventListener('change', () => {
  const p = parseInt(el.selectResultPage.value, 10);
  if (!Number.isNaN(p)) {
    state.activeResultPage = p;
    syncSinglePageResultUI();
    goToPage(p);
  }
});

el.btnResultPrev.addEventListener('click', () => {
  const entries = getCompletedEntries();
  const idx = entries.findIndex((e) => e.page === state.activeResultPage);
  if (idx > 0) {
    const target = entries[idx - 1].page;
    state.activeResultPage = target;
    syncSinglePageResultUI();
    goToPage(target);
  }
});

el.btnResultNext.addEventListener('click', () => {
  const entries = getCompletedEntries();
  const idx = entries.findIndex((e) => e.page === state.activeResultPage);
  if (idx >= 0 && idx < entries.length - 1) {
    const target = entries[idx + 1].page;
    state.activeResultPage = target;
    syncSinglePageResultUI();
    goToPage(target);
  }
});

el.textareaSinglePage.addEventListener('input', () => {
  const p = state.activeResultPage;
  if (!p || !state.pageResults.has(p)) return;
  const entry = state.pageResults.get(p);
  entry.text = el.textareaSinglePage.value;
  entry.words = textToWords(entry.text);
  updateCombinedTextarea(getCompletedEntries());
});

el.btnSingleEditWords.addEventListener('click', () => {
  const entry = state.pageResults.get(state.activeResultPage);
  if (entry) openPageEntryInWordEditor(entry);
});

el.btnSingleCopy.addEventListener('click', () => {
  const entry = state.pageResults.get(state.activeResultPage);
  copyToClipboard(entry?.text || '');
});

el.inputPagesSearch.addEventListener('input', () => {
  state.pagesSearchQuery = el.inputPagesSearch.value;
  renderCollapsiblePagesList(getCompletedEntries());
});

el.chkHideEmptyPages.addEventListener('change', () => {
  state.hideEmptyPages = el.chkHideEmptyPages.checked;
  renderCollapsiblePagesList(getCompletedEntries());
});

el.btnCopyAll.addEventListener('click', () => copyToClipboard(getCombinedPagesText()));

el.btnSaveAll.addEventListener('click', () => {
  const base = sanitizeBaseName(state.pdfName);
  downloadTextFile(`${base}-ocr.txt`, getCombinedPagesText());
});

// ---------- Side-by-Side 2-Tool OCR Diff Comparator ----------
const COMPARE_TOOL_LABELS = {
  'waraqa:v1': 'Waraqa v1 FP16 (Best)',
  'waraqa:v1-int8': 'Waraqa v1 INT8 (Compact)',
  'tesseract:ara': 'Tesseract.js (Arabic)',
  'tesseract:ara+eng': 'Tesseract.js (Arabic + English)'
};

const ARABIC_DIACRITICS_RE = /[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06dc\u06df-\u06e8\u06ea-\u06ed\u0640]/g;

function normalizeCompareToken(tok, ignoreTashkeel) {
  let s = (tok || '').normalize('NFC');
  if (ignoreTashkeel) {
    s = s.replace(ARABIC_DIACRITICS_RE, '');
  }
  return s;
}

function tokenizeForDiff(text) {
  const tokens = [];
  const lines = (text || '').trim().split(/\r?\n/);
  lines.forEach((line, li) => {
    const words = line.trim().split(/\s+/).filter(Boolean);
    for (const w of words) {
      tokens.push({ kind: 'word', text: w });
    }
    if (li < lines.length - 1) {
      tokens.push({ kind: 'nl', text: '\n' });
    }
  });
  return tokens;
}

/**
 * Exact LCS word-level diff (with automatic line-aligned fallback for very large pages).
 * Returns ops: { type: 'equal' | 'delete' | 'insert' | 'replace', a: Token[], b: Token[] }
 * plus matchedWordCount and totalWordsA/B for similarity %.
 */
function computeWordDiff(textA, textB, ignoreTashkeel = false) {
  const rawA = tokenizeForDiff(textA);
  const rawB = tokenizeForDiff(textB);
  const wordsA = rawA.filter((t) => t.kind === 'word');
  const wordsB = rawB.filter((t) => t.kind === 'word');

  const keyOf = (tok) => (tok.kind === 'nl' ? '\n' : normalizeCompareToken(tok.text, ignoreTashkeel));

  const diffTokenSlices = (arrA, arrB) => {
    const m = arrA.length;
    const n = arrB.length;
    const keysA = arrA.map(keyOf);
    const keysB = arrB.map(keyOf);

    // Build LCS DP table (Uint32Array flattened for speed & tiny RAM)
    const stride = n + 1;
    const dp = new Uint32Array((m + 1) * stride);
    for (let i = m - 1; i >= 0; i--) {
      const row = i * stride;
      const nextRow = (i + 1) * stride;
      const ka = keysA[i];
      for (let j = n - 1; j >= 0; j--) {
        if (ka === keysB[j]) {
          dp[row + j] = dp[nextRow + j + 1] + 1;
        } else {
          const down = dp[nextRow + j];
          const right = dp[row + j + 1];
          dp[row + j] = down >= right ? down : right;
        }
      }
    }

    // Backtrack into raw operations
    const ops = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (keysA[i] === keysB[j]) {
        ops.push({ type: 'equal', a: arrA[i], b: arrB[j] });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
        ops.push({ type: 'delete', a: arrA[i] });
        i++;
      } else {
        ops.push({ type: 'insert', b: arrB[j] });
        j++;
      }
    }
    while (i < m) ops.push({ type: 'delete', a: arrA[i++] });
    while (j < n) ops.push({ type: 'insert', b: arrB[j++] });
    return ops;
  };

  let flatOps;
  if (rawA.length * rawB.length <= 1_200_000) {
    flatOps = diffTokenSlices(rawA, rawB);
  } else {
    // Huge page fallback: diff line-by-line then word-diff each mismatched chunk
    const linesA = (textA || '').trim().split(/\r?\n/);
    const linesB = (textB || '').trim().split(/\r?\n/);
    const maxL = Math.max(linesA.length, linesB.length);
    flatOps = [];
    for (let l = 0; l < maxL; l++) {
      const ta = tokenizeForDiff(linesA[l] || '');
      const tb = tokenizeForDiff(linesB[l] || '');
      flatOps.push(...diffTokenSlices(ta, tb));
      if (l < maxL - 1) {
        flatOps.push({ type: 'equal', a: { kind: 'nl', text: '\n' }, b: { kind: 'nl', text: '\n' } });
      }
    }
  }

  // Group contiguous equal / delete / insert runs, and pair adjacent delete+insert into 'replace'
  const grouped = [];
  let idx = 0;
  let matchedWords = 0;
  let diffChunks = 0;

  while (idx < flatOps.length) {
    if (flatOps[idx].type === 'equal') {
      const a = [];
      const b = [];
      while (idx < flatOps.length && flatOps[idx].type === 'equal') {
        if (flatOps[idx].a.kind === 'word') matchedWords++;
        a.push(flatOps[idx].a);
        b.push(flatOps[idx].b);
        idx++;
      }
      grouped.push({ type: 'equal', a, b });
    } else {
      const dels = [];
      const ins = [];
      while (idx < flatOps.length && flatOps[idx].type !== 'equal') {
        if (flatOps[idx].type === 'delete') dels.push(flatOps[idx].a);
        else ins.push(flatOps[idx].b);
        idx++;
      }
      const hasDelWord = dels.some((t) => t.kind === 'word');
      const hasInsWord = ins.some((t) => t.kind === 'word');
      if (hasDelWord || hasInsWord) diffChunks++;

      if (hasDelWord && hasInsWord) {
        grouped.push({ type: 'replace', a: dels, b: ins });
      } else if (dels.length > 0 && ins.length === 0) {
        grouped.push({ type: 'delete', a: dels, b: [] });
      } else if (ins.length > 0 && dels.length === 0) {
        grouped.push({ type: 'insert', a: [], b: ins });
      } else {
        grouped.push({ type: 'equal', a: dels, b: ins });
      }
    }
  }

  const totalWords = wordsA.length + wordsB.length;
  const similarity = totalWords === 0 ? 100 : Math.round((2 * matchedWords * 100) / totalWords);

  return {
    chunks: grouped,
    similarity,
    diffChunks,
    wordsA: wordsA.length,
    wordsB: wordsB.length
  };
}

function renderDiffTokensToContainer(container, chunks, side) {
  container.innerHTML = '';
  const frag = document.createDocumentFragment();

  const appendTokens = (tokens, spanClass) => {
    let buf = [];
    const flushBuf = () => {
      if (!buf.length) return;
      const joined = buf.join(' ');
      if (spanClass) {
        const span = document.createElement('span');
        span.className = spanClass;
        span.textContent = joined;
        frag.appendChild(span);
      } else {
        frag.appendChild(document.createTextNode(joined));
      }
      frag.appendChild(document.createTextNode(' '));
      buf = [];
    };

    for (const tok of tokens) {
      if (tok.kind === 'nl') {
        flushBuf();
        frag.appendChild(document.createTextNode('\n'));
      } else {
        buf.push(tok.text);
      }
    }
    flushBuf();
  };

  for (const chunk of chunks) {
    const tokens = side === 'a' ? chunk.a : chunk.b;
    if (!tokens.length) continue;

    if (chunk.type === 'equal') {
      appendTokens(tokens, null);
    } else if (chunk.type === 'replace') {
      appendTokens(tokens, side === 'a' ? 'diff-rep-a' : 'diff-rep-b');
    } else if (chunk.type === 'delete' && side === 'a') {
      appendTokens(tokens, 'diff-del');
    } else if (chunk.type === 'insert' && side === 'b') {
      appendTokens(tokens, 'diff-ins');
    }
  }

  container.appendChild(frag);
}

function openCompareModal() {
  if (!hasDocument()) {
    showToast('Open a PDF or image first');
    return;
  }
  const hasCropOnPage = Boolean(state.selectionRect && state.selectionRect.page === state.currentPage);
  const selOpt = el.selectCompareTarget.querySelector('option[value="selection"]');
  if (selOpt) {
    selOpt.disabled = !hasCropOnPage;
    selOpt.textContent = hasCropOnPage
      ? `Selected Area on Page ${state.currentPage}`
      : 'Selected Area (draw a crop first)';
  }
  el.selectCompareTarget.value = hasCropOnPage ? 'selection' : 'page';
  el.compareModalSubtitle.textContent = hasCropOnPage
    ? `Comparing on Page ${state.currentPage} (switch between Current Page or your Selected Area).`
    : `Comparing on Page ${state.currentPage} of "${state.pdfName}".`;

  el.compareModal.classList.remove('hidden');
}

function closeCompareModal() {
  if (state.compare.running) {
    cancelCompareRun();
  }
  el.compareModal.classList.add('hidden');
}

function updateCompareProgress(text, pct) {
  el.compareStatusText.textContent = text;
  el.compareProgressBar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
}

async function runSingleToolForCompare(toolId, canvas, { isCrop, basePct, spanPct }) {
  const [engine, param] = toolId.split(':');
  const label = COMPARE_TOOL_LABELS[toolId] || toolId;
  const started = performance.now();

  if (engine === 'waraqa') {
    const variant = param || 'v1';
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);

    const workers = await ensureWaraqaPool(variant, 1, (stage, pct) => {
      updateCompareProgress(`${label}: ${stage}`, basePct + (pct / 100) * (spanPct * 0.4));
    });
    if (state.compare.cancelled || !workers.length) return null;

    const res = await workers[0].recognizeRgba({
      rgbaBuffer: imgData.data.buffer,
      width: canvas.width,
      height: canvas.height,
      variant,
      includeBoxes: isCrop,
      onProgress: (stage, frac) => {
        updateCompareProgress(
          `${label}: ${stage}`,
          basePct + spanPct * (0.4 + frac * 0.6)
        );
      }
    });
    if (state.compare.cancelled) return null;

    const words = (res.words || []).map((w) => ({
      id: uid(),
      text: w.text,
      originalText: w.text,
      confidence: typeof w.confidence === 'number' ? w.confidence : 100,
      bbox: w.bbox ? { ...w.bbox } : null,
      lineIndex: w.lineIndex,
      edited: false
    }));

    return {
      toolId,
      label,
      text: (res.text || '').trim(),
      words,
      hasWordBoxes: isCrop && words.some((w) => !!w.bbox),
      elapsedSec: (performance.now() - started) / 1000
    };
  }

  // Tesseract.js
  const lang = param || 'ara';
  singleRunLogger = (m) => {
    if (!state.compare.running) return;
    const frac = typeof m.progress === 'number' ? m.progress : 0;
    updateCompareProgress(
      `${label}: ${formatTesseractStatus(m.status)} (${Math.round(frac * 100)}%)`,
      basePct + frac * spanPct
    );
  };

  const workers = await ensureWorkerPool(lang, 1, (stage, pct) => {
    updateCompareProgress(`${label}: ${stage}`, basePct + (pct / 100) * (spanPct * 0.3));
  });
  if (state.compare.cancelled || !workers.length) return null;

  const ret = isCrop
    ? await workers[0].recognize(canvas, {}, { blocks: true })
    : await workers[0].recognize(canvas);
  singleRunLogger = null;
  if (state.compare.cancelled) return null;

  const words = isCrop ? extractWordsFromTesseract(ret.data) : textToWords(ret.data?.text || '');
  const text = (isCrop ? wordsToText(words) : (ret.data?.text || '')).trim();

  return {
    toolId,
    label,
    text,
    words,
    hasWordBoxes: isCrop && words.some((w) => !!w.bbox),
    elapsedSec: (performance.now() - started) / 1000
  };
}

function renderCompareDiffUI() {
  const { resultA, resultB, rawMode } = state.compare;
  if (!resultA || !resultB) return;

  const ignoreTashkeel = el.chkCompareIgnoreTashkeel.checked;
  const diff = computeWordDiff(resultA.text, resultB.text, ignoreTashkeel);

  el.compareSimilarityBadge.textContent = `${diff.similarity}% word match`;
  el.compareDiffCountBadge.textContent = `${diff.diffChunks} difference${diff.diffChunks === 1 ? '' : 's'}`;

  el.compareLabelA.textContent = resultA.label;
  el.compareMetaA.textContent = `${resultA.elapsedSec.toFixed(2)}s · ${diff.wordsA} words · ${resultA.text.length} chars`;
  el.compareLabelB.textContent = resultB.label;
  el.compareMetaB.textContent = `${resultB.elapsedSec.toFixed(2)}s · ${diff.wordsB} words · ${resultB.text.length} chars`;

  renderDiffTokensToContainer(el.compareDiffA, diff.chunks, 'a');
  renderDiffTokensToContainer(el.compareDiffB, diff.chunks, 'b');

  el.compareRawA.value = resultA.text;
  el.compareRawB.value = resultB.text;

  el.compareDiffA.classList.toggle('hidden', rawMode);
  el.compareDiffB.classList.toggle('hidden', rawMode);
  el.compareRawA.classList.toggle('hidden', !rawMode);
  el.compareRawB.classList.toggle('hidden', !rawMode);
  el.btnCompareToggleRaw.textContent = rawMode ? 'Word Diff' : 'Raw Text';

  el.compareEmptyState.classList.add('hidden');
  el.compareOptionsBar.classList.remove('hidden');
  el.comparePanes.classList.remove('hidden');
}

async function runSideBySideCompare() {
  if (!hasDocument() || state.isOcrRunning || state.compare.running) return;

  const toolA = el.selectCompareA.value;
  const toolB = el.selectCompareB.value;
  const target = el.selectCompareTarget.value;
  const isCrop = target === 'selection' && Boolean(state.selectionRect && state.selectionRect.page === state.currentPage);
  const cropRect = isCrop ? { ...state.selectionRect } : null;

  state.compare.running = true;
  state.compare.cancelled = false;
  state.compare.sourcePage = state.currentPage;
  state.compare.isCrop = isCrop;
  state.compare.cropRect = cropRect;

  el.btnRunCompare.disabled = true;
  el.btnCancelCompare.classList.remove('hidden');
  el.compareProgressBox.classList.remove('hidden');

  await acquireBackgroundKeepAlive();

  try {
    updateCompareProgress('Rendering page for comparison...', 4);
    const scale = isCrop
      ? Math.max(2.5, parseFloat(el.selectOcrScale.value) || 2)
      : parseFloat(el.selectOcrScale.value) || 2;
    const canvas = await renderPageForOcr(state.currentPage, {
      cropRect,
      returnDomCanvas: true,
      scaleOverride: scale
    });
    if (state.compare.cancelled) return;
    state.compare.previewCanvas = canvas;

    const resA = await runSingleToolForCompare(toolA, canvas, {
      isCrop,
      basePct: 6,
      spanPct: 45
    });
    if (state.compare.cancelled || !resA) return;

    const resB = await runSingleToolForCompare(toolB, canvas, {
      isCrop,
      basePct: 52,
      spanPct: 46
    });
    if (state.compare.cancelled || !resB) return;

    state.compare.resultA = resA;
    state.compare.resultB = resB;
    updateCompareProgress('Comparison complete!', 100);
    renderCompareDiffUI();
    showToast(`Compared ${resA.label} vs ${resB.label}`);
  } catch (err) {
    if (!state.compare.cancelled) {
      console.error('Comparison OCR failed:', err);
      showToast(`Comparison failed: ${err.message || 'check console'}`);
    } else {
      showToast('Comparison cancelled');
    }
  } finally {
    state.compare.running = false;
    singleRunLogger = null;
    el.btnRunCompare.disabled = false;
    el.btnCancelCompare.classList.add('hidden');
    el.compareProgressBox.classList.add('hidden');
    await releaseBackgroundKeepAlive();
    refreshOfflineModalState();
  }
}

async function cancelCompareRun() {
  if (!state.compare.running) return;
  state.compare.cancelled = true;
  cancelWaraqaDownload();
  await Promise.all([terminateWorkerPool(), terminateWaraqaPool()]);
}

function openCompareResultInWordEditor(side) {
  const res = side === 'a' ? state.compare.resultA : state.compare.resultB;
  if (!res) return;
  closeCompareModal();
  if (isMobileViewport()) setMobileTab('ocr');
  openWordEditor({
    sourceLabel: `Page ${state.compare.sourcePage} · ${res.label}`,
    sourcePage: state.compare.sourcePage,
    isCrop: state.compare.isCrop,
    hasWordBoxes: res.hasWordBoxes,
    cropRect: state.compare.cropRect,
    cropCanvas: state.compare.previewCanvas,
    words: res.words
  });
}

// Synchronized vertical scroll between Diff Pane A and Diff Pane B
let syncingCompareScroll = false;
function bindSyncScroll(src, dst) {
  src.addEventListener('scroll', () => {
    if (syncingCompareScroll) return;
    syncingCompareScroll = true;
    const maxSrc = src.scrollHeight - src.clientHeight;
    const maxDst = dst.scrollHeight - dst.clientHeight;
    if (maxSrc > 0 && maxDst > 0) {
      dst.scrollTop = (src.scrollTop / maxSrc) * maxDst;
    }
    requestAnimationFrame(() => {
      syncingCompareScroll = false;
    });
  });
}
bindSyncScroll(el.compareDiffA, el.compareDiffB);
bindSyncScroll(el.compareDiffB, el.compareDiffA);

el.btnOpenCompare.addEventListener('click', openCompareModal);
el.btnCloseCompare.addEventListener('click', closeCompareModal);
el.compareModal.addEventListener('click', (e) => {
  if (e.target === el.compareModal) closeCompareModal();
});
el.btnRunCompare.addEventListener('click', runSideBySideCompare);
el.btnCancelCompare.addEventListener('click', cancelCompareRun);

el.chkCompareIgnoreTashkeel.addEventListener('change', renderCompareDiffUI);
el.btnCompareToggleRaw.addEventListener('click', () => {
  state.compare.rawMode = !state.compare.rawMode;
  renderCompareDiffUI();
});

el.btnCompareEditA.addEventListener('click', () => openCompareResultInWordEditor('a'));
el.btnCompareEditB.addEventListener('click', () => openCompareResultInWordEditor('b'));
el.btnCompareCopyA.addEventListener('click', () => copyToClipboard(state.compare.resultA?.text || ''));
el.btnCompareCopyB.addEventListener('click', () => copyToClipboard(state.compare.resultB?.text || ''));
el.btnCompareSaveA.addEventListener('click', () => {
  if (!state.compare.resultA) return;
  const base = sanitizeBaseName(state.pdfName);
  const tag = state.compare.resultA.toolId.replace(/[:+]/g, '-');
  downloadTextFile(`${base}-p${state.compare.sourcePage}-${tag}.txt`, state.compare.resultA.text);
});
el.btnCompareSaveB.addEventListener('click', () => {
  if (!state.compare.resultB) return;
  const base = sanitizeBaseName(state.pdfName);
  const tag = state.compare.resultB.toolId.replace(/[:+]/g, '-');
  downloadTextFile(`${base}-p${state.compare.sourcePage}-${tag}.txt`, state.compare.resultB.text);
});

// ---------- Shamela (.htm) Book Export ----------
let shamelaSourcePages = [];
let shamelaTotalPageCount = 0;
let shamelaGeneratedHtml = '';
let shamelaPreviewTimer = null;

function defaultBookTitleFromFileName(name) {
  return (name || 'كتاب')
    .replace(/\.(pdf|png|jpe?g|webp|gif|bmp|avif)$/i, '')
    .replace(/[_]+/g, ' ')
    .trim();
}

function getCurrentShamelaHtml() {
  const engineNote =
    state.engine === 'waraqa'
      ? state.waraqaVariant === 'v1'
        ? 'Waraqa v1 OCR'
        : 'Waraqa v1 (INT8) OCR'
      : `Tesseract.js (${el.selectLang.value}) OCR`;

  return buildShamelaHtml(shamelaSourcePages, {
    title: el.inputShamelaTitle.value.trim() || defaultBookTitleFromFileName(state.pdfName),
    author: el.inputShamelaAuthor.value.trim(),
    category: el.inputShamelaCategory.value.trim(),
    publisher: el.inputShamelaPublisher.value.trim(),
    edition: el.inputShamelaEdition.value.trim(),
    engineNote,
    totalPageCount: shamelaTotalPageCount || shamelaSourcePages.length,
    includeInfoCard: el.chkShamelaInfocard.checked,
    reflowParagraphs: el.chkShamelaReflow.checked,
    filterJunk: el.chkShamelaJunk.checked,
    highlightHeadings: el.chkShamelaHeadings.checked,
    pageNumberMode: el.selectShamelaPagenums.value
  });
}

function refreshShamelaPreview(immediate = false) {
  const run = () => {
    const { html, pageCount } = getCurrentShamelaHtml();
    shamelaGeneratedHtml = html;
    el.shamelaPreviewMeta.textContent = `${pageCount} formatted page${pageCount === 1 ? '' : 's'}`;
    el.shamelaPreviewFrame.srcdoc = html;
  };
  clearTimeout(shamelaPreviewTimer);
  if (immediate) run();
  else shamelaPreviewTimer = setTimeout(run, 180);
}

function openShamelaExportModal(source = 'pages') {
  let pages = [];
  let totalCount = 0;
  if (source === 'selection') {
    const txt = (el.textareaWordOutput.value || '').trim();
    if (!txt) {
      showToast('No text to export yet');
      return;
    }
    pages = [{ page: state.wordEditor.sourcePage || state.currentPage || 1, text: txt }];
    totalCount = 1;
  } else {
    totalCount = lastMultiPageNumbers.length;
    pages = lastMultiPageNumbers
      .map((p) => state.pageResults.get(p))
      .filter((e) => e && (e.text || '').trim())
      .map((e) => ({ page: e.page, text: e.text }));
    if (!pages.length) {
      showToast('Run OCR on one or more pages first');
      return;
    }
  }

  shamelaSourcePages = pages;
  shamelaTotalPageCount = totalCount;

  // Pre-fill title from filename if user hasn't customized it for this document
  const suggestedTitle = defaultBookTitleFromFileName(state.pdfName);
  if (!el.inputShamelaTitle.value.trim() || el.inputShamelaTitle.dataset.docName !== state.pdfName) {
    el.inputShamelaTitle.value = suggestedTitle;
    el.inputShamelaTitle.dataset.docName = state.pdfName;
  }

  el.shamelaModal.classList.remove('hidden');
  refreshShamelaPreview(true);
}

function closeShamelaExportModal() {
  el.shamelaModal.classList.add('hidden');
}

function downloadShamelaHtm() {
  const { html } = getCurrentShamelaHtml();
  shamelaGeneratedHtml = html;
  const rawTitle = el.inputShamelaTitle.value.trim() || sanitizeBaseName(state.pdfName) || 'book';
  const safeName = rawTitle.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'book';
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName}.htm`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast(`Saved ${safeName}.htm (Shamela format)`);
}

function openShamelaInNewTab() {
  const { html } = getCurrentShamelaHtml();
  shamelaGeneratedHtml = html;
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

el.btnExportShamela.addEventListener('click', () => openShamelaExportModal('pages'));
el.btnExportShamelaSelection.addEventListener('click', () => openShamelaExportModal('selection'));
el.btnCloseShamela.addEventListener('click', closeShamelaExportModal);
el.shamelaModal.addEventListener('click', (e) => {
  if (e.target === el.shamelaModal) closeShamelaExportModal();
});

[
  el.inputShamelaTitle,
  el.inputShamelaAuthor,
  el.inputShamelaCategory,
  el.inputShamelaPublisher,
  el.inputShamelaEdition
].forEach((inp) => inp.addEventListener('input', () => refreshShamelaPreview(false)));

[
  el.selectShamelaPagenums,
  el.chkShamelaReflow,
  el.chkShamelaJunk,
  el.chkShamelaHeadings,
  el.chkShamelaInfocard
].forEach((ctrl) => ctrl.addEventListener('change', () => refreshShamelaPreview(true)));

el.btnShamelaDownload.addEventListener('click', downloadShamelaHtm);
el.btnShamelaOpenTab.addEventListener('click', openShamelaInNewTab);
el.btnShamelaCopyHtml.addEventListener('click', () => {
  const { html } = getCurrentShamelaHtml();
  copyToClipboard(html);
});

// ---------- Tutorial & Guide Modal ----------
const tutorialNavPills = Array.from(document.querySelectorAll('.tutorial-nav-pill'));

function setActiveTutorialPill(targetId) {
  for (const pill of tutorialNavPills) {
    pill.classList.toggle('active', pill.dataset.tutorialTarget === targetId);
  }
}

function openTutorialModal(sectionId = 'tut-quickstart') {
  el.tutorialModal.classList.remove('hidden');
  setActiveTutorialPill(sectionId);
  if (el.tutorialBody) {
    if (sectionId === 'tut-quickstart') {
      el.tutorialBody.scrollTop = 0;
    } else {
      const target = document.getElementById(sectionId);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
}

function closeTutorialModal() {
  el.tutorialModal.classList.add('hidden');
}

el.btnOpenTutorial.addEventListener('click', () => openTutorialModal());
el.btnOpenTutorialEmpty.addEventListener('click', () => openTutorialModal());
el.btnCloseTutorial.addEventListener('click', closeTutorialModal);
el.btnTutorialDone.addEventListener('click', closeTutorialModal);
el.tutorialModal.addEventListener('click', (e) => {
  if (e.target === el.tutorialModal) closeTutorialModal();
});
el.btnTutorialTrySample.addEventListener('click', () => {
  closeTutorialModal();
  handleLoadSamplePdf();
});

tutorialNavPills.forEach((pill) => {
  pill.addEventListener('click', () => {
    const id = pill.dataset.tutorialTarget;
    setActiveTutorialPill(id);
    const section = document.getElementById(id);
    if (section) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
});

if (el.tutorialBody) {
  el.tutorialBody.addEventListener('scroll', () => {
    const sections = Array.from(el.tutorialBody.querySelectorAll('.tut-section'));
    const bodyTop = el.tutorialBody.getBoundingClientRect().top;
    let activeId = sections[0]?.id || 'tut-quickstart';
    for (const sec of sections) {
      if (sec.getBoundingClientRect().top - bodyTop <= 72) {
        activeId = sec.id;
      }
    }
    setActiveTutorialPill(activeId);
  }, { passive: true });
}

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!el.tutorialModal.classList.contains('hidden')) {
      closeTutorialModal();
    } else if (!el.shamelaModal.classList.contains('hidden')) {
      closeShamelaExportModal();
    } else if (!el.compareModal.classList.contains('hidden')) {
      closeCompareModal();
    } else if (!el.offlineModal.classList.contains('hidden')) {
      closeOfflineModal();
    } else if (state.selectMode) {
      setSelectMode(false);
    }
  }
});

// ---------- Boot ----------
async function init() {
  // Clean up any leftover Falcon-OCR cache/metadata from earlier builds
  try {
    localStorage.removeItem('arabocr-falcon-model-meta-v1');
    localStorage.removeItem('arabocr-engine');
    localStorage.removeItem('arabocr-falcon-backend');
    localStorage.removeItem('arabocr-falcon-maxdim');
    localStorage.removeItem('arabocr-falcon-maxtokens');
    if (typeof caches !== 'undefined') {
      caches.delete('arabocr-models-v1').catch(() => {});
    }
  } catch {
    // ignore
  }

  // Restore user preferences
  const savedEngine = localStorage.getItem('arabocr-ocr-engine');
  if (savedEngine === 'waraqa' || savedEngine === 'tesseract') {
    state.engine = savedEngine;
  }
  const savedVariant = localStorage.getItem('arabocr-waraqa-variant');
  if (savedVariant === 'v1-int8' || savedVariant === 'v1') {
    state.waraqaVariant = savedVariant;
  }
  const savedWorkers = localStorage.getItem('arabocr-workers');
  if (savedWorkers) {
    el.selectWorkers.value = savedWorkers;
    el.selectWorkersModal.value = savedWorkers;
  }
  const savedScale = localStorage.getItem('arabocr-scale');
  if (savedScale) {
    el.selectOcrScale.value = savedScale;
    el.selectOcrScaleModal.value = savedScale;
  }
  const savedEnhance = localStorage.getItem('arabocr-enhance');
  if (savedEnhance === '1') {
    el.chkEnhance.checked = true;
    el.chkEnhanceModal.checked = true;
  }
  const savedKeepAlive = localStorage.getItem('arabocr-bg-keepalive');
  if (savedKeepAlive === '0') {
    el.chkBgKeepalive.checked = false;
  }

  updateNetworkStatus();
  registerServiceWorker();
  await refreshOfflineModalState();
}

init();
