/* ============================================================
   Olcha CRM — server (Node.js + Express)
   - Ma'lumotlar: Amazon RDS (PostgreSQL), "kv" jadvali (JSONB)
   - Hujjatlar:   Amazon S3 (EC2 IAM role orqali, kalitsiz)
   - Xavfsizlik:  parollar scrypt xeshida, sessiya HttpOnly cookie'da,
                  rol ruxsatlari HAR BIR yozuv uchun serverda tekshiriladi
   ============================================================ */
const express = require('express');
const { Pool } = require('pg');
const path = require('path');
const crypto = require('crypto');
const {
  S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command
} = require('@aws-sdk/client-s3');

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
app.disable('x-powered-by');
app.set('trust proxy', 'loopback'); // nginx orqali keladi
app.use(express.json({ limit: '5mb' }));
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin'
  });
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html' }));
// API javoblari brauzer keshida saqlanmaydi (umumiy kompyuterda boshqa foydalanuvchi ko'rmasin)
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// ---------- Baza: kalit-qiymat ombori ----------
async function kvGet(key, def) {
  const { rows } = await pool.query('SELECT value FROM kv WHERE key = $1', [key]);
  return rows.length ? rows[0].value : def;
}
async function kvSet(key, value, client = pool) {
  await client.query(
    `INSERT INTO kv (key, value, updated_at) VALUES ($1, $2::jsonb, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, JSON.stringify(value)]
  );
}

// ---------- Parollar (scrypt) ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function checkPassword(pw, stored) {
  const [alg, saltHex, hashHex] = String(stored || '').split('$');
  if (alg !== 'scrypt' || !saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), 32);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}
const publicUser = (u) => ({ id: u.id, name: u.name, login: u.login, role: u.role });
const newId = () => Date.now().toString(36) + crypto.randomBytes(4).toString('hex');

// ---------- Sessiyalar (xotirada; server qayta ishga tushsa, qayta kiriladi) ----------
const SESSION_TTL = 12 * 60 * 60 * 1000; // 12 soat
const sessions = new Map(); // token -> { userId, exp }
function readCookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}
function setSessionCookie(res, token, maxAgeMs) {
  res.set('Set-Cookie',
    `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}`);
}
async function auth(req, res, next) {
  const token = readCookie(req, 'sid');
  const s = token && sessions.get(token);
  if (!s || s.exp < Date.now()) {
    if (token) sessions.delete(token);
    return res.status(401).json({ error: 'auth' });
  }
  try {
    const users = await kvGet('crm_users', []);
    const u = users.find((x) => x.id === s.userId);
    if (!u) { sessions.delete(token); return res.status(401).json({ error: 'auth' }); }
    s.exp = Date.now() + SESSION_TTL; // faol foydalanuvchi uchun uzaytiriladi
    req.user = u;
    req.token = token;
    next();
  } catch (e) { console.error('auth:', e.message); res.status(500).json({ error: 'db' }); }
}
const adminOnly = (req, res, next) => (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'forbidden' }));

// ---------- Login urinishlarini cheklash (IP bo'yicha: 15 daqiqada 10 ta xato) ----------
const fails = new Map();
function tooManyFails(ip) {
  const f = fails.get(ip);
  return f && f.n >= 10 && Date.now() - f.t < 15 * 60 * 1000;
}
function addFail(ip) {
  const f = fails.get(ip);
  if (!f || Date.now() - f.t > 15 * 60 * 1000) fails.set(ip, { n: 1, t: Date.now() });
  else f.n++;
}

// ---------- Ochiq manzillar ----------
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, db: 'connected' });
  } catch (e) {
    console.error('DB xatosi:', e.message);
    res.status(500).json({ ok: false, db: 'error' });
  }
});

app.post('/api/login', async (req, res) => {
  const ip = req.ip;
  if (tooManyFails(ip)) return res.status(429).json({ error: "Juda ko'p urinish. 15 daqiqadan keyin qayta urining." });
  const login = String((req.body && req.body.login) || '').trim().toLowerCase();
  const password = String((req.body && req.body.password) || '');
  try {
    const users = await kvGet('crm_users', []);
    const u = users.find((x) => String(x.login).toLowerCase() === login);
    if (!u || !checkPassword(password, u.passHash)) {
      addFail(ip);
      return res.status(401).json({ error: "Login yoki parol noto'g'ri" });
    }
    fails.delete(ip);
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, { userId: u.id, exp: Date.now() + SESSION_TTL });
    setSessionCookie(res, token, SESSION_TTL);
    res.json({ ok: true, user: publicUser(u) });
  } catch (e) { console.error('login:', e.message); res.status(500).json({ error: 'db' }); }
});

// ---------- Shundan keyingi barcha /api manzillar faqat kirgan foydalanuvchi uchun ----------
app.use('/api', auth);

app.post('/api/logout', (req, res) => {
  sessions.delete(req.token);
  setSessionCookie(res, '', 0);
  res.json({ ok: true });
});

// ---------- Ma'lumotlar: o'qish (operator faqat o'zinikini oladi) ----------
const isAdmin = (u) => u.role === 'admin';
const ownCustomerIds = (customers, u) => new Set(customers.filter((c) => c.operatorId === u.id).map((c) => c.id));

app.get('/api/store', async (req, res) => {
  const u = req.user;
  try {
    const users = await kvGet('crm_users', []);
    const customers = await kvGet('crm_customers', []);
    const tasks = await kvGet('crm_tasks', []);
    const extra = await kvGet('crm_extra', { products: [], orders: [], payments: [] });
    if (isAdmin(u)) {
      return res.json({
        me: publicUser(u),
        crm_users: users.map(publicUser),
        crm_customers: customers, crm_tasks: tasks, crm_extra: extra
      });
    }
    const own = ownCustomerIds(customers, u);
    const orders = (extra.orders || []).filter((o) => own.has(o.customerId));
    const orderIds = new Set(orders.map((o) => o.id));
    res.json({
      me: publicUser(u),
      // operator boshqalarning loginini ko'rmaydi, faqat ism va rolni
      crm_users: users.map((x) => ({ id: x.id, name: x.name, role: x.role })),
      crm_customers: customers.filter((c) => own.has(c.id)),
      crm_tasks: tasks.filter((t) => t.operatorId === u.id),
      crm_extra: {
        products: extra.products || [],
        orders,
        payments: (extra.payments || []).filter((p) => orderIds.has(p.orderId))
      }
    });
  } catch (e) { console.error('store:', e.message); res.status(500).json({ error: 'db' }); }
});

// ---------- Ma'lumotlar: yozish ----------
// Mijoz faqat o'zgargan yozuvlarni (items) va o'chirilganlar ro'yxatini (deleted) yuboradi.
// Server har bir yozuvga rol qoidasini qo'llaydi; ruxsatsizlari "rejected" bo'lib qaytadi.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function applyChanges(current, body, rules, ctx) {
  const items = Array.isArray(body && body.items) ? body.items : [];
  const deleted = Array.isArray(body && body.deleted) ? body.deleted.map(String) : [];
  const byId = new Map(current.map((x) => [x.id, x]));
  let rejected = 0;
  for (const it of items) {
    if (!it || typeof it !== 'object' || typeof it.id !== 'string') { rejected++; continue; }
    const old = byId.get(it.id);
    if (old && same(old, it)) continue;
    if (rules.canWrite(ctx, it, old)) byId.set(it.id, it);
    else rejected++;
  }
  for (const id of deleted) {
    const old = byId.get(id);
    if (!old) continue;
    if (rules.canDelete(ctx, old)) byId.delete(id);
    else rejected++;
  }
  return { list: [...byId.values()], rejected };
}
const RULES = {
  customers: {
    canWrite: ({ u }, it, old) => isAdmin(u) ||
      (it.operatorId === u.id && (!old || old.operatorId === u.id)),
    canDelete: ({ u }) => isAdmin(u)
  },
  tasks: {
    canWrite: ({ u }, it, old) => isAdmin(u) ||
      (it.operatorId === u.id && (!old || old.operatorId === u.id)),
    canDelete: ({ u }, old) => isAdmin(u) || old.operatorId === u.id
  },
  products: {
    canWrite: ({ u }) => isAdmin(u), // katalog faqat admin
    canDelete: ({ u }, old) => isAdmin(u)
  },
  orders: {
    // Admin sotmaydi: buyurtmani faqat mijozning operatori kiritadi/yuritadi
    canWrite: ({ u, own }, it, old) => !isAdmin(u) && own.has(it.customerId) && (!old || own.has(old.customerId)),
    canDelete: ({ u }) => isAdmin(u)
  },
  payments: {
    canWrite: ({ u, ownOrders }, it, old) => !isAdmin(u) && !old && ownOrders.has(it.orderId) && +it.amount > 0,
    canDelete: ({ u }) => isAdmin(u)
  }
};

app.put('/api/store/:key', async (req, res) => {
  const { key } = req.params;
  const u = req.user;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(4242)'); // yozuvlar navbat bilan
    const get = async (k, def) => {
      const { rows } = await client.query('SELECT value FROM kv WHERE key = $1', [k]);
      return rows.length ? rows[0].value : def;
    };
    let rejected = 0;
    if (key === 'crm_customers' || key === 'crm_tasks') {
      const cur = await get(key, []);
      const r = applyChanges(cur, req.body, key === 'crm_customers' ? RULES.customers : RULES.tasks, { u });
      rejected = r.rejected;
      await kvSet(key, r.list, client);
    } else if (key === 'crm_extra') {
      const customers = await get('crm_customers', []);
      const cur = await get('crm_extra', { products: [], orders: [], payments: [] });
      const own = ownCustomerIds(customers, u);
      const ctx = { u, own };
      const p = applyChanges(cur.products || [], req.body && req.body.products, RULES.products, ctx);
      const o = applyChanges(cur.orders || [], req.body && req.body.orders, RULES.orders, ctx);
      ctx.ownOrders = new Set(o.list.filter((x) => own.has(x.customerId)).map((x) => x.id));
      const pay = applyChanges(cur.payments || [], req.body && req.body.payments, RULES.payments, ctx);
      for (const prod of p.list) await extractImage(prod, client);
      rejected = p.rejected + o.rejected + pay.rejected;
      await kvSet('crm_extra', { products: p.list, orders: o.list, payments: pay.list }, client);
    } else {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'bad key' }); // crm_users bu yerdan yozilmaydi
    }
    await client.query('COMMIT');
    if (rejected) console.warn(`ruxsatsiz yozuvlar: ${u.login} ${key} x${rejected}`);
    res.json({ ok: true, rejected });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('store put:', e.message);
    res.status(500).json({ error: 'db' });
  } finally { client.release(); }
});

// Zaxiradan tiklash (faqat admin): mijozlar, eslatmalar va savdo ma'lumotlari to'liq almashtiriladi.
// Foydalanuvchilar va parollar zaxiradan tiklanmaydi.
app.post('/api/restore', adminOnly, async (req, res) => {
  const d = req.body || {};
  const arr = (x) => (Array.isArray(x) ? x.filter((i) => i && typeof i.id === 'string') : null);
  const customers = arr(d.customers), tasks = arr(d.tasks);
  const extra = d.extra || {};
  if (!customers || !tasks) return res.status(400).json({ error: "Fayl noto'g'ri" });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(4242)');
    const products = arr(extra.products) || [];
    for (const p of products) await extractImage(p, client);
    await kvSet('crm_customers', customers, client);
    await kvSet('crm_tasks', tasks, client);
    await kvSet('crm_extra', { products, orders: arr(extra.orders) || [], payments: arr(extra.payments) || [] }, client);
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('restore:', e.message);
    res.status(500).json({ error: 'db' });
  } finally { client.release(); }
});

// ---------- Mahsulot rasmlari: bazadagi alohida jadval ----------
const DATA_IMG = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/;
async function extractImage(p, client) {
  const m = typeof p.image === 'string' ? DATA_IMG.exec(p.image) : null;
  if (!m) return;
  const buf = Buffer.from(m[2], 'base64');
  const id = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24);
  await client.query(
    'INSERT INTO images (id, mime, data) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING',
    [id, m[1], buf]
  );
  p.image = '/api/img/' + id;
}
app.get('/api/img/:id', async (req, res) => {
  const id = req.params.id;
  if (!/^[a-f0-9]{24}$/.test(id)) return res.status(400).end();
  try {
    const { rows } = await pool.query('SELECT mime, data FROM images WHERE id = $1', [id]);
    if (!rows.length) return res.status(404).end();
    res.set('Content-Type', rows[0].mime);
    res.set('Cache-Control', 'private, max-age=31536000, immutable');
    res.send(rows[0].data);
  } catch (e) { console.error('img:', e.message); res.status(500).end(); }
});

// ---------- Foydalanuvchilar (faqat server orqali, parol xeshi hech qachon brauzerga chiqmaydi) ----------
async function saveUsersTx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(4243)');
    const { rows } = await client.query("SELECT value FROM kv WHERE key = 'crm_users'");
    const users = rows.length ? rows[0].value : [];
    const out = await fn(users);
    if (out && out.error) { await client.query('ROLLBACK'); return out; }
    await kvSet('crm_users', users, client);
    await client.query('COMMIT');
    return { users: users.map(publicUser) };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}
const validPass = (p) => typeof p === 'string' && p.length >= 8;
const PASS_RULE = "Parol kamida 8 belgidan iborat bo'lsin";

app.post('/api/users', adminOnly, async (req, res) => {
  const name = String(req.body.name || '').trim();
  const login = String(req.body.login || '').trim().toLowerCase();
  const password = req.body.password;
  if (!name || !/^[a-z0-9._-]{3,32}$/.test(login)) return res.status(400).json({ error: "Ism va login (3-32 belgi: a-z, 0-9, . _ -) kerak" });
  if (!validPass(password)) return res.status(400).json({ error: PASS_RULE });
  try {
    const r = await saveUsersTx((users) => {
      if (users.some((x) => String(x.login).toLowerCase() === login)) return { error: 'Bunday login mavjud' };
      users.push({ id: newId(), name, login, role: 'operator', passHash: hashPassword(password) });
    });
    if (r.error) return res.status(400).json(r);
    res.json(r);
  } catch (e) { console.error('users:', e.message); res.status(500).json({ error: 'db' }); }
});

app.post('/api/users/:id/password', adminOnly, async (req, res) => {
  if (!validPass(req.body.password)) return res.status(400).json({ error: PASS_RULE });
  try {
    const r = await saveUsersTx((users) => {
      const t = users.find((x) => x.id === req.params.id);
      if (!t) return { error: 'Topilmadi' };
      t.passHash = hashPassword(req.body.password);
    });
    if (r.error) return res.status(404).json(r);
    // parol almashgach, o'sha foydalanuvchining eski sessiyalari yopiladi
    for (const [tok, s] of sessions) if (s.userId === req.params.id && tok !== req.token) sessions.delete(tok);
    res.json(r);
  } catch (e) { console.error('users:', e.message); res.status(500).json({ error: 'db' }); }
});

app.delete('/api/users/:id', adminOnly, async (req, res) => {
  const id = req.params.id;
  if (id === req.user.id) return res.status(400).json({ error: "O'zingizni o'chira olmaysiz" });
  try {
    const customers = await kvGet('crm_customers', []);
    if (customers.some((c) => c.operatorId === id)) {
      return res.status(400).json({ error: 'Bu operatorda mijozlar bor. Avval ularni boshqa operatorga biriktiring.' });
    }
    const r = await saveUsersTx((users) => {
      const i = users.findIndex((x) => x.id === id);
      if (i < 0) return { error: 'Topilmadi' };
      users.splice(i, 1);
    });
    if (r.error) return res.status(404).json(r);
    for (const [tok, s] of sessions) if (s.userId === id) sessions.delete(tok);
    res.json(r);
  } catch (e) { console.error('users:', e.message); res.status(500).json({ error: 'db' }); }
});

app.post('/api/password', async (req, res) => {
  const { oldPassword, newPassword } = req.body || {};
  if (!checkPassword(oldPassword, req.user.passHash)) return res.status(400).json({ error: "Joriy parol noto'g'ri" });
  if (!validPass(newPassword)) return res.status(400).json({ error: PASS_RULE });
  try {
    await saveUsersTx((users) => {
      const t = users.find((x) => x.id === req.user.id);
      t.passHash = hashPassword(newPassword);
    });
    for (const [tok, s] of sessions) if (s.userId === req.user.id && tok !== req.token) sessions.delete(tok);
    res.json({ ok: true });
  } catch (e) { console.error('password:', e.message); res.status(500).json({ error: 'db' }); }
});

// ---------- Hujjatlar: Amazon S3 (kalit yo'q, EC2 IAM role orqali) ----------
const s3 = new S3Client({ region: process.env.AWS_REGION || 'eu-north-1' });
const BUCKET = process.env.S3_BUCKET;
const MAX_FILE = 10 * 1024 * 1024;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const KEY_RE = /^customers\/([A-Za-z0-9_-]{1,64})\/[A-Za-z0-9._-]{1,220}$/;
const EXT_OK = /\.(pdf|png|jpe?g|docx?|xlsx?|txt)$/i;
const safeName = (n) => String(n || 'file').replace(/[^A-Za-z0-9._-]/g, '_').slice(-120);
const needS3 = (req, res, next) => (BUCKET ? next() : res.status(503).json({ error: 'S3 sozlanmagan' }));
// Mijozning hujjatiga faqat admin yoki o'sha mijozning operatori kira oladi
async function canSeeCustomer(u, cid) {
  if (isAdmin(u)) return true;
  const customers = await kvGet('crm_customers', []);
  const c = customers.find((x) => x.id === cid);
  return !!c && c.operatorId === u.id;
}

app.get('/api/files', needS3, async (req, res) => {
  const cid = String(req.query.customer || '');
  if (!ID_RE.test(cid)) return res.status(400).json({ error: 'bad customer' });
  try {
    if (!(await canSeeCustomer(req.user, cid))) return res.status(403).json({ error: 'forbidden' });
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
  try {
    if (!(await canSeeCustomer(req.user, cid))) return res.status(403).json({ error: 'forbidden' });
    const key = `customers/${cid}/${Date.now()}__${name}`;
    await s3.send(new PutObjectCommand({
      Bucket: BUCKET, Key: key, Body: req.body,
      ContentType: req.headers['content-type'] || 'application/octet-stream'
    }));
    res.json({ ok: true, key });
  } catch (e) { console.error('S3 put:', e.message); res.status(500).json({ error: 's3' }); }
});

app.get('/api/files/download', needS3, async (req, res) => {
  const key = String(req.query.key || '');
  const m = KEY_RE.exec(key);
  if (!m) return res.status(400).json({ error: 'bad key' });
  try {
    if (!(await canSeeCustomer(req.user, m[1]))) return res.status(403).json({ error: 'forbidden' });
    const out = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
    res.set('Content-Type', out.ContentType || 'application/octet-stream');
    res.set('Content-Disposition', `attachment; filename="${key.split('/').pop().replace(/^\d+__/, '')}"`);
    out.Body.pipe(res);
  } catch (e) { console.error('S3 get:', e.message); res.status(404).json({ error: 'not found' }); }
});

app.delete('/api/files', needS3, adminOnly, async (req, res) => {
  const key = String(req.query.key || '');
  if (!KEY_RE.test(key)) return res.status(400).json({ error: 'bad key' });
  try {
    await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
    res.json({ ok: true });
  } catch (e) { console.error('S3 del:', e.message); res.status(500).json({ error: 's3' }); }
});

// ---------- Ishga tushirish ----------
// Eski ma'lumotni yangilash: ochiq parollar → scrypt xeshi; "Menejer" → "Admin"
async function migrateUsers() {
  const users = await kvGet('crm_users', null);
  if (!users || !users.length) {
    const pw = process.env.ADMIN_INITIAL_PASSWORD || crypto.randomBytes(9).toString('base64url');
    await kvSet('crm_users', [{ id: newId(), name: 'Admin', login: 'admin', role: 'admin', passHash: hashPassword(pw) }]);
    console.log(process.env.ADMIN_INITIAL_PASSWORD
      ? 'Admin yaratildi (parol: ADMIN_INITIAL_PASSWORD)'
      : `Admin yaratildi. Login: admin, vaqtinchalik parol: ${pw}  — kirgach almashtiring!`);
    return;
  }
  let changed = false;
  for (const u of users) {
    if (typeof u.password === 'string') { u.passHash = hashPassword(u.password); delete u.password; changed = true; }
    if (u.role === 'admin' && u.name === 'Menejer') { u.name = 'Admin'; changed = true; }
  }
  if (changed) { await kvSet('crm_users', users); console.log('Foydalanuvchilar yangilandi (parollar xeshlandi)'); }
}

if (require.main === module) {
  (async () => {
    try {
      await pool.query(`CREATE TABLE IF NOT EXISTS kv (
        key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`);
      await pool.query(`CREATE TABLE IF NOT EXISTS images (
        id text PRIMARY KEY, mime text NOT NULL, data bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
      await migrateUsers();
      console.log('Bazaga ulandi, jadvallar tayyor');
    } catch (e) {
      console.error("Bazaga ulanib bo'lmadi:", e.message);
    }
    const port = Number(process.env.PORT) || 3000;
    // Faqat ichki: tashqaridan nginx (HTTPS) orqali kiriladi
    app.listen(port, '127.0.0.1', () => console.log('Server: http://127.0.0.1:' + port));
  })();
}

module.exports = { app, pool, hashPassword, checkPassword, applyChanges, RULES, kvGet, kvSet };
