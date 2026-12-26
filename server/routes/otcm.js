const { Router } = require('express');
const { fromLines, xlsxBand } = require('../lib/brand');
const archiver = require('archiver');
const { soaAllocation, r2 } = require('../lib/soaAllocation');
const ExcelJS = require('exceljs');
const { buildPdf } = require('../lib/simplePdf');
const { buildPack } = require('../lib/monthPack');
const { localDateStr } = require('../utils/dates');

// Month-end files for the accountants (OTCM), Dec 2026.
// They import invoices straight into QuickBooks Online, so the column names and
// formats below follow the two template files OTCM sent, exactly:
//   • one row per invoice line; invoice details only on an invoice's first row
//   • one item per brand ("Better Bone Sales"), product in the description
//   • tax code "No Tax", tax amount 0.00 (entity is not GST registered)
//   • dates d/m/yyyy, currency in the Currency column (MYR for Malaysia)
// Payments are a separate list in our own format (OTCM have no QBO payment template).
const INVOICE_HEADER = ['*InvoiceNo', '*Customer', '*InvoiceDate', '*DueDate', 'Terms', 'Location', 'Memo',
  'Item(Product/Service)', 'ItemDescription', 'ItemQuantity', 'ItemRate', '*ItemAmount', '*ItemTaxCode',
  'ItemTaxAmount', 'Currency', 'Service Date', 'Payment Date', 'Payment Method'];
const CREDIT_HEADER = ['*CreditMemoNo', '*Customer', '*CreditMemoDate', 'Location', 'Memo', 'Item(Product/Service)',
  'ItemDescription', 'ItemQuantity', 'ItemRate', '*ItemAmount', '*ItemTaxCode', 'ItemTaxAmount', 'Service Date',
  'currency', '*InvoiceNo', '*Customer', '*InvoiceDate'];
const PAYMENT_HEADER = ['Payment date and time', 'Invoice no.', 'Customer', 'Amount', 'Currency', 'Method',
  'Reference (as on bank statement)', 'Via SOA', 'Note'];

const dmy = (iso) => { const [y, m, d] = String(iso).slice(0, 10).split('-'); return `${+d}/${+m}/${y}`; };
const dmyHms = (at) => `${dmy(at)} ${String(at).slice(11, 19)}`;
const money = (n) => r2(n).toFixed(2);

// Plain ASCII punctuation: Excel opens a UTF-8 CSV without a byte-order mark as
// garbled text, and a byte-order mark can break the QuickBooks header check.
const plain = (t) => String(t)
  .replace(/\s*[\u00B7\u2022]\s*/g, ' - ').replace(/[\u2013\u2014]/g, '-')
  .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\u2026/g, '...');
function csvCell(v) {
  const s = v === null || v === undefined ? '' : plain(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const toCsv = (header, rows) => [header, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

module.exports = function(db) {
  const router = Router();

  function monthRange(month) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ''))) return null;
    return { from: `${month}-01`, to: `${month}-31` };   // text comparison on YYYY-MM-DD, so -31 covers every month
  }

  function build(month) {
    const { from, to } = monthRange(month);
    const problems = [];

    // ── 1. Invoices ───────────────────────────────────────────────
    const invoices = db.query(`
      SELECT i.*, pt.company_name AS customer FROM invoices i
      LEFT JOIN partners pt ON pt.id = i.partner_id
      WHERE i.type = 'Invoice' AND i.date >= ? AND i.date <= ?
      ORDER BY i.date ASC, i.id ASC`, [from, to]);
    const invRows = [];
    invoices.forEach(inv => {
      const cur = inv.currency || (inv.market === 'MY' ? 'MYR' : 'SGD');
      const items = db.query(`
        SELECT ii.*, b.name AS brand_name FROM invoice_items ii
        LEFT JOIN products p ON p.id = ii.product_id
        LEFT JOIN brands b ON b.id = p.brand_id
        WHERE ii.invoice_id = ? ORDER BY ii.id ASC`, [inv.id]);
      const lines = [];
      items.filter(it => !it.is_credit).forEach(it => lines.push({
        item: it.brand_name ? `${it.brand_name} Sales` : 'Sales',
        desc: it.description || '', qty: it.qty || 1, rate: it.unit_price || 0, amount: r2(it.line_total || 0) }));
      if ((inv.discount || 0) > 0) lines.push({ item: 'Discount', desc: 'Discount', qty: 1, rate: -inv.discount, amount: -r2(inv.discount) });
      if ((inv.shipping || 0) > 0) lines.push({ item: 'Shipping', desc: 'Shipping', qty: 1, rate: inv.shipping, amount: r2(inv.shipping) });
      items.filter(it => it.is_credit).forEach(it => lines.push({
        item: 'Discount', desc: it.description || 'Credit', qty: 1, rate: it.unit_price, amount: r2(it.line_total) }));

      if (!inv.customer) problems.push(`${inv.invoice_number}: no customer (partner) on this invoice`);
      if (!lines.length) problems.push(`${inv.invoice_number}: invoice has no lines`);
      const sum = r2(lines.reduce((s, l) => s + l.amount, 0));
      if (Math.abs(sum - r2(inv.total || 0)) > 0.011) {
        problems.push(`${inv.invoice_number}: lines add up to ${money(sum)} but the invoice total is ${money(inv.total || 0)}`);
      }
      lines.forEach((l, idx) => {
        const first = idx === 0;
        invRows.push([
          first ? inv.invoice_number : '', first ? (inv.customer || '') : '', first ? dmy(inv.date) : '',
          first ? dmy(inv.due_date || inv.date) : '', '', '', '',
          l.item, l.desc, l.qty, money(l.rate), money(l.amount), 'No Tax', '0.00',
          first ? cur : '', '', '', '']);
      });
    });

    // ── 2. Credit memos: credits on SOAs issued this month ────────
    const soas = db.query(`
      SELECT i.*, pt.company_name AS customer FROM invoices i
      LEFT JOIN partners pt ON pt.id = i.partner_id
      WHERE i.type = 'SOA' AND i.date >= ? AND i.date <= ?
      ORDER BY i.date ASC, i.id ASC`, [from, to]);
    const cmRows = [];
    soas.forEach(soa => {
      const alloc = soaAllocation(db, soa);
      alloc.issues.forEach(m => problems.push(m));
      if (alloc.pieces.length === 0) return;
      const cur = soa.currency || (soa.market === 'MY' ? 'MYR' : 'SGD');
      alloc.pieces.forEach((pc, idx) => {
        cmRows.push([
          `CN-${soa.invoice_number}-${idx + 1}`, soa.customer || '', dmy(soa.date), '', '',
          'Credit Note', pc.description || 'Credit', 1, money(pc.amount), money(pc.amount), 'No Tax', '0.00', '',
          cur, pc.invoice.invoice_number, soa.customer || '', dmy(pc.invoice.date)]);
      });
    });

    // ── 3. Payments recorded this month ───────────────────────────
    const pays = db.query(`
      SELECT p.*, i.invoice_number, pt.company_name AS customer, s.invoice_number AS soa_number
      FROM payments p
      JOIN invoices i ON i.id = p.invoice_id
      LEFT JOIN partners pt ON pt.id = i.partner_id
      LEFT JOIN invoices s ON s.id = p.soa_id
      WHERE p.voided = 0 AND p.paid_at >= ? AND p.paid_at < ?
      ORDER BY p.paid_at ASC, p.id ASC`, [`${from} 00:00:00`, `${to} 99:99:99`]);
    // An invoice fully covered by a credit memo has nothing left to pay: no 0.00 row.
    const payList = pays.filter(p => (p.amount || 0) > 0.004);
    const payRows = payList.map(p => [
      dmyHms(p.paid_at), p.invoice_number, p.customer || '', money(p.amount), p.currency || 'SGD',
      p.method, p.reference || '', p.soa_number || '', p.note || '']);

    return {
      month, problems,
      files: {
        invoices: { name: `1 Invoices ${month}.csv`, header: INVOICE_HEADER, rows: invRows },
        creditMemos: { name: `2 Credit memos ${month}.csv`, header: CREDIT_HEADER, rows: cmRows },
        payments: { name: `3 Payments ${month}.csv`, header: PAYMENT_HEADER, rows: payRows },
      },
      counts: { invoices: invoices.length, creditMemos: new Set(cmRows.map(r => r[0])).size, payments: payList.length },
    };
  }

  const FILE_KEYS = { invoices: 'invoices', 'credit-memos': 'creditMemos', payments: 'payments' };

  // Preview: counts, problems and every row of each file
  router.get('/month', (req, res) => {
    if (!monthRange(req.query.month)) return res.status(400).json({ error: 'month must look like 2026-12' });
    const b = build(req.query.month);
    const prev = (f) => ({ name: f.name, header: f.header, rows: f.rows, total_rows: f.rows.length });
    res.json({ month: b.month, counts: b.counts, problems: b.problems,
      files: { invoices: prev(b.files.invoices), creditMemos: prev(b.files.creditMemos), payments: prev(b.files.payments) } });
  });

  router.get('/month/csv/:file', (req, res) => {
    const key = FILE_KEYS[req.params.file];
    if (!key || !monthRange(req.query.month)) return res.status(400).json({ error: 'Unknown file or month.' });
    const f = build(req.query.month).files[key];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${f.name}"`);
    res.send(toCsv(f.header, f.rows));
  });

  router.get('/month/zip', (req, res) => {
    if (!monthRange(req.query.month)) return res.status(400).json({ error: 'month must look like 2026-12' });
    const b = build(req.query.month);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="Pawvy ${b.month} for OTCM.zip"`);
    const zip = archiver('zip', { zlib: { level: 6 } });
    zip.on('error', () => { try { res.end(); } catch {} });
    zip.pipe(res);
    Object.values(b.files).forEach(f => zip.append(toCsv(f.header, f.rows), { name: f.name }));
    if (b.problems.length) zip.append('Please check before importing:\r\n\r\n' + b.problems.join('\r\n') + '\r\n', { name: 'Problems found.txt' });
    zip.finalize();
  });

  // ── Monthly Sales Pack (owner's own month-end check) ────────────────
  const packArgs = (req) => {
    const month = req.query.month, market = req.query.market === 'MY' ? 'MY' : 'SG';
    return monthRange(month) ? { month, market } : null;
  };
  const dText = (iso) => { const [y, m, d] = String(iso).slice(0, 10).split('-'); return `${+d} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+m - 1]} ${y}`; };
  const fm = (v) => r2(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const monthName = (m) => { const [y, mm] = m.split('-'); return `${['January','February','March','April','May','June','July','August','September','October','November','December'][+mm - 1]} ${y}`; };

  router.get('/pack', (req, res) => {
    const a = packArgs(req);
    if (!a) return res.status(400).json({ error: 'month must look like 2026-12' });
    res.json(buildPack(db, a.month, a.market));
  });

  // Tick (or un-tick) payments once seen on the bank statement
  router.post('/payments/tick', (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isFinite) : [];
    if (!ids.length) return res.status(400).json({ error: 'No payments chosen.' });
    const on = req.body.ticked ? 1 : 0;
    ids.forEach(id => db.run('UPDATE payments SET bank_ticked = ?, bank_ticked_at = ? WHERE id = ?', [on, on ? new Date().toISOString() : null, id]));
    res.json({ ok: true });
  });

  router.get('/pack/:fmt(xlsx|pdf)', async (req, res) => {
    try {
      const a = packArgs(req);
      if (!a) return res.status(400).json({ error: 'month must look like 2026-12' });
      const p = buildPack(db, a.month, a.market);
      const c = p.currency;
      const name = `Pawvy Monthly Sales Pack ${p.month} ${p.market}`;
      if (req.params.fmt === 'pdf') {
        const buf = await buildPdf({
          title: 'MONTHLY SALES PACK', dateLabel: dText(localDateStr()), from: fromLines('Pawvy Limited Partnership'), subtitle: `${monthName(p.month)} - ${p.market} (${c})`, landscape: true,
          meta: [], footer: 'Pawvy - Monthly Sales Pack',
          blocks: [
            { type: 'kv', rows: [
              ['Opening unpaid', fm(p.opening)], ['Issued in the month', fm(p.issued_total)],
              ['Received in the month', `(${fm(p.received_total)})`], ['Closing unpaid', `${c} ${fm(p.closing)}`, true]] },
            { type: 'note', text: p.ties ? `Ties out: closing unpaid ${fm(p.closing)} = total of the outstanding list.` : `DOES NOT TIE: opening + issued - received = ${fm(p.calc_closing)}, outstanding list = ${fm(p.outstanding_total)}.` },
            { type: 'heading', text: 'A - Issued in the month' },
            { type: 'table', columns: [{ label: 'Doc #', w: 2 }, { label: 'Type', w: 0.8 }, { label: 'Date', w: 1.1 }, { label: 'Partner', w: 2.4 }, { label: `Total (${c})`, w: 1.1, align: 'right' }],
              rows: p.issued.map(r => [r.doc, r.type, dText(r.date), r.partner, fm(r.total)]), foot: ['Total issued', '', '', '', fm(p.issued_total)] },
            { type: 'heading', text: 'B - Payments received in the month' },
            { type: 'table', columns: [{ label: 'Date', w: 1.2 }, { label: 'Partner', w: 2 }, { label: 'Method', w: 1.2 }, { label: 'Reference', w: 1.5 }, { label: 'Applied to', w: 1.7 }, { label: 'Amount', w: 1, align: 'right' }, { label: 'Bank tick', w: 0.8 }],
              rows: p.received.map(r => [dText(r.date) + ' ' + String(r.date).slice(11, 16), r.partner, r.method, r.reference, r.applied, fm(r.amount), r.ticked === null ? '' : (r.ticked ? 'Yes' : 'No')]),
              foot: ['Total received', '', '', '', '', fm(p.received_total), ''] },
            { type: 'note', text: `Matched to bank ${fm(p.matched)}; not yet matched ${fm(p.unmatched)}.` },
            { type: 'heading', text: 'C - Still outstanding at month end' },
            { type: 'table', columns: [{ label: 'Doc #', w: 2 }, { label: 'Partner', w: 2.4 }, { label: 'Due', w: 1.1 }, { label: 'Total', w: 1, align: 'right' }, { label: 'Paid', w: 1, align: 'right' }, { label: 'Balance', w: 1, align: 'right' }, { label: 'Status', w: 1.1 }],
              rows: p.open.map(o => [o.doc, o.partner, dText(o.due), fm(o.total), fm(o.paid), fm(o.balance), o.status]), foot: ['Total outstanding', '', '', '', '', fm(p.outstanding_total), ''] },
            { type: 'note', text: 'Invoices that belong to a statement of account (SOA) are counted once, under the SOA. Credits on a statement reduce its total.' },
          ],
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${name}.pdf"`);
        return res.send(buf);
      }
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Summary');
      ws.columns = [{ width: 34 }, { width: 18 }];
      const put = (vals, o = {}) => { const r = ws.addRow(vals); r.font = { name: 'Arial', size: 10, ...o }; return r; };
      put([]); put([]);
      xlsxBand(ws, 1, `Pawvy Limited Partnership - Monthly Sales Pack`, `${monthName(p.month)} - ${p.market} (${c})`, 2);
      put([]);
      const r1 = put(['Opening unpaid', p.opening]).number;
      const r2_ = put(['Issued in the month', { formula: `SUM('A Issued'!E2:E${p.issued.length + 1})`, result: p.issued_total }]).number;
      const r3 = put(['Received in the month', { formula: `SUM('B Received'!F2:F${p.received.length + 1})`, result: p.received_total }]).number;
      put(['Closing unpaid', { formula: `B${r1}+B${r2_}-B${r3}`, result: p.calc_closing }], { bold: true });
      put(['Total of outstanding list', { formula: `SUM('C Outstanding'!F2:F${p.open.length + 1})`, result: p.outstanding_total }]);
      put([p.ties ? 'Ties out.' : 'DOES NOT TIE - check the lists.'], { bold: true, color: { argb: p.ties ? 'FF2E7D32' : 'FFC62828' } });
      ws.getColumn(2).numFmt = '#,##0.00';
      const a1 = wb.addWorksheet('A Issued');
      a1.addRow(['Doc #', 'Type', 'Date', 'Partner', `Total (${c})`]).font = { name: 'Arial', bold: true };
      p.issued.forEach(r => a1.addRow([r.doc, r.type, dText(r.date), r.partner, r.total]));
      a1.columns = [{ width: 22 }, { width: 10 }, { width: 14 }, { width: 34 }, { width: 14 }]; a1.getColumn(5).numFmt = '#,##0.00';
      const b1 = wb.addWorksheet('B Received');
      b1.addRow(['Date', 'Partner', 'Method', 'Reference', 'Applied to', 'Amount', 'Bank tick']).font = { name: 'Arial', bold: true };
      p.received.forEach(r => b1.addRow([r.date, r.partner, r.method, r.reference, r.applied, r.amount, r.ticked === null ? '' : (r.ticked ? 'Yes' : 'No')]));
      b1.columns = [{ width: 20 }, { width: 30 }, { width: 16 }, { width: 22 }, { width: 22 }, { width: 14 }, { width: 10 }]; b1.getColumn(6).numFmt = '#,##0.00';
      const c1 = wb.addWorksheet('C Outstanding');
      c1.addRow(['Doc #', 'Partner', 'Due', 'Total', 'Paid', 'Balance', 'Status']).font = { name: 'Arial', bold: true };
      p.open.forEach(o => c1.addRow([o.doc, o.partner, dText(o.due), o.total, o.paid, o.balance, o.status]));
      c1.columns = [{ width: 22 }, { width: 30 }, { width: 14 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 14 }];
      [4, 5, 6].forEach(i => { c1.getColumn(i).numFmt = '#,##0.00'; });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
      await wb.xlsx.write(res);
      res.end();
    } catch (e) {
      console.error('monthly pack failed:', e);
      if (!res.headersSent) res.status(500).json({ error: 'Could not prepare the pack.' });
    }
  });

  // ── Month-End Files reminder (same idea as the database backup reminder) ──
  // From the 1st of a month until the previous month's zip has been downloaded,
  // the "Month-End Files" tab is highlighted for everyone. Stored in the database
  // so the whole team shares it. Starts after November 2026 (first OTCM month is December).
  const REMINDER_KEY = 'month_end_downloaded_through';
  db.run(`CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT)`);
  function reminderStatus() {
    const today = localDateStr();
    const [y, m] = today.split('-').map(Number);
    const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    const row = db.queryOne('SELECT value FROM app_meta WHERE key = ?', [REMINDER_KEY]);
    const through = row?.value || '2026-11';
    return { pending: through < prev, month: prev, downloaded_through: through };
  }
  router.get('/reminder', (req, res) => res.json(reminderStatus()));
  // Called by the page AFTER the zip has reached the browser, so a failed download never clears it.
  router.post('/reminder/confirm', (req, res) => {
    const month = String(req.body?.month || '');
    if (!monthRange(month)) return res.status(400).json({ error: 'month must look like 2026-12' });
    const cur = reminderStatus().downloaded_through;
    if (month > cur) {
      db.run(`INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [REMINDER_KEY, month]);
    }
    res.json(reminderStatus());
  });

  return router;
};
