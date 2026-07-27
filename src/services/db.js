const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, '../../data');
const DB_PATH = path.join(DATA_DIR, '.depot.db');

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec(`
  CREATE TABLE IF NOT EXISTS objects (
    bucket        TEXT NOT NULL,
    key           TEXT NOT NULL,
    size          INTEGER NOT NULL DEFAULT 0,
    content_type  TEXT NOT NULL DEFAULT 'application/octet-stream',
    etag          TEXT,
    last_modified TEXT NOT NULL,
    metadata      TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (bucket, key)
  );
  CREATE TABLE IF NOT EXISTS policies (
    bucket TEXT PRIMARY KEY,
    policy TEXT NOT NULL DEFAULT 'private'
  );
  CREATE TABLE IF NOT EXISTS uploads (
    upload_id    TEXT PRIMARY KEY,
    bucket       TEXT NOT NULL,
    key          TEXT NOT NULL,
    size         INTEGER NOT NULL DEFAULT 0,
    content_type TEXT,
    created      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_objects_bucket_key ON objects (bucket, key);
`);

function likeEscape(s) {
  return s.replace(/[\\%_]/g, (c) => '\\' + c);
}

const stmt = {
  upsertObject: db.prepare(`
    INSERT INTO objects (bucket, key, size, content_type, etag, last_modified, metadata)
    VALUES (@bucket, @key, @size, @content_type, @etag, @last_modified, @metadata)
    ON CONFLICT (bucket, key) DO UPDATE SET
      size = excluded.size,
      content_type = excluded.content_type,
      etag = excluded.etag,
      last_modified = excluded.last_modified,
      metadata = excluded.metadata
  `),
  getObject: db.prepare('SELECT * FROM objects WHERE bucket = ? AND key = ?'),
  deleteObject: db.prepare('DELETE FROM objects WHERE bucket = ? AND key = ?'),
  deleteBucketObjects: db.prepare('DELETE FROM objects WHERE bucket = ?'),
  listObjects: db.prepare(
    'SELECT key, size, etag, last_modified FROM objects WHERE bucket = ? AND key LIKE ? ESCAPE \'\\\' ORDER BY key'
  ),
  bucketStats: db.prepare(
    'SELECT COUNT(*) AS objects, COALESCE(SUM(size), 0) AS size FROM objects WHERE bucket = ?'
  ),
  getPolicy: db.prepare('SELECT policy FROM policies WHERE bucket = ?'),
  setPolicy: db.prepare(
    'INSERT INTO policies (bucket, policy) VALUES (?, ?) ON CONFLICT (bucket) DO UPDATE SET policy = excluded.policy'
  ),
  removePolicy: db.prepare('DELETE FROM policies WHERE bucket = ?'),
  insertUpload: db.prepare(
    'INSERT INTO uploads (upload_id, bucket, key, size, content_type, created) VALUES (@upload_id, @bucket, @key, @size, @content_type, @created)'
  ),
  getUpload: db.prepare('SELECT * FROM uploads WHERE upload_id = ?'),
  deleteUpload: db.prepare('DELETE FROM uploads WHERE upload_id = ?'),
  listUploads: db.prepare('SELECT * FROM uploads ORDER BY created')
};

function rowToMeta(row) {
  return {
    bucket: row.bucket,
    key: row.key,
    size: row.size,
    contentType: row.content_type,
    etag: row.etag,
    lastModified: row.last_modified,
    metadata: JSON.parse(row.metadata || '{}')
  };
}

async function migrateFromFilesystem() {
  const buckets = await fsp.readdir(DATA_DIR, { withFileTypes: true });
  let migrated = 0;

  for (const entry of buckets) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const bucket = entry.name;
    const bucketDir = path.join(DATA_DIR, bucket);
    const seen = new Set();

    const walk = async (dir) => {
      const items = await fsp.readdir(dir, { withFileTypes: true });
      for (const it of items) {
        const full = path.join(dir, it.name);
        if (it.isDirectory()) {
          await walk(full);
        } else if (it.name.endsWith('.meta.json')) {
          const key = path.relative(bucketDir, full).slice(0, -'.meta.json'.length);
          seen.add(key);
          const exists = stmt.getObject.get(bucket, key);
          if (exists) continue;
          try {
            const raw = JSON.parse(await fsp.readFile(full, 'utf8'));
            stmt.upsertObject.run({
              bucket,
              key,
              size: raw.size || 0,
              content_type: raw.contentType || 'application/octet-stream',
              etag: raw.etag || null,
              last_modified: raw.lastModified || new Date().toISOString(),
              metadata: JSON.stringify(raw.metadata || {})
            });
            migrated += 1;
          } catch {}
        }
      }
    };

    await walk(bucketDir);
    await cleanMetaFiles(bucketDir, bucketDir);
  }

  const authFile = path.join(DATA_DIR, '.auth.json');
  try {
    const auth = JSON.parse(await fsp.readFile(authFile, 'utf8'));
    for (const [bucket, policy] of Object.entries(auth.buckets || {})) {
      if (['private', 'public-read'].includes(policy)) stmt.setPolicy.run(bucket, policy);
    }
  } catch {}

  if (migrated > 0) console.log(`db: migrated ${migrated} object(s) from .meta.json into SQLite`);
}

async function cleanMetaFiles(dir, bucketDir) {
  let items;
  try {
    items = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const it of items) {
    const full = path.join(dir, it.name);
    if (it.isDirectory()) await cleanMetaFiles(full, bucketDir);
    else if (it.name.endsWith('.meta.json')) {
      try {
        await fsp.unlink(full);
      } catch {}
    }
  }
}

module.exports = {
  db,
  stmt,
  rowToMeta,
  likeEscape,
  migrateFromFilesystem
};
