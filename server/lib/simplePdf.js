// Small A4 PDF builder for the accounting exports (sales ledger, event report,
// monthly sales pack). Plain black-on-white so it prints and attaches cleanly.
//
// blocks:
//   { type:'heading', text }
//   { type:'kv', rows:[[label, value, bold?]] }       two-column list, value right aligned
//   { type:'table', columns:[{label, w, align}], rows:[[...]], foot:[...] }   w = relative width
//   { type:'note', text }
//   { type:'space', h }
const PDFDocument = require('pdfkit');

const INK = '#14213d', MUTED = '#4b5568', LINE = '#d9dde5', SHADE = '#f1f3f7';

// Helvetica (the built-in PDF font) cannot draw every character; keep to what it can.
function clean(v) {
  return String(v === null || v === undefined ? '' : v)
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, '...').replace(/[\u2713\u2714]/g, 'Yes')
    .replace(/[^\x20-\x7E\u00A0-\u00FF\u2013\u2014\u00B7\u2022]/g, '?');
}

function buildPdf({ title, subtitle, meta = [], blocks = [], landscape = false, footer = '' }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: landscape ? 'landscape' : 'portrait', margin: 40, bufferPages: true });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = doc.page.margins.left;
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const bottom = () => doc.page.height - doc.page.margins.bottom - 18;

    // Header
    doc.font('Helvetica-Bold').fontSize(18).fillColor(INK).text(clean(title), left, 40, { width: width * 0.6 });
    if (subtitle) doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(clean(subtitle), left, doc.y + 1, { width: width * 0.6 });
    const headerBottom = doc.y;
    if (meta.length) {
      doc.font('Helvetica').fontSize(9).fillColor(MUTED);
      doc.text(meta.map(clean).join('\n'), left + width * 0.6, 40, { width: width * 0.4, align: 'right' });
    }
    const lineY = Math.max(headerBottom, doc.y) + 8;
    doc.moveTo(left, lineY).lineTo(left + width, lineY).lineWidth(1.5).strokeColor(INK).stroke();
    doc.y = lineY + 12;

    const ensure = (h) => { if (doc.y + h > bottom()) { doc.addPage(); doc.y = 40; return true; } return false; };

    for (const b of blocks) {
      if (b.type === 'space') { doc.y += b.h || 10; continue; }
      if (b.type === 'heading') {
        ensure(40);
        doc.font('Helvetica-Bold').fontSize(9).fillColor(MUTED).text(clean(b.text).toUpperCase(), left, doc.y, { width, characterSpacing: 0.6 });
        doc.y += 4;
        continue;
      }
      if (b.type === 'note') {
        ensure(16);
        doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(clean(b.text), left, doc.y, { width });
        doc.y += 6;
        continue;
      }
      if (b.type === 'kv') {
        for (const [label, value, bold] of b.rows) {
          ensure(18);
          const y = doc.y;
          doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fillColor(INK);
          doc.text(clean(label), left, y + 3, { width: width * 0.68 });
          const h = doc.y - y;
          doc.text(clean(value), left + width * 0.68, y + 3, { width: width * 0.32, align: 'right' });
          doc.moveTo(left, y + Math.max(h, 14) + 3).lineTo(left + width, y + Math.max(h, 14) + 3).lineWidth(0.5).strokeColor(LINE).stroke();
          doc.y = y + Math.max(h, 14) + 6;
        }
        doc.y += 6;
        continue;
      }
      if (b.type === 'table') {
        const cols = b.columns;
        const total = cols.reduce((s, c) => s + (c.w || 1), 0);
        const xs = []; let x = left;
        cols.forEach(c => { xs.push(x); x += ((c.w || 1) / total) * width; });
        const cw = (i) => ((cols[i].w || 1) / total) * width - 6;
        const fs = b.fontSize || 8.5;
        const drawHead = () => {
          const y = doc.y;
          doc.rect(left, y, width, 16).fill(SHADE);
          doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED);
          cols.forEach((c, i) => doc.text(clean(c.label).toUpperCase(), xs[i] + 3, y + 4.5, { width: cw(i), align: c.align || 'left', lineBreak: false }));
          doc.y = y + 18;
        };
        const rowHeight = (r) => {
          doc.font('Helvetica').fontSize(fs);
          let h = 0;
          r.forEach((v, i) => { h = Math.max(h, doc.heightOfString(clean(v), { width: cw(i) })); });
          return Math.max(h, fs) + 7;
        };
        ensure(40); drawHead();
        if (!b.rows.length) {
          doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('Nothing to show.', left + 3, doc.y + 2);
          doc.y += 16;
        }
        for (const r of b.rows) {
          const h = rowHeight(r);
          if (doc.y + h > bottom()) { doc.addPage(); doc.y = 40; drawHead(); }
          const y = doc.y;
          doc.font('Helvetica').fontSize(fs).fillColor(INK);
          r.forEach((v, i) => doc.text(clean(v), xs[i] + 3, y + 3.5, { width: cw(i), align: cols[i].align || 'left' }));
          doc.moveTo(left, y + h).lineTo(left + width, y + h).lineWidth(0.4).strokeColor(LINE).stroke();
          doc.y = y + h;
        }
        if (b.foot) {
          const h = 20;
          if (doc.y + h > bottom()) { doc.addPage(); doc.y = 40; }
          const y = doc.y;
          doc.rect(left, y, width, h).fill(SHADE);
          doc.font('Helvetica-Bold').fontSize(fs + 0.5).fillColor(INK);
          b.foot.forEach((v, i) => { if (v !== '' && v != null) doc.text(clean(v), xs[i] + 3, y + 5.5, { width: cw(i), align: cols[i].align || 'left', lineBreak: false }); });
          doc.y = y + h;
        }
        doc.y += 14;
      }
    }

    // Page numbers
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc.font('Helvetica').fontSize(8).fillColor(MUTED);
      const fy = doc.page.height - 34;
      doc.page.margins.bottom = 0;   // allow drawing in the bottom margin without adding a page
      doc.text(clean(footer), left, fy, { width: width * 0.8, align: 'left', lineBreak: false });
      doc.text(`Page ${i + 1} of ${range.count}`, left, fy, { width, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

module.exports = { buildPdf, clean };
