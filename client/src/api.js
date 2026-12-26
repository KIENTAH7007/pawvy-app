const BASE = '/api';

// Authenticated binary download (ZIP/XLSX exports, etc.) — same PIN-token
// auth as req() below, but returns a Blob instead of parsing JSON. A plain
// `window.location.href` navigation to a PIN-gated route can't carry the
// Authorization header (browsers only attach that to a real fetch/XHR), so
// anything downloadable from a gated route MUST go through this, not a
// direct link — see server/index.js's PIN-gate comment for why.
async function downloadFile(path) {
  const token = localStorage.getItem('pawvy_auth_token');
  const headers = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${BASE}${path}`, { headers });
  if (res.status === 401 && !path.startsWith('/auth')) {
    localStorage.removeItem('pawvy_auth_token');
    localStorage.removeItem('pawvy_auth_expires');
    window.dispatchEvent(new Event('pawvy:session-expired'));
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }

  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') || '';
  const match = cd.match(/filename="?([^"]+)"?/i);
  const filename = match ? match[1] : 'download';
  return { blob, filename };
}

async function req(method, path, body) {
  const token = localStorage.getItem('pawvy_auth_token');
  const headers = body ? { 'Content-Type': 'application/json' } : {};
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && !path.startsWith('/auth')) {
    localStorage.removeItem('pawvy_auth_token');
    localStorage.removeItem('pawvy_auth_expires');
    window.dispatchEvent(new Event('pawvy:session-expired'));
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json();
}

export const api = {
  get:    (path)        => req('GET',    path),
  post:   (path, body)  => req('POST',   path, body),
  put:    (path, body)  => req('PUT',    path, body),
  patch:  (path, body)  => req('PATCH',  path, body),
  delete: (path)        => req('DELETE', path),
  downloadFile,
};

const qs = (q) => q ? '?' + new URLSearchParams(q) : '';

export const brandsApi    = { getAll: () => api.get('/brands'), create: (b) => api.post('/brands',b), update: (id,b) => api.put(`/brands/${id}`,b) };
export const productsApi  = { getAll: (q) => api.get(`/products${qs(q)}`), get: (id) => api.get(`/products/${id}`), create: (p) => api.post('/products',p), update: (id,p) => api.put(`/products/${id}`,p), delete: (id) => api.delete(`/products/${id}`), permanentDelete: (id) => api.delete(`/products/${id}/permanent`), uploadImage: (id, image_data) => api.post(`/products/${id}/image`, { image_data }), deleteImage: (id) => api.delete(`/products/${id}/image`), setPortalOrder: (id, portal_sort_order) => api.post(`/products/${id}/portal-order`, { portal_sort_order }), setDiscount: (id, body) => api.patch(`/products/${id}/discount`, body), setMerchandising: (id, body) => api.patch(`/products/${id}/merchandising`, body), setVisibility: (id, hidden) => api.patch(`/products/${id}/visibility`, { hidden }),
  images: (id) => api.get(`/products/${id}/images`), addImage: (id, image_data) => api.post(`/products/${id}/images`, { image_data }), deleteExtraImage: (id, imgId) => api.delete(`/products/${id}/images/${imgId}`), orderImages: (id, ids) => api.put(`/products/${id}/images/order`, { ids }), copyImages: (id, srcId, include_main) => api.post(`/products/${id}/images/copy-from/${srcId}`, { include_main: !!include_main }) };
export const partnersApi  = { getAll: (q) => api.get(`/partners${qs(q)}`), get: (id) => api.get(`/partners/${id}`), create: (p) => api.post('/partners',p), update: (id,p) => api.put(`/partners/${id}`,p) };
export const invoicesApi = {
  list:            (q)    => api.get(`/invoices${qs(q)}`),
  get:             (id)   => api.get(`/invoices/${id}`),
  uninvoiced:      (partner_id, q) => api.get(`/invoices/uninvoiced/${partner_id}${qs(q)}`),
  availableForDO:  (partner_id, q) => api.get(`/invoices/available-for-do/${partner_id}${qs(q)}`),
  generateInvoice: (data) => api.post('/invoices/generate-invoice', data),
  generateDO:      (data) => api.post('/invoices/generate-do', data),
  soaPreview:      (partner_id, q) => api.get(`/invoices/soa-preview/${partner_id}${qs(q)}`),
  generateSOA:     (data) => api.post('/invoices/generate-soa', data),
  markPaid:        (id)   => api.patch(`/invoices/${id}/pay`, {}),
  markUnpaid:      (id)   => api.patch(`/invoices/${id}/unpay`, {}),
  recordPayment:   (id, body) => api.post(`/invoices/${id}/payments`, body),
  payments:        (id)   => api.get(`/invoices/${id}/payments`),
  monitoring:      ()     => api.get('/invoices/monitoring'),
  delete:          (id)   => api.delete(`/invoices/${id}`),
};
export const inventoryApi = {
  levels:        (q)    => api.get(`/inventory/levels${qs(q)}`),
  movements:     (product_id) => api.get(`/inventory/movements/${product_id}`),
  restock:       (data) => api.post('/inventory/restock', data),
  transfer:      (data) => api.post('/inventory/transfer', data),
  writeoff:      (data) => api.post('/inventory/writeoff', data),
  adjustment:    (data) => api.post('/inventory/adjustment', data),
  importOpening: ()     => api.post('/inventory/import-opening', {}),
};
export const forecastApi = {
  restockRecommendations: (q) => api.get(`/forecast/restock-recommendations${qs(q)}`),
  stockCover: (q) => api.get(`/forecast/stock-cover${qs(q)}`),
  saveRestockSettings: (brandId, body) => api.put(`/forecast/restock-settings/${brandId}`, body),
};

export const partnerAddressesApi = {
  list:   (partner_id) => api.get(`/partners/${partner_id}/addresses`),
  create: (partner_id, data) => api.post(`/partners/${partner_id}/addresses`, data),
  update: (partner_id, addr_id, data) => api.put(`/partners/${partner_id}/addresses/${addr_id}`, data),
  delete: (partner_id, addr_id) => api.delete(`/partners/${partner_id}/addresses/${addr_id}`),
};
export const consignmentApi = {
  partners:       ()           => api.get('/consignment/partners'),
  onHand:         (partner_id) => api.get(`/consignment/on-hand/${partner_id}`),
  placements:     (partner_id) => api.get(`/consignment/placements/${partner_id}`),
  returns:        (partner_id) => api.get(`/consignment/returns/${partner_id}`),
  counts:         (partner_id) => api.get(`/consignment/counts/${partner_id}`),
  snapshots:      (partner_id) => api.get(`/consignment/snapshots/${partner_id}`),
  addPlacement:   (data) => api.post('/consignment/placements', data),
  deletePlacement:(id)   => api.delete(`/consignment/placements/${id}`),
  addReturn:      (data) => api.post('/consignment/returns', data),
  deleteReturn:   (id)   => api.delete(`/consignment/returns/${id}`),
  submitCount:    (data) => api.post('/consignment/counts', data),
  deleteCount:    (id)   => api.delete(`/consignment/counts/${id}`),
  resetConsignment: (partner_id) => api.delete(`/consignment/reset/${partner_id}`),
  closeMonth:     (data) => api.post('/consignment/snapshot', data),
}; 
export const salesApi = { getAll: (q) => api.get(`/sales${qs(q)}`), summary: (q) => api.get(`/sales/summary${qs(q)}`), create: (s) => api.post('/sales',s), update: (id,s) => api.put(`/sales/${id}`,s), updateDetails: (id,s) => api.patch(`/sales/${id}/details`,s), delete: (id) => api.delete(`/sales/${id}`), void: (id) => api.patch(`/sales/${id}/void`, {}) };
export const ordersApi     = { list: (q) => api.get(`/orders${qs(q)}`), get: (id) => api.get(`/orders/${id}`), update: (id,d) => api.put(`/orders/${id}`,d), approve: (id,d) => api.post(`/orders/${id}/approve`,d), reject: (id) => api.post(`/orders/${id}/reject`,{}), void: (id) => api.post(`/orders/${id}/void`,{}) };
export const costsApi     = { getAll: (q) => api.get(`/costs${qs(q)}`), summary: (q) => api.get(`/costs/summary${qs(q)}`), trend: (q) => api.get(`/costs/trend${qs(q)}`), create: (c) => api.post('/costs',c), update: (id,c) => api.put(`/costs/${id}`,c), delete: (id) => api.delete(`/costs/${id}`) };
export const reportsApi   = { pnl: (q) => api.get(`/reports/pnl${qs(q)}`), trend: (q) => api.get(`/reports/trend${qs(q)}`), partners: (q) => api.get(`/reports/partners${qs(q)}`), allChannels: (q) => api.get(`/reports/all-channels${qs(q)}`), upsell: (q) => api.get(`/reports/upsell${qs(q)}`), upsellDetail: (source, market) => api.get(`/reports/upsell/detail${qs({source, ...(market ? {market} : {})})}`), channelPerformance: (q) => api.get(`/reports/channel-performance${qs(q)}`), topProducts: (q) => api.get(`/reports/top-products${qs(q)}`) };
export const fxApi = { get: () => api.get('/fx'), set: (d) => api.post('/fx', d), refresh: () => api.post('/fx/refresh', {}), remove: (date) => api.delete(`/fx/${date}`) };
export const partnerReportApi = { top: (q) => api.get(`/reports/partners${qs(q)}`) };
export const adjApi       = { getAll: (q) => api.get(`/adjustments${qs(q)}`), create: (d) => api.post('/adjustments',d) };
export const shipmentsApi = {
  getAll:   (q) => api.get(`/shipments${qs(q)}`),
  get:      (id) => api.get(`/shipments/${id}`),
  create:   (data) => api.post('/shipments', data),
  update:   (id, data) => api.put(`/shipments/${id}`, data),
  delete:   (id) => api.delete(`/shipments/${id}`),
  addLineItem:    (id, data) => api.post(`/shipments/${id}/line-items`, data),
  updateLineItem: (liId, data) => api.put(`/shipments/line-items/${liId}`, data),
  deleteLineItem: (liId) => api.delete(`/shipments/line-items/${liId}`),
  markReceived: (id) => api.post(`/shipments/${id}/receive`, {}),
  voidShipment: (id) => api.post(`/shipments/${id}/void`, {}),
  calculateCost: (id, data) => api.post(`/shipments/${id}/cost`, data || {}),
  previewCost:  (id, overrides) => api.post(`/shipments/${id}/preview`, { overrides: overrides || {} }),
  uploadDocument: (id, data) => api.post(`/shipments/${id}/documents`, data),
  deleteDocument: (docId) => api.delete(`/shipments/documents/${docId}`),
  costReference:        (q)     => api.get(`/shipments/cost-reference${qs(q)}`),
  costReferenceHistory: (pid)   => api.get(`/shipments/cost-reference/${pid}/history`),
  addCostReference:     (data)  => api.post('/shipments/cost-reference', data),
  deleteCostReference:  (id)    => api.delete(`/shipments/cost-reference/${id}`),
  documents:       (q)  => api.get(`/shipments/documents${qs(q)}`),
  documentGet:     (id) => api.get(`/shipments/documents/${id}`),
  documentDelete:  (id) => api.delete(`/shipments/documents/${id}`),
  variance:        (q)  => api.get(`/shipments/variance${qs(q)}`),
  trends:          (q)  => api.get(`/shipments/trends${qs(q)}`),
};

export const brandSkuApi = {
  detail: (q) => api.get(`/reports/brand-sku${qs(q)}`),
  exportXlsx: (q) => api.downloadFile(`/reports/brand-analysis-export${qs(q)}`),
};
export const enquiryAdminApi = {
  getAll: () => api.get('/enquiry-admin'),
  markReplied: (id) => api.post(`/enquiry-admin/${id}/mark-replied`, {}),
};
export const customerAdminApi = {
  getAll: (q) => api.get(`/customer-admin/customers${q ? '?' + new URLSearchParams(q) : ''}`),
  get: (id) => api.get(`/customer-admin/customers/${id}`),
  resendVerify: (id) => api.post(`/customer-admin/customers/${id}/resend-verify`, {}),
  awardStamp: (id, body) => api.post(`/customer-admin/customers/${id}/stamp`, body),
  setActive: (id, is_active) => api.patch(`/customer-admin/customers/${id}/active`, { is_active }),
  delete: (id) => api.delete(`/customer-admin/customers/${id}`),
  setAmbassador: (id, is_ambassador) => api.patch(`/customer-admin/customers/${id}/ambassador`, { is_ambassador }),
  checkReferralCode: (code, customer_id) => api.get(`/customer-admin/referral-code-check?${new URLSearchParams({ code, customer_id })}`),
  setReferralCode: (id, code) => api.patch(`/customer-admin/customers/${id}/referral-code`, { code }),
};
export const campaignsApi = {
  getAll: () => api.get('/campaigns'),
  create: (c) => api.post('/campaigns', c),
  update: (id, c) => api.patch(`/campaigns/${id}`, c),
  delete: (id) => api.delete(`/campaigns/${id}`),
};
export const tickerMessagesApi = {
  getAll: () => api.get('/ticker-messages'),
  create: (m) => api.post('/ticker-messages', m),
  update: (id, m) => api.patch(`/ticker-messages/${id}`, m),
  delete: (id) => api.delete(`/ticker-messages/${id}`),
};
export const instagramPostsApi = {
  getAll: () => api.get('/instagram-posts'),
  create: (p) => api.post('/instagram-posts', p),
  update: (id, p) => api.patch(`/instagram-posts/${id}`, p),
  delete: (id) => api.delete(`/instagram-posts/${id}`),
};

export const homepageBannersApi = {
  getAll: () => api.get('/homepage-banners'),
  create: (p) => api.post('/homepage-banners', p),
  update: (id, p) => api.patch(`/homepage-banners/${id}`, p),
  delete: (id) => api.delete(`/homepage-banners/${id}`),
  optimizeExisting: () => api.post('/homepage-banners/optimize-existing', {}),
};

export const testimonialsApi = {
  getAll: () => api.get('/testimonials'),
  create: (p) => api.post('/testimonials', p),
  update: (id, p) => api.patch(`/testimonials/${id}`, p),
  delete: (id) => api.delete(`/testimonials/${id}`),
};

export const bundlesApi = {
  getAll: () => api.get('/bundles'),
  create: (p) => api.post('/bundles', p),
  update: (id, p) => api.patch(`/bundles/${id}`, p),
  delete: (id) => api.delete(`/bundles/${id}`),
};

export const waitlistAdminApi = {
  getCounts: () => api.get('/admin-waitlist/counts'),
  getForProduct: (productId) => api.get(`/admin-waitlist/${productId}`),
  markNotified: (id) => api.patch(`/admin-waitlist/${id}/notify`),
  delete: (id) => api.delete(`/admin-waitlist/${id}`),
};

export const restockApi = {
  getAll:  (q) => api.get(`/restock${qs(q)}`),
  get:     (id) => api.get(`/restock/${id}`),
  create:  (data) => api.post('/restock', data),
  update:  (id, data) => api.put(`/restock/${id}`, data),
  delete:  (id) => api.delete(`/restock/${id}`),
  addItem: (id, data) => api.post(`/restock/${id}/items`, data),
  addItemsBulk: (id, items) => api.post(`/restock/${id}/items/bulk`, { items }),
  updateItem: (itemId, data) => api.put(`/restock/items/${itemId}`, data),
  deleteItem: (itemId) => api.delete(`/restock/items/${itemId}`),
  suggestions: () => api.get('/restock/suggestions'),
  complete: (id) => api.post(`/restock/${id}/complete`, {}),
};

export const backupApi = {
  status:  () => api.get('/backup/status'),
  confirm: () => api.post('/backup/confirm', {}),
  download: () => api.downloadFile('/backup/download'),
};

export const authApi = {
  login:  (pin) => api.post('/auth/login', { pin }),
  logout: ()    => api.post('/auth/logout', {}),
  me:     ()    => api.get('/auth/me'),
  roles:        ()          => api.get('/auth/roles'),
  setRolePin:   (role, pin) => api.put(`/auth/roles/${role}`, { pin }),
  clearRolePin: (role)      => api.delete(`/auth/roles/${role}`),
};

// ── Sequential document number generator (localStorage counter per day) ──
// CS-YYYYMMDD-001, INV-YYYYMMDD-001, DO-YYYYMMDD-001 etc.
export function makeDocNum(prefix = 'CS') {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}`;
  const key = `docnum_${prefix}_${ymd}`;
  const current = parseInt(localStorage.getItem(key) || '0');
  const next = current + 1;
  localStorage.setItem(key, String(next));
  return `${prefix}-${ymd}-${String(next).padStart(3,'0')}`;
}

// Month-end files for the accountants (Dec 2026)
export const otcmApi = {
  preview: (month) => api.get(`/otcm/month?month=${month}`),
  csv: (file, month) => api.downloadFile(`/otcm/month/csv/${file}?month=${month}`),
  zip: (month) => api.downloadFile(`/otcm/month/zip?month=${month}`),
  pack: (month, market) => api.get(`/otcm/pack?month=${month}&market=${market}`),
  packFile: (fmt, month, market) => api.downloadFile(`/otcm/pack/${fmt}?month=${month}&market=${market}`),
  tick: (ids, ticked) => api.post('/otcm/payments/tick', { ids, ticked }),
  reminder: () => api.get('/otcm/reminder'),
  reminderConfirm: (month) => api.post('/otcm/reminder/confirm', { month }),
};

// Sales Ledger exports and event sales reports (Dec 2026)
export const ledgerApi = {
  exportFile: (q) => api.downloadFile(`/ledger/export?${new URLSearchParams(q)}`),
  events: () => api.get('/ledger/events'),
  eventNames: () => api.get('/ledger/event-names'),
  eventReport: (q) => api.get(`/ledger/event-report?${new URLSearchParams(q)}`),
  eventReportFile: (q) => api.downloadFile(`/ledger/event-report?${new URLSearchParams(q)}`),
  setTransfer: (d) => api.put('/ledger/event-transfer', d),
};

// Save a downloaded Blob under its filename (same approach the other exports use)
export function saveBlob({ blob, filename }) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// Private attachments (payment proofs, claim receipts) need the login token, so a plain link
// cannot open them. Fetch with the token, then show the file in a new tab.
export async function openAttachment(id) {
  const win = window.open('', '_blank');
  try {
    const { blob } = await api.downloadFile(`/attachments/${id}`);
    const url = URL.createObjectURL(blob);
    if (win) win.location = url; else window.location = url;
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { if (win) win.close(); alert(e.message || 'Could not open the file.'); }
}

// Read a chosen file as a data URL (what the server expects for attachments)
export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('Could not read the file.'));
    r.readAsDataURL(file);
  });
}

// Expense claims (Dec 2026)
export const claimsApi = {
  list: () => api.get('/claims'),
  categories: () => api.get('/claims/categories'),
  setCategories: (list) => api.put('/claims/categories', { categories: list }),
  items: () => api.get('/claims/items'),
  addItem: (d) => api.post('/claims/items', d),
  updateItem: (lid, d) => api.put(`/claims/items/${lid}`, d),
  removeItem: (lid) => api.delete(`/claims/items/${lid}`),
  removeItemReceipt: (lid, rid) => api.delete(`/claims/items/${lid}/receipts/${rid}`),
  generate: (d) => api.post('/claims/generate', d),
  cancel: (id) => api.post(`/claims/${id}/cancel`, {}),
  get: (id) => api.get(`/claims/${id}`),
  create: (d) => api.post('/claims', d),
  update: (id, d) => api.put(`/claims/${id}`, d),
  remove: (id) => api.delete(`/claims/${id}`),
  addLine: (id, d) => api.post(`/claims/${id}/lines`, d),
  updateLine: (id, lid, d) => api.put(`/claims/${id}/lines/${lid}`, d),
  removeLine: (id, lid) => api.delete(`/claims/${id}/lines/${lid}`),
  removeReceipt: (id, lid, rid) => api.delete(`/claims/${id}/lines/${lid}/receipts/${rid}`),
  submit: (id, d) => api.post(`/claims/${id}/submit`, d || {}),
  reopen: (id) => api.post(`/claims/${id}/reopen`, {}),
  reimburse: (id, d) => api.post(`/claims/${id}/reimburse`, d),
  unreimburse: (id) => api.post(`/claims/${id}/unreimburse`, {}),
  pack: (id, fmt) => api.downloadFile(`/claims/${id}/pack/${fmt}`),
};
