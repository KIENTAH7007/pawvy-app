const { Router } = require('express');
const crypto = require('crypto');
const { localDateStr } = require('../utils/dates');
const { saveAttachment, AttachmentError } = require('../lib/attachments');
const { soaAllocation, r2 } = require('../lib/soaAllocation');

// Payment methods offered in the Record payment pop-up (Dec 2026).
const PAY_METHODS = ['PayNow', 'Bank transfer', 'Cash', 'Cheque', 'Card', 'Stripe'];
// Latest recorded (not voided) payment of a document — for an SOA, the payments of the invoices inside it.
const PAY_COLS = `,
  (SELECT p.method FROM payments p WHERE p.voided = 0 AND (p.invoice_id = i.id OR p.soa_id = i.id) ORDER BY p.id DESC LIMIT 1) AS pay_method,
  (SELECT p.paid_at FROM payments p WHERE p.voided = 0 AND (p.invoice_id = i.id OR p.soa_id = i.id) ORDER BY p.id DESC LIMIT 1) AS pay_at,
  (SELECT p.reference FROM payments p WHERE p.voided = 0 AND (p.invoice_id = i.id OR p.soa_id = i.id) ORDER BY p.id DESC LIMIT 1) AS pay_reference`;

// Current Singapore date + time as 'YYYY-MM-DD HH:MM:SS' (the server clock is UTC).
function nowSgt() { return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' '); }
// Accepts 'YYYY-MM-DD HH:MM[:SS]' (or with a T). Returns normalised text or null.
function parsePaidAt(raw) {
  if (raw === undefined || raw === null || raw === '') return nowSgt();
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(raw).trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, se = '00'] = m;
  const dt = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +se));
  if (dt.getUTCFullYear() !== +y || dt.getUTCMonth() !== +mo - 1 || dt.getUTCDate() !== +d || +h > 23 || +mi > 59 || +se > 59) return null;
  return `${y}-${mo}-${d} ${h}:${mi}:${se}`;
}

module.exports = function(db) {
  const router = Router();

  // ── Document number generator (server-side sequence per type+day) ──
  function generateDocNumber(type) {
    const prefix = type === 'Invoice' ? 'INV' : type === 'Delivery Order' ? 'DO' : type === 'SOA' ? 'SOA' : 'DOC';
    const today = localDateStr().replace(/-/g,'');
    const last  = db.queryOne(
      `SELECT invoice_number FROM invoices WHERE type=? AND invoice_number LIKE ? ORDER BY id DESC LIMIT 1`,
      [type, `${prefix}-${today}-%`]
    );
    const seq = last ? (parseInt(last.invoice_number.split('-')[2]) + 1) : 1;
    return `${prefix}-${today}-${String(seq).padStart(3,'0')}`;
  }

  function addDays(dateStr, days) {
    const d = new Date(dateStr);
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0,10);
  }

  // ── One-off credit / adjustment lines (Oct 2026, per KT) ────────
  // Typed in when generating an Invoice or SOA: a free-text description and
  // an amount to deduct. Stored as invoice_items rows (negative line,
  // is_credit = 1) and taken off the document total. Nothing here touches
  // the Vanillapup rebate logic below — with no credits sent, every number
  // is exactly what it was before.
  function parseCredits(raw) {
    if (raw === undefined || raw === null || raw === '') return { credits: [], total: 0 };
    if (!Array.isArray(raw) || raw.length > 10) return { error: 'Credits must be a list of up to 10 lines.' };
    const credits = [];
    for (const c of raw) {
      const desc = String(c?.description ?? '').trim();
      const amtRaw = c?.amount;
      const blank = (amtRaw === undefined || amtRaw === null || amtRaw === '') && !desc;
      if (blank) continue;
      const amount = parseFloat(parseFloat(amtRaw).toFixed(2));
      if (!desc) return { error: 'Each credit line needs a description saying what it is for.' };
      if (!Number.isFinite(amount) || amount <= 0) return { error: `Credit "${desc.slice(0, 40)}" needs an amount greater than 0.` };
      credits.push({ description: desc.slice(0, 200), amount });
    }
    return { credits, total: parseFloat(credits.reduce((s, c) => s + c.amount, 0).toFixed(2)) };
  }
  function insertCreditLines(invoiceId, credits) {
    credits.forEach(c => {
      db.run(
        'INSERT INTO invoice_items (invoice_id, product_id, description, qty, unit_price, line_total, is_credit) VALUES (?,?,?,?,?,?,1)',
        [invoiceId, null, c.description, 1, -c.amount, -c.amount]
      );
    });
  }

  // ── Vanillapup CN tier calculation ──────────────────────────────
  function calcVanillapupCN(partner_id, periodStart, periodEnd) {
    // Base = the Amount Due of the partner's invoices dated in the prior month
    // (Nov 2026 fix). Amount Due already has any extra credit lines you added on
    // an invoice taken off, so a credit given once is not rebated again. Shipping
    // charged is left out so the rebate is only on goods. Based on the invoice
    // date, the same as the SOA itself. (Previously this summed recorded sales at
    // full price, which ignored invoice-level credits.)
    const row = db.queryOne(`
      SELECT COALESCE(SUM(total - COALESCE(shipping, 0)), 0) AS total
      FROM invoices
      WHERE partner_id = ? AND type = 'Invoice'
        AND date >= ? AND date <= ?
    `, [partner_id, periodStart, periodEnd]);
    const subtotal = parseFloat((row?.total || 0).toFixed(2));
    if (subtotal < 1000) return { subtotal, pct: 0, amount: 0 };
    const addPct = Math.min(Math.floor((subtotal - 1000) / 300), 3);
    const pct = Math.min(5 + addPct, 8);
    return { subtotal, pct, amount: parseFloat((subtotal * pct / 100).toFixed(2)) };
  }

  // First and last day of the calendar month BEFORE the SOA period starts.
  // (The old code moved period_end back one month with setMonth, which slips on
  // 30/31-day months: e.g. a 31 Dec period end became 1 Dec, a 30 Nov one became 30 Oct.)
  function priorMonthRange(periodStart) {
    const [y, m] = String(periodStart).slice(0, 10).split('-').map(Number);
    const py = m === 1 ? y - 1 : y;
    const pm = m === 1 ? 12 : m - 1;
    const start = `${py}-${String(pm).padStart(2, '0')}-01`;
    const end = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);   // day 0 = last day of previous month
    return { start, end };
  }

  // ── GET sales not yet invoiced (for Generate Invoice picker) ────
  router.get('/uninvoiced/:partner_id', (req, res) => {
    const { date_from, date_to } = req.query;
    let sql = `
      SELECT s.*, p.item_series, p.variation, b.name AS brand_name, b.color AS brand_color
      FROM sales s
      JOIN products p ON p.id = s.product_id
      JOIN brands   b ON b.id = p.brand_id
      WHERE s.partner_id = ? AND s.invoice_id IS NULL AND COALESCE(s.voided,0) = 0
    `;
    const params = [req.params.partner_id];
    if (date_from) { sql += ' AND s.date >= ?'; params.push(date_from); }
    if (date_to)   { sql += ' AND s.date <= ?'; params.push(date_to); }
    sql += ' ORDER BY s.date DESC';
    res.json(db.query(sql, params));
  });

  // ── GET sales not yet on a DO (for Generate DO picker) ──────────
  router.get('/available-for-do/:partner_id', (req, res) => {
    const { date_from, date_to } = req.query;
    let sql = `
      SELECT s.*, p.item_series, p.variation, b.name AS brand_name, b.color AS brand_color
      FROM sales s
      JOIN products p ON p.id = s.product_id
      JOIN brands   b ON b.id = p.brand_id
      WHERE s.partner_id = ? AND s.do_id IS NULL AND COALESCE(s.voided,0) = 0
    `;
    const params = [req.params.partner_id];
    if (date_from) { sql += ' AND s.date >= ?'; params.push(date_from); }
    if (date_to)   { sql += ' AND s.date <= ?'; params.push(date_to); }
    sql += ' ORDER BY s.date DESC';
    res.json(db.query(sql, params));
  });

  // ── GET list of invoices/DOs/SOAs ───────────────────────────────
  router.get('/', (req, res) => {
    const { type, status, partner_id, date_from, date_to } = req.query;
    let sql = `
      SELECT i.*, pt.company_name AS partner_name, pt.billing_cycle,
        CASE WHEN i.status = 'Unpaid' AND i.due_date < date('now') THEN 1 ELSE 0 END AS is_overdue${PAY_COLS}
      FROM invoices i LEFT JOIN partners pt ON pt.id = i.partner_id WHERE 1=1
    `;
    const params = [];
    if (type)       { sql += ' AND i.type = ?';       params.push(type); }
    if (status)     { sql += ' AND i.status = ?';     params.push(status); }
    if (partner_id) { sql += ' AND i.partner_id = ?'; params.push(partner_id); }
    if (date_from)  { sql += ' AND i.date >= ?';      params.push(date_from); }
    if (date_to)    { sql += ' AND i.date <= ?';      params.push(date_to); }
    sql += ' ORDER BY i.date DESC, i.id DESC';
    res.json(db.query(sql, params));
  });

  // ── GET monitoring / AR dashboard ───────────────────────────────
  router.get('/monitoring', (req, res) => {
    const perInvoice = db.query(`
      SELECT i.*, pt.company_name AS partner_name,
        CASE WHEN i.status = 'Unpaid' AND i.due_date < date('now') THEN 1 ELSE 0 END AS is_overdue,
        CAST((julianday('now') - julianday(i.due_date)) AS INTEGER) AS days_overdue${PAY_COLS}
      FROM invoices i JOIN partners pt ON pt.id = i.partner_id
      WHERE i.type = 'Invoice' AND COALESCE(pt.billing_cycle,'per_invoice') != 'soa'
      ORDER BY i.status = 'Unpaid' DESC, i.due_date ASC
    `);
    const soa = db.query(`
      SELECT i.*, pt.company_name AS partner_name,
        CASE WHEN i.status = 'Unpaid' AND i.due_date < date('now') THEN 1 ELSE 0 END AS is_overdue,
        CAST((julianday('now') - julianday(i.due_date)) AS INTEGER) AS days_overdue${PAY_COLS}
      FROM invoices i JOIN partners pt ON pt.id = i.partner_id
      WHERE i.type = 'SOA'
      ORDER BY i.status = 'Unpaid' DESC, i.due_date ASC
    `);
    res.json({ perInvoice, soa });
  });

  // ── GET single invoice/DO/SOA with items ────────────────────────
  router.get('/:id', (req, res) => {
    const invoice = db.queryOne(`
      SELECT i.*, pt.company_name AS partner_name, pt.address AS partner_address,
        pt.pic_name, pt.phone, pt.email AS partner_email,
        pa.label AS outlet_label, pa.address AS outlet_address,
        pa.pic_name AS outlet_pic, pa.phone AS outlet_phone
      FROM invoices i
      LEFT JOIN partners pt ON pt.id = i.partner_id
      LEFT JOIN partner_addresses pa ON pa.id = i.outlet_address_id
      WHERE i.id = ?
    `, [req.params.id]);
    if (!invoice) return res.status(404).json({ error: 'Not found' });

    const items = db.query(`
      SELECT ii.*, p.item_series, p.variation, b.name AS brand_name, b.color AS brand_color
      FROM invoice_items ii
      LEFT JOIN products p ON p.id = ii.product_id
      LEFT JOIN brands   b ON b.id = p.brand_id
      WHERE ii.invoice_id = ?
      ORDER BY ii.id ASC
    `, [req.params.id]);

    res.json({ ...invoice, items });
  });

  // ── POST generate Invoice from selected sale rows ───────────────
  router.post('/generate-invoice', (req, res) => {
    const { partner_id, sale_ids, notes, invoice_date, outlet_address_id } = req.body;
    if (!partner_id || !sale_ids?.length) return res.status(400).json({ error: 'partner_id and sale_ids required' });
    const cr = parseCredits(req.body.credits);
    if (cr.error) return res.status(400).json({ error: cr.error });

    const partner = db.queryOne('SELECT * FROM partners WHERE id = ?', [partner_id]);

    const sales = db.query(`
      SELECT s.*, p.item_series, p.variation, b.name AS brand_name
      FROM sales s JOIN products p ON p.id = s.product_id JOIN brands b ON b.id = p.brand_id
      WHERE s.id IN (${sale_ids.map(()=>'?').join(',')}) AND s.partner_id = ? AND s.invoice_id IS NULL
    `, [...sale_ids, partner_id]);

    if (sales.length === 0) return res.status(400).json({ error: 'No eligible sales found (already invoiced or mismatched partner)' });
    // SG sales are in SGD and MY sales in MYR — one invoice can only carry one currency.
    if (new Set(sales.map(r => r.market || 'SG')).size > 1) {
      return res.status(400).json({ error: 'These sales are from both SG (SGD) and MY (RM). Generate a separate invoice for each market.' });
    }

    const subtotal = sales.reduce((s, row) => s + row.qty * row.unit_price, 0);
    const discount = sales.reduce((s, row) => s + (row.platform_fee_amt || 0), 0);
    const specialDiscount = sales.reduce((s, row) => s + (row.special_discount_amt || 0), 0);
    const shipping = sales.reduce((s, row) => s + (row.shipping_charged || 0), 0);
    const total    = parseFloat((subtotal - discount + shipping - cr.total).toFixed(2));

    // Defaults to today (standard practice: invoice date = when issued), but can be
    // explicitly back-dated by the user to match the underlying order date if preferred.
    const issueDate = invoice_date || localDateStr();
    const due_date  = addDays(issueDate, partner?.credit_term_days || 7);
    const invoice_number = generateDocNumber('Invoice');

    const result = db.run(`
      INSERT INTO invoices (invoice_number, type, partner_id, date, due_date, market, currency, subtotal, discount, special_discount, shipping, total, status, notes, outlet_address_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `, [invoice_number, 'Invoice', partner_id, issueDate, due_date, sales[0].market||'SG', (sales[0].market==='MY'?'MYR':'SGD'),
        parseFloat(subtotal.toFixed(2)), parseFloat(discount.toFixed(2)), parseFloat(specialDiscount.toFixed(2)), parseFloat(shipping.toFixed(2)), total, 'Unpaid', notes||null, outlet_address_id||null]);

    const invoiceId = result.lastID;

    sales.forEach(row => {
      db.run(
        'INSERT INTO invoice_items (invoice_id, product_id, description, qty, unit_price, line_total, special_discount_amt) VALUES (?,?,?,?,?,?,?)',
        [invoiceId, row.product_id, `${row.brand_name} ${row.item_series}${row.variation?' · '+row.variation:''}`, row.qty, row.unit_price, parseFloat((row.qty*row.unit_price).toFixed(2)), row.special_discount_amt || 0]
      );
      db.run('UPDATE sales SET invoice_id = ? WHERE id = ?', [invoiceId, row.id]);
    });
    insertCreditLines(invoiceId, cr.credits);

    res.status(201).json({ ...db.queryOne('SELECT * FROM invoices WHERE id = ?', [invoiceId]), items_count: sales.length });
  });

  // ── POST generate Delivery Order from selected sale rows ────────
  router.post('/generate-do', (req, res) => {
    const { partner_id, sale_ids, notes, do_date, outlet_address_id } = req.body;
    if (!partner_id || !sale_ids?.length) return res.status(400).json({ error: 'partner_id and sale_ids required' });

    const sales = db.query(`
      SELECT s.*, p.item_series, p.variation, b.name AS brand_name
      FROM sales s JOIN products p ON p.id = s.product_id JOIN brands b ON b.id = p.brand_id
      WHERE s.id IN (${sale_ids.map(()=>'?').join(',')}) AND s.partner_id = ? AND s.do_id IS NULL
    `, [...sale_ids, partner_id]);

    if (sales.length === 0) return res.status(400).json({ error: 'No eligible sales found (already on a DO or mismatched partner)' });

    const issueDate = do_date || localDateStr();
    const do_number = generateDocNumber('Delivery Order');

    const result = db.run(`
      INSERT INTO invoices (invoice_number, type, partner_id, date, market, currency, subtotal, discount, shipping, total, status, notes, outlet_address_id)
      VALUES (?,?,?,?,?,?,0,0,0,0,?,?,?)
    `, [do_number, 'Delivery Order', partner_id, issueDate, sales[0].market||'SG', (sales[0].market==='MY'?'MYR':'SGD'), 'Issued', notes||null, outlet_address_id||null]);

    const doId = result.lastID;

    sales.forEach(row => {
      db.run(
        'INSERT INTO invoice_items (invoice_id, product_id, description, qty, unit_price, line_total) VALUES (?,?,?,?,?,?)',
        [doId, row.product_id, `${row.brand_name} ${row.item_series}${row.variation?' · '+row.variation:''}`, row.qty, row.unit_price, parseFloat((row.qty*row.unit_price).toFixed(2))]
      );
      db.run('UPDATE sales SET do_id = ? WHERE id = ?', [doId, row.id]);
    });

    res.status(201).json({ ...db.queryOne('SELECT * FROM invoices WHERE id = ?', [doId]), items_count: sales.length });
  });

  // ── GET SOA preview (dry-run, no save) ──────────────────────────
  router.get('/soa-preview/:partner_id', (req, res) => {
    const { period_start, period_end, manual_cn_amount } = req.query;
    if (!period_start || !period_end) return res.status(400).json({ error: 'period_start and period_end required' });

    const partner = db.queryOne('SELECT * FROM partners WHERE id = ?', [req.params.partner_id]);
    if (!partner) return res.status(404).json({ error: 'Partner not found' });

    const invoicesInPeriod = db.query(`
      SELECT * FROM invoices
      WHERE partner_id = ? AND type = 'Invoice' AND date >= ? AND date <= ? AND included_in_soa_id IS NULL
      ORDER BY date ASC
    `, [req.params.partner_id, period_start, period_end]);

    let cn = { subtotal: 0, pct: 0, amount: 0 };
    if (partner.discount_type === 'credit_note') {
      // Manual override — for a partner's first SOA in Pawvy App, prior month's
      // sales don't exist in the system yet (e.g. Vanillapup starting July 2026,
      // whose June CN predates the app), so the automatic prior-month calculation
      // has nothing to compute from. Lets the exact known amount be entered
      // instead of the app deriving it from sales it never recorded.
      if (manual_cn_amount !== undefined && manual_cn_amount !== '') {
        cn = { subtotal: null, pct: null, amount: parseFloat(manual_cn_amount) || 0, manual: true };
      } else {
        const prior = priorMonthRange(period_start);
        cn = calcVanillapupCN(req.params.partner_id, prior.start, prior.end);
      }
    }

    const subtotal = invoicesInPeriod.reduce((s,i) => s + (i.total||0), 0);
    const total = parseFloat((subtotal - cn.amount).toFixed(2));

    res.json({ partner, invoices: invoicesInPeriod, cn, subtotal: parseFloat(subtotal.toFixed(2)), total });
  });

  // ── POST generate SOA ────────────────────────────────────────────
  router.post('/generate-soa', (req, res) => {
    const { partner_id, period_start, period_end, period_label, notes, manual_cn_amount } = req.body;
    if (!partner_id || !period_start || !period_end) return res.status(400).json({ error: 'partner_id, period_start, period_end required' });
    const manualCnDesc = String(req.body.manual_cn_description || '').trim().slice(0, 200);
    const cr = parseCredits(req.body.credits);
    if (cr.error) return res.status(400).json({ error: cr.error });

    const partner = db.queryOne('SELECT * FROM partners WHERE id = ?', [partner_id]);
    if (!partner) return res.status(404).json({ error: 'Partner not found' });

    const invoicesInPeriod = db.query(`
      SELECT * FROM invoices
      WHERE partner_id = ? AND type = 'Invoice' AND date >= ? AND date <= ? AND included_in_soa_id IS NULL
      ORDER BY date ASC
    `, [partner_id, period_start, period_end]);

    let cn = { subtotal: 0, pct: 0, amount: 0 };
    if (partner.discount_type === 'credit_note') {
      if (manual_cn_amount !== undefined && manual_cn_amount !== '' && manual_cn_amount !== null) {
        cn = { subtotal: null, pct: null, amount: parseFloat(manual_cn_amount) || 0, manual: true };
        // The accountants see this text next to the credit, so it must say what it is for.
        if (cn.amount > 0 && !manualCnDesc) return res.status(400).json({ error: 'Say what the manual credit note is for (e.g. "Vanillapup rebate for November").' });
      } else {
        const prior = priorMonthRange(period_start);
        cn = calcVanillapupCN(partner_id, prior.start, prior.end);
      }
    }

    const subtotal = parseFloat(invoicesInPeriod.reduce((s,i) => s + (i.total||0), 0).toFixed(2));
    const total = parseFloat((subtotal - cn.amount - cr.total).toFixed(2));

    const issueDate = localDateStr();
    const due_date  = addDays(issueDate, partner?.credit_term_days || 7);
    const soa_number = generateDocNumber('SOA');

    const result = db.run(`
      INSERT INTO invoices (invoice_number, type, partner_id, date, due_date, market, currency, subtotal, discount, shipping, total, status, notes, period_start, period_end)
      VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?,?,?)
    `, [soa_number, 'SOA', partner_id, issueDate, due_date, partner.market||'SG', (partner.market==='MY'?'MYR':'SGD'),
        subtotal, cn.amount, total, 'Unpaid', notes||null, period_start, period_end]);

    const soaId = result.lastID;

    // CN credit line goes FIRST (per requirement: "appears as first-line credit")
    if (cn.amount > 0) {
      const cnDescription = cn.manual
        ? `Credit Note — ${manualCnDesc || 'manual entry (prior to Pawvy App)'}`
        : `Credit Note — ${cn.pct}% on prior month orders (${partner.market==='MY'?'RM':'SGD'} ${cn.subtotal.toFixed(2)})`;
      db.run(
        'INSERT INTO invoice_items (invoice_id, product_id, description, qty, unit_price, line_total) VALUES (?,?,?,?,?,?)',
        [soaId, null, cnDescription, 1, -cn.amount, -cn.amount]
      );
    }

    // One-off credit lines come right after the Vanillapup CN line (if any), before the invoices
    insertCreditLines(soaId, cr.credits);

    invoicesInPeriod.forEach(inv => {
      db.run(
        'INSERT INTO invoice_items (invoice_id, product_id, description, qty, unit_price, line_total) VALUES (?,?,?,?,?,?)',
        [soaId, null, `${inv.invoice_number} (${inv.date})`, 1, inv.total, inv.total]
      );
      db.run('UPDATE invoices SET included_in_soa_id = ? WHERE id = ?', [soaId, inv.id]);
    });

    res.status(201).json({ ...db.queryOne('SELECT * FROM invoices WHERE id = ?', [soaId]), invoices_included: invoicesInPeriod.length, cn, credits_total: cr.total });
  });

  // ── PATCH mark paid / unpaid ─────────────────────────────────────
  // Marking an SOA paid/unpaid also cascades to every invoice it
  // includes (Aug 2026, per KT) — an SOA already tracks exactly which
  // invoices belong to it via included_in_soa_id, so this doesn't need
  // any new schema, just reading that existing link. Only fires when
  // the document being toggled is actually type='SOA' — toggling a
  // regular Invoice or Delivery Order individually works exactly as it
  // did before, completely unchanged.
  //
  // The two directions are handled slightly differently on purpose:
  // - Paid: only cascades to invoices that are currently Unpaid, so an
  //   invoice that was already correctly paid earlier (its own real
  //   paid_date) doesn't get silently overwritten with today's date.
  // - Unpaid (undoing an accidental "mark SOA paid" click): cascades
  //   unconditionally to every included invoice. KT confirmed this
  //   edge case (an invoice paid independently before its SOA was ever
  //   touched, then getting reverted anyway) is rare enough — one
  //   occurrence ever — to not need the extra complexity of tracking
  //   which invoices the cascade itself touched.
  // ── Record a payment (Dec 2026) ────────────────────────────────
  // POST /:id/payments  { paid_at, method, reference, note, proof:{data_url,filename}, also_invoice_ids:[] }
  // Marks the document Paid in FULL (part payments are not supported yet) and keeps one
  // payment row per invoice paid. Ticking other invoices of the same partner records one
  // transfer that pays them all (same date/time/method/reference on each row).
  // An SOA is paid as the invoices inside it, each net of the credits taken off it
  // (see lib/soaAllocation.js). Invoices already Paid before this feature keep their
  // old record untouched.
  router.post('/:id/payments', async (req, res) => {
    try {
      const doc = db.queryOne('SELECT * FROM invoices WHERE id = ?', [req.params.id]);
      if (!doc) return res.status(404).json({ error: 'Not found' });
      if (doc.type === 'Delivery Order') return res.status(400).json({ error: 'A Delivery Order has nothing to pay.' });
      if (doc.status === 'Paid') return res.status(400).json({ error: 'This document is already marked Paid.' });

      const method = String(req.body.method || '');
      if (!PAY_METHODS.includes(method)) return res.status(400).json({ error: 'Please choose a payment method.' });
      const paidAt = parsePaidAt(req.body.paid_at);
      if (!paidAt) return res.status(400).json({ error: 'Payment date and time is not valid (use date and HH:MM or HH:MM:SS).' });
      if (paidAt > new Date(Date.now() + 8 * 3600 * 1000 + 24 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')) {
        return res.status(400).json({ error: 'Payment date is in the future.' });
      }
      const reference = String(req.body.reference || '').trim().slice(0, 200) || null;
      const note = String(req.body.note || '').trim().slice(0, 500) || null;

      // Other invoices paid by the same transfer
      const extraIds = Array.isArray(req.body.also_invoice_ids) ? [...new Set(req.body.also_invoice_ids.map(Number))].filter(n => n && n !== doc.id) : [];
      if (extraIds.length > 20) return res.status(400).json({ error: 'Too many invoices ticked for one payment.' });
      const targets = [doc];
      for (const id of extraIds) {
        const x = db.queryOne('SELECT * FROM invoices WHERE id = ?', [id]);
        if (!x || x.partner_id !== doc.partner_id || x.type === 'Delivery Order' || x.status === 'Paid') {
          return res.status(400).json({ error: 'One of the ticked invoices cannot be paid together with this one.' });
        }
        if (x.currency !== doc.currency) return res.status(400).json({ error: 'Invoices in different currencies cannot be in one payment.' });
        targets.push(x);
      }

      // Work out the rows first so nothing is half-written if something is wrong.
      const rows = [];            // { invoice, soaId|null, amount }
      const markPaid = [];        // invoice ids to set Paid
      for (const t of targets) {
        if (t.type === 'SOA') {
          const alloc = soaAllocation(db, t);
          const unpaid = alloc.invoices.filter(i => i.status === 'Unpaid');
          if (unpaid.length === 0) return res.status(400).json({ error: `${t.invoice_number} has no unpaid invoices inside it.` });
          unpaid.forEach(i => rows.push({ invoiceId: i.id, soaId: t.id, amount: alloc.net.get(i.id), currency: t.currency }));
          unpaid.forEach(i => markPaid.push(i.id));
          markPaid.push(t.id);
        } else {
          rows.push({ invoiceId: t.id, soaId: null, amount: r2(t.total || 0), currency: t.currency });
          markPaid.push(t.id);
        }
      }

      let proofId = null;
      if (req.body.proof && req.body.proof.data_url) {
        proofId = await saveAttachment(db, { dataUrl: req.body.proof.data_url, filename: req.body.proof.filename });
      }

      const seenInBank = req.body.bank_ticked === true || req.body.bank_ticked === 1 || req.body.bank_ticked === '1';
      const groupId = crypto.randomBytes(6).toString('hex');
      const paidDate = paidAt.slice(0, 10);
      db.run('BEGIN');
      try {
        rows.forEach(r => db.run(
          `INSERT INTO payments (group_id, invoice_id, soa_id, paid_at, amount, currency, method, reference, note, proof_attachment_id, bank_ticked, bank_ticked_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
          [groupId, r.invoiceId, r.soaId, paidAt, r.amount, r.currency || 'SGD', method, reference, note, proofId, seenInBank ? 1 : 0, seenInBank ? new Date().toISOString() : null]));
        markPaid.forEach(id => db.run("UPDATE invoices SET status='Paid', paid_date=? WHERE id=?", [paidDate, id]));
        db.run('COMMIT');
      } catch (e) { try { db.run('ROLLBACK'); } catch {} throw e; }

      res.status(201).json({ ok: true, group_id: groupId, paid_at: paidAt, payments: rows.length });
    } catch (e) {
      if (e instanceof AttachmentError) return res.status(400).json({ error: e.message });
      console.error('record payment failed:', e);
      res.status(500).json({ error: 'Could not record the payment.' });
    }
  });

  // Payment history of one document (an SOA shows the payments of its invoices)
  router.get('/:id/payments', (req, res) => {
    const rows = db.query(`
      SELECT p.*, i.invoice_number, a.filename AS proof_filename
      FROM payments p
      JOIN invoices i ON i.id = p.invoice_id
      LEFT JOIN attachments a ON a.id = p.proof_attachment_id
      WHERE p.invoice_id = ? OR p.soa_id = ?
      ORDER BY p.id DESC`, [req.params.id, req.params.id]);
    res.json(rows);
  });

  // Legacy one-click route (kept so nothing else breaks). Now stamps the Singapore date
  // instead of the server's UTC date, which was a day early before 8am. No payment details.
  router.patch('/:id/pay', (req, res) => {
    const doc = db.queryOne('SELECT type FROM invoices WHERE id = ?', [req.params.id]);
    const today = localDateStr();
    db.run("UPDATE invoices SET status='Paid', paid_date=? WHERE id=?", [today, req.params.id]);
    if (doc && doc.type === 'SOA') {
      db.run("UPDATE invoices SET status='Paid', paid_date=? WHERE included_in_soa_id=? AND status='Unpaid'", [today, req.params.id]);
    }
    res.json({ ok: true });
  });
  // Mark unpaid: also voids the recorded payments (kept as a trail, not deleted).
  router.patch('/:id/unpay', (req, res) => {
    const doc = db.queryOne('SELECT type FROM invoices WHERE id = ?', [req.params.id]);
    db.run("UPDATE invoices SET status='Unpaid', paid_date=NULL WHERE id=?", [req.params.id]);
    if (doc && doc.type === 'SOA') {
      db.run("UPDATE invoices SET status='Unpaid', paid_date=NULL WHERE included_in_soa_id=?", [req.params.id]);
    }
    db.run("UPDATE payments SET voided=1, voided_at=CURRENT_TIMESTAMP WHERE voided=0 AND (invoice_id=? OR soa_id=?)", [req.params.id, req.params.id]);
    res.json({ ok: true });
  });

  // ── DELETE void invoice/DO/SOA (unlinks underlying sales) ───────
  router.delete('/:id', (req, res) => {
    const invoice = db.queryOne('SELECT * FROM invoices WHERE id = ?', [req.params.id]);
    if (!invoice) return res.status(404).json({ error: 'Not found' });

    if (invoice.type === 'Invoice') db.run('UPDATE sales SET invoice_id = NULL WHERE invoice_id = ?', [req.params.id]);
    if (invoice.type === 'Delivery Order') db.run('UPDATE sales SET do_id = NULL WHERE do_id = ?', [req.params.id]);
    if (invoice.type === 'SOA') db.run('UPDATE invoices SET included_in_soa_id = NULL WHERE included_in_soa_id = ?', [req.params.id]);

    db.run('DELETE FROM invoice_items WHERE invoice_id = ?', [req.params.id]);
    db.run('DELETE FROM invoices WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
  });

  return router;
};
