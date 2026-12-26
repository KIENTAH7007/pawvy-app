import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Plus, Trash2, Pencil, Paperclip, Download, ArrowLeft, AlertCircle, Search } from 'lucide-react';
import { claimsApi, openAttachment, fileToDataUrl, saveBlob } from '../api';
import { Page, Card, Btn, Modal, Input, Select, Badge } from '../components/ui';
import { localDateStr } from '../utils/dates';

// Expense claims (Dec 2026): what KT spends personally for the company is claimed back in one claim per
// quarter or half-year. Record only, no approval step. SG and MY lines can sit in the same claim.
const CATS = ['Marketing', 'Storage', 'Delivery', 'Event', 'Platform Fee', 'Packaging', 'Travel', 'Meals', 'Office & supplies', 'Software', 'Other'];
const STATUS_C = { Draft: '#fbbf24', Submitted: '#4aa3ff', Reimbursed: '#7fc93e' };
const fm = (v) => (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dText = (iso) => { if (!iso) return ''; const [y, m, d] = String(iso).slice(0, 10).split('-'); return `${+d} ${MON[+m - 1]} ${y}`; };
const dtText = (s) => (s ? `${dText(s)} ${String(s).slice(11, 16)}` : '');
const cur = (m) => (m === 'MY' ? 'RM' : 'SGD');
const label = { fontSize: 11, fontWeight: 600, color: 'var(--cream-60)', letterSpacing: .5, textTransform: 'uppercase' };
const hint = { fontSize: 11, color: 'var(--cream-30)', marginTop: 4, lineHeight: 1.5 };
const linkBtn = { background: 'none', border: 'none', color: 'var(--orange)', cursor: 'pointer', padding: 0, fontSize: 12 };

function quarterDefaults() {
  const d = new Date(Date.now() + 8 * 3600e3); const y = d.getUTCFullYear(); const q = Math.floor(d.getUTCMonth() / 3);
  const from = `${y}-${String(q * 3 + 1).padStart(2, '0')}-01`;
  const last = new Date(Date.UTC(y, q * 3 + 3, 0)).getUTCDate();
  return { title: `Expense claim Q${q + 1} ${y}`, period_from: from, period_to: `${y}-${String(q * 3 + 3).padStart(2, '0')}-${last}` };
}

export default function ExpenseClaims() {
  const { id } = useParams();
  return id ? <ClaimDetail id={id} /> : <ClaimList />;
}

/* ── List ─────────────────────────────────────────────────────────── */
function ClaimList() {
  const nav = useNavigate();
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  const [year, setYear] = useState('all');
  const [status, setStatus] = useState('all');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(quarterDefaults());
  const [saving, setSaving] = useState(false);

  useEffect(() => { claimsApi.list().then(setRows).catch(e => setError(e.message)); }, []);
  const years = [...new Set(rows.map(r => String(r.period_to || r.created_at).slice(0, 4)))].sort().reverse();
  const shown = rows.filter(r => (year === 'all' || String(r.period_to || r.created_at).slice(0, 4) === year)
    && (status === 'all' || r.status === status)
    && (!q.trim() || `${r.title} ${r.claim_number}`.toLowerCase().includes(q.trim().toLowerCase())));

  async function create() {
    setSaving(true); setError('');
    try { const c = await claimsApi.create(form); nav(`/expense-claims/${c.id}`); }
    catch (e) { setError(e.message); setSaving(false); }
  }

  return (
    <Page title="EXPENSE CLAIMS" subtitle="What you spend personally for the company, claimed back with receipts"
      action={<Btn onClick={() => { setForm(quarterDefaults()); setError(''); setOpen(true); }}><Plus size={14} /> New claim</Btn>}>
      {error && !open && <div style={{ color: '#f87171', fontSize: 12, display: 'flex', gap: 6 }}><AlertCircle size={14} /> {error}</div>}
      <Card>
        <div style={{ padding: 16, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <Select label="Year" value={year} onChange={e => setYear(e.target.value)} style={{ width: 120 }}>
            <option value="all">All years</option>{years.map(y => <option key={y} value={y}>{y}</option>)}
          </Select>
          <Select label="Status" value={status} onChange={e => setStatus(e.target.value)} style={{ width: 150 }}>
            <option value="all">All</option><option>Draft</option><option>Submitted</option><option>Reimbursed</option>
          </Select>
          <div style={{ position: 'relative', flex: 1, minWidth: 180 }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: 11, color: 'var(--cream-30)' }} />
            <input aria-label="Search claims" value={q} onChange={e => setQ(e.target.value)} placeholder="Search title or number"
              style={{ width: '100%', boxSizing: 'border-box', padding: '9px 10px 9px 30px', background: 'var(--navy-light)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--cream)', fontSize: 13 }} />
          </div>
        </div>
        {shown.length === 0 ? (
          <div style={{ padding: 30, textAlign: 'center', fontSize: 13, color: 'var(--cream-60)', lineHeight: 1.6 }}>
            {rows.length === 0 ? 'No claims yet. Start one for the quarter, then add each receipt as a line.' : 'No claims match. Try another year or clear the search.'}
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }} data-testid="claim-list">
            <thead><tr>{['Number', 'Title', 'Period', 'Lines', 'Total (SGD)', 'Status'].map((h, i) => <th key={h} style={{ padding: '9px 14px', textAlign: i >= 3 && i < 5 ? 'right' : 'left', fontSize: 10, letterSpacing: .8, textTransform: 'uppercase', color: 'var(--cream-30)', borderBottom: '1px solid var(--border)' }}>{h}</th>)}</tr></thead>
            <tbody>
              {shown.map(r => (
                <tr key={r.id} onClick={() => nav(`/expense-claims/${r.id}`)} style={{ cursor: 'pointer', borderBottom: '1px solid var(--cream-05)' }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--cream-05)'} onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                  <td style={{ padding: '11px 14px', fontFamily: 'monospace', fontSize: 12 }}>{r.claim_number}</td>
                  <td style={{ padding: '11px 14px', fontWeight: 600 }}>{r.title}</td>
                  <td style={{ padding: '11px 14px', color: 'var(--cream-60)', fontSize: 12 }}>{r.period_from || r.period_to ? `${dText(r.period_from)} to ${dText(r.period_to)}` : ''}</td>
                  <td style={{ padding: '11px 14px', textAlign: 'right' }}>{r.line_count}</td>
                  <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 700 }}>{fm(r.total_sgd)}</td>
                  <td style={{ padding: '11px 14px' }}><Badge color={STATUS_C[r.status]}>{r.status}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <div style={{ ...hint, maxWidth: 640 }}>Event costs you paid personally are already taken off the event transfer (see Event Report), so do not claim them again here.</div>

      <Modal open={open} title="NEW EXPENSE CLAIM" onClose={() => setOpen(false)} width={480}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Input label="Title *" value={form.title} maxLength={120} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} />
          <div style={{ display: 'flex', gap: 10 }}>
            <Input label="Period from" type="date" value={form.period_from} onChange={e => setForm(f => ({ ...f, period_from: e.target.value }))} />
            <Input label="Period to" type="date" value={form.period_to} onChange={e => setForm(f => ({ ...f, period_to: e.target.value }))} />
          </div>
          <div style={hint}>One claim can cover a quarter or half a year, and can mix Singapore and Malaysia receipts.</div>
          {error && <div style={{ color: '#f87171', fontSize: 12 }}>{error}</div>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Btn variant="ghost" onClick={() => setOpen(false)}>Cancel</Btn>
            <Btn onClick={create} disabled={saving}>{saving ? 'Creating…' : 'Create claim'}</Btn>
          </div>
        </div>
      </Modal>
    </Page>
  );
}

/* ── Detail ───────────────────────────────────────────────────────── */
function ClaimDetail({ id }) {
  const nav = useNavigate();
  const [c, setC] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [lineModal, setLineModal] = useState(null);     // null | {} (new) | line (edit)
  const [payModal, setPayModal] = useState(false);
  const [headModal, setHeadModal] = useState(false);

  const load = useCallback(() => claimsApi.get(id).then(d => { setC(d); setError(''); }).catch(e => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);

  if (!c) return <Page title="EXPENSE CLAIM">{error ? <div style={{ color: '#f87171' }}>{error}</div> : <div style={{ color: 'var(--cream-60)' }}>Loading…</div>}</Page>;
  const locked = c.status !== 'Draft';

  async function act(name, fn) {
    setBusy(name); setError('');
    try { await fn(); await load(); } catch (e) { setError(e.message); } finally { setBusy(''); }
  }
  async function submit() {
    setBusy('submit'); setError('');
    try { await claimsApi.submit(c.id); await load(); }
    catch (e) {
      if (e.message && /no receipt/i.test(e.message) && window.confirm(`${e.message}\n\nSubmit anyway without ${c.missing_receipts.length === 1 ? 'that receipt' : 'those receipts'}?`)) {
        try { await claimsApi.submit(c.id, { allow_missing_receipts: true }); await load(); } catch (e2) { setError(e2.message); }
      } else setError(e.message);
    } finally { setBusy(''); }
  }
  async function download(fmt) { setBusy(fmt); try { saveBlob(await claimsApi.pack(c.id, fmt)); } catch (e) { setError(e.message); } finally { setBusy(''); } }
  async function removeLine(l) { if (window.confirm(`Delete line ${l.no} (${l.description})?`)) act('del', () => claimsApi.removeLine(c.id, l.id)); }
  async function deleteClaim() { if (window.confirm('Delete this whole draft claim and its lines? This cannot be undone.')) { try { await claimsApi.remove(c.id); nav('/expense-claims'); } catch (e) { setError(e.message); } } }

  const th = (t, a) => <th style={{ padding: '9px 12px', textAlign: a || 'left', fontSize: 10, letterSpacing: .8, textTransform: 'uppercase', color: 'var(--cream-30)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }}>{t}</th>;
  const td = (v, a, st) => <td style={{ padding: '10px 12px', textAlign: a || 'left', verticalAlign: 'top', ...st }}>{v}</td>;
  const noRec = c.lines.filter(l => !l.receipts.length).length;

  return (
    <Page title={c.claim_number} subtitle={c.title}
      action={<div style={{ display: 'flex', gap: 8 }}><Btn variant="ghost" onClick={() => nav('/expense-claims')}><ArrowLeft size={14} /> All claims</Btn></div>}>
      {error && <div style={{ color: '#f87171', fontSize: 12, display: 'flex', gap: 6 }}><AlertCircle size={14} /> {error}</div>}

      <Card>
        <div style={{ padding: 16, display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap' }}>
            <div><div style={label}>Status</div><div style={{ marginTop: 6 }}><Badge color={STATUS_C[c.status]}>{c.status}</Badge></div></div>
            <div><div style={label}>Claimant</div><div style={{ marginTop: 6, fontSize: 13 }}>{c.claimant}</div></div>
            <div><div style={label}>Period</div><div style={{ marginTop: 6, fontSize: 13 }}>{c.period_from || c.period_to ? `${dText(c.period_from)} to ${dText(c.period_to)}` : '-'}</div></div>
            <div><div style={label}>Total claimed</div><div style={{ marginTop: 4, fontSize: 20, fontWeight: 700, color: 'var(--orange)' }} data-testid="claim-total">SGD {fm(c.total_sgd)}</div></div>
            {c.status === 'Reimbursed' && <div><div style={label}>Reimbursed</div><div style={{ marginTop: 6, fontSize: 13 }}>SGD {fm(c.reimbursed_amount)} on {dtText(c.reimbursed_at)}{c.reimbursed_reference ? `, ref ${c.reimbursed_reference}` : ''}</div></div>}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {c.status === 'Draft' && <Btn variant="ghost" onClick={() => setHeadModal(true)}><Pencil size={13} /> Edit details</Btn>}
            {c.status === 'Draft' && <Btn onClick={submit} disabled={busy === 'submit' || !c.lines.length}>Submit claim</Btn>}
            {c.status === 'Submitted' && <Btn onClick={() => setPayModal(true)}>Mark reimbursed</Btn>}
            {c.status === 'Submitted' && <Btn variant="ghost" onClick={() => act('reopen', () => claimsApi.reopen(c.id))}>Reopen to edit</Btn>}
            {c.status === 'Reimbursed' && <Btn variant="ghost" onClick={() => window.confirm('Undo the reimbursement record? The claim goes back to Submitted.') && act('un', () => claimsApi.unreimburse(c.id))}>Undo reimbursed</Btn>}
          </div>
        </div>
        {locked && <div style={{ padding: '0 16px 14px', ...hint }}>{c.status === 'Submitted' ? 'Submitted claims are locked so what you sent cannot change by accident. Reopen it to edit.' : 'Reimbursed claims are locked.'}</div>}
      </Card>

      <Card title="CLAIM LINES" action={!locked && <Btn size="sm" onClick={() => setLineModal({})}><Plus size={13} /> Add line</Btn>}>
        {c.lines.length === 0 ? (
          <div style={{ padding: 28, textAlign: 'center', fontSize: 13, color: 'var(--cream-60)' }}>No lines yet. Add one line per receipt: date, what it was for, amount and a photo or PDF of the receipt.</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }} data-testid="claim-lines">
              <thead><tr>{th('#')}{th('Date')}{th('Category')}{th('What it was for')}{th('Amount', 'right')}{th('SGD', 'right')}{th('Receipts')}{!locked && th('')}</tr></thead>
              <tbody>
                {c.lines.map(l => (
                  <tr key={l.id} style={{ borderBottom: '1px solid var(--cream-05)' }}>
                    {td(l.no)}{td(dText(l.date))}{td(l.category)}
                    {td(<span>{l.description}{l.supplier && <span style={{ color: 'var(--cream-30)' }}> · {l.supplier}</span>}</span>)}
                    {td(<span>{cur(l.market)} {fm(l.amount)}{l.market === 'MY' && <div style={{ fontSize: 10, color: 'var(--cream-30)' }}>@ {Number(l.fx_rate).toFixed(4)}</div>}</span>, 'right')}
                    {td(<b>{fm(l.amount_sgd)}</b>, 'right')}
                    {td(l.receipts.length ? l.receipts.map(r => <div key={r.id}><button onClick={() => openAttachment(r.attachment_id)} style={linkBtn}><Paperclip size={11} /> {r.filename}</button></div>) : <span style={{ color: '#fbbf24', fontSize: 12 }}>No receipt</span>)}
                    {!locked && td(<span style={{ whiteSpace: 'nowrap' }}>
                      <button onClick={() => setLineModal(l)} title="Edit" style={{ ...linkBtn, color: 'var(--cream-60)', marginRight: 10 }}><Pencil size={14} /></button>
                      <button onClick={() => removeLine(l)} title="Delete" style={{ ...linkBtn, color: 'rgba(248,113,113,.7)' }}><Trash2 size={14} /></button>
                    </span>, 'right')}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {noRec > 0 && c.status === 'Draft' && <div style={{ padding: '10px 16px 14px', fontSize: 12, color: '#fbbf24' }}>{noRec} line{noRec === 1 ? ' has' : 's have'} no receipt yet.</div>}
      </Card>

      {c.lines.length > 0 && (
        <Card title="CLAIM PACK">
          <div style={{ padding: 16, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <Btn variant="ghost" onClick={() => download('pdf')} disabled={!!busy}><Download size={14} /> {busy === 'pdf' ? 'Building…' : 'Claim PDF with receipts'}</Btn>
            <Btn variant="ghost" onClick={() => download('xlsx')} disabled={!!busy}><Download size={14} /> Lines Excel</Btn>
            <Btn variant="ghost" onClick={() => download('zip')} disabled={!!busy}><Download size={14} /> Receipts ZIP</Btn>
          </div>
          <div style={{ padding: '0 16px 14px', ...hint }}>The PDF has the summary first, then each receipt on its own page. The Excel has one row per line. The ZIP has the original receipt files, named by line.</div>
        </Card>
      )}

      {c.status === 'Draft' && <div><button onClick={deleteClaim} style={{ ...linkBtn, color: 'rgba(248,113,113,.8)' }}>Delete this draft claim</button></div>}

      {lineModal && <LineModal claim={c} line={lineModal} onClose={() => setLineModal(null)} onSaved={() => { setLineModal(null); load(); }} />}
      {payModal && <ReimburseModal claim={c} onClose={() => setPayModal(false)} onSaved={() => { setPayModal(false); load(); }} />}
      {headModal && <HeadModal claim={c} onClose={() => setHeadModal(false)} onSaved={() => { setHeadModal(false); load(); }} />}
    </Page>
  );
}

function HeadModal({ claim, onClose, onSaved }) {
  const [f, setF] = useState({ title: claim.title, claimant: claim.claimant, period_from: claim.period_from || '', period_to: claim.period_to || '', notes: claim.notes || '' });
  const [err, setErr] = useState('');
  async function save() { try { await claimsApi.update(claim.id, f); onSaved(); } catch (e) { setErr(e.message); } }
  return (
    <Modal open title="EDIT CLAIM DETAILS" onClose={onClose} width={480}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Input label="Title" value={f.title} maxLength={120} onChange={e => setF({ ...f, title: e.target.value })} />
        <Input label="Claimant" value={f.claimant} maxLength={80} onChange={e => setF({ ...f, claimant: e.target.value })} />
        <div style={{ display: 'flex', gap: 10 }}>
          <Input label="Period from" type="date" value={f.period_from} onChange={e => setF({ ...f, period_from: e.target.value })} />
          <Input label="Period to" type="date" value={f.period_to} onChange={e => setF({ ...f, period_to: e.target.value })} />
        </div>
        <Input label="Note (optional)" value={f.notes} maxLength={500} onChange={e => setF({ ...f, notes: e.target.value })} />
        {err && <div style={{ color: '#f87171', fontSize: 12 }}>{err}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn onClick={save}>Save</Btn></div>
      </div>
    </Modal>
  );
}

function LineModal({ claim, line, onClose, onSaved }) {
  const editing = !!line.id;
  const [f, setF] = useState({ date: line.date || '', category: line.category || '', description: line.description || '', supplier: line.supplier || '', market: line.market || 'SG', amount: line.amount || '' });
  const [files, setFiles] = useState([]);
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [removed, setRemoved] = useState([]);
  const existing = (line.receipts || []).filter(r => !removed.includes(r.id));

  async function pick(e) {
    const list = [...(e.target.files || [])];
    e.target.value = '';
    for (const file of list) {
      if (file.size > 8 * 1024 * 1024) { setErr(`${file.name} is over 8 MB. Please use a smaller file.`); continue; }
      try { setFiles(prev => [...prev, { filename: file.name, data_url: null, file }]); } catch (x) { setErr(x.message); }
    }
  }
  async function save() {
    setErr('');
    if (!f.date) return setErr('Please enter the date on the receipt.');
    if (!f.category) return setErr('Please choose a category.');
    if (!f.description.trim()) return setErr('Please say what it was for.');
    if (!(parseFloat(f.amount) > 0)) return setErr('Please enter the amount.');
    setSaving(true);
    try {
      const receipts = [];
      for (const x of files) receipts.push({ filename: x.filename, data_url: await fileToDataUrl(x.file) });
      for (const rid of removed) await claimsApi.removeReceipt(claim.id, line.id, rid);
      const body = { ...f, receipts };
      if (editing) await claimsApi.updateLine(claim.id, line.id, body); else await claimsApi.addLine(claim.id, body);
      onSaved();
    } catch (e) { setErr(e.message); setSaving(false); }
  }
  return (
    <Modal open title={editing ? `EDIT LINE ${line.no}` : 'ADD LINE'} onClose={onClose} width={540}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', gap: 10 }}>
          <Input label="Date on receipt *" type="date" max={localDateStr()} value={f.date} onChange={e => setF({ ...f, date: e.target.value })} />
          <Select label="Category *" value={f.category} onChange={e => setF({ ...f, category: e.target.value })}>
            <option value="">Select</option>{CATS.map(x => <option key={x}>{x}</option>)}
          </Select>
        </div>
        <Input label="What it was for *" value={f.description} maxLength={200} placeholder="e.g. Facebook ads, November" onChange={e => setF({ ...f, description: e.target.value })} />
        <Input label="Supplier / shop (optional)" value={f.supplier} maxLength={120} onChange={e => setF({ ...f, supplier: e.target.value })} />
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end' }}>
          <Select label="Paid in" value={f.market} onChange={e => setF({ ...f, market: e.target.value })} style={{ width: 150 }}>
            <option value="SG">Singapore (SGD)</option><option value="MY">Malaysia (RM)</option>
          </Select>
          <Input label={`Amount (${f.market === 'MY' ? 'RM' : 'SGD'}) *`} type="number" step="0.01" min="0" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} />
        </div>
        {f.market === 'MY' && <div style={hint}>RM is converted to SGD with the exchange rate of the receipt date (from Settings, Exchange rate). The rate used is shown on the line.</div>}
        <div>
          <div style={{ ...label, marginBottom: 6 }}>Receipts (photo or PDF)</div>
          {existing.map(r => (
            <div key={r.id} style={{ fontSize: 12, display: 'flex', gap: 10, alignItems: 'center', padding: '2px 0' }}>
              <button type="button" onClick={() => openAttachment(r.attachment_id)} style={linkBtn}><Paperclip size={11} /> {r.filename}</button>
              <button type="button" onClick={() => setRemoved(x => [...x, r.id])} style={{ ...linkBtn, color: 'rgba(248,113,113,.8)' }}>remove</button>
            </div>
          ))}
          {files.map((x, i) => (
            <div key={i} style={{ fontSize: 12, display: 'flex', gap: 10, alignItems: 'center', padding: '2px 0', color: '#7fc93e' }}>
              ✓ {x.filename}
              <button type="button" onClick={() => setFiles(fs => fs.filter((_, j) => j !== i))} style={{ ...linkBtn, color: 'rgba(248,113,113,.8)' }}>remove</button>
            </div>
          ))}
          <label style={{ display: 'inline-block', marginTop: 6, padding: '7px 12px', border: '1px dashed var(--border)', borderRadius: 8, fontSize: 12, color: 'var(--cream-60)', cursor: 'pointer' }}>
            + Add receipt file
            <input aria-label="Receipt file" type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf" onChange={pick} style={{ display: 'none' }} />
          </label>
          <div style={hint}>On a phone this opens the camera or photo library. Up to 8 MB per file.</div>
        </div>
        {err && <div style={{ color: '#f87171', fontSize: 12 }}>{err}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
          <Btn onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save line'}</Btn>
        </div>
      </div>
    </Modal>
  );
}

function ReimburseModal({ claim, onClose, onSaved }) {
  const now = new Date(Date.now() + 8 * 3600e3).toISOString();
  const [date, setDate] = useState(now.slice(0, 10));
  const [time, setTime] = useState(now.slice(11, 16));
  const [amount, setAmount] = useState(String(claim.total_sgd));
  const [ref, setRef] = useState('');
  const [err, setErr] = useState('');
  const diff = Math.round((parseFloat(amount || 0) - claim.total_sgd) * 100) / 100;
  async function save() {
    try { await claimsApi.reimburse(claim.id, { paid_at: `${date} ${time}`, amount, reference: ref }); onSaved(); }
    catch (e) { setErr(e.message); }
  }
  return (
    <Modal open title="MARK REIMBURSED" onClose={onClose} width={480}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={hint}>Record when the company paid you back. Claim total: SGD {fm(claim.total_sgd)}.</div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Input label="Date" type="date" max={localDateStr()} value={date} onChange={e => setDate(e.target.value)} />
          <Input label="Time" type="time" value={time} onChange={e => setTime(e.target.value)} />
        </div>
        <Input label="Amount reimbursed (SGD)" type="number" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} />
        {Math.abs(diff) > 0.005 && <div style={{ fontSize: 12, color: '#fbbf24' }}>This is SGD {fm(Math.abs(diff))} {diff > 0 ? 'more' : 'less'} than the claim total.</div>}
        <Input label="Bank reference" value={ref} maxLength={200} placeholder="As on the bank statement" onChange={e => setRef(e.target.value)} />
        {err && <div style={{ color: '#f87171', fontSize: 12 }}>{err}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn onClick={save}>Save</Btn></div>
      </div>
    </Modal>
  );
}
