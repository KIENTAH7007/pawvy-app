const { Router } = require('express');
const { pipeline } = require('stream/promises');
const { openAttachment } = require('../lib/attachments');

// PIN-gated (not on the public list in server/index.js): payment proofs and
// claim receipts are private. The client fetches with its token and shows a blob.
module.exports = function(db) {
  const router = Router();
  router.get('/:id', async (req, res) => {
    try {
      const f = await openAttachment(db, parseInt(req.params.id, 10));
      if (!f) return res.status(404).json({ error: 'File not found.' });
      res.setHeader('Content-Type', f.mime || 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename="${String(f.filename || 'file').replace(/"/g, '')}"`);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      if (Buffer.isBuffer(f.body)) return res.end(f.body);
      await pipeline(f.body, res);
    } catch (e) {
      if (!res.headersSent) res.status(404).json({ error: 'File not found.' });
    }
  });
  return router;
};
