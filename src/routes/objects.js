const express = require('express');
const storage = require('../services/storage');

const router = express.Router();

const MAX_OBJECT_SIZE = 5 * 1024 * 1024 * 1024;

function collectMeta(req) {
  const custom = {};
  for (const [header, value] of Object.entries(req.headers)) {
    if (header.startsWith('x-meta-')) custom[header.slice(7)] = value;
  }
  return {
    contentType: req.headers['content-type'] || 'application/octet-stream',
    custom
  };
}

// PUT /:bucket/*key — stream ร่าง request ตรงลงดิสก์ (#3 กัน OOM)
router.put('/:bucket/*', async (req, res) => {
  try {
    const { bucket } = req.params;
    const key = req.params[0];
    const metadata = collectMeta(req);

    const contentLength = Number(req.headers['content-length']) || 0;
    if (contentLength > MAX_OBJECT_SIZE) {
      return res.status(413).json({ error: 'Object exceeds maximum size' });
    }

    let received = 0;
    const guarded = new (require('stream').PassThrough)();
    req.on('data', (chunk) => {
      received += chunk.length;
      if (received > MAX_OBJECT_SIZE) {
        guarded.destroy(new Error('Object exceeds maximum size'));
        req.destroy();
      }
    });
    req.pipe(guarded);

    const result = await storage.putObjectStream(bucket, key, guarded, metadata);
    res.json({ bucket, key, etag: result.etag, size: result.size });
  } catch (err) {
    if (!res.headersSent) res.status(err.message.includes('maximum size') ? 413 : 500).json({ error: err.message });
  }
});

// GET /:bucket — list objects
router.get('/:bucket', async (req, res) => {
  try {
    const { bucket } = req.params;
    const prefix = req.query.prefix || '';
    const objects = await storage.listObjects(bucket, prefix);
    res.json({ bucket, prefix, count: objects.length, objects });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /:bucket/*key — stream download
router.get('/:bucket/*', async (req, res) => {
  try {
    const { bucket } = req.params;
    const key = req.params[0];
    const result = await storage.getObjectStream(bucket, key);

    if (!result) return res.status(404).json({ error: 'Not Found' });

    res.set('Content-Type', result.meta.contentType);
    res.set('ETag', `"${result.meta.etag}"`);
    res.set('Last-Modified', result.meta.lastModified);
    res.set('Content-Length', result.meta.size);
    for (const [k, v] of Object.entries(result.meta.metadata || {})) {
      res.set(`x-meta-${k}`, v);
    }

    result.stream.on('error', () => {
      if (!res.headersSent) res.status(500).json({ error: 'read error' });
      else res.destroy();
    });
    result.stream.pipe(res);
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

// HEAD /:bucket/*key
router.head('/:bucket/*', async (req, res) => {
  try {
    const { bucket } = req.params;
    const key = req.params[0];
    const meta = await storage.headObject(bucket, key);
    if (!meta) return res.status(404).end();

    res.set('Content-Type', meta.contentType);
    res.set('ETag', `"${meta.etag}"`);
    res.set('Last-Modified', meta.lastModified);
    res.set('Content-Length', meta.size);
    for (const [k, v] of Object.entries(meta.metadata || {})) {
      res.set(`x-meta-${k}`, v);
    }
    res.end();
  } catch (err) {
    res.status(500).end();
  }
});

// DELETE /:bucket/*key
router.delete('/:bucket/*', async (req, res) => {
  try {
    const { bucket } = req.params;
    const key = req.params[0];
    await storage.deleteObject(bucket, key);
    res.json({ deleted: true, bucket, key });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /:bucket
router.delete('/:bucket', async (req, res) => {
  try {
    const { bucket } = req.params;
    await storage.deleteBucket(bucket);
    res.json({ deleted: true, bucket });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
