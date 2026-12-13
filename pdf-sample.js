/**
 * Generates a valid multi-page image-based Arabic PDF in the browser
 * so users can immediately test whole-PDF, selected-page, and region OCR
 * without needing to hunt for a scanned Arabic PDF first.
 */

const SAMPLE_PAGES = [
  {
    header: 'الصفحة الأولى — مقدمة في اللغة العربية',
    title: 'جمال الخط والبيان العربي',
    paragraphs: [
      'تُعدّ اللغة العربية من أغنى لغات العالم مفرداتٍ وتعبيراً، وقد حفظت عبر القرون تراثاً علمياً وأدبياً وفلسفياً واسعاً امتدّ من بغداد ودمشق إلى قرطبة والقاهرة.',
      'تتميز الكتابة العربية باتصال حروفها وتنوّع خطوطها مثل النسخ والرقعة والثلث والديواني، مما يجعل التعرف الضوئي على النصوص العربية تحدياً شيّقاً ومهماً في الأرشفة الرقمية.',
      'يمكنك في هذا المثال تجربة قراءة الملف كاملاً، أو اختيار صفحات محددة، أو رسم مربع حول أي فقرة لاستخراج كلماتها وتعديلها وحذف ما قبلها وما بعدها قبل النسخ أو الحفظ.'
    ],
    footer: 'مستند تجريبي لاختبار التعرف الضوئي — صفحة ١'
  },
  {
    header: 'الصفحة الثانية — من تاريخ العلوم',
    title: 'بيت الحكمة والترجمة العلمية',
    paragraphs: [
      'ازدهرت حركة الترجمة والتأليف في العصر العباسي، حيث اجتمع العلماء لترجمة كتب الرياضيات والفلك والطب والهندسة إلى اللغة العربية وتطويرها بإضافات أصيلة.',
      'وضع الخوارزمي أُسس علم الجبر والخوارزميات، وأسهم ابن الهيثم في تأسيس المنهج التجريبي الحديث في علم البصريات والضوء والرؤية.',
      'تساعد أدوات استخراج النصوص العربية داخل المتصفح الباحثين والطلاب على تحويل الصفحات المصورة إلى نصوص قابلة للبحث والاقتباس بسهولة وأمان تام.'
    ],
    footer: 'مستند تجريبي لاختبار التعرف الضوئي — صفحة ٢'
  },
  {
    header: 'الصفحة الثالثة — مختارات وأمثال',
    title: 'حكم وأقوال مأثورة',
    paragraphs: [
      'العلم في الصغر كالنقش على الحجر، ومن سلك طريقاً يلتمس فيه علماً سهّل الله له به طريقاً إلى المعرفة والنجاح.',
      'الكتاب خير جليس في الزمان، يفتح للقارئ آفاقاً جديدة ويمنحه خلاصة تجارب السابقين دون عناء السفر أو مشقة الزمن.',
      'جرّب الآن تحديد سطر واحد فقط من هذه الصفحة باستخدام أداة التحديد، ثم قم بتعديل إحدى الكلمات أو حذف الكلمات التي تسبقها وتليها.'
    ],
    footer: 'مستند تجريبي لاختبار التعرف الضوئي — صفحة ٣'
  }
];

function wrapArabicLines(ctx, text, maxWidth) {
  const words = text.split(/\s+/);
  const lines = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function renderSamplePageToJpegBytes(pageData) {
  const width = 1240;
  const height = 1754;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  // Clean paper background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  // Subtle decorative border
  ctx.strokeStyle = '#d4d8e1';
  ctx.lineWidth = 3;
  ctx.strokeRect(56, 56, width - 112, height - 112);

  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';

  const rightMargin = width - 110;
  const maxWidth = width - 220;
  const arabicFont = '"IBM Plex Sans Arabic", "Geeza Pro", "Tahoma", "Arial", sans-serif';

  // Header
  ctx.fillStyle = '#475569';
  ctx.font = `500 28px ${arabicFont}`;
  ctx.fillText(pageData.header, rightMargin, 105);

  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(110, 162);
  ctx.lineTo(rightMargin, 162);
  ctx.stroke();

  // Title
  ctx.fillStyle = '#0f172a';
  ctx.font = `700 46px ${arabicFont}`;
  ctx.fillText(pageData.title, rightMargin, 210);

  // Paragraphs
  ctx.fillStyle = '#111827';
  ctx.font = `400 34px ${arabicFont}`;
  let y = 320;
  const lineHeight = 64;

  for (const para of pageData.paragraphs) {
    const lines = wrapArabicLines(ctx, para, maxWidth);
    for (const line of lines) {
      ctx.fillText(line, rightMargin, y);
      y += lineHeight;
    }
    y += 42;
  }

  // Footer
  ctx.strokeStyle = '#e2e8f0';
  ctx.beginPath();
  ctx.moveTo(110, height - 165);
  ctx.lineTo(rightMargin, height - 165);
  ctx.stroke();

  ctx.fillStyle = '#64748b';
  ctx.font = `400 24px ${arabicFont}`;
  ctx.fillText(pageData.footer, rightMargin, height - 135);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
  const base64 = dataUrl.split(',')[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { bytes, width, height };
}

function concatUint8Arrays(chunks) {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Builds a minimal, standards-compliant PDF 1.4 document embedding JPEG pages.
 * @returns {Uint8Array}
 */
export function buildSampleArabicPdf() {
  const encoder = new TextEncoder();
  const renderedPages = SAMPLE_PAGES.map(renderSamplePageToJpegBytes);

  const pageWidthPt = 595.28;
  const pageHeightPt = 841.89;

  // Object numbering:
  // 1 = Catalog, 2 = Pages
  // For each page i (0-based):
  //   pageObj = 3 + i*3
  //   contentObj = 4 + i*3
  //   imageObj = 5 + i*3
  const objects = [];
  const pageRefs = renderedPages.map((_, i) => `${3 + i * 3} 0 R`).join(' ');

  objects.push({ id: 1, body: encoder.encode('<< /Type /Catalog /Pages 2 0 R >>') });
  objects.push({
    id: 2,
    body: encoder.encode(`<< /Type /Pages /Kids [${pageRefs}] /Count ${renderedPages.length} >>`)
  });

  renderedPages.forEach((img, i) => {
    const pageId = 3 + i * 3;
    const contentId = 4 + i * 3;
    const imageId = 5 + i * 3;
    const imgName = `/Im${i + 1}`;

    const pageDict =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidthPt} ${pageHeightPt}] ` +
      `/Resources << /XObject << ${imgName} ${imageId} 0 R >> >> ` +
      `/Contents ${contentId} 0 R >>`;
    objects.push({ id: pageId, body: encoder.encode(pageDict) });

    const contentStream = `q\n${pageWidthPt} 0 0 ${pageHeightPt} 0 0 cm\n${imgName} Do\nQ\n`;
    const contentBytes = encoder.encode(contentStream);
    objects.push({
      id: contentId,
      body: concatUint8Arrays([
        encoder.encode(`<< /Length ${contentBytes.length} >>\nstream\n`),
        contentBytes,
        encoder.encode('endstream')
      ])
    });

    const imgHeader =
      `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`;
    objects.push({
      id: imageId,
      body: concatUint8Arrays([
        encoder.encode(imgHeader),
        img.bytes,
        encoder.encode('\nendstream')
      ])
    });
  });

  const chunks = [];
  const offsets = [0]; // object 0 is always free
  let byteLength = 0;

  const pushBytes = (arr) => {
    chunks.push(arr);
    byteLength += arr.length;
  };

  pushBytes(encoder.encode('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'));

  for (const obj of objects) {
    offsets.push(byteLength);
    pushBytes(encoder.encode(`${obj.id} 0 obj\n`));
    pushBytes(obj.body);
    pushBytes(encoder.encode('\nendobj\n'));
  }

  const xrefOffset = byteLength;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  pushBytes(encoder.encode(xref));

  return concatUint8Arrays(chunks);
}
