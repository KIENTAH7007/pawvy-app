// GiGwi "Shop by category" cards on pawvy.co (Dec 2026).
//
// Before: the website decided which GiGwi SKU sits in which category card
// from a fixed list in its own code. Now the Pawvy App holds it: each
// product can have a website category, card name, size label and featured
// flag (Products & Pricing -> Shop Settings), and the website builds the
// cards from those. Archiving a SKU therefore removes it from its card
// everywhere, with no website change.
//
// This file holds (1) the allowed categories and (2) a ONE-TIME fill of the
// new fields for the existing GiGwi SKUs, copied from the list the website
// used until now (server/data/gigwiWebMap.json, one row per SKU prefix).
// The fill only runs once (marker in one_time_migrations) and only touches
// products whose fields are still empty, so it can never overwrite what KT
// sets by hand later.
const WEB_CATEGORIES = ['ball', 'chew', 'plush', 'enrichment', 'cat'];

function runBackfill({ query, run }, log = console.log) {
  const map = require('../data/gigwiWebMap.json');
  const brand = query("SELECT id FROM brands WHERE LOWER(name) = 'gigwi' LIMIT 1")[0];
  if (!brand) return { skipped: 'no GiGwi brand' };
  // Active SKUs first, same as the website's "first match" rule.
  const products = query(
    'SELECT id, item_series, variation, is_active FROM products WHERE brand_id = ? ORDER BY is_active DESC, id', [brand.id]);
  let filled = 0; const unmatched = []; const multi = [];
  for (const m of map) {
    const needle = String(m.prefix).toLowerCase();
    const hits = products.filter(p => `${p.item_series || ''} ${p.variation || ''}`.toLowerCase().includes(needle));
    if (!hits.length) { unmatched.push(m.prefix); continue; }
    if (hits.length > 1) multi.push(`${m.prefix} x${hits.length}`);
    const p = hits[0];
    run(`UPDATE products SET web_category = ?, web_card = ?, web_label = ?, web_featured = ?
         WHERE id = ? AND web_category IS NULL`,
      [m.category, m.card, m.label || '', m.featured ? 1 : 0, p.id]);
    filled++;
  }
  log(`GiGwi website cards: filled ${filled} of ${map.length} SKUs` +
    (unmatched.length ? `; no product found for prefix ${unmatched.join(', ')}` : '') +
    (multi.length ? `; several products matched (first one used): ${multi.join(', ')}` : ''));
  return { filled, unmatched, multi };
}

module.exports = { WEB_CATEGORIES, runBackfill };
