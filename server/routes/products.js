const { Router } = require('express');
const archiver = require('archiver');
const ExcelJS = require('exceljs');
const sizeOf = require('image-size');
const { withEffectivePrice } = require('../lib/pricing');
const { uploadBuffer, getObjectStream, decodeDataUrl, buildImageKey, deleteObject } = require('../lib/bucket');
const { NEED_TAGS } = require('../lib/needTags');
const { compressPhoto } = require('../lib/productPhoto');
const { WEB_CATEGORIES } = require('../lib/gigwiWebCards');

const MAX_EXTRA_IMAGES = 5;   // + the main photo = 6 per SKU

// need_tags is stored as a JSON array string (see database.js) so a
// product can belong to more than one need — this always hands back a
// real array to API consumers rather than making every route remember to
// parse it. Defensive fallback to [] on anything unexpected (missing
// column on a not-yet-migrated row, corrupted value, etc.) rather than
// letting a bad value 500 the whole products list.
function withParsedNeedTags(product) {
  if (!product) return product;
  let need_tags = [];
  try {
    const parsed = JSON.parse(product.need_tags || '[]');
    if (Array.isArray(parsed)) need_tags = parsed;
  } catch (e) { /* leave as [] */ }
  return { ...product, need_tags };
}

module.exports = function(db) {
  const router = Router();

  // GET all products (with brand info joined)
  router.get('/', (req, res) => {
    const { brand_id, active, search } = req.query;
    let sql = `
      SELECT p.*, b.name AS brand_name, b.color AS brand_color
      FROM products p
      JOIN brands b ON b.id = p.brand_id
      WHERE 1=1
    `;
    const params = [];

    if (brand_id) { sql += ' AND p.brand_id = ?'; params.push(brand_id); }
    if (active !== undefined) { sql += ' AND p.is_active = ?'; params.push(active === 'true' ? 1 : 0); }
    if (search) {
      sql += ' AND (p.item_series LIKE ? OR p.variation LIKE ? OR p.barcode LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    sql += ' ORDER BY b.name, p.item_series, p.variation';
    res.json(db.query(sql, params).map(withEffectivePrice).map(withParsedNeedTags));
  });

  // ── Export all product images as a ZIP ────────────────────────────
  // Post-bucket-migration (Aug 2026): most products now have image_url
  // instead of image_data, so this fetches those straight from the
  // bucket (using the same credentials as everywhere else, not the
  // public proxy route — no need to round-trip through HTTP for a
  // server-to-bucket read). Falls back to the old base64 column for any
  // row that somehow wasn't migrated (shouldn't happen after the
  // startup migration runs, but this keeps the export working either
  // way rather than silently dropping those products from the zip).
  router.get('/export-images', async (req, res) => {
    const products = db.query(`
      SELECT p.id, p.item_series, p.variation, p.image_data, p.image_url, b.name AS brand_name
      FROM products p JOIN brands b ON b.id = p.brand_id
      WHERE (p.image_url IS NOT NULL AND p.image_url != '') OR (p.image_data IS NOT NULL AND p.image_data != '')
      ORDER BY b.name, p.item_series, p.variation
    `);

    if (!products.length) {
      return res.status(404).json({ error: 'No product images found to export.' });
    }

    res.attachment('pawvy_product_images.zip');
    const archive = archiver('zip', { zlib: { level: 9 } });
    archive.on('error', err => { throw err; });
    archive.pipe(res);

    const usedNames = new Set();

    for (const p of products) {
      let buffer, ext;
      try {
        if (p.image_url) {
          // image_url is "/api/uploads/<key>" — strip the known prefix to get the bucket key
          const key = p.image_url.replace(/^\/api\/uploads\//, '');
          const obj = await getObjectStream(key);
          const chunks = [];
          for await (const chunk of obj.Body) chunks.push(chunk);
          buffer = Buffer.concat(chunks);
          ext = (obj.ContentType || 'image/jpeg').split('/')[1]?.replace('jpeg', 'jpg') || 'jpg';
        } else {
          const decoded = decodeDataUrl(p.image_data);
          buffer = decoded.buffer;
          ext = decoded.extension;
        }
      } catch {
        continue; // skip anything unreadable rather than fail the whole export
      }

      let base = `${p.brand_name}_${p.item_series}${p.variation ? '_' + p.variation : ''}`
        .replace(/[^a-zA-Z0-9_\-]/g, '_')
        .replace(/_+/g, '_');
      let filename = `${base}.${ext}`;
      let n = 1;
      while (usedNames.has(filename)) { filename = `${base}_${++n}.${ext}`; } // avoid collisions from identical names
      usedNames.add(filename);

      archive.append(buffer, { name: filename });
    }

    archive.finalize();
  });

  // ── Export partner product sheet (.xlsx, embedded photos) ──────────
  // Built for the one-sheet format a business partner needs: Brand,
  // Item Series, Variation, Barcode, RRP (SGD), RRP Online (SGD),
  // Description, and the actual product photo embedded in the cell
  // (not a link/filename). Respects the same brand_id / search /
  // active filters as the main products list and the Export CSV
  // button, so "Export for Partner" exports exactly what's currently
  // filtered/visible on the Products & Pricing tab.
  router.get('/export-partner-sheet', async (req, res) => {
    const { brand_id, active, search } = req.query;
    // market=MY → MY prices (RM); anything else → SG prices (SGD), as before.
    const isMY = req.query.market === 'MY';
    let sql = `
      SELECT p.id, p.item_series, p.variation, p.barcode,
        p.price_rrp_sg, p.price_rrp_online_sg, p.price_rrp_my, p.price_rrp_online_my, p.description,
        p.image_data, p.image_url,
        b.name AS brand_name
      FROM products p JOIN brands b ON b.id = p.brand_id
      WHERE 1=1
    `;
    const params = [];
    if (brand_id) { sql += ' AND p.brand_id = ?'; params.push(brand_id); }
    if (active !== undefined) { sql += ' AND p.is_active = ?'; params.push(active === 'true' ? 1 : 0); }
    if (search) {
      sql += ' AND (p.item_series LIKE ? OR p.variation LIKE ? OR p.barcode LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    sql += ' ORDER BY b.name, p.item_series, p.variation';
    const products = db.query(sql, params);

    if (!products.length) {
      return res.status(404).json({ error: 'No products match the current filters.' });
    }

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Products');

    sheet.columns = [
      { header: 'Brand', key: 'brand', width: 18 },
      { header: 'Item Series', key: 'item_series', width: 24 },
      { header: 'Variation', key: 'variation', width: 18 },
      { header: 'Barcode', key: 'barcode', width: 16 },
      { header: isMY ? 'RRP (RM)' : 'RRP (SGD)', key: 'rrp', width: 12 },
      { header: isMY ? 'RRP Online (RM)' : 'RRP Online (SGD)', key: 'rrp_online', width: 16 },
      { header: 'Description', key: 'description', width: 40 },
      { header: 'Product Image', key: 'image', width: 18 },
    ];
    sheet.getRow(1).font = { bold: true };

    const IMG_BOX_PX = 110; // product photo is scaled to fit inside this square, aspect preserved
    const ROW_HEIGHT_PT = 85; // tall enough for the 110px photo box plus margin

    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      const rowNumber = i + 2; // row 1 is the header

      sheet.addRow({
        brand: p.brand_name,
        item_series: p.item_series,
        variation: p.variation || '',
        barcode: p.barcode || '',
        rrp: (isMY ? p.price_rrp_my : p.price_rrp_sg) != null ? (isMY ? p.price_rrp_my : p.price_rrp_sg) : '',
        rrp_online: (isMY ? p.price_rrp_online_my : p.price_rrp_online_sg) != null ? (isMY ? p.price_rrp_online_my : p.price_rrp_online_sg) : '',
        description: p.description || '',
        image: '',
      });
      sheet.getRow(rowNumber).height = ROW_HEIGHT_PT;

      // Fetch the actual photo — same source pattern as /export-images:
      // image_url -> bucket stream, image_data -> legacy base64 fallback.
      // Any failure here just leaves that one row's image cell blank;
      // it never fails the whole export.
      let buffer = null, ext = null;
      try {
        if (p.image_url) {
          const key = p.image_url.replace(/^\/api\/uploads\//, '');
          const obj = await getObjectStream(key);
          const chunks = [];
          for await (const chunk of obj.Body) chunks.push(chunk);
          buffer = Buffer.concat(chunks);
          const rawExt = (obj.ContentType || 'image/jpeg').split('/')[1] || 'jpeg';
          ext = rawExt === 'jpg' ? 'jpeg' : rawExt;
        } else if (p.image_data) {
          const decoded = decodeDataUrl(p.image_data);
          buffer = decoded.buffer;
          ext = decoded.extension === 'jpg' ? 'jpeg' : decoded.extension;
        }
      } catch {
        buffer = null;
      }

      if (buffer && ['jpeg', 'png', 'gif'].includes(ext)) {
        try {
          // Scale to fit inside the box while preserving aspect ratio,
          // rather than stretching every photo to a fixed square.
          let w = IMG_BOX_PX, h = IMG_BOX_PX;
          try {
            const dims = sizeOf(buffer);
            if (dims.width && dims.height) {
              const scale = Math.min(IMG_BOX_PX / dims.width, IMG_BOX_PX / dims.height);
              w = Math.max(1, Math.round(dims.width * scale));
              h = Math.max(1, Math.round(dims.height * scale));
            }
          } catch { /* fall back to the fixed square above */ }

          const imageId = workbook.addImage({ buffer, extension: ext });
          sheet.addImage(imageId, {
            tl: { col: 7, row: rowNumber - 1 },
            ext: { width: w, height: h },
            editAs: 'oneCell',
          });
        } catch {
          // malformed image data — skip the photo, row's text data still exports fine
        }
      }
    }

    const filename = `pawvy-partner-products-${isMY ? 'my-' : ''}${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await workbook.xlsx.write(res);
    res.end();
  });

  // GET single product
  router.get('/:id', (req, res) => {
    const product = db.queryOne(`
      SELECT p.*, b.name AS brand_name, b.color AS brand_color
      FROM products p JOIN brands b ON b.id = p.brand_id
      WHERE p.id = ?
    `, [req.params.id]);
    if (!product) return res.status(404).json({ error: 'Product not found' });
    res.json(withParsedNeedTags(withEffectivePrice(product)));
  });

  // POST create product
  router.post('/', (req, res) => {
    const {
      brand_id, barcode, item_series, variation,
      unit_cost, pack_size,
      price_wholesale_sg, price_consignment_sg, price_rrp_sg, price_rrp_online_sg,
      price_wholesale_my, price_rrp_my, price_rrp_online_my,
      notes
    } = req.body;

    if (!brand_id || !item_series) {
      return res.status(400).json({ error: 'brand_id and item_series are required' });
    }

    try {
      // Sanitize barcode: "-", "N/A", "n/a", blank → null so UNIQUE constraint isn't violated by placeholder text
      const cleanBarcode = (barcode && barcode.trim() && !['−','-','—','n/a','na','none','nil'].includes(barcode.trim().toLowerCase())) ? barcode.trim() : null;
      // pack_size is optional (units per box/case) — blank/0/invalid all mean
      // "no box size set", same as never having touched the field.
      const cleanPackSize = (pack_size !== undefined && pack_size !== null && pack_size !== '' && parseInt(pack_size) > 0)
        ? parseInt(pack_size) : null;
      // Online-platform RRP (Shopee/Lazada) — optional, freely editable,
      // independent of price_rrp_sg/my. Blank means "not set", same
      // convention as pack_size above.
      const cleanRrpOnlineSg = (price_rrp_online_sg !== undefined && price_rrp_online_sg !== null && price_rrp_online_sg !== '') ? parseFloat(price_rrp_online_sg) : null;
      const cleanRrpOnlineMy = (price_rrp_online_my !== undefined && price_rrp_online_my !== null && price_rrp_online_my !== '') ? parseFloat(price_rrp_online_my) : null;
      const result = db.run(`
        INSERT INTO products
          (brand_id, barcode, item_series, variation,
           unit_cost, pack_size, price_wholesale_sg, price_consignment_sg, price_rrp_sg, price_rrp_online_sg,
           price_wholesale_my, price_rrp_my, price_rrp_online_my, notes, hidden_from_partners)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `, [
        brand_id, cleanBarcode, item_series, variation || null,
        unit_cost || 0, cleanPackSize,
        price_wholesale_sg || 0, price_consignment_sg || 0, price_rrp_sg || 0, cleanRrpOnlineSg,
        price_wholesale_my || 0, price_rrp_my || 0, cleanRrpOnlineMy,
        notes || null, req.body.hidden_from_partners ? 1 : 0
      ]);

      const product = db.queryOne('SELECT p.*, b.name AS brand_name, b.color AS brand_color FROM products p JOIN brands b ON b.id = p.brand_id WHERE p.id = ?', [result.lastID]);
      res.status(201).json(withParsedNeedTags(product));
    } catch (e) {
      res.status(409).json({ error: 'Barcode already exists' });
    }
  });

  // PUT update product
  router.put('/:id', (req, res) => {
    const {
      brand_id, barcode, item_series, variation,
      unit_cost, pack_size,
      price_wholesale_sg, price_consignment_sg, price_rrp_sg, price_rrp_online_sg,
      price_wholesale_my, price_rrp_my, price_rrp_online_my,
      is_active, notes, description
    } = req.body;

    // pack_size is optional (units per box/case) — blank/0/invalid all mean
    // "no box size set", same as never having touched the field.
    const cleanPackSize = (pack_size !== undefined && pack_size !== null && pack_size !== '' && parseInt(pack_size) > 0)
      ? parseInt(pack_size) : null;
    // Online-platform RRP (Shopee/Lazada) — optional, freely editable,
    // independent of price_rrp_sg/my. Blank means "not set".
    const cleanRrpOnlineSg = (price_rrp_online_sg !== undefined && price_rrp_online_sg !== null && price_rrp_online_sg !== '') ? parseFloat(price_rrp_online_sg) : null;
    const cleanRrpOnlineMy = (price_rrp_online_my !== undefined && price_rrp_online_my !== null && price_rrp_online_my !== '') ? parseFloat(price_rrp_online_my) : null;

    db.run(`
      UPDATE products SET
        brand_id = ?, barcode = ?, item_series = ?, variation = ?,
        unit_cost = ?, pack_size = ?,
        price_wholesale_sg = ?, price_consignment_sg = ?, price_rrp_sg = ?, price_rrp_online_sg = ?,
        price_wholesale_my = ?, price_rrp_my = ?, price_rrp_online_my = ?,
        is_active = ?, notes = ?, description = ?,
        hidden_from_partners = COALESCE(?, hidden_from_partners),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [
      brand_id, barcode, item_series, variation,
      unit_cost, cleanPackSize,
      price_wholesale_sg, price_consignment_sg, price_rrp_sg, cleanRrpOnlineSg,
      price_wholesale_my, price_rrp_my, cleanRrpOnlineMy,
      is_active !== undefined ? is_active : 1, notes, description || null,
      req.body.hidden_from_partners === undefined ? null : (req.body.hidden_from_partners ? 1 : 0),
      req.params.id
    ]);

    const product = db.queryOne('SELECT p.*, b.name AS brand_name, b.color AS brand_color FROM products p JOIN brands b ON b.id = p.brand_id WHERE p.id = ?', [req.params.id]);
    res.json(withParsedNeedTags(product));
  });

  // PATCH /:id/discount — scoped discount + "New" badge management,
  // deliberately separate from the full PUT above (same reasoning as
  // sales.js's /:id/details endpoint: a narrow, purpose-built endpoint for
  // one specific thing is safer than routing every change through the full
  // product-edit form). Originally discount-only; now also handles the
  // "New" badge (is_new/new_until) since KT wanted one combined modal
  // ("Badge" button) rather than a second button in an already-long action
  // list — see the modal in client/src/pages/Products.jsx. Both groups are
  // independent of each other (a product can have either, both, or
  // neither) but share one endpoint and one Save action; the frontend
  // always sends the complete current state of both sections together
  // (same convention this endpoint already used for discount alone), so
  // there's no partial-update ambiguity to get wrong here.
  // Quick show/hide on POS, Order Portal and website (product stays Active internally)
  router.patch('/:id/visibility', (req, res) => {
    const hidden = req.body.hidden ? 1 : 0;
    const exists = db.queryOne('SELECT id FROM products WHERE id = ?', [req.params.id]);
    if (!exists) return res.status(404).json({ error: 'Product not found' });
    db.run('UPDATE products SET hidden_from_partners = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [hidden, req.params.id]);
    res.json({ id: Number(req.params.id), hidden_from_partners: hidden });
  });

  router.patch('/:id/discount', (req, res) => {
    const product = db.queryOne('SELECT id, price_rrp_sg FROM products WHERE id = ?', [req.params.id]);
    if (!product) return res.status(404).json({ error: 'Product not found.' });

    const { discount_pct, discount_start, discount_end, is_new, new_until } = req.body;
    const pct = discount_pct === undefined || discount_pct === null ? 0 : Number(discount_pct);

    if (Number.isNaN(pct) || pct < 0 || pct > 100) {
      return res.status(400).json({ error: 'discount_pct must be a number between 0 and 100.' });
    }
    if (discount_start && discount_end && discount_end < discount_start) {
      return res.status(400).json({ error: 'discount_end must be on or after discount_start.' });
    }

    db.run(`
      UPDATE products SET
        discount_pct = ?, discount_start = ?, discount_end = ?,
        is_new = ?, new_until = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [pct, discount_start || null, discount_end || null, is_new ? 1 : 0, new_until || null, req.params.id]);

    const updated = db.queryOne(`
      SELECT p.*, b.name AS brand_name, b.color AS brand_color
      FROM products p JOIN brands b ON b.id = p.brand_id WHERE p.id = ?
    `, [req.params.id]);
    res.json(withParsedNeedTags(withEffectivePrice(updated)));
  });

  // PATCH /:id/merchandising — Shop-by-Need tags, "Best for" line, and
  // Pawvy's Pick flag. Deliberately a separate endpoint from the main PUT
  // above, same reasoning as /:id/discount: these are website-facing
  // merchandising fields with nothing to do with pricing/inventory, and
  // keeping them on their own narrow endpoint means a bug here can't
  // touch the core product-edit form, and vice versa.
  router.patch('/:id/merchandising', (req, res) => {
    const product = db.queryOne('SELECT id FROM products WHERE id = ?', [req.params.id]);
    if (!product) return res.status(404).json({ error: 'Product not found.' });

    const { need_tags, best_for, is_pawvy_pick } = req.body;

    // GiGwi website card fields (optional; only touched when sent). Validated up front so a
    // bad value never leaves the product half-saved.
    const { web_category, web_card, web_label, web_featured } = req.body;
    const webSent = web_category !== undefined;
    let webCat = null, webCard = null, webLabel = null;
    if (webSent) {
      webCat = String(web_category || '').trim().toLowerCase();
      if (webCat !== '' && !WEB_CATEGORIES.includes(webCat)) {
        return res.status(400).json({ error: `Unknown website category. Choose one of: ${WEB_CATEGORIES.join(', ')}.` });
      }
      webCard = String(web_card || '').trim();
      webLabel = String(web_label || '').trim();
      if (webCat !== '' && !webCard) {
        return res.status(400).json({ error: 'Give this product a card name for the website category page.' });
      }
      if (webCat === '') { webCard = ''; webLabel = ''; }
    }

    let tagsArray = [];
    if (need_tags !== undefined) {
      if (!Array.isArray(need_tags)) {
        return res.status(400).json({ error: 'need_tags must be an array.' });
      }
      const invalid = need_tags.filter(t => !NEED_TAGS.includes(t));
      if (invalid.length) {
        return res.status(400).json({ error: `Unknown need tag(s): ${invalid.join(', ')}. Valid tags: ${NEED_TAGS.join(', ')}.` });
      }
      tagsArray = need_tags;
    } else {
      // Not included in this request — keep whatever's already stored
      // rather than silently wiping it (same convention as best_for/
      // is_pawvy_pick below).
      const current = db.queryOne('SELECT need_tags FROM products WHERE id = ?', [req.params.id]);
      try { tagsArray = JSON.parse(current.need_tags || '[]'); } catch (e) { tagsArray = []; }
    }

    db.run(`
      UPDATE products SET
        need_tags = ?, best_for = ?, is_pawvy_pick = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [
      JSON.stringify(tagsArray),
      best_for !== undefined ? (best_for || null) : db.queryOne('SELECT best_for FROM products WHERE id = ?', [req.params.id]).best_for,
      is_pawvy_pick !== undefined ? (is_pawvy_pick ? 1 : 0) : db.queryOne('SELECT is_pawvy_pick FROM products WHERE id = ?', [req.params.id]).is_pawvy_pick,
      req.params.id
    ]);

    if (webSent) {
      db.run('UPDATE products SET web_category = ?, web_card = ?, web_label = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [webCat, webCard, webLabel, req.params.id]);
      // "Featured" belongs to the whole card, so it is kept the same on every size in it.
      const feat = web_featured ? 1 : 0;
      if (webCat !== '') {
        const me = db.queryOne('SELECT brand_id FROM products WHERE id = ?', [req.params.id]);
        db.run('UPDATE products SET web_featured = ? WHERE brand_id = ? AND web_category = ? AND web_card = ?',
          [feat, me.brand_id, webCat, webCard]);
      } else {
        db.run('UPDATE products SET web_featured = 0 WHERE id = ?', [req.params.id]);
      }
    }

    const updated = db.queryOne(`
      SELECT p.*, b.name AS brand_name, b.color AS brand_color
      FROM products p JOIN brands b ON b.id = p.brand_id WHERE p.id = ?
    `, [req.params.id]);
    res.json(withParsedNeedTags(withEffectivePrice(updated)));
  });

  // DELETE (soft delete — set inactive)
  // DELETE /:id/permanent — genuinely removes the product row, unlike
  // the archive-only route above. Only allowed when the SKU has zero
  // footprint in any table that represents real historical/financial
  // records — sales, invoices, orders, consignments, and inventory
  // audit trails must never silently disappear (they're what the Sales
  // Ledger, invoices, and reports are built from). If any of those exist,
  // this refuses with a breakdown of exactly what's blocking it, and the
  // right move is to archive instead (already fully supported — an
  // archived SKU already disappears from POS/Portal/website).
  //
  // Purely operational/reference state (current stock levels, restock
  // checklist line items, cost reference config — not financial records,
  // nothing the Sales Ledger or an invoice depends on) is safe to clear
  // automatically as part of the delete, so it doesn't block on those.
  //
  // Requires the SKU to already be archived first (is_active = 0) — a
  // deliberate two-step gate so a permanent delete can never happen by
  // accident on something still live.
  const PERMANENT_DELETE_BLOCKING_TABLES = [
    ['sales', 'sales record(s)'],
    ['invoice_items', 'invoice line item(s)'],
    ['website_order_items', 'website order line item(s)'],
    ['portal_order_items', 'portal order line item(s)'],
    ['shipment_line_items', 'shipment line item(s)'],
    ['consignment_items', 'consignment item(s)'],
    ['consignment_placements', 'consignment placement(s)'],
    ['consignment_returns', 'consignment return(s)'],
    ['consignment_count_items', 'consignment count item(s)'],
    ['consignment_snapshots', 'consignment snapshot(s)'],
    ['inventory_movements', 'inventory movement record(s)'],
    ['inventory_adjustments', 'inventory adjustment record(s)'],
    ['cost_variance_ledger', 'cost variance ledger entr(y/ies)'],
  ];
  const PERMANENT_DELETE_SAFE_TO_CLEAR_TABLES = ['inventory_levels', 'sku_cost_reference', 'restock_checklist_items'];

  router.delete('/:id/permanent', (req, res) => {
    const product = db.queryOne('SELECT id, is_active, item_series FROM products WHERE id = ?', [req.params.id]);
    if (!product) return res.status(404).json({ error: 'Product not found.' });
    if (product.is_active) {
      return res.status(400).json({ error: 'Archive this SKU first before permanently deleting it — a deliberate two-step so this can never happen by accident on something still live.' });
    }

    const blockers = PERMANENT_DELETE_BLOCKING_TABLES
      .map(([table, label]) => {
        const { c } = db.queryOne(`SELECT COUNT(*) as c FROM ${table} WHERE product_id = ?`, [req.params.id]);
        return c > 0 ? `${c} ${label}` : null;
      })
      .filter(Boolean);

    if (blockers.length > 0) {
      return res.status(409).json({
        error: `Can't permanently delete "${product.item_series}" — it has real history: ${blockers.join(', ')}. Archiving already removes it from POS/Portal/website; permanent delete is only for SKUs with no transaction history at all (e.g. entered by mistake).`,
        blockers,
      });
    }

    for (const table of PERMANENT_DELETE_SAFE_TO_CLEAR_TABLES) {
      db.run(`DELETE FROM ${table} WHERE product_id = ?`, [req.params.id]);
    }
    db.run('DELETE FROM products WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
  });

  router.delete('/:id', (req, res) => {
    db.run('UPDATE products SET is_active = 0 WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
  });

  // ── Product image (Railway Storage Bucket, Aug 2026) ───────────────
  // POST /api/products/:id/image — body: { image_data: "data:image/jpeg;base64,..." }
  // Client-side upload UI is unchanged (still reads the file as base64
  // and POSTs it) — only what the SERVER does with it changed: decode →
  // upload to the bucket → store the resulting proxied URL in image_url.
  // image_data itself is no longer written for new uploads.
  //
  // If this product already had an image (i.e. this is a "Replace
  // Image" rather than a first upload), the OLD bucket object is cleaned
  // up too — the new one is uploaded first and only deleted after that
  // succeeds, so a failed upload never leaves the product with no image
  // at all.
  router.post('/:id/image', async (req, res) => {
    const { image_data } = req.body;
    if (!image_data) return res.status(400).json({ error: 'image_data required' });
    if (!image_data.startsWith('data:image/')) return res.status(400).json({ error: 'Must be a base64 image data URI' });

    try {
      const existing = db.queryOne('SELECT image_url FROM products WHERE id = ?', [req.params.id]);
      const raw = decodeDataUrl(image_data);
      const { buffer, contentType, extension } = await compressPhoto(raw.buffer, raw.contentType);
      const { key, url } = buildImageKey('products', req.params.id, extension);
      await uploadBuffer(key, buffer, contentType);
      db.run('UPDATE products SET image_url = ?, image_data = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [url, req.params.id]);
      cleanupIfUnused(existing?.image_url);
      res.json({ ok: true, image_url: url });
    } catch (err) {
      res.status(502).json({ error: 'Image upload to storage failed: ' + err.message });
    }
  });

  router.delete('/:id/image', async (req, res) => {
    const product = db.queryOne('SELECT image_url FROM products WHERE id = ?', [req.params.id]);
    db.run('UPDATE products SET image_data = NULL, image_url = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [req.params.id]);
    // Best-effort bucket cleanup — don't fail the request if this errors,
    // the DB is already the source of truth and a stray orphaned object
    // in the bucket costs fractions of a cent, not worth blocking on.
    cleanupIfUnused(product?.image_url);
    res.json({ ok: true });
  });

  // ── Extra product photos (Nov 2026) ────────────────────────────────
  // The main photo stays products.image_url (everything that already uses it is
  // untouched). Up to MAX_EXTRA_IMAGES more live in product_images, in order.
  // "Copy from another SKU" reuses the SAME bucket file (no duplicate upload),
  // so a bucket file is only deleted when nothing references it any more.
  function cleanupIfUnused(url) {
    if (!url) return;
    const used = db.queryOne('SELECT 1 AS x FROM products WHERE image_url = ? UNION SELECT 1 FROM product_images WHERE image_url = ?', [url, url]);
    if (!used) deleteObject(url.replace(/^\/api\/uploads\//, '')).catch(() => {});
  }
  const listImages = (productId) =>
    db.query('SELECT id, position, image_url FROM product_images WHERE product_id = ? ORDER BY position, id', [productId]);
  function renumber(productId) {
    listImages(productId).forEach((r, i) => db.run('UPDATE product_images SET position = ? WHERE id = ?', [i + 1, r.id]));
  }

  router.get('/:id/images', (req, res) => {
    res.json({ max_extra: MAX_EXTRA_IMAGES, images: listImages(req.params.id) });
  });

  router.post('/:id/images', async (req, res) => {
    const { image_data } = req.body;
    if (!image_data || !image_data.startsWith('data:image/')) return res.status(400).json({ error: 'Must be a base64 image data URI' });
    if (!db.queryOne('SELECT id FROM products WHERE id = ?', [req.params.id])) return res.status(404).json({ error: 'Product not found.' });
    if (listImages(req.params.id).length >= MAX_EXTRA_IMAGES) {
      return res.status(400).json({ error: `A product can have the main photo plus ${MAX_EXTRA_IMAGES} extra photos.` });
    }
    try {
      const raw = decodeDataUrl(image_data);
      const { buffer, contentType, extension } = await compressPhoto(raw.buffer, raw.contentType);
      const { key, url } = buildImageKey('products', req.params.id, extension);
      await uploadBuffer(key, buffer, contentType);
      // Re-check after the upload so two quick uploads can't exceed the limit.
      const count = listImages(req.params.id).length;
      if (count >= MAX_EXTRA_IMAGES) { deleteObject(key).catch(() => {}); return res.status(400).json({ error: `Limit of ${MAX_EXTRA_IMAGES} extra photos reached.` }); }
      db.run('INSERT INTO product_images (product_id, position, image_url) VALUES (?,?,?)', [req.params.id, count + 1, url]);
      res.json({ ok: true, images: listImages(req.params.id) });
    } catch (err) {
      res.status(502).json({ error: 'Image upload to storage failed: ' + err.message });
    }
  });

  router.delete('/:id/images/:imgId', (req, res) => {
    const row = db.queryOne('SELECT id, image_url FROM product_images WHERE id = ? AND product_id = ?', [req.params.imgId, req.params.id]);
    if (!row) return res.status(404).json({ error: 'Photo not found.' });
    db.run('DELETE FROM product_images WHERE id = ?', [row.id]);
    renumber(req.params.id);
    cleanupIfUnused(row.image_url);
    res.json({ ok: true, images: listImages(req.params.id) });
  });

  // PUT /:id/images/order  { ids: [imageId, ...] } — new display order
  router.put('/:id/images/order', (req, res) => {
    const ids = (req.body.ids || []).map(Number);
    const current = listImages(req.params.id).map(r => r.id);
    if (ids.length !== current.length || !ids.every(i => current.includes(i))) {
      return res.status(400).json({ error: 'ids must list every extra photo of this product exactly once.' });
    }
    ids.forEach((id, i) => db.run('UPDATE product_images SET position = ? WHERE id = ?', [i + 1, id]));
    res.json({ ok: true, images: listImages(req.params.id) });
  });

  // POST /:id/images/copy-from/:srcId  { include_main?: boolean }
  // Replaces THIS product's extra photos with the other SKU's (same files, no
  // re-upload). include_main also copies the main photo.
  router.post('/:id/images/copy-from/:srcId', (req, res) => {
    const { id, srcId } = req.params;
    if (String(id) === String(srcId)) return res.status(400).json({ error: 'Pick a different SKU to copy from.' });
    const src = db.queryOne('SELECT id, image_url FROM products WHERE id = ?', [srcId]);
    const dst = db.queryOne('SELECT id, image_url FROM products WHERE id = ?', [id]);
    if (!src || !dst) return res.status(404).json({ error: 'Product not found.' });
    const old = listImages(id);
    const copied = listImages(srcId).slice(0, MAX_EXTRA_IMAGES);
    db.run('DELETE FROM product_images WHERE product_id = ?', [id]);
    copied.forEach((r, i) => db.run('INSERT INTO product_images (product_id, position, image_url) VALUES (?,?,?)', [id, i + 1, r.image_url]));
    let oldMain = null;
    if (req.body?.include_main && src.image_url) {
      oldMain = dst.image_url;
      db.run('UPDATE products SET image_url = ?, image_data = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [src.image_url, id]);
    }
    old.forEach(r => cleanupIfUnused(r.image_url));
    if (oldMain && oldMain !== src.image_url) cleanupIfUnused(oldMain);
    res.json({ ok: true, images: listImages(id), image_url: req.body?.include_main && src.image_url ? src.image_url : dst.image_url });
  });

  // ── Portal display order (Phase 6) ─────────────────────────────
  // POST /api/products/:id/portal-order — body: { portal_sort_order: number|null }
  // Controls manual ordering within a brand on the public Order Portal.
  // Lower numbers show first; null falls back to alphabetical.
  router.post('/:id/portal-order', (req, res) => {
    const { portal_sort_order } = req.body;
    const val = (portal_sort_order === '' || portal_sort_order === null || portal_sort_order === undefined)
      ? null : parseInt(portal_sort_order);
    db.run('UPDATE products SET portal_sort_order = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [val, req.params.id]);
    res.json({ ok: true, portal_sort_order: val });
  });

  return router;
};
