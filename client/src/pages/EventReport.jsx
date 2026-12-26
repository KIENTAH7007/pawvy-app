import React, { useState, useEffect, useCallback } from 'react';
import { Download, AlertCircle, CheckCircle, Search } from 'lucide-react';
import { ledgerApi, saveBlob } from '../api';
import { Page, Card, Btn, Input, Select } from '../components/ui';

// Event sales report for the accountants (OTCM), Dec 2026.
// Event takings go to KT's own account first. The report shows the sales, how they were
// collected, the event costs (and who paid each), the transfer that should be made to the
// company and the transfer that was made, with the sales ledger lines as an appendix.
const ENTITIES = ['Pawvy SEA Pte Ltd', 'Pawvy Limited Partnership'];
const fm = (v) => (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dText = (iso) => { if (!iso) return ''; const [y, m, d] = String(iso).slice(0, 10).split('-'); return `${+d} ${MON[+m - 1]} ${y}`; };

const row = { display: 'flex', justifyContent: 'space-between', gap: 12, padding: '7px 0', borderBottom: '1px solid rgba(245,242,235,.07)', fontSize: 13 };
const sect = { fontSize: 10.5, fontWeight: 700, letterSpacing: 1, color: 'var(--cream-30)', margin: '18px 0 4px' };

export default function EventReport() {
  const [events, setEvents] = useState([]);
  const [pick, setPick] = useState('');                // "name|market"
  const [entity, setEntity] = useState(() => { try { const v = localStorage.getItem('pawvy_report_entity'); return ENTITIES.includes(v) ? v : ENTITIES[1]; } catch { return ENTITIES[1]; } });
  const [inc, setInc] = useState({ products: false, ledger: true });
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tf, setTf] = useState({ amount: '', date: '', reference: '' });
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState('');
  const [savedMsg, setSavedMsg] = useState('');
  const thisYear = String(new Date().getFullYear());
  const [year, setYear] = useState(thisYear);          // 'all' or a year; old events stay, they are only filtered out of view
  const [q, setQ] = useState('');
  const [statusF, setStatusF] = useState('all');

  const loadEvents = useCallback(() => ledgerApi.events().then(list => {
    setEvents(list);
    if (list.length) setPick(p => p || `${list[0].event_name}|${list[0].market}`);
  }).catch(e => setError(e.message)), []);
  useEffect(() => { loadEvents(); }, [loadEvents]);

  const years = [...new Set(events.map(e => String(e.date_to || e.date_from).slice(0, 4)))].sort().reverse();
  if (!years.includes(thisYear)) years.unshift(thisYear);
  const shown = events.filter(e =>
    (year === 'all' || String(e.date_to || e.date_from).slice(0, 4) === year)
    && (statusF === 'all' || e.status === statusF)
    && (!q.trim() || e.event_name.toLowerCase().includes(q.trim().toLowerCase())));
  const STATUS = {
    pending: { text: 'Transfer pending', color: '#fbbf24' },
    transferred: { text: 'Transferred', color: '#7fc93e' },
    check: { text: 'Check difference', color: '#f87171' },
  };
  useEffect(() => { try { localStorage.setItem('pawvy_report_entity', entity); } catch { /* storage unavailable */ } }, [entity]);

  const query = useCallback((extra = {}) => {
    const [name, market] = pick.split('|');
    return { event: name, market, entity, products: inc.products ? '1' : '0', ledger: inc.ledger ? '1' : '0', ...extra };
  }, [pick, entity, inc]);

  const load = useCallback(() => {
    if (!pick) { setData(null); return; }
    setError('');
    ledgerApi.eventReport(query()).then(d => {
      setData(d);
      setTf({ amount: d.transfer.amount === null || d.transfer.amount === undefined ? '' : String(d.transfer.amount), date: d.transfer.date || '', reference: d.transfer.reference || '' });
    }).catch(e => { setData(null); setError(e.message); });
  }, [pick, query]);
  useEffect(() => { load(); }, [pick]); // eslint-disable-line react-hooks/exhaustive-deps

  async function saveTransfer() {
    setSaving(true); setError(''); setSavedMsg('');
    try {
      await ledgerApi.setTransfer({ event_name: data.event, transfer_date: tf.date, amount: tf.amount, reference: tf.reference });
      setSavedMsg('Transfer saved.');
      load(); loadEvents();
    } catch (e) { setError(e.message); } finally { setSaving(false); }
  }
  async function exportFile(format) {
    setBusy(format);
    try { saveBlob(await ledgerApi.eventReportFile(query({ format }))); } catch (e) { alert(e.message); } finally { setBusy(''); }
  }

  const check = (on, label, hint, onClick) => (
    <label onClick={onClick} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: onClick ? 'pointer' : 'default', opacity: onClick ? 1 : .8 }}>
      <input type="checkbox" readOnly checked={on} style={{ accentColor: '#7fc93e', marginTop: 3 }} />
      <span><span style={{ fontSize: 13, fontWeight: 600, color: 'var(--cream)' }}>{label}</span><br /><span style={{ fontSize: 11, color: 'var(--cream-30)' }}>{hint}</span></span>
    </label>
  );

  const c = data?.currency || 'SGD';
  const hasTransfer = data && data.transfer.amount !== null && data.transfer.amount !== undefined;

  return (
    <Page title="EVENT SALES REPORT" subtitle="Pick the event, check the numbers, export the report for OTCM">
      {events.length === 0 && !error && (
        <Card><div style={{ padding: 20, fontSize: 13, color: 'var(--cream-60)', lineHeight: 1.6 }}>
          No events yet. Record sales on the Event Sale screen with an event name (for example "Pet Expo 2026"), and add the event's costs under Operating Costs with the same name. Then the event appears here.
        </div></Card>
      )}
      {error && <div style={{ color: '#f87171', fontSize: 12, display: 'flex', gap: 6 }}><AlertCircle size={14} /> {error}</div>}

      {events.length > 0 && (
        <div style={{ display: 'flex', gap: 22, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div style={{ width: 380, flex: 'none', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Card title="EVENT">
              <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <div style={{ flex: 1 }}>
                    <Select label="Year" value={year} onChange={e => setYear(e.target.value)}>
                      {years.map(y => <option key={y} value={y}>{y}</option>)}
                      <option value="all">All years</option>
                    </Select>
                  </div>
                  <div style={{ flex: 1.3 }}>
                    <Select label="Status" value={statusF} onChange={e => setStatusF(e.target.value)}>
                      <option value="all">All</option>
                      <option value="pending">Transfer pending</option>
                      <option value="check">Check difference</option>
                      <option value="transferred">Transferred</option>
                    </Select>
                  </div>
                </div>
                <div style={{ position: 'relative' }}>
                  <Search size={14} style={{ position: 'absolute', left: 10, top: 11, color: 'var(--cream-30)' }} />
                  <input aria-label="Search events" value={q} onChange={e => setQ(e.target.value)} placeholder="Search event name"
                    style={{ width: '100%', boxSizing: 'border-box', padding: '9px 10px 9px 30px', background: 'var(--navy-light)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--cream)', fontSize: 13 }} />
                </div>
                <div data-testid="event-list" style={{ maxHeight: 260, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
                  {shown.length === 0 && <div style={{ padding: 14, fontSize: 12, color: 'var(--cream-60)' }}>No events match. Try another year or clear the search.</div>}
                  {shown.map(ev => {
                    const key = `${ev.event_name}|${ev.market}`; const st = STATUS[ev.status] || STATUS.pending; const on = key === pick;
                    return (
                      <div key={key} role="option" aria-selected={on} onClick={() => setPick(key)}
                        style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid rgba(245,242,235,.06)', background: on ? 'rgba(243,111,74,.14)' : 'transparent' }}>
                        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--cream)' }}>{ev.event_name} <span style={{ fontWeight: 400, color: 'var(--cream-30)' }}>({ev.market})</span></div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 2, fontSize: 11 }}>
                          <span style={{ color: 'var(--cream-60)' }}>{dText(ev.date_from)}{ev.date_to !== ev.date_from ? ` – ${dText(ev.date_to)}` : ''}</span>
                          <span style={{ color: st.color, fontWeight: 700 }}>{st.text}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div style={{ fontSize: 11, color: 'var(--cream-30)' }}>{shown.length} of {events.length} events. Old events are never deleted, only filtered out of view.</div>
                <Select label="Company on the report" value={entity} onChange={e => setEntity(e.target.value)}>
                  {ENTITIES.map(x => <option key={x} value={x}>{x}</option>)}
                </Select>
              </div>
            </Card>

            <Card title="WHAT TO INCLUDE">
              <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
                {check(true, 'Summary, how it was collected, event costs', 'Always included')}
                {check(true, 'Transfer record', 'Always included; shows once you save the transfer below')}
                {check(inc.ledger, 'Appendix: Sales Ledger lines', 'Every sale line of the event', () => setInc(v => ({ ...v, ledger: !v.ledger })))}
                {check(inc.products, 'Appendix: sales by product', 'Units and net sales per product', () => setInc(v => ({ ...v, products: !v.products })))}
              </div>
            </Card>

            {data && (
              <Card title="TRANSFER TO THE COMPANY">
                <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', gap: 10 }}>
                    <Input label={`Amount (${c})`} type="number" step="0.01" value={tf.amount} onChange={e => setTf(t => ({ ...t, amount: e.target.value }))} />
                    <Input label="Date" type="date" value={tf.date} onChange={e => setTf(t => ({ ...t, date: e.target.value }))} />
                  </div>
                  <Input label="Bank reference" value={tf.reference} onChange={e => setTf(t => ({ ...t, reference: e.target.value }))} placeholder="e.g. FAST 1214-0092" />
                  {hasTransfer && (Math.abs(data.difference) < 0.005
                    ? <div style={{ color: '#7fc93e', fontWeight: 600, fontSize: 13, display: 'flex', gap: 6 }}><CheckCircle size={14} style={{ marginTop: 2 }} /> Matches the expected transfer (difference 0.00)</div>
                    : <div style={{ color: '#fbbf24', fontWeight: 600, fontSize: 13 }}>Differs from the expected transfer by {c} {fm(data.difference)}</div>)}
                  {savedMsg && <div style={{ color: '#7fc93e', fontSize: 12 }}>{savedMsg}</div>}
                  <Btn onClick={saveTransfer} disabled={saving} style={{ justifyContent: 'center' }}>{saving ? 'Saving…' : 'Save transfer'}</Btn>
                </div>
              </Card>
            )}

            <div style={{ display: 'flex', gap: 10 }}>
              <Btn variant="ghost" onClick={() => exportFile('xlsx')} disabled={!data || !!busy}><Download size={14} /> {busy === 'xlsx' ? 'Preparing…' : 'Export Excel'}</Btn>
              <Btn onClick={() => exportFile('pdf')} disabled={!data || !!busy}><Download size={14} /> {busy === 'pdf' ? 'Preparing…' : 'Export PDF'}</Btn>
            </div>
          </div>

          {data && (
            <div style={{ flex: 1, minWidth: 420, background: '#fff', color: '#14213d', borderRadius: 6, padding: '36px 40px', boxShadow: '0 8px 40px rgba(0,0,0,.45)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '2px solid #14213d', paddingBottom: 14 }}>
                <div>
                  <div style={{ fontFamily: "'Bebas Neue',sans-serif", fontSize: 26, letterSpacing: 1 }}>{entity.toUpperCase()}</div>
                  <div style={{ color: '#4b5568' }}>{data.kind === 'EVENT SALES REPORT' ? 'Event sales report' : 'Sales report'}</div>
                </div>
                <div style={{ textAlign: 'right', color: '#4b5568', fontSize: 13, lineHeight: 1.5 }}>{data.event}<br />{data.period}</div>
              </div>

              <PreviewBlock title="1 · SALES">
                <R l={`Sales before discounts (${data.lines} sale lines)`} v={fm(data.goods)} />
                {data.shipping > 0 && <R l="Shipping charged" v={fm(data.shipping)} />}
                <R l="Less: discounts and card/processing fees" v={data.fees > 0 ? `(${fm(data.fees)})` : '0.00'} />
                <R l="Net sales" v={`${c} ${fm(data.net)}`} bold />
              </PreviewBlock>
              <PreviewBlock title="2 · HOW IT WAS COLLECTED">
                {data.methods.map(m => <R key={m.method} l={m.method} v={fm(m.amount)} warn={m.method === 'Not recorded'} />)}
                <R l="Total collected" v={`${c} ${fm(data.methods.reduce((t, m) => t + m.amount, 0))}`} bold />
              </PreviewBlock>
              <PreviewBlock title="3 · EVENT COSTS">
                {data.costs.length === 0 && <div style={{ padding: '7px 0', fontSize: 13, color: '#6b7385' }}>No costs recorded against this event yet.</div>}
                {data.costs.map(x => <R key={x.id} l={`${x.category}: ${x.description}`} mid={x.paid_by === 'personal' ? 'Paid by KT personally' : `Paid by ${entity.includes('Pte') ? 'Pte Ltd' : 'the LP'}`} v={fm(x.amount)} />)}
                {data.costs.length > 0 && <R l="Total event costs" v={fm(data.costs_total)} bold />}
              </PreviewBlock>
              <div style={{ background: '#f1f3f7', borderRadius: 6, padding: '10px 14px', marginTop: 14, lineHeight: 1.8, fontSize: 13 }}>
                <R l="Net sales" v={fm(data.net)} plain />
                <R l="Less: costs paid personally by KT (taken from the transfer)" v={data.personal_costs > 0 ? `(${fm(data.personal_costs)})` : '0.00'} plain />
                <R l={`Expected transfer to ${entity}`} v={`${c} ${fm(data.expected_transfer)}`} bold plain />
              </div>
              <PreviewBlock title="4 · TAKINGS TRANSFERRED TO THE COMPANY">
                {hasTransfer ? <>
                  <R l={`Transferred${data.transfer.date ? ', ' + dText(data.transfer.date) : ''}`} v={fm(data.transfer.amount)} />
                  <R l="Bank reference" v={data.transfer.reference || '—'} />
                  <R l="Difference to expected transfer" v={fm(data.difference)} bold />
                </> : <div style={{ padding: '7px 0', fontSize: 13, color: '#6b7385' }}>Not recorded yet. Enter the transfer on the left.</div>}
              </PreviewBlock>
              {data.unrecorded_methods && <div style={{ marginTop: 14, fontSize: 12, color: '#b45309' }}>Some sales have no payment method recorded (older sales). They show as "Not recorded".</div>}
              <div style={{ marginTop: 18, fontSize: 11, color: '#6b7385', lineHeight: 1.5, borderTop: '1px solid #e3e6ec', paddingTop: 10 }}>
                {inc.products ? 'Appendix: sales by product. ' : ''}{inc.ledger ? `Appendix: Sales Ledger (${data.lines} lines). ` : ''}Costs paid personally are settled by taking them off the transfer, so they are not claimed again in an expense claim.
              </div>
            </div>
          )}
        </div>
      )}
    </Page>
  );
}

function PreviewBlock({ title, children }) {
  return <div><div style={sectLight}>{title}</div>{children}</div>;
}
const sectLight = { ...sect, color: '#4b5568' };
function R({ l, v, mid, bold, warn, plain }) {
  return (
    <div style={{ ...row, borderBottom: plain ? 'none' : '1px solid #e3e6ec', padding: plain ? '1px 0' : '7px 0', fontWeight: bold ? 700 : 400, color: warn ? '#b45309' : '#14213d' }}>
      <div style={{ flex: 1 }}>{l}</div>
      {mid && <div style={{ width: 170, color: '#4b5568', fontWeight: 400 }}>{mid}</div>}
      <div style={{ textAlign: 'right' }}>{v}</div>
    </div>
  );
}
