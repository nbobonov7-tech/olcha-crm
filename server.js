const express = require('express');
const { Pool } = require('pg');
const path = require('path');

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

app.put('/api/store/:key', async (req, res) => {
  const { key } = req.params;
  if (!KEYS.has(key)) return res.status(400).json({ error: 'bad key' });
  try {
    await pool.query(
      `INSERT INTO kv (key, value, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, JSON.stringify(req.body)]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error(e.message);
    res.status(500).json({ error: 'db' });
  }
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
