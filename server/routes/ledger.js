const { Router } = require('express');
const { fromLines, xlsxBand } = require('../lib/brand');
const ExcelJS = require('exceljs');
const { localDateStr } = require('../utils/dates');
const { buildPdf } = require('../lib/simplePdf');
const { salesRows } = require('./sales');

// Exports from the Sales Ledger and the event sales report (Dec 2026).
// Master PIN only: this router is not on the ops whitelist in server/auth.js.
// Cost and profit columns are additionally refused here for any non-master role.

const n2 = (v) => Math.round(((+v || 0) + Number.EPSILON) * 100) / 100;
const money = (v) => n2(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const parenMoney = (v) => (n2(v) > 0 ? `(${money(v)})` : money(0));
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dText = (iso) => { const [y, m, d] = String(iso || '').slice(0, 10).split('-'); return iso ? `${+d} ${MON[+m - 1]} ${y}` : ''; };
const cur = (m) => (m === 'MY' ? 'MYR' : 'SGD');
const safeName = (s) => String(s || 'report').replace(/[^A-Za-z0-9 _.-]+/g, '').trim().replace(/\s+/g, ' ').slice(0, 60) || 'report';

const ENTITIES = ['Pawvy SEA Pte Ltd', 'Pawvy Limited Partnership'];

// ── Column catalogue for the ledger export ────────────────────────────
const COLUMNS = [
  { key: 'date',      label: 'Date',          w: 1.0, get: s => dText(s.date) },
  { key: 'brand',     label: 'Brand',         w: 1.0, get: s => s.brand_name },
  { key: 'product',   label: 'Product',       w: 2.2, get: s => `${s.item_series || ''}${s.variation ? ' - ' + s.variation : ''}` },
  { key: 'channel',   label: 'Channel',       w: 1.1, get: s => s.channel },
  { key: 'partner',   label: 'Partner',       w: 1.5, get: s => s.partner_name || '' },
  { key: 'market',    label: 'Mkt',           w: 0.5, get: s => s.market },
  { key: 'qty',       label: 'Qty',           w: 0.5, align: 'right', num: true, get: s => s.qty },
  { key: 'unit',      label: 'Unit price',    w: 0.9, align: 'right', num: true, get: s => n2(s.unit_price) },
  { key: 'revenue',   label: 'Revenue',       w: 1.0, align: 'right', num: true, sum: true, get: s => n2(s.revenue) },
  { key: 'invoice',   label: 'Invoice # / paid', w: 1.7, get: s => s.invoice_number ? `${s.invoice_number} - ${s.invoice_status === 'Paid' ? 'Paid' : (s.invoice_status || 'Unpaid')}` : '' },
  { key: 'discount',  label: 'Disc / fee', w: 1.0, align: 'right', num: true, get: s => n2(s.platform_fee_amt) },
  { key: 'shipping',  label: 'Shipping',      w: 1.0, align: 'right', num: true, get: s => n2(s.shipping_charged) },
  { key: 'event',     label: 'Event',         w: 1.2, get: s => s.event_name || '' },
  { key: 'paymethod', label: 'Paid by (method)', w: 1.0, get: s => s.pay_method || '' },
  { key: 'cost',      label: 'Unit cost',     w: 0.8, align: 'right', num: true, cost: true, get: s => n2(s.unit_cost) },
  { key: 'profit',    label: 'Profit',        w: 0.9, align: 'right', num: true, sum: true, cost: true, get: s => n2(s.profit) },
];
const DEFAULT_COLS = ['date', 'brand', 'product', 'channel', 'partner', 'market', 'qty', 'unit', 'revenue', 'invoice'];

function pickColumns(param, isMaster) {
  const want = String(param || '').split(',').map(x => x.trim()).filter(Boolean);
  const keys = want.length ? want : DEFAULT_COLS;
  return COLUMNS.filter(c => keys.includes(c.key) && (isMaster || !c.cost));   // catalogue order
}

function filtersLabel(q, brandNames, partnerNames) {
  const parts = [];
  if (brandNames.length) parts.push(`Brand: ${brandNames.join(', ')}`);
  if (partnerNames.length) parts.push(`Partner: ${partnerNames.join(', ')}`);
  if (q.market) parts.push(`Market: ${q.market}`);
  if (q.date_from || q.date_to) parts.push(`${q.date_from ? dText(q.date_from) : 'start'} to ${q.date_to ? dText(q.date_to) : 'today'}`);
  return parts.length ? parts.join(' | ') : 'All sales';
}

module.exports = function(db) {
  const router = Router();
  const isMaster = (req) => req.role === 'master' || !req.role;

  // ── Sales Ledger export ─────────────────────────────────────────────
  router.get('/export', async (req, res) => {
    try {
      const q = req.query;
      const cols = pickColumns(q.columns, isMaster(req));
      if (!cols.length) return res.status(400).json({ error: 'Choose at least one column.' });
      const rows = salesRows(db, { ...q, limit: undefined, show_voided: 'false' }).reverse();   // oldest first in a printout
      const ids = (v) => String(v || '').split(',').map(x => parseInt(x, 10)).filter(Number.isFinite);
      const brandNames = ids(q.brand_ids).map(id => db.queryOne('SELECT name FROM brands WHERE id=?', [id])?.name).filter(Boolean);
      const partnerNames = ids(q.partner_ids).map(id => db.queryOne('SELECT company_name AS name FROM partners WHERE id=?', [id])?.name).filter(Boolean);
      const label = filtersLabel(q, brandNames, partnerNames);
      const today = localDateStr();
      const fileBase = `Pawvy Sales Ledger ${q.date_from || 'all'} to ${q.date_to || today}`;

      // Totals per currency (never add SGD and MYR together)
      const totals = {};
      rows.forEach(s => {
        const c = s.currency || cur(s.market);
        totals[c] = totals[c] || { qty: 0, revenue: 0, profit: 0 };
        totals[c].qty += s.qty || 0; totals[c].revenue += s.revenue || 0; totals[c].profit += s.profit || 0;
      });

      if (q.format === 'pdf') {
        const body = rows.map(s => cols.map(c => c.num && typeof c.get(s) === 'number' ? (c.key === 'qty' ? String(c.get(s)) : money(c.get(s))) : c.get(s)));
        const buf = await buildPdf({
          title: 'SALES LEDGER', dateLabel: dText(today), subtitle: label, landscape: true,
          meta: [`${rows.length} rows`],
          footer: 'Pawvy - Sales Ledger',
          blocks: [
            { type: 'table', fontSize: 7.5, columns: cols.map(c => ({ label: c.label, w: c.w, align: c.align })), rows: body },
            { type: 'kv', rows: Object.entries(totals).map(([c, t]) => [`Total ${c}: ${t.qty} units`, `Revenue ${money(t.revenue)}` + (cols.some(x => x.key === 'profit') ? `   Profit ${money(t.profit)}` : ''), true]) },
          ],
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${fileBase}.pdf"`);
        return res.send(buf);
      }

      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Sales Ledger');
      ws.addRow([]); ws.addRow([]);
      xlsxBand(ws, 1, `Pawvy Sales Ledger - ${label}`, `${rows.length} rows, exported ${dText(today)}`, Math.max(cols.length, 6));
      ws.addRow([]);
      const head = ws.addRow(cols.map(c => c.label));
      head.font = { name: 'Arial', bold: true, size: 10 };
      head.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8ECF3' } }; });
      rows.forEach(s => ws.addRow(cols.map(c => c.get(s))));
      cols.forEach((c, i) => {
        const col = ws.getColumn(i + 1);
        col.width = Math.max(10, Math.round(c.w * 14));
        if (c.num && c.key !== 'qty') col.numFmt = '#,##0.00';
        if (c.align === 'right') col.alignment = { horizontal: 'right' };
      });
      // Totals row with real formulas for the summable columns (one currency only)
      if (Object.keys(totals).length === 1) {
        const first = 5, last = 4 + rows.length;
        const tr = ws.addRow(cols.map((c, i) => {
          if (i === 0) return 'Total';
          if (c.key === 'qty' || c.sum) { const L = ws.getColumn(i + 1).letter; return { formula: `SUM(${L}${first}:${L}${last})` }; }
          return '';
        }));
        tr.font = { name: 'Arial', bold: true, size: 10 };
      } else {
        Object.entries(totals).forEach(([c, t]) => ws.addRow([`Total ${c}`, '', '', '', '', '', t.qty, '', n2(t.revenue)]).font = { name: 'Arial', bold: true });
      }
      ws.views = [{ state: 'frozen', ySplit: 4 }];
      ws.eachRow({ includeEmpty: false }, (row, i) => { if (i > 4) row.font = { name: 'Arial', size: 10, bold: row.font?.bold }; });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${fileBase}.xlsx"`);
      await wb.xlsx.write(res);
      res.end();
    } catch (e) {
      console.error('ledger export failed:', e);
      if (!res.headersSent) res.status(500).json({ error: 'Could not prepare the export.' });
    }
  });

  // ── Events: list ────────────────────────────────────────────────────
  router.get('/events', (req, res) => {
    const rows = db.query(`
      SELECT s.event_name, s.market, MIN(s.date) AS date_from, MAX(s.date) AS date_to, COUNT(*) AS lines,
             GROUP_CONCAT(DISTINCT s.channel) AS channels
      FROM sales s WHERE COALESCE(s.voided,0)=0 AND s.event_name IS NOT NULL AND s.event_name <> ''
      GROUP BY s.event_name, s.market ORDER BY date_to DESC, s.event_name`);
    // Status tag per event: Transfer pending (no transfer recorded), Transferred (matches), Check difference
    res.json(rows.map(r => {
      const d = eventData(r.event_name, r.market);
      let status = 'pending', difference = null, expected = null;
      if (!d.error) {
        expected = d.expected_transfer; difference = d.difference;
        if (d.difference !== null && d.difference !== undefined) status = Math.abs(d.difference) > 0.005 ? 'check' : 'transferred';
      }
      return { ...r, channels: String(r.channels || '').split(','), status, difference, expected_transfer: expected };
    }));
  });

  // Event names used before (sales and costs), for the type-ahead on the entry screens
  router.get('/event-names', (req, res) => {
    const rows = db.query(`SELECT event_name FROM (
        SELECT event_name, MAX(date) AS d FROM sales WHERE event_name IS NOT NULL AND event_name <> '' GROUP BY event_name
        UNION ALL
        SELECT event_name, MAX(date) AS d FROM operating_costs WHERE event_name IS NOT NULL AND event_name <> '' GROUP BY event_name
      ) GROUP BY event_name ORDER BY MAX(d) DESC`);
    res.json(rows.map(r => r.event_name));
  });

  // ── Events: record the transfer to the company account ─────────────
  router.put('/event-transfer', (req, res) => {
    const { event_name, transfer_date, amount, reference } = req.body || {};
    if (!event_name) return res.status(400).json({ error: 'event_name is required' });
    const amt = amount === '' || amount === null || amount === undefined ? null : parseFloat(amount);
    if (amt !== null && !Number.isFinite(amt)) return res.status(400).json({ error: 'The transfer amount is not a number.' });
    if (transfer_date && !/^\d{4}-\d{2}-\d{2}$/.test(transfer_date)) return res.status(400).json({ error: 'The transfer date is not valid.' });
    db.run(`INSERT INTO event_transfers (event_name, transfer_date, amount, reference, updated_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP)
            ON CONFLICT(event_name) DO UPDATE SET transfer_date=excluded.transfer_date, amount=excluded.amount,
            reference=excluded.reference, updated_at=CURRENT_TIMESTAMP`,
      [event_name, transfer_date || null, amt, (reference || '').trim() || null]);
    res.json({ ok: true });
  });

  // ── Event report data ───────────────────────────────────────────────
  function eventData(event, market) {
    const all = salesRows(db, { event_name: event, show_voided: 'false' }).reverse();
    if (!all.length) return { error: 'No sales are recorded under that event name.' };
    const markets = [...new Set(all.map(s => s.market))];
    let mkt = market;
    if (!mkt) {
      if (markets.length > 1) return { error: `This event has both ${markets.join(' and ')} sales. Choose one market.` };
      mkt = markets[0];
    }
    const rows = all.filter(s => s.market === mkt);
    if (!rows.length) return { error: `No ${mkt} sales are recorded under that event name.` };
    const sum = (f) => n2(rows.reduce((t, s) => t + (+f(s) || 0), 0));
    const goods = sum(s => s.qty * s.unit_price);
    const shipping = sum(s => s.shipping_charged);
    const gross = n2(goods + shipping);
    const fees = sum(s => s.platform_fee_amt);
    const net = sum(s => s.revenue);
    const byMethod = {};
    rows.forEach(s => { const k = s.pay_method || 'Not recorded'; byMethod[k] = n2((byMethod[k] || 0) + (s.revenue || 0)); });
    const methods = Object.entries(byMethod).map(([method, amount]) => ({ method, amount }))
      .sort((a, b) => (a.method === 'Not recorded') - (b.method === 'Not recorded') || b.amount - a.amount);
    const costs = db.query(`SELECT id, date, category, description, amount, COALESCE(paid_by,'company') AS paid_by
                            FROM operating_costs WHERE event_name = ? AND market = ? ORDER BY date, id`, [event, mkt]);
    const costsTotal = n2(costs.reduce((t, c) => t + c.amount, 0));
    const personal = n2(costs.filter(c => c.paid_by === 'personal').reduce((t, c) => t + c.amount, 0));
    const expected = n2(net - personal);
    const tr = db.queryOne('SELECT transfer_date, amount, reference FROM event_transfers WHERE event_name = ?', [event]) || {};
    const transfer = { date: tr.transfer_date || '', amount: tr.amount === undefined ? null : tr.amount, reference: tr.reference || '' };
    const difference = transfer.amount === null || transfer.amount === undefined ? null : n2(transfer.amount - expected);
    const byProduct = {};
    rows.forEach(s => {
      const k = `${s.brand_name} | ${s.item_series || ''}${s.variation ? ' - ' + s.variation : ''}`;
      byProduct[k] = byProduct[k] || { name: k.split(' | ')[1], brand: s.brand_name, qty: 0, revenue: 0 };
      byProduct[k].qty += s.qty || 0; byProduct[k].revenue = n2(byProduct[k].revenue + (s.revenue || 0));
    });
    const channels = [...new Set(rows.map(s => s.channel))];
    return {
      event, market: mkt, currency: cur(mkt), markets,
      date_from: rows[0].date, date_to: rows[rows.length - 1].date,
      kind: channels.length === 1 && channels[0] === 'Event Sale' ? 'EVENT SALES REPORT' : 'SALES REPORT',
      lines: rows.length, goods, shipping, gross, fees, net, methods,
      costs, costs_total: costsTotal, personal_costs: personal,
      expected_transfer: expected, transfer, difference,
      products: Object.values(byProduct).sort((a, b) => b.revenue - a.revenue),
      rows,
      unrecorded_methods: !!byMethod['Not recorded'],
    };
  }

  router.get('/event-report', async (req, res) => {
    try {
      const { event, market, format } = req.query;
      if (!event) return res.status(400).json({ error: 'Choose an event.' });
      const d = eventData(event, market);
      if (d.error) return res.status(404).json({ error: d.error });
      const entity = ENTITIES.includes(req.query.entity) ? req.query.entity : ENTITIES[0];
      const inc = { products: req.query.products === '1', ledger: req.query.ledger !== '0' };
      const c = d.currency;
      const period = d.date_from === d.date_to ? dText(d.date_from) : `${dText(d.date_from)} - ${dText(d.date_to)}`;
      const today = localDateStr();

      if (format !== 'pdf' && format !== 'xlsx') {
        const { rows, ...rest } = d;
        return res.json({ ...rest, entity, period });
      }

      const ledgerHead = ['Date', 'Brand', 'Product', 'Qty', 'Unit price', 'Discount / fee', 'Shipping', 'Paid by', 'Net'];
      const ledgerRows = d.rows.map(s => [dText(s.date), s.brand_name, `${s.item_series || ''}${s.variation ? ' - ' + s.variation : ''}`,
        s.qty, n2(s.unit_price), n2(s.platform_fee_amt), n2(s.shipping_charged), s.pay_method || 'Not recorded', n2(s.revenue)]);
      const fileBase = `${safeName(d.event)} - ${d.kind === 'EVENT SALES REPORT' ? 'Event sales report' : 'Sales report'}`;

      if (format === 'pdf') {
        const blocks = [];
        blocks.push({ type: 'heading', text: '1 - Sales' });
        blocks.push({ type: 'kv', rows: [
          [`Sales before discounts (${d.lines} sale lines)`, money(d.goods)],
          ...(d.shipping > 0 ? [['Shipping charged', money(d.shipping)]] : []),
          ['Less: discounts and card/processing fees', parenMoney(d.fees)],
          ['Net sales', `${c} ${money(d.net)}`, true],
        ] });
        blocks.push({ type: 'heading', text: '2 - How it was collected' });
        blocks.push({ type: 'kv', rows: [
          ...d.methods.map(m => [m.method, money(m.amount)]),
          ['Total collected', `${c} ${money(d.methods.reduce((t, m) => t + m.amount, 0))}`, true],
        ] });
        blocks.push({ type: 'heading', text: '3 - Event costs' });
        if (d.costs.length) {
          blocks.push({ type: 'table', columns: [{ label: 'Date', w: 1 }, { label: 'Cost', w: 3 }, { label: 'Paid by', w: 1.6 }, { label: 'Amount', w: 1, align: 'right' }],
            rows: d.costs.map(x => [dText(x.date), `${x.category}: ${x.description}`, x.paid_by === 'personal' ? 'Paid by KT personally' : `Paid by ${entity.includes('Pte') ? 'Pte Ltd' : 'the LP'}`, money(x.amount)]),
            foot: ['', 'Total event costs', '', money(d.costs_total)] });
        } else {
          blocks.push({ type: 'note', text: 'No costs are recorded against this event.' });
        }
        blocks.push({ type: 'kv', rows: [
          ['Net sales', money(d.net)],
          ['Less: costs paid personally by KT (taken from the transfer)', parenMoney(d.personal_costs)],
          [`Expected transfer to ${entity}`, `${c} ${money(d.expected_transfer)}`, true],
        ] });
        blocks.push({ type: 'heading', text: `4 - Takings transferred to ${entity}` });
        if (d.transfer.amount !== null && d.transfer.amount !== undefined) {
          blocks.push({ type: 'kv', rows: [
            [`Transferred to the ${entity} account${d.transfer.date ? ', ' + dText(d.transfer.date) : ''}`, money(d.transfer.amount)],
            ['Bank reference', d.transfer.reference || '-'],
            ['Difference to expected transfer', money(d.difference), true],
          ] });
        } else {
          blocks.push({ type: 'note', text: 'The transfer has not been recorded yet.' });
        }
        blocks.push({ type: 'note', text: 'Costs paid personally are settled by taking them off the transfer, so they are not claimed again in an expense claim.' + (d.unrecorded_methods ? ' Some sales have no payment method recorded.' : '') });
        if (inc.products || inc.ledger) blocks.push({ type: 'pagebreak' });   // appendices always start on a new page
        if (inc.products) {
          blocks.push({ type: 'heading', text: 'Appendix - sales by product' });
          blocks.push({ type: 'table', columns: [{ label: 'Brand', w: 1.3 }, { label: 'Product', w: 3 }, { label: 'Units', w: 0.7, align: 'right' }, { label: 'Net sales', w: 1.1, align: 'right' }],
            rows: d.products.map(p => [p.brand, p.name, String(p.qty), money(p.revenue)]),
            foot: ['', 'Total', String(d.products.reduce((t, p) => t + p.qty, 0)), money(d.products.reduce((t, p) => t + p.revenue, 0))] });
        }
        if (inc.ledger) {
          if (inc.products) blocks.push({ type: 'space', h: 8 });
          blocks.push({ type: 'heading', text: 'Appendix - Sales Ledger' });
          blocks.push({ type: 'table', fontSize: 7.5,
            columns: [{ label: 'Date', w: 1 }, { label: 'Brand', w: 1 }, { label: 'Product', w: 2.6 }, { label: 'Qty', w: 0.5, align: 'right' }, { label: 'Unit', w: 0.8, align: 'right' }, { label: 'Disc/fee', w: 0.8, align: 'right' }, { label: 'Ship', w: 0.6, align: 'right' }, { label: 'Paid by', w: 1 }, { label: 'Net', w: 0.9, align: 'right' }],
            rows: ledgerRows.map(r => [r[0], r[1], r[2], String(r[3]), money(r[4]), money(r[5]), money(r[6]), r[7], money(r[8])]),
            foot: ['Total', '', '', String(d.rows.reduce((t, s) => t + s.qty, 0)), '', money(d.fees), money(d.shipping), '', money(d.net)] });
        }
        const buf = await buildPdf({
          summaryScale: 1.25,
          title: d.kind || 'SALES REPORT', dateLabel: dText(today), subtitle: d.event,
          meta: [entity, `${period}`],
          footer: `${entity} - ${d.event}`, blocks,
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${fileBase}.pdf"`);
        return res.send(buf);
      }

      // Excel
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Summary');
      const bold = { name: 'Arial', bold: true, size: 10 };
      ws.columns = [{ width: 58 }, { width: 22 }, { width: 22 }, { width: 14 }];
      const put = (vals, opt = {}) => { const r = ws.addRow(vals); r.font = { name: 'Arial', size: 10, ...opt }; return r; };
      put([]); put([]);
      xlsxBand(ws, 1, `${entity} - ${d.kind === 'EVENT SALES REPORT' ? 'Event sales report' : 'Sales report'}`, `${d.event} - ${period} - Prepared ${dText(today)}. Amounts in ${c}.`, 4);
      put([]);
      put(['1 - SALES'], { bold: true });
      const rGoods = put([`Sales before discounts (${d.lines} sale lines)`, d.goods]).number;
      const rShip = put(['Shipping charged', d.shipping]).number;
      const rFee = put(['Less: discounts and card/processing fees', d.fees]).number;
      const rNet = put(['Net sales', { formula: `B${rGoods}+B${rShip}-B${rFee}`, result: d.net }], { bold: true }).number;
      put([]);
      put(['2 - HOW IT WAS COLLECTED'], { bold: true });
      const m0 = ws.rowCount + 1;
      d.methods.forEach(m => put([m.method, m.amount]));
      const m1 = ws.rowCount;
      put(['Total collected', { formula: `SUM(B${m0}:B${m1})`, result: d.methods.reduce((t, m) => t + m.amount, 0) }], { bold: true });
      put([]);
      put(['3 - EVENT COSTS'], { bold: true });
      put(['Cost', 'Paid by', 'Amount'], { bold: true });
      const k0 = ws.rowCount + 1;
      d.costs.forEach(x => put([`${dText(x.date)}  ${x.category}: ${x.description}`, x.paid_by === 'personal' ? 'KT personally' : entity, x.amount]));
      const k1 = ws.rowCount;
      if (d.costs.length) put(['Total event costs', '', { formula: `SUM(C${k0}:C${k1})`, result: d.costs_total }], { bold: true });
      else put(['No costs are recorded against this event.']);
      const rPers = put(['Costs paid personally by KT (taken from the transfer)', d.costs.length ? { formula: `SUMIF(B${k0}:B${k1},"KT personally",C${k0}:C${k1})`, result: d.personal_costs } : 0]).number;
      const rExp = put(['Expected transfer to ' + entity, { formula: `B${rNet}-B${rPers}`, result: d.expected_transfer }], { bold: true }).number;
      put([]);
      put([`4 - TAKINGS TRANSFERRED TO ${entity.toUpperCase()}`], { bold: true });
      if (d.transfer.amount !== null && d.transfer.amount !== undefined) {
        const rT = put([`Transferred${d.transfer.date ? ' on ' + dText(d.transfer.date) : ''}`, d.transfer.amount]).number;
        put(['Bank reference', d.transfer.reference || '']);
        put(['Difference to expected transfer', { formula: `B${rT}-B${rExp}`, result: d.difference }], { bold: true });
      } else put(['The transfer has not been recorded yet.']);
      ws.getColumn(2).numFmt = '#,##0.00'; ws.getColumn(3).numFmt = '#,##0.00';
      ws.getColumn(2).alignment = { horizontal: 'right' };
      if (inc.products) {
        const wp = wb.addWorksheet('Sales by product');
        wp.addRow(['Brand', 'Product', 'Units', 'Net sales']).font = bold;
        d.products.forEach(p => wp.addRow([p.brand, p.name, p.qty, p.revenue]));
        wp.columns = [{ width: 16 }, { width: 50 }, { width: 8 }, { width: 14 }]; wp.getColumn(4).numFmt = '#,##0.00';
      }
      if (inc.ledger) {
        const wl = wb.addWorksheet('Sales Ledger');
        wl.addRow(ledgerHead).font = bold;
        ledgerRows.forEach(r => wl.addRow(r));
        const L = ledgerRows.length + 1;
        wl.addRow(['Total', '', '', { formula: `SUM(D2:D${L})` }, '', { formula: `SUM(F2:F${L})` }, { formula: `SUM(G2:G${L})` }, '', { formula: `SUM(I2:I${L})` }]).font = bold;
        wl.columns = [{ width: 14 }, { width: 14 }, { width: 48 }, { width: 7 }, { width: 11 }, { width: 14 }, { width: 10 }, { width: 14 }, { width: 12 }];
        [5, 6, 7, 9].forEach(i => { wl.getColumn(i).numFmt = '#,##0.00'; });
        wl.views = [{ state: 'frozen', ySplit: 1 }];
      }
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${fileBase}.xlsx"`);
      await wb.xlsx.write(res);
      res.end();
    } catch (e) {
      console.error('event report failed:', e);
      if (!res.headersSent) res.status(500).json({ error: 'Could not prepare the report.' });
    }
  });

  return router;
};
module.exports.ENTITIES = ENTITIES;
