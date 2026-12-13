# ArabOCR PDF — Offline Arabic PDF Reader (Tesseract.js + Local Falcon-OCR PWA)

A zero-build, 100% client-side **Progressive Web App (PWA)** for reading PDFs and running Arabic OCR offline directly in the browser on **Desktop, iPad, and Mobile**.

## Features

- **Dual Client-Side OCR Engines**:
  - **Tesseract.js v6 (`ara`, `ara+eng`, `eng`)** — Fast, lightweight (~14 MB cached in IndexedDB), works on any device, includes per-word bounding boxes and confidence indicators.
  - **Falcon-OCR (Local Browser ONNX via WebGPU / WASM)** — Downloads and caches TII's 270M early-fusion vision-language model (`acid1burn/falcon_ocr_kv_token_q8.onnx`, INT8 ONNX, ~434 MB, Apache 2.0, 6,766 Arabic BPE tokens) directly into browser Cache Storage and runs locally via `onnxruntime-web` with automatic WebGPU → WASM fallback and live token streaming.
    - *Note on Falcon-OCR-Arabic:* TII's specialized *Falcon-OCR-Arabic* fine-tuned checkpoint has not yet been publicly released on Hugging Face (only a preview Space is hosted). The **Models & Offline** modal includes both a **Custom Hugging Face ONNX Repo** downloader and a **Local File Importer** (`.onnx`, `config.json`, `tokenizer.json`) so any future Falcon-OCR-Arabic ONNX export drops straight into the same offline runner.
- **Three OCR Modes**:
  1. **Whole PDF**: Recognize all pages sequentially with progress and Cancel support.
  2. **Selected Pages**: Check pages or enter ranges (`1, 3-5`).
  3. **Page Selection (Image Crop)**: Toggle **Select Area** and drag with mouse, finger, or **Apple Pencil** over any region on a page.
- **Interactive Arabic RTL Word Editor & Trimmer**:
  - Click/tap any word to edit inline (or insert words before/after).
  - Select ranges with **Shift+Click** on desktop or the touch-friendly **Range: On** toggle on iPad/mobile.
  - One-tap **Trim Before (N)**, **Trim After (M)**, **Keep Only**, **Delete**, **Undo**, **Restore All**, and clickable restore pills before copying or saving as UTF-8 `.txt`.
- **Offline PWA + Mobile & iPad Support**:
  - Installable via [manifest.webmanifest](manifest.webmanifest) and [sw.js](sw.js) (app shell + CDN runtime caching + persistent storage request).
  - Desktop 3-pane layout, iPad slide-over Pages drawer + 2-pane workspace, and Mobile bottom tab bar (`Pages`, `PDF`, `OCR & Words`) with safe-area insets.

## Running Locally

Serve the folder over HTTP (`localhost` or HTTPS is required for Service Workers, WebGPU, and ES modules):

```bash
python3 -m http.server 8000
```

Then open [http://localhost:8000](http://localhost:8000):
- **Desktop / Android Chrome**: Click **Install App** in the top bar (or open **Models & Offline**) to install as a standalone offline PWA.
- **iPhone / iPad Safari**: Open the hosted HTTPS URL (or local LAN server), tap **Share → Add to Home Screen** for full-screen offline access.
- Open **Models & Offline** to pre-download **Tesseract Arabic (~14 MB)** and/or **Falcon-OCR INT8 (~434 MB)** into local browser storage before going offline.

> **Tip for Mobile / iPad RAM:** In **Models & Offline**, Falcon-OCR defaults to `448 px` max image edge on phones and `672 px` on iPads to keep memory usage comfortable. For very large full-page scans on older mobile devices, cropping regions or using Tesseract.js is much lighter on RAM.
