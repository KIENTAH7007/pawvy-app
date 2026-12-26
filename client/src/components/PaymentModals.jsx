import React, { useState, useEffect } from 'react';
import { invoicesApi, openAttachment, fileToDataUrl } from '../api';
import { Btn, Input, Modal } from './ui';
import { money } from '../utils/pawvyPdf';
import { localDateStr } from '../utils/dates';

export const PAY_METHODS = ['PayNow', 'Bank transfer', 'Cash', 'Cheque', 'Card', 'Stripe'];

// 'YYYY-MM-DD HH:MM:SS' -> 'D/M/YYYY HH:MM:SS'
export function fmtPaidAt(at) {
  if (!at) return '';
  const [d, t] = String(at).split(' ');
  const [y, m, day] = d.split('-');
  return `${+day}/${+m}/${y}${t ? ' ' + t : ''}`;
}
export function fmtPaidAtShort(at) {
  const s = fmtPaidAt(at);
  return s.length > 16 ? s.slice(0, 16) : s;   // drop the seconds in tight list cells
}

// recorded_at is stored in UTC ('YYYY-MM-DD HH:MM:SS'); show it as Singapore time (UTC+8)
function utcToSgt(v) {
  if (!v) return '';
  const d = new Date(String(v).replace(' ', 'T').replace(/Z?$/, 'Z'));
  if (isNaN(d)) return '';
  const x = new Date(d.getTime() + 8 * 3600 * 1000).toISOString();
  return x.slice(0, 10) + ' ' + x.slice(11, 19);
}
const nowTime = () => {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
};
const label = { fontSize: 11, fontWeight: 600, color: 'var(--cream-60)', letterSpacing: .5, textTransform: 'uppercase' };
const hint = { fontSize: 11, color: 'var(--cream-30)', marginTop: 4 };

// ── Record payment ──────────────────────────────────────────────
// Opens when Paid is clicked on an invoice or SOA. Always the full amount.
export function RecordPaymentModal({ open, doc, onClose, onSaved }) {
  const [date, setDate] = useState(localDateStr());
  const [time, setTime] = useState(nowTime());
  const [method, setMethod] = useState('');
  const [reference, setReference] = useState('');
  const [seenInBank, setSeenInBank] = useState(true);   // ticked by default: counts as matched in the Monthly Sales Pack
  const [note, setNote] = useState('');
  const [proof, setProof] = useState(null);
  const [others, setOthers] = useState([]);
  const [ticked, setTicked] = useState(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !doc) return;
    setDate(localDateStr()); setTime(nowTime()); setMethod(''); setReference(''); setNote('');
    setProof(null); setTicked(new Set()); setError(''); setSaving(false); setOthers([]);
    invoicesApi.list({ partner_id: doc.partner_id, status: 'Unpaid' }).then(rows => {
      setOthers((rows || []).filter(r => r.id !== doc.id && r.type !== 'Delivery Order' && !r.included_in_soa_id && r.currency === doc.currency));
    }).catch(() => {});
  }, [open, doc]);

  if (!open || !doc) return null;
  const cur = doc.currency || 'SGD';
  const total = (doc.total || 0) + others.filter(o => ticked.has(o.id)).reduce((s, o) => s + (o.total || 0), 0);

  async function pickProof(e) {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    if (f.size > 8 * 1024 * 1024) { setError('That file is over 8 MB. Please choose a smaller one.'); return; }
    try { setProof({ filename: f.name, data_url: await fileToDataUrl(f) }); setError(''); }
    catch (err) { setError(err.message); }
  }

  async function save() {
    if (!method) { setError('Please choose a payment method.'); return; }
    if (!date) { setError('Please enter the payment date.'); return; }
    const hms = (time || '00:00').length === 5 ? `${time}:00` : time;
    setSaving(true); setError('');
    try {
      await invoicesApi.recordPayment(doc.id, {
        paid_at: `${date} ${hms}`, method, reference, note,
        proof: proof ? { data_url: proof.data_url, filename: proof.filename } : undefined,
        also_invoice_ids: [...ticked],
        bank_ticked: seenInBank,
      });
      onSaved && onSaved();
    } catch (e) { setError(e.message || 'Could not record the payment.'); setSaving(false); }
  }

  return (
    <Modal open={open} title="RECORD PAYMENT" onClose={onClose} width={560}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', gap: 10 }}>
          <div style={{ flex: 1.3, padding: '10px 12px', background: 'var(--navy-light)', border: '1px solid var(--border)', borderRadius: 8 }}>
            <div style={label}>Paying</div>
            <div style={{ fontFamily: 'monospace', fontSize: 12, color: 'var(--cream)', marginTop: 4 }}>{doc.invoice_number}</div>
            <div style={{ fontSize: 12, color: 'var(--cream-60)' }}>{doc.partner_name}</div>
          </div>
          <div style={{ flex: 1, padding: '10px 12px', background: 'var(--navy-light)', border: '1px solid var(--orange)', borderRadius: 8 }}>
            <div style={{ ...label, color: 'var(--orange)' }}>{ticked.size ? 'Total (full)' : 'Amount (full)'}</div>
            <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--cream)', marginTop: 4 }}>{money(total, cur)}</div>
          </div>
        </div>

        <div>
          <div style={{ ...label, marginBottom: 5 }}>Payment date and time</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Input type="date" value={date} max={localDateStr()} onChange={e => setDate(e.target.value)} />
            <Input type="time" step="1" value={time} onChange={e => setTime(e.target.value)} />
          </div>
          <div style={hint}>Fills in with the current time. Use the date and time on the bank statement if you are recording later. Seconds are optional.</div>
        </div>

        <div>
          <div style={{ ...label, marginBottom: 6 }}>Method</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {PAY_METHODS.map(m => (
              <button key={m} type="button" onClick={() => setMethod(m)} style={{
                padding: '7px 14px', borderRadius: 18, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                background: method === m ? 'var(--orange)' : 'var(--navy-light)',
                color: method === m ? '#fff' : 'var(--cream)',
                border: `1px solid ${method === m ? 'var(--orange)' : 'var(--border)'}` }}>{m}</button>
            ))}
          </div>
        </div>

        <div>
          <Input label="Reference (free text)" value={reference} maxLength={200} placeholder="e.g. INV20261203-001 or PN-88213"
            onChange={e => setReference(e.target.value)} />
          <div style={hint}>Copy what the customer typed on the transfer, as it shows on the bank statement. It does not have to match the invoice number.</div>
        </div>

        <label style={{ display: 'flex', alignItems: 'flex-start', gap: 9, cursor: 'pointer' }}>
          <input type="checkbox" checked={seenInBank} onChange={e => setSeenInBank(e.target.checked)} style={{ accentColor: '#7fc93e', marginTop: 3 }} />
          <span>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--cream)' }}>Seen in bank statement</span><br />
            <span style={{ fontSize: 11, color: 'var(--cream-60)' }}>Ticks this payment as matched in the Monthly Sales Pack. Untick it if you are recording before you have checked the bank.</span>
          </span>
        </label>

        {others.length > 0 && (
          <div style={{ padding: '10px 12px', border: '1px dashed var(--border)', borderRadius: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--cream)', marginBottom: 6 }}>Same transfer also pays other invoices? <span style={{ fontWeight: 400, color: 'var(--cream-60)' }}>({doc.partner_name})</span></div>
            {others.map(o => (
              <label key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--cream-60)', padding: '3px 0', cursor: 'pointer' }}>
                <input type="checkbox" checked={ticked.has(o.id)} onChange={() => setTicked(prev => { const n = new Set(prev); n.has(o.id) ? n.delete(o.id) : n.add(o.id); return n; })} />
                <span style={{ fontFamily: 'monospace' }}>{o.invoice_number}</span>
                <span style={{ marginLeft: 'auto' }}>{money(o.total, o.currency)}</span>
              </label>
            ))}
            <div style={hint}>Ticked invoices are marked Paid together, each with its own line and the same date, time and reference.</div>
          </div>
        )}

        <div style={{ display: 'flex', gap: 10 }}>
          <Input label="Note (optional)" value={note} maxLength={500} onChange={e => setNote(e.target.value)} style={{ flex: 1 }} />
          <label style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span style={label}>Proof (optional)</span>
            <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={pickProof}
              style={{ fontSize: 11, color: 'var(--cream-60)', padding: '7px 0' }} />
            {proof && <span style={{ fontSize: 11, color: '#7fc93e' }}>✓ {proof.filename}</span>}
          </label>
        </div>

        {error && <div style={{ color: '#f87171', fontSize: 12 }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
          <Btn onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Record payment'}</Btn>
        </div>
      </div>
    </Modal>
  );
}

// ── Payment details (click a Paid status) ───────────────────────
export function PaymentInfoModal({ open, doc, onClose, onChanged }) {
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open || !doc) return;
    setRows(null);
    invoicesApi.payments(doc.id).then(setRows).catch(() => setRows([]));
  }, [open, doc]);
  if (!open || !doc) return null;

  const live = (rows || []).filter(r => !r.voided);
  const voided = (rows || []).filter(r => r.voided);

  async function markUnpaid() {
    if (!window.confirm('Mark this as unpaid? The payment record is kept as a voided entry.')) return;
    setBusy(true);
    try { await invoicesApi.markUnpaid(doc.id); onChanged && onChanged(); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} title="PAYMENT DETAILS" onClose={onClose} width={560}>
      <div style={{ fontFamily: 'monospace', fontSize: 12, color: 'var(--cream)' }}>{doc.invoice_number} <span style={{ fontFamily: 'inherit', color: 'var(--cream-60)' }}>· {doc.partner_name}</span></div>
      {rows === null && <div style={{ padding: 20, textAlign: 'center', color: 'var(--cream-30)', fontSize: 12 }}>Loading…</div>}
      {rows !== null && live.length === 0 && (
        <div style={{ padding: '14px 0', fontSize: 12, color: 'var(--cream-60)' }}>
          Marked paid{doc.paid_date ? ` on ${fmtPaidAt(doc.paid_date)}` : ''}. This was recorded before payment details were added, so there is no method or reference.
        </div>
      )}
      {live.map(r => (
        <div key={r.id} style={{ marginTop: 12, padding: '10px 12px', background: 'var(--navy-light)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12, color: 'var(--cream)', lineHeight: 1.7 }}>
          <div><b>{money(r.amount, r.currency)}</b> · {r.method} · {fmtPaidAt(r.paid_at)}</div>
          {doc.type === 'SOA' && <div style={{ color: 'var(--cream-60)' }}>For invoice <span style={{ fontFamily: 'monospace' }}>{r.invoice_number}</span></div>}
          {r.reference && <div style={{ color: 'var(--cream-60)' }}>Reference: <span style={{ fontFamily: 'monospace' }}>{r.reference}</span></div>}
          {r.note && <div style={{ color: 'var(--cream-60)' }}>Note: {r.note}</div>}
          {r.proof_attachment_id && <div><button onClick={() => openAttachment(r.proof_attachment_id)} style={{ background: 'none', border: 'none', color: 'var(--orange)', cursor: 'pointer', padding: 0, fontSize: 12 }}>View proof ({r.proof_filename})</button></div>}
          <div style={{ color: 'var(--cream-30)', fontSize: 11 }}>Recorded {fmtPaidAt(utcToSgt(r.recorded_at))} (Singapore time)</div>
        </div>
      ))}
      {voided.length > 0 && (
        <div style={{ marginTop: 12, fontSize: 11, color: 'var(--cream-30)' }}>
          Voided earlier: {voided.map(r => `${money(r.amount, r.currency)} ${r.method} ${fmtPaidAt(r.paid_at)}`).join('; ')}
        </div>
      )}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 16 }}>
        <Btn variant="ghost" onClick={onClose}>Close</Btn>
        <Btn variant="danger" onClick={markUnpaid} disabled={busy}>Mark as unpaid</Btn>
      </div>
    </Modal>
  );
}

// Small "PayNow · 16/12/2026 10:47" line under a Paid badge
export function PaidSubline({ doc }) {
  if (doc.status !== 'Paid' || !doc.pay_method) return null;
  return <div style={{ fontSize: 10, color: 'var(--cream-30)', marginTop: 2, whiteSpace: 'nowrap' }}>{doc.pay_method} · {fmtPaidAtShort(doc.pay_at)}</div>;
}
