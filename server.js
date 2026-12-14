const express = require('express');
const { Pool } = require('pg');
const path = require('path');
const {
  S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command
} = require('@aws-sdk/client-s3');

// Faqat shu kalitlarga ruxsat (crm_session serverga yuborilmaydi)
const KEYS = new Set(['crm_users', 'crm_customers', 'crm_tasks', 'crm_extra']);

const pool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT) || 5432,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  ssl: process.env.DB_SSL === 'false' ? false : { rejectUnauthorized: false },
  max: 5,
  connectionTimeoutMillis: 5000
});

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, db: 'connected' });
  } catch (e) {
    console.error('DB xatosi:', e.message);
    res.status(500).json({ ok: false, db: 'error' });
  }
});

app.get('/api/store', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT key, value FROM kv');
    const out = {};
    rows.forEach((r) => { out[r.key] = r.value; });
    res.json(out);
  } catch (e) {
    console.error(e.message);
    res.status(500).json({ error: 'db' });
  }
});

// ---------- Mahsulot rasmlari: bazadagi alohida jadval ----------
const crypto = require('crypto');
const DATA_IMG = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/;
const imgReady = pool.query(
  `CREATE TABLE IF NOT EXISTS images (
     id text PRIMARY KEY,
     mime text NOT NULL,
     data bytea NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now()
   )`
).catch((e) => console.error('images jadvali:', e.message));

async function extractImages(val) {
  if (!val || !Array.isArray(val.products)) return val;
  await imgReady;
  for (const p of val.products) {
    const m = typeof p.image === 'string' ? DATA_IMG.exec(p.image) : null;
    if (!m) continue;
    const buf = Buffer.from(m[2], 'base64');
    const id = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24);
    await pool.query(
      'INSERT INTO images (id, mime, data) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING',
      [id, m[1], buf]
    );
    p.image = '/api/img/' + id;
  }
  return val;
}

app.get('/api/img/:id', async (req, res) => {
  const id = req.params.id;
  if (!/^[a-f0-9]{24}$/.test(id)) return res.status(400).end();
  try {
    await imgReady;
    const { rows } = await pool.query('SELECT mime, data FROM images WHERE id = $1', [id]);
    if (!rows.length) return res.status(404).end();
    res.set('Content-Type', rows[0].mime);
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(rows[0].data);
  } catch (e) {
    console.error('img:', e.message);
    res.status(500).end();
  }
});

app.put('/api/store/:key', async (req, res) => {
  const { key } = req.params;
  if (!KEYS.has(key)) return res.status(400).json({ error: 'bad key' });
  try {
    await pool.query(
      `INSERT INTO kv (key, value, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, JSON.stringify(key === 'crm_extra' ? await extractImages(req.body) : req.body)]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error(e.message);
    res.status(500).json({ error: 'db' });
  }
});

// ---------- Hujjatlar: Amazon S3 (kalit yo'q, EC2 IAM role orqali) ----------
const s3 = new S3Client({ region: process.env.AWS_REGION || 'eu-north-1' });
const BUCKET = process.env.S3_BUCKET;
const MAX_FILE = 10 * 1024 * 1024;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const KEY_RE = /^customers\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9._-]{1,220}$/;
const EXT_OK = /\.(pdf|png|jpe?g|docx?|xlsx?|txt)$/i;
const safeName = (n) => String(n || 'file').replace(/[^A-Za-z0-9._-]/g, '_').slice(-120);
const needS3 = (req, res, next) => (BUCKET ? next() : res.status(503).json({ error: 'S3 sozlanmagan' }));

app.get('/api/files', needS3, async (req, res) => {
  const cid = String(req.query.customer || '');
  if (!ID_RE.test(cid)) return res.status(400).json({ error: 'bad customer' });
  try {
    const out = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: `customers/${cid}/` }));
    res.json((out.Contents || []).map((o) => ({
      key: o.Key, size: o.Size, name: o.Key.split('/').pop().replace(/^\d+__/, '')
    })));
  } catch (e) { console.error('S3 list:', e.message); res.status(500).json({ error: 's3' }); }
});

app.post('/api/files', needS3, express.raw({ type: () => true, limit: MAX_FILE }), async (req, res) => {
  const cid = String(req.query.customer || '');
  const name = safeName(req.query.name);
  if (!ID_RE.test(cid) || !EXT_OK.test(name)) return res.status(400).json({ error: 'bad request' });
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'empty' });
  const key = `customers/${cid}/${Date.now()}__${name}`;
  try {
    await s3.send(new PutObjectCommand({
      Bucket: BUCKET, Key: key, Body: req.body,
      ContentType: req.headers['content-type'] || 'application/octet-stream'
    }));
    res.json({ ok: true, key });
  } catch (e) { console.error('S3 put:', e.message); res.status(500).json({ error: 's3' }); }
});

app.get('/api/files/download', needS3, async (req, res) => {
  const key = String(req.query.key || '');
  if (!KEY_RE.test(key)) return res.status(400).json({ error: 'bad key' });
  try {
    const out = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
    res.set('Content-Type', out.ContentType || 'application/octet-stream');
    res.set('Content-Disposition', `attachment; filename="${key.split('/').pop().replace(/^\d+__/, '')}"`);
    res.set('X-Content-Type-Options', 'nosniff');
    out.Body.pipe(res);
  } catch (e) { console.error('S3 get:', e.message); res.status(404).json({ error: 'not found' }); }
});

app.delete('/api/files', needS3, async (req, res) => {
  const key = String(req.query.key || '');
  if (!KEY_RE.test(key)) return res.status(400).json({ error: 'bad key' });
  try {
    await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
    res.json({ ok: true });
  } catch (e) { console.error('S3 del:', e.message); res.status(500).json({ error: 's3' }); }
});

(async () => {
  try {
    await pool.query(
      `CREATE TABLE IF NOT EXISTS kv (
         key text PRIMARY KEY,
         value jsonb NOT NULL,
         updated_at timestamptz NOT NULL DEFAULT now()
       )`
    );
    console.log('Bazaga ulandi, jadval tayyor');
  } catch (e) {
    console.error('Bazaga ulanib bo\'lmadi:', e.message);
  }
  const port = Number(process.env.PORT) || 3000;
  // Faqat ichki: tashqaridan nginx orqali kiriladi
  app.listen(port, '127.0.0.1', () => console.log('Server: http://127.0.0.1:' + port));
})();
