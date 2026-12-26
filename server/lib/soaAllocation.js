// Splits an SOA's credits across the invoices inside it (Dec 2026).
//
// An SOA total = sum of its invoices − credit lines (the rebate "Credit Note"
// line and any one-off credit lines, all stored as negative invoice_items on
// the SOA). The accountants' software only knows invoices, so for their files
// each credit is taken off a named invoice (largest invoice first, never more
// than that invoice's total), and the SOA payment is recorded per invoice as
// that invoice's total minus the credit taken off it. The same function feeds
// both the credit memo file and the payment rows, so the two always agree.
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

function soaAllocation(db, soa) {
  const invoices = db.query(
    `SELECT id, invoice_number, date, total, status FROM invoices
     WHERE included_in_soa_id = ? ORDER BY total DESC, id ASC`, [soa.id]);
  const credits = db.query(
    `SELECT id, description, line_total FROM invoice_items
     WHERE invoice_id = ? AND line_total < 0 ORDER BY id ASC`, [soa.id]);
  const room = new Map(invoices.map(i => [i.id, r2(i.total || 0)]));
  const pieces = [];
  const issues = [];
  for (const c of credits) {
    let left = r2(-c.line_total);
    for (const inv of invoices) {
      if (left <= 0.004) break;
      const avail = room.get(inv.id);
      if (avail <= 0.004) continue;
      const take = Math.min(avail, left);
      room.set(inv.id, r2(avail - take));
      left = r2(left - take);
      pieces.push({ invoice: inv, amount: r2(take), description: c.description });
    }
    if (left > 0.004) issues.push(`${soa.invoice_number}: credit "${String(c.description).slice(0, 40)}" is larger than the invoices inside the SOA by ${left.toFixed(2)}`);
  }
  return { invoices, pieces, net: room, issues };
}

module.exports = { soaAllocation, r2 };
