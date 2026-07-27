const express = require('express');
const storage = require('../services/storage');
const auth = require('../services/auth');

const router = express.Router();

router.get('/buckets', async (req, res) => {
  try {
    const names = await storage.listBuckets();
    const buckets = await Promise.all(
      names.map(async (name) => ({
        name,
        policy: auth.policyOf(name),
        ...(await storage.bucketStats(name))
      }))
    );
    res.json({ buckets });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/buckets/:bucket', async (req, res) => {
  try {
    const { bucket } = req.params;
    await storage.createBucket(bucket);
    res.json({ created: true, bucket, policy: auth.policyOf(bucket) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/buckets/:bucket/policy', async (req, res) => {
  try {
    const { bucket } = req.params;
    const policy = req.body && req.body.policy;
    await auth.setPolicy(bucket, policy);
    res.json({ bucket, policy });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/sign', (req, res) => {
  try {
    const { bucket, key } = req.body || {};
    if (!bucket || !key) return res.status(400).json({ error: 'bucket and key are required' });
    const method = String(req.body.method || 'GET').toUpperCase();
    if (!['GET', 'HEAD'].includes(method)) {
      return res.status(400).json({ error: 'method must be GET or HEAD' });
    }
    const ttl = Math.min(Math.max(Number(req.body.ttl) || 3600, 60), 7 * 24 * 3600);
    const expires = Math.floor(Date.now() / 1000) + ttl;
    const encKey = key.split('/').map(encodeURIComponent).join('/');
    const urlPath = `/${encodeURIComponent(bucket)}/${encKey}`;
    const signature = auth.sign(method, urlPath, expires);
    res.json({
      url: `${urlPath}?X-Depot-Expires=${expires}&X-Depot-Signature=${signature}`,
      method,
      expires
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/rename', async (req, res) => {
  try {
    const { bucket, from, to, type } = req.body || {};
    if (!bucket || !from || !to) {
      return res.status(400).json({ error: 'bucket, from and to are required' });
    }
    if (type === 'prefix') {
      const count = await storage.renamePrefix(bucket, from, to);
      return res.json({ renamed: count, bucket, from, to });
    }
    await storage.renameObject(bucket, from, to);
    res.json({ renamed: 1, bucket, from, to });
  } catch (err) {
    const status = err.message.includes('already exists') ? 409 : 500;
    res.status(status).json({ error: err.message });
  }
});

router.post('/bulk-delete', async (req, res) => {
  try {
    const { bucket, keys } = req.body || {};
    if (!bucket || !Array.isArray(keys) || keys.length === 0) {
      return res.status(400).json({ error: 'bucket and a non-empty keys array are required' });
    }
    if (keys.length > 1000) return res.status(400).json({ error: 'max 1000 keys per request' });
    const deleted = await storage.deleteObjects(bucket, keys);
    res.json({ deleted, bucket });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/key', (req, res) => {
  res.json({ masked: auth.maskKey(auth.key), policyNote: 'full key lives in data/.auth.json' });
});

module.exports = router;
