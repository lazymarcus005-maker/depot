const express = require('express');
const multipart = require('../services/multipart');

const router = express.Router();
const partBody = express.raw({ type: '*/*', limit: '16mb' });

router.get('/multipart', async (req, res) => {
  res.json({ uploads: await multipart.list() });
});

router.post('/multipart/init', async (req, res) => {
  try {
    const { bucket, key, size, contentType } = req.body || {};
    const uploadId = await multipart.init(bucket, key, size, contentType);
    res.json({ uploadId, bucket, key });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/multipart/:uploadId/part', partBody, async (req, res) => {
  try {
    const { uploadId } = req.params;
    const partNumber = req.query.partNumber;
    const info = await multipart.info(uploadId);
    if (!info) return res.status(404).json({ error: 'Unknown uploadId' });

    let data = req.body;
    if (!Buffer.isBuffer(data)) data = Buffer.from(typeof data === 'string' ? data : '');

    const part = await multipart.putPart(uploadId, partNumber, data);
    res.json({ uploadId, ...part });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/multipart/:uploadId/parts', async (req, res) => {
  const { uploadId } = req.params;
  const info = await multipart.info(uploadId);
  if (!info) return res.status(404).json({ error: 'Unknown uploadId' });
  const parts = await multipart.listParts(uploadId);
  res.json({
    uploadId,
    bucket: info.bucket,
    key: info.key,
    size: info.size,
    received: parts.reduce((s, p) => s + p.size, 0),
    parts
  });
});

router.post('/multipart/:uploadId/complete', async (req, res) => {
  try {
    const meta = await multipart.complete(req.params.uploadId);
    res.json({ completed: true, ...meta });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/multipart/:uploadId', async (req, res) => {
  await multipart.abort(req.params.uploadId);
  res.json({ aborted: true, uploadId: req.params.uploadId });
});

module.exports = router;
