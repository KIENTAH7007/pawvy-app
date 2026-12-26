const { Router } = require('express');
const archiver = require('archiver');
const { soaAllocation, r2 } = require('../lib/soaAllocation');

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

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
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
    const payRows = pays.map(p => [
      dmyHms(p.paid_at), p.invoice_number, p.customer || '', money(p.amount), p.currency || 'SGD',
      p.method, p.reference || '', p.soa_number || '', p.note || '']);

    return {
      month, problems,
      files: {
        invoices: { name: `1 Invoices ${month}.csv`, header: INVOICE_HEADER, rows: invRows },
        creditMemos: { name: `2 Credit memos ${month}.csv`, header: CREDIT_HEADER, rows: cmRows },
        payments: { name: `3 Payments ${month}.csv`, header: PAYMENT_HEADER, rows: payRows },
      },
      counts: { invoices: invoices.length, creditMemos: new Set(cmRows.map(r => r[0])).size, payments: pays.length },
    };
  }

  const FILE_KEYS = { invoices: 'invoices', 'credit-memos': 'creditMemos', payments: 'payments' };

  // Preview: counts, problems and the first rows of each file
  router.get('/month', (req, res) => {
    if (!monthRange(req.query.month)) return res.status(400).json({ error: 'month must look like 2026-12' });
    const b = build(req.query.month);
    const prev = (f) => ({ name: f.name, header: f.header, rows: f.rows.slice(0, 12), total_rows: f.rows.length });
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

  return router;
};
