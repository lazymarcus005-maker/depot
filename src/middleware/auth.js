const auth = require('../services/auth');

function requireKey(req, res, next) {
  const k = auth.keyFromReq(req);
  if (k && auth.validKey(k)) return next();
  res.status(401).json({ error: 'Unauthorized — a valid access key is required' });
}

function guardS3(req, res, next) {
  const bucket = req.path.split('/')[1];
  if (!bucket) return next();

  const k = auth.keyFromReq(req);
  if (k && auth.validKey(k)) return next();

  if ((req.method === 'GET' || req.method === 'HEAD') && auth.policyOf(bucket) === 'public-read') {
    return next();
  }

  const sig = req.query['X-Depot-Signature'];
  const exp = req.query['X-Depot-Expires'];
  if (sig && exp && auth.verifySignature(req.method, req.path, exp, sig)) {
    return next();
  }

  res.status(401).json({ error: 'Unauthorized — provide an access key or a presigned URL' });
}

module.exports = { requireKey, guardS3 };
