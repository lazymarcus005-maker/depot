const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const crypto = require('crypto');
const { stmt, rowToMeta, likeEscape } = require('./db');

const STORAGE_ROOT = path.join(__dirname, '../../data');
const TMP_DIR = path.join(STORAGE_ROOT, '.tmp');

const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

class StorageService {
  async init() {
    await fs.mkdir(TMP_DIR, { recursive: true });
  }

  _validateBucket(bucket) {
    if (!BUCKET_RE.test(bucket)) throw new Error('Invalid bucket name');
  }

  // #1 path traversal — resolve แล้วตรวจว่ายังอยู่ใต้ bucket dir เสมอ
  _resolveObjectPath(bucket, key) {
    this._validateBucket(bucket);
    if (!key || key.includes('\0')) throw new Error('Invalid object key');
    const bucketDir = path.join(STORAGE_ROOT, bucket);
    const resolved = path.resolve(bucketDir, key);
    if (resolved !== bucketDir && !resolved.startsWith(bucketDir + path.sep)) {
      throw new Error('Invalid object key — path traversal detected');
    }
    return resolved;
  }

  async _ensureBucket(bucket) {
    this._validateBucket(bucket);
    const bucketPath = path.join(STORAGE_ROOT, bucket);
    await fs.mkdir(bucketPath, { recursive: true });
    return bucketPath;
  }

  // เขียน blob ลง temp file แบบ stream พร้อมคำนวณ md5/size (#3, #4)
  async _writeTemp(stream) {
    await fs.mkdir(TMP_DIR, { recursive: true });
    const tmpPath = path.join(TMP_DIR, crypto.randomBytes(12).toString('hex'));
    const hash = crypto.createHash('md5');
    let size = 0;

    await new Promise((resolve, reject) => {
      const out = fsSync.createWriteStream(tmpPath);
      stream.on('data', (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        hash.update(buf);
        size += buf.length;
      });
      stream.pipe(out);
      out.on('finish', resolve);
      out.on('error', reject);
      stream.on('error', reject);
    });

    return { tmpPath, etag: hash.digest('hex'), size };
  }

  // #4 atomic — rename temp -> final (atomic on same fs) แล้วค่อย upsert metadata ใน SQLite
  async _finalize(bucket, key, tmpPath, etag, size, contentType, custom) {
    const objectPath = this._resolveObjectPath(bucket, key);
    await fs.mkdir(path.dirname(objectPath), { recursive: true });
    await fs.rename(tmpPath, objectPath);

    stmt.upsertObject.run({
      bucket,
      key,
      size,
      content_type: contentType || 'application/octet-stream',
      etag,
      last_modified: new Date().toISOString(),
      metadata: JSON.stringify(custom || {})
    });

    return { bucket, key, size, etag };
  }

  async putObjectStream(bucket, key, stream, metadata = {}) {
    const { tmpPath, etag, size } = await this._writeTemp(stream);
    try {
      return await this._finalize(bucket, key, tmpPath, etag, size, metadata.contentType, metadata.custom);
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {});
      throw err;
    }
  }

  async putObject(bucket, key, data, metadata = {}) {
    const { Readable } = require('stream');
    return this.putObjectStream(bucket, key, Readable.from(data), metadata);
  }

  async getObject(bucket, key) {
    this._resolveObjectPath(bucket, key);
    const row = stmt.getObject.get(bucket, key);
    if (!row) return null;
    const objectPath = this._resolveObjectPath(bucket, key);
    try {
      const data = await fs.readFile(objectPath);
      return { data, meta: rowToMeta(row) };
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async getObjectStream(bucket, key) {
    const row = stmt.getObject.get(bucket, key);
    if (!row) return null;
    const objectPath = this._resolveObjectPath(bucket, key);
    try {
      await fs.access(objectPath);
    } catch {
      return null;
    }
    return { stream: fsSync.createReadStream(objectPath), meta: rowToMeta(row) };
  }

  async headObject(bucket, key) {
    this._resolveObjectPath(bucket, key);
    const row = stmt.getObject.get(bucket, key);
    return row ? rowToMeta(row) : null;
  }

  async deleteObject(bucket, key) {
    const objectPath = this._resolveObjectPath(bucket, key);
    stmt.deleteObject.run(bucket, key);
    try {
      await fs.unlink(objectPath);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  async listObjects(bucket, prefix = '') {
    this._validateBucket(bucket);
    const pattern = likeEscape(prefix) + '%';
    return stmt.listObjects.all(bucket, pattern).map((r) => ({
      key: r.key,
      size: r.size,
      lastModified: r.last_modified,
      etag: r.etag
    }));
  }

  async createBucket(bucket) {
    await this._ensureBucket(bucket);
  }

  // #7 bucketStats — SQL aggregation แทนการ walk ไฟล์ทั้งหมด
  async bucketStats(bucket) {
    const row = stmt.bucketStats.get(bucket);
    return { objects: row.objects, size: row.size };
  }

  // #6 deleteBucket — ลบ policy ใน SQLite ด้วย
  async deleteBucket(bucket) {
    this._validateBucket(bucket);
    stmt.deleteBucketObjects.run(bucket);
    stmt.removePolicy.run(bucket);
    const bucketPath = path.join(STORAGE_ROOT, bucket);
    await fs.rm(bucketPath, { recursive: true, force: true });
  }

  async listBuckets() {
    try {
      const entries = await fs.readdir(STORAGE_ROOT, { withFileTypes: true });
      return entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name);
    } catch {
      return [];
    }
  }

  // #5 atomic rename — ใช้ DB transaction + ตรวจ collision ก่อน
  async renameObject(bucket, from, to) {
    if (!from || !to || from === to) throw new Error('Invalid rename');
    const src = this._resolveObjectPath(bucket, from);
    const dst = this._resolveObjectPath(bucket, to);

    if (stmt.getObject.get(bucket, to)) {
      throw new Error(`Target "${to}" already exists`);
    }

    const txn = require('./db').db.prepare('BEGIN');
    const commit = require('./db').db.prepare('COMMIT');
    const rollback = require('./db').db.prepare('ROLLBACK');

    txn.run();
    try {
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.rename(src, dst);

      const row = stmt.getObject.get(bucket, from);
      stmt.deleteObject.run(bucket, from);
      if (row) {
        stmt.upsertObject.run({
          bucket,
          key: to,
          size: row.size,
          content_type: row.content_type,
          etag: row.etag,
          last_modified: new Date().toISOString(),
          metadata: row.metadata
        });
      }
      commit.run();
    } catch (err) {
      rollback.run();
      throw err;
    }
  }

  async renamePrefix(bucket, fromPrefix, toPrefix) {
    const objects = await this.listObjects(bucket, fromPrefix);
    let count = 0;
    for (const o of objects) {
      const target = toPrefix + o.key.slice(fromPrefix.length);
      await this.renameObject(bucket, o.key, target);
      count += 1;
    }
    return count;
  }

  async deleteObjects(bucket, keys) {
    let count = 0;
    for (const key of keys) {
      await this.deleteObject(bucket, key);
      count += 1;
    }
    return count;
  }
}

module.exports = new StorageService();
