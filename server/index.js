const express = require('express');
const cors    = require('cors');
const path    = require('path');
const fs      = require('fs');
const dns     = require('dns');
const cron    = require('node-cron');
const { init, backupNow, getDbPath } = require('./database');
const { runImageMigration } = require('./jobs/imageMigration');
const { removeOldSmallPhotos } = require('./jobs/removeOldSmallPhotos');
const { runDailyDigest } = require('./jobs/dailyDigest');
const { runDailyBackup } = require('./jobs/backup');
const { runAutoRestock } = require('./jobs/autoRestock');
const { runButtonsHoldCheck } = require('./jobs/buttonsHold');
const { runStripeFeeRefresh } = require('./jobs/stripeFeeRefresh');
const { runCustomerReminders } = require('./jobs/customerReminders');

// Railway's container has no outbound IPv6 route — confirmed via a live
// ENETUNREACH error connecting to smtp.gmail.com (Google's mail servers
// publish both IPv4 and IPv6 addresses; Node was picking the unreachable
// IPv6 one). This changes Node's default DNS resolution order application-
// wide, so any outbound connection by hostname (not just email) resolves
// IPv4 first. Must run before anything else does DNS lookups.
dns.setDefaultResultOrder('ipv4first');

const app  = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
// Stripe webhook signature verification (server/routes/checkout.js) needs
// the RAW, unparsed request body — express.json() below would otherwise
// consume it and leave nothing for stripe.webhooks.constructEvent to check
// against. This must be registered BEFORE express.json() and match by exact
// path, not prefix, so every other route keeps normal JSON parsing.
//
// Default express.json() body limit is 100kb, which silently rejects (413) larger
// base64 payloads such as scanned PDFs/images uploaded via Shipments > Documents.
// Raised to 15mb to comfortably cover multi-page scans and photos while still
// bounding request size.
app.use((req, res, next) => {
  if (req.originalUrl === '/api/checkout/webhook') {
    return express.raw({ type: 'application/json' })(req, res, next);
  }
  return express.json({ limit: '15mb' })(req, res, next);
});

async function startServer() {
  const db  = await init();
  const adj = require('./routes/adjustments');

  const consignmentRouter = require('./routes/consignment')(db);
  const inventoryRouter   = require('./routes/inventory')(db, consignmentRouter);
  consignmentRouter._setInventoryHook(inventoryRouter._recordMovement); // resolve circular dependency

  const auth = require('./auth')(db);
  app.post('/api/auth/login',  auth.login);
  app.post('/api/auth/logout', auth.logout);
  app.get('/api/auth/me', auth.requireAuth, auth.me);
  app.get('/api/auth/roles',          auth.requireAuth, auth.masterOnly, auth.listRoles);
  app.put('/api/auth/roles/:role',    auth.requireAuth, auth.masterOnly, auth.setRolePin);
  app.delete('/api/auth/roles/:role', auth.requireAuth, auth.masterOnly, auth.clearRolePin);

  // Public healthcheck for Railway (see railway.json) — must never require
  // a PIN, otherwise Railway's automated healthcheck request gets a 401
  // and the deploy is marked unhealthy/failed.
  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

  // PIN gate — applies to every /api/* route EXCEPT /api/auth (handled
  // above), /api/health (Railway's healthcheck), /api/portal and /api/pos
  // (must stay reachable with no login — Order Portal and POS System
  // customers never see or use a PIN), /api/customers (the pawvy.co
  // website's own visitors — a completely separate customer-facing auth
  // system, not the internal staff PIN), /api/checkout (Stripe
  // Checkout Session creation + the Stripe webhook — real website
  // customers and Stripe's own servers, neither of which have a staff PIN),
  // /api/public-content (read-only ticker/campaign display data for
  // the website — see routes/publicContent.js for why this is kept
  // separate from the staff-only /api/campaigns and /api/ticker-messages
  // CRUD routes, which DO stay behind the PIN gate), and /api/uploads
  // (Aug 2026 — the image proxy route MUST be public: browsers never
  // attach a custom Authorization header to a plain <img> tag request,
  // so gating this would 401 every single image everywhere, including
  // for already-logged-in staff viewing their own admin pages — this
  // isn't optional the way it might look at first glance).
  app.use('/api', (req, res, next) => {
    if (req.path.startsWith('/portal') || req.path.startsWith('/pos') || req.path.startsWith('/customers') || req.path.startsWith('/shop') || req.path.startsWith('/enquiries') || req.path.startsWith('/stockists') || req.path.startsWith('/checkout') || req.path.startsWith('/public-content') || req.path.startsWith('/uploads') || req.path.startsWith('/waitlist') || req.path === '/health') return next();
    return auth.requireAuth(req, res, next);
  });

  app.use('/api/consignment', consignmentRouter);
  app.use('/api/brands',      require('./routes/brands')(db));
  app.use('/api/products',    require('./routes/products')(db));
  app.use('/api/uploads',     require('./routes/uploads')());
  app.use('/api/partners',    require('./routes/partners')(db));
  app.use('/api/sales',       require('./routes/sales')(db, inventoryRouter));
  app.use('/api/inventory',   inventoryRouter);
  app.use('/api/forecast',    require('./routes/forecast')(db));
  app.use('/api/costs',       require('./routes/costs')(db));
  app.use('/api/fx',          require('./routes/fx')(db));
  app.use('/api/reports',     require('./routes/reports')(db));
  app.use('/api/adjustments', adj(db));
  app.use('/api/invoices',    require('./routes/invoices')(db));
  app.use('/api/otcm',        require('./routes/otcm')(db));
  app.use('/api/ledger',      require('./routes/ledger')(db));
  app.use('/api/claims',      require('./routes/claims')(db));
  app.use('/api/attachments', require('./routes/attachments')(db));
  app.use('/api/portal',      require('./routes/portal')(db));
  app.use('/api/pos',         require('./routes/pos')(db, inventoryRouter, auth));
  app.use('/api/orders',      require('./routes/orders')(db, inventoryRouter));
  app.use('/api/shipments',   require('./routes/shipments')(db, inventoryRouter));
  app.use('/api/restock',     require('./routes/restock')(db, inventoryRouter));
  app.use('/api/customers',   require('./routes/customers')(db));
  app.use('/api/shop',        require('./routes/shop')(db));
  app.use('/api/enquiries',   require('./routes/enquiries')(db));
  app.use('/api/enquiry-admin', require('./routes/enquiryAdmin')(db));
  app.use('/api/stockists',   require('./routes/stockists')(db));
  app.use('/api/customer-admin', require('./routes/customerAdmin')(db));
  app.use('/api/campaigns',   require('./routes/campaigns')(db));
  app.use('/api/ticker-messages', require('./routes/tickerMessages')(db));
  app.use('/api/instagram-posts', require('./routes/instagramPosts')(db));
  app.use('/api/homepage-banners', require('./routes/homepageBanners')(db));
  app.use('/api/testimonials',     require('./routes/testimonials')(db));
  app.use('/api/bundles',          require('./routes/bundles')(db));
  app.use('/api/waitlist',         require('./routes/waitlist')(db));
  app.use('/api/admin-waitlist',   require('./routes/waitlistAdmin')(db));
  app.use('/api/public-content', require('./routes/publicContent')(db));
  // Staff-only (PIN-gated — deliberately NOT in the public list above): download a copy of the database.
  app.use('/api/backup',         require('./routes/backup')(db, backupNow, getDbPath));

  // Stripe client for website checkout (card + PayNow). STRIPE_SECRET_KEY
  // must be set on Railway — see DEPLOY.md. Constructing the client here
  // never fails even if the key is missing; individual API calls inside
  // routes/checkout.js will fail clearly at call time instead, which is
  // easier to diagnose from logs than a silent startup issue.
  const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
  app.use('/api/checkout',    require('./routes/checkout')(db, inventoryRouter, stripe));

  // Order Portal (public-facing, separate build) — served under /order.
  // Registered BEFORE the internal app's catch-all below, so /order/* requests
  // are handled here first and never fall through to the internal app's index.html.
  const portalBuild = path.join(__dirname, '..', 'portal', 'dist');
  if (fs.existsSync(path.join(portalBuild, 'index.html'))) {
    app.use('/order', express.static(portalBuild));
    app.get('/order/*', (req, res) => res.sendFile(path.join(portalBuild, 'index.html')));
    console.log(`📁  Order Portal: ${portalBuild}`);
  } else {
    console.log('⚠️   No Order Portal build found (skipping — internal app is unaffected).');
  }

  // POS System (public-facing, separate build) — served under /pos, same
  // pattern as the Order Portal above.
  const posBuild = path.join(__dirname, '..', 'pos', 'dist');
  if (fs.existsSync(path.join(posBuild, 'index.html'))) {
    app.use('/pos', express.static(posBuild));
    app.get('/pos/*', (req, res) => res.sendFile(path.join(posBuild, 'index.html')));
    console.log(`📁  POS System: ${posBuild}`);
  } else {
    console.log('⚠️   No POS System build found (skipping — internal app is unaffected).');
  }

  // Serve React frontend — check multiple locations
  const candidates = [
    path.join(__dirname, '..', 'client', 'dist'),  // Railway (built during deploy)
    path.join(__dirname, 'public'),                  // Pre-built (local Windows zip)
  ];
  // Static brand assets referenced by absolute URL from outside this app
  // (currently just the logo used in customer emails — see
  // lib/customerEmails.js). Mounted outside /api, so the PIN gate never
  // applies here; needs to stay public no matter what. Registered before
  // the SPA catch-all below so this path is never swallowed by it.
  app.use('/brand-assets', express.static(path.join(__dirname, '..', 'public-assets')));

  const clientBuild = candidates.find(p => fs.existsSync(path.join(p, 'index.html')));

  if (clientBuild) {
    app.use(express.static(clientBuild));
    app.get('*', (req, res) => res.sendFile(path.join(clientBuild, 'index.html')));
    console.log(`📁  Frontend: ${clientBuild}`);
  } else {
    console.log('⚠️   No frontend build found.');
  }

  app.listen(PORT, () => {
    console.log(`\n🐾  Pawvy is ready on port ${PORT}`);
    const isRailway = !!process.env.RAILWAY_ENVIRONMENT;
    if (isRailway) {
      console.log(`🌐  Live at your Railway URL\n`);
    } else {
      console.log(`🌐  Local: http://localhost:${PORT}\n`);
    }

    // Fire-and-forget, after the server is already accepting requests —
    // see the comment at the top of jobs/imageMigration.js for why this
    // runs here and not before app.listen().
    runImageMigration(db).catch(err => console.error('⚠️  Image migration failed:', err.message));
    // One-time: delete the saved 480px small-photo copies (replaced by 600px) — see the job's header.
    removeOldSmallPhotos().catch(err => console.error('⚠️  Old 480px photo cleanup failed:', err.message));
  });

  // ── Scheduled jobs (Singapore time, DST-free so a fixed cron is safe) ──
  // Daily MYR-per-SGD rate (Malaysia market). Runs at startup too, so a fresh
  // deploy has a rate straight away; failures just keep the last known rate.
  const fxLib = require('./lib/fx');
  fxLib.backfillMissing(db);
  fxLib.fetchAndStore(db).then(r => console.log('💱 FX:', JSON.stringify(r))).catch(() => {});
  cron.schedule('30 0 * * *', () => {
    fxLib.fetchAndStore(db).then(r => console.log('💱 FX:', JSON.stringify(r))).catch(err => console.error('⚠️  FX fetch failed:', err.message));
  }, { timezone: 'Asia/Singapore' });

  cron.schedule('0 9 * * *', () => {
    console.log('⏰ Running daily digest…');
    runDailyDigest(db).catch(err => console.error('⚠️  Daily digest failed:', err.message));
  }, { timezone: 'Asia/Singapore' });

  cron.schedule('0 3 * * *', () => {
    console.log('⏰ Running daily backup…');
    runDailyBackup(backupNow, getDbPath).catch(err => console.error('⚠️  Daily backup failed:', err.message));
  }, { timezone: 'Asia/Singapore' });

  cron.schedule('0 8 * * *', () => {
    console.log('⏰ Running auto-restock check…');
    runAutoRestock(db).catch(err => console.error('⚠️  Auto-restock failed:', err.message));
  }, { timezone: 'Asia/Singapore' });

  cron.schedule('0 4 * * *', () => {
    console.log('⏰ Running BUTTONS hold check…');
    runButtonsHoldCheck(db).catch(err => console.error('⚠️  BUTTONS hold check failed:', err.message));
  }, { timezone: 'Asia/Singapore' });

  // Catches Stripe fees (mainly PayNow) that weren't available yet when
  // the checkout webhook ran — see jobs/stripeFeeRefresh.js for why this
  // needs its own daily pass rather than just retrying harder at webhook
  // time. No particular ordering dependency with the other jobs, so this
  // slot (6am) is just "sometime in the early-morning batch."
  cron.schedule('0 6 * * *', () => {
    console.log('⏰ Running Stripe fee refresh…');
    runStripeFeeRefresh(db, stripe).catch(err => console.error('⚠️  Stripe fee refresh failed:', err.message));
  }, { timezone: 'Asia/Singapore' });

  // Runs after the hold check (4am) so any batch that just flipped
  // pending→credited today already has its real expires_at set before
  // this scans for upcoming expiries.
  cron.schedule('0 5 * * *', () => {
    console.log('⏰ Running customer reminder emails (BUTTONS expiry / campaign / birthday)…');
    runCustomerReminders(db).catch(err => console.error('⚠️  Customer reminders failed:', err.message));
  }, { timezone: 'Asia/Singapore' });
}

startServer().catch(err => { console.error('Failed to start:', err); process.exit(1); });
