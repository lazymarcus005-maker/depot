const express = require('express');
const path = require('path');
const objectsRouter = require('./routes/objects');
const consoleRouter = require('./routes/console');
const multipartRouter = require('./routes/multipart');
const storage = require('./services/storage');
const auth = require('./services/auth');
const db = require('./services/db');
const { requireKey, guardS3 } = require('./middleware/auth');

const app = express();
const PORT = process.env.PORT || 4000;

app.use(express.static(path.join(__dirname, '../public')));

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

// #10 JSON parser เฉพาะ /api และไม่ใช้ global express.raw (object PUT จะ stream ตรงๆ)
app.use('/api', express.json({ limit: '1mb' }));

app.use('/api', requireKey);
app.use('/api', consoleRouter);
app.use('/api', multipartRouter);

app.use(guardS3);
app.use('/', objectsRouter);

async function boot() {
  await db.migrateFromFilesystem();
  await storage.init();
  await auth.init();

  app.listen(PORT, () => {
    console.log(`DEPOT storage console   http://localhost:${PORT}`);
    console.log(`Storage root            ./data/  (metadata in .depot.db)`);
    console.log('');
    console.log(`  access key:  ${auth.key}`);
    console.log('  (stored in data/.auth.json — set DEPOT_ADMIN to override)');
    console.log('');
  });
}

boot().catch((err) => {
  console.error('fatal:', err);
  process.exit(1);
});
