const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { stmt } = require('./db');

const AUTH_FILE = path.join(__dirname, '../../data/.auth.json');

// #9 constant-time — hash ทั้งสองค่าก่อนเทียบ เพื่อไม่ leak ความยาว
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

class AuthService {
  constructor() {
    this.state = { adminKey: null };
  }

  async init() {
    try {
      this.state = JSON.parse(await fs.readFile(AUTH_FILE, 'utf8'));
    } catch {
      this.state = {
        adminKey: process.env.DEPOT_ADMIN || 'dp_' + crypto.randomBytes(24).toString('hex'),
        createdAt: new Date().toISOString()
      };
      await this.save();
    }
  }

  async save() {
    await fs.writeFile(AUTH_FILE, JSON.stringify({ adminKey: this.state.adminKey, createdAt: this.state.createdAt }, null, 2));
  }

  get key() {
    return this.state.adminKey;
  }

  validKey(k) {
    return typeof k === 'string' && k.length > 0 && safeEqual(k, this.state.adminKey);
  }

  policyOf(bucket) {
    const row = stmt.getPolicy.get(bucket);
    return row ? row.policy : 'private';
  }

  async setPolicy(bucket, policy) {
    if (!['private', 'public-read'].includes(policy)) {
      throw new Error('Policy must be "private" or "public-read"');
    }
    stmt.setPolicy.run(bucket, policy);
  }

  async removeBucketPolicy(bucket) {
    stmt.removePolicy.run(bucket);
  }

  sign(method, urlPath, expires) {
    return crypto
      .createHmac('sha256', this.state.adminKey)
      .update(`${method}\n${urlPath}\n${expires}`)
      .digest('hex');
  }

  verifySignature(method, urlPath, expires, sig) {
    const exp = Number(expires);
    if (!exp || exp < Math.floor(Date.now() / 1000)) return false;
    return safeEqual(this.sign(method, urlPath, exp), sig || '');
  }

  // #2 ไม่รับ key ผ่าน query string อีกต่อไป (กัน leak ใน access log)
  keyFromReq(req) {
    const h = req.headers.authorization || '';
    if (h.startsWith('Bearer ')) return h.slice(7).trim();
    if (req.headers['x-depot-key']) return String(req.headers['x-depot-key']);
    return null;
  }

  maskKey(k) {
    if (!k || k.length < 12) return '••••';
    return `${k.slice(0, 7)}…${k.slice(-4)}`;
  }
}

module.exports = new AuthService();
