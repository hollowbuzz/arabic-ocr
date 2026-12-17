# ArabOCR PDF — Offline Arabic PDF & Image OCR PWA (Waraqa v1 + Tesseract.js)

A zero-build, 100% client-side **Progressive Web App (PWA)** for reading PDFs and images and running fast offline Arabic OCR directly in the browser on **Desktop, iPad, and Mobile**.

Live demo: [https://hollowbuzz.github.io/arabic-ocr/](https://hollowbuzz.github.io/arabic-ocr/)

## Features

- **Waraqa v1 (Arabic & Classical *Turath* ONNX — Default Engine)**:
  - Runs [`ieasybooks-org/waraqa`](https://huggingface.co/ieasybooks-org/waraqa) (Apache-2.0) completely offline in browser Web Workers via ONNX Runtime Web WASM: PP-OCRv5 DBNet line detector (`book/lines.onnx`, 4.8 MB) + Waraqa v1 Arabic line reader (`models/v1.onnx` FP16 24.3 MB default for lossless accuracy vs FP32, or optional `models/v1-int8.onnx` 14.4 MB compact model).
  - Total download is **~29 MB** (FP16 · Best) or **~19 MB** (INT8 · Compact) — cached permanently in browser storage for instant offline startup.
  - Preserves *tashkeel* (diacritics), `ي`/`ى`, `ة`/`ه`, `٠-٩`/`0-9`, and classical Quranic/honorific signs (`﴾ ﴿ ﷺ ﷻ`), with Arabic RTL multi-column/spread reading order and exact UAX #9 BiDi reconstruction.
- **Shamela (المكتبة الشاملة) `.htm` Book Export**:
  - Click **Shamela .htm** from any multi-page OCR result or selection to export classic parchment-styled Shamela `.htm` book pages (`#EFEBD6` cards, maroon `.title`/`.punct`, `.PageHead` with printed page numbers `(ص: N)` detected from top or bottom lines, automatic paragraph reflow, numbered items, `(١)` footnote separation, noise/calligraphy filtering, optional book info cover card, and print page breaks).
  - Includes a **live Shamela preview** right inside the modal, plus **Download `.htm`**, **Open in New Tab**, and **Copy HTML**.
- **Side-by-Side 2-Tool OCR Diff Comparison**:
  - Click **Compare 2 Tools** to run any two engines/models (Waraqa FP16, Waraqa INT8, Tesseract Arabic, Tesseract Arabic+English) on the current page or cropped selection and view a synchronized RTL word-level diff with timing, word match %, **Ignore tashkeel in diff** toggle, raw text view, Copy/Save, and 1-click **Edit Words** on either result.
- **Fast Parallel Multi-Page OCR (Waraqa v1 & Tesseract.js)**:
  - Switch between **Waraqa v1 (Arabic)** and **Tesseract.js (`ara`, `ara+eng`, `eng`)** anytime from the top toolbar.
  - Runs multiple PDF pages or images concurrently via a reusable **parallel Web Worker pool** (`Auto` uses up to 4 workers on desktop and 2 on mobile/iPad, configurable `1` to `6`), with a lookahead render queue and live `pages/sec` + ETA progress.
- **Keeps Running When You Switch Tabs or Windows**:
  - Uses a silent Web Audio keep-alive, Web Locks (`navigator.locks`), Screen Wake Lock, and zero `requestAnimationFrame` pipeline dependencies during active OCR so browsers don't pause work in background tabs, with live progress in the browser tab title.
- **PDFs & Images Supported**:
  - Open any PDF, select **one or multiple images** (`PNG`, `JPG`, `WebP`, `GIF`, `BMP`, `AVIF`), drag-and-drop them onto the viewer, or paste screenshots directly from clipboard (`Cmd+V` / `Ctrl+V`).
  - Multiple images open as a multi-page set so you can browse, check specific images, run parallel OCR across all of them, or crop any region of any image.
- **Three OCR Modes**:
  1. **Whole PDF**: Parallel OCR across every page with Cancel support.
  2. **Selected Pages**: Check pages in the sidebar or enter ranges (`1, 3-5`).
  3. **Page Selection (Image Crop)**: Toggle **Select Area** and drag with mouse, finger, or **Apple Pencil** over any region on a page (automatically uses high-res ≥2.5× crop with word bounding boxes).
- **Interactive Arabic RTL Word Editor & Trimmer**:
  - Click/tap any word (or its bounding box on the cropped image) to select, double-tap to edit inline, or insert missing words before/after.
  - Select spans with **Shift+Click** on desktop or the touch-friendly **Range: On** toggle on iPad/mobile.
  - One-click **Trim Before (N)**, **Trim After (M)**, **Keep Only**, **Delete**, **Undo**, **Restore All**, and clickable restore pills before copying or saving as UTF-8 `.txt`.
- **Offline PWA + Mobile & iPad Support**:
  - Installable via [manifest.webmanifest](manifest.webmanifest) and [sw.js](sw.js).
  - Desktop 3-pane layout, iPad slide-over Pages drawer + 2-pane workspace, and Mobile bottom tab bar (`Pages`, `PDF`, `OCR & Words`) with safe-area insets.

## Running Locally

```bash
python3 -m http.server 8000
```

Then open [http://localhost:8000](http://localhost:8000).
