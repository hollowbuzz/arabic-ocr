import * as pdfjsLib from 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
import { buildSampleArabicPdf } from './pdf-sample.js';
import {
  FALCON_PRESETS,
  detectWebGpuSupport,
  getStorageSummary,
  getCachedFalconInfo,
  downloadFalconModel,
  cancelFalconDownload,
  importLocalFalconFiles,
  deleteCachedFalconModel,
  runFalconOcrOnCanvas
} from './falcon-ocr.js';

pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';

// ---------- Application State ----------
const state = {
  pdfDoc: null,
  pdfName: '',
  currentPage: 1,
  numPages: 0,
  zoom: 1.1,
  renderTask: null,
  pageViewportSize: { width: 0, height: 0 },

  // Engine & offline model state
  engine: 'tesseract', // 'tesseract' | 'falcon'
  falconCached: false,
  falconDownloading: false,
  deferredInstallPrompt: null,
  swReady: false,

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

  // Tesseract worker
  worker: null,
  workerLang: null,
  isOcrRunning: false,
  cancelRequested: false,

  // OCR results: Map<pageNum, { page, text, words, imageCanvas, engine }>
  pageResults: new Map(),
  activeResultMode: null, // 'selection' | 'pages' | 'single-page-words'
  combinedView: false,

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
  btnOpenModelsEmpty: document.getElementById('btn-open-models-empty'),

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
  tesseractQuickSettings: document.getElementById('tesseract-quick-settings'),
  falconQuickSettings: document.getElementById('falcon-quick-settings'),
  selectLang: document.getElementById('select-lang'),
  selectOcrScale: document.getElementById('select-ocr-scale'),
  chkEnhance: document.getElementById('chk-enhance'),
  selectFalconCategory: document.getElementById('select-falcon-category'),

  btnOpenModels: document.getElementById('btn-open-models'),
  modelsStatusDot: document.getElementById('models-status-dot'),
  btnInstallPwa: document.getElementById('btn-install-pwa'),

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
  falconMissingBanner: document.getElementById('falcon-missing-banner'),
  btnBannerDownloadFalcon: document.getElementById('btn-banner-download-falcon'),

  ocrProgressBox: document.getElementById('ocr-progress-box'),
  ocrStatusText: document.getElementById('ocr-status-text'),
  ocrProgressBar: document.getElementById('ocr-progress-bar'),
  ocrLivePreview: document.getElementById('ocr-live-preview'),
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

  pagesResultView: document.getElementById('pages-result-view'),
  pagesResultTitle: document.getElementById('pages-result-title'),
  pagesResultMeta: document.getElementById('pages-result-meta'),
  btnToggleCombined: document.getElementById('btn-toggle-combined'),
  btnCopyAll: document.getElementById('btn-copy-all'),
  btnSaveAll: document.getElementById('btn-save-all'),
  pagesCardsContainer: document.getElementById('pages-cards-container'),
  pagesCombinedContainer: document.getElementById('pages-combined-container'),
  textareaCombinedOutput: document.getElementById('textarea-combined-output'),

  // Mobile bottom tabs
  mobileTabBar: document.getElementById('mobile-tab-bar'),
  mobilePagesPill: document.getElementById('mobile-pages-pill'),
  mobileOcrPill: document.getElementById('mobile-ocr-pill'),

  // Models & Offline modal
  modelsModal: document.getElementById('models-modal'),
  btnCloseModels: document.getElementById('btn-close-models'),
  pwaStatusText: document.getElementById('pwa-status-text'),
  networkBadge: document.getElementById('network-badge'),
  storageUsageText: document.getElementById('storage-usage-text'),
  webgpuStatusText: document.getElementById('webgpu-status-text'),
  btnModalInstallPwa: document.getElementById('btn-modal-install-pwa'),
  btnPrecacheTesseract: document.getElementById('btn-precache-tesseract'),
  iosPwaHint: document.getElementById('ios-pwa-hint'),

  falconCacheBadge: document.getElementById('falcon-cache-badge'),
  falconDownloadProgress: document.getElementById('falcon-download-progress'),
  falconDlStatus: document.getElementById('falcon-dl-status'),
  falconDlBar: document.getElementById('falcon-dl-bar'),
  btnCancelFalconDl: document.getElementById('btn-cancel-falcon-dl'),
  btnDownloadFalcon: document.getElementById('btn-download-falcon'),
  btnUseFalcon: document.getElementById('btn-use-falcon'),
  btnDeleteFalcon: document.getElementById('btn-delete-falcon'),
  selectFalconBackend: document.getElementById('select-falcon-backend'),
  selectFalconMaxDim: document.getElementById('select-falcon-maxdim'),
  selectFalconMaxTokens: document.getElementById('select-falcon-maxtokens'),

  inputCustomRepo: document.getElementById('input-custom-repo'),
  inputCustomOnnxFile: document.getElementById('input-custom-onnx-file'),
  btnDownloadCustomFalcon: document.getElementById('btn-download-custom-falcon'),
  inputLocalOnnx: document.getElementById('input-local-onnx'),
  inputLocalConfig: document.getElementById('input-local-config'),
  inputLocalTokenizer: document.getElementById('input-local-tokenizer'),
  btnImportLocalFalcon: document.getElementById('btn-import-local-falcon'),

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
  return (name || 'document').replace(/\.pdf$/i, '').replace(/[^\w\u0600-\u06FF-]+/g, '_');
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
  if (tab === 'viewer' && state.pdfDoc && state.pageViewportSize.width === 0) {
    fitZoomToWidth();
  }
}

function setTabletDrawerOpen(open) {
  el.sidebar.classList.toggle('drawer-open', open);
  el.sidebarBackdrop.classList.toggle('hidden', !open);
}

// ---------- PWA Service Worker & Offline Models ----------
async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) {
    el.pwaStatusText.textContent = 'Service Workers not supported in this browser.';
    return;
  }
  try {
    const reg = await navigator.serviceWorker.register('./sw.js');
    state.swReady = true;
    el.pwaStatusText.textContent = reg.active
      ? 'Offline PWA active — app shell & cached OCR runtimes work without internet.'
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
  el.modelsStatusDot.classList.remove('ready', 'offline');
  if (!navigator.onLine) {
    el.modelsStatusDot.classList.add('offline');
  } else if (state.falconCached || state.swReady) {
    el.modelsStatusDot.classList.add('ready');
  }
}

async function refreshModelsModalState() {
  updateNetworkStatus();

  const [falconInfo, storage, webgpu] = await Promise.all([
    getCachedFalconInfo(),
    getStorageSummary(),
    detectWebGpuSupport()
  ]);

  state.falconCached = falconInfo.cached;
  updateFalconEngineUI();
  updateTopStatusDot();

  const persistTag = storage.persisted ? ' · Persistent' : '';
  el.storageUsageText.textContent = `Browser Storage: ${storage.usageMb} MB used` +
    (storage.quotaMb ? ` / ${storage.quotaMb} MB quota` : '') + persistTag;
  el.webgpuStatusText.textContent = webgpu.reason;

  if (falconInfo.cached) {
    const sizeMb = falconInfo.sizeBytes ? `${Math.round(falconInfo.sizeBytes / (1024 * 1024))} MB` : 'Cached';
    el.falconCacheBadge.textContent = `Downloaded Offline · ${sizeMb}`;
    el.falconCacheBadge.classList.add('success');
    el.btnDownloadFalcon.textContent = 'Re-download Falcon-OCR INT8';
    el.btnUseFalcon.classList.remove('hidden');
    el.btnDeleteFalcon.classList.remove('hidden');
  } else {
    el.falconCacheBadge.textContent = 'Not Downloaded';
    el.falconCacheBadge.classList.remove('success');
    el.btnDownloadFalcon.textContent = 'Download Falcon-OCR INT8 (~434 MB)';
    el.btnUseFalcon.classList.add('hidden');
    el.btnDeleteFalcon.classList.add('hidden');
  }

  const standalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  el.iosPwaHint.classList.toggle('hidden', standalone || !isIosOrIpadOs());
}

function updateFalconEngineUI() {
  const isFalcon = state.engine === 'falcon';
  el.selectEngine.value = state.engine;
  el.tesseractQuickSettings.classList.toggle('hidden', isFalcon);
  el.falconQuickSettings.classList.toggle('hidden', !isFalcon);
  el.falconMissingBanner.classList.toggle('hidden', !(isFalcon && !state.falconCached));
}

function openModelsModal() {
  el.modelsModal.classList.remove('hidden');
  refreshModelsModalState();
}

function closeModelsModal() {
  el.modelsModal.classList.add('hidden');
}

async function handleDownloadFalcon(customOpts = null) {
  if (state.falconDownloading) return;
  if (!navigator.onLine) {
    showToast('You are offline — connect to download Falcon-OCR');
    return;
  }

  state.falconDownloading = true;
  el.falconDownloadProgress.classList.remove('hidden');
  el.btnDownloadFalcon.disabled = true;
  el.btnDownloadCustomFalcon.disabled = true;
  el.falconDlBar.style.width = '2%';
  el.falconDlStatus.textContent = 'Starting download...';

  try {
    await downloadFalconModel({
      ...(customOpts || FALCON_PRESETS['falcon-ocr-q8']),
      onProgress: ({ stage, percent }) => {
        el.falconDlStatus.textContent = stage;
        el.falconDlBar.style.width = `${percent}%`;
      }
    });
    showToast('Falcon-OCR saved locally in browser for offline use!');
    await refreshModelsModalState();
  } catch (err) {
    if (err.name === 'AbortError') {
      showToast('Falcon-OCR download cancelled');
    } else {
      console.error('Falcon download failed:', err);
      showToast(`Download failed: ${err.message}`);
    }
  } finally {
    state.falconDownloading = false;
    el.btnDownloadFalcon.disabled = false;
    el.btnDownloadCustomFalcon.disabled = false;
    el.falconDownloadProgress.classList.add('hidden');
  }
}

async function handlePrecacheTesseractArabic() {
  if (state.isOcrRunning) {
    showToast('Wait for active OCR to finish first');
    return;
  }
  el.btnPrecacheTesseract.disabled = true;
  el.btnPrecacheTesseract.textContent = 'Downloading Tesseract Arabic...';
  try {
    const prevLang = el.selectLang.value;
    el.selectLang.value = 'ara';
    await ensureTesseractWorker();
    el.selectLang.value = prevLang;
    el.btnPrecacheTesseract.textContent = 'Tesseract Arabic Cached Offline ✓';
    showToast('Tesseract Arabic traineddata cached for offline use');
    await refreshModelsModalState();
  } catch (err) {
    console.error('Failed to precache Tesseract Arabic:', err);
    el.btnPrecacheTesseract.textContent = 'Pre-download Tesseract Arabic (~14 MB)';
    showToast('Could not download Tesseract Arabic right now');
  } finally {
    el.btnPrecacheTesseract.disabled = false;
  }
}

// ---------- PDF Loading & Rendering ----------
async function loadPdfData(uint8Array, fileName) {
  try {
    showToast(`Loading ${fileName}...`);
    const loadingTask = pdfjsLib.getDocument({ data: uint8Array });
    const pdfDoc = await loadingTask.promise;

    state.pdfDoc = pdfDoc;
    state.pdfName = fileName;
    state.numPages = pdfDoc.numPages;
    state.currentPage = 1;
    state.selectedPages = new Set([1]);
    state.selectionRect = null;
    state.pageResults.clear();

    el.docName.textContent = fileName;
    el.totalPages.textContent = String(pdfDoc.numPages);
    el.inputPageNum.max = String(pdfDoc.numPages);
    el.inputPageNum.value = '1';

    el.dropEmptyState.classList.add('hidden');
    el.canvasScroll.classList.remove('hidden');

    setPdfControlsEnabled(true);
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
    el.btnOcrAll
  ];
  controls.forEach((c) => {
    c.disabled = !enabled;
  });
}

async function renderCurrentPage() {
  if (!state.pdfDoc) return;

  if (state.renderTask) {
    try {
      state.renderTask.cancel();
    } catch {
      // ignore
    }
  }

  const page = await state.pdfDoc.getPage(state.currentPage);
  const viewport = page.getViewport({ scale: state.zoom });
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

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

  el.inputPageNum.value = String(state.currentPage);
  el.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
  el.btnPrevPage.disabled = state.currentPage <= 1;
  el.btnNextPage.disabled = state.currentPage >= state.numPages;

  updatePageListActiveState();
  renderSelectionBoxUI();
}

async function fitZoomToWidth() {
  if (!state.pdfDoc) return;
  const page = await state.pdfDoc.getPage(state.currentPage);
  const baseViewport = page.getViewport({ scale: 1 });
  const scrollWidth = el.canvasScroll.clientWidth || window.innerWidth;
  const pad = isMobileViewport() ? 22 : 44;
  const availableWidth = Math.max(260, scrollWidth - pad);
  state.zoom = Math.min(2.2, Math.max(0.4, availableWidth / baseViewport.width));
  await renderCurrentPage();
}

async function goToPage(pageNum) {
  if (!state.pdfDoc) return;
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
    label.textContent = `Page ${p}`;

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
  if (!state.selectMode || !state.pdfDoc) return;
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

// ---------- High-Res Rendering & Preprocessing for OCR ----------
async function renderPageForOcr(pageNum, cropRect = null) {
  const ocrScale =
    state.engine === 'falcon'
      ? 2.2
      : parseFloat(el.selectOcrScale.value) || 2.75;
  const page = await state.pdfDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale: ocrScale });

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = Math.ceil(viewport.width);
  fullCanvas.height = Math.ceil(viewport.height);
  const fullCtx = fullCanvas.getContext('2d', { willReadFrequently: true });
  fullCtx.fillStyle = '#ffffff';
  fullCtx.fillRect(0, 0, fullCanvas.width, fullCanvas.height);

  await page.render({ canvasContext: fullCtx, viewport }).promise;

  let targetCanvas = fullCanvas;

  if (cropRect) {
    const sx = Math.max(0, Math.floor(cropRect.nx * fullCanvas.width));
    const sy = Math.max(0, Math.floor(cropRect.ny * fullCanvas.height));
    const sw = Math.max(10, Math.min(fullCanvas.width - sx, Math.ceil(cropRect.nw * fullCanvas.width)));
    const sh = Math.max(10, Math.min(fullCanvas.height - sy, Math.ceil(cropRect.nh * fullCanvas.height)));

    const pad = 18;
    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = sw + pad * 2;
    cropCanvas.height = sh + pad * 2;
    const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });
    cropCtx.fillStyle = '#ffffff';
    cropCtx.fillRect(0, 0, cropCanvas.width, cropCanvas.height);
    cropCtx.drawImage(fullCanvas, sx, sy, sw, sh, pad, pad, sw, sh);
    targetCanvas = cropCanvas;
  }

  if (state.engine === 'tesseract' && el.chkEnhance.checked) {
    enhanceCanvasForOcr(targetCanvas);
  }

  return targetCanvas;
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

// ---------- Tesseract.js v6 Worker ----------
let activeProgressPrefix = '';

async function ensureTesseractWorker() {
  const desiredLang = el.selectLang.value || 'ara';

  if (state.worker && state.workerLang === desiredLang) {
    return state.worker;
  }

  if (state.worker) {
    try {
      await state.worker.terminate();
    } catch {
      // ignore
    }
    state.worker = null;
    state.workerLang = null;
  }

  updateProgress(`Loading Tesseract (${desiredLang})...`, 5);

  const worker = await window.Tesseract.createWorker(desiredLang, 1, {
    logger: (m) => {
      if (!state.isOcrRunning || state.engine !== 'tesseract') return;
      const pct = typeof m.progress === 'number' ? Math.round(m.progress * 100) : 0;
      const statusLabel = formatTesseractStatus(m.status);
      const prefix = activeProgressPrefix ? `${activeProgressPrefix} — ` : '';
      updateProgress(`${prefix}${statusLabel} (${pct}%)`, pct);
    }
  });

  state.worker = worker;
  state.workerLang = desiredLang;
  return worker;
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

// ---------- Unified OCR Engine Dispatch (Tesseract.js OR Local Falcon-OCR) ----------
async function recognizeCanvasWithActiveEngine(canvas, labelPrefix) {
  if (state.engine === 'falcon') {
    const res = await runFalconOcrOnCanvas(canvas, {
      category: el.selectFalconCategory.value || 'plain',
      maxDim: parseInt(el.selectFalconMaxDim.value, 10) || 672,
      maxNewTokens: parseInt(el.selectFalconMaxTokens.value, 10) || 512,
      backendPreference: el.selectFalconBackend.value || 'auto',
      shouldCancel: () => state.cancelRequested,
      onProgress: (msg, pct) => {
        const prefix = labelPrefix ? `${labelPrefix} — ` : '';
        updateProgress(`${prefix}${msg}`, pct);
      },
      onPartialText: (partial) => {
        if (partial) {
          el.ocrLivePreview.textContent = partial;
          el.ocrLivePreview.classList.remove('hidden');
        }
      }
    });
    const words = textToWords(res.text);
    return {
      text: res.text,
      words,
      hasWordBoxes: false,
      engineLabel: `Falcon-OCR (${(res.backend || 'onnx').toUpperCase()})`,
      cancelled: res.cancelled
    };
  }

  // Default: Tesseract.js
  activeProgressPrefix = labelPrefix;
  const worker = await ensureTesseractWorker();
  if (state.cancelRequested) return { text: '', words: [], hasWordBoxes: false, cancelled: true };

  const ret = await worker.recognize(canvas, {}, { blocks: true });
  if (state.cancelRequested) return { text: '', words: [], hasWordBoxes: false, cancelled: true };

  const words = extractWordsFromTesseract(ret.data);
  const text = wordsToText(words) || (ret.data?.text || '').trim();
  return {
    text,
    words,
    hasWordBoxes: words.some((w) => !!w.bbox),
    engineLabel: `Tesseract (${el.selectLang.value})`,
    cancelled: false
  };
}

function setOcrRunning(running) {
  state.isOcrRunning = running;
  state.cancelRequested = false;
  el.ocrProgressBox.classList.toggle('hidden', !running);
  if (!running) {
    el.ocrLivePreview.classList.add('hidden');
    el.ocrLivePreview.textContent = '';
  }
  el.btnOcrSelection.disabled = running || !state.pdfDoc;
  el.btnOcrPages.disabled = running || !state.pdfDoc;
  el.btnOcrAll.disabled = running || !state.pdfDoc;
  el.btnRerunCrop.disabled = running;
}

function updateProgress(text, percent) {
  el.ocrStatusText.textContent = text;
  el.ocrProgressBar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
}

async function cancelActiveOcr() {
  if (!state.isOcrRunning) return;
  state.cancelRequested = true;
  updateProgress('Cancelling OCR...', 0);
  if (state.engine === 'tesseract' && state.worker) {
    try {
      await state.worker.terminate();
    } catch {
      // ignore
    }
    state.worker = null;
    state.workerLang = null;
  }
}

async function ensureEngineReadyBeforeRun() {
  if (state.engine === 'falcon') {
    const info = await getCachedFalconInfo();
    state.falconCached = info.cached;
    updateFalconEngineUI();
    if (!info.cached) {
      showToast('Download Falcon-OCR locally first');
      openModelsModal();
      return false;
    }
  }
  return true;
}

async function runSelectionOcr(rect) {
  if (!state.pdfDoc || state.isOcrRunning) return;
  if (!rect) {
    setSelectMode(true);
    showToast('Drag a rectangle on the page to select text for OCR');
    return;
  }
  if (!(await ensureEngineReadyBeforeRun())) return;

  if (isMobileViewport()) setMobileTab('ocr');
  setOcrRunning(true);

  try {
    updateProgress('Cropping high-resolution region...', 10);
    const cropCanvas = await renderPageForOcr(rect.page, rect);
    if (state.cancelRequested) return;

    const result = await recognizeCanvasWithActiveEngine(cropCanvas, `Page ${rect.page} Selection`);
    if (result.cancelled) {
      showToast('OCR cancelled');
      return;
    }

    openWordEditor({
      sourceLabel: `Page ${rect.page} Selection · ${result.engineLabel}`,
      sourcePage: rect.page,
      isCrop: true,
      hasWordBoxes: result.hasWordBoxes,
      cropRect: { ...rect },
      cropCanvas,
      words: result.words
    });

    showToast(
      result.words.length > 0
        ? `Recognized ${result.words.length} word${result.words.length === 1 ? '' : 's'} — edit or trim before copying`
        : 'No text detected in selected area'
    );
  } catch (err) {
    if (err.message === 'FALCON_NOT_DOWNLOADED') {
      openModelsModal();
    } else if (!state.cancelRequested) {
      console.error('Selection OCR failed:', err);
      showToast(err.message || 'OCR failed');
    } else {
      showToast('OCR cancelled');
    }
  } finally {
    activeProgressPrefix = '';
    setOcrRunning(false);
  }
}

async function runPagesOcr(pageNumbers, titleLabel) {
  if (!state.pdfDoc || state.isOcrRunning || !pageNumbers.length) return;
  if (!(await ensureEngineReadyBeforeRun())) return;

  const sortedPages = [...pageNumbers].sort((a, b) => a - b);
  if (isMobileViewport()) setMobileTab('ocr');
  setOcrRunning(true);

  try {
    let completed = 0;

    for (const p of sortedPages) {
      if (state.cancelRequested) break;
      const prefix = `Page ${p} (${completed + 1}/${sortedPages.length})`;
      updateProgress(
        `${prefix} — Rendering PDF page...`,
        Math.round((completed / sortedPages.length) * 100)
      );

      const pageCanvas = await renderPageForOcr(p, null);
      if (state.cancelRequested) break;

      const result = await recognizeCanvasWithActiveEngine(pageCanvas, prefix);
      if (result.cancelled) break;

      state.pageResults.set(p, {
        page: p,
        text: result.text,
        words: result.words,
        hasWordBoxes: result.hasWordBoxes,
        engineLabel: result.engineLabel,
        imageCanvas: pageCanvas
      });

      completed++;
      renderPageList();
      renderMultiPageResults(sortedPages, titleLabel);
    }

    if (state.cancelRequested) {
      showToast(`Cancelled after ${completed} page(s)`);
    } else {
      showToast(`Finished OCR for ${completed} page${completed === 1 ? '' : 's'}`);
    }
  } catch (err) {
    if (err.message === 'FALCON_NOT_DOWNLOADED') {
      openModelsModal();
    } else if (!state.cancelRequested) {
      console.error('Multi-page OCR failed:', err);
      showToast(err.message || 'OCR failed');
    } else {
      showToast('OCR cancelled');
    }
  } finally {
    activeProgressPrefix = '';
    setOcrRunning(false);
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
      // Starting a fresh touch range from the newly tapped word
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

// ---------- Multi-Page Result Rendering ----------
let lastMultiPageNumbers = [];
let lastMultiPageTitle = 'Document OCR Result';

function renderMultiPageResults(pageNumbers = lastMultiPageNumbers, titleLabel = lastMultiPageTitle) {
  lastMultiPageNumbers = pageNumbers;
  lastMultiPageTitle = titleLabel;

  const entries = pageNumbers.map((p) => state.pageResults.get(p)).filter(Boolean);

  el.pagesResultTitle.textContent = titleLabel;
  const totalWords = entries.reduce((sum, e) => sum + e.words.length, 0);
  el.pagesResultMeta.textContent = `${entries.length} page${entries.length === 1 ? '' : 's'} · ${totalWords} words`;

  el.pagesCardsContainer.innerHTML = '';

  for (const entry of entries) {
    const card = document.createElement('div');
    card.className = 'page-result-card';

    const header = document.createElement('div');
    header.className = 'page-result-card-header';

    const title = document.createElement('span');
    title.className = 'page-result-card-title';
    title.textContent = `Page ${entry.page} (${entry.words.length} words)`;
    title.title = 'Jump to this page in viewer';
    title.addEventListener('click', () => {
      goToPage(entry.page);
      if (isMobileViewport()) setMobileTab('viewer');
    });

    const actions = document.createElement('div');
    actions.className = 'page-result-card-actions';

    const btnWords = document.createElement('button');
    btnWords.type = 'button';
    btnWords.className = 'btn btn-accent btn-xs';
    btnWords.textContent = 'Edit Words';
    btnWords.title = 'Open this page in the word-by-word editor & trimmer';
    btnWords.addEventListener('click', () => {
      openWordEditor({
        sourceLabel: `Page ${entry.page} · ${entry.engineLabel || 'OCR'}`,
        sourcePage: entry.page,
        isCrop: false,
        hasWordBoxes: !!entry.hasWordBoxes,
        cropCanvas: entry.imageCanvas,
        words: entry.words
      });
    });

    const btnCopy = document.createElement('button');
    btnCopy.type = 'button';
    btnCopy.className = 'btn btn-ghost btn-xs';
    btnCopy.textContent = 'Copy';
    btnCopy.addEventListener('click', () => copyToClipboard(entry.text));

    actions.appendChild(btnWords);
    actions.appendChild(btnCopy);
    header.appendChild(title);
    header.appendChild(actions);

    const ta = document.createElement('textarea');
    ta.className = 'rtl-textarea';
    ta.dir = 'rtl';
    ta.value = entry.text;
    ta.addEventListener('input', () => {
      entry.text = ta.value;
      updateCombinedTextarea(entries);
    });

    card.appendChild(header);
    card.appendChild(ta);
    el.pagesCardsContainer.appendChild(card);
  }

  updateCombinedTextarea(entries);
  showPagesResultView();
}

function updateCombinedTextarea(entries) {
  const combined = entries.map((e) => `===== صفحة ${e.page} =====\n${e.text}`).join('\n\n');
  el.textareaCombinedOutput.value = combined;
}

function getCombinedPagesText() {
  if (state.combinedView) {
    return el.textareaCombinedOutput.value;
  }
  const entries = lastMultiPageNumbers.map((p) => state.pageResults.get(p)).filter(Boolean);
  return entries.map((e) => `===== صفحة ${e.page} =====\n${e.text}`).join('\n\n');
}

// ---------- Event Wiring ----------
el.pdfFileInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const buf = await file.arrayBuffer();
  await loadPdfData(new Uint8Array(buf), file.name);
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
el.btnOpenModelsEmpty.addEventListener('click', openModelsModal);

// Engine switching
el.selectEngine.addEventListener('change', () => {
  state.engine = el.selectEngine.value;
  localStorage.setItem('arabocr-engine', state.engine);
  updateFalconEngineUI();
  if (state.engine === 'falcon' && !state.falconCached) {
    showToast('Falcon-OCR selected — download the local ONNX model to run offline');
  }
});

// Tablet drawer & mobile bottom tab bar
el.btnToggleSidebar.addEventListener('click', () => setTabletDrawerOpen(true));
el.btnCloseSidebar.addEventListener('click', () => setTabletDrawerOpen(false));
el.sidebarBackdrop.addEventListener('click', () => setTabletDrawerOpen(false));

el.mobileTabBar.querySelectorAll('.mobile-tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => setMobileTab(btn.dataset.tab));
});

// Models & Offline Modal
el.btnOpenModels.addEventListener('click', openModelsModal);
el.btnCloseModels.addEventListener('click', closeModelsModal);
el.modelsModal.addEventListener('click', (e) => {
  if (e.target === el.modelsModal) closeModelsModal();
});
el.btnBannerDownloadFalcon.addEventListener('click', openModelsModal);

el.btnDownloadFalcon.addEventListener('click', () => handleDownloadFalcon());
el.btnCancelFalconDl.addEventListener('click', cancelFalconDownload);
el.btnUseFalcon.addEventListener('click', () => {
  state.engine = 'falcon';
  localStorage.setItem('arabocr-engine', 'falcon');
  updateFalconEngineUI();
  closeModelsModal();
  showToast('Switched OCR engine to Local Falcon-OCR');
});
el.btnDeleteFalcon.addEventListener('click', async () => {
  await deleteCachedFalconModel();
  showToast('Deleted local Falcon-OCR model from browser storage');
  await refreshModelsModalState();
});

el.btnDownloadCustomFalcon.addEventListener('click', () => {
  const repo = el.inputCustomRepo.value.trim();
  const onnxFile = el.inputCustomOnnxFile.value.trim() || 'falcon_ocr_kv_token_q8.onnx';
  if (!repo) {
    showToast('Enter a Hugging Face repo ID first');
    return;
  }
  handleDownloadFalcon({ repo, onnxFile, label: `Custom: ${repo}` });
});

el.btnImportLocalFalcon.addEventListener('click', async () => {
  const onnxFile = el.inputLocalOnnx.files?.[0];
  const configFile = el.inputLocalConfig.files?.[0];
  const tokenizerFile = el.inputLocalTokenizer.files?.[0];
  try {
    el.btnImportLocalFalcon.disabled = true;
    await importLocalFalconFiles({ onnxFile, configFile, tokenizerFile });
    showToast('Imported local Falcon ONNX files into browser offline storage!');
    await refreshModelsModalState();
  } catch (err) {
    showToast(err.message);
  } finally {
    el.btnImportLocalFalcon.disabled = false;
  }
});

el.btnPrecacheTesseract.addEventListener('click', handlePrecacheTesseractArabic);

// Save Falcon settings
[el.selectFalconBackend, el.selectFalconMaxDim, el.selectFalconMaxTokens].forEach((sel) => {
  sel.addEventListener('change', () => {
    localStorage.setItem('arabocr-falcon-backend', el.selectFalconBackend.value);
    localStorage.setItem('arabocr-falcon-maxdim', el.selectFalconMaxDim.value);
    localStorage.setItem('arabocr-falcon-maxtokens', el.selectFalconMaxTokens.value);
  });
});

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
  showToast('Offline mode — cached PDFs & local OCR models still work');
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
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  if (!file.type.includes('pdf') && !file.name.toLowerCase().endsWith('.pdf')) {
    showToast('Please drop a valid .pdf file');
    return;
  }
  const buf = await file.arrayBuffer();
  await loadPdfData(new Uint8Array(buf), file.name);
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
  if (!state.pdfDoc) return;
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
  runPagesOcr(all, `Whole PDF (${all.length} pages)`);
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
el.btnToggleCombined.addEventListener('click', () => {
  state.combinedView = !state.combinedView;
  el.pagesCardsContainer.classList.toggle('hidden', state.combinedView);
  el.pagesCombinedContainer.classList.toggle('hidden', !state.combinedView);
  el.btnToggleCombined.textContent = state.combinedView ? 'Per-Page' : 'Combined';
});

el.btnCopyAll.addEventListener('click', () => copyToClipboard(getCombinedPagesText()));
el.btnSaveAll.addEventListener('click', () => {
  const base = sanitizeBaseName(state.pdfName);
  downloadTextFile(`${base}-ocr.txt`, getCombinedPagesText());
});

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!el.modelsModal.classList.contains('hidden')) {
      closeModelsModal();
    } else if (state.selectMode) {
      setSelectMode(false);
    }
  }
});

// ---------- Boot ----------
async function init() {
  // Restore preferences with sensible device-aware defaults
  const savedEngine = localStorage.getItem('arabocr-engine');
  if (savedEngine === 'tesseract' || savedEngine === 'falcon') {
    state.engine = savedEngine;
  }

  const savedBackend = localStorage.getItem('arabocr-falcon-backend');
  if (savedBackend) el.selectFalconBackend.value = savedBackend;

  const savedMaxDim = localStorage.getItem('arabocr-falcon-maxdim');
  if (savedMaxDim) {
    el.selectFalconMaxDim.value = savedMaxDim;
  } else if (isMobileViewport()) {
    el.selectFalconMaxDim.value = '448';
  } else if (window.innerWidth < 1140) {
    el.selectFalconMaxDim.value = '672';
  } else {
    el.selectFalconMaxDim.value = '896';
  }

  const savedMaxTokens = localStorage.getItem('arabocr-falcon-maxtokens');
  if (savedMaxTokens) el.selectFalconMaxTokens.value = savedMaxTokens;

  updateNetworkStatus();
  registerServiceWorker();
  await refreshModelsModalState();
}

init();
