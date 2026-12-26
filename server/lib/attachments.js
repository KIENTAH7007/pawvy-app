// Private file attachments (payment proofs, expense-claim receipts) — Dec 2026.
//
// Unlike product photos (public, served by /api/uploads), these can show bank
// details, so they are only reachable through the PIN-gated /api/attachments
// route. Bytes go to the Railway bucket when it is configured, otherwise to
// data/attachments on disk (local testing only).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { uploadBuffer, getObjectStream } = require('./bucket');

const MAX_BYTES = 8 * 1024 * 1024;
const ALLOWED = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf',
};
const hasBucket = () => !!(process.env.BUCKET_ENDPOINT && process.env.BUCKET_ACCESS_KEY_ID && process.env.BUCKET_SECRET_ACCESS_KEY && process.env.BUCKET_NAME);
const localDir = () => path.join(process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data'), 'attachments');

class AttachmentError extends Error { constructor(m) { super(m); this.status = 400; } }

// dataUrl: "data:<mime>;base64,<bytes>" as sent by the browser.
async function saveAttachment(db, { dataUrl, filename }) {
  const m = /^data:([^;,]+);base64,(.+)$/s.exec(String(dataUrl || ''));
  if (!m) throw new AttachmentError('Attachment is not a valid file.');
  const mime = m[1].toLowerCase();
  if (!ALLOWED[mime]) throw new AttachmentError('Only photos (JPG, PNG, WebP) and PDF files can be attached.');
  let buf = Buffer.from(m[2], 'base64');
  if (!buf.length) throw new AttachmentError('Attachment is empty.');
  if (buf.length > MAX_BYTES) throw new AttachmentError('Attachment is over 8 MB. Please use a smaller file.');
  let outMime = mime;
  // Big phone photos: shrink so receipts stay readable but storage stays small.
  if (mime !== 'application/pdf') {
    try {
      const sharp = require('sharp');
      const out = await sharp(buf).rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
      if (out.length < buf.length || mime !== 'image/jpeg') { buf = out; outMime = 'image/jpeg'; }
    } catch { /* keep original bytes */ }
  }
  const ext = ALLOWED[outMime];
  const key = `private/attachments/${Date.now()}-${crypto.randomBytes(5).toString('hex')}.${ext}`;
  if (hasBucket()) {
    await uploadBuffer(key, buf, outMime);
  } else {
    const file = path.join(localDir(), path.basename(key));
    fs.mkdirSync(localDir(), { recursive: true });
    fs.writeFileSync(file, buf);
  }
  const safeName = String(filename || `file.${ext}`).replace(/[^\w.\- ]+/g, '_').slice(0, 120);
  const r = db.run('INSERT INTO attachments (filename, mime, size, storage_key) VALUES (?,?,?,?)', [safeName, outMime, buf.length, key]);
  return r.lastID;
}

// Returns { mime, filename, body } where body is a Buffer or a Readable stream.
async function openAttachment(db, id) {
  const a = db.queryOne('SELECT * FROM attachments WHERE id = ?', [id]);
  if (!a) return null;
  if (hasBucket()) {
    const o = await getObjectStream(a.storage_key);
    return { mime: a.mime, filename: a.filename, body: o.Body, length: o.ContentLength };
  }
  const file = path.join(localDir(), path.basename(a.storage_key));
  if (!fs.existsSync(file)) return null;
  return { mime: a.mime, filename: a.filename, body: fs.readFileSync(file) };
}

module.exports = { saveAttachment, openAttachment, AttachmentError, MAX_BYTES };
