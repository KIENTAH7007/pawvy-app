import React, { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Download, Trash2 } from 'lucide-react';
import { api, productsApi, brandsApi, waitlistAdminApi } from '../api';
import { Page, Select, Input, Badge, Btn, Modal, FormRow, Divider } from '../components/ui';
import { NEED_TAG_OPTIONS } from '../constants';
import { localDateStr } from '../utils/dates';

const MARKET_FIELDS = {
  SG: [
    { key:'unit_cost',           label:'Unit Cost (SGD)' },
    { key:'price_wholesale_sg',  label:'Wholesale (SGD)' },
    { key:'price_consignment_sg',label:'Consignment (SGD)' },
    { key:'price_rrp_sg',        label:'RRP (SGD)' },
    { key:'price_rrp_online_sg', label:'RRP Online (SGD)' },
  ],
  MY: [
    { key:'unit_cost',           label:'Unit Cost (SGD)' },
    { key:'price_wholesale_my',  label:'Wholesale (RM)' },
    { key:'price_rrp_my',        label:'RRP (RM)' },
    { key:'price_rrp_online_my', label:'RRP Online (RM)' },
  ],
};

// GiGwi website "Shop by category" tabs (see server/lib/gigwiWebCards.js).
const WEB_CATEGORY_OPTIONS = [
  { value: 'ball', label: 'Ball' }, { value: 'chew', label: 'Chew' }, { value: 'plush', label: 'Plush' },
  { value: 'enrichment', label: 'Enrichment' }, { value: 'cat', label: 'Cat' },
];
const NEW_CARD = '__new__';

const BRAND_COLORS = [
  '#f36f4a','#378ADD','#639922','#BA7517','#7F77DD','#1D9E75',
  '#E0445A','#F7B731','#20BF6B','#2D98DA','#8854D0','#A55EEA',
];

export default function Products() {
  const location = useLocation();
  const navigate  = useNavigate();
  const [products, setProducts] = useState([]);
  const [brands,   setBrands]   = useState([]);
  const [filterBrand, setFB]    = useState('');
  const [filterMkt,   setFM]    = useState('SG');
  const [search,   setSearch]   = useState('');
  const [showArchived, setShowArchived] = useState(false);  // Fix #2
  const [modal,    setModal]    = useState(null);  // 'add' | 'edit' | 'addBrand' | 'editBrand'
  const [form,     setForm]     = useState({});
  const [brandForm, setBrandForm] = useState({ name:'', color: BRAND_COLORS[0] });
  const [saving,   setSaving]   = useState(false);
  const [saveError, setSaveError] = useState('');
  const [discountForm, setDiscountForm] = useState({});
  const [discountError, setDiscountError] = useState('');
  const [discountSaving, setDiscountSaving] = useState(false);
  const [merchForm, setMerchForm] = useState({});
  const [merchError, setMerchError] = useState('');
  const [merchSaving, setMerchSaving] = useState(false);
  const [webCards, setWebCards] = useState([]);   // every GiGwi product's {web_category, web_card}, archived included
  const [waitlistCounts, setWaitlistCounts] = useState({});
  const [waitlistModal, setWaitlistModal] = useState(null); // the product row, or null
  const [waitlistEntries, setWaitlistEntries] = useState([]);
  const [waitlistLoading, setWaitlistLoading] = useState(false);

  // Pre-filled SKUs handed off from New Brand Pricing — nothing here writes to the
  // database until each one is individually reviewed and saved through the normal
  // Add Product flow below. importTotal tracks the original batch size for the
  // "X of Y" progress banner; importQueue holds what's left after the current one.
  const [importQueue, setImportQueue] = useState([]);
  const [importTotal, setImportTotal] = useState(0);

  useEffect(() => {
    const incoming = location.state?.pendingImport;
    if (incoming && incoming.length) {
      setImportTotal(incoming.length);
      setImportQueue(incoming.slice(1));
      setForm({ is_active: 1, ...incoming[0] });
      setModal('add');
      navigate(location.pathname, { replace: true, state: null }); // clear so back/refresh doesn't re-trigger
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function advanceImport() {
    if (importQueue.length > 0) {
      const [next, ...rest] = importQueue;
      setForm({ is_active: 1, ...next });
      setImportQueue(rest);
      setSaveError('');
    } else {
      setModal(null);
      setImportTotal(0);
      setSaveError('');
    }
  }

  function cancelImport() {
    setImportQueue([]);
    setImportTotal(0);
    setModal(null);
    setSaveError('');
  }

  const load = () => {
    const q = {};
    if (filterBrand) q.brand_id = filterBrand;
    if (search)      q.search   = search;
    // Fix #2: show only active by default; show archived only when toggled
    if (!showArchived) q.active = 'true';
    productsApi.getAll(q).then(setProducts);
  };
  useEffect(() => { brandsApi.getAll().then(setBrands); }, []);
  useEffect(() => { load(); }, [filterBrand, search, showArchived]);
  const loadWaitlistCounts = () => waitlistAdminApi.getCounts().then(d => {
    const map = {};
    d.counts.forEach(c => { map[c.product_id] = c.count; });
    setWaitlistCounts(map);
  });
  useEffect(() => { loadWaitlistCounts(); }, []);

  async function openWaitlist(product) {
    setWaitlistModal(product);
    setWaitlistLoading(true);
    try {
      const d = await waitlistAdminApi.getForProduct(product.id);
      setWaitlistEntries(d.entries);
    } finally {
      setWaitlistLoading(false);
    }
  }
  async function waitlistMarkNotified(id) {
    await waitlistAdminApi.markNotified(id);
    const d = await waitlistAdminApi.getForProduct(waitlistModal.id);
    setWaitlistEntries(d.entries);
    loadWaitlistCounts(); // notified entries drop out of the badge count
  }
  async function waitlistRemove(id) {
    await waitlistAdminApi.delete(id);
    const d = await waitlistAdminApi.getForProduct(waitlistModal.id);
    setWaitlistEntries(d.entries);
    loadWaitlistCounts();
  }

  const sf = (k, v) => setForm(f => ({ ...f, [k]: v }));

  async function save() {
    setSaveError('');
    if (!form.brand_id)   { setSaveError('Please select a Brand before saving.'); return; }
    if (!form.item_series){ setSaveError('Please enter an Item Series name before saving.'); return; }
    setSaving(true);
    try {
      if (modal === 'edit') await productsApi.update(form.id, form);
      else                  await productsApi.create(form);
      load();
      if (importTotal > 0) advanceImport();
      else { setModal(null); setSaveError(''); }
    } catch(e) {
      setSaveError(`Save failed: ${e.message || 'unknown error'}`);
    } finally { setSaving(false); }
  }

  // Fix #1: Brand management
  async function saveBrand() {
    if (!brandForm.name) return;
    setSaving(true);
    try {
      if (modal === 'editBrand') {
        await brandsApi.update(brandForm.id, brandForm);
      } else {
        await brandsApi.create(brandForm);
      }
      const updated = await brandsApi.getAll();
      setBrands(updated);
      setModal(null);
      setBrandForm({ name:'', color: BRAND_COLORS[0] });
    } finally { setSaving(false); }
  }

  const mktCols = MARKET_FIELDS[filterMkt] || MARKET_FIELDS.SG;

  const activeCount   = products.filter(p => p.is_active !== 0).length;
  const archivedCount = products.filter(p => p.is_active === 0).length;

  // Export whatever's currently in the table (respects brand/search/archived filters
  // already applied) as CSV — client-side only, no backend round-trip needed since
  // `products` already holds everything the export needs.
  function exportProductsCsv() {
    const headers = ['Brand','Item Series','Variation','Barcode','Unit Cost (SGD)',
      'Wholesale SG','Consignment SG','RRP SG','RRP Online SG','Wholesale MY','RRP MY','RRP Online MY',
      'Portal Order','Status','Notes'];
    const esc = (v) => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const rows = products.map(p => [
      p.brand_name, p.item_series, p.variation, p.barcode,
      p.unit_cost, p.price_wholesale_sg, p.price_consignment_sg, p.price_rrp_sg, p.price_rrp_online_sg,
      p.price_wholesale_my, p.price_rrp_my, p.price_rrp_online_my,
      p.portal_sort_order, p.is_active === 0 ? 'Archived' : 'Active', p.notes,
    ].map(esc).join(','));
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pawvy-products-${localDateStr()}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // Shared by any export that has to round-trip through the server (image
  // ZIP, partner XLSX) — saves a Blob the server returned exactly like the
  // CSV export above does, just factored out since two buttons need it now.
  function saveBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  const [exportingImages, setExportingImages] = useState(false);
  async function exportProductImages() {
    setExportingImages(true);
    try {
      const { blob, filename } = await api.downloadFile('/products/export-images');
      saveBlob(blob, filename || `pawvy_product_images.zip`);
    } catch (e) {
      alert(`Image export failed: ${e.message || 'unknown error'}`);
    } finally {
      setExportingImages(false);
    }
  }

  // Partner-facing spreadsheet (Brand, Item Series, Variation, Barcode, RRP,
  // RRP Online, Description, Product Image with the actual photo embedded)
  // — built server-side so the real image bytes can be fetched from the
  // bucket and dropped into the sheet. Respects whatever brand/search/
  // archived filters are currently applied, same as Export CSV, so KT can
  // filter to one brand before exporting to send a partner just their line.
  // The SG / MY toggle decides which market's prices go in the sheet.
  const [exportingPartnerSheet, setExportingPartnerSheet] = useState(false);
  async function exportPartnerSheet() {
    setExportingPartnerSheet(true);
    try {
      const q = {};
      if (filterBrand) q.brand_id = filterBrand;
      if (search)      q.search   = search;
      q.market = filterMkt;   // SG or MY — the sheet carries that market's prices
      if (!showArchived) q.active = 'true';
      const qs = new URLSearchParams(q).toString();
      const { blob, filename } = await api.downloadFile(`/products/export-partner-sheet${qs ? '?' + qs : ''}`);
      saveBlob(blob, filename || `pawvy-partner-products-${localDateStr()}.xlsx`);
    } catch (e) {
      alert(`Partner sheet export failed: ${e.message || 'unknown error'}`);
    } finally {
      setExportingPartnerSheet(false);
    }
  }

  return (
    <Page title="PRODUCTS & PRICING" subtitle={`${activeCount} active SKUs${archivedCount > 0 && showArchived ? ` + ${archivedCount} archived` : ''}`}
      action={
        <div style={{display:'flex',gap:8}}>
          <Btn variant="ghost" size="sm" onClick={exportProductsCsv}>
            <Download size={13} /> Export CSV
          </Btn>
          <Btn variant="ghost" size="sm" onClick={exportProductImages} disabled={exportingImages}>
            <Download size={13} /> {exportingImages ? 'Exporting…' : 'Export Images'}
          </Btn>
          <Btn variant="ghost" size="sm" onClick={exportPartnerSheet} disabled={exportingPartnerSheet}>
            <Download size={13} /> {exportingPartnerSheet ? 'Exporting…' : 'Export for Partner'}
          </Btn>
          <Btn variant="ghost" size="sm" onClick={() => { setBrandForm({ name:'', color: BRAND_COLORS[0] }); setModal('addBrand'); }}>
            + Add Brand
          </Btn>
          <Btn onClick={() => { setForm({ is_active:1 }); setModal('add'); }}><span style={{fontSize:16}}>+</span> Add Product</Btn>
        </div>
      }>

      {/* Filters */}
      <div style={{display:'flex',gap:8,alignItems:'flex-end',flexWrap:'wrap'}}>
        <div style={{display:'flex',gap:4}}>
          {['SG','MY'].map(m => (
            <button key={m} onClick={() => setFM(m)}
              style={{padding:'6px 14px',borderRadius:6,border:'1px solid var(--border)',cursor:'pointer',fontSize:12,fontWeight:700,
                background: filterMkt===m ? 'var(--orange)' : 'var(--navy)',
                color: filterMkt===m ? '#fff' : 'var(--cream-60)'}}>
              {m}
            </button>
          ))}
        </div>
        <Select label="Brand" value={filterBrand} onChange={e=>setFB(e.target.value)} style={{width:170}}>
          <option value="">All brands</option>
          {brands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
        <Input label="Search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Name, variation, barcode…" style={{width:220}}/>

        {/* Fix #2: Show archived toggle */}
        <label style={{display:'flex',alignItems:'center',gap:7,paddingBottom:6,cursor:'pointer',fontSize:12,color:'var(--cream-60)'}}>
          <input type="checkbox" checked={showArchived} onChange={e=>setShowArchived(e.target.checked)}
            style={{accentColor:'var(--orange)',width:14,height:14}}/>
          Show archived
        </label>

        <div style={{fontSize:11,color:'var(--cream-30)',paddingBottom:10}}>
          Showing <strong style={{color:'var(--cream)'}}>{filterMkt}</strong> pricing
        </div>
      </div>

      {/* Brands quick-view */}
      <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
        {brands.map(b => (
          <div key={b.id} onClick={() => { setBrandForm({...b}); setModal('editBrand'); }}
            style={{display:'flex',alignItems:'center',gap:5,padding:'4px 10px',borderRadius:20,
              border:`1px solid ${b.color}44`,cursor:'pointer',
              background:`${b.color}11`}}>
            <span style={{width:8,height:8,borderRadius:'50%',background:b.color,display:'inline-block'}}/>
            <span style={{fontSize:11,color:b.color,fontWeight:600}}>{b.name}</span>
          </div>
        ))}
      </div>

      {/* Table */}
      <div style={{background:'var(--navy)',border:'1px solid var(--border)',borderRadius:'var(--radius)'}}>
        <div style={{overflowX:'auto'}}>
          <table style={{width:'100%',borderCollapse:'collapse',fontSize:12,minWidth:700}}>
            <thead>
              <tr>
                <th style={th()}>Brand</th>
                <th style={th()}>Item Series</th>
                <th style={th()}>Variation</th>
                <th style={th()}>Barcode</th>
                {mktCols.map(c => <th key={c.key} style={th('right')}>{c.label}</th>)}
                <th style={th('right')} title="Manual display order on the Order Portal — lower shows first, blank falls back to alphabetical">Portal Order</th>
                <th style={th()}/>
              </tr>
            </thead>
            <tbody>
              {products.length === 0
                ? <tr><td colSpan={6+mktCols.length} style={{padding:40,textAlign:'center',color:'var(--cream-30)'}}>No products found</td></tr>
                : products.map(p => {
                  const archived = p.is_active === 0;
                  return (
                    <tr key={p.id}
                      style={{borderBottom:'1px solid rgba(245,242,235,.04)',cursor:'pointer',opacity:archived?0.55:1}}
                      onClick={() => { setForm({...p}); setModal('edit'); }}
                      onMouseEnter={e=>e.currentTarget.style.background='rgba(245,242,235,.03)'}
                      onMouseLeave={e=>e.currentTarget.style.background='transparent'}>
                      <td style={td()}><Badge color={p.brand_color}>{p.brand_name}</Badge></td>
                      <td style={td()}>
                        <div style={{display:'flex',alignItems:'center',gap:10}}>
                          {p.image_url
                            ? <img src={p.image_url} alt="" style={{width:36,height:36,objectFit:'cover',borderRadius:6,flexShrink:0}}/>
                            : <div style={{width:36,height:36,borderRadius:6,background:'rgba(245,242,235,.06)',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,fontSize:14}}>📷</div>
                          }
                          <div>
                            {p.item_series}
                            {archived && <span style={{marginLeft:6,fontSize:9,fontWeight:700,color:'var(--cream-30)',background:'rgba(245,242,235,.08)',padding:'1px 5px',borderRadius:3}}>ARCHIVED</span>}
                            {!!p.hidden_from_partners && <span title="Hidden from POS, Order Portal and website" style={{marginLeft:6,fontSize:9,fontWeight:700,color:'#f5a623',background:'rgba(245,166,35,.12)',padding:'1px 5px',borderRadius:3}}>HIDDEN</span>}
                          </div>
                        </div>
                      </td>
                      <td style={{...td(),color:'var(--cream-60)'}}>{p.variation||'—'}</td>
                      <td style={{...td(),color:'var(--cream-60)',fontSize:11}}>{p.barcode||'—'}</td>
                      {mktCols.map(c => (
                        <td key={c.key} style={{...td('right'),color: c.key==='unit_cost'?'var(--cream-30)':'var(--cream)'}}>
                          {parseFloat(p[c.key]||0)>0 ? `${parseFloat(p[c.key]).toFixed(2)}` : '—'}
                        </td>
                      ))}
                      <td style={td('right')} onClick={e => e.stopPropagation()}>
                        <input
                          type="number"
                          defaultValue={p.portal_sort_order ?? ''}
                          placeholder="—"
                          onClick={e => e.stopPropagation()}
                          onBlur={e => {
                            const val = e.target.value === '' ? null : parseInt(e.target.value);
                            productsApi.setPortalOrder(p.id, val).then(() => {
                              setProducts(prev => prev.map(pr => pr.id === p.id ? { ...pr, portal_sort_order: val } : pr));
                            });
                          }}
                          style={{
                            width: 56, textAlign: 'right', background: 'rgba(245,242,235,.05)',
                            border: '1px solid var(--border)', borderRadius: 5, color: 'var(--cream)',
                            fontSize: 12, padding: '4px 6px',
                          }}
                        />
                      </td>
                      <td style={td()}>
                        <div style={{display:'flex',gap:6}}>
                          <Btn size="sm" variant="ghost" onClick={e=>{e.stopPropagation();setForm({...p});setModal('edit');}}>Edit</Btn>
                          <Btn size="sm" variant="ghost" title={p.hidden_from_partners ? 'Show on POS, Order Portal and website' : 'Hide from POS, Order Portal and website'} onClick={async e=>{
                            e.stopPropagation();
                            const next = p.hidden_from_partners ? 0 : 1;
                            try { await productsApi.setVisibility(p.id, !!next); setProducts(prev => prev.map(pr => pr.id === p.id ? { ...pr, hidden_from_partners: next } : pr)); }
                            catch (err) { alert(err.message || 'Could not update'); }
                          }}>{p.hidden_from_partners ? 'Show' : 'Hide'}</Btn>
                          <Btn size="sm" variant="ghost" onClick={e=>{
                            e.stopPropagation();
                            setDiscountForm({
                              id: p.id, name: `${p.item_series}${p.variation ? ' — '+p.variation : ''}`,
                              discount_pct: p.discount_pct || 0, discount_start: p.discount_start || '', discount_end: p.discount_end || '',
                              is_new: !!p.is_new, new_until: p.new_until || '',
                            });
                            setModal('discount');
                          }}>
                            {/* Live state: shows whichever of discount/new-badge is currently
                                active, or both together, falling back to the plain "Badge"
                                label when neither is set — same one-button-becomes-a-badge
                                pattern the old Discount-only button already used. */}
                            {(p.is_discount_active || p.is_new_active) ? (
                              <span style={{display:'flex',alignItems:'center',gap:5}}>
                                {p.is_new_active && <Badge color="#3B82F6">NEW</Badge>}
                                {p.is_discount_active && <Badge color="#7fc93e">{p.discount_pct}% off</Badge>}
                              </span>
                            ) : 'Badge'}
                          </Btn>
                          <Btn size="sm" variant="ghost" onClick={e=>{
                            e.stopPropagation();
                            setMerchForm({
                              id: p.id, name: `${p.item_series}${p.variation ? ' — '+p.variation : ''}`,
                              need_tags: Array.isArray(p.need_tags) ? p.need_tags : [],
                              best_for: p.best_for || '',
                              is_pawvy_pick: !!p.is_pawvy_pick,
                              isGigwi: String(p.brand_name || '').toLowerCase() === 'gigwi',
                              web_category: p.web_category || '',
                              web_card: p.web_card || '',
                              web_card_mode: p.web_card ? 'existing' : 'existing',
                              web_label: p.web_label || '',
                              web_featured: !!p.web_featured,
                            });
                            setMerchError('');
                            setWebCards([]);
                            if (String(p.brand_name || '').toLowerCase() === 'gigwi') {
                              // Full list incl. archived, so a card whose sizes are all archived is still offered.
                              productsApi.getAll({ brand_id: p.brand_id }).then(list => setWebCards(list.map(x => ({ id: x.id, web_category: x.web_category || '', web_card: x.web_card || '' })))).catch(() => {});
                            }
                            setModal('merch');
                          }}>
                            {/* Same live-state-becomes-the-label pattern as the Badge
                                button above — shows what's actually set instead of a
                                static "Shop" label whenever there's something to show. */}
                            {(Array.isArray(p.need_tags) && p.need_tags.length > 0) || p.is_pawvy_pick ? (
                              <span style={{display:'flex',alignItems:'center',gap:5}}>
                                {p.is_pawvy_pick && <Badge color="#F36F4A">PICK</Badge>}
                                {Array.isArray(p.need_tags) && p.need_tags.length > 0 && <Badge color="#639922">{p.need_tags.length} need{p.need_tags.length>1?'s':''}</Badge>}
                              </span>
                            ) : 'Shop'}
                          </Btn>
                          {waitlistCounts[p.id] > 0 && (
                            <Btn size="sm" variant="ghost" onClick={e => { e.stopPropagation(); openWaitlist(p); }} title="Customers waiting for this to restock">
                              <span style={{display:'flex',alignItems:'center',gap:5}}>
                                🔔 <Badge color="#378ADD">{waitlistCounts[p.id]} waiting</Badge>
                              </span>
                            </Btn>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              }
            </tbody>
          </table>
        </div>
      </div>

      {/* Product Add / Edit Modal */}
      <Modal open={modal==='add'||modal==='edit'} title={modal==='edit'?'EDIT PRODUCT':'ADD PRODUCT'} onClose={()=>{cancelImport();}} width={640}>
        <div style={{display:'flex',flexDirection:'column',gap:14}}>
          {importTotal > 0 && (
            <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,
              background:'rgba(243,111,74,.1)',border:'1px solid rgba(243,111,74,.3)',borderRadius:7,padding:'9px 14px'}}>
              <span style={{fontSize:12,color:'var(--cream)'}}>
                Importing from New Brand Pricing — SKU {importTotal - importQueue.length} of {importTotal}. Brand isn't set — pick one below.
              </span>
              <div style={{display:'flex',gap:6,flexShrink:0}}>
                <Btn size="sm" variant="ghost" onClick={advanceImport}>Skip</Btn>
                <Btn size="sm" variant="ghost" onClick={cancelImport}>Cancel import</Btn>
              </div>
            </div>
          )}
          <FormRow cols={2}>
            <Select label="Brand *" value={form.brand_id||''} onChange={e=>sf('brand_id',e.target.value)}>
              <option value="">— Select brand —</option>
              {brands.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
            <Input label="Item Series *" value={form.item_series||''} onChange={e=>sf('item_series',e.target.value)} placeholder="e.g. 4108 GiGwi Plush Friendz"/>
          </FormRow>
          <FormRow cols={3}>
            <Input label="Variation" value={form.variation||''} onChange={e=>sf('variation',e.target.value)} placeholder="e.g. Dinosaur Backpack, 100g"/>
            <Input label="Barcode" value={form.barcode||''} onChange={e=>sf('barcode',e.target.value)} placeholder="Optional"/>
            <Input label="Pack Size (units/box)" type="number" min="1" step="1" value={form.pack_size||''} onChange={e=>sf('pack_size',e.target.value)} placeholder="Optional — e.g. 6"/>
          </FormRow>

          <Divider label="SG Pricing (SGD)"/>
          <FormRow cols={3}>
            <Input label="Unit Cost"   type="number" step="0.01" value={form.unit_cost||''}            onChange={e=>sf('unit_cost',e.target.value)}            placeholder="0.00"/>
            <Input label="Wholesale"   type="number" step="0.01" value={form.price_wholesale_sg||''}   onChange={e=>sf('price_wholesale_sg',e.target.value)}   placeholder="0.00"/>
            <Input label="Consignment" type="number" step="0.01" value={form.price_consignment_sg||''} onChange={e=>sf('price_consignment_sg',e.target.value)} placeholder="0.00"/>
          </FormRow>
          <FormRow cols={2}>
            <Input label="RRP"         type="number" step="0.01" value={form.price_rrp_sg||''}         onChange={e=>sf('price_rrp_sg',e.target.value)}         placeholder="0.00"/>
            <Input label="RRP Online (Shopee/Lazada)" type="number" step="0.01" value={form.price_rrp_online_sg||''} onChange={e=>sf('price_rrp_online_sg',e.target.value)} placeholder="0.00"/>
          </FormRow>

          <Divider label="MY Pricing (RM)"/>
          <FormRow cols={3}>
            <Input label="Wholesale MY" type="number" step="0.01" value={form.price_wholesale_my||''} onChange={e=>sf('price_wholesale_my',e.target.value)} placeholder="0.00"/>
            <Input label="RRP MY"       type="number" step="0.01" value={form.price_rrp_my||''}       onChange={e=>sf('price_rrp_my',e.target.value)}       placeholder="0.00"/>
            <Input label="RRP Online MY (Shopee/Lazada)" type="number" step="0.01" value={form.price_rrp_online_my||''} onChange={e=>sf('price_rrp_online_my',e.target.value)} placeholder="0.00"/>
          </FormRow>

          <Input label="Notes" value={form.notes||''} onChange={e=>sf('notes',e.target.value)} placeholder="Optional"/>
          <label style={{display:'flex',alignItems:'flex-start',gap:10,fontSize:12,color:'var(--cream-60)',cursor:'pointer',background:'rgba(245,166,35,.06)',border:'1px solid rgba(245,166,35,.25)',borderRadius:7,padding:'10px 12px'}}>
            <input type="checkbox" checked={!!form.hidden_from_partners} onChange={e=>sf('hidden_from_partners', e.target.checked ? 1 : 0)} style={{marginTop:2}}/>
            <span><strong style={{color:'var(--cream)'}}>Hide from POS, Order Portal &amp; website</strong><br/>Use while a new SKU is being prepared. It stays Active here, so you can still add it to Shipments, Inventory and Costs. Untick when it is ready to show.</span>
          </label>

          <label style={{display:'flex',flexDirection:'column',gap:5}}>
            <span style={{fontSize:11,fontWeight:600,color:'var(--cream-60)',letterSpacing:.5,textTransform:'uppercase'}}>
              Description <span style={{textTransform:'none',fontWeight:400}}>(for the website — optional)</span>
            </span>
            <textarea
              value={form.description||''}
              onChange={e=>sf('description',e.target.value)}
              placeholder="Shown on the product's page on pawvy.co. Leave blank for now if not ready."
              rows={4}
              style={{
                background:'var(--navy-light)', border:'1px solid var(--border)',
                borderRadius:7, padding:'9px 12px', color:'var(--cream)', fontSize:13,
                outline:'none', width:'100%', fontFamily:'inherit', resize:'vertical',
              }}
            />
          </label>

          {/* ── Product Image ── */}
          {modal === 'edit' && (
            <div style={{borderTop:'1px solid var(--border)',paddingTop:14}}>
              <div style={{fontSize:10,fontWeight:700,letterSpacing:1,textTransform:'uppercase',color:'var(--cream-30)',marginBottom:10}}>Product Image</div>
              <div style={{display:'flex',gap:14,alignItems:'flex-start',flexWrap:'wrap'}}>
                {form.image_url ? (
                  <img src={form.image_url} alt="Product" style={{width:120,height:120,objectFit:'cover',borderRadius:8,border:'1px solid var(--border)'}}/>
                ) : (
                  <div style={{width:120,height:120,borderRadius:8,border:'2px dashed var(--border)',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',color:'var(--cream-30)',fontSize:11,gap:4}}>
                    <span style={{fontSize:28}}>📷</span>
                    <span>No image</span>
                  </div>
                )}
                <div style={{display:'flex',flexDirection:'column',gap:8}}>
                  <label style={{display:'inline-flex',alignItems:'center',gap:6,padding:'8px 14px',borderRadius:7,border:'1px solid var(--border)',cursor:'pointer',fontSize:12,color:'var(--cream-60)',background:'transparent'}}>
                    <span>📁</span>
                    {form.image_url ? 'Replace Image' : 'Upload Image'}
                    <input type="file" accept="image/jpeg,image/png,image/webp" style={{display:'none'}}
                      onChange={async e => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        if (file.size > 8 * 1024 * 1024) { alert('Image must be under 8MB.'); return; }
                        const reader = new FileReader();
                        reader.onload = async ev => {
                          const data = ev.target.result;
                          const result = await productsApi.uploadImage(form.id, data);
                          // Uploads now go straight to the bucket server-side —
                          // preview from the real returned image_url rather
                          // than keeping a local base64 copy around, so this
                          // form's state matches what's actually stored.
                          setForm(f => ({ ...f, image_url: result.image_url }));
                          load();
                        };
                        reader.readAsDataURL(file);
                      }}
                    />
                  </label>
                  {form.image_url && (
                    <button onClick={async()=>{await productsApi.deleteImage(form.id);setForm(f=>({...f,image_url:null}));load();}}
                      style={{padding:'8px 14px',borderRadius:7,border:'1px solid rgba(248,113,113,.3)',cursor:'pointer',fontSize:12,color:'#f87171',background:'transparent',textAlign:'left'}}>
                      🗑 Remove Image
                    </button>
                  )}
                  <div style={{fontSize:10,color:'var(--cream-30)',lineHeight:1.5}}>
                    JPG, PNG or WebP · up to 8MB (resized automatically)<br/>Recommended: square, at least 800×800px
                  </div>
                </div>
              </div>
            </div>
          )}

          {modal === 'edit' && form.id && (
            <ExtraPhotos productId={form.id} onMainChanged={url => { setForm(f => ({ ...f, image_url: url })); load(); }} />
          )}

          {saveError && (
            <div style={{background:'rgba(248,113,113,.12)',border:'1px solid rgba(248,113,113,.3)',borderRadius:7,padding:'9px 14px',fontSize:12,color:'#f87171'}}>
              ⚠ {saveError}
            </div>
          )}

          <div style={{display:'flex',gap:10,paddingTop:4}}>
            <Btn onClick={save} disabled={saving} size="lg" style={{flex:1,justifyContent:'center'}}>
              {saving ? 'Saving…' : (importTotal > 0 && importQueue.length > 0) ? 'Save & Next SKU' : 'Save Product'}
            </Btn>
            {modal==='edit' && (
              form.is_active !== 0
                ? <Btn variant="danger" onClick={async()=>{await productsApi.delete(form.id);load();setModal(null);}}>Archive</Btn>
                : (
                  <>
                    <Btn variant="secondary" onClick={async()=>{await productsApi.update(form.id,{...form,is_active:1});load();setModal(null);}}>Restore</Btn>
                    <Btn variant="danger" onClick={async()=>{
                      if (!window.confirm(`Permanently delete "${form.item_series}"? This cannot be undone. Only SKUs with zero sales/order/inventory history can be permanently deleted — anything with real history will be refused.`)) return;
                      try {
                        await productsApi.permanentDelete(form.id);
                        load();
                        setModal(null);
                      } catch (err) {
                        alert(err.message);
                      }
                    }}>Permanently Delete</Btn>
                  </>
                )
            )}
          </div>
        </div>
      </Modal>

      {/* Badge modal — one modal for two independent things (discount pricing
          and the "New" badge), since KT didn't want a second button added to
          an already-long per-row action list. A product can have either,
          both, or neither; "Save" always sends the complete current state of
          both sections together (simplest correct design — no partial-update
          ambiguity on the backend to get wrong), and each "Clear X" button
          resets just its own section in the form before saving, leaving the
          other section's current values untouched. Backend endpoint
          (PATCH /:id/discount) has existed since Patch 104 for discount;
          extended to also carry is_new/new_until in this delivery. */}
      <Modal open={modal==='discount'} title="SET BADGE" onClose={()=>setModal(null)} width={420}>
        <div style={{display:'flex',flexDirection:'column',gap:18}}>
          <div style={{fontSize:13,color:'var(--cream-60)'}}>{discountForm.name}</div>

          <div>
            <div style={{fontFamily:"'Bebas Neue',sans-serif",fontSize:13,letterSpacing:1,color:'var(--cream)',paddingBottom:8,marginBottom:10,borderBottom:'1px solid var(--border)'}}>DISCOUNT</div>
            <div style={{display:'flex',flexDirection:'column',gap:14}}>
              <Input
                label="Discount %"
                type="number" min="0" max="100"
                value={discountForm.discount_pct}
                onChange={e=>setDiscountForm(f=>({...f,discount_pct:e.target.value}))}
              />
              <Input
                label="Start date"
                type="date"
                value={discountForm.discount_start}
                onChange={e=>setDiscountForm(f=>({...f,discount_start:e.target.value}))}
              />
              <Input
                label="End date (leave blank for open-ended)"
                type="date"
                value={discountForm.discount_end}
                onChange={e=>setDiscountForm(f=>({...f,discount_end:e.target.value}))}
              />
            </div>
          </div>

          <div>
            <div style={{fontFamily:"'Bebas Neue',sans-serif",fontSize:13,letterSpacing:1,color:'var(--cream)',paddingBottom:8,marginBottom:10,borderBottom:'1px solid var(--border)'}}>NEW BADGE</div>
            <div style={{display:'flex',flexDirection:'column',gap:14}}>
              <label style={{display:'flex',alignItems:'center',gap:10,cursor:'pointer'}}>
                <input
                  type="checkbox"
                  checked={!!discountForm.is_new}
                  onChange={e=>setDiscountForm(f=>({...f,is_new:e.target.checked}))}
                  style={{width:16,height:16,accentColor:'var(--orange)',cursor:'pointer'}}
                />
                <span style={{fontSize:13,color:'var(--cream)'}}>Mark as New</span>
              </label>
              <Input
                label="New until (leave blank for open-ended)"
                type="date"
                value={discountForm.new_until}
                onChange={e=>setDiscountForm(f=>({...f,new_until:e.target.value}))}
                disabled={!discountForm.is_new}
              />
            </div>
          </div>

          {discountError && <div style={{color:'#f87171',fontSize:12.5}}>{discountError}</div>}

          <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
            <Btn disabled={discountSaving} onClick={async()=>{
              setDiscountSaving(true);
              setDiscountError('');
              try {
                await productsApi.setDiscount(discountForm.id, {
                  discount_pct: Number(discountForm.discount_pct) || 0,
                  discount_start: discountForm.discount_start || null,
                  discount_end: discountForm.discount_end || null,
                  is_new: !!discountForm.is_new,
                  new_until: discountForm.new_until || null,
                });
                await load();
                setModal(null);
              } catch (err) {
                setDiscountError(err?.message || 'Could not save.');
              } finally {
                setDiscountSaving(false);
              }
            }}>
              {discountSaving ? 'Saving…' : 'Save'}
            </Btn>
            {discountForm.discount_pct > 0 && (
              <Btn variant="secondary" disabled={discountSaving} onClick={async()=>{
                setDiscountSaving(true);
                try {
                  await productsApi.setDiscount(discountForm.id, {
                    discount_pct: 0, discount_start: null, discount_end: null,
                    is_new: !!discountForm.is_new, new_until: discountForm.new_until || null,
                  });
                  await load();
                  setModal(null);
                } finally {
                  setDiscountSaving(false);
                }
              }}>
                Clear Discount
              </Btn>
            )}
            {discountForm.is_new && (
              <Btn variant="secondary" disabled={discountSaving} onClick={async()=>{
                setDiscountSaving(true);
                try {
                  await productsApi.setDiscount(discountForm.id, {
                    discount_pct: Number(discountForm.discount_pct) || 0,
                    discount_start: discountForm.discount_start || null,
                    discount_end: discountForm.discount_end || null,
                    is_new: false, new_until: null,
                  });
                  await load();
                  setModal(null);
                } finally {
                  setDiscountSaving(false);
                }
              }}>
                Clear New Badge
              </Btn>
            )}
          </div>
        </div>
      </Modal>

      {/* Merchandising modal — Shop-by-Need tags, "Best for" line, and
          Pawvy's Pick flag. Same one-button-shows-current-state pattern as
          Badge above. Save always sends the complete current state of all
          three fields together (same no-partial-update-ambiguity reasoning
          as the Badge modal) — backend endpoint is PATCH /:id/merchandising. */}
      <Modal open={modal==='merch'} title="SHOP SETTINGS" onClose={()=>setModal(null)} width={460}>
        <div style={{display:'flex',flexDirection:'column',gap:18}}>
          <div style={{fontSize:13,color:'var(--cream-60)'}}>{merchForm.name}</div>

          <div>
            <div style={{fontFamily:"'Bebas Neue',sans-serif",fontSize:13,letterSpacing:1,color:'var(--cream)',paddingBottom:8,marginBottom:10,borderBottom:'1px solid var(--border)'}}>NEEDS THIS PRODUCT ADDRESSES</div>
            <div style={{fontSize:11.5,color:'var(--cream-60)',marginBottom:10}}>Select any that apply — shows this product under those categories on the Shop-by-Need pages.</div>
            <div style={{display:'flex',flexWrap:'wrap',gap:8}}>
              {NEED_TAG_OPTIONS.map(opt => {
                const active = (merchForm.need_tags || []).includes(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setMerchForm(f => ({
                      ...f,
                      need_tags: active
                        ? f.need_tags.filter(t => t !== opt.value)
                        : [...(f.need_tags || []), opt.value],
                    }))}
                    style={{
                      padding:'7px 13px', borderRadius:20, fontSize:12.5, cursor:'pointer',
                      border: active ? '1px solid var(--orange)' : '1px solid var(--border)',
                      background: active ? 'var(--orange)' : 'rgba(245,242,235,.04)',
                      color: active ? '#fff' : 'var(--cream)',
                      fontWeight: active ? 600 : 400,
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div style={{fontFamily:"'Bebas Neue',sans-serif",fontSize:13,letterSpacing:1,color:'var(--cream)',paddingBottom:8,marginBottom:10,borderBottom:'1px solid var(--border)'}}>BEST FOR</div>
            <Input
              label="Short line shown under the product name on the website"
              placeholder="e.g. daily plaque control"
              value={merchForm.best_for || ''}
              onChange={e=>setMerchForm(f=>({...f,best_for:e.target.value}))}
            />
          </div>

          <div>
            <div style={{fontFamily:"'Bebas Neue',sans-serif",fontSize:13,letterSpacing:1,color:'var(--cream)',paddingBottom:8,marginBottom:10,borderBottom:'1px solid var(--border)'}}>PAWVY'S PICKS</div>
            <label style={{display:'flex',alignItems:'center',gap:10,cursor:'pointer'}}>
              <input
                type="checkbox"
                checked={!!merchForm.is_pawvy_pick}
                onChange={e=>setMerchForm(f=>({...f,is_pawvy_pick:e.target.checked}))}
                style={{width:16,height:16,accentColor:'var(--orange)',cursor:'pointer'}}
              />
              <span style={{fontSize:13,color:'var(--cream)'}}>Feature in Pawvy's Picks on the homepage</span>
            </label>
          </div>

          {merchForm.isGigwi && (() => {
            // Cards already in the chosen category (other products only), for the "same card" dropdown.
            const existingCards = [...new Set(webCards.filter(c => c.id !== merchForm.id && c.web_category === merchForm.web_category && c.web_card).map(c => c.web_card))]
              .sort((a, b) => a.localeCompare(b));
            const inList = existingCards.includes(merchForm.web_card);
            const mode = merchForm.web_card_mode === NEW_CARD || (merchForm.web_card && !inList) ? NEW_CARD : (merchForm.web_card || '');
            const shown = merchForm.web_category !== '';
            return (
              <div>
                <div style={{fontFamily:"'Bebas Neue',sans-serif",fontSize:13,letterSpacing:1,color:'var(--orange)',paddingBottom:8,marginBottom:10,borderBottom:'1px solid var(--border)'}}>GIGWI WEBSITE PAGE</div>
                <div style={{fontSize:11.5,color:'var(--cream-60)',marginBottom:10}}>Where this product sits under Shop by category on pawvy.co. Archive the product and it leaves its card automatically.</div>
                <div style={{display:'flex',flexDirection:'column',gap:12}}>
                  <Select label="Category" value={merchForm.web_category} onChange={e=>setMerchForm(f=>({...f, web_category:e.target.value, web_card:'', web_card_mode:'existing'}))}>
                    <option value="">Not shown in categories</option>
                    {WEB_CATEGORY_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </Select>
                  {shown && (
                    <>
                      <Select label="Card (sizes of the same toy share one card)" value={mode} onChange={e=>{
                        const v = e.target.value;
                        setMerchForm(f => v === NEW_CARD ? ({...f, web_card:'', web_card_mode:NEW_CARD}) : ({...f, web_card:v, web_card_mode:'existing'}));
                      }}>
                        <option value="">— Choose a card —</option>
                        {existingCards.map(n => <option key={n} value={n}>{n}</option>)}
                        <option value={NEW_CARD}>＋ New card…</option>
                      </Select>
                      {mode === NEW_CARD && (
                        <Input label="New card name (what shoppers see)" placeholder="e.g. Neon Glow Ball" value={merchForm.web_card || ''} onChange={e=>setMerchForm(f=>({...f, web_card:e.target.value, web_card_mode:NEW_CARD}))} />
                      )}
                      <Input label="Size label (the option in the pop-up). Leave empty if this card has only one product" placeholder="e.g. M - 2pcs" value={merchForm.web_label || ''} onChange={e=>setMerchForm(f=>({...f, web_label:e.target.value}))} />
                      <label style={{display:'flex',alignItems:'center',gap:10,cursor:'pointer'}}>
                        <input type="checkbox" checked={!!merchForm.web_featured} onChange={e=>setMerchForm(f=>({...f, web_featured:e.target.checked}))} style={{width:16,height:16,accentColor:'var(--orange)',cursor:'pointer'}} />
                        <span style={{fontSize:13,color:'var(--cream)'}}>Featured card (shown first in its category). Applies to the whole card</span>
                      </label>
                    </>
                  )}
                </div>
              </div>
            );
          })()}

          {merchError && <div style={{color:'#f87171',fontSize:12.5}}>{merchError}</div>}

          <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
            <Btn disabled={merchSaving} onClick={async()=>{
              setMerchSaving(true);
              setMerchError('');
              try {
                await productsApi.setMerchandising(merchForm.id, {
                  need_tags: merchForm.need_tags || [],
                  best_for: merchForm.best_for || null,
                  is_pawvy_pick: !!merchForm.is_pawvy_pick,
                  // Only GiGwi products carry the website-card fields; everything else is sent exactly as before.
                  ...(merchForm.isGigwi ? {
                    web_category: merchForm.web_category || '',
                    web_card: merchForm.web_card || '',
                    web_label: merchForm.web_label || '',
                    web_featured: !!merchForm.web_featured,
                  } : {}),
                });
                await load();
                setModal(null);
              } catch (err) {
                setMerchError(err?.message || 'Could not save.');
              } finally {
                setMerchSaving(false);
              }
            }}>
              {merchSaving ? 'Saving…' : 'Save'}
            </Btn>
          </div>
        </div>
      </Modal>

      {/* Waitlist detail modal — read-only visibility + light manual
          tracking (mark notified / remove) into who's asked to be told
          when this product restocks. No automatic restock email exists
          yet (see the product_waitlist table comment in database.js) —
          this is demand visibility for now, not a marketing tool. */}
      <Modal open={!!waitlistModal} title="WAITLIST" onClose={() => setWaitlistModal(null)} width={440}>
        <div style={{display:'flex',flexDirection:'column',gap:14}}>
          <div style={{fontSize:13,color:'var(--cream-60)'}}>
            {waitlistModal && `${waitlistModal.item_series}${waitlistModal.variation ? ' — '+waitlistModal.variation : ''}`}
          </div>
          {waitlistLoading ? (
            <div style={{fontSize:13,color:'var(--cream-30)'}}>Loading…</div>
          ) : waitlistEntries.length === 0 ? (
            <div style={{fontSize:13,color:'var(--cream-30)'}}>No one currently waiting.</div>
          ) : (
            <div style={{display:'flex',flexDirection:'column',gap:8}}>
              {waitlistEntries.map(entry => (
                <div key={entry.id} style={{
                  display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,
                  padding:'8px 10px',borderRadius:7,border:'1px solid var(--border)',
                  background: entry.notified_at ? 'rgba(245,242,235,.02)' : 'rgba(245,242,235,.05)',
                }}>
                  <div>
                    <div style={{fontSize:12.5,color:'var(--cream)'}}>{entry.email}</div>
                    <div style={{fontSize:10.5,color:'var(--cream-30)'}}>
                      Joined {new Date(entry.created_at).toLocaleDateString()}
                      {entry.notified_at && ` · Notified ${new Date(entry.notified_at).toLocaleDateString()}`}
                    </div>
                  </div>
                  <div style={{display:'flex',gap:6}}>
                    {!entry.notified_at && (
                      <Btn size="sm" variant="ghost" onClick={() => waitlistMarkNotified(entry.id)}>Mark notified</Btn>
                    )}
                    <button onClick={() => waitlistRemove(entry.id)} title="Remove"
                      style={{background:'none',border:'none',color:'rgba(248,113,113,.5)',cursor:'pointer',padding:4}}>
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      {/* Fix #1: Brand Add / Edit Modal */}
      <Modal open={modal==='addBrand'||modal==='editBrand'}
        title={modal==='editBrand'?'EDIT BRAND':'ADD NEW BRAND'}
        onClose={()=>setModal(null)} width={420}>
        <div style={{display:'flex',flexDirection:'column',gap:14}}>
          <Input label="Brand Name *" value={brandForm.name||''} onChange={e=>setBrandForm(f=>({...f,name:e.target.value}))} placeholder="e.g. Better Bone"/>
          <div>
            <div style={{fontSize:11,color:'var(--cream-60)',marginBottom:8,fontWeight:600,letterSpacing:.5,textTransform:'uppercase'}}>Brand Colour</div>
            <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
              {BRAND_COLORS.map(c => (
                <button key={c} onClick={()=>setBrandForm(f=>({...f,color:c}))}
                  style={{width:28,height:28,borderRadius:'50%',background:c,border:brandForm.color===c?'3px solid #fff':'3px solid transparent',cursor:'pointer',outline:'none',padding:0}}/>
              ))}
              <input type="color" value={brandForm.color||'#888888'} onChange={e=>setBrandForm(f=>({...f,color:e.target.value}))}
                style={{width:28,height:28,borderRadius:'50%',border:'1px solid var(--border)',cursor:'pointer',padding:0,background:'none'}}/>
            </div>
          </div>
          <div style={{display:'flex',alignItems:'center',gap:10,padding:'10px',background:`${brandForm.color}15`,borderRadius:8}}>
            <div style={{width:24,height:24,borderRadius:'50%',background:brandForm.color||'#888'}}/>
            <span style={{color:brandForm.color||'#888',fontWeight:700,fontSize:14}}>{brandForm.name||'Brand Preview'}</span>
          </div>
          <label style={{display:'flex',alignItems:'flex-start',gap:10,cursor:'pointer',padding:'2px 0'}}>
            <input
              type="checkbox"
              checked={!!brandForm.hidden_on_website}
              onChange={e=>setBrandForm(f=>({...f,hidden_on_website:e.target.checked}))}
              style={{width:16,height:16,accentColor:'var(--orange)',cursor:'pointer',marginTop:2}}
            />
            <span style={{fontSize:13,color:'var(--cream)'}}>
              Hide from the customer website
              <span style={{display:'block',fontSize:11,color:'var(--cream-30)',marginTop:2}}>
                For a brand you're prepping ahead of its public launch — its products stay fully visible in POS and the Order Portal, only the customer-facing website hides them. Uncheck once you're ready to announce.
              </span>
            </span>
          </label>
          <Btn onClick={saveBrand} disabled={saving||!brandForm.name} size="lg" style={{justifyContent:'center'}}>
            {saving ? 'Saving…' : modal==='editBrand' ? 'Update Brand' : 'Add Brand'}
          </Btn>
        </div>
      </Modal>
    </Page>
  );
}

// ── Extra product photos (Nov 2026) ─────────────────────────────────
// The main photo above stays as it was. Up to 5 more can be added here; they
// show on the website's product page and as arrows / swipe on Shop cards.
function ExtraPhotos({ productId, onMainChanged }) {
  const [allProducts, setAllProducts] = useState([]);   // full list, not the page's current search/filter
  useEffect(() => { productsApi.getAll().then(setAllProducts).catch(() => {}); }, []);
  const [images, setImages] = useState([]);
  const [max, setMax] = useState(5);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [copyFrom, setCopyFrom] = useState('');
  const [copyMain, setCopyMain] = useState(false);

  const load = () => productsApi.images(productId).then(r => { setImages(r.images); setMax(r.max_extra); }).catch(() => {});
  useEffect(() => { load(); setCopyFrom(''); setErr(''); }, [productId]);

  const readFile = (file) => new Promise((resolve, reject) => {
    const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file);
  });

  async function onFiles(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    setBusy(true); setErr('');
    try {
      let room = max - images.length;
      for (const f of files) {
        if (room <= 0) { setErr(`Only ${max} extra photos fit — the rest were skipped.`); break; }
        if (f.size > 8 * 1024 * 1024) { setErr(`${f.name} is over 8MB, skipped.`); continue; }
        const res = await productsApi.addImage(productId, await readFile(f));
        setImages(res.images); room -= 1;
      }
    } catch (ex) { setErr(ex.message || 'Upload failed.'); }
    finally { setBusy(false); }
  }
  async function remove(id) {
    setBusy(true); setErr('');
    try { const r = await productsApi.deleteExtraImage(productId, id); setImages(r.images); } catch (ex) { setErr(ex.message); }
    finally { setBusy(false); }
  }
  async function move(idx, dir) {
    const next = images.slice(); const j = idx + dir;
    if (j < 0 || j >= next.length) return;
    [next[idx], next[j]] = [next[j], next[idx]];
    setImages(next);
    try { const r = await productsApi.orderImages(productId, next.map(i => i.id)); setImages(r.images); } catch (ex) { setErr(ex.message); load(); }
  }
  async function doCopy() {
    if (!copyFrom) return;
    if (images.length && !window.confirm('This replaces this SKU\'s extra photos with the other SKU\'s. Continue?')) return;
    setBusy(true); setErr('');
    try {
      const r = await productsApi.copyImages(productId, copyFrom, copyMain);
      setImages(r.images);
      if (copyMain) onMainChanged(r.image_url);
      setCopyFrom('');
    } catch (ex) { setErr(ex.message); }
    finally { setBusy(false); }
  }

  const btn = {padding:'6px 10px',borderRadius:6,border:'1px solid var(--border)',background:'transparent',color:'var(--cream-60)',fontSize:11,cursor:'pointer'};
  return (
    <div style={{borderTop:'1px solid var(--border)',paddingTop:14}} data-testid="extra-photos">
      <div style={{fontSize:10,fontWeight:700,letterSpacing:1,textTransform:'uppercase',color:'var(--cream-30)',marginBottom:6}}>
        More photos ({images.length}/{max})
      </div>
      <div style={{fontSize:11,color:'var(--cream-30)',marginBottom:10,lineHeight:1.5}}>
        Shown on the website only — the main photo above is still the first one. Order matters: the first extra photo is shown second.
      </div>
      <div style={{display:'flex',gap:10,flexWrap:'wrap',marginBottom:10}}>
        {images.map((im, i) => (
          <div key={im.id} style={{width:96}}>
            <img src={im.image_url} alt="" style={{width:96,height:96,objectFit:'cover',borderRadius:8,border:'1px solid var(--border)',display:'block'}}/>
            <div style={{display:'flex',justifyContent:'space-between',marginTop:4}}>
              <button style={btn} disabled={busy || i === 0} onClick={() => move(i, -1)} title="Move earlier">←</button>
              <button style={{...btn,color:'#f87171',borderColor:'rgba(248,113,113,.3)'}} disabled={busy} onClick={() => remove(im.id)} title="Remove">✕</button>
              <button style={btn} disabled={busy || i === images.length - 1} onClick={() => move(i, 1)} title="Move later">→</button>
            </div>
          </div>
        ))}
        {images.length < max && (
          <label style={{width:96,height:96,borderRadius:8,border:'2px dashed var(--border)',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',color:'var(--cream-30)',fontSize:11,cursor:busy?'default':'pointer',textAlign:'center'}}>
            <span style={{fontSize:22}}>＋</span>{busy ? 'Uploading…' : 'Add photos'}
            <input type="file" multiple accept="image/jpeg,image/png,image/webp" style={{display:'none'}} disabled={busy} onChange={onFiles}/>
          </label>
        )}
      </div>
      <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
        <select value={copyFrom} onChange={e => setCopyFrom(e.target.value)}
          style={{background:'var(--navy-light)',border:'1px solid var(--border)',borderRadius:7,padding:'7px 10px',color:'var(--cream)',fontSize:12,maxWidth:300}}>
          <option value="">Copy photos from another SKU…</option>
          {allProducts.filter(p => String(p.id) !== String(productId))
            .map(p => <option key={p.id} value={p.id}>{p.item_series}{p.variation ? ' · ' + p.variation : ''}</option>)}
        </select>
        <label style={{fontSize:11,color:'var(--cream-60)',display:'flex',gap:5,alignItems:'center'}}>
          <input type="checkbox" checked={copyMain} onChange={e => setCopyMain(e.target.checked)}/> also copy the main photo
        </label>
        <button style={btn} disabled={busy || !copyFrom} onClick={doCopy}>Copy</button>
      </div>
      {err && <div style={{marginTop:8,fontSize:12,color:'#f87171'}}>{err}</div>}
    </div>
  );
}

const th = (align='left') => ({
  padding:'9px 12px',textAlign:align,fontSize:9.5,fontWeight:700,
  letterSpacing:.7,textTransform:'uppercase',color:'var(--cream-30)',
  borderBottom:'1px solid var(--border)',whiteSpace:'nowrap',background:'var(--navy)',
});
const td = (align='left') => ({
  padding:'9px 12px',textAlign:align,color:'var(--cream)',verticalAlign:'middle',whiteSpace:'nowrap',
});
