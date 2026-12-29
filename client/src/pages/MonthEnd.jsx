import React, { useState, useEffect, useCallback } from 'react';
import { Download, AlertCircle, CheckCircle, Check } from 'lucide-react';
import { otcmApi, saveBlob } from '../api';
import { Page, Card, Btn } from '../components/ui';

// Month-end files for the accountants (Dec 2026): invoices and credit memos in the
// QuickBooks Online import format OTCM supplied, plus a payment list in our own format.
function prevMonth() {
  const d = new Date();
  d.setDate(1); d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

const th = { padding: '7px 10px', textAlign: 'left', fontSize: 9.5, fontWeight: 700, letterSpacing: .6, color: 'var(--cream-30)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', position: 'sticky', top: 0, background: 'var(--navy)', zIndex: 1 };
const td = { padding: '6px 10px', fontSize: 11.5, color: 'var(--cream)', whiteSpace: 'nowrap', borderBottom: '1px solid rgba(245,242,235,.04)' };

function Preview({ title, sub, file, fileKey, month }) {
  const [busy, setBusy] = useState(false);
  async function dl() {
    setBusy(true);
    try { saveBlob(await otcmApi.csv(fileKey, month)); } catch (e) { alert(e.message); } finally { setBusy(false); }
  }
  return (
    <Card title={title} action={<Btn size="sm" variant="ghost" onClick={dl} disabled={busy || !file.total_rows}><Download size={12}/> Download CSV</Btn>}>
      <div style={{ padding: '10px 16px', fontSize: 12, color: 'var(--cream-60)', lineHeight: 1.5 }}>{sub} <span style={{ color: 'var(--cream-30)' }}>({file.total_rows} row{file.total_rows === 1 ? '' : 's'}{file.total_rows > 10 ? '; scroll to see all' : ''})</span></div>
      {file.total_rows === 0
        ? <div style={{ padding: '4px 16px 16px', fontSize: 12, color: 'var(--cream-30)' }}>Nothing for this month.</div>
        : <div style={{ overflow: 'auto', maxHeight: 360 }}>
            <table style={{ borderCollapse: 'separate', borderSpacing: 0, minWidth: '100%' }}>
              <thead><tr>{file.header.map((h, i) => <th key={i} style={th}>{h}</th>)}</tr></thead>
              <tbody>{file.rows.map((r, ri) => <tr key={ri}>{r.map((c, ci) => <td key={ci} style={td}>{c}</td>)}</tr>)}</tbody>
            </table>
          </div>}
    </Card>
  );
}

const fm = (v) => (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dText = (iso) => { const [y, m, d] = String(iso).slice(0, 10).split('-'); return `${+d} ${MON[+m - 1]} ${y}`; };
const pth = { padding: '8px 12px', textAlign: 'left', fontSize: 9.5, fontWeight: 700, letterSpacing: .6, color: 'var(--cream-30)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' };
const ptd = { padding: '8px 12px', fontSize: 12, color: 'var(--cream)', whiteSpace: 'nowrap', borderBottom: '1px solid rgba(245,242,235,.05)' };

// Monthly Sales Pack: opening unpaid + issued - received = closing unpaid, for one month and one market.
// It is built from the same invoices and payment records as the OTCM files, but counts a statement of
// account once instead of the invoices inside it, and lets you tick each payment once it is on the bank statement.
function Pack({ month, market, setMarket }) {
  const [p, setP] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(() => {
    if (!/^\d{4}-\d{2}$/.test(month)) return;
    setError('');
    otcmApi.pack(month, market).then(setP).catch(e => { setP(null); setError(e.message); });
  }, [month, market]);
  useEffect(() => { load(); }, [load]);

  async function tick(r) {
    if (!r.ids.length) return;
    setP(cur => ({ ...cur, received: cur.received.map(x => x === r ? { ...x, ticked: !r.ticked } : x) }));   // instant, then confirm with the server
    try { await otcmApi.tick(r.ids, !r.ticked); load(); } catch (e) { alert(e.message); load(); }
  }
  async function exportFile(fmt) {
    setBusy(fmt);
    try { saveBlob(await otcmApi.packFile(fmt, month, market)); } catch (e) { alert(e.message); } finally { setBusy(''); }
  }
  const c = p?.currency || 'SGD';
  const big = (label, val, sub, color, hl) => (
    <div style={{ flex: 1, minWidth: 150, padding: '14px 16px', background: hl ? 'rgba(243,111,74,.1)' : 'var(--navy)', border: `1px solid ${hl ? 'var(--orange)' : 'var(--border)'}`, borderRadius: 10 }}>
      <div style={{ fontSize: 10, letterSpacing: .8, color: 'var(--cream-30)', fontWeight: 700, textTransform: 'uppercase' }}>{label}</div>
      <div style={{ fontFamily: "'Bebas Neue',sans-serif", fontSize: 28, color: color || 'var(--cream)', marginTop: 4 }}>{val}</div>
      <div style={{ fontSize: 11, color: 'var(--cream-60)' }}>{sub}</div>
    </div>
  );
  const op = (t) => <div style={{ alignSelf: 'center', fontFamily: "'Bebas Neue',sans-serif", fontSize: 26, color: 'var(--cream-30)' }}>{t}</div>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        {['SG', 'MY'].map(m => (
          <button key={m} onClick={() => setMarket(m)} style={{ padding: '5px 14px', borderRadius: 20, border: '1px solid var(--border)', cursor: 'pointer', fontSize: 11, fontWeight: 700,
            background: market === m ? 'var(--cream)' : 'transparent', color: market === m ? 'var(--navy)' : 'var(--cream-60)' }}>{m === 'SG' ? 'SG (SGD)' : 'MY (MYR)'}</button>
        ))}
        <div style={{ flex: 1 }} />
        <Btn variant="ghost" onClick={() => exportFile('xlsx')} disabled={!p || !!busy}><Download size={14}/> {busy === 'xlsx' ? 'Preparing…' : 'Export Excel'}</Btn>
        <Btn onClick={() => exportFile('pdf')} disabled={!p || !!busy}><Download size={14}/> {busy === 'pdf' ? 'Preparing…' : 'Export PDF'}</Btn>
      </div>
      <div style={{ fontSize: 12, color: 'var(--cream-60)', lineHeight: 1.6 }}>
        One market, one month: what was billed, what was paid and what is still owed. This is your own month-end check; the files for OTCM are on the other tab.
      </div>
      {error && <div style={{ color: '#f87171', fontSize: 12 }}>{error}</div>}
      {!p && !error && <div style={{ padding: 30, textAlign: 'center', color: 'var(--cream-30)', fontSize: 12 }}>Loading…</div>}
      {p && <>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {big('Opening unpaid', fm(p.opening), 'owed at the start of the month')}
          {op('+')}
          {big('Issued in the month', fm(p.issued_total), 'invoices + SOAs (section A)')}
          {op('−')}
          {big('Received in the month', fm(p.received_total), 'payments logged (section B)', '#7fc93e')}
          {op('=')}
          {big('Closing unpaid', fm(p.closing), 'owed at month end (section C)', undefined, true)}
        </div>
        {p.ties
          ? <div style={{ color: '#7fc93e', fontWeight: 600, fontSize: 12.5, display: 'flex', gap: 6 }}><CheckCircle size={14} style={{ marginTop: 1 }}/> Ties out: closing unpaid {fm(p.closing)} = total of the outstanding list in section C</div>
          : <div style={{ color: '#f87171', fontWeight: 600, fontSize: 12.5, display: 'flex', gap: 6 }}><AlertCircle size={14} style={{ marginTop: 1 }}/> Does not tie: opening + issued − received = {fm(p.calc_closing)}, but the outstanding list adds up to {fm(p.outstanding_total)}.</div>}

        <Card title="A · ISSUED IN THE MONTH">
          <div style={{ overflow: 'auto', maxHeight: 360 }}><table style={{ borderCollapse: 'separate', borderSpacing: 0, minWidth: '100%' }}>
            <thead><tr>{['Doc #', 'Type', 'Date', 'Partner'].map(h => <th key={h} style={pth}>{h.toUpperCase()}</th>)}<th style={{ ...pth, textAlign: 'right' }}>TOTAL ({c})</th></tr></thead>
            <tbody>{p.issued.map((r, i) => <tr key={i}><td style={{ ...ptd, fontFamily: 'monospace' }}>{r.doc}</td><td style={{ ...ptd, color: 'var(--orange)', fontWeight: 600 }}>{r.type}</td><td style={ptd}>{dText(r.date)}</td><td style={ptd}>{r.partner}</td><td style={{ ...ptd, textAlign: 'right', fontWeight: 700 }}>{fm(r.total)}</td></tr>)}</tbody>
          </table>{p.issued.length === 0 && <div style={{ padding: 16, fontSize: 12, color: 'var(--cream-30)' }}>Nothing issued this month.</div>}</div>
          <div style={{ padding: '10px 16px', fontWeight: 700, fontSize: 13, display: 'flex', justifyContent: 'space-between' }}><span>Total issued</span><span>{fm(p.issued_total)}</span></div>
        </Card>

        <Card title="B · PAYMENTS RECEIVED IN THE MONTH">
          <div style={{ padding: '8px 16px 0', fontSize: 11.5, color: 'var(--cream-60)' }}>Tick each one once you have seen it on the bank statement.</div>
          <div style={{ overflow: 'auto', maxHeight: 360 }}><table style={{ borderCollapse: 'separate', borderSpacing: 0, minWidth: '100%' }}>
            <thead><tr>{['Date', 'Partner', 'Method', 'Reference', 'Applied to'].map(h => <th key={h} style={pth}>{h.toUpperCase()}</th>)}<th style={{ ...pth, textAlign: 'right' }}>AMOUNT</th><th style={{ ...pth, textAlign: 'center' }}>BANK ✓</th></tr></thead>
            <tbody>{p.received.map((r, i) => (
              <tr key={i}>
                <td style={ptd}>{dText(r.date)} <span style={{ color: 'var(--cream-30)' }}>{String(r.date).slice(11, 16)}</span></td><td style={ptd}>{r.partner}</td><td style={ptd}>{r.method}</td>
                <td style={{ ...ptd, fontFamily: 'monospace' }}>{r.reference}</td><td style={{ ...ptd, fontFamily: 'monospace' }}>{r.applied}</td>
                <td style={{ ...ptd, textAlign: 'right', fontWeight: 700 }}>{fm(r.amount)}</td>
                <td style={{ ...ptd, textAlign: 'center' }}>
                  {r.ticked === null ? <span style={{ color: 'var(--cream-30)' }} title="Marked Paid before payment records existed">—</span>
                    : <span role="checkbox" aria-checked={r.ticked} onClick={() => tick(r)} style={{ display: 'inline-flex', width: 18, height: 18, borderRadius: 4, cursor: 'pointer', alignItems: 'center', justifyContent: 'center',
                        background: r.ticked ? '#7fc93e' : 'transparent', border: `2px solid ${r.ticked ? '#7fc93e' : '#5b6a88'}`, boxSizing: 'border-box', color: '#0b1524' }}>{r.ticked && <Check size={12} strokeWidth={4}/>}</span>}
                </td>
              </tr>))}</tbody>
          </table>{p.received.length === 0 && <div style={{ padding: 16, fontSize: 12, color: 'var(--cream-30)' }}>No payments recorded this month.</div>}</div>
          <div style={{ padding: '10px 16px', fontSize: 13, display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <b>Total received {fm(p.received_total)}</b>
            <span style={{ color: 'var(--cream-60)' }}>Matched to bank {fm(p.matched)} · <span style={{ color: p.unmatched > 0.004 ? '#fbbf24' : '#7fc93e', fontWeight: 600 }}>not yet matched {fm(p.unmatched)}</span></span>
          </div>
        </Card>

        <Card title="C · STILL OUTSTANDING AT MONTH END">
          <div style={{ overflow: 'auto', maxHeight: 360 }}><table style={{ borderCollapse: 'separate', borderSpacing: 0, minWidth: '100%' }}>
            <thead><tr>{['Doc #', 'Partner', 'Due'].map(h => <th key={h} style={pth}>{h.toUpperCase()}</th>)}{['Total', 'Paid', 'Balance'].map(h => <th key={h} style={{ ...pth, textAlign: 'right' }}>{h.toUpperCase()}</th>)}<th style={pth}>STATUS</th></tr></thead>
            <tbody>{p.open.map((o, i) => <tr key={i}><td style={{ ...ptd, fontFamily: 'monospace' }}>{o.doc}</td><td style={ptd}>{o.partner}</td><td style={ptd}>{dText(o.due)}</td>
              <td style={{ ...ptd, textAlign: 'right' }}>{fm(o.total)}</td><td style={{ ...ptd, textAlign: 'right' }}>{fm(o.paid)}</td><td style={{ ...ptd, textAlign: 'right', fontWeight: 700 }}>{fm(o.balance)}</td>
              <td style={{ ...ptd, fontWeight: 600, color: o.status === 'Overdue' ? '#f87171' : '#fbbf24' }}>{o.status}</td></tr>)}</tbody>
          </table>{p.open.length === 0 && <div style={{ padding: 16, fontSize: 12, color: 'var(--cream-30)' }}>Nothing outstanding.</div>}</div>
          <div style={{ padding: '10px 16px', fontWeight: 700, fontSize: 13, display: 'flex', justifyContent: 'space-between' }}><span>Total outstanding</span><span>{fm(p.outstanding_total)}</span></div>
        </Card>
        <div style={{ color: 'var(--cream-30)', fontSize: 11.5, lineHeight: 1.5 }}>
          Invoices that belong to a statement of account (SOA) are counted once, under the SOA. Credits on a statement reduce its total. "Status" compares the due date with today, not with month end.
        </div>
      </>}
    </div>
  );
}

export default function MonthEnd() {
  const [month, setMonth] = useState(prevMonth());
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState('files');
  const [market, setMarket] = useState('SG');

  const load = useCallback(() => {
    if (!/^\d{4}-\d{2}$/.test(month)) return;
    setData(null); setError('');
    otcmApi.preview(month).then(setData).catch(e => setError(e.message));
  }, [month]);
  useEffect(() => { load(); }, [load]);

  async function downloadZip() {
    setBusy(true);
    try {
      saveBlob(await otcmApi.zip(month));
      // Only now that the file has reached the browser does the reminder for that month clear (for everyone).
      try { await otcmApi.reminderConfirm(month); window.dispatchEvent(new Event('pawvy:monthend-updated')); } catch { /* reminder is best-effort */ }
    } catch (e) { alert(e.message); } finally { setBusy(false); }
  }

  const tile = (label, val, color) => (
    <div style={{ padding: '10px 14px', background: 'var(--navy)', border: '1px solid var(--border)', borderRadius: 8 }}>
      <div style={{ fontSize: 10, letterSpacing: .8, color: 'var(--cream-30)', fontWeight: 700, textTransform: 'uppercase' }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: color || 'var(--cream)', marginTop: 2 }}>{val}</div>
    </div>
  );

  return (
    <Page title="MONTH-END FILES" subtitle="Invoices, credit memos and payments for the accountants (OTCM), one month at a time"
      action={tab === 'files' ? <Btn onClick={downloadZip} disabled={busy || !data}><Download size={14}/> {busy ? 'Preparing…' : 'Download all (zip)'}</Btn> : null}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--cream-60)', letterSpacing: .5, textTransform: 'uppercase' }}>Month</span>
            <input type="month" value={month} onChange={e => setMonth(e.target.value)}
              style={{ background: 'var(--navy-light)', border: '1px solid var(--border)', borderRadius: 7, padding: '8px 12px', color: 'var(--cream)', fontSize: 13 }} />
          </label>
          {tab === 'files' && data && <>
            {tile('Invoices', data.counts.invoices)}
            {tile('Credit memos', data.counts.creditMemos)}
            {tile('Payments', data.counts.payments)}
            {tile('Problems', data.problems.length, data.problems.length ? '#f87171' : '#7fc93e')}
          </>}
        </div>

        <div style={{ display: 'flex', gap: 6 }}>
          {[['files', 'Files for OTCM'], ['pack', 'Monthly Sales Pack (your own check)']].map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)} style={{ padding: '7px 16px', borderRadius: 20, border: '1px solid var(--border)', cursor: 'pointer', fontSize: 12, fontWeight: 700,
              background: tab === k ? 'var(--cream)' : 'transparent', color: tab === k ? 'var(--navy)' : 'var(--cream-60)' }}>{l}</button>
          ))}
        </div>
        {tab === 'pack' && <Pack month={month} market={market} setMarket={setMarket} />}

        {tab === 'files' && error && <div style={{ color: '#f87171', fontSize: 12 }}>{error}</div>}
        {tab === 'files' && !data && !error && <div style={{ padding: 30, textAlign: 'center', color: 'var(--cream-30)', fontSize: 12 }}>Loading…</div>}

        {tab === 'files' && data && (data.problems.length > 0
          ? <Card title="CHECK BEFORE SENDING">
              <div style={{ padding: '10px 16px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {data.problems.map((p, i) => <div key={i} style={{ fontSize: 12, color: '#f87171', display: 'flex', gap: 6 }}><AlertCircle size={13} style={{ flex: 'none', marginTop: 1 }}/> {p}</div>)}
              </div>
            </Card>
          : <div style={{ fontSize: 12, color: '#7fc93e', display: 'flex', gap: 6, alignItems: 'center' }}><CheckCircle size={13}/> Every invoice's lines add up to its total.</div>)}

        {tab === 'files' && <Card>
          <div style={{ padding: '12px 16px', fontSize: 12, color: 'var(--cream-60)', lineHeight: 1.7 }}>
            <b style={{ color: 'var(--cream)' }}>How the files follow OTCM's answers</b><br/>
            · One item per brand, such as "Better Bone Sales", with the product in the description. Shipping and discounts are their own lines.<br/>
            · Tax code "No Tax", tax amount 0.00. Dates are d/m/yyyy. Malaysia invoices carry MYR in the Currency column.<br/>
            · Invoice number, customer, dates and currency are repeated on every line of an invoice, as OTCM asked. Payment Date and Payment Method stay empty there; payments are in file 3.<br/>
            · Statements of account (SOA) are not sales of their own, so the invoice file lists the invoices inside them. Credits on an SOA (the rebate credit note and one-off credits) become credit memos, each tied to one invoice in that SOA, and an SOA payment is recorded per invoice, net of those credits.<br/>
            · The invoice list is by invoice date; the payment list is by payment date. Item names used (Brand Sales, Shipping, Discount, Credit Note) must exist in QuickBooks.
          </div>
        </Card>}

        {tab === 'files' && data && <>
          <Preview title="1 · INVOICES" sub="One row per invoice line, in OTCM's QuickBooks invoice template." file={data.files.invoices} fileKey="invoices" month={month}/>
          <Preview title="2 · CREDIT MEMOS" sub="Credits on SOAs issued this month, each naming its original invoice, as OTCM's credit memo template requires." file={data.files.creditMemos} fileKey="credit-memos" month={month}/>
          <Preview title="3 · PAYMENTS" sub="Payments recorded with the Paid button, by payment date. One row per invoice; one transfer paying several invoices repeats the date, time and reference." file={data.files.payments} fileKey="payments" month={month}/>
        </>}
      </div>
    </Page>
  );
}
