const { Router } = require('express');
const ExcelJS = require('exceljs');
const archiver = require('archiver');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { localDateStr } = require('../utils/dates');
const { getRateForDate } = require('../lib/fx');
const { buildPdf } = require('../lib/simplePdf');
const { xlsxBand } = require('../lib/brand');
const { saveAttachment, openAttachment, AttachmentError } = require('../lib/attachments');

// Expense claims (Dec 2026): money KT spends personally for the company is claimed back in one
// claim per quarter / half-year. Record only: there is no approval step. A claim may mix SG and MY
// lines; each RM line is converted to SGD with the exchange rate of that line's own date.
// Expenses are added one at a time (from the phone page or the Expense Claims screen) and wait, unclaimed,
// until KT ticks some of them and generates a claim (stored as lines with claim_id = 0 while unclaimed).
// A generated claim is Submitted straight away; Reimbursed later. (Draft only exists for claims made earlier.)
// Master PIN only (not on the ops whitelist in server/auth.js).

const COMPANY = 'Pawvy SEA Pte Ltd';
const DEFAULT_CATS = ['Marketing', 'Storage', 'Delivery', 'Event', 'Platform Fee', 'Packaging', 'Travel', 'Meals', 'Office & supplies', 'Software', 'Other'];
const n2 = (v) => Math.round(((+v || 0) + Number.EPSILON) * 100) / 100;
const money = (v) => n2(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dText = (iso) => { const [y, m, d] = String(iso || '').slice(0, 10).split('-'); return iso ? `${+d} ${MON[+m - 1]} ${y}` : ''; };
const dtText = (s) => (s ? `${dText(s)} ${String(s).slice(11, 16)}` : '');
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(s));
const safe = (s, n = 50) => String(s || '').replace(/[^A-Za-z0-9 _.-]+/g, '').trim().replace(/\s+/g, ' ').slice(0, n) || 'file';
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

async function bufferOf(body) {
  if (Buffer.isBuffer(body)) return body;
  const chunks = [];
  for await (const c of body) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

module.exports = function(db) {
  const router = Router();

  // ── helpers ─────────────────────────────────────────────────────────
  const getClaim = (id) => db.queryOne('SELECT * FROM expense_claims WHERE id = ?', [id]);

  function linesOf(claimId) {
    const lines = db.query('SELECT * FROM expense_claim_lines WHERE claim_id = ? ORDER BY date, id', [claimId]);
    const rec = db.query(`SELECT r.id, r.line_id, r.attachment_id, a.filename, a.mime, a.size
                          FROM expense_claim_receipts r JOIN attachments a ON a.id = r.attachment_id
                          WHERE r.line_id IN (SELECT id FROM expense_claim_lines WHERE claim_id = ?) ORDER BY r.id`, [claimId]);
    return lines.map((l, i) => ({ ...l, no: i + 1, receipts: rec.filter(r => r.line_id === l.id) }));
  }
  const totalSgd = (lines) => n2(lines.reduce((t, l) => t + (+l.amount_sgd || 0), 0));

  function full(claim) {
    const lines = linesOf(claim.id);
    return { ...claim, lines, total_sgd: totalSgd(lines), missing_receipts: lines.filter(l => !l.receipts.length).map(l => l.no) };
  }

  function nextNumber() {
    const y = localDateStr().slice(0, 4);
    const rows = db.query("SELECT claim_number FROM expense_claims WHERE claim_number LIKE ?", [`EC-${y}-%`]);
    const max = rows.reduce((m, r) => Math.max(m, parseInt(String(r.claim_number).split('-')[2], 10) || 0), 0);
    return `EC-${y}-${String(max + 1).padStart(3, '0')}`;
  }

  // Validates a line body, works out the SGD value. Returns { error } or { values }.
  function lineValues(b) {
    const date = String(b.date || '');
    if (!isDate(date)) return { error: 'Please enter the date on the receipt.' };
    if (date > localDateStr()) return { error: 'The date is in the future.' };
    const category = String(b.category || '').trim().slice(0, 40);
    if (!category) return { error: 'Please choose a category.' };
    const description = String(b.description || '').trim().slice(0, 200);
    if (!description) return { error: 'Please say what it was for.' };
    const amount = n2(parseFloat(b.amount));
    if (!(amount > 0)) return { error: 'The amount must be more than 0.' };
    const market = b.market === 'MY' ? 'MY' : 'SG';
    let fx = null, sgd = amount;
    if (market === 'MY') {
      const r = getRateForDate(db, date);
      if (!r) return { error: 'No RM exchange rate yet. Set one under Settings, Exchange rate (RM per 1 SGD), then try again.' };
      fx = r.myr_per_sgd; sgd = n2(amount / fx);
    }
    return { values: { date, category, description, supplier: String(b.supplier || '').trim().slice(0, 120) || null, market, currency: market === 'MY' ? 'MYR' : 'SGD', amount, fx_rate: fx, amount_sgd: sgd } };
  }

  const editable = (claim, res) => {
    if (!claim) { bad(res, 'Claim not found.', 404); return false; }
    if (claim.status === 'Reimbursed') { bad(res, 'This claim is already reimbursed and locked. Undo the reimbursement first if something must change.'); return false; }
    if (claim.status === 'Submitted') { bad(res, 'This claim is submitted and locked. Reopen it first if something must change.'); return false; }
    return true;
  };

  // ── categories KT can edit himself (kept in app_meta) ───────────────
  const getCats = () => {
    try { const v = JSON.parse(db.queryOne("SELECT value FROM app_meta WHERE key = 'claim_categories'")?.value || 'null'); if (Array.isArray(v) && v.length) return v; } catch { /* fall back */ }
    return DEFAULT_CATS;
  };
  router.get('/categories', (req, res) => res.json({ categories: getCats() }));
  router.put('/categories', (req, res) => {
    const raw = Array.isArray(req.body.categories) ? req.body.categories : [];
    const list = [...new Set(raw.map(x => String(x || '').trim().slice(0, 40)).filter(Boolean))];
    if (!list.length) return bad(res, 'Keep at least one category.');
    if (list.length > 40) return bad(res, 'Too many categories (40 at most).');
    db.run("INSERT INTO app_meta (key, value) VALUES ('claim_categories', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [JSON.stringify(list)]);
    res.json({ categories: list });
  });

  // ── unclaimed expenses (claim_id = 0) ───────────────────────────────
  // These routes must stay above the '/:id' routes.
  const unclaimed = (lid) => db.queryOne('SELECT * FROM expense_claim_lines WHERE id = ? AND claim_id = 0', [lid]);

  router.get('/items', (req, res) => {
    const items = linesOf(0);
    res.json({ items, total_sgd: totalSgd(items) });
  });

  router.post('/items', async (req, res) => {
    try {
      const v = lineValues(req.body);
      if (v.error) return bad(res, v.error);
      const x = v.values;
      const fileIds = await saveFiles(req.body.receipts);
      const r = db.run(`INSERT INTO expense_claim_lines (claim_id, date, category, description, supplier, market, currency, amount, fx_rate, amount_sgd)
                        VALUES (0,?,?,?,?,?,?,?,?,?)`, [x.date, x.category, x.description, x.supplier, x.market, x.currency, x.amount, x.fx_rate, x.amount_sgd]);
      linkReceipts(r.lastID, fileIds);
      res.status(201).json({ id: r.lastID, ...linesOf(0).find(l => l.id === r.lastID) });
    } catch (e) {
      if (e instanceof AttachmentError) return bad(res, e.message);
      console.error('expense add failed:', e); bad(res, 'Could not save the expense.', 500);
    }
  });

  router.put('/items/:lid', async (req, res) => {
    try {
      const l = unclaimed(req.params.lid);
      if (!l) return bad(res, 'That expense is already in a claim (or does not exist). Cancel the claim first to change it.', 404);
      const v = lineValues({ ...l, ...req.body });
      if (v.error) return bad(res, v.error);
      const x = v.values;
      const fileIds = await saveFiles(req.body.receipts);
      if (x.market === 'MY' && l.market === 'MY' && l.date === x.date && l.fx_rate) { x.fx_rate = l.fx_rate; x.amount_sgd = n2(x.amount / l.fx_rate); }
      db.run(`UPDATE expense_claim_lines SET date=?, category=?, description=?, supplier=?, market=?, currency=?, amount=?, fx_rate=?, amount_sgd=? WHERE id=?`,
        [x.date, x.category, x.description, x.supplier, x.market, x.currency, x.amount, x.fx_rate, x.amount_sgd, l.id]);
      linkReceipts(l.id, fileIds);
      res.json(linesOf(0).find(i => i.id === l.id));
    } catch (e) {
      if (e instanceof AttachmentError) return bad(res, e.message);
      console.error('expense update failed:', e); bad(res, 'Could not save the expense.', 500);
    }
  });

  router.delete('/items/:lid', (req, res) => {
    const l = unclaimed(req.params.lid);
    if (!l) return bad(res, 'That expense is already in a claim (or does not exist).', 404);
    db.run('DELETE FROM expense_claim_receipts WHERE line_id = ?', [l.id]);
    db.run('DELETE FROM expense_claim_lines WHERE id = ?', [l.id]);
    res.json({ ok: true });
  });

  router.delete('/items/:lid/receipts/:rid', (req, res) => {
    const l = unclaimed(req.params.lid);
    if (!l) return bad(res, 'That expense is already in a claim (or does not exist).', 404);
    db.run('DELETE FROM expense_claim_receipts WHERE id = ? AND line_id = ?', [req.params.rid, l.id]);
    res.json({ ok: true });
  });

  // Tick some unclaimed expenses and make a claim from them. The claim is Submitted straight away.
  router.post('/generate', (req, res) => {
    const ids = [...new Set((Array.isArray(req.body.line_ids) ? req.body.line_ids : []).map(Number))].filter(Boolean);
    if (!ids.length) return bad(res, 'Tick at least one expense first.');
    const lines = ids.map(unclaimed);
    if (lines.some(l => !l)) return bad(res, 'One of the ticked expenses is no longer unclaimed. Refresh the page and tick again.', 409);
    const missing = lines.filter(l => receiptCount(l.id) === 0);
    if (missing.length && req.body.allow_missing_receipts !== true) {
      return res.status(409).json({ error: `${missing.length} ticked expense${missing.length === 1 ? ' has' : 's have'} no receipt attached.`, missing_ids: missing.map(l => l.id) });
    }
    const dates = lines.map(l => l.date).sort();
    const from = dates[0], to = dates[dates.length - 1];
    const range = from === to ? dText(from) : `${dText(from)} - ${dText(to)}`;
    const title = String(req.body.title || '').trim().slice(0, 120) || `Expense claim ${range}`;
    const now = `${localDateStr()} ${new Date(Date.now() + 8 * 3600e3).toISOString().slice(11, 19)}`;
    db.run('BEGIN');
    try {
      const r = db.run(`INSERT INTO expense_claims (claim_number, title, claimant, period_from, period_to, notes, status, submitted_at)
                        VALUES (?,?,?,?,?,?, 'Submitted', ?)`,
        [nextNumber(), title, String(req.body.claimant || 'KT Goh').trim().slice(0, 80) || 'KT Goh', from, to, String(req.body.notes || '').trim().slice(0, 500) || null, now]);
      ids.forEach(id => db.run('UPDATE expense_claim_lines SET claim_id = ? WHERE id = ? AND claim_id = 0', [r.lastID, id]));
      db.run('COMMIT');
      res.status(201).json(full(getClaim(r.lastID)));
    } catch (e) { try { db.run('ROLLBACK'); } catch {} console.error('generate claim failed:', e); bad(res, 'Could not generate the claim.', 500); }
  });

  // ── list / create / read / update / delete ─────────────────────────
  router.get('/', (req, res) => {
    const rows = db.query(`SELECT c.*, COUNT(l.id) AS line_count, COALESCE(SUM(l.amount_sgd),0) AS total_sgd
                           FROM expense_claims c LEFT JOIN expense_claim_lines l ON l.claim_id = c.id
                           GROUP BY c.id ORDER BY c.id DESC`);
    res.json(rows.map(r => ({ ...r, total_sgd: n2(r.total_sgd) })));
  });

  router.post('/', (req, res) => {
    const title = String(req.body.title || '').trim().slice(0, 120);
    if (!title) return bad(res, 'Please give the claim a title, for example "Expense claim Q4 2026".');
    const from = req.body.period_from || null, to = req.body.period_to || null;
    if ((from && !isDate(from)) || (to && !isDate(to))) return bad(res, 'The period dates are not valid.');
    if (from && to && from > to) return bad(res, 'The period start is after its end.');
    const r = db.run(`INSERT INTO expense_claims (claim_number, title, claimant, period_from, period_to, notes, status)
                      VALUES (?,?,?,?,?,?, 'Draft')`,
      [nextNumber(), title, String(req.body.claimant || 'KT Goh').trim().slice(0, 80) || 'KT Goh', from, to, String(req.body.notes || '').trim().slice(0, 500) || null]);
    res.status(201).json(full(getClaim(r.lastID)));
  });

  router.get('/:id', (req, res) => {
    const c = getClaim(req.params.id);
    if (!c) return bad(res, 'Claim not found.', 404);
    res.json(full(c));
  });

  router.put('/:id', (req, res) => {
    const c = getClaim(req.params.id);
    if (!c) return bad(res, 'Claim not found.', 404);
    if (c.status === 'Reimbursed') return bad(res, 'This claim is already reimbursed and locked. Undo the reimbursement first if something must change.');
    const title = String(req.body.title ?? c.title).trim().slice(0, 120);
    if (!title) return bad(res, 'Please give the claim a title.');
    const from = req.body.period_from === undefined ? c.period_from : (req.body.period_from || null);
    const to = req.body.period_to === undefined ? c.period_to : (req.body.period_to || null);
    if ((from && !isDate(from)) || (to && !isDate(to))) return bad(res, 'The period dates are not valid.');
    if (from && to && from > to) return bad(res, 'The period start is after its end.');
    db.run('UPDATE expense_claims SET title=?, claimant=?, period_from=?, period_to=?, notes=? WHERE id=?',
      [title, String(req.body.claimant ?? c.claimant).trim().slice(0, 80) || 'KT Goh', from, to,
        req.body.notes === undefined ? c.notes : (String(req.body.notes).trim().slice(0, 500) || null), c.id]);
    res.json(full(getClaim(c.id)));
  });

  router.delete('/:id', (req, res) => {
    const c = getClaim(req.params.id);
    if (!c) return bad(res, 'Claim not found.', 404);
    if (c.status !== 'Draft') return bad(res, 'Only a Draft claim can be deleted. Reopen it first if it was submitted.');
    db.run('BEGIN');
    try {
      db.run('DELETE FROM expense_claim_receipts WHERE line_id IN (SELECT id FROM expense_claim_lines WHERE claim_id = ?)', [c.id]);
      db.run('DELETE FROM expense_claim_lines WHERE claim_id = ?', [c.id]);
      db.run('DELETE FROM expense_claims WHERE id = ?', [c.id]);
      db.run('COMMIT');
    } catch (e) { try { db.run('ROLLBACK'); } catch {} throw e; }
    res.json({ ok: true });
  });

  // ── lines ───────────────────────────────────────────────────────────
  // Files are saved first, so a bad file refuses the whole line instead of leaving half a line behind.
  async function saveFiles(list) {
    const ids = [];
    for (const f of (Array.isArray(list) ? list : []).slice(0, 10)) {
      if (!f || !f.data_url) continue;
      ids.push(await saveAttachment(db, { dataUrl: f.data_url, filename: f.filename }));
    }
    return ids;
  }
  const linkReceipts = (lineId, ids) => ids.forEach(a => db.run('INSERT INTO expense_claim_receipts (line_id, attachment_id) VALUES (?,?)', [lineId, a]));
  const receiptCount = (lineId) => db.queryOne('SELECT COUNT(*) AS n FROM expense_claim_receipts WHERE line_id = ?', [lineId]).n;

  router.post('/:id/lines', async (req, res) => {
    try {
      const c = getClaim(req.params.id);
      if (!editable(c, res)) return;
      const v = lineValues(req.body);
      if (v.error) return bad(res, v.error);
      const x = v.values;
      const fileIds = await saveFiles(req.body.receipts);
      const r = db.run(`INSERT INTO expense_claim_lines (claim_id, date, category, description, supplier, market, currency, amount, fx_rate, amount_sgd)
                        VALUES (?,?,?,?,?,?,?,?,?,?)`, [c.id, x.date, x.category, x.description, x.supplier, x.market, x.currency, x.amount, x.fx_rate, x.amount_sgd]);
      linkReceipts(r.lastID, fileIds);
      res.status(201).json(full(getClaim(c.id)));
    } catch (e) {
      if (e instanceof AttachmentError) return bad(res, e.message);
      console.error('claim line failed:', e); bad(res, 'Could not save the line.', 500);
    }
  });

  router.put('/:id/lines/:lid', async (req, res) => {
    try {
      const c = getClaim(req.params.id);
      if (!editable(c, res)) return;
      const l = db.queryOne('SELECT * FROM expense_claim_lines WHERE id = ? AND claim_id = ?', [req.params.lid, c.id]);
      if (!l) return bad(res, 'Line not found.', 404);
      const v = lineValues({ ...l, ...req.body });
      if (v.error) return bad(res, v.error);
      const x = v.values;
      // Keep the rate already stamped when the date and market are unchanged.
      const fileIds = await saveFiles(req.body.receipts);
      if (x.market === 'MY' && l.market === 'MY' && l.date === x.date && l.fx_rate) { x.fx_rate = l.fx_rate; x.amount_sgd = n2(x.amount / l.fx_rate); }
      db.run(`UPDATE expense_claim_lines SET date=?, category=?, description=?, supplier=?, market=?, currency=?, amount=?, fx_rate=?, amount_sgd=? WHERE id=?`,
        [x.date, x.category, x.description, x.supplier, x.market, x.currency, x.amount, x.fx_rate, x.amount_sgd, l.id]);
      linkReceipts(l.id, fileIds);
      res.json(full(getClaim(c.id)));
    } catch (e) {
      if (e instanceof AttachmentError) return bad(res, e.message);
      console.error('claim line update failed:', e); bad(res, 'Could not save the line.', 500);
    }
  });

  router.delete('/:id/lines/:lid', (req, res) => {
    const c = getClaim(req.params.id);
    if (!editable(c, res)) return;
    db.run('DELETE FROM expense_claim_receipts WHERE line_id = ?', [req.params.lid]);
    db.run('DELETE FROM expense_claim_lines WHERE id = ? AND claim_id = ?', [req.params.lid, c.id]);
    res.json(full(getClaim(c.id)));
  });

  router.delete('/:id/lines/:lid/receipts/:rid', (req, res) => {
    const c = getClaim(req.params.id);
    if (!editable(c, res)) return;
    db.run('DELETE FROM expense_claim_receipts WHERE id = ? AND line_id = ?', [req.params.rid, req.params.lid]);
    res.json(full(getClaim(c.id)));
  });

  // ── status changes ──────────────────────────────────────────────────
  router.post('/:id/submit', (req, res) => {
    const c = getClaim(req.params.id);
    if (!c) return bad(res, 'Claim not found.', 404);
    if (c.status !== 'Draft') return bad(res, `This claim is already ${c.status}.`);
    const f = full(c);
    if (!f.lines.length) return bad(res, 'Add at least one line before submitting.');
    if (f.missing_receipts.length && req.body.allow_missing_receipts !== true) {
      return res.status(409).json({ error: `Line ${f.missing_receipts.join(', ')} ha${f.missing_receipts.length === 1 ? 's' : 've'} no receipt attached.`, missing_receipts: f.missing_receipts });
    }
    db.run("UPDATE expense_claims SET status='Submitted', submitted_at=? WHERE id=?", [`${localDateStr()} ${new Date(Date.now() + 8 * 3600e3).toISOString().slice(11, 19)}`, c.id]);
    res.json(full(getClaim(c.id)));
  });

  // Cancel a claim that is not reimbursed: its expenses go back to the unclaimed list.
  router.post('/:id/cancel', (req, res) => {
    const c = getClaim(req.params.id);
    if (!c) return bad(res, 'Claim not found.', 404);
    if (c.status === 'Reimbursed') return bad(res, 'A reimbursed claim cannot be cancelled. Undo the reimbursement first.');
    db.run('BEGIN');
    try {
      db.run('UPDATE expense_claim_lines SET claim_id = 0 WHERE claim_id = ?', [c.id]);
      db.run('DELETE FROM expense_claims WHERE id = ?', [c.id]);
      db.run('COMMIT');
    } catch (e) { try { db.run('ROLLBACK'); } catch {} throw e; }
    res.json({ ok: true });
  });

  router.post('/:id/reopen', (req, res) => {
    const c = getClaim(req.params.id);
    if (!c) return bad(res, 'Claim not found.', 404);
    if (c.status !== 'Submitted') return bad(res, 'Only a Submitted claim can be reopened.');
    db.run("UPDATE expense_claims SET status='Draft', submitted_at=NULL WHERE id=?", [c.id]);
    res.json(full(getClaim(c.id)));
  });

  router.post('/:id/reimburse', (req, res) => {
    const c = getClaim(req.params.id);
    if (!c) return bad(res, 'Claim not found.', 404);
    if (c.status !== 'Submitted') return bad(res, c.status === 'Draft' ? 'Submit the claim first.' : 'This claim is already reimbursed.');
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(req.body.paid_at || '').trim());
    if (!m || !isDate(`${m[1]}-${m[2]}-${m[3]}`) || +m[4] > 23 || +m[5] > 59) return bad(res, 'The reimbursement date and time are not valid.');
    const paidAt = `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6] || '00'}`;
    if (paidAt.slice(0, 10) > new Date(Date.now() + 8 * 3600e3 + 86400e3).toISOString().slice(0, 10)) return bad(res, 'The date is in the future.');
    const amount = n2(parseFloat(req.body.amount));
    if (!(amount > 0)) return bad(res, 'Please enter the amount reimbursed (SGD).');
    db.run("UPDATE expense_claims SET status='Reimbursed', reimbursed_at=?, reimbursed_amount=?, reimbursed_reference=? WHERE id=?",
      [paidAt, amount, String(req.body.reference || '').trim().slice(0, 200) || null, c.id]);
    res.json(full(getClaim(c.id)));
  });

  router.post('/:id/unreimburse', (req, res) => {
    const c = getClaim(req.params.id);
    if (!c) return bad(res, 'Claim not found.', 404);
    if (c.status !== 'Reimbursed') return bad(res, 'This claim is not reimbursed.');
    db.run("UPDATE expense_claims SET status='Submitted', reimbursed_at=NULL, reimbursed_amount=NULL, reimbursed_reference=NULL WHERE id=?", [c.id]);
    res.json(full(getClaim(c.id)));
  });

  // ── claim pack: summary PDF (with receipts), lines Excel, receipts ZIP ──
  const periodText = (c) => (c.period_from || c.period_to ? `${dText(c.period_from) || '...'} to ${dText(c.period_to) || '...'}` : '');
  const rateText = (l) => (l.market === 'MY' ? `RM ${Number(l.fx_rate).toFixed(4)} per SGD` : '');

  function byCategory(lines) {
    const m = new Map();
    lines.forEach(l => m.set(l.category, n2((m.get(l.category) || 0) + l.amount_sgd)));
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }

  async function summaryPdf(f) {
    const blocks = [];
    blocks.push({ type: 'heading', text: 'Claim lines' });
    blocks.push({ type: 'table', fontSize: 8,
      columns: [{ label: '#', w: 0.4 }, { label: 'Date', w: 1.1 }, { label: 'Category', w: 1.1 }, { label: 'What it was for', w: 3 }, { label: 'Supplier', w: 1.5 }, { label: 'Amount', w: 1.2, align: 'right' }, { label: 'Rate', w: 1.2 }, { label: 'SGD', w: 1, align: 'right' }, { label: 'Receipts', w: 0.7, align: 'right' }],
      rows: f.lines.map(l => [String(l.no), dText(l.date), l.category, l.description, l.supplier || '', `${l.currency === 'MYR' ? 'RM' : 'SGD'} ${money(l.amount)}`, l.market === 'MY' ? Number(l.fx_rate).toFixed(4) : '', money(l.amount_sgd), String(l.receipts.length)]),
      foot: ['', '', '', 'Total claimed (SGD)', '', '', '', money(f.total_sgd), ''] });
    blocks.push({ type: 'heading', text: 'By category' });
    blocks.push({ type: 'kv', rows: byCategory(f.lines).map(([k, v]) => [k, `SGD ${money(v)}`]) });
    if (f.lines.some(l => l.market === 'MY')) blocks.push({ type: 'note', text: 'RM lines are converted to SGD with the exchange rate (RM per 1 SGD) of the date on each receipt.' });
    if (f.status === 'Reimbursed') {
      blocks.push({ type: 'heading', text: 'Reimbursement' });
      blocks.push({ type: 'kv', rows: [
        ['Reimbursed on', dtText(f.reimbursed_at)],
        ['Amount reimbursed (SGD)', money(f.reimbursed_amount)],
        ['Bank reference', f.reimbursed_reference || '-'],
        ...(Math.abs(n2(f.reimbursed_amount) - f.total_sgd) > 0.005 ? [['Difference to claim total', money(n2(f.reimbursed_amount) - f.total_sgd), true]] : []),
      ] });
    }
    if (f.notes) blocks.push({ type: 'note', text: `Note: ${f.notes}` });
    return buildPdf({
      title: 'EXPENSE CLAIM', dateLabel: dText(localDateStr()),
      subtitle: `${f.claim_number} - ${f.title}`,
      meta: [`Claimant: ${f.claimant}`, `Claim against: ${COMPANY}`, ...(periodText(f) ? [`Period: ${periodText(f)}`] : []), `Status: ${f.status}`, `${f.lines.length} line${f.lines.length === 1 ? '' : 's'}, ${f.lines.reduce((t, l) => t + l.receipts.length, 0)} receipt file(s)`],
      landscape: true, footer: `${COMPANY} - ${f.claim_number}`, blocks,
    });
  }

  async function claimPdf(f) {
    const base = await PDFDocument.load(await summaryPdf(f));
    const font = await base.embedFont(StandardFonts.HelveticaBold);
    const reg = await base.embedFont(StandardFonts.Helvetica);
    const navy = rgb(0x14 / 255, 0x21 / 255, 0x3d / 255), orange = rgb(0xf3 / 255, 0x6f / 255, 0x4a / 255);
    const W = 595.28, H = 841.89, M = 36;
    const total = f.lines.reduce((t, l) => t + l.receipts.length, 0);
    let k = 0;
    for (const l of f.lines) {
      for (let i = 0; i < l.receipts.length; i++) {
        k++;
        const r = l.receipts[i];
        const o = await openAttachment(db, r.attachment_id);
        const caption = `Receipt ${k} of ${total}  |  Line ${l.no}: ${l.category} - ${l.description}`.slice(0, 95);
        const sub = `${dText(l.date)}  |  ${l.currency === 'MYR' ? 'RM' : 'SGD'} ${money(l.amount)}${l.market === 'MY' ? ` = SGD ${money(l.amount_sgd)}` : ''}  |  ${f.claim_number}`;
        const page = base.addPage([W, H]);
        page.drawRectangle({ x: 0, y: H - 52, width: W, height: 52, color: navy });
        page.drawText(caption.replace(/[^\x20-\x7E]/g, '?'), { x: M, y: H - 24, size: 10, font, color: rgb(1, 1, 1) });
        page.drawText(sub.replace(/[^\x20-\x7E]/g, '?'), { x: M, y: H - 40, size: 8.5, font: reg, color: orange });
        page.drawRectangle({ x: 0, y: 0, width: W, height: 8, color: orange });
        const box = { x: M, y: 24, w: W - 2 * M, h: H - 52 - 24 - 16 };
        const fit = (w, h) => { const s = Math.min(box.w / w, box.h / h, 1.6); return { w: w * s, h: h * s, x: box.x + (box.w - w * s) / 2, y: box.y + box.h - h * s }; };
        try {
          if (!o) throw new Error('missing');
          const bytes = await bufferOf(o.body);
          if (o.mime === 'application/pdf') {
            const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
            const pages = [];
            for (const pi of src.getPageIndices()) {
              if (!src.getPage(pi).node.Contents()) continue;   // a blank page has nothing to show
              pages.push((await base.embedPdf(src, [pi]))[0]);
            }
            if (!pages.length) throw new Error('empty pdf');
            // first page on this page; further pages each get their own receipt page
            const d1 = fit(pages[0].width, pages[0].height);
            page.drawPage(pages[0], { x: d1.x, y: d1.y, width: d1.w, height: d1.h });
            for (let p = 1; p < pages.length; p++) {
              const pg = base.addPage([W, H]);
              pg.drawRectangle({ x: 0, y: H - 52, width: W, height: 52, color: navy });
              pg.drawText(`${caption} (page ${p + 1} of ${pages.length})`.slice(0, 100).replace(/[^\x20-\x7E]/g, '?'), { x: M, y: H - 30, size: 10, font, color: rgb(1, 1, 1) });
              pg.drawRectangle({ x: 0, y: 0, width: W, height: 8, color: orange });
              const dd = fit(pages[p].width, pages[p].height);
              pg.drawPage(pages[p], { x: dd.x, y: dd.y, width: dd.w, height: dd.h });
            }
          } else {
            const sharp = require('sharp');
            const jpg = await sharp(bytes).rotate().jpeg({ quality: 88 }).toBuffer();
            const img = await base.embedJpg(jpg);
            const d = fit(img.width, img.height);
            page.drawImage(img, { x: d.x, y: d.y, width: d.w, height: d.h });
          }
        } catch (e) {
          page.drawText('This receipt file could not be added to the PDF. It is in the receipts ZIP.', { x: M, y: H / 2, size: 11, font: reg, color: navy });
        }
      }
    }
    return Buffer.from(await base.save());
  }

  async function linesXlsx(f) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Claim lines');
    ws.columns = [{ width: 5 }, { width: 14 }, { width: 18 }, { width: 42 }, { width: 22 }, { width: 10 }, { width: 14 }, { width: 20 }, { width: 15 }, { width: 34 }];
    ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
    ws.addRow([]); ws.addRow([]);
    xlsxBand(ws, 1, `${COMPANY} - Expense claim ${f.claim_number}`, `${f.title} - Claimant ${f.claimant}${periodText(f) ? ' - ' + periodText(f) : ''} - Status ${f.status}`, 10);
    ws.addRow([]);
    const head = ws.addRow(['#', 'Date', 'Category', 'What it was for', 'Supplier', 'Currency', 'Amount', 'Rate (RM per SGD)', 'Amount SGD', 'Receipt files']);
    head.font = { name: 'Arial', bold: true, size: 10 };
    head.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8ECF3' } }; });
    const first = head.number + 1;
    f.lines.forEach(l => {
      const r = ws.addRow([l.no, dText(l.date), l.category, l.description, l.supplier || '', l.currency, l.amount, l.market === 'MY' ? l.fx_rate : null, l.amount_sgd, l.receipts.map(x => x.filename).join(', ')]);
      r.font = { name: 'Arial', size: 10 };
      r.getCell(7).numFmt = '#,##0.00'; r.getCell(8).numFmt = '0.0000'; r.getCell(9).numFmt = '#,##0.00';
    });
    const last = first + f.lines.length - 1;
    const tot = ws.addRow(['', '', '', 'Total claimed (SGD)', '', '', '', '', f.lines.length ? { formula: `SUM(I${first}:I${last})`, result: f.total_sgd } : 0, '']);
    tot.font = { name: 'Arial', bold: true, size: 10 }; tot.getCell(9).numFmt = '#,##0.00';
    ws.addRow([]);
    ws.addRow(['', '', 'By category']).font = { name: 'Arial', bold: true, size: 10 };
    byCategory(f.lines).forEach(([k, v]) => { const r = ws.addRow(['', '', k, '', '', '', '', '', v]); r.font = { name: 'Arial', size: 10 }; r.getCell(9).numFmt = '#,##0.00'; });
    if (f.status === 'Reimbursed') {
      ws.addRow([]);
      ws.addRow(['', '', 'Reimbursed on', dtText(f.reimbursed_at)]).font = { name: 'Arial', size: 10 };
      ws.addRow(['', '', 'Amount reimbursed (SGD)', '', '', '', '', '', f.reimbursed_amount]).font = { name: 'Arial', size: 10 };
      ws.addRow(['', '', 'Bank reference', f.reimbursed_reference || '']).font = { name: 'Arial', size: 10 };
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  router.get('/:id/pack/:fmt', async (req, res) => {
    try {
      const c = getClaim(req.params.id);
      if (!c) return bad(res, 'Claim not found.', 404);
      const f = full(c);
      if (!f.lines.length) return bad(res, 'This claim has no lines yet.');
      const base = `${safe(f.claim_number)} ${safe(f.title, 40)}`;
      if (req.params.fmt === 'pdf') {
        const buf = await claimPdf(f);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${base} - claim with receipts.pdf"`);
        return res.end(buf);
      }
      if (req.params.fmt === 'xlsx') {
        const buf = await linesXlsx(f);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${base} - lines.xlsx"`);
        return res.end(buf);
      }
      if (req.params.fmt === 'zip') {
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${base} - receipts.zip"`);
        const zip = archiver('zip', { zlib: { level: 6 } });
        zip.on('error', () => { try { res.end(); } catch {} });
        zip.pipe(res);
        for (const l of f.lines) {
          for (let i = 0; i < l.receipts.length; i++) {
            const o = await openAttachment(db, l.receipts[i].attachment_id);
            if (!o) continue;
            const ext = (String(l.receipts[i].filename).match(/\.(\w{2,4})$/) || [])[1] || (o.mime === 'application/pdf' ? 'pdf' : 'jpg');
            const name = `${String(l.no).padStart(2, '0')}${l.receipts.length > 1 ? String.fromCharCode(97 + i) : ''} - ${l.date} - ${safe(l.description, 40)}.${ext}`;
            zip.append(await bufferOf(o.body), { name });
          }
        }
        return zip.finalize();
      }
      bad(res, 'Unknown format.');
    } catch (e) {
      console.error('claim pack failed:', e);
      if (!res.headersSent) bad(res, 'Could not build the claim pack.', 500);
    }
  });

  return router;
};
