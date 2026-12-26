import React, { useState, useEffect, useMemo, useRef } from 'react'
import { Search, ShoppingCart, ArrowLeft, CheckCircle2, Loader2, ImageOff, ScanLine } from 'lucide-react'
import { posApi, MARKET, CURRENCY_LABEL } from './api.js'
import { PAWVY_LOGO_WHITE } from './pawvyLogo.js'
import { QR_CODE, PAYMENT, TNG } from './paymentInfo.js'
import ProductCard from './ProductCard.jsx'
import QtyStepper from './QtyStepper.jsx'

// Exact wording shown to the customer for PDPA consent — stored verbatim on
// the sales row (see server/database.js) so there's an audit trail of what
// was actually agreed to. If this wording ever changes, old rows still show
// what the customer saw at the time, not the current text.
const PDPA_CONSENT_TEXT = 'I agree to Pawvy creating an account for me on Pawvy.co using the information above, and to receive account-related emails (including reward/credit updates) and occasional product announcements. See our Privacy Policy.';

function useIsMobile() {
  const [mobile, setMobile] = useState(window.innerWidth < 768);
  useEffect(() => {
    const h = () => setMobile(window.innerWidth < 768);
    window.addEventListener('resize', h);
    return () => window.removeEventListener('resize', h);
  }, []);
  return mobile;
}

export default function App() {
  const isMobile = useIsMobile();
  const [catalogue, setCatalogue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [activeCampaign, setActiveCampaign] = useState(null); // { active, multiplier, name } | null while loading
  const [search, setSearch] = useState('');
  const [scanFlash, setScanFlash] = useState(false); // brief visual confirmation on a successful scan
  const [activeBrand, setActiveBrand] = useState('All');
  const [cart, setCart] = useState({}); // { [product_id]: qty }
  const [view, setView] = useState('catalogue'); // catalogue | review | success
  const [shipping, setShipping] = useState('');
  const [notes, setNotes] = useState('');
  const [mailingName, setMailingName] = useState('');
  const [mailingAddress, setMailingAddress] = useState('');
  const [mailingPhone, setMailingPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [pdpaConsent, setPdpaConsent] = useState(false);
  const [shippingChannel, setShippingChannel] = useState('');
  const [shippingCost, setShippingCost] = useState('');
  const [discountMode, setDiscountMode] = useState('none'); // none | per_item | universal | manual_price
  const [itemDiscounts, setItemDiscounts] = useState({}); // { [product_id]: pct string }
  const [universalDiscountPct, setUniversalDiscountPct] = useState('');
  const [itemPrices, setItemPrices] = useState({}); // { [product_id]: price string } — manual_price mode
  // Per-line "needs to be mailed" flag (Sep 2026, per KT) — for the case
  // where a checkout has stock on hand for some items but not others (e.g.
  // sold A, B, C but only A and B were on hand at the event; C has to be
  // mailed from the operation hub later). Independent of the checkout-wide
  // mailing_name/address/phone fields below, which still apply to every
  // line — this only marks WHICH lines actually need to go in the mail.
  const [mailingRequired, setMailingRequired] = useState({}); // { [product_id]: boolean }
  // Event mode (Dec 2026): the owner sets the event name behind the PIN. Every sale made while it is on
  // carries the name and how the customer paid, and goes into the Sales Ledger by itself.
  const [activeEvent, setActiveEvent] = useState(null);
  const [payMethod, setPayMethod] = useState('');
  const [eventOpen, setEventOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const searchRef = useRef(null);

  useEffect(() => {
    posApi.getCatalogue()
      .then(setCatalogue)
      .catch(e => setLoadError(e.message))
      .finally(() => setLoading(false));
  }, []);

  // Fetched once on load, not re-polled — a campaign starting or ending
  // mid-shift while the terminal is already open is rare enough that a
  // page refresh (which staff already do between shifts) is an acceptable
  // way to pick up the change, rather than adding a polling interval for
  // a screen that's usually open all day. Failure here is silent (no
  // badge shown) rather than surfaced as an error — this is a "nice to
  // show" banner, not something that should block or alarm staff if the
  // request happens to fail.
  useEffect(() => {
    posApi.getActiveCampaign()
      .then(setActiveCampaign)
      .catch(() => setActiveCampaign(null));
  }, []);

  useEffect(() => {
    const load = () => posApi.getActiveEvent().then(r => setActiveEvent(r.event_name || null)).catch(() => {});
    load();
    const t = setInterval(load, 60000);   // other tills pick up a start or end within a minute
    return () => clearInterval(t);
  }, []);

  const byId = useMemo(() => {
    const m = {};
    catalogue.forEach(p => { m[p.id] = p; });
    return m;
  }, [catalogue]);

  const byBarcode = useMemo(() => {
    const m = {};
    catalogue.forEach(p => { if (p.barcode) m[p.barcode] = p; });
    return m;
  }, [catalogue]);

  const brands = useMemo(() => {
    const names = [...new Set(catalogue.map(p => p.brand_name))].sort();
    return ['All', ...names];
  }, [catalogue]);

  const brandColors = useMemo(() => {
    const m = {};
    catalogue.forEach(p => { m[p.brand_name] = p.brand_color; });
    return m;
  }, [catalogue]);

  const filtered = useMemo(() => {
    return catalogue.filter(p => {
      if (activeBrand !== 'All' && p.brand_name !== activeBrand) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = `${p.item_series} ${p.variation || ''} ${p.brand_name} ${p.barcode || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [catalogue, activeBrand, search]);

  const cartLines = useMemo(() => {
    return Object.entries(cart)
      .map(([id, qty]) => ({ product: byId[id], qty }))
      .filter(l => l.product);
  }, [cart, byId]);

  const cartCount = cartLines.reduce((s, l) => s + l.qty, 0);

  function discPctFor(productId) {
    if (discountMode === 'per_item') return parseFloat(itemDiscounts[productId]) || 0;
    if (discountMode === 'universal') return parseFloat(universalDiscountPct) || 0;
    return 0;
  }

  const lineCalcs = cartLines.map(l => {
    const price = parseFloat(l.product.price_rrp) || 0;
    if (discountMode === 'manual_price') {
      const raw = itemPrices[l.product.id];
      const netPrice = (raw !== undefined && raw !== '') ? (parseFloat(raw) || 0) : price;
      const discAmt = parseFloat((price - netPrice).toFixed(2));
      const discPct = price > 0 ? parseFloat(((discAmt / price) * 100).toFixed(1)) : 0;
      return { price, discPct, discAmt, netPrice, revenue: l.qty * netPrice };
    }
    const discPct = discPctFor(l.product.id);
    const discAmt = parseFloat((price * discPct / 100).toFixed(2));
    const netPrice = parseFloat((price - discAmt).toFixed(2));
    return { price, discPct, discAmt, netPrice, revenue: l.qty * netPrice };
  });

  const cartSubtotal = lineCalcs.reduce((s, l, i) => s + cartLines[i].qty * l.price, 0); // pre-discount
  const itemDiscountTotal = lineCalcs.reduce((s, l, i) => s + cartLines[i].qty * l.discAmt, 0);
  const cartNetSubtotal = cartSubtotal - itemDiscountTotal; // post-discount
  const shipAmt = parseFloat(shipping) || 0;
  const cartTotal = cartNetSubtotal + shipAmt;

  function addToCart(product, qty) {
    setCart(prev => ({ ...prev, [product.id]: (prev[product.id] || 0) + qty }));
  }
  function updateQty(productId, qty) {
    setCart(prev => ({ ...prev, [productId]: qty }));
  }
  function removeFromCart(productId) {
    setCart(prev => {
      const next = { ...prev };
      delete next[productId];
      return next;
    });
  }
  function setItemDiscount(productId, pct) {
    setItemDiscounts(prev => ({ ...prev, [productId]: pct }));
  }
  function setItemPrice(productId, price) {
    setItemPrices(prev => ({ ...prev, [productId]: price }));
  }

  // Barcode scanning: scanners act as fast keyboards ending in Enter. If
  // what's in the search box exactly matches a product's barcode when
  // Enter fires, add it straight to cart and clear the field for the next
  // scan — qty just increments if it's already in the cart. If there's no
  // exact barcode match, Enter does nothing special and the box keeps
  // working as a normal live-filtering text search.
  function handleSearchKeyDown(e) {
    if (e.key !== 'Enter') return;
    const trimmed = search.trim();
    if (!trimmed) return;
    const match = byBarcode[trimmed];
    if (match) {
      addToCart(match, 1);
      setSearch('');
      setScanFlash(true);
      setTimeout(() => setScanFlash(false), 500);
      e.preventDefault();
    }
  }

  async function handleCheckout() {
    if (cartLines.length === 0) { setSubmitError('Cart is empty.'); return; }
    if (customerEmail.trim() && !pdpaConsent) {
      setSubmitError('Please tick the consent checkbox to save this customer\'s email.');
      return;
    }
    // If any line is flagged "Mailing required?", the checkout needs a real
    // address to actually mail it to — same defense-in-depth spirit as the
    // consent check above.
    const anyMailingRequired = cartLines.some(l => mailingRequired[l.product.id]);
    if (anyMailingRequired && (!mailingName.trim() || !mailingAddress.trim() || !mailingPhone.trim())) {
      setSubmitError('At least one item is marked "Mailing required?" — please fill in the recipient name, address, and phone number below.');
      return;
    }
    if (activeEvent && !payMethod) { setSubmitError('Please tap how the customer paid.'); return; }
    setSubmitting(true); setSubmitError('');
    try {
      await posApi.checkout({
        pay_method: activeEvent ? payMethod : undefined,
        items: cartLines.map((l, i) => {
          const calc = lineCalcs[i];
          let lineNote = null;
          if (discountMode === 'manual_price' && calc.discAmt !== 0) {
            lineNote = `Sale price set to ${CURRENCY_LABEL} ${calc.netPrice.toFixed(2)} (RRP ${CURRENCY_LABEL} ${calc.price.toFixed(2)})`;
          } else if (discountMode !== 'manual_price' && calc.discPct > 0) {
            lineNote = `Item disc ${calc.discPct}% off ${CURRENCY_LABEL} ${calc.price.toFixed(2)}`;
          }
          return {
            product_id: l.product.id,
            qty: l.qty,
            unit_price: calc.netPrice,
            line_note: lineNote,
            mailing_required: !!mailingRequired[l.product.id],
          };
        }),
        shipping_charged: shipAmt,
        shipping_cost: parseFloat(shippingCost) || 0,
        notes: notes.trim() || null,
        mailing_name: mailingName.trim() || null,
        mailing_address: mailingAddress.trim() || null,
        mailing_phone: mailingPhone.trim() || null,
        shipping_channel: shippingChannel.trim() || null,
        customer_email: customerEmail.trim() || null,
        pdpa_consent: pdpaConsent,
        pdpa_consent_text: pdpaConsent ? PDPA_CONSENT_TEXT : null,
      });
      setView('success');
    } catch (e) {
      setSubmitError(e.message);
      // The till may be out of date (an event was started on another till): pick it up so the payment buttons appear.
      posApi.getActiveEvent().then(r => setActiveEvent(r.event_name || null)).catch(() => {});
    } finally {
      setSubmitting(false);
    }
  }

  function resetForNextSale() {
    setPayMethod('');
    setCart({}); setShipping(''); setNotes(''); setShippingCost('');
    setMailingName(''); setMailingAddress(''); setMailingPhone(''); setShippingChannel('');
    setCustomerEmail(''); setPdpaConsent(false);
    setDiscountMode('none'); setItemDiscounts({}); setUniversalDiscountPct(''); setItemPrices({});
    setMailingRequired({});
    setView('catalogue'); setSearch('');
  }

  if (loading) {
    return <Centered><Loader2 className="spin" size={28} style={{ color: 'var(--orange)' }} /></Centered>;
  }

  if (loadError) {
    return (
      <Centered>
        <div style={{ textAlign: 'center', maxWidth: 320 }}>
          <div style={{ fontFamily: "'Bebas Neue',sans-serif", fontSize: 22, marginBottom: 8 }}>Couldn't load the catalogue</div>
          <div style={{ fontSize: 13, color: 'rgba(245,242,235,.5)' }}>{loadError}</div>
        </div>
      </Centered>
    );
  }

  if (view === 'success') {
    return (
      <Centered>
        <div style={{ textAlign: 'center', maxWidth: 360, padding: 24 }}>
          <CheckCircle2 size={48} style={{ color: '#7fc93e', marginBottom: 16 }} />
          <div style={{ fontFamily: "'Bebas Neue',sans-serif", fontSize: 28, letterSpacing: 1, marginBottom: 8 }}>THANK YOU!</div>
          <div style={{ fontSize: 13.5, color: 'rgba(245,242,235,.6)', lineHeight: 1.6, marginBottom: 24 }}>
            Your purchase has been recorded.
          </div>
          <button onClick={resetForNextSale} style={{ ...submitBtnStyle, padding: '10px 24px' }}>
            Next Sale
          </button>
        </div>
      </Centered>
    );
  }

  if (view === 'review') {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
        <TopBar>
          <button onClick={() => setView('catalogue')} style={linkBtnStyle}>
            <ArrowLeft size={15} /> Back
          </button>
        </TopBar>

        <div style={{ flex: 1, maxWidth: 640, width: '100%', margin: '0 auto', padding: '20px 16px 140px' }}>
          <div style={{ fontFamily: "'Bebas Neue',sans-serif", fontSize: 24, letterSpacing: 1, marginBottom: 16 }}>REVIEW ORDER</div>

          {cartLines.length === 0 ? (
            <div style={{ fontSize: 13, color: 'rgba(245,242,235,.4)', textAlign: 'center', padding: '40px 0' }}>
              Cart is empty. <button onClick={() => setView('catalogue')} style={{ ...linkBtnStyle, display: 'inline' }}>Browse products</button>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {cartLines.map((l, i) => {
                const calc = lineCalcs[i];
                return (
                <div key={l.product.id} style={{
                  display: 'flex', alignItems: 'center', gap: 12, padding: 12,
                  border: '1px solid rgba(245,242,235,.1)', borderRadius: 10, background: 'rgba(245,242,235,.03)',
                  // Always wraps now — the "Mailing required?" checkbox row (below) is
                  // width:100% and needs its own line regardless of discount mode.
                  flexWrap: 'wrap',
                }}>
                  <div style={{
                    width: 48, height: 48, borderRadius: 8, flexShrink: 0, overflow: 'hidden',
                    background: 'rgba(245,242,235,.05)', display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}>
                    {l.product.image_url
                      ? <img src={l.product.image_url} alt={l.product.item_series} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      : <ImageOff size={18} style={{ color: 'rgba(245,242,235,.2)' }} />}
                  </div>
                  <div style={{ fontSize: 9.5, fontWeight: 700, letterSpacing: .5, textTransform: 'uppercase', color: l.product.brand_color, flexShrink: 0, width: 60 }}>
                    {l.product.brand_name}
                  </div>
                  <div style={{ flex: 1, fontSize: 13, fontWeight: 600, color: 'var(--cream)' }}>
                    {l.product.item_series}
                    {l.product.variation && <span style={{ color: 'rgba(245,242,235,.5)' }}> · {l.product.variation}</span>}
                    <div style={{ fontSize: 11, color: 'rgba(245,242,235,.4)', fontWeight: 400, marginTop: 2 }}>
                      {calc.discAmt !== 0 && (
                        <span style={{ textDecoration: 'line-through', marginRight: 6 }}>{CURRENCY_LABEL} {calc.price.toFixed(2)}</span>
                      )}
                      <span style={calc.discAmt !== 0 ? { color: '#fbbf24', fontWeight: 600 } : undefined}>
                        {CURRENCY_LABEL} {calc.netPrice.toFixed(2)} / unit
                      </span>
                    </div>
                  </div>
                  <QtyStepper value={l.qty} onChange={q => updateQty(l.product.id, q)} />
                  <button onClick={() => removeFromCart(l.product.id)} style={{ background: 'none', border: 'none', color: 'rgba(248,113,113,.7)', cursor: 'pointer', padding: 4 }}>✕</button>
                  <label style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 6, marginTop: 2, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={!!mailingRequired[l.product.id]}
                      onChange={e => setMailingRequired(prev => ({ ...prev, [l.product.id]: e.target.checked }))}
                      style={{ width: 14, height: 14, cursor: 'pointer' }}
                    />
                    <span style={{ fontSize: 10.5, color: mailingRequired[l.product.id] ? '#f87171' : 'rgba(245,242,235,.45)', fontWeight: mailingRequired[l.product.id] ? 600 : 400 }}>
                      Mailing required? — not on hand, ship from operation hub
                    </span>
                  </label>
                  {discountMode === 'per_item' && (
                    <div style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
                      <span style={{ fontSize: 10.5, color: 'rgba(245,242,235,.4)' }}>Discount %</span>
                      <input
                        type="number" min="0" max="100" step="1"
                        value={itemDiscounts[l.product.id] || ''}
                        onChange={e => setItemDiscount(l.product.id, e.target.value)}
                        placeholder="0"
                        style={{ ...fieldInputStyle, height: 30, width: 70, fontSize: 12, padding: '0 8px' }}
                      />
                    </div>
                  )}
                  {discountMode === 'manual_price' && (
                    <div style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
                      <span style={{ fontSize: 10.5, color: 'rgba(245,242,235,.4)' }}>Sale Price</span>
                      <input
                        type="number" min="0" step="0.01"
                        value={itemPrices[l.product.id] !== undefined ? itemPrices[l.product.id] : calc.price.toFixed(2)}
                        onChange={e => setItemPrice(l.product.id, e.target.value)}
                        style={{ ...fieldInputStyle, height: 30, width: 90, fontSize: 12, padding: '0 8px' }}
                      />
                      <span style={{ fontSize: 10, color: 'rgba(245,242,235,.3)' }}>RRP {CURRENCY_LABEL} {calc.price.toFixed(2)}</span>
                    </div>
                  )}
                </div>
                );
              })}

              {/* Discount — per-item %, a single universal % across the whole cart,
                  or directly setting the sale price per item (for clearance items).
                  Mutually exclusive, staff picks one. */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '4px 4px 0' }}>
                <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: .5, textTransform: 'uppercase', color: 'rgba(245,242,235,.45)' }}>Discount / Price</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {[
                    { key: 'none', label: 'No discount' },
                    { key: 'per_item', label: 'Per item %' },
                    { key: 'universal', label: 'Universal %' },
                    { key: 'manual_price', label: 'Set price' },
                  ].map(opt => (
                    <button
                      key={opt.key}
                      onClick={() => setDiscountMode(opt.key)}
                      style={{
                        padding: '5px 12px', borderRadius: 20, fontSize: 11.5, fontWeight: 600, cursor: 'pointer',
                        border: `1px solid ${discountMode === opt.key ? 'var(--orange)' : 'rgba(245,242,235,.15)'}`,
                        background: discountMode === opt.key ? 'rgba(243,111,74,.15)' : 'transparent',
                        color: discountMode === opt.key ? 'var(--orange)' : 'rgba(245,242,235,.6)',
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {discountMode === 'universal' && (
                  <input
                    type="number" min="0" max="100" step="1"
                    value={universalDiscountPct}
                    onChange={e => setUniversalDiscountPct(e.target.value)}
                    placeholder="Discount % off every item"
                    style={{ ...fieldInputStyle, width: 200 }}
                  />
                )}
                {discountMode === 'manual_price' && (
                  <div style={{ fontSize: 10.5, color: 'rgba(245,242,235,.35)', lineHeight: 1.4 }}>
                    Sale Price on each line above is preloaded with RRP — edit any item you're clearing.
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'rgba(245,242,235,.6)', padding: '8px 4px' }}>
                <span>Subtotal</span>
                <strong style={{ color: 'var(--cream)' }}>{CURRENCY_LABEL} {cartSubtotal.toFixed(2)}</strong>
              </div>
              {itemDiscountTotal !== 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: itemDiscountTotal > 0 ? '#fbbf24' : '#f87171', padding: '0 4px' }}>
                  <span>{itemDiscountTotal > 0 ? 'Discount' : 'Markup'}</span>
                  <strong>{itemDiscountTotal > 0 ? '−' : '+'} {CURRENCY_LABEL} {Math.abs(itemDiscountTotal).toFixed(2)}</strong>
                </div>
              )}
              {shipAmt > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'rgba(245,242,235,.6)', padding: '0 4px' }}>
                  <span>Shipping</span>
                  <strong style={{ color: 'var(--cream)' }}>{CURRENCY_LABEL} {shipAmt.toFixed(2)}</strong>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, padding: '8px 4px', borderTop: '1px solid rgba(245,242,235,.1)', marginTop: 4 }}>
                <strong style={{ color: 'var(--cream)' }}>Total</strong>
                <strong style={{ color: 'var(--orange)' }}>{CURRENCY_LABEL} {cartTotal.toFixed(2)}</strong>
              </div>

              {activeEvent && (
                <div style={{ padding: 14, border: '1px solid rgba(243,111,74,.4)', borderRadius: 10, background: 'rgba(243,111,74,.06)' }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--orange)', marginBottom: 8 }}>HOW DID THE CUSTOMER PAY? <span style={{ fontWeight: 400, color: 'rgba(245,242,235,.5)' }}>({activeEvent})</span></div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
                    {['PayNow', 'Touch n Go', 'Cash', 'Card'].map(m => (
                      <button key={m} type="button" onClick={() => setPayMethod(m)} aria-pressed={payMethod === m}
                        style={{ padding: '12px 8px', borderRadius: 8, fontSize: 14, fontWeight: 700, cursor: 'pointer',
                          background: payMethod === m ? 'var(--orange)' : 'rgba(245,242,235,.06)', color: payMethod === m ? '#fff' : 'var(--cream)',
                          border: `1px solid ${payMethod === m ? 'var(--orange)' : 'rgba(245,242,235,.15)'}` }}>
                        {m === 'Touch n Go' ? "Touch 'n Go" : m}
                      </button>
                    ))}
                  </div>
                  {!payMethod && submitError && /how the customer paid/i.test(submitError) && <div style={{ color: '#f87171', fontSize: 12, marginTop: 8 }}>{submitError}</div>}
                </div>
              )}

              {/* Payment Instructions — replaces the Order Portal's Delivery card here,
                  since this is a paid-on-the-spot (or mailed) sale, not a wholesale order. */}
              <div style={{
                marginTop: 4, marginBottom: 4, padding: 16,
                border: '1px solid rgba(245,242,235,.1)', borderRadius: 10, background: 'rgba(245,242,235,.03)',
                display: 'flex', flexDirection: isMobile ? 'column' : 'row', gap: 16, alignItems: isMobile ? 'stretch' : 'center',
              }}>
                {MARKET === 'MY' ? (
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--cream)', marginBottom: 8 }}>Payment Instructions</div>
                    {TNG.qr ? (
                      <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexDirection: isMobile ? 'column' : 'row' }}>
                        <img src={TNG.qr} alt="Touch 'n Go QR" style={{ width: isMobile ? '100%' : 150, maxWidth: 200, borderRadius: 8 }} />
                        <div>
                          {TNG.name && <PayRow label="Name" value={TNG.name} />}
                          <div style={{ fontSize: 10.5, color: 'rgba(245,242,235,.35)', marginTop: 8 }}>
                            Scan QR to pay via Touch 'n Go. Show payment confirmation to staff.
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div style={{ fontSize: 12, color: '#fbbf24' }}>Touch 'n Go QR is not set up yet — ask the owner before taking payment.</div>
                    )}
                  </div>
                ) : (<>
                <img src={QR_CODE} alt="PayNow QR" style={{ width: isMobile ? '100%' : 130, maxWidth: 180, borderRadius: 8, alignSelf: 'center' }} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--cream)', marginBottom: 8 }}>Payment Instructions</div>
                  <PayRow label="PayNow UEN" value={PAYMENT.uen} />
                  <PayRow label="Name" value={PAYMENT.name} />
                  <PayRow label="Bank" value={PAYMENT.bank} />
                  <PayRow label="Account" value={PAYMENT.account} />
                  <div style={{ fontSize: 10.5, color: 'rgba(245,242,235,.35)', marginTop: 8 }}>
                    Scan QR to pay via PayNow. Show payment confirmation to staff.
                  </div>
                </div>
                </>)}
              </div>

              <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <Field label="Shipping (optional)">
                  <input
                    type="number" min="0" step="0.01"
                    value={shipping}
                    onChange={e => setShipping(e.target.value)}
                    placeholder="0.00"
                    style={fieldInputStyle}
                  />
                </Field>
                <Field label="Notes (optional)">
                  <textarea
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    placeholder="e.g. special instructions"
                    rows={3}
                    style={textareaStyle}
                  />
                </Field>
              </div>

              {/* Customer Details — merged mailing + rewards-signup capture into one
                  compact section (Patch 95, reordered in Patch 96), matching the actual
                  event-booth flow: staff key in name/address/contact/email while talking
                  to the customer, ask about rewards signup, THEN key in shipping channel
                  and cost last — those two aren't customer-facing/interesting to the
                  customer, so they don't need to be part of the conversation with them.
                  Every field here is optional; the customer can still get a normal
                  in-person sale with nothing filled in. Email is only saved if the
                  consent checkbox is ticked — enforced again server-side in
                  server/routes/pos.js. */}
              <div style={{ marginTop: 4 }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--cream)', marginBottom: 3 }}>Customer Details (optional)</div>
                <div style={{ fontSize: 11, color: 'rgba(245,242,235,.4)', marginBottom: 10, lineHeight: 1.4 }}>
                  {MARKET === 'MY' ? 'Only needed if this needs to be mailed.' : 'Only needed if this needs to be mailed, or the customer wants to sign up for Pawvy rewards.'}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <Field label="Pawrent Name">
                    <input value={mailingName} onChange={e => setMailingName(e.target.value)} placeholder="Full name" style={fieldInputStyle} />
                  </Field>
                  <Field label="Mailing Address">
                    <textarea value={mailingAddress} onChange={e => setMailingAddress(e.target.value)} placeholder="Address for delivery" rows={3} style={textareaStyle} />
                  </Field>
                  <Field label="Contact Number">
                    <input value={mailingPhone} onChange={e => setMailingPhone(e.target.value)} placeholder="For delivery coordination" style={fieldInputStyle} />
                  </Field>
                  {MARKET !== 'MY' && (<>
                  <Field label="Email">
                    <input
                      type="email"
                      value={customerEmail}
                      onChange={e => setCustomerEmail(e.target.value)}
                      placeholder="customer@email.com"
                      style={fieldInputStyle}
                    />
                  </Field>
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 11.5, color: 'rgba(245,242,235,.75)', lineHeight: 1.4, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={pdpaConsent}
                      onChange={e => setPdpaConsent(e.target.checked)}
                      style={{ accentColor: 'var(--orange)', marginTop: 2, flexShrink: 0 }}
                    />
                    <span>{PDPA_CONSENT_TEXT}</span>
                  </label>
                  </>)}
                  <Field label="Shipping Channel">
                    <input
                      value={shippingChannel}
                      onChange={e => setShippingChannel(e.target.value)}
                      placeholder="e.g. SPX, Ezyshipping, Ninja Van"
                      list="shipping-channel-options"
                      style={fieldInputStyle}
                    />
                    <datalist id="shipping-channel-options">
                      <option value="SPX" />
                      <option value="Ezyshipping" />
                      <option value="Ninja Van" />
                      <option value="J&T Express" />
                      <option value="Qxpress" />
                      <option value="Self Collection" />
                    </datalist>
                  </Field>
                  <Field label="Shipping Cost (actual, ours)">
                    <input
                      type="number" min="0" step="0.01"
                      value={shippingCost}
                      onChange={e => setShippingCost(e.target.value)}
                      placeholder="0.00"
                      style={fieldInputStyle}
                    />
                    <div style={{ fontSize: 10.5, color: 'rgba(245,242,235,.35)', marginTop: 4, lineHeight: 1.4 }}>
                      What the courier actually charges us — separate from the "Shipping (optional)"
                      amount charged to the customer above. Affects profit, not the customer's total.
                    </div>
                  </Field>
                </div>
              </div>

              {submitError && (
                <div style={{ background: 'rgba(248,113,113,.12)', border: '1px solid rgba(248,113,113,.3)', borderRadius: 7, padding: '10px 12px', fontSize: 12, color: '#f87171' }}>
                  {submitError}
                </div>
              )}
            </div>
          )}
        </div>

        {cartLines.length > 0 && (
          <BottomBar>
            <button onClick={handleCheckout} disabled={submitting} style={{ ...submitBtnStyle, width: '100%' }}>
              {submitting ? 'Recording…' : 'Thank you!'}
            </button>
          </BottomBar>
        )}
      </div>
    );
  }

  // catalogue view
  return (
    <div style={{ minHeight: '100vh', paddingBottom: cartCount > 0 ? 84 : 24 }}>
      {eventOpen && <EventModal activeEvent={activeEvent} onClose={() => setEventOpen(false)} onChanged={name => { setActiveEvent(name); setPayMethod(''); setEventOpen(false); }} />}
      <TopBar>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ width: 34, height: 34, background: 'var(--orange)', borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <img src={PAWVY_LOGO_WHITE} alt="Pawvy" style={{ width: 22, height: 22, objectFit: 'contain' }}/>
          </div>
          <div style={{ fontFamily: "'Bebas Neue',sans-serif", fontSize: 20, letterSpacing: 1 }}>PAWVY POS SYSTEM</div>
        </div>
        <button type="button" onClick={() => setEventOpen(true)} title="Set or end the event (owner PIN)"
          style={{ marginLeft: 'auto', flexShrink: 0, borderRadius: 100, padding: '6px 12px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
            background: activeEvent ? 'rgba(127,201,62,.15)' : 'rgba(245,242,235,.06)', color: activeEvent ? '#7fc93e' : 'rgba(245,242,235,.6)',
            border: `1px solid ${activeEvent ? 'rgba(127,201,62,.5)' : 'rgba(245,242,235,.18)'}` }}>
          {activeEvent ? `Event: ${activeEvent}` : 'Event'}
        </button>
        {activeCampaign?.active && (
          <div
            title={activeCampaign.name || 'Active campaign'}
            style={{
              display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0,
              background: 'rgba(243,111,74,.16)', border: '1px solid rgba(243,111,74,.4)',
              borderRadius: 100, padding: '6px 12px', fontSize: 12.5, fontWeight: 700,
              color: 'var(--orange)', whiteSpace: 'nowrap',
            }}
          >
            🎉 {activeCampaign.multiplier}× BUTTONS today
          </div>
        )}
      </TopBar>

      <div style={{ maxWidth: 1040, margin: '0 auto', padding: '16px 16px 0' }}>
        <div style={{ position: 'relative', marginBottom: 14 }}>
          <Search size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'rgba(245,242,235,.35)' }} />
          <input
            ref={searchRef}
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="Search by name, or scan a barcode…"
            style={{
              ...fieldInputStyle, width: '100%', paddingLeft: 36, paddingRight: 36,
              border: scanFlash ? '2px solid #7fc93e' : fieldInputStyle.border,
              transition: 'border-color .15s',
            }}
          />
          <ScanLine size={15} style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', color: scanFlash ? '#7fc93e' : 'rgba(20,33,61,.3)' }} />
        </div>

        <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 14, WebkitOverflowScrolling: 'touch' }}>
          {brands.map(b => {
            const isAll = b === 'All';
            const color = isAll ? 'var(--orange)' : (brandColors[b] || 'var(--orange)');
            const active = activeBrand === b;
            return (
              <button
                key={b}
                onClick={() => setActiveBrand(b)}
                style={{
                  flexShrink: 0, padding: '4px 10px', borderRadius: 20, fontSize: 11, fontWeight: 600,
                  border: `1px solid ${active ? color : `${color}44`}`,
                  background: active ? `${color}22` : `${color}11`,
                  color, cursor: 'pointer', whiteSpace: 'nowrap',
                }}
              >
                {b}
              </button>
            );
          })}
        </div>

        {filtered.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '60px 0', fontSize: 13, color: 'rgba(245,242,235,.35)' }}>
            No products match your search.
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)', gap: 12, paddingBottom: 20 }}>
            {filtered.map(p => (
              <ProductCard
                key={p.id}
                product={p}
                cartQty={cart[p.id] || 0}
                onAdd={addToCart}
                onUpdateQty={updateQty}
                onRemove={removeFromCart}
                compact={isMobile}
              />
            ))}
          </div>
        )}
      </div>

      {cartCount > 0 && (
        <BottomBar>
          <button onClick={() => setView('review')} style={{ ...submitBtnStyle, width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
            <ShoppingCart size={16} />
            Review — {cartCount} item{cartCount !== 1 ? 's' : ''}
          </button>
        </BottomBar>
      )}
    </div>
  );
}

function Centered({ children }) {
  return <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{children}</div>;
}

function TopBar({ children }) {
  return (
    <div style={{ position: 'sticky', top: 0, zIndex: 10, background: 'var(--navy)', borderBottom: '1px solid rgba(245,242,235,.08)', padding: '14px 16px' }}>
      <div style={{ maxWidth: 1040, margin: '0 auto', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>{children}</div>
    </div>
  );
}

function BottomBar({ children }) {
  return (
    <div style={{
      position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 10,
      background: 'var(--navy)', borderTop: '1px solid rgba(245,242,235,.1)',
      padding: '12px 16px', boxShadow: '0 -4px 16px rgba(0,0,0,.3)',
    }}>
      <div style={{ maxWidth: 640, margin: '0 auto' }}>{children}</div>
    </div>
  );
}

function Field({ label, children }) {
  return (
    <div>
      <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: .5, textTransform: 'uppercase', color: 'rgba(245,242,235,.45)', marginBottom: 5 }}>{label}</div>
      {children}
    </div>
  );
}

function PayRow({ label, value }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, padding: '3px 0' }}>
      <span style={{ color: 'rgba(245,242,235,.4)' }}>{label}</span>
      <strong style={{ color: 'var(--cream)' }}>{value}</strong>
    </div>
  );
}

const linkBtnStyle = {
  display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none',
  color: 'rgba(245,242,235,.6)', fontSize: 13, cursor: 'pointer', padding: 4,
};

const fieldInputStyle = {
  height: 38, borderRadius: 8, border: '1px solid rgba(20,33,61,.15)',
  background: 'var(--cream)', color: 'var(--navy)', fontSize: 13.5,
  padding: '0 12px', fontFamily: "'Montserrat',sans-serif",
};

const textareaStyle = {
  minHeight: 76, borderRadius: 8, border: '1px solid rgba(20,33,61,.15)',
  background: 'var(--cream)', color: 'var(--navy)', fontSize: 13.5,
  padding: '10px 12px', fontFamily: "'Montserrat',sans-serif",
  resize: 'vertical', width: '100%', boxSizing: 'border-box',
};

const submitBtnStyle = {
  height: 46, borderRadius: 10, border: 'none', background: 'var(--orange)',
  color: 'var(--navy)', fontSize: 14.5, fontWeight: 700, cursor: 'pointer',
};


// Owner PIN pop-up: start an event (name) or end the running one. The PIN is checked on the server and is not kept on this device.
function EventModal({ activeEvent, onClose, onChanged }) {
  const [pin, setPin] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function go(eventName) {
    setBusy(true); setError('');
    try { const r = await posApi.setActiveEvent(pin, eventName); onChanged(r.event_name || null); }
    catch (e) { setError(e.message); setBusy(false); }
  }
  return (
    <div role="dialog" aria-label="Event" style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(0,0,0,.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ background: 'var(--navy)', border: '1px solid rgba(245,242,235,.15)', borderRadius: 12, padding: 20, width: '100%', maxWidth: 360 }}>
        <div style={{ fontFamily: "'Bebas Neue',sans-serif", fontSize: 22, letterSpacing: 1, marginBottom: 4 }}>{activeEvent ? 'END EVENT' : 'START EVENT'}</div>
        <div style={{ fontSize: 12, color: 'rgba(245,242,235,.55)', marginBottom: 14, lineHeight: 1.5 }}>
          {activeEvent
            ? <>Event running: <b style={{ color: '#7fc93e' }}>{activeEvent}</b>. Every sale on every till is saved under it. Ending it returns to normal sales.</>
            : 'Sales made while an event is on are saved under its name, with how the customer paid. Owner PIN needed.'}
        </div>
        <input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={e => setPin(e.target.value)} placeholder="Owner PIN" aria-label="Owner PIN"
          style={{ ...fieldInputStyle, width: '100%', marginBottom: 10 }} />
        {!activeEvent && (
          <input value={name} maxLength={80} onChange={e => setName(e.target.value)} placeholder="Event name, e.g. Pet Expo 2026" aria-label="Event name"
            style={{ ...fieldInputStyle, width: '100%', marginBottom: 10 }} />
        )}
        {error && <div style={{ color: '#f87171', fontSize: 12, marginBottom: 10 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" onClick={onClose} style={{ ...submitBtnStyle, background: 'transparent', border: '1px solid rgba(245,242,235,.25)', color: 'var(--cream)', flex: 1 }}>Cancel</button>
          <button type="button" disabled={busy || !pin || (!activeEvent && !name.trim())} onClick={() => go(activeEvent ? '' : name.trim())} style={{ ...submitBtnStyle, flex: 1.4 }}>
            {busy ? 'Please wait…' : activeEvent ? 'End event' : 'Start event'}
          </button>
        </div>
      </div>
    </div>
  );
}
