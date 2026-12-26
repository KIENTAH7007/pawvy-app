const { Router } = require('express');

const money = require('../lib/money');
const ExcelJS = require('exceljs');
const { localDateStr } = require('../utils/dates');
const { customerCredits, customerCreditsByMonth } = require('../lib/customerCredits');

// Currency-aware revenue / COGS / profit (see lib/money.js). One market selected
// → that market's own currency (SG→SGD, MY→MYR with SGD cost converted at the
// rate saved on each sale). No market ("All") → SGD equivalent. as=sgd forces
// SGD equivalent for a single market (used by Compare's "MY in SGD").
function ctx(req) {
  const mode = money.modeFor(req.query);
  return {
    mode, currency: money.currencyFor(req.query),
    REVENUE_SQL: money.revenue(mode), PROFIT_SQL: money.profit(mode), COGS_SQL: money.cogs(mode),
  };
}
// One order ≈ one date + partner + channel (+ website/POS reference) — sales are stored per line.
const ORDER_KEY = `(s.date || '|' || COALESCE(s.partner_id,'') || '|' || s.channel || '|' || COALESCE(s.website_order_id,'') || '|' || COALESCE(s.pos_checkout_ref,''))`;

const VOIDED_FILTER = `COALESCE(s.voided,0) = 0`;

function reportsRouter(db) {
  const router = Router();

  /* ── P&L ─────────────────────────────────────────────────────── */
  router.get('/pnl', (req, res) => {
    const { mode, currency, REVENUE_SQL, PROFIT_SQL, COGS_SQL } = ctx(req);
    const { date_from, date_to, market } = req.query;
    if (!date_from || !date_to) return res.status(400).json({ error: 'date_from and date_to required' });
    const sw = `WHERE ${VOIDED_FILTER} AND s.date BETWEEN ? AND ? ${market ? 'AND s.market=?' : ''}`;
    const cw = `WHERE date BETWEEN ? AND ? ${market ? 'AND market=?' : ''}`;
    const sp = market ? [date_from,date_to,market] : [date_from,date_to];
    const cp = market ? [date_from,date_to,market] : [date_from,date_to];

    const sales = db.queryOne(`
      SELECT ROUND(COALESCE(SUM(${REVENUE_SQL}),0),2)  AS revenue,
             ROUND(COALESCE(SUM(${COGS_SQL}),0),2) AS cogs,
             ROUND(COALESCE(SUM(${PROFIT_SQL}),0),2)    AS gross_profit,
             COALESCE(SUM(s.qty),0) AS units_sold, COUNT(*) AS transactions,
             COUNT(DISTINCT ${ORDER_KEY}) AS orders
      FROM sales s JOIN products p ON p.id=s.product_id ${sw}
    `, sp);

    const OPEX = money.opex(mode);
    const opCosts  = db.queryOne(`SELECT ROUND(COALESCE(SUM(${OPEX}),0),2) AS total FROM operating_costs ${cw}`, cp);
    // Write-offs and shipment cost variance are SGD, stock-side and not split by market:
    // per KT they sit in the SG P&L (and All markets) — never in MY.
    const includeStockSide = market !== 'MY';
    const writeoffs= !includeStockSide ? { total: 0 } : db.queryOne(`SELECT ROUND(COALESCE(SUM(cost_impact),0),2) AS total FROM inventory_adjustments WHERE date BETWEEN ? AND ? AND type='Write-off'`, [date_from,date_to]);
    const opBreak  = db.query(`SELECT category, ROUND(SUM(${OPEX}),2) AS total FROM operating_costs ${cw} GROUP BY category ORDER BY total DESC`, cp);
    const writeoffBreak = !includeStockSide ? [] : db.query(`
      SELECT COALESCE(reason,'Other') AS reason, ROUND(SUM(cost_impact),2) AS total, SUM(-qty_change) AS units
      FROM inventory_adjustments
      WHERE date BETWEEN ? AND ? AND type='Write-off'
      GROUP BY COALESCE(reason,'Other') ORDER BY total DESC
    `, [date_from,date_to]);

    // Cost variance (Phase 7, Step 5) — shipment landed-cost variance vs
    // Products & Pricing's set cost, matched by costed_date (logged_date)
    // falling in this period. Sign convention: positive = favorable
    // (landed cost came in under set cost, adds profit), negative =
    // unfavorable (reduces profit) — so it's added directly here, same
    // direction as everything else in the P&L. Voided shipments are
    // excluded (their variance ledger rows are deleted on void, so this
    // exclusion is really just future-proofing). Not market-segmented —
    // shipments/procurement aren't split by market yet, since Pawvy's
    // sourcing isn't market-specific the way sales are.
    const costVariance = !includeStockSide ? { total: 0 } : db.queryOne(`
      SELECT ROUND(COALESCE(SUM(v.variance_total),0),2) AS total
      FROM cost_variance_ledger v
      JOIN shipments s ON s.id = v.shipment_id
      WHERE s.status != 'voided' AND v.logged_date BETWEEN ? AND ?
    `, [date_from, date_to]);

    const byBrand = db.query(`
      SELECT b.name, b.color,
        ROUND(SUM(${REVENUE_SQL}),2) AS revenue,
        ROUND(SUM(${PROFIT_SQL}),2) AS profit,
        SUM(s.qty) AS units
      FROM sales s JOIN products p ON p.id=s.product_id JOIN brands b ON b.id=p.brand_id
      ${sw} GROUP BY b.id ORDER BY profit DESC
    `, sp);

    // Credits given to customers (returns, goodwill, rebates) — see lib/customerCredits.js
    const credits = customerCredits(db, { from: date_from, to: date_to, market, mode });
    const creditBreak = credits.rows.slice(0, 200).map(r => ({
      label: `${r.date} · ${r.customer || r.doc_no} · ${r.description} (${r.doc_no})`, total: r.amount }));

    const net = parseFloat(((sales.gross_profit||0) - (opCosts.total||0) - credits.total - (writeoffs.total||0) + (costVariance.total||0)).toFixed(2));
    res.json({
      period: { from:date_from, to:date_to, market:market||'All' }, currency, mode,
      fx_note: mode === 'sgd' && !market ? 'All markets shown in SGD equivalent (MY converted at each sale\'s own saved rate)' : null,
      avg_order_value: sales.orders ? parseFloat((sales.revenue / sales.orders).toFixed(2)) : 0,
      gross_margin_pct: sales.revenue ? parseFloat((sales.gross_profit / sales.revenue * 100).toFixed(1)) : 0,
      net_margin_pct: sales.revenue ? parseFloat((net / sales.revenue * 100).toFixed(1)) : 0,
      orders: sales.orders,
      revenue:sales.revenue, cogs:sales.cogs, gross_profit:sales.gross_profit,
      operating_costs:opCosts.total, customer_credits:credits.total, credit_breakdown:creditBreak, writeoffs:writeoffs.total, cost_variance:costVariance.total, net_profit:net,
      units_sold:sales.units_sold, transactions:sales.transactions,
      by_brand:byBrand, cost_breakdown:opBreak, writeoff_breakdown:writeoffBreak,
    });
  });

  /* ── Monthly trend ────────────────────────────────────────────── */
  router.get('/trend', (req, res) => {
    const { mode, currency, REVENUE_SQL, PROFIT_SQL, COGS_SQL } = ctx(req);
    const { year, market, brand_id } = req.query;
    const y = year || new Date().getFullYear();
    const params = [`${y}-01-01`, `${y}-12-31`];
    const extra = [`AND ${VOIDED_FILTER}`];
    if (market)   { extra.push('AND s.market=?');  params.push(market); }
    if (brand_id) { extra.push('AND b.id=?');      params.push(brand_id); }

    const rows = db.query(`
      SELECT strftime('%Y-%m', s.date) AS month,
        ROUND(SUM(${REVENUE_SQL}),2) AS revenue,
        ROUND(SUM(${PROFIT_SQL}),2) AS profit,
        SUM(s.qty) AS units
      FROM sales s
      JOIN products p ON p.id=s.product_id
      JOIN brands   b ON b.id=p.brand_id
      WHERE s.date BETWEEN ? AND ? ${extra.join(' ')}
      GROUP BY month ORDER BY month
    `, params);

    // Customer credits per month (not tied to a brand, so skipped when a brand is picked).
    // `profit` stays gross; the dashboard takes `credits` off.
    if (!brand_id) {
      const byMonth = customerCreditsByMonth(db, { year: y, market, mode });
      rows.forEach(r => { r.credits = byMonth[r.month] || 0; delete byMonth[r.month]; });
      Object.keys(byMonth).forEach(m => rows.push({ month: m, revenue: 0, profit: 0, units: 0, credits: byMonth[m] }));
      rows.sort((a, b) => a.month.localeCompare(b.month));
    }
    res.json(rows);
  });

  /* ── Brand SKU detail ─────────────────────────────────────────── */
  router.get('/brand-sku', (req, res) => {
    const { mode, currency, REVENUE_SQL, PROFIT_SQL, COGS_SQL } = ctx(req);
    const { brand_id, date_from, date_to, year, market } = req.query;
    if (!brand_id) return res.status(400).json({ error: 'brand_id required' });
    const y  = year || new Date().getFullYear();
    const df = date_from || `${y}-01-01`;
    const dt = date_to   || `${y}-12-31`;
    const vf = `AND ${VOIDED_FILTER}` + (market ? ' AND s.market = ?' : '');
    const mp = market ? [market] : [];

    const skus = db.query(`
      SELECT p.id, p.item_series, p.variation, p.unit_cost,
        SUM(s.qty) AS units,
        ROUND(SUM(${REVENUE_SQL}),2) AS revenue,
        ROUND(SUM(${PROFIT_SQL}),2) AS profit,
        ROUND(AVG(${mode === 'sgd' ? 's.unit_price / ' + money.FX : 's.unit_price'}),2) AS avg_price,
        MAX(s.date) AS last_sale,
        COUNT(DISTINCT s.date) AS sale_days
      FROM products p
      JOIN sales s ON s.product_id = p.id
      WHERE p.brand_id = ? AND s.date BETWEEN ? AND ? ${vf}
      GROUP BY p.id ORDER BY profit DESC
    `, [brand_id, df, dt, ...mp]);

    const monthlyTrend = db.query(`
      SELECT strftime('%Y-%m', s.date) AS month,
        SUM(s.qty) AS units,
        ROUND(SUM(${REVENUE_SQL}),2) AS revenue,
        ROUND(SUM(${PROFIT_SQL}),2) AS profit
      FROM sales s JOIN products p ON p.id=s.product_id
      WHERE p.brand_id = ? AND s.date BETWEEN ? AND ? ${vf}
      GROUP BY month ORDER BY month
    `, [brand_id, df, dt, ...mp]);

    const channels = db.query(`
      SELECT s.channel, SUM(s.qty) AS units,
        ROUND(SUM(${PROFIT_SQL}),2) AS profit
      FROM sales s JOIN products p ON p.id=s.product_id
      WHERE p.brand_id = ? AND s.date BETWEEN ? AND ? ${vf}
      GROUP BY s.channel ORDER BY profit DESC LIMIT 8
    `, [brand_id, df, dt, ...mp]);

    res.json({ skus, monthlyTrend, channels, currency, period: { from: df, to: dt } });
  });

  /* ── Brand Analysis export (Excel) ────────────────────────────────
     Same numbers as the Dashboard's Brand Analysis, for the chosen year / market.
     brand_id given → that brand only; omitted (Overview) → every brand. */
  router.get('/brand-analysis-export', async (req, res) => {
    try {
      const { mode, currency, REVENUE_SQL, PROFIT_SQL } = ctx(req);
      const { brand_id, year, market } = req.query;
      const y = parseInt(year) || new Date().getFullYear();
      const df = `${y}-01-01`, dt = `${y}-12-31`;
      const where = [`${VOIDED_FILTER}`, 's.date BETWEEN ? AND ?'];
      const params = [df, dt];
      if (market)   { where.push('s.market = ?');     params.push(market); }
      if (brand_id) { where.push('p.brand_id = ?');   params.push(brand_id); }
      const W = where.join(' AND ');
      const FROM = 'FROM sales s JOIN products p ON p.id = s.product_id JOIN brands b ON b.id = p.brand_id';
      const avgPrice = mode === 'sgd' ? `s.unit_price / ${money.FX}` : 's.unit_price';
      const num = v => (v == null || v === '' ? 0 : Number(v));

      const brands = db.query(`
        SELECT b.name AS brand, COUNT(DISTINCT p.id) AS skus, SUM(s.qty) AS units,
          ROUND(SUM(${REVENUE_SQL}),2) AS revenue, ROUND(SUM(${PROFIT_SQL}),2) AS profit
        ${FROM} WHERE ${W} GROUP BY b.id ORDER BY profit DESC`, params);
      const skus = db.query(`
        SELECT b.name AS brand, p.item_series, p.variation, SUM(s.qty) AS units,
          ROUND(SUM(${REVENUE_SQL}),2) AS revenue, ROUND(SUM(${PROFIT_SQL}),2) AS profit,
          ROUND(AVG(${avgPrice}),2) AS avg_price, MAX(s.date) AS last_sale, COUNT(DISTINCT s.date) AS sale_days
        ${FROM} WHERE ${W} GROUP BY p.id ORDER BY b.name, profit DESC`, params);
      const monthly = db.query(`
        SELECT strftime('%Y-%m', s.date) AS month, b.name AS brand, SUM(s.qty) AS units,
          ROUND(SUM(${REVENUE_SQL}),2) AS revenue, ROUND(SUM(${PROFIT_SQL}),2) AS profit
        ${FROM} WHERE ${W} GROUP BY month, b.id ORDER BY month, b.name`, params);
      const channels = db.query(`
        SELECT b.name AS brand, s.channel, SUM(s.qty) AS units,
          ROUND(SUM(${REVENUE_SQL}),2) AS revenue, ROUND(SUM(${PROFIT_SQL}),2) AS profit
        ${FROM} WHERE ${W} GROUP BY b.id, s.channel ORDER BY b.name, profit DESC`, params);

      const wb = new ExcelJS.Workbook();
      wb.creator = 'Pawvy';
      const addSheet = (name, cols, rows) => {
        const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
        ws.columns = cols.map(c => ({ header: c.h, key: c.k, width: c.w, style: c.fmt ? { numFmt: c.fmt } : {} }));
        rows.forEach(r => ws.addRow(Object.fromEntries(cols.map(c => [c.k, c.num ? num(r[c.k]) : (r[c.k] ?? '')]))));
        const hdr = ws.getRow(1);
        hdr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        hdr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14213D' } };
        hdr.alignment = { vertical: 'middle' };
        if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
        return ws;
      };
      const C = currency === 'MYR' ? 'RM' : currency, M = '#,##0.00', I = '#,##0';
      brands.forEach(r => { r.margin = num(r.revenue) ? num(r.profit) / num(r.revenue) : 0; });
      addSheet('Brands', [
        { h: 'Brand', k: 'brand', w: 22 }, { h: 'Products sold', k: 'skus', w: 14, num: 1, fmt: I },
        { h: 'Units', k: 'units', w: 10, num: 1, fmt: I }, { h: `Revenue (${C})`, k: 'revenue', w: 16, num: 1, fmt: M },
        { h: `Gross profit (${C})`, k: 'profit', w: 18, num: 1, fmt: M }, { h: 'Margin %', k: 'margin', w: 11, num: 1, fmt: '0.0%' },
      ], brands);
      addSheet('Products', [
        { h: 'Brand', k: 'brand', w: 20 }, { h: 'Product / series', k: 'item_series', w: 38 }, { h: 'Variation', k: 'variation', w: 28 },
        { h: 'Units', k: 'units', w: 10, num: 1, fmt: I }, { h: `Revenue (${C})`, k: 'revenue', w: 16, num: 1, fmt: M },
        { h: `Gross profit (${C})`, k: 'profit', w: 18, num: 1, fmt: M }, { h: `Avg unit price (${C})`, k: 'avg_price', w: 20, num: 1, fmt: M },
        { h: 'Last sale', k: 'last_sale', w: 12 }, { h: 'Sale days', k: 'sale_days', w: 10, num: 1, fmt: I },
      ], skus);
      // Per product, per month (one row per product per month with sales) — easy to filter / pivot.
      const prodMonthly = db.query(`
        SELECT strftime('%Y-%m', s.date) AS month, b.name AS brand, p.item_series, p.variation, SUM(s.qty) AS units,
          ROUND(SUM(${REVENUE_SQL}),2) AS revenue, ROUND(SUM(${PROFIT_SQL}),2) AS profit
        ${FROM} WHERE ${W} GROUP BY month, p.id ORDER BY month, b.name, units DESC`, params);
      addSheet('Products by month', [
        { h: 'Month', k: 'month', w: 10 }, { h: 'Brand', k: 'brand', w: 20 }, { h: 'Product / series', k: 'item_series', w: 38 },
        { h: 'Variation', k: 'variation', w: 28 }, { h: 'Units', k: 'units', w: 10, num: 1, fmt: I },
        { h: `Revenue (${C})`, k: 'revenue', w: 16, num: 1, fmt: M }, { h: `Gross profit (${C})`, k: 'profit', w: 18, num: 1, fmt: M },
      ], prodMonthly);
      // Grids: one row per product, one column per month (Jan–Dec), with a total.
      const MN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      const grid = (name, field, fmtStr, unit) => {
        const byProd = new Map();
        prodMonthly.forEach(r => {
          const key = `${r.brand}|${r.item_series}|${r.variation || ''}`;
          if (!byProd.has(key)) byProd.set(key, { brand: r.brand, item_series: r.item_series, variation: r.variation || '', total: 0 });
          const row = byProd.get(key); const mi = parseInt(r.month.slice(5)) - 1;
          row[`m${mi}`] = num(r[field]); row.total += num(r[field]);
        });
        const rows = [...byProd.values()].sort((a, b) => a.brand.localeCompare(b.brand) || b.total - a.total);
        const cols = [{ h: 'Brand', k: 'brand', w: 20 }, { h: 'Product / series', k: 'item_series', w: 38 }, { h: 'Variation', k: 'variation', w: 28 },
          ...MN.map((m, i) => ({ h: m, k: `m${i}`, w: 11, num: 1, fmt: fmtStr })), { h: `Total ${y}`, k: 'total', w: 13, num: 1, fmt: fmtStr }];
        const ws = addSheet(name, cols, rows);
        // Total row (real formulas so it stays correct if you filter / edit)
        if (rows.length) {
          const tr = ws.addRow({ brand: 'TOTAL' });
          for (let c = 4; c <= 16; c++) {
            const L = ws.getColumn(c).letter;
            tr.getCell(c).value = { formula: `SUM(${L}2:${L}${rows.length + 1})`, result: rows.reduce((a, r) => a + (c === 16 ? r.total : num(r[`m${c - 4}`])), 0) };
            tr.getCell(c).numFmt = fmtStr;
          }
          tr.font = { bold: true };
        }
      };
      grid('Units by month', 'units', I);
      grid(`Profit by month`, 'profit', M);
      addSheet('Monthly', [
        { h: 'Month', k: 'month', w: 10 }, { h: 'Brand', k: 'brand', w: 22 }, { h: 'Units', k: 'units', w: 10, num: 1, fmt: I },
        { h: `Revenue (${C})`, k: 'revenue', w: 16, num: 1, fmt: M }, { h: `Gross profit (${C})`, k: 'profit', w: 18, num: 1, fmt: M },
      ], monthly);
      addSheet('Channels', [
        { h: 'Brand', k: 'brand', w: 22 }, { h: 'Channel', k: 'channel', w: 22 }, { h: 'Units', k: 'units', w: 10, num: 1, fmt: I },
        { h: `Revenue (${C})`, k: 'revenue', w: 16, num: 1, fmt: M }, { h: `Gross profit (${C})`, k: 'profit', w: 18, num: 1, fmt: M },
      ], channels);

      let label = 'all-brands';
      if (brand_id) {
        const b = db.queryOne('SELECT name FROM brands WHERE id = ?', [brand_id]);
        label = (b?.name || 'brand').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      }
      const filename = `pawvy-brand-analysis-${label}-${y}-${market ? market.toLowerCase() : 'all-markets'}-${localDateStr()}.xlsx`;
      const buf = await wb.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(Buffer.from(buf));
    } catch (err) {
      console.error('⚠️  Brand analysis export failed:', err.message);
      res.status(500).json({ error: 'Could not build the export' });
    }
  });

  /* ── Top partners ─────────────────────────────────────────────── */
  router.get('/partners', (req, res) => {
    const { mode, currency, REVENUE_SQL, PROFIT_SQL, COGS_SQL } = ctx(req);
    const { date_from, date_to, market, limit } = req.query;
    const lim = parseInt(limit) || 15;
    let where = `WHERE s.partner_id IS NOT NULL AND ${VOIDED_FILTER}`;
    const p = [];
    if (date_from) { where += ' AND s.date >= ?'; p.push(date_from); }
    if (date_to)   { where += ' AND s.date <= ?'; p.push(date_to); }
    if (market)    { where += ' AND s.market = ?'; p.push(market); }

    res.json(db.query(`
      SELECT pt.company_name AS partner, pt.model, pt.business_type,
        ROUND(SUM(${REVENUE_SQL}),2) AS revenue,
        ROUND(SUM(${PROFIT_SQL}),2) AS profit,
        SUM(s.qty) AS units, COUNT(*) AS orders
      FROM sales s JOIN partners pt ON pt.id=s.partner_id
      ${where} GROUP BY s.partner_id ORDER BY profit DESC LIMIT ?
    `, [...p, lim]));
  });

  /* ── Top products (Compare view: per market, side by side) ───── */
  router.get('/top-products', (req, res) => {
    const { mode, currency, REVENUE_SQL, PROFIT_SQL } = ctx(req);
    const { date_from, date_to, market, limit } = req.query;
    if (!date_from || !date_to) return res.status(400).json({ error: 'date_from and date_to required' });
    const p = [date_from, date_to]; let mf = '';
    if (market) { mf = ' AND s.market = ?'; p.push(market); }
    const rows = db.query(`
      SELECT p.id, p.item_series, p.variation, b.name AS brand_name,
        SUM(s.qty) AS units,
        ROUND(SUM(${REVENUE_SQL}),2) AS revenue,
        ROUND(SUM(${PROFIT_SQL}),2) AS profit
      FROM sales s JOIN products p ON p.id=s.product_id JOIN brands b ON b.id=p.brand_id
      WHERE ${VOIDED_FILTER} AND s.date BETWEEN ? AND ?${mf}
      GROUP BY p.id ORDER BY units DESC, revenue DESC LIMIT ?
    `, [...p, parseInt(limit) || 10]);
    res.json({ currency, rows });
  });

  /* ── All channels (partners + B2C) for Dashboard toggle ─────── */
  router.get('/all-channels', (req, res) => {
    const { mode, currency, REVENUE_SQL, PROFIT_SQL, COGS_SQL } = ctx(req);
    const { date_from, date_to, market } = req.query;
    let where = `WHERE ${VOIDED_FILTER}`;
    const p = [];
    if (date_from) { where += ' AND s.date >= ?'; p.push(date_from); }
    if (date_to)   { where += ' AND s.date <= ?'; p.push(date_to); }
    if (market)    { where += ' AND s.market = ?'; p.push(market); }

    const partnerSales = db.query(`
      SELECT pt.company_name AS name, 'Partner' AS category,
        COALESCE(pt.model,'—') AS type_label, pt.business_type,
        ROUND(SUM(${REVENUE_SQL}),2) AS revenue,
        ROUND(SUM(${PROFIT_SQL}),2)  AS profit,
        SUM(s.qty) AS units, COUNT(*) AS orders
      FROM sales s JOIN partners pt ON pt.id=s.partner_id
      ${where} AND s.partner_id IS NOT NULL
      GROUP BY s.partner_id ORDER BY profit DESC
    `, p);

    const b2cSales = db.query(`
      SELECT s.channel AS name, 'B2C' AS category,
        s.channel AS type_label, NULL AS business_type,
        ROUND(SUM(${REVENUE_SQL}),2) AS revenue,
        ROUND(SUM(${PROFIT_SQL}),2)  AS profit,
        SUM(s.qty) AS units, COUNT(*) AS orders
      FROM sales s
      ${where} AND s.partner_id IS NULL
      GROUP BY s.channel ORDER BY profit DESC
    `, p);

    const combined = [...partnerSales, ...b2cSales].sort((a,b) => (b.profit||0) - (a.profit||0));
    res.json(combined);
  });

  // GET /api/reports/upsell — Order Portal catalogue-vs-upsell comparison.
  // Scoped to APPROVED orders only, since that's when an order becomes a
  // real business outcome rather than just interest. $ amount uses each
  // product's CURRENT wholesale price as a proxy (portal_order_items only
  // stores qty, not price-at-order-time) — directionally accurate for
  // "is upsell working", not meant as an exact historical revenue figure.
  // ?market=MY → MY-link orders valued at MYR wholesale prices; default SG (as before).
  router.get('/upsell', (req, res) => {
    const mk = req.query.market === 'MY' ? 'MY' : 'SG';
    const pc = mk === 'MY' ? 'price_wholesale_my' : 'price_wholesale_sg';
    const rows = db.query(`
      SELECT poi.source, SUM(poi.qty) AS total_qty,
        SUM(poi.qty * COALESCE(p.${pc},0)) AS total_amount
      FROM portal_order_items poi
      JOIN portal_orders po ON po.id = poi.portal_order_id
      LEFT JOIN products p ON p.id = poi.product_id
      WHERE po.status = 'approved' AND po.voided_at IS NULL AND COALESCE(po.market,'SG') = ?
      GROUP BY poi.source
    `, [mk]);
    const result = { catalogue: { qty:0, amount:0 }, upsell: { qty:0, amount:0 } };
    rows.forEach(r => {
      const key = r.source === 'upsell' ? 'upsell' : 'catalogue';
      result[key] = { qty: r.total_qty || 0, amount: parseFloat((r.total_amount || 0).toFixed(2)) };
    });
    result.currency = mk === 'MY' ? 'MYR' : 'SGD';
    res.json(result);
  });

  // GET /api/reports/upsell/detail?source=upsell|catalogue — drill-down for
  // the Catalogue vs Upsell chart: who ordered what, and how much, under
  // that source tag. Same WHERE clause as /upsell (approved, not voided)
  // so the totals always agree with what the chart shows.
  router.get('/upsell/detail', (req, res) => {
    const { source } = req.query;
    const mk = req.query.market === 'MY' ? 'MY' : 'SG';
    const pc = mk === 'MY' ? 'price_wholesale_my' : 'price_wholesale_sg';
    if (source !== 'upsell' && source !== 'catalogue') {
      return res.status(400).json({ error: "source must be 'upsell' or 'catalogue'" });
    }

    const rows = db.query(`
      SELECT
        po.company_name, po.submitted_at,
        p.item_series, p.variation,
        b.name AS brand_name, b.color AS brand_color,
        poi.qty,
        COALESCE(p.${pc}, 0) AS unit_price
      FROM portal_order_items poi
      JOIN portal_orders po ON po.id = poi.portal_order_id
      LEFT JOIN products p ON p.id = poi.product_id
      LEFT JOIN brands   b ON b.id = p.brand_id
      WHERE po.status = 'approved' AND po.voided_at IS NULL
        AND COALESCE(poi.source, 'catalogue') = ? AND COALESCE(po.market,'SG') = ?
      ORDER BY po.submitted_at DESC
    `, [source, mk]);

    res.json(rows.map(r => ({
      company_name: r.company_name,
      submitted_at: r.submitted_at,
      item_series: r.item_series,
      variation: r.variation,
      brand_name: r.brand_name,
      brand_color: r.brand_color,
      qty: r.qty,
      amount: parseFloat((r.qty * r.unit_price).toFixed(2)),
    })));
  });

  // GET /api/reports/channel-performance — filter Profit/Revenue/Units/Brand
  // breakdown by channel + date range. Built for monitoring a specific
  // event (channel='Event Sale', the event's date range), but works for
  // any channel — same underlying revenue/profit formulas as the rest of
  // Reports & P&L, so the numbers are consistent with everything else.
  router.get('/channel-performance', (req, res) => {
    const { mode, currency, REVENUE_SQL, PROFIT_SQL, COGS_SQL } = ctx(req);
    const { channel, date_from, date_to, market } = req.query;
    const mf = market ? ' AND s.market = ?' : '';
    const mp = market ? [market] : [];
    if (!channel || !date_from || !date_to) {
      return res.status(400).json({ error: 'channel, date_from, date_to are required' });
    }

    const totals = db.queryOne(`
      SELECT
        COALESCE(SUM(s.qty), 0) AS units,
        ROUND(COALESCE(SUM(${REVENUE_SQL}), 0), 2) AS revenue,
        ROUND(COALESCE(SUM(${PROFIT_SQL}), 0), 2) AS profit,
        COUNT(*) AS transactions
      FROM sales s
      WHERE s.channel = ? AND s.date BETWEEN ? AND ? AND ${VOIDED_FILTER}${mf}
    `, [channel, date_from, date_to, ...mp]);

    const byBrand = db.query(`
      SELECT b.id AS brand_id, b.name AS brand_name, b.color AS brand_color,
        SUM(s.qty) AS units,
        ROUND(SUM(${REVENUE_SQL}), 2) AS revenue,
        ROUND(SUM(${PROFIT_SQL}), 2) AS profit
      FROM sales s
      JOIN products p ON p.id = s.product_id
      JOIN brands   b ON b.id = p.brand_id
      WHERE s.channel = ? AND s.date BETWEEN ? AND ? AND ${VOIDED_FILTER}
      GROUP BY b.id ORDER BY profit DESC
    `, [channel, date_from, date_to]);

    res.json({
      channel, currency, period: { from: date_from, to: date_to },
      totals: {
        units: totals?.units || 0,
        revenue: totals?.revenue || 0,
        profit: totals?.profit || 0,
        transactions: totals?.transactions || 0,
      },
      byBrand,
    });
  });

  return router;
}

module.exports = reportsRouter;
