const initSqlJs = require('sql.js');
const fs        = require('fs');
const path      = require('path');

// ── Path resolution ───────────────────────────────────────────────
// Local dev:  data/pawvy.db  (relative to project root)
// Railway:    /data/pawvy.db (persistent volume, set via DATABASE_PATH env var)
const IS_PROD   = !!process.env.RAILWAY_ENVIRONMENT || process.env.NODE_ENV === 'production';
const PROD_PATH = process.env.DATABASE_PATH || '/data/pawvy.db';
const DEV_PATH  = path.join(__dirname, '..', 'data', 'pawvy.db');
const SEED_PATH = path.join(__dirname, '..', 'data', 'seed.db');
const DB_PATH   = IS_PROD ? PROD_PATH : DEV_PATH;

// Save interval (ms) — batch writes to avoid excessive disk I/O
const SAVE_INTERVAL_MS = 5000;
let db         = null;
let saveTimer  = null;
let isDirty    = false;

function scheduleSave() {
  isDirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (isDirty) persistToDisk();
  }, SAVE_INTERVAL_MS);
}

function persistToDisk() {
  if (!db) return;
  try {
    const data = db.export();
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    fs.writeFileSync(DB_PATH, Buffer.from(data));
    isDirty = false;
  } catch (e) {
    console.error('⚠️  DB save failed:', e.message);
  }
}

// Graceful shutdown — flush to disk before exit
process.on('SIGTERM', () => { persistToDisk(); process.exit(0); });
process.on('SIGINT',  () => { persistToDisk(); process.exit(0); });

// ── sql.js wrapper ────────────────────────────────────────────────
function query(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function queryOne(sql, params = []) {
  return query(sql, params)[0] || null;
}

function run(sql, params = []) {
  db.run(sql, params);
  const lastID = db.exec('SELECT last_insert_rowid() AS id')[0]?.values[0]?.[0];
  scheduleSave();
  return { lastID, changes: db.getRowsModified() };
}

function runNoSave(sql, params = []) {
  db.run(sql, params);
}

// ── Initialise ────────────────────────────────────────────────────
async function init() {
  const SQL = await initSqlJs();

  // Decide which database file to load
  if (fs.existsSync(DB_PATH)) {
    db = new SQL.Database(fs.readFileSync(DB_PATH));
    console.log(`✅ Loaded database: ${DB_PATH}`);
  } else if (IS_PROD && fs.existsSync(SEED_PATH)) {
    // First deploy on Railway — copy seed database to persistent volume
    fs.mkdirSync(path.dirname(PROD_PATH), { recursive: true });
    fs.copyFileSync(SEED_PATH, PROD_PATH);
    db = new SQL.Database(fs.readFileSync(PROD_PATH));
    console.log(`✅ First deploy: copied seed DB to ${PROD_PATH}`);
  } else {
    // Brand new database
    db = new SQL.Database();
    console.log(`✅ Created new database at ${DB_PATH}`);
  }

  createSchema();
  persistToDisk(); // ensure the file exists on disk
  return { query, queryOne, run };
}

// ── Schema (idempotent — safe to run on existing DB) ─────────────
function createSchema() {
  db.run('PRAGMA journal_mode = WAL;');
  db.run('PRAGMA foreign_keys = ON;');

  const tables = [
    `CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS brands (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      color TEXT NOT NULL DEFAULT '#888888',
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS brand_restock_settings (
      brand_id INTEGER PRIMARY KEY REFERENCES brands(id) ON DELETE CASCADE,
      lead_time_weeks REAL NOT NULL DEFAULT 8,
      cover_months REAL NOT NULL DEFAULT 3,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      brand_id INTEGER NOT NULL REFERENCES brands(id),
      barcode TEXT UNIQUE,
      item_series TEXT NOT NULL,
      variation TEXT,
      unit_cost REAL DEFAULT 0,
      price_wholesale_sg REAL DEFAULT 0,
      price_consignment_sg REAL DEFAULT 0,
      price_rrp_sg REAL DEFAULT 0,
      price_wholesale_my REAL DEFAULT 0,
      price_rrp_my REAL DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS partners (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_name TEXT NOT NULL,
      pic_name TEXT,
      business_type TEXT,
      model TEXT,
      market TEXT DEFAULT 'SG',
      address TEXT,
      phone TEXT,
      email TEXT,
      notes TEXT,
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS partner_brands (
      partner_id INTEGER NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
      brand_id INTEGER NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      PRIMARY KEY (partner_id, brand_id)
    )`,
    `CREATE TABLE IF NOT EXISTS sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date DATE NOT NULL,
      product_id INTEGER NOT NULL REFERENCES products(id),
      partner_id INTEGER REFERENCES partners(id),
      channel TEXT NOT NULL,
      market TEXT DEFAULT 'SG',
      qty INTEGER NOT NULL,
      unit_cost REAL NOT NULL DEFAULT 0,
      unit_price REAL NOT NULL DEFAULT 0,
      platform_fee_pct REAL DEFAULT 0,
      platform_fee_amt REAL DEFAULT 0,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS inventory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      location TEXT NOT NULL,
      partner_id INTEGER REFERENCES partners(id),
      qty INTEGER NOT NULL DEFAULT 0,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS consignment_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      partner_id INTEGER NOT NULL REFERENCES partners(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      qty_placed INTEGER NOT NULL DEFAULT 0,
      qty_sold INTEGER NOT NULL DEFAULT 0,
      qty_returned INTEGER NOT NULL DEFAULT 0,
      date_placed DATE,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS consignment_placements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      partner_id INTEGER NOT NULL REFERENCES partners(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      date DATE NOT NULL,
      qty INTEGER NOT NULL,
      unit_cost REAL DEFAULT 0,
      consignment_price REAL DEFAULT 0,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS consignment_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      partner_id INTEGER NOT NULL REFERENCES partners(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      date DATE NOT NULL,
      qty INTEGER NOT NULL,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS consignment_counts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      partner_id INTEGER NOT NULL REFERENCES partners(id),
      date DATE NOT NULL,
      notes TEXT,
      invoiced INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS consignment_count_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      count_id INTEGER NOT NULL REFERENCES consignment_counts(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      qty_on_hand INTEGER NOT NULL DEFAULT 0,
      qty_counted INTEGER NOT NULL DEFAULT 0,
      qty_discrepancy INTEGER NOT NULL DEFAULT 0,
      consignment_price REAL DEFAULT 0,
      unit_cost REAL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS consignment_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      partner_id INTEGER NOT NULL REFERENCES partners(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      snapshot_date DATE NOT NULL,
      period_label TEXT,
      on_hand_qty INTEGER NOT NULL DEFAULT 0,
      consignment_price REAL DEFAULT 0,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS partner_addresses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      partner_id INTEGER NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      address TEXT NOT NULL,
      pic_name TEXT,
      phone TEXT,
      is_primary INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number TEXT UNIQUE NOT NULL,
      type TEXT DEFAULT 'Invoice',
      partner_id INTEGER REFERENCES partners(id),
      date DATE NOT NULL,
      due_date DATE,
      market TEXT DEFAULT 'SG',
      currency TEXT DEFAULT 'SGD',
      subtotal REAL DEFAULT 0,
      discount REAL DEFAULT 0,
      total REAL DEFAULT 0,
      status TEXT DEFAULT 'Draft',
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id),
      description TEXT,
      qty INTEGER DEFAULT 1,
      unit_price REAL DEFAULT 0,
      line_total REAL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS operating_costs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date DATE NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      amount REAL NOT NULL,
      market TEXT DEFAULT 'SG',
      receipt_ref TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS inventory_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date DATE NOT NULL,
      product_id INTEGER NOT NULL REFERENCES products(id),
      location TEXT NOT NULL,
      type TEXT NOT NULL,
      qty_change INTEGER NOT NULL,
      reference TEXT,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS inventory_levels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      location TEXT NOT NULL,
      qty INTEGER NOT NULL DEFAULT 0,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(product_id, location)
    )`,
    `CREATE TABLE IF NOT EXISTS inventory_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date DATE NOT NULL,
      product_id INTEGER NOT NULL REFERENCES products(id),
      type TEXT NOT NULL,
      qty_change INTEGER NOT NULL,
      reason TEXT,
      cost_impact REAL DEFAULT 0,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    // Order Portal (Phase 6) — public submissions awaiting internal review/approval
    `CREATE TABLE IF NOT EXISTS portal_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_name TEXT NOT NULL,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      partner_id INTEGER REFERENCES partners(id),
      created_sale_ids TEXT,
      submitted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      reviewed_at DATETIME
    )`,
    `CREATE TABLE IF NOT EXISTS portal_order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      portal_order_id INTEGER NOT NULL REFERENCES portal_orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      qty INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    // Shipments (Phase 7) — supplier orders, landed cost, cost variance tracking.
    // Skeleton only for this patch: tables exist but no read/write logic uses them yet.
    `CREATE TABLE IF NOT EXISTS shipments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shipment_code TEXT UNIQUE NOT NULL,
      brand_id INTEGER REFERENCES brands(id),
      supplier_name TEXT,
      currency TEXT NOT NULL DEFAULT 'SGD',
      order_date DATE,
      arrival_date DATE,
      costed_date DATE,
      status TEXT NOT NULL DEFAULT 'ordered',
      received_warehouse TEXT DEFAULT 'Mega',
      fx_rate_actual REAL,
      fx_processing_charge REAL DEFAULT 0,
      cashback REAL DEFAULT 0,
      forwarder_invoice_value REAL DEFAULT 0,
      permit_invoice_value REAL DEFAULT 0,
      avs_payment REAL DEFAULT 0,
      gst_amount REAL DEFAULT 0,
      freight_apportion_method TEXT DEFAULT 'value',
      total_landed_cost REAL DEFAULT 0,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS shipment_line_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      qty_ordered INTEGER DEFAULT 0,
      qty_received INTEGER DEFAULT 0,
      unit_cost_original_currency REAL DEFAULT 0,
      weight_per_unit REAL,
      landed_cost_per_unit REAL,
      inventory_synced INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS shipment_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
      document_type TEXT NOT NULL,
      file_path TEXT,
      file_name TEXT,
      uploaded_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS sku_cost_reference (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      effective_date DATE NOT NULL,
      cost_original_currency REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      weight_per_unit REAL,
      source_shipment_id INTEGER REFERENCES shipments(id),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS cost_variance_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      landed_cost REAL NOT NULL,
      set_cost_price REAL NOT NULL,
      variance_amount REAL NOT NULL,
      variance_pct REAL NOT NULL,
      flag TEXT NOT NULL,
      logged_date DATE NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    // Restock Checklist — staged Storhub <-> Home transfer prep, so a
    // physical warehouse run can be checked off item-by-item and then
    // committed as real inventory transfers in one action.
    `CREATE TABLE IF NOT EXISTS restock_checklists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT,
      direction TEXT NOT NULL DEFAULT 'hougang_to_mega',
      status TEXT NOT NULL DEFAULT 'draft',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      completed_at DATETIME
    )`,
    `CREATE TABLE IF NOT EXISTS restock_checklist_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      checklist_id INTEGER NOT NULL REFERENCES restock_checklists(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      qty_planned INTEGER NOT NULL DEFAULT 0,
      qty_taken INTEGER,
      checked INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // ── Foundation phase: customer database + BUTTONS rewards ────────
    // See pawvy-buttons-spec.md for the full agreed rules this schema
    // implements. Backend is the single source of truth — the future
    // pawvy.co website calls these via API, it never maintains its own
    // separate customer store.

    // One row per pawrent account. Created either by POS (unverified
    // until the magic-link is clicked) or self-signup on the website
    // (verified immediately). email is the login identity going forward.
    `CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      address TEXT,
      phone TEXT,
      email TEXT UNIQUE,
      account_status TEXT NOT NULL DEFAULT 'unverified',
      signup_source TEXT,
      referred_by_customer_id INTEGER REFERENCES customers(id),
      referral_code TEXT UNIQUE,
      instagram_handle TEXT,
      preferred_contact_channel TEXT,
      profile_bonus_claimed INTEGER NOT NULL DEFAULT 0,
      pdpa_consent INTEGER NOT NULL DEFAULT 0,
      pdpa_consent_text TEXT,
      pdpa_consent_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // Second-layer profile data. Separate table (not columns on customers)
    // so a pawrent can register more than one pet later without a schema
    // change — even though the current UI/bonus logic assumes one pet.
    `CREATE TABLE IF NOT EXISTS customer_pets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      name TEXT,
      breed TEXT,
      weight REAL,
      birthday DATE,
      allergies TEXT,
      favorite_item TEXT,
      chew_power TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // Magic-link auth. One row per link issued; used_at marks it consumed
    // so a link can't be replayed after the customer has already clicked it.
    `CREATE TABLE IF NOT EXISTS auth_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      purpose TEXT NOT NULL DEFAULT 'login',
      expires_at DATETIME NOT NULL,
      used_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // Admin-editable earn-rate multiplier windows (e.g. "Button's Birthday
    // Week", 2x). No code changes needed to run a campaign — just a row here.
    `CREATE TABLE IF NOT EXISTS campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      multiplier REAL NOT NULL DEFAULT 1,
      scope TEXT NOT NULL DEFAULT 'site_wide',
      scope_value TEXT,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // Admin-editable free-text messages for the website's homepage marquee
    // ticker — campaigns, event/booth announcements, or anything else KT
    // wants scrolling across the site, updatable from the Pawvy App with
    // no website code changes needed. `sort_order` controls display order
    // (lower first); ties broken by id. Only is_active=1 rows are ever
    // returned to the public website endpoint.
    `CREATE TABLE IF NOT EXISTS ticker_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      text TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // Hand-picked images for the website's homepage Instagram section.
    // Previously rendered via Instagram's own official embed script
    // (instagram.com/embed.js) — replaced because it showed the full post
    // card (caption, like count, Instagram's own UI) rather than a clean
    // photo grid. Now KT uploads the actual image (image_data, base64 —
    // added via ALTER TABLE below, same pattern as products.image_data)
    // plus an optional destination link (link_url — a specific post or
    // just the Pawvy profile). `sort_order` controls left-to-right order.
    `CREATE TABLE IF NOT EXISTS instagram_posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // The reusable "full-width takeover" homepage banner, for announcing a
    // new brand (Wild Balance being the first case this was built for) —
    // see the Nov 2026 homepage-hero discussion. KT uploads an image and a
    // short headline, sets a link (where clicking the banner goes — falls
    // back to the brand gallery if left blank, so it's never a dead click),
    // and a start/end date window, same is_active + date-window pattern
    // already used for campaigns and the New badge. Kept as a small history
    // table (like instagram_posts/ticker_messages) rather than a single
    // settings row, purely so past launches stay on record for reference —
    // only ever one is expected to be genuinely active (is_active=1 AND
    // within its date window) at a time, though the public endpoint picks
    // the most recent if more than one somehow qualifies at once.
    `CREATE TABLE IF NOT EXISTS homepage_banners (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      image_data TEXT,
      headline TEXT,
      link_url TEXT,
      start_date DATE,
      end_date DATE,
      is_active INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // Shop-by-Need testimonials (Aug 2026, per KT) — shown on each need's
    // page, tied to exactly one need_tag (a testimonial about dental
    // chews only makes sense on the Dental page, not repeated everywhere)
    // and optionally one product, for a shoppable "Add to cart" row on
    // the card. image_url is always the primary/only photo; image_url_after
    // is optional — if set, the card shows a before/after split (labelled),
    // if not, it's just a single photo with no label. This mirrors the
    // homepage banner's optional-second-image convention (image_url_mobile)
    // rather than inventing a new pattern.
    `CREATE TABLE IF NOT EXISTS testimonials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      need_tag TEXT NOT NULL,
      quote TEXT NOT NULL,
      customer_handle TEXT,
      image_url TEXT,
      image_url_after TEXT,
      product_id INTEGER REFERENCES products(id),
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // Problem-based bundles (Aug 2026, per KT) — Stage 1: a curated
    // cross-brand product set with no bundle-specific pricing. The
    // "price" shown for a bundle is always just the live sum of its
    // real component prices, computed at read time (see shop.js) — a
    // bundle is genuinely just a shortcut that adds several real
    // products to the cart at once, so checkout.js's existing
    // per-product price/stock validation never needs to know bundles
    // exist at all. If a real bundle discount is wanted later (Stage
    // 2), that's a deliberate separate piece of work — see the comment
    // in shop.js's bundle endpoints for why.
    //
    // need_tag is nullable and singular, same convention as
    // testimonials — a bundle shows on at most one Shop-by-Need page.
    `CREATE TABLE IF NOT EXISTS bundles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT,
      need_tag TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // Which real products make up a bundle, and how many of each — a
    // bundle can span any number of products across any number of
    // brands (that's the whole point). ON DELETE isn't declared
    // (sql.js/SQLite default is fine here) — bundle deletion explicitly
    // cleans up its rows in the route handler instead, same pattern as
    // testimonials' image cleanup on delete.
    `CREATE TABLE IF NOT EXISTS bundle_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bundle_id INTEGER NOT NULL REFERENCES bundles(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      qty INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0
    )`,

    // Out-of-stock "Notify me" waitlist (Aug 2026, per KT) — mainly for
    // demand visibility ("how many people actually want this restocked"),
    // not (yet) wired to an automatic restock email — that's a distinct,
    // larger follow-up needing a hook into whichever job/flow marks a
    // product back in stock, plus a Resend template. This just captures
    // and surfaces the data so that follow-up has something real to build
    // on when it happens. UNIQUE(product_id, email) means a customer
    // re-submitting the same product's form twice (e.g. revisiting the
    // page) is a harmless no-op, not a duplicate row.
    `CREATE TABLE IF NOT EXISTS product_waitlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      email TEXT NOT NULL,
      notified_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(product_id, email)
    )`,

    // BUTTONS ledger — one row per batch earned. Tracked as discrete batches
    // (not a single running balance) so expiry can be FIFO per-batch, and so
    // the 7-day hold can be enforced per-batch via `status`. remaining is
    // decremented as this batch gets drawn down by redemptions (see
    // buttons_batch_redemptions). expires_at is only set once credited —
    // it's 1 year from credited_at, not from earned_at.
    `CREATE TABLE IF NOT EXISTS buttons_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      amount INTEGER NOT NULL,
      remaining INTEGER NOT NULL,
      source TEXT NOT NULL,
      source_type TEXT,
      source_id INTEGER,
      status TEXT NOT NULL DEFAULT 'pending',
      earned_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      credited_at DATETIME,
      expires_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // One row per redemption event (a website checkout that used B).
    `CREATE TABLE IF NOT EXISTS buttons_redemptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      source_type TEXT NOT NULL,
      source_id INTEGER NOT NULL,
      amount INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // FIFO audit trail: how much of each specific batch was drawn down for
    // a given redemption. Lets us prove/replay exactly which B was spent
    // where, rather than just trusting a single balance number.
    `CREATE TABLE IF NOT EXISTS buttons_batch_redemptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      redemption_id INTEGER NOT NULL REFERENCES buttons_redemptions(id) ON DELETE CASCADE,
      batch_id INTEGER NOT NULL REFERENCES buttons_batches(id),
      amount INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // Digital stamp card — raw events, not a running counter. Weekly cap
    // (7/week) and the every-5-stamps=100B bonus are both computed from
    // these rows at read time, not stored as a derived number — avoids the
    // exact class of counter-drift bug already hit once in this codebase
    // (Patch 92's sign-flip bug came from a display-layer shortcut).
    `CREATE TABLE IF NOT EXISTS stamp_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      approved_by TEXT,
      note TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // Website "Contact Us" enquiries — anonymous, no customer_id required
    // (someone doesn't need a Pawvy account to ask a question). replied is
    // a simple manual flag staff toggle once handled, since replies happen
    // over email/WhatsApp, not tracked in this app.
    `CREATE TABLE IF NOT EXISTS enquiries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      email TEXT NOT NULL,
      phone TEXT,
      message TEXT NOT NULL,
      replied INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // Website checkout (Patch 120) — real B2C orders from pawvy.co, paid via
    // Stripe (card + PayNow). Deliberately named website_orders/_items, NOT
    // "orders" — /api/orders + the `portal_orders` table already exist for
    // staff-reviewed B2B wholesale submissions, a completely different flow
    // (approval queue, no payment gateway). Reusing "orders" here would be
    // confusing at best. A row is created as soon as a Stripe Checkout
    // Session is started (status='pending_payment') and only flips to 'paid'
    // once the webhook confirms real payment — inventory deduction, the
    // `sales` ledger row, and BUTTONS earn/redeem all happen at that point,
    // never at session creation (see server/routes/checkout.js). This
    // mirrors the existing pattern of never reserving stock ahead of a
    // committed sale (same as portal_orders/pos.js).
    `CREATE TABLE IF NOT EXISTS website_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER REFERENCES customers(id),
      customer_email TEXT NOT NULL,
      customer_name TEXT,
      customer_phone TEXT,
      shipping_address TEXT,
      subtotal REAL NOT NULL DEFAULT 0,
      shipping_amount REAL NOT NULL DEFAULT 0,
      buttons_redeemed INTEGER NOT NULL DEFAULT 0,
      buttons_redemption_value REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'sgd',
      status TEXT NOT NULL DEFAULT 'pending_payment',
      stripe_checkout_session_id TEXT UNIQUE,
      stripe_payment_intent_id TEXT,
      created_sale_ids TEXT,
      pdpa_consent INTEGER NOT NULL DEFAULT 0,
      pdpa_consent_text TEXT,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      paid_at DATETIME
    )`,
    `CREATE TABLE IF NOT EXISTS website_order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      website_order_id INTEGER NOT NULL REFERENCES website_orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      qty INTEGER NOT NULL,
      unit_price REAL NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,

    // Dedup log for the automated customer reminder emails (BUTTONS expiry
    // rollup + campaign/birthday multiplier nudge — see
    // server/jobs/customerReminders.js). One generic table rather than
    // separate per-email-type tables, since all three reminders need the
    // exact same question answered at send time ("have we already emailed
    // this customer about this recently?") and a single table keeps that
    // dedup logic in one place instead of three near-identical ones.
    // email_type: 'buttons_expiry' | 'birthday' | 'campaign'.
    // reference_id: NULL for buttons_expiry (it's a per-customer rollup,
    // not tied to one batch) and birthday (once-per-year, keyed off
    // customer + year, not a row elsewhere); the campaign's id for
    // 'campaign', so frequency dedup is scoped per-campaign — a customer
    // who qualifies for two simultaneous campaigns over their lifetime
    // (not at the same *moment*, since only the higher multiplier ever
    // wins — but across different date ranges) gets each tracked
    // independently.
    `CREATE TABLE IF NOT EXISTS automated_email_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      email_type TEXT NOT NULL,
      reference_id INTEGER,
      sent_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
  ];

  tables.forEach(sql => db.run(sql));

  // Product images for Order Portal catalogue
  try { db.run("ALTER TABLE products ADD COLUMN image_data TEXT"); } catch(e) {}

  // Instagram Highlights redesign — KT/Janice moved away from live-embedding
  // Instagram's own post cards (via embed.js) since they didn't match the
  // site's design at all (full post chrome, caption, like count — not a
  // clean photo grid). New approach: KT uploads the actual image himself
  // (same base64-in-DB pattern as product images above) plus an optional
  // destination link (a specific post, or just the Pawvy profile — see
  // routes/publicContent.js for the fallback logic). The old `url` column
  // is left in place rather than dropped (SQLite ALTER TABLE DROP COLUMN
  // is unreliable under sql.js) — it's just unused going forward. New
  // inserts pass url:'' to satisfy the original NOT NULL constraint
  // without exposing that historical detail to the admin UI.
  try { db.run("ALTER TABLE instagram_posts ADD COLUMN image_data TEXT"); } catch(e) {}
  try { db.run("ALTER TABLE instagram_posts ADD COLUMN link_url TEXT"); } catch(e) {}

  // Shipment document files (base64 stored in DB, same pattern as product images)
  try { db.run("ALTER TABLE shipment_documents ADD COLUMN file_data TEXT"); } catch(e) {}

  // GST manual-override flag — when set, /cost uses the stored gst_amount
  // as-is instead of recalculating it (still editable, still auto by default)
  try { db.run("ALTER TABLE shipments ADD COLUMN gst_amount_override INTEGER DEFAULT 0"); } catch(e) {}

  // Variance ledger: total dollar impact (per-unit diff × qty received), not
  // just the per-unit rate — this is the number that actually feeds P&L
  try { db.run("ALTER TABLE cost_variance_ledger ADD COLUMN variance_total REAL DEFAULT 0"); } catch(e) {}

  // Partner outlet address on invoice/DO
  try { db.run("ALTER TABLE invoices ADD COLUMN outlet_address_id INTEGER REFERENCES partner_addresses(id)"); } catch(e) {}

  // Partner tier (VIP / Active / Non-active) — safe to run multiple times
  try { db.run("ALTER TABLE partners ADD COLUMN tier TEXT DEFAULT 'Active'"); } catch(e) {}
  db.run("UPDATE partners SET tier = 'Active' WHERE tier IS NULL");

  // Phase 4: Inventory write-off location tracking
  try { db.run("ALTER TABLE inventory_adjustments ADD COLUMN location TEXT DEFAULT 'Mega'"); } catch(e) {}

  // Phase 3: Invoice / Delivery Order / SOA support columns
  [
    "ALTER TABLE invoices ADD COLUMN paid_date DATE",
    "ALTER TABLE invoices ADD COLUMN shipping REAL DEFAULT 0",
    "ALTER TABLE invoices ADD COLUMN period_start DATE",
    "ALTER TABLE invoices ADD COLUMN period_end DATE",
    "ALTER TABLE invoices ADD COLUMN included_in_soa_id INTEGER REFERENCES invoices(id)",
    "ALTER TABLE sales ADD COLUMN invoice_id INTEGER REFERENCES invoices(id)",
    "ALTER TABLE sales ADD COLUMN do_id INTEGER REFERENCES invoices(id)",
    "ALTER TABLE partners ADD COLUMN billing_cycle TEXT DEFAULT 'per_invoice'",
    // One-off credit / adjustment lines typed in when generating an Invoice or SOA (Oct 2026)
    "ALTER TABLE invoice_items ADD COLUMN is_credit INTEGER DEFAULT 0",
  ].forEach(sql => { try { db.run(sql); } catch(e) {} });

  // Add discount columns to partners (safe ALTER TABLE — ignored if already exist)
  [
    "ALTER TABLE partners ADD COLUMN discount_type TEXT DEFAULT 'standard_rebate'",
    "ALTER TABLE partners ADD COLUMN discount_value REAL DEFAULT 0",
    "ALTER TABLE partners ADD COLUMN discount_threshold REAL DEFAULT 0",
  ].forEach(sql => { try { db.run(sql); } catch(e) {} });

  // Add sale-level columns (safe ALTER TABLE — ignored if already exist)
  [
    "ALTER TABLE sales ADD COLUMN voided INTEGER DEFAULT 0",
    "ALTER TABLE sales ADD COLUMN shipping_charged REAL DEFAULT 0",
    "ALTER TABLE sales ADD COLUMN shipping_cost REAL DEFAULT 0",
  ].forEach(sql => { try { db.run(sql); } catch(e) {} });

  // Backfill NULL discount_type for existing rows (Railway seed data has NULLs)
  try {
    db.run("UPDATE partners SET discount_type = 'standard_rebate' WHERE discount_type IS NULL");
    db.run("UPDATE partners SET discount_value = 0 WHERE discount_value IS NULL");
    db.run("UPDATE partners SET discount_threshold = 0 WHERE discount_threshold IS NULL");
    // One-time backfill only — billing_cycle starts NULL before the ALTER's DEFAULT applies to existing rows.
    // Vanillapup's credit_note model is inherently SOA-based, so default it that way; everyone else gets per_invoice.
    db.run("UPDATE partners SET billing_cycle = CASE WHEN discount_type = 'credit_note' THEN 'soa' ELSE 'per_invoice' END WHERE billing_cycle IS NULL");
  } catch(e) {}

  // Order Portal (Phase 6): manual display ordering within a brand.
  // NULL = falls back to alphabetical item_series/variation ordering.
  try { db.run("ALTER TABLE products ADD COLUMN portal_sort_order INTEGER"); } catch(e) {}

  // Order Portal (Phase 6): void an approved/rejected order record.
  // Purely a bookkeeping marker on the order itself — never touches the
  // sales table. Voiding an already-approved order does NOT reverse the
  // sale it created; that's done manually in the Sales Ledger by design.
  try { db.run("ALTER TABLE portal_orders ADD COLUMN voided_at DATETIME"); } catch(e) {}

  // Per-partner credit term (days until an invoice/SOA is considered overdue).
  // Defaults to 7 to match existing behavior for every partner that predates
  // this field; editable per partner in Partners tab going forward.
  try { db.run("ALTER TABLE partners ADD COLUMN credit_term_days INTEGER DEFAULT 7"); } catch(e) {}
  try { db.run("UPDATE partners SET credit_term_days = 7 WHERE credit_term_days IS NULL"); } catch(e) {}

  // Upselling (Order Portal): tags each cart line by how it was added, so
  // Dashboard can compare catalogue-driven vs upsell-driven orders. Existing
  // rows default to 'catalogue' since upselling didn't exist before this.
  try { db.run("ALTER TABLE portal_order_items ADD COLUMN source TEXT DEFAULT 'catalogue'"); } catch(e) {}
  try { db.run("UPDATE portal_order_items SET source = 'catalogue' WHERE source IS NULL"); } catch(e) {}

  // POS System: optional mailing details captured at checkout when an item
  // needs to be mailed rather than collected in person. Denormalized onto
  // every sales row from that checkout (simple — no separate orders table
  // needed since POS sales go straight to Sales Ledger, no approval step).
  try { db.run("ALTER TABLE sales ADD COLUMN mailing_name TEXT"); } catch(e) {}
  try { db.run("ALTER TABLE sales ADD COLUMN mailing_address TEXT"); } catch(e) {}
  try { db.run("ALTER TABLE sales ADD COLUMN mailing_phone TEXT"); } catch(e) {}

  // POS System: optional shipping channel/courier (e.g. "SPX", "Ezyshipping"),
  // captured alongside mailing details. Different couriers carry different
  // shipping costs, so this is kept as free text for reference in the Sales
  // Ledger rather than a fixed list.
  try { db.run("ALTER TABLE sales ADD COLUMN shipping_channel TEXT"); } catch(e) {}

  // POS System: customer email + PDPA consent, captured at checkout as the
  // "first-layer" step of the customer database / BUTTONS rewards program.
  // Denormalized onto the sales row like the other POS-collected fields above.
  // pdpa_consent_text stores the EXACT wording shown to the customer at the
  // time of consent (not just a boolean) — needed as an audit trail in case
  // the wording changes later or consent is ever disputed.
  try { db.run("ALTER TABLE sales ADD COLUMN customer_email TEXT"); } catch(e) {}
  try { db.run("ALTER TABLE sales ADD COLUMN pdpa_consent INTEGER DEFAULT 0"); } catch(e) {}
  try { db.run("ALTER TABLE sales ADD COLUMN pdpa_consent_text TEXT"); } catch(e) {}
  try { db.run("ALTER TABLE sales ADD COLUMN pdpa_consent_at TEXT"); } catch(e) {}

  // Product discount window — powers both campaign discounts and brand-
  // launch discounts on the website. The website always reads the current
  // effective price (base price minus this discount if active today) from
  // the backend API rather than storing its own copy of pricing.
  try { db.run("ALTER TABLE products ADD COLUMN discount_pct REAL DEFAULT 0"); } catch(e) {}
  try { db.run("ALTER TABLE products ADD COLUMN discount_start DATE"); } catch(e) {}
  try { db.run("ALTER TABLE products ADD COLUMN discount_end DATE"); } catch(e) {}

  // Product description — for the website's product detail pages. Kept as
  // a plain text field on products (same table as everything else about a
  // product), not a separate table — one more field, not a new workflow.
  // Rarely edited compared to pricing/stock, so it lives in the existing
  // Edit Product modal rather than a new UI element.
  try { db.run("ALTER TABLE products ADD COLUMN description TEXT"); } catch(e) {}
  // "Hide from POS, Order Portal & website" — product stays Active internally (Shipments, Inventory, Costs)
  try { db.run("ALTER TABLE products ADD COLUMN hidden_from_partners INTEGER DEFAULT 0"); } catch(e) {}
  // Staff roles (Nov 2026): sessions remember which PIN they used; role PINs are stored hashed.
  try { db.run("ALTER TABLE sessions ADD COLUMN role TEXT DEFAULT 'master'"); } catch(e) {}
  // Extra product photos (Nov 2026): the existing products.image_url stays the MAIN photo;
  // up to 5 more live here, in display order (position 1..5).
  db.run(`CREATE TABLE IF NOT EXISTS product_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    position INTEGER NOT NULL DEFAULT 1,
    image_url TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_product_images_product ON product_images(product_id, position)`);
  db.run(`CREATE TABLE IF NOT EXISTS role_pins (role TEXT PRIMARY KEY, pin_hash TEXT NOT NULL, updated_at TEXT)`);

  // Primary-pet flag — the birthday-month multiplier and the profile-
  // completion 50B bonus are both keyed off one designated pet, agreed as
  // simpler than requiring every registered pet to qualify. The current UI
  // only ever creates one pet per customer (so it's always primary by
  // default), but the flag exists now so multi-pet support later doesn't
  // need another schema change.
  try { db.run("ALTER TABLE customer_pets ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 1"); } catch(e) {}

  // Optional password, set by the customer themselves after their first
  // magic-link verification — NOT assigned by staff (that pattern was
  // rejected early on for security reasons; a customer-chosen password
  // after we've already verified their email is a different, standard
  // pattern). NULL means no password set yet — that account still falls
  // back to magic-link login only.
  try { db.run("ALTER TABLE customers ADD COLUMN password_hash TEXT"); } catch(e) {}

  // Partner region — powers the public Stockist page's region filter
  // (Central/East/North/North-East/West, Singapore's standard URA planning
  // regions). Deliberately NOT using a real geocoding/maps API for this —
  // per KT's cost concern, a simple region tag + brand filter gives the
  // same "find a stockist near me" utility for free, with a plain
  // (unpaid, keyless) link out to Google Maps per result for anyone who
  // wants the exact pin.
  try { db.run("ALTER TABLE partners ADD COLUMN region TEXT"); } catch(e) {}

  // Correction to the above: not every multi-outlet partner is split into
  // separate top-level partner rows — confirmed directly (e.g. Vanillapup
  // has two addresses crammed into one partner's address field, joined
  // with "/"). partner_addresses (the existing "outlets" sub-table) is
  // the real place multi-location partners are tracked when they ARE
  // split out. Region now lives here too — the public stockist endpoint
  // shows one card per outlet when outlets exist, falling back to the
  // partner's own address+region when they don't.
  try { db.run("ALTER TABLE partner_addresses ADD COLUMN region TEXT"); } catch(e) {}

  // Separate from is_active/tier: a partner can be a fully live, active
  // B2B relationship (e.g. VIP) without being a real public-facing
  // storefront — some are in-house/internal-use only and don't actually
  // take retail inventory. Defaults to 1 (shown) so this doesn't silently
  // hide any of the existing 107 partners the moment it deploys — staff
  // opt individual partners OUT, rather than the reverse.
  try { db.run("ALTER TABLE partners ADD COLUMN is_stockist INTEGER NOT NULL DEFAULT 1"); } catch(e) {}

  // Website checkout (Patch 121): the real Stripe processing fee (card
  // ~3.4%+$0.50, PayNow a different rate) for a Direct Online Sale row.
  // Deliberately separate from platform_fee_amt — that field already
  // carries BUTTONS-redemption-as-discount for these rows (see
  // checkout.js), and is revenue-reducing in reports.js's REVENUE_SQL.
  // stripe_fee_amt is a real operating cost, same treatment as
  // shipping_cost: it reduces PROFIT_SQL but never reduces top-line
  // revenue (revenue = what the customer actually paid). Defaults to 0,
  // so every pre-existing row/channel is completely unaffected.
  try { db.run("ALTER TABLE sales ADD COLUMN stripe_fee_amt REAL DEFAULT 0"); } catch(e) {}

  // Links a Direct Online Sale row back to the website_orders row it came
  // from. A single website order can produce multiple sales rows (one per
  // line item — see checkout.js's saleIds array), but BUTTONS are recorded
  // once per ORDER (recordPurchaseButtons keyed on sourceType:'website_order',
  // sourceId: order.id) — so voiding a sale needs this to find and void the
  // right BUTTONS batch. Nullable/unused for every other channel.
  try { db.run("ALTER TABLE sales ADD COLUMN website_order_id INTEGER REFERENCES website_orders(id)"); } catch(e) {}

  // Groups multiple `sales` rows (one per line item) into "this was all one
  // POS checkout" — POS never had this until now (unlike website orders,
  // which already had website_order_id), needed so a multi-item event
  // purchase earns/voids BUTTONS as one unit rather than fragmenting per
  // line. Set to the FIRST line's own `id` for every line in that checkout,
  // including itself — see server/routes/pos.js.
  try { db.run("ALTER TABLE sales ADD COLUMN pos_checkout_ref INTEGER"); } catch(e) {}

  // KT's per-occasion special discount (Pending Orders) — separate from the
  // partner's own standing rebate (platform_fee_amt), so both survive on the
  // record independently for audit trail. sales.unit_price continues to mean
  // exactly what it always has (the final per-unit price, post-special,
  // pre-rebate) — nothing about that changes. See client/src/pages/
  // PendingOrders.jsx for where this gets computed, and the "Subtotal" line
  // on generated invoices, which is reconstructed as
  // (net subtotal + special_discount) purely for display — see
  // generateInvoicePDF in client/src/pages/Invoices.jsx.
  try { db.run("ALTER TABLE sales ADD COLUMN special_discount_amt REAL DEFAULT 0"); } catch(e) {}
  try { db.run("ALTER TABLE invoices ADD COLUMN special_discount REAL DEFAULT 0"); } catch(e) {}

  // Per-line special discount, mirroring sales.special_discount_amt — needed
  // so a generated invoice can show which SPECIFIC lines got KT's one-off
  // discount (not just the invoice-wide total added in the delivery before
  // this one). See generateInvoicePDF in client/src/pages/Invoices.jsx for
  // where this drives the optional "List Price" / "Discount" columns.
  try { db.run("ALTER TABLE invoice_items ADD COLUMN special_discount_amt REAL DEFAULT 0"); } catch(e) {}

  // Tracks when a pet's birthday was last actually changed (not just
  // saved — see server/routes/customers.js PUT /me/pet), so that field can
  // be rate-limited to once every 365 days. Without this, a customer could
  // repeatedly flip their pet's birthday to the current month to keep
  // re-triggering the 1.5x BUTTONS birthday-month bonus every time they
  // shop. NULL means never explicitly changed (still whatever was first
  // entered), which is never itself rate-limited — only a CHANGE away from
  // an already-set value starts the clock.
  try { db.run("ALTER TABLE customer_pets ADD COLUMN birthday_updated_at DATETIME"); } catch(e) {}

  // "New" badge (Products & Pricing → the renamed "Badge" button, same modal
  // as Discount) — mirrors the exact discount_pct/discount_start/discount_end
  // shape in server/lib/pricing.js, just simpler per KT's own design: a plain
  // on/off toggle (is_new) plus a single expiry date (new_until), no separate
  // start date needed since a product is "new" from whenever the toggle is
  // switched on. Read together with pricing.js's withEffectivePrice, which
  // now also computes is_new_active the same way it already computes
  // is_discount_active — see that file for the shared date-window logic.
  try { db.run("ALTER TABLE products ADD COLUMN is_new INTEGER DEFAULT 0"); } catch(e) {}
  try { db.run("ALTER TABLE products ADD COLUMN new_until DATE"); } catch(e) {}

  // How often (in days) a live campaign should re-nudge a customer by
  // email while it's running — e.g. 1 for a one-weekend event like Pet
  // Expo (remind daily), 7 for a month-long storewide campaign (remind
  // weekly). NULL means "don't send reminder emails for this campaign at
  // all" (the safe default for existing rows, and for anyone who doesn't
  // set it) — see server/jobs/customerReminders.js, which only considers
  // campaigns where this is set and > 0.
  try { db.run("ALTER TABLE campaigns ADD COLUMN email_frequency_days INTEGER"); } catch(e) {}

  // ── Indexes (Aug 2026) ──────────────────────────────────────────
  // Purely additive — CREATE INDEX IF NOT EXISTS never changes existing
  // data or query results, only how fast SQLite can find matching rows.
  // Every filtered query the Sales Ledger, Dashboard, and Reports pages
  // actually run was a full table scan until now (grep confirmed zero
  // indexes existed anywhere in this schema). Added on the columns those
  // WHERE clauses actually filter by — see server/routes/reports.js and
  // server/routes/sales.js for the real queries these serve. No code
  // changes needed anywhere else; SQLite picks these up automatically.
  db.run('CREATE INDEX IF NOT EXISTS idx_sales_date ON sales(date)');
  db.run('CREATE INDEX IF NOT EXISTS idx_sales_partner_id ON sales(partner_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_sales_product_id ON sales(product_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_invoices_date ON invoices(date)');
  db.run('CREATE INDEX IF NOT EXISTS idx_invoices_partner_id ON invoices(partner_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice_id ON invoice_items(invoice_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_invoice_items_product_id ON invoice_items(product_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_inventory_movements_date ON inventory_movements(date)');
  db.run('CREATE INDEX IF NOT EXISTS idx_inventory_movements_product_id ON inventory_movements(product_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_website_orders_customer_id ON website_orders(customer_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_website_order_items_order_id ON website_order_items(website_order_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_portal_orders_partner_id ON portal_orders(partner_id)');

  // Bucket migration (Aug 2026): image_url holds the proxied bucket path
  // (e.g. "/api/uploads/products/123-1723200000000.jpg") once an image
  // has been moved out of the old base64 image_data column and into the
  // Railway Storage Bucket. NULL until migrated. image_data itself is
  // left untouched — this is additive, not destructive — so the
  // migration (server/jobs/imageMigration.js) can be re-run safely and
  // there's a fallback if anything ever needs to roll back.
  try { db.run("ALTER TABLE products ADD COLUMN image_url TEXT"); } catch(e) {}
  try { db.run("ALTER TABLE homepage_banners ADD COLUMN image_url TEXT"); } catch(e) {}
  try { db.run("ALTER TABLE instagram_posts ADD COLUMN image_url TEXT"); } catch(e) {}

  // "Active/Archived" toggle for customer accounts (Aug 2026) — for
  // accounts that are real signups (e.g. a friend helping pad the
  // customer count) but not real BUTTONS-earning pet owners. Defaults to
  // active for every existing row. Archived customers stay fully in the
  // `customers` table (never deleted — that's what the existing hard
  // "Delete" button on the Customers admin page is for, kept separate
  // and untouched by this) so any future customer-count reporting
  // naturally still includes them — this flag only ever controls (a)
  // default visibility in the admin Customers list (same "Show archived"
  // checkbox pattern already used on Products & Pricing) and (b) whether
  // the automated reminder emails (BUTTONS expiry / campaign / birthday
  // — see jobs/customerReminders.js) consider them at all.
  try { db.run("ALTER TABLE customers ADD COLUMN is_active INTEGER DEFAULT 1"); } catch(e) {}

  // Tracks whether stripe_fee_amt reflects a real value confirmed from
  // Stripe (1) or is still an unverified placeholder — either the $0
  // written at webhook time when the fee wasn't available yet, or a
  // manual guess KT typed into the Sales Ledger edit modal while
  // waiting. server/jobs/stripeFeeRefresh.js only ever touches rows
  // where this is 0 — once it successfully fetches the real fee, it
  // overwrites stripe_fee_amt with the authoritative value and sets
  // this to 1, so a correct manual guess just quietly stays the same
  // number, and an incorrect one gets corrected — either way, no
  // double-counting and no need for KT to remember to check back.
  try { db.run("ALTER TABLE sales ADD COLUMN stripe_fee_confirmed INTEGER DEFAULT 0"); } catch(e) {}

  // Homepage banner carousel (Aug 2026, per KT) — same sort_order
  // convention already used for instagram_posts: a plain integer staff
  // set directly, lower shows first. The first banner by this order is
  // the one whose headline gets rendered as the page's real <h1> (see
  // pawvy-website's HomepageBanner.jsx) — reordering banners in the
  // admin automatically moves which one that is, nothing else to update.
  try { db.run("ALTER TABLE homepage_banners ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0"); } catch(e) {}

  // Per-banner caption visibility toggle (Aug 2026, per KT) — his
  // existing banner images already have designed-in text, so a second
  // overlay caption on top can look redundant/messy depending on the
  // specific image. Defaults to shown (1) so existing behavior doesn't
  // silently change for anyone who already had a banner set up. When
  // off, the headline text still exists in the real page HTML (still a
  // real H1 for the first banner, still real alt text on the image) —
  // this only controls whether it's ALSO rendered as a visible overlay
  // on screen. See pawvy-website's HomepageBanner.jsx for the actual
  // sr-only toggle.
  try { db.run("ALTER TABLE homepage_banners ADD COLUMN show_caption INTEGER NOT NULL DEFAULT 1"); } catch(e) {}

  // Per-device banner image (Aug 2026, per KT + Janice) — a 16:9 image
  // designed for desktop crops badly on a narrow phone; rather than
  // force one image to fit every shape via CSS cropping, staff can now
  // upload a second image specifically composed for mobile (e.g. 4:5).
  // Nullable and falls back to the desktop image if not set (see
  // publicContent.js) — existing banners created before this feature
  // keep working exactly as before without needing an immediate edit.
  try { db.run("ALTER TABLE homepage_banners ADD COLUMN image_url_mobile TEXT"); } catch(e) {}

  // Third device tier (Aug 2026, per KT) — a tablet-shaped viewport
  // (iPad, an unfolded Samsung Fold) sits between phone-portrait and
  // desktop; showing it the desktop 16:9 image via object-fit:contain
  // works but leaves more empty space than necessary. Same fallback
  // convention as image_url_mobile: nullable, falls back to the desktop
  // image if not set (see publicContent.js) — never required, never
  // breaks a banner that only has desktop + mobile images already.
  try { db.run("ALTER TABLE homepage_banners ADD COLUMN image_url_tablet TEXT"); } catch(e) {}

  // Shop-by-Need foundation (Aug 2026, per KT) — three independent
  // additions to products, all optional/backward-compatible:
  //
  // need_tags: which customer "need" categories this product belongs to
  // (Skin & Coat, Chew, Enrichment, Gut, Food, Dental, Grooming, Joints) —
  // a product can belong to more than one, so this is stored as a JSON
  // array string (e.g. '["dental","chewing"]'), NOT a comma list — first
  // use of this pattern in this schema, parse/stringify at the route
  // boundary (see products.js). Defaults to '[]' (empty array), never
  // NULL, so callers can always safely JSON.parse it without a null check.
  //
  // best_for: short "Best for: X" line shown under the product name on
  // the website (e.g. "daily plaque control") — plain nullable text,
  // no display at all if unset.
  //
  // is_pawvy_pick: whether this shows in the homepage's admin-curated
  // "Pawvy's Picks" section (replaces the earlier sales-ranked
  // "Bestsellers" idea — KT wants editorial control, not an algorithm).
  try { db.run("ALTER TABLE products ADD COLUMN need_tags TEXT NOT NULL DEFAULT '[]'"); } catch(e) {}
  try { db.run("ALTER TABLE products ADD COLUMN best_for TEXT"); } catch(e) {}
  try { db.run("ALTER TABLE products ADD COLUMN is_pawvy_pick INTEGER NOT NULL DEFAULT 0"); } catch(e) {}

  // Optional single bundle hero image (Aug 2026, per KT) — a bundle
  // shows this instead of the auto-tiled grid of its component product
  // photos when one's been uploaded, since a real photographed/composed
  // shot reads as more professional than several individual product
  // shots stitched together automatically. Genuinely optional — a
  // bundle with no image just keeps using the tiled fallback, so there's
  // no extra work required unless KT specifically wants the polish for
  // a given bundle.
  try { db.run("ALTER TABLE bundles ADD COLUMN image_url TEXT"); } catch(e) {}

  // Website visibility per brand (Aug 2026, per KT/Janice) — a brand
  // whose real products already exist (so staff can prep POS/Order
  // Portal ahead of launch) but hasn't been publicly announced yet.
  // Genuinely just hides it from the customer-facing website's product
  // listings, single product pages, brand filter, and sitemap — POS and
  // the Order Portal are completely unaffected (staff/retailers seeing
  // it ahead of launch is the point, not a leak). Defaults to 0 (visible)
  // for every existing brand, so nothing already-launched is affected —
  // this only ever needs to be flipped ON for a brand deliberately being
  // held back, and flipped back off whenever KT is ready to announce it.
  try { db.run("ALTER TABLE brands ADD COLUMN hidden_on_website INTEGER NOT NULL DEFAULT 0"); } catch(e) {}

  // Found via testing the above (Aug 2026): server/routes/brands.js has
  // referenced a `notes` column since before this change, but it was
  // never actually added to the live table via a safety migration —
  // only present in the CREATE TABLE IF NOT EXISTS definition, which
  // doesn't retroactively add columns to a table that already exists.
  // This meant editing an existing brand has been silently throwing a
  // "no such column: notes" error in production this whole time.
  try { db.run("ALTER TABLE brands ADD COLUMN notes TEXT"); } catch(e) {}

  // One-time carry-over: the internal-only "Pawvy" brand (packaging/
  // supplies SKUs, not something a customer shops for) used to be
  // excluded from the website via a hardcoded array in shop.js — now
  // that hiding is data-driven via the column above, flip it on here so
  // removing that hardcoded array doesn't silently un-hide it. Safe to
  // run every startup — WHERE clause means it's a no-op once already set.
  try { db.run("UPDATE brands SET hidden_on_website = 1 WHERE name = 'Pawvy' AND hidden_on_website = 0"); } catch(e) {}

  // Order Portal box-quantity nudge (Sep 2026, per KT) — units per
  // case/box for a product (e.g. BetterBone Mini = 6). Purely optional:
  // NULL means "no box size set", and the Order Portal simply shows no
  // nudge for that product, exactly as before this column existed. When
  // set, the Order Portal quantity stepper (portal/src/ProductCard.jsx)
  // shows a one-line "Add X more for full box" hint whenever the entered
  // quantity isn't a clean multiple of this number — purely informational,
  // never blocks the order. Not tied to any discount or price change —
  // KT was explicit he doesn't want partners incentivized with a
  // box-price discount, just nudged toward ordering in the pack sizes
  // he actually receives stock in (fewer opened boxes to repack by hand).
  try { db.run("ALTER TABLE products ADD COLUMN pack_size INTEGER"); } catch(e) {}

  // AU market removed (Sep 2026, per KT — no AU expansion planned, and
  // confirmed zero existing partners/sales/costs tagged 'AU' before this
  // shipped). price_wholesale_au/price_rrp_au are gone from the CREATE
  // TABLE above (so a brand-new install never gets them), but on an
  // ALREADY-EXISTING production database those two columns physically
  // remain — same reasoning as instagram_posts.url elsewhere in this
  // file: SQLite's ALTER TABLE DROP COLUMN is unreliable under sql.js,
  // and CREATE TABLE IF NOT EXISTS never retroactively drops a column
  // from a table that already exists. They're simply never read or
  // written by the app again anywhere — fully inert, harmless dead data.
  // 'AU' also removed from every market dropdown/tab across the app
  // (Products, Partners, Sales, Costs, Reports, RecordSale) — 'market'
  // itself stays a free-text column (not a DB-level enum), so this is a
  // UI-only change with nothing further required at the schema level.

  // Online-platform RRP (Sep 2026, per KT) — starting 1 Jan 2027, Shopee/
  // Lazada listings move to MAP = RRP + 8% while physical retail and
  // retailer-owned websites stay at MAP = RRP (no change). This is a
  // SEPARATE, freely-editable field per product/market — NOT a computed
  // RRP*1.08 formula — because KT was explicit he wants to hand-adjust it
  // per product rather than have it locked to a fixed markup. NULL means
  // "not set yet"; the one-time backfill below seeds every existing
  // product at RRP*1.08 as a sensible starting point, but from that
  // moment on this column is fully independent of price_rrp_sg/my — if
  // RRP changes later, this does NOT follow automatically (confirmed
  // with KT: no "reset to RRP+8%" convenience needed).
  try { db.run("ALTER TABLE products ADD COLUMN price_rrp_online_sg REAL"); } catch(e) {}
  try { db.run("ALTER TABLE products ADD COLUMN price_rrp_online_my REAL"); } catch(e) {}
  try {
    db.run("UPDATE products SET price_rrp_online_sg = ROUND(price_rrp_sg * 1.08, 2) WHERE price_rrp_online_sg IS NULL AND price_rrp_sg > 0");
    db.run("UPDATE products SET price_rrp_online_my = ROUND(price_rrp_my * 1.08, 2) WHERE price_rrp_online_my IS NULL AND price_rrp_my > 0");
  } catch(e) {}

  // Per-line "mailing required" flag (Sep 2026, per KT) — distinct from
  // the existing mailing_name/address/phone fields, which are captured
  // ONCE per POS checkout and copied onto every line item in that sale.
  // This flag is set per LINE ITEM instead: at an event, KT sometimes
  // sells items A, B, C together but only has A and B on hand — C gets
  // mailed later from the operation hub. Previously nothing distinguished
  // "handed over on the spot" from "still needs to be mailed" once
  // multiple lines shared one checkout's mailing details. Defaults to 0
  // (not required) so every existing sales row is unaffected. Cleared
  // back to 0 by KT via the Sales Ledger's existing pencil-icon "Edit
  // Sale Details" modal once the item has actually been mailed out — see
  // client/src/pages/Sales.jsx.
  try { db.run("ALTER TABLE sales ADD COLUMN mailing_required INTEGER DEFAULT 0"); } catch(e) {}

  // ── Malaysia market (Oct 2026, per KT) — ADDITIVE ONLY ─────────────
  // MY sales/costs/invoices are recorded in MYR; product unit_cost stays
  // in SGD everywhere. `currency` is simply the market's currency
  // ('SGD' for SG, 'MYR' for MY) and `fx_rate` is MYR per 1 SGD, saved on
  // the row at the time it is recorded (looked up for the row's own date),
  // so past records are set in stone — later rate changes never touch
  // them. fx_rate is NULL on every SG row, and every report treats NULL as
  // 1, so existing SG numbers are unchanged. MY profit =
  // MYR revenue − (SGD unit_cost × fx_rate). See lib/money.js + lib/fx.js.
  try { db.run("ALTER TABLE sales ADD COLUMN currency TEXT DEFAULT 'SGD'"); } catch(e) {}
  try { db.run("ALTER TABLE sales ADD COLUMN fx_rate REAL"); } catch(e) {}
  try { db.run("ALTER TABLE operating_costs ADD COLUMN currency TEXT DEFAULT 'SGD'"); } catch(e) {}
  try { db.run("ALTER TABLE operating_costs ADD COLUMN fx_rate REAL"); } catch(e) {}
  // Order Portal: which market link the order came through (SG link vs MY link at /order/my)
  try { db.run("ALTER TABLE portal_orders ADD COLUMN market TEXT DEFAULT 'SG'"); } catch(e) {}
  // Nov 2026: Order Portal delivery nudge + emailed copy. order_subtotal = the order amount at
  // wholesale prices as the SERVER calculated it at submission; below_foc = 1 when that was under
  // the free-delivery amount (SG $200 / MY RM600); contact_email = optional address for the
  // partner's emailed copy. Old orders keep NULL/0 — nothing existing is touched.
  try { db.run("ALTER TABLE portal_orders ADD COLUMN order_subtotal REAL"); } catch(e) {}
  try { db.run("ALTER TABLE portal_orders ADD COLUMN below_foc INTEGER DEFAULT 0"); } catch(e) {}
  try { db.run("ALTER TABLE portal_orders ADD COLUMN contact_email TEXT"); } catch(e) {}
  // West / East Malaysia — shipping zone for MY partners (shows the right
  // free-delivery reminder in Pending Orders). Separate from partners.region,
  // which is the SG region tag for the public Stockist page.
  try { db.run("ALTER TABLE partners ADD COLUMN shipping_zone TEXT"); } catch(e) {}
  // Special ambassadors: no BUTTONS redemption cap, custom referral code, referral report.
  // referral_code_used = the exact code a new customer signed up with (an ambassador's
  // old code stays valid via referral_code_aliases after they change it).
  try { db.run("ALTER TABLE customers ADD COLUMN is_ambassador INTEGER DEFAULT 0"); } catch(e) {}
  try { db.run("ALTER TABLE customers ADD COLUMN referral_code_used TEXT"); } catch(e) {}
  db.run(`CREATE TABLE IF NOT EXISTS referral_code_aliases (
    code TEXT PRIMARY KEY,
    customer_id INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // One row per day: MYR per 1 SGD. source = 'auto:<provider>' or 'manual'
  // (a manual row for a date is never overwritten by the daily auto-fetch).
  db.run(`CREATE TABLE IF NOT EXISTS fx_rates (
    date TEXT PRIMARY KEY,
    myr_per_sgd REAL NOT NULL,
    source TEXT NOT NULL DEFAULT 'auto',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // ── Pte Ltd accounting features (Dec 2026) ──────────────────────
  // Files (payment proofs, claim receipts) live in the bucket (or data/attachments
  // when no bucket is configured, e.g. local testing). Served only through the
  // PIN-gated /api/attachments route, never the public /api/uploads proxy.
  db.run(`CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT,
    mime TEXT,
    size INTEGER,
    storage_key TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // One row per invoice paid. A transfer that pays several invoices shares a group_id.
  // A payment on an SOA is stored as one row per invoice inside it (soa_id = the SOA),
  // because the accountants' software only knows invoices.
  db.run(`CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id),
    soa_id INTEGER REFERENCES invoices(id),
    paid_at TEXT NOT NULL,
    amount REAL NOT NULL,
    currency TEXT DEFAULT 'SGD',
    method TEXT NOT NULL,
    reference TEXT,
    note TEXT,
    proof_attachment_id INTEGER REFERENCES attachments(id),
    recorded_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    voided INTEGER DEFAULT 0,
    voided_at DATETIME
  )`);
  try { db.run("CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id)"); } catch(e) {}
  try { db.run("CREATE INDEX IF NOT EXISTS idx_payments_paid_at ON payments(paid_at)"); } catch(e) {}
  // Part 2 (Dec 2026): event reports, who paid an event cost, bank tick-off
  try { db.run("ALTER TABLE sales ADD COLUMN event_name TEXT"); } catch(e) {}
  try { db.run("ALTER TABLE sales ADD COLUMN pay_method TEXT"); } catch(e) {}
  try { db.run("ALTER TABLE operating_costs ADD COLUMN paid_by TEXT DEFAULT 'company'"); } catch(e) {}
  try { db.run("ALTER TABLE operating_costs ADD COLUMN event_name TEXT"); } catch(e) {}
  try { db.run("ALTER TABLE payments ADD COLUMN bank_ticked INTEGER DEFAULT 0"); } catch(e) {}
  try { db.run("ALTER TABLE payments ADD COLUMN bank_ticked_at DATETIME"); } catch(e) {}
  db.run(`CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT)`);
  // Expense claims (Dec 2026): money KT spends personally for the company, claimed back per quarter / half-year.
  db.run(`CREATE TABLE IF NOT EXISTS expense_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    claim_number TEXT UNIQUE,
    title TEXT NOT NULL,
    claimant TEXT DEFAULT 'KT Goh',
    period_from TEXT, period_to TEXT,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'Draft',
    submitted_at TEXT,
    reimbursed_at TEXT, reimbursed_amount REAL, reimbursed_reference TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS expense_claim_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    claim_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    category TEXT NOT NULL,
    description TEXT NOT NULL,
    supplier TEXT,
    market TEXT NOT NULL DEFAULT 'SG',
    currency TEXT NOT NULL DEFAULT 'SGD',
    amount REAL NOT NULL,
    fx_rate REAL,
    amount_sgd REAL NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS expense_claim_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    line_id INTEGER NOT NULL,
    attachment_id INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.run('CREATE INDEX IF NOT EXISTS idx_claim_lines_claim ON expense_claim_lines(claim_id)'); } catch(e) {}
  try { db.run('CREATE INDEX IF NOT EXISTS idx_claim_receipts_line ON expense_claim_receipts(line_id)'); } catch(e) {}
  db.run(`CREATE TABLE IF NOT EXISTS event_transfers (
    event_name TEXT PRIMARY KEY,
    transfer_date TEXT,
    amount REAL,
    reference TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // Any pre-existing MY rows get the right currency label (their fx_rate is
  // back-filled from the rate table once rates exist — see lib/fx.js).
  try { db.run("UPDATE sales SET currency='MYR' WHERE market='MY' AND (currency IS NULL OR currency='SGD')"); } catch(e) {}
  try { db.run("UPDATE operating_costs SET currency='MYR' WHERE market='MY' AND (currency IS NULL OR currency='SGD')"); } catch(e) {}

  // Warehouse rename (Sep 2026, per KT) — Storhub (pure warehouse) moved
  // and is now called Hougang; Home (operational hub — where sales, POS,
  // and consignment placements deduct from) is now called Mega, since
  // Mega is taking over that operational-hub role going forward. This
  // updates every existing row so historical records read correctly
  // under the new names — WHERE clauses make each line a no-op once
  // already migrated, safe to run on every startup.
  //
  // RESTORED Sep 2026 — this block was accidentally dropped from an
  // intervening commit (never deleted on purpose) and so never ran
  // against production. The app code was already renamed to query
  // 'Hougang'/'Mega', but production's rows were still labelled
  // 'Storhub'/'Home', so every product read back as 0 stock at both
  // locations. No inventory data was ever lost — restoring this
  // migration re-labels the existing rows and the real quantities
  // come straight back.
  //
  // inventory_levels carries a UNIQUE(product_id, location) constraint,
  // so a plain rename could collide if a product already picked up a
  // fresh 'Hougang'/'Mega' row from activity recorded after the botched
  // deploy (e.g. a restock logged while this bug was live) while its
  // real historical stock still sits under 'Storhub'/'Home'. Handle
  // that by merging quantities into the new-name row first, then
  // renaming everything that's left with no collision.
  try {
    db.run(`UPDATE inventory_levels SET qty = qty + (
      SELECT qty FROM inventory_levels old WHERE old.product_id = inventory_levels.product_id AND old.location = 'Storhub'
    ) WHERE location = 'Hougang' AND product_id IN (SELECT product_id FROM inventory_levels WHERE location = 'Storhub')`);
    db.run(`DELETE FROM inventory_levels WHERE location = 'Storhub' AND product_id IN (SELECT product_id FROM inventory_levels WHERE location = 'Hougang')`);
    db.run(`UPDATE inventory_levels SET qty = qty + (
      SELECT qty FROM inventory_levels old WHERE old.product_id = inventory_levels.product_id AND old.location = 'Home'
    ) WHERE location = 'Mega' AND product_id IN (SELECT product_id FROM inventory_levels WHERE location = 'Home')`);
    db.run(`DELETE FROM inventory_levels WHERE location = 'Home' AND product_id IN (SELECT product_id FROM inventory_levels WHERE location = 'Mega')`);
  } catch(e) {}
  try { db.run("UPDATE inventory_levels SET location = 'Hougang' WHERE location = 'Storhub'"); } catch(e) {}
  try { db.run("UPDATE inventory_levels SET location = 'Mega' WHERE location = 'Home'"); } catch(e) {}
  try { db.run("UPDATE inventory_movements SET location = 'Hougang' WHERE location = 'Storhub'"); } catch(e) {}
  try { db.run("UPDATE inventory_movements SET location = 'Mega' WHERE location = 'Home'"); } catch(e) {}
  try { db.run("UPDATE inventory_adjustments SET location = 'Hougang' WHERE location = 'Storhub'"); } catch(e) {}
  try { db.run("UPDATE inventory_adjustments SET location = 'Mega' WHERE location = 'Home'"); } catch(e) {}
  try { db.run("UPDATE inventory SET location = 'Hougang' WHERE location = 'Storhub'"); } catch(e) {}
  try { db.run("UPDATE inventory SET location = 'Mega' WHERE location = 'Home'"); } catch(e) {}
  try { db.run("UPDATE restock_checklists SET direction = 'hougang_to_mega' WHERE direction = 'storhub_to_home'"); } catch(e) {}
  try { db.run("UPDATE restock_checklists SET direction = 'mega_to_hougang' WHERE direction = 'home_to_storhub'"); } catch(e) {}
  try { db.run("UPDATE shipments SET received_warehouse = 'Hougang' WHERE received_warehouse = 'Storhub'"); } catch(e) {}

  // ONE-TIME current-stock swap (Sep 2026, per KT — confirmed by physical
  // count against live sales, not a guess): the migration above carried
  // the old 'Storhub'/'Home' location values straight across to their new
  // names (Storhub's qty -> Hougang, Home's qty -> Mega). That assumed the
  // old labels already matched physical reality. KT physically counted
  // stock at the Mega counter and recorded live sales against it — the
  // numbers only line up if what's now under 'Hougang' is actually the
  // Mega (operational hub) quantity and vice versa. So the CURRENT
  // on-hand qty needs a one-time swap between the two locations.
  //
  // Deliberately scoped to inventory_levels (current stock) ONLY, per KT:
  // historical inventory_movements/inventory_adjustments rows, shipments'
  // received_warehouse default, and restock_checklists direction are all
  // already confirmed correct and must NOT be touched — KT does not want
  // historical records amended, only the going-forward quantities fixed.
  //
  // This must run EXACTLY ONCE — unlike the rename above, a swap is not
  // naturally idempotent (running it twice would flip the numbers right
  // back to wrong). Guarded by a tiny one-time-migrations marker table so
  // it's still safe to leave this code in place permanently.
  try {
    db.run("CREATE TABLE IF NOT EXISTS one_time_migrations (migration_key TEXT PRIMARY KEY, applied_at DATETIME DEFAULT CURRENT_TIMESTAMP)");
    const MIGRATION_KEY = 'inventory_levels_hougang_mega_qty_swap_2026_09_29';
    const already = db.exec(`SELECT 1 FROM one_time_migrations WHERE migration_key = '${MIGRATION_KEY}'`);
    if (!already.length || !already[0].values.length) {
      // 3-step rename-through-a-placeholder swap — sidesteps the
      // UNIQUE(product_id, location) constraint entirely (no two rows
      // ever collide on the same name mid-swap) and correctly handles a
      // product that only has a row at ONE of the two locations (that
      // row just moves fully to the other name, which is exactly what
      // "swap" should do when there's nothing on the other side yet).
      db.run("UPDATE inventory_levels SET location = '__hougang_mega_swap_tmp__' WHERE location = 'Hougang'");
      db.run("UPDATE inventory_levels SET location = 'Hougang' WHERE location = 'Mega'");
      db.run("UPDATE inventory_levels SET location = 'Mega' WHERE location = '__hougang_mega_swap_tmp__'");
      db.run(`INSERT INTO one_time_migrations (migration_key) VALUES ('${MIGRATION_KEY}')`);
      console.log('✅ One-time Hougang/Mega current-stock swap applied');
    }
  } catch(e) { console.error('⚠️  Hougang/Mega qty swap check failed:', e.message); }

  // GiGwi website categories (Dec 2026): which website "Shop by category" card a product
  // sits in. NULL web_category = never set; '' = deliberately not shown in categories.
  try { db.run("ALTER TABLE products ADD COLUMN web_category TEXT"); } catch(e) {}
  try { db.run("ALTER TABLE products ADD COLUMN web_card TEXT"); } catch(e) {}
  try { db.run("ALTER TABLE products ADD COLUMN web_label TEXT"); } catch(e) {}
  try { db.run("ALTER TABLE products ADD COLUMN web_featured INTEGER NOT NULL DEFAULT 0"); } catch(e) {}
  try {
    db.run("CREATE TABLE IF NOT EXISTS one_time_migrations (migration_key TEXT PRIMARY KEY, applied_at DATETIME DEFAULT CURRENT_TIMESTAMP)");
    const KEY = 'gigwi_web_cards_backfill_2026_12';
    const done = db.exec(`SELECT 1 FROM one_time_migrations WHERE migration_key = '${KEY}'`);
    if (!done.length || !done[0].values.length) {
      require('./lib/gigwiWebCards').runBackfill({ query, run });
      db.run(`INSERT INTO one_time_migrations (migration_key) VALUES ('${KEY}')`);
    }
  } catch(e) { console.error('⚠️  GiGwi website cards fill failed:', e.message); }

  console.log('✅ Schema ready');
}

module.exports = { init, getDb: () => ({ query, queryOne, run }), backupNow: () => persistToDisk(), getDbPath: () => DB_PATH };
