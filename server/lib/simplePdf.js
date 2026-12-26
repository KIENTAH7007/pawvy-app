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

const fs = require('fs');
const path = require('path');
const NAVY = '#14213d', ORANGE = '#f36f4a';
let LOGO = null;
try { LOGO = fs.readFileSync(path.join(__dirname, '..', 'assets', 'pawvy-logo.png')); } catch { /* header still prints without the logo */ }

// Same look as the invoice: navy band with the logo, title and date, the From block, an orange bar at the foot.
function buildPdf({ summaryScale = 1, title, dateLabel = '', from = [], subtitle, meta = [], blocks = [], landscape = false, footer = '' }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: landscape ? 'landscape' : 'portrait', margin: 40, bufferPages: true });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = doc.page.margins.left;
    const pageW = doc.page.width;
    const width = pageW - doc.page.margins.left - doc.page.margins.right;
    const bottom = () => doc.page.height - doc.page.margins.bottom - 24;

    // Navy band
    doc.rect(0, 0, pageW, 78).fill(NAVY);
    if (LOGO) { try { doc.image(LOGO, left, 12, { height: 54 }); } catch { /* skip logo */ } }
    doc.font('Helvetica-Bold').fontSize(17).fillColor('#ffffff').text(clean(title), left + width * 0.35, 20, { width: width * 0.65, align: 'right', characterSpacing: 0.8 });
    if (dateLabel) doc.font('Helvetica-Bold').fontSize(10.5).fillColor(ORANGE).text(clean(dateLabel), left + width * 0.35, 46, { width: width * 0.65, align: 'right' });

    // From block (left) and document details (right)
    let y0 = 94;
    if (from.length) doc.font('Helvetica').fontSize(7.5).fillColor('#888888').text('FROM', left, y0, { characterSpacing: 0.8 });
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(NAVY);
    const fromList = from.map(clean);
    let yy = from.length ? y0 + 11 : y0;
    fromList.forEach((l, i) => {
      doc.font(i === 0 ? 'Helvetica-Bold' : 'Helvetica').fontSize(i === 0 ? 10 : 8.5).fillColor(i === 0 ? NAVY : '#333333').text(l, left, yy, { width: width * 0.5, lineBreak: false });
      yy += i === 0 ? 13 : 11;
    });
    let ry = y0;
    if (subtitle) { doc.font('Helvetica-Bold').fontSize(10.5).fillColor(NAVY).text(clean(subtitle), left + width * 0.5, ry, { width: width * 0.5, align: 'right' }); ry = doc.y + 3; }
    if (meta.length) { doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(meta.map(clean).join('\n'), left + width * 0.5, ry, { width: width * 0.5, align: 'right' }); ry = doc.y; }
    const lineY = Math.max(yy, ry) + 8;
    doc.moveTo(left, lineY).lineTo(left + width, lineY).lineWidth(1.5).strokeColor('#f0f2f5').stroke();
    doc.y = lineY + 12;

    const ensure = (h) => { if (doc.y + h > bottom()) { doc.addPage(); doc.y = 40; return true; } return false; };

    let S = summaryScale;   // text size of everything before the first page break (the summary); appendices after it use normal size
    for (const b of blocks) {
      if (b.type === 'pagebreak') { doc.addPage(); doc.y = 40; S = 1; continue; }
      if (b.type === 'space') { doc.y += b.h || 10; continue; }
      if (b.type === 'heading') {
        if (S > 1 && doc.y > 120) doc.y += 7 * S;   // breathing room above each summary section
        ensure(40 * S);
        doc.font('Helvetica-Bold').fontSize(9 * S).fillColor(MUTED).text(clean(b.text).toUpperCase(), left, doc.y, { width, characterSpacing: 0.6 });
        doc.y += 4 * S + (S > 1 ? 4 : 0);
        continue;
      }
      if (b.type === 'note') {
        ensure(16 * S);
        doc.font('Helvetica').fontSize(S > 1 ? 9 : 8.5).fillColor(MUTED).text(clean(b.text), left, doc.y, { width });
        doc.y += 6;
        continue;
      }
      if (b.type === 'kv') {
        for (const [label, value, bold] of b.rows) {
          ensure(18 * S);
          const y = doc.y;
          doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10 * S).fillColor(INK);
          doc.text(clean(label), left, y + 3, { width: width * 0.68 });
          const h = doc.y - y;
          doc.text(clean(value), left + width * 0.68, y + 3, { width: width * 0.32, align: 'right' });
          doc.moveTo(left, y + Math.max(h, 14 * S) + 3).lineTo(left + width, y + Math.max(h, 14 * S) + 3).lineWidth(0.5).strokeColor(LINE).stroke();
          doc.y = y + Math.max(h, 14 * S) + 6 + (S > 1 ? 3 : 0);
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
        const fs = (b.fontSize || 8.5) * S;
        const drawHead = () => {
          const y = doc.y;
          doc.rect(left, y, width, 16 * S).fill(SHADE);
          doc.font('Helvetica-Bold').fontSize(7.5 * S).fillColor(MUTED);
          cols.forEach((c, i) => doc.text(clean(c.label).toUpperCase(), xs[i] + 3, y + 4.5, { width: cw(i), align: c.align || 'left', lineBreak: false }));
          doc.y = y + 18 * S;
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
          const h = 20 * S;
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

    // Footer on every page: footer text, page number, orange bar
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc.page.margins.bottom = 0;   // allow drawing in the bottom margin without adding a page
      const ph = doc.page.height;
      doc.font('Helvetica').fontSize(8).fillColor(MUTED);
      doc.text(clean(footer), left, ph - 36, { width: width * 0.8, align: 'left', lineBreak: false });
      doc.text(`Page ${i + 1} of ${range.count}`, left, ph - 36, { width, align: 'right', lineBreak: false });
      doc.rect(0, ph - 10, pageW, 10).fill(ORANGE);
    }
    doc.end();
  });
}

module.exports = { buildPdf, clean };
