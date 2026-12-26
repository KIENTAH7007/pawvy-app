import React, { useState, useEffect, useCallback } from 'react';
import { Camera, Check, X } from 'lucide-react';
import { claimsApi } from '../api';
import { prepareReceipt, CLAIM_CATS } from '../utils/receipt';
import { localDateStr } from '../utils/dates';

// Phone entry page (Dec 2026), opened at /add-expense on the phone. Same idea as the cashflow phone page:
// big buttons, one screen. Each saved expense goes straight into "Not claimed yet" on the Expense Claims
// screen, with the photo kept as the receipt. Needs the owner PIN like the rest of the app.
const C = { bg: '#0f1b33', card: '#1b2a4a', line: 'rgba(245,242,235,.14)', cream: '#f5f2eb', dim: 'rgba(245,242,235,.55)', orange: '#f36f4a', green: '#7fc93e' };
const fm = (v) => (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const lab = { fontSize: 12, letterSpacing: 1, textTransform: 'uppercase', color: C.dim, margin: '22px 0 8px' };
const field = { width: '100%', boxSizing: 'border-box', padding: '14px 16px', background: C.card, border: `1px solid ${C.line}`, borderRadius: 12, color: C.cream, fontSize: 16 };
const chip = (on) => ({ padding: '11px 16px', borderRadius: 24, fontSize: 15, cursor: 'pointer', border: `1px solid ${on ? C.orange : C.line}`, background: on ? C.orange : C.card, color: on ? '#fff' : C.cream, fontWeight: on ? 700 : 500 });

export default function PhoneExpense() {
  const today = localDateStr();
  const [market, setMarket] = useState(() => { try { return localStorage.getItem('pawvy_exp_market') || 'SG'; } catch { return 'SG'; } });
  const [amount, setAmount] = useState('');
  const [cat, setCat] = useState('');
  const [what, setWhat] = useState('');
  const [supplier, setSupplier] = useState('');
  const [date, setDate] = useState(today);
  const [photos, setPhotos] = useState([]);       // { name, file, preview }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [recent, setRecent] = useState([]);
  const [flash, setFlash] = useState('');
  const [cats, setCats] = useState(CLAIM_CATS);
  useEffect(() => { claimsApi.categories().then(d => setCats(d.categories)).catch(() => {}); }, []);

  const load = useCallback(() => claimsApi.items().then(d => setRecent([...d.items].sort((a, b) => b.id - a.id).slice(0, 6))).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { try { localStorage.setItem('pawvy_exp_market', market); } catch { /* ignore */ } }, [market]);

  function pick(e) {
    const list = [...(e.target.files || [])]; e.target.value = '';
    list.forEach(file => {
      if (file.size > 12 * 1024 * 1024) { setErr(`${file.name} is too big (over 12 MB).`); return; }
      setPhotos(p => [...p, { name: file.name, file, preview: /^image\//.test(file.type) ? URL.createObjectURL(file) : null }]);
    });
  }

  async function save() {
    setErr('');
    if (!(parseFloat(amount) > 0)) return setErr('Enter the amount.');
    if (!cat) return setErr('Choose a category.');
    if (!what.trim()) return setErr('Say what it was for.');
    setBusy(true);
    try {
      const receipts = [];
      for (const p of photos) receipts.push({ filename: p.name, data_url: await prepareReceipt(p.file) });
      await claimsApi.addItem({ date, category: cat, description: what.trim(), supplier: supplier.trim(), market, amount, receipts });
      setFlash(`Saved ${market === 'MY' ? 'RM' : 'SGD'} ${fm(amount)}`); setTimeout(() => setFlash(''), 3500);
      setAmount(''); setWhat(''); setSupplier(''); setPhotos([]); setCat(''); setDate(localDateStr());
      load(); window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) { setErr(e.message || 'Could not save. Check your signal and try again.'); }
    finally { setBusy(false); }
  }

  return (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.cream, fontFamily: 'Inter, system-ui, sans-serif' }}>
      <div style={{ maxWidth: 520, margin: '0 auto', padding: '22px 20px 60px' }}>
        <div style={{ color: C.orange, fontSize: 14, letterSpacing: 1 }}>PAWVY EXPENSES</div>
        <div style={{ fontFamily: "'Bebas Neue',sans-serif", fontSize: 36, letterSpacing: 1.5, marginTop: 2 }}>ADD EXPENSE</div>
        {flash && <div role="status" style={{ marginTop: 10, padding: '12px 14px', borderRadius: 12, background: 'rgba(127,201,62,.15)', color: C.green, fontWeight: 700 }}>✓ {flash}. It is in "Not claimed yet".</div>}

        <div style={lab}>Amount</div>
        <div style={{ display: 'flex', gap: 10 }}>
          <input aria-label="Amount" inputMode="decimal" type="number" step="0.01" min="0" placeholder="0.00" value={amount} onChange={e => setAmount(e.target.value)} style={{ ...field, fontSize: 28, flex: 1, minWidth: 0 }} />
          <button type="button" onClick={() => setMarket('SG')} style={{ ...chip(market === 'SG'), borderRadius: 12 }}>SGD</button>
          <button type="button" onClick={() => setMarket('MY')} style={{ ...chip(market === 'MY'), borderRadius: 12 }}>MYR</button>
        </div>

        <div style={lab}>Category</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          {cats.map(x => <button key={x} type="button" onClick={() => setCat(x)} aria-pressed={cat === x} style={chip(cat === x)}>{x}</button>)}
        </div>

        <div style={lab}>What it was for</div>
        <input aria-label="What it was for" value={what} maxLength={200} onChange={e => setWhat(e.target.value)} placeholder="e.g. Facebook ads, November" style={field} />
        <div style={lab}>Supplier / shop (optional)</div>
        <input aria-label="Supplier" value={supplier} maxLength={120} onChange={e => setSupplier(e.target.value)} style={field} />

        <div style={lab}>Date on receipt</div>
        <input aria-label="Date" type="date" value={date} max={today} onChange={e => setDate(e.target.value)} style={field} />

        <div style={lab}>Receipt photo</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          {photos.map((p, i) => (
            <div key={i} style={{ position: 'relative', width: 84, height: 84, borderRadius: 10, overflow: 'hidden', background: C.card, border: `1px solid ${C.line}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, color: C.dim, textAlign: 'center' }}>
              {p.preview ? <img src={p.preview} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : 'PDF'}
              <button type="button" aria-label="Remove photo" onClick={() => setPhotos(ps => ps.filter((_, j) => j !== i))} style={{ position: 'absolute', top: 2, right: 2, background: 'rgba(0,0,0,.65)', border: 'none', color: '#fff', borderRadius: 12, width: 24, height: 24, cursor: 'pointer', padding: 0 }}><X size={14} /></button>
            </div>
          ))}
          <label style={{ ...chip(false), display: 'inline-flex', alignItems: 'center', gap: 8, borderStyle: 'dashed' }}>
            <Camera size={18} /> {photos.length ? 'Add another' : 'Take photo / choose file'}
            <input aria-label="Receipt photo" type="file" accept="image/*,application/pdf" capture="environment" onChange={pick} style={{ display: 'none' }} />
          </label>
        </div>
        <div style={{ fontSize: 12, color: C.dim, marginTop: 6 }}>The photo is kept as the receipt for the claim. Choose "files" instead of camera to attach a PDF or an existing photo.</div>

        {err && <div role="alert" style={{ marginTop: 16, color: '#f87171', fontSize: 14 }}>{err}</div>}
        <button type="button" onClick={save} disabled={busy} style={{ marginTop: 22, width: '100%', padding: '18px', borderRadius: 14, border: 'none', background: C.orange, color: '#14213d', fontSize: 20, fontWeight: 800, cursor: busy ? 'wait' : 'pointer', opacity: busy ? .7 : 1 }}>
          {busy ? 'Saving…' : 'Save expense'}
        </button>

        <div style={lab}>Waiting to be claimed</div>
        {recent.length === 0 && <div style={{ color: C.dim, fontSize: 14 }}>Nothing yet.</div>}
        {recent.map(r => (
          <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '12px 0', borderTop: `1px solid ${C.line}` }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontFamily: 'monospace', color: C.orange, fontSize: 16 }}>{r.market === 'MY' ? 'RM' : 'SGD'} {fm(r.amount)}</div>
              <div style={{ fontSize: 13, color: C.dim, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.description} · {r.category} · {r.date}</div>
            </div>
            <div style={{ fontSize: 13, color: r.receipts.length ? C.green : '#fbbf24', whiteSpace: 'nowrap' }}>{r.receipts.length ? <><Check size={13} style={{ verticalAlign: -2 }} /> receipt</> : 'no receipt'}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
