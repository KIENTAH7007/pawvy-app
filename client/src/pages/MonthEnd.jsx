import React, { useState, useEffect, useCallback } from 'react';
import { Download, AlertCircle, CheckCircle } from 'lucide-react';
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

export default function MonthEnd() {
  const [month, setMonth] = useState(prevMonth());
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!/^\d{4}-\d{2}$/.test(month)) return;
    setData(null); setError('');
    otcmApi.preview(month).then(setData).catch(e => setError(e.message));
  }, [month]);
  useEffect(() => { load(); }, [load]);

  async function downloadZip() {
    setBusy(true);
    try { saveBlob(await otcmApi.zip(month)); } catch (e) { alert(e.message); } finally { setBusy(false); }
  }

  const tile = (label, val, color) => (
    <div style={{ padding: '10px 14px', background: 'var(--navy)', border: '1px solid var(--border)', borderRadius: 8 }}>
      <div style={{ fontSize: 10, letterSpacing: .8, color: 'var(--cream-30)', fontWeight: 700, textTransform: 'uppercase' }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: color || 'var(--cream)', marginTop: 2 }}>{val}</div>
    </div>
  );

  return (
    <Page title="MONTH-END FILES" subtitle="Invoices, credit memos and payments for the accountants (OTCM), one month at a time"
      action={<Btn onClick={downloadZip} disabled={busy || !data}><Download size={14}/> {busy ? 'Preparing…' : 'Download all (zip)'}</Btn>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--cream-60)', letterSpacing: .5, textTransform: 'uppercase' }}>Month</span>
            <input type="month" value={month} onChange={e => setMonth(e.target.value)}
              style={{ background: 'var(--navy-light)', border: '1px solid var(--border)', borderRadius: 7, padding: '8px 12px', color: 'var(--cream)', fontSize: 13 }} />
          </label>
          {data && <>
            {tile('Invoices', data.counts.invoices)}
            {tile('Credit memos', data.counts.creditMemos)}
            {tile('Payments', data.counts.payments)}
            {tile('Problems', data.problems.length, data.problems.length ? '#f87171' : '#7fc93e')}
          </>}
        </div>

        {error && <div style={{ color: '#f87171', fontSize: 12 }}>{error}</div>}
        {!data && !error && <div style={{ padding: 30, textAlign: 'center', color: 'var(--cream-30)', fontSize: 12 }}>Loading…</div>}

        {data && (data.problems.length > 0
          ? <Card title="CHECK BEFORE SENDING">
              <div style={{ padding: '10px 16px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {data.problems.map((p, i) => <div key={i} style={{ fontSize: 12, color: '#f87171', display: 'flex', gap: 6 }}><AlertCircle size={13} style={{ flex: 'none', marginTop: 1 }}/> {p}</div>)}
              </div>
            </Card>
          : <div style={{ fontSize: 12, color: '#7fc93e', display: 'flex', gap: 6, alignItems: 'center' }}><CheckCircle size={13}/> Every invoice's lines add up to its total.</div>)}

        <Card>
          <div style={{ padding: '12px 16px', fontSize: 12, color: 'var(--cream-60)', lineHeight: 1.7 }}>
            <b style={{ color: 'var(--cream)' }}>How the files follow OTCM's answers</b><br/>
            · One item per brand, such as "Better Bone Sales", with the product in the description. Shipping and discounts are their own lines.<br/>
            · Tax code "No Tax", tax amount 0.00. Dates are d/m/yyyy. Malaysia invoices carry MYR in the Currency column.<br/>
            · Invoice details appear on an invoice's first row only, as in OTCM's template. Payment Date and Payment Method stay empty there; payments are in file 3.<br/>
            · Statements of account (SOA) are not sales of their own, so the invoice file lists the invoices inside them. Credits on an SOA (the rebate credit note and one-off credits) become credit memos, each tied to one invoice in that SOA, and an SOA payment is recorded per invoice, net of those credits.<br/>
            · The invoice list is by invoice date; the payment list is by payment date. Item names used (Brand Sales, Shipping, Discount, Credit Note) must exist in QuickBooks.
          </div>
        </Card>

        {data && <>
          <Preview title="1 · INVOICES" sub="One row per invoice line, in OTCM's QuickBooks invoice template." file={data.files.invoices} fileKey="invoices" month={month}/>
          <Preview title="2 · CREDIT MEMOS" sub="Credits on SOAs issued this month, each naming its original invoice, as OTCM's credit memo template requires." file={data.files.creditMemos} fileKey="credit-memos" month={month}/>
          <Preview title="3 · PAYMENTS" sub="Payments recorded with the Paid button, by payment date. One row per invoice; one transfer paying several invoices repeats the date, time and reference." file={data.files.payments} fileKey="payments" month={month}/>
        </>}
      </div>
    </Page>
  );
}
