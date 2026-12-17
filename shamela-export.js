/**
 * Converts OCR page results (Waraqa v1 or Tesseract.js) into a classic
 * Al-Maktaba Al-Shamela (المكتبة الشاملة) .htm book file.
 *
 * Faithful browser port of waraqa2shamela.py with live preview, optional
 * Shamela metadata card, printed page number detection (top or bottom line),
 * paragraph reflow, numbered-item formatting, footnote separation, and
 * optional maroon heading (.title) highlighting.
 */

const RE_AR = /[\u0621-\u064A]/g;
const RE_DIAC = /[\u064B-\u0652\u0670]/g;
const RE_ONLY_NUM = /^[\s\u0660-\u0669\u06F0-\u06F9\d.\-–ـ—()[\]﴿﴾]*$/;
const RE_HAS_DIGIT = /[\u0660-\u0669\u06F0-\u06F9\d]/;
const RE_ITEM = /^([\u0660-\u0669\d]+\s*[-–ـ—]+)\s*/; // "١ - ..." or "1 -"
const RE_FOOT = /^\(\s*[\u0660-\u0669\d]+\s*\)/;       // "(١) ..." or "(1) ..."
const RE_END = /[.:؟!»﴾﴿)\]]\s*$/;
const RE_HEADING = /^(?:الحديث|باب|فصل|الفصل|المبحث|المطلب|مسألة|المسألة|الكتاب|كتاب|القسم|الجزء|المقدمة|مقدمة|خاتمة|الخاتمة|تتمة|فائدة|تنبيه|ملحق)\b/;

const DIGIT_MAP = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9'
};

function toWesternDigits(str) {
  return String(str || '').replace(/[٠-٩۰-۹]/g, (ch) => DIGIT_MAP[ch] || ch);
}

function extractPrintedPageNumber(line) {
  if (!line || !RE_ONLY_NUM.test(line) || !RE_HAS_DIGIT.test(line)) return null;
  const digits = toWesternDigits(line).match(/\d+/);
  if (!digits) return null;
  const num = parseInt(digits[0], 10);
  // Guard against long ISBN/year/random digit strings
  if (!Number.isFinite(num) || num <= 0 || num > 9999) return null;
  return String(num);
}

function isJunkLine(line) {
  const arMatches = line.match(RE_AR);
  const n = arMatches ? arMatches.length : 0;
  if (n === 0) return true;
  const diacMatches = line.match(RE_DIAC);
  const d = diacMatches ? diacMatches.length : 0;
  // Decorative calligraphy / noisy harakat-only OCR lines
  if (d > n * 0.8 && n < 25) return true;
  return n < 3;
}

function medianNumber(values) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function escHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const SHAMELA_CSS = `@media all
{

body
{
direction: rtl;
background-color: #D4D4D4;
line-height: 2;
font: bold 18pt "Traditional Naskh", "Amiri", "Noto Naskh Arabic", "Geeza Pro", serif;
text-align: center;
margin: 0;
padding: 0 12px 32px;
}

hr {clear:both; color: #221122;}
p {margin: 0px;}
.title {color: #800000;}
.punct {color: #800000;}
.footnote, .PageHead {font: bold 16pt "Traditional Naskh", "Amiri", "Noto Naskh Arabic", "Geeza Pro", serif; color: #464646;}
.PageHead {font-style: italic}
.PartName {float:right;}
.PageNumber {float:left;}

.Main {text-align:right; margin: 0 auto; max-width: 780px;}

.PageText
{
text-align: justify;
background-color: #EFEBD6;
margin-top: 20px;
padding: 90px 90px 90px 90px;
border: solid 1px gray;
border-right-width: 4px;
border-bottom-width: 4px;
}

Table
{
background-color: #800000;
width: 90%;
}

TD {background-color: #fefbe7; padding: 0px 10px 0px 10px; vertical-align:middle;}
TH {background-color: #e3e1cf; padding: 0px 10px 0px 10px; text-align:center; vertical-align:middle;}
}

@media (max-width: 720px)
{
body {font-size: 15pt; padding: 0 6px 24px;}
.footnote, .PageHead {font-size: 13pt;}
.PageText {padding: 28px 22px;}
}

@media print
{
body {background-color: #FFFFFF; padding: 0;}
.Main {width:650px; max-width:none;}
.PageText
{
page-break-before:always;
border-width:0px;
margin:0px;
padding:1px;
background-color:#FFFFFF;
}
}`;

/**
 * Formats one OCR page into paragraphs & footnotes using Shamela heuristics.
 */
function formatShamelaPage(pageEntry, opts) {
  const {
    title,
    reflowParagraphs = true,
    filterJunk = true,
    highlightHeadings = true,
    pageNumberMode = 'auto' // 'auto' | 'auto-fallback-pdf' | 'pdf' | 'none'
  } = opts;

  const raw = String(pageEntry.text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (!raw.length) return null;

  // Detect printed page number from first line OR last line
  let printed = null;
  if (pageNumberMode === 'auto' || pageNumberMode === 'auto-fallback-pdf') {
    printed = extractPrintedPageNumber(raw[0]);
    if (!printed && raw.length > 1) {
      printed = extractPrintedPageNumber(raw[raw.length - 1]);
    }
  }
  if (!printed && (pageNumberMode === 'pdf' || pageNumberMode === 'auto-fallback-pdf')) {
    printed = String(pageEntry.page);
  }

  const lines = raw.filter((l) => {
    if (RE_ONLY_NUM.test(l)) return false;
    if (filterJunk && isJunkLine(l)) return false;
    return true;
  });

  if (!lines.length) return null;

  let paras = [];
  let notes = [];

  if (!reflowParagraphs) {
    let inNotes = false;
    for (const l of lines) {
      if (RE_FOOT.test(l)) inNotes = true;
      (inNotes ? notes : paras).push(l);
    }
  } else {
    const med = medianNumber(lines.map((l) => l.length));
    let cur = [];
    let inNotes = false;

    const flush = () => {
      if (!cur.length) return;
      (inNotes ? notes : paras).push(cur.join(' '));
      cur = [];
    };

    for (const l of lines) {
      if (RE_FOOT.test(l)) {
        flush();
        inNotes = true;
      } else if (RE_ITEM.test(l) && !inNotes) {
        flush();
      } else if (highlightHeadings && !inNotes && l.length < med * 0.65 && RE_HEADING.test(l)) {
        flush();
      }

      cur.push(l);

      if (!inNotes && (RE_END.test(l) || l.length < med * 0.6)) {
        flush();
      }
    }
    flush();
  }

  const formatParagraph = (p) => {
    const itemMatch = p.match(RE_ITEM);
    if (itemMatch) {
      const prefix = itemMatch[1];
      const rest = p.slice(itemMatch[0].length);
      return `&#8204;<span class="punct">&#8204;${escHtml(prefix)}</span> ${escHtml(rest)}`;
    }
    if (highlightHeadings && p.length <= 75 && RE_HEADING.test(p) && !/[.،]/.test(p)) {
      return `&#8204;<span class="title">&#8204;${escHtml(p)}</span>`;
    }
    return escHtml(p);
  };

  let head = `<span class='PartName'>${escHtml(title)}</span>`;
  if (printed) {
    head += `<span class='PageNumber'>(ص: ${escHtml(printed)})</span>`;
  }

  let bodyHtml = paras.map(formatParagraph).join('</p>');
  if (notes.length) {
    bodyHtml +=
      `<hr width='95' align='right'><div class='footnote'>` +
      notes.map((n) => escHtml(n)).join('</p>') +
      `</div>`;
  }

  return `<div class='PageText'><div class='PageHead'>${head}<hr/></div>${bodyHtml}</div>`;
}

/**
 * Builds a complete standalone Shamela-style .htm document.
 *
 * @param {Array<{page: number, text: string}>} pages
 * @param {object} options
 * @returns {{ html: string, pageCount: number }}
 */
export function buildShamelaHtml(pages, options = {}) {
  const {
    title = 'كتاب',
    author = '',
    category = '',
    publisher = '',
    edition = '',
    engineNote = 'Waraqa / Tesseract OCR',
    includeInfoCard = true,
    reflowParagraphs = true,
    filterJunk = true,
    highlightHeadings = true,
    pageNumberMode = 'auto'
  } = options;

  const cleanTitle = (title || 'كتاب').trim();
  const cleanAuthor = (author || '').trim();
  const cleanCategory = (category || '').trim();
  const cleanPublisher = (publisher || '').trim();
  const cleanEdition = (edition || '').trim();

  const sortedPages = [...pages].sort((a, b) => a.page - b.page);
  const blocks = [];

  for (const entry of sortedPages) {
    const htmlBlock = formatShamelaPage(entry, {
      title: cleanTitle,
      reflowParagraphs,
      filterJunk,
      highlightHeadings,
      pageNumberMode
    });
    if (htmlBlock) blocks.push(htmlBlock);
  }

  let infoCard = '';
  if (includeInfoCard) {
    const parts = [];
    parts.push(
      `<span class='title'>${escHtml(cleanTitle)}&nbsp;&nbsp;&nbsp;</span>` +
        (cleanAuthor ? `<span class='footnote'>(${escHtml(cleanAuthor)})</span>` : '')
    );
    if (cleanCategory) {
      parts.push(`<p><span class='title'>القسم:</span> ${escHtml(cleanCategory)}`);
    }
    parts.push(
      `<table width='100%' cellspacing='0' cellpadding='0' border='0' style='border-collapse:collapse'>` +
        `<tr><td style='border-bottom:1px solid #464646; font-size:1px; line-height:1px; padding:0 0;'></td></tr></table>`
    );
    parts.push(`<p><span class='title'>الكتاب<span class="punct">:</span></span> ${escHtml(cleanTitle)}`);
    if (cleanAuthor) {
      parts.push(`<p><span class='title'>المؤلف<span class="punct">:</span></span> ${escHtml(cleanAuthor)}`);
    }
    if (cleanPublisher) {
      parts.push(`<p><span class='title'>الناشر<span class="punct">:</span></span> ${escHtml(cleanPublisher)}`);
    }
    if (cleanEdition) {
      parts.push(`<p><span class='title'>الطبعة<span class="punct">:</span></span> ${escHtml(cleanEdition)}`);
    }
    parts.push(
      `<p><span class='title'>عدد الصفحات<span class="punct">:</span></span> ${sortedPages.length}`
    );
    parts.push(
      `<p><span class="punct">[</span>نص مستخرج آلياً بواسطة ${escHtml(engineNote)}<span class="punct">]</span>`
    );
    infoCard = `<div class='PageText'><span style="color: #000000">${parts.join('')}</span></div>`;
  }

  const docHtml =
    `<!DOCTYPE html><html lang='ar' dir='rtl'><head>` +
    `<meta content='text/html; charset=UTF-8' http-equiv='Content-Type'>` +
    `<meta name='viewport' content='width=device-width, initial-scale=1'>` +
    `<style>${SHAMELA_CSS}</style>` +
    `<title>${escHtml(cleanTitle)}</title></head><body><div class='Main'>\n` +
    (infoCard ? `${infoCard}\n` : '') +
    blocks.join('\n') +
    `\n</div></body></html>\n`;

  return { html: docHtml, pageCount: blocks.length };
}
