const { listObjects, deleteObject } = require('../lib/bucket');

// One-time tidy-up (Nov 2026, per KT): the small product-photo size changed
// from 480 px to 600 px, so the saved 480 px copies (derived/trim-480/…) are
// no longer used by anything. This deletes ONLY those copies. They are
// purely generated files — the original photos and every other file are
// never touched, and nothing is ever requested from this folder again (a
// request for the old size is now answered with the 600 px version).
//
// Runs after the server is already accepting requests (see server/index.js),
// like the image migration. Safe to run on every start: once the folder is
// empty it is a single quick listing and nothing else.
//
// Dec 2026 (per KT): the photo margin changed from 4% to 10%, so the copies saved under
// derived/trim-600/ and derived/trim-1000/ are no longer used either (the website now asks for
// the new derived/trim2-… copies). Those two old folders are removed the same way. The new
// trim2-… copies do NOT start with any of the prefixes below, so they are never touched.
const PREFIXES = ['derived/trim-480/', 'derived/trim-600/', 'derived/trim-1000/'];

async function removeOldSmallPhotos() {
  let deleted = 0, bytes = 0;
  for (const PREFIX of PREFIXES) {
    const objects = await listObjects(PREFIX);
    for (const o of objects) {
      if (!o.key.startsWith(PREFIX)) continue; // belt and braces
      try { await deleteObject(o.key); deleted++; bytes += o.size; } catch { /* try again next start */ }
    }
  }
  if (deleted) console.log(`🧹 Removed ${deleted} old generated photo copies (${(bytes / 1048576).toFixed(1)} MB freed)`);
  return { deleted, bytes };
}

module.exports = { removeOldSmallPhotos };
