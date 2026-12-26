// Customer credits and rebates for the profit figures (Dec 2026).
//
// A credit given to a customer (return, goodwill, promo support, the Vanillapup
// month-end rebate) is typed in when an invoice or SOA is generated. It lowers
// what the customer pays but never touches the recorded sales, so profit built
// from sales alone ignored it. This reads those same credit lines so the P&L and
// the dashboard can take them off, in the month of the document that gives them
// (the invoice date or SOA date), which is also the month OTCM's files use.
//
// What counts:
//   • credit lines on an Invoice or an SOA (invoice_items.is_credit = 1)
//   • the automatic rebate "Credit Note" amount on an SOA (invoices.discount on type SOA)
// What does not: the ordinary tier discount on an invoice (invoices.discount on
// type Invoice), and the invoice lines an SOA merely lists.
const { getRateForDate } = require('./fx');

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// mode 'native' = the document's own currency (use with ONE market);
// mode 'sgd'    = MYR documents converted at the rate for the document date.
function customerCredits(db, { from, to, market, mode }) {
  const lo = from || '0000-01-01';
  const hi = to || '9999-12-31';
  const mk = market ? 'AND i.market = ?' : '';
  const base = market ? [lo, hi, market] : [lo, hi];
  const live = `COALESCE(i.status,'') NOT IN ('Cancelled','Void','Voided')`;

  const lines = db.query(`
    SELECT i.invoice_number AS doc_no, i.type AS doc_type, i.date, i.market, i.currency,
           pt.company_name AS customer, ii.description AS description, -ii.line_total AS amount
    FROM invoice_items ii
    JOIN invoices i ON i.id = ii.invoice_id
    LEFT JOIN partners pt ON pt.id = i.partner_id
    WHERE ii.is_credit = 1 AND i.type IN ('Invoice','SOA') AND ${live}
      AND i.date >= ? AND i.date <= ? ${mk}`, base);

  const rebates = db.query(`
    SELECT i.invoice_number AS doc_no, i.type AS doc_type, i.date, i.market, i.currency,
           pt.company_name AS customer, i.discount AS amount,
           (SELECT description FROM invoice_items x
             WHERE x.invoice_id = i.id AND COALESCE(x.is_credit,0) = 0 AND x.line_total < 0
             ORDER BY x.id LIMIT 1) AS description
    FROM invoices i
    LEFT JOIN partners pt ON pt.id = i.partner_id
    WHERE i.type = 'SOA' AND COALESCE(i.discount,0) > 0 AND ${live}
      AND i.date >= ? AND i.date <= ? ${mk}`, base);

  const rateCache = {};
  const rateFor = (d) => (rateCache[d] ??= (getRateForDate(db, d)?.myr_per_sgd || 1));

  const rows = [...lines, ...rebates].map(x => {
    const isMy = x.market === 'MY' || x.currency === 'MYR';
    const amount = (mode === 'sgd' && isMy) ? r2(x.amount / rateFor(x.date)) : r2(x.amount);
    return { date: x.date, doc_no: x.doc_no, doc_type: x.doc_type, customer: x.customer || '',
             description: x.description || 'Credit', amount };
  }).sort((a, b) => a.date.localeCompare(b.date) || a.doc_no.localeCompare(b.doc_no));

  return { rows, total: r2(rows.reduce((s, r) => s + r.amount, 0)) };
}

// { 'YYYY-MM': amount } for a whole calendar year
function customerCreditsByMonth(db, { year, market, mode }) {
  const { rows } = customerCredits(db, { from: `${year}-01-01`, to: `${year}-12-31`, market, mode });
  const out = {};
  rows.forEach(r => { const m = r.date.slice(0, 7); out[m] = r2((out[m] || 0) + r.amount); });
  return out;
}

module.exports = { customerCredits, customerCreditsByMonth };
