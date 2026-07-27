const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const storage = require('./storage');
const { stmt } = require('./db');

const UPLOADS_DIR = path.join(__dirname, '../../data/.uploads');
const MAX_PARTS = 10000;

class MultipartService {
  _dir(uploadId) {
    return path.join(UPLOADS_DIR, uploadId);
  }

  _partPath(uploadId, n) {
    return path.join(this._dir(uploadId), 'parts', String(n).padStart(5, '0'));
  }

  async init(bucket, key, size, contentType) {
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(bucket)) throw new Error('Invalid bucket name');
    if (!key) throw new Error('Object key is required');
    const uploadId = crypto.randomBytes(12).toString('hex');
    await fs.mkdir(path.join(this._dir(uploadId), 'parts'), { recursive: true });
    stmt.insertUpload.run({
      upload_id: uploadId,
      bucket,
      key,
      size: Number(size) || 0,
      content_type: contentType || 'application/octet-stream',
      created: new Date().toISOString()
    });
    return uploadId;
  }

  async info(uploadId) {
    if (!/^[a-f0-9]{24}$/.test(String(uploadId))) return null;
    const row = stmt.getUpload.get(String(uploadId));
    if (!row) return null;
    return {
      bucket: row.bucket,
      key: row.key,
      size: row.size,
      contentType: row.content_type,
      created: row.created
    };
  }

  async putPart(uploadId, partNumber, data) {
    const n = Number(partNumber);
    if (!Number.isInteger(n) || n < 1 || n > MAX_PARTS) {
      throw new Error(`partNumber must be an integer between 1 and ${MAX_PARTS}`);
    }
    await fs.mkdir(path.join(this._dir(uploadId), 'parts'), { recursive: true });
    await fs.writeFile(this._partPath(uploadId, n), data);
    return {
      partNumber: n,
      size: data.length,
      etag: crypto.createHash('md5').update(data).digest('hex')
    };
  }

  async listParts(uploadId) {
    try {
      const names = await fs.readdir(path.join(this._dir(uploadId), 'parts'));
      const parts = [];
      for (const nm of names) {
        const st = await fs.stat(path.join(this._dir(uploadId), 'parts', nm));
        parts.push({ partNumber: Number(nm), size: st.size });
      }
      return parts.sort((a, b) => a.partNumber - b.partNumber);
    } catch {
      return [];
    }
  }

  // #8 stream ทุก part ต่อลงไฟล์เดียวแทน Buffer.concat (กัน OOM)
  async complete(uploadId) {
    const info = await this.info(uploadId);
    if (!info) throw new Error('Unknown uploadId');
    const parts = await this.listParts(uploadId);
    if (parts.length === 0) throw new Error('No parts uploaded — nothing to complete');

    const tmpDir = path.join(__dirname, '../../data/.tmp');
    await fs.mkdir(tmpDir, { recursive: true });
    const tmpPath = path.join(tmpDir, crypto.randomBytes(12).toString('hex'));
    const hash = crypto.createHash('md5');
    let size = 0;

    await new Promise((resolve, reject) => {
      const out = fsSync.createWriteStream(tmpPath);
      const run = async () => {
        for (const p of parts) {
          const partStream = fsSync.createReadStream(this._partPath(uploadId, p.partNumber));
          for await (const chunk of partStream) {
            hash.update(chunk);
            size += chunk.length;
            if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
          }
        }
        out.end();
      };
      out.on('finish', resolve);
      out.on('error', reject);
      run().catch(reject);
    });

    try {
      const meta = await storage._finalize(info.bucket, info.key, tmpPath, hash.digest('hex'), size, info.contentType, {});
      await this.abort(uploadId);
      return meta;
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {});
      throw err;
    }
  }

  async abort(uploadId) {
    if (!/^[a-f0-9]{24}$/.test(String(uploadId))) return;
    stmt.deleteUpload.run(String(uploadId));
    await fs.rm(this._dir(uploadId), { recursive: true, force: true });
  }

  async list() {
    return stmt.listUploads.all().map((r) => ({
      uploadId: r.upload_id,
      bucket: r.bucket,
      key: r.key,
      size: r.size,
      contentType: r.content_type,
      created: r.created
    }));
  }
}

module.exports = new MultipartService();
