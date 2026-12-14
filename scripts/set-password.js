// Foydalanuvchi parolini serverda tiklash (masalan, admin parolini unutganda).
// Ishlatish (EC2 da, loyiha papkasida):
//   node --env-file=.env scripts/set-password.js admin
// Yangi parol klaviaturadan so'raladi va hech qayerda ochiq saqlanmaydi.
const readline = require('readline');
const { pool, kvGet, kvSet, hashPassword } = require('../server');

(async () => {
  const login = String(process.argv[2] || '').toLowerCase();
  if (!login) { console.error('Ishlatish: node --env-file=.env scripts/set-password.js <login>'); process.exit(1); }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const pw = await new Promise((r) => rl.question('Yangi parol (kamida 8 belgi): ', r));
  rl.close();
  if (pw.length < 8) { console.error('Parol juda qisqa'); process.exit(1); }
  const users = await kvGet('crm_users', []);
  const u = users.find((x) => String(x.login).toLowerCase() === login);
  if (!u) { console.error('Bunday login yo\'q'); process.exit(1); }
  u.passHash = hashPassword(pw);
  delete u.password;
  await kvSet('crm_users', users);
  console.log(`"${u.login}" paroli yangilandi. Server ishlayotgan bo'lsa, eski sessiyalar 12 soatda tugaydi.`);
  await pool.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
