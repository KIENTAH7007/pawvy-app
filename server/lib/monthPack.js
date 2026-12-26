// Monthly Sales Pack: what was billed, what was paid and what is still owed,
// for one market and one month. It is read from the same invoices and payment
// records as the QuickBooks files, but counts a statement of account (SOA) once
// instead of the invoices inside it, and adds the opening/closing unpaid
// balance. Used for the owner's own month-end check against the bank statement.
//
//   opening unpaid + issued in the month - received in the month = closing unpaid
//
// "Counted" documents: invoices that are NOT inside an SOA, and SOAs. Delivery
// orders and cancelled/void documents are left out.
const { r2 } = require('./soaAllocation');
const { localDateStr } = require('../utils/dates');

const OUT = `('Cancelled','Void','Voided')`;

function buildPack(db, month, market) {
  const from = `${month}-01`;
  const nextMonth = (() => { const [y, m] = month.split('-').map(Number); return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`; })();
  const cur = market === 'MY' ? 'MYR' : 'SGD';

  const docs = db.query(`
    SELECT i.id, i.invoice_number, i.type, i.date, i.due_date, i.total, i.status, i.paid_date, i.market,
           pt.company_name AS partner
    FROM invoices i LEFT JOIN partners pt ON pt.id = i.partner_id
    WHERE i.market = ? AND COALESCE(i.status,'') NOT IN ${OUT}
      AND ((i.type = 'SOA') OR (i.type = 'Invoice' AND i.included_in_soa_id IS NULL))
      AND i.date < ?
    ORDER BY i.date, i.id`, [market, nextMonth]);

  // Payments belonging to each counted document
  const pays = db.query(`
    SELECT p.id, p.group_id, p.invoice_id, p.soa_id, p.paid_at, p.amount, p.method, p.reference, p.bank_ticked
    FROM payments p WHERE p.voided = 0 ORDER BY p.paid_at, p.id`);
  const byDoc = new Map();
  pays.forEach(p => {
    const key = p.soa_id || p.invoice_id;
    if (!byDoc.has(key)) byDoc.set(key, []);
    byDoc.get(key).push(p);
  });

  // paid amount of a document up to (not including) a date, from payment records;
  // documents marked Paid before payment records existed use their paid date.
  function paidBefore(doc, limit) {
    const recs = byDoc.get(doc.id) || [];
    if (recs.length) return r2(recs.filter(p => p.paid_at < `${limit} 00:00:00`).reduce((t, p) => t + p.amount, 0));
    if (doc.status === 'Paid') return (doc.paid_date || doc.date) < limit ? r2(doc.total) : 0;
    return 0;
  }

  let opening = 0, issuedTotal = 0, closing = 0;
  const issued = [], open = [];
  docs.forEach(d => {
    const total = r2(d.total || 0);
    if (d.date < from) opening += total - paidBefore(d, from);
    else { issuedTotal += total; issued.push({ doc: d.invoice_number, type: d.type === 'SOA' ? 'SOA' : 'Invoice', date: d.date, partner: d.partner || '', total }); }
    const paid = paidBefore(d, nextMonth);
    const bal = r2(total - paid);
    closing += bal;
    if (bal > 0.004) {
      const today = localDateStr();
      open.push({ doc: d.invoice_number, partner: d.partner || '', due: d.due_date || d.date, total, paid, balance: bal,
        status: d.due_date && d.due_date < today ? 'Overdue' : 'Not due yet' });
    }
  });
  opening = r2(opening);

  // Received in the month: grouped so one transfer paying several invoices is one line.
  const received = [];
  const seen = new Map();
  const docById = new Map(docs.map(d => [d.id, d]));
  pays.filter(p => p.paid_at >= `${from} 00:00:00` && p.paid_at < `${nextMonth} 00:00:00`).forEach(p => {
    const doc = docById.get(p.soa_id || p.invoice_id);
    if (!doc) return;                       // belongs to another market
    const key = p.group_id ? `${p.group_id}|${doc.id}` : `p${p.id}`;
    if (seen.has(key)) {
      const row = seen.get(key); row.amount = r2(row.amount + p.amount); row.ids.push(p.id); return;
    }
    const row = { ids: [p.id], date: p.paid_at, partner: doc.partner || '', method: p.method, reference: p.reference || '',
      applied: doc.invoice_number, amount: r2(p.amount), ticked: !!p.bank_ticked, docId: doc.id };
    seen.set(key, row); received.push(row);
  });
  // Documents marked Paid before payment records existed: show them so the total ties out
  docs.forEach(d => {
    if ((byDoc.get(d.id) || []).length || d.status !== 'Paid') return;
    const when = d.paid_date || d.date;
    if (when >= from && when < nextMonth) received.push({ ids: [], date: `${when} 00:00:00`, partner: d.partner || '', method: '(no payment record)', reference: '', applied: d.invoice_number, amount: r2(d.total), ticked: null, docId: d.id });
  });
  received.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const receivedTotal = r2(received.reduce((t, r) => t + r.amount, 0));
  const matched = r2(received.filter(r => r.ticked).reduce((t, r) => t + r.amount, 0));
  const listTotal = r2(open.reduce((t, o) => t + o.balance, 0));
  closing = r2(closing); issuedTotal = r2(issuedTotal);
  const calc = r2(opening + issuedTotal - receivedTotal);

  return {
    month, market, currency: cur,
    opening, issued_total: issuedTotal, received_total: receivedTotal, closing,
    matched, unmatched: r2(receivedTotal - matched),
    ties: Math.abs(calc - closing) < 0.011 && Math.abs(listTotal - closing) < 0.011,
    calc_closing: calc, outstanding_total: listTotal,
    issued, received, open,
  };
}

module.exports = { buildPack };
