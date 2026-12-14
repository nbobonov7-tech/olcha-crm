// Rol ruxsatlari testlari: node --test
const test = require('node:test');
const assert = require('node:assert');
const { applyChanges, RULES, hashPassword, checkPassword } = require('../server');

const admin = { id: 'a1', role: 'admin' };
const op1 = { id: 'o1', role: 'operator' };
const op2 = { id: 'o2', role: 'operator' };
const customers = [
  { id: 'c1', name: 'Ali', operatorId: 'o1' },
  { id: 'c2', name: 'Vali', operatorId: 'o2' }
];

test('parol xeshlanadi va tekshiriladi', () => {
  const h = hashPassword('maxfiy123');
  assert.ok(h.startsWith('scrypt$'));
  assert.ok(!h.includes('maxfiy123'));
  assert.ok(checkPassword('maxfiy123', h));
  assert.ok(!checkPassword('notogri', h));
});

test("operator faqat o'z mijozini tahrirlaydi", () => {
  const body = { items: [{ ...customers[0], name: 'Ali 2' }, { ...customers[1], name: 'Vali 2' }], deleted: [] };
  const r = applyChanges(customers, body, RULES.customers, { u: op1 });
  assert.strictEqual(r.rejected, 1);
  assert.strictEqual(r.list.find((c) => c.id === 'c1').name, 'Ali 2');
  assert.strictEqual(r.list.find((c) => c.id === 'c2').name, 'Vali');
});

test("operator mijozni boshqa operatorga o'tkaza olmaydi", () => {
  const r = applyChanges(customers, { items: [{ ...customers[0], operatorId: 'o2' }] }, RULES.customers, { u: op1 });
  assert.strictEqual(r.rejected, 1);
});

test("mijozni faqat admin o'chiradi", () => {
  assert.strictEqual(applyChanges(customers, { deleted: ['c1'] }, RULES.customers, { u: op1 }).list.length, 2);
  assert.strictEqual(applyChanges(customers, { deleted: ['c1'] }, RULES.customers, { u: admin }).list.length, 1);
});

test("o'zgarmagan yozuvlar rad etilmaydi", () => {
  const r = applyChanges(customers, { items: customers }, RULES.customers, { u: op1 });
  assert.strictEqual(r.rejected, 0);
});

test('admin sotmaydi: buyurtma kirita olmaydi', () => {
  const own = new Set();
  const r = applyChanges([], { items: [{ id: 'x1', customerId: 'c1', qty: 1 }] }, RULES.orders, { u: admin, own });
  assert.strictEqual(r.rejected, 1);
  assert.strictEqual(r.list.length, 0);
});

test("operator faqat o'z mijoziga buyurtma kiritadi", () => {
  const own = new Set(['c1']);
  const ok = applyChanges([], { items: [{ id: 'x1', customerId: 'c1', qty: 1 }] }, RULES.orders, { u: op1, own });
  assert.strictEqual(ok.list.length, 1);
  const bad = applyChanges([], { items: [{ id: 'x2', customerId: 'c2', qty: 1 }] }, RULES.orders, { u: op1, own });
  assert.strictEqual(bad.rejected, 1);
});

test('mahsulotni faqat admin qo\'shadi', () => {
  const p = { id: 'p1', name: 'Smartfon', price: 100 };
  assert.strictEqual(applyChanges([], { items: [p] }, RULES.products, { u: op1 }).rejected, 1);
  assert.strictEqual(applyChanges([], { items: [p] }, RULES.products, { u: admin }).list.length, 1);
});

test("to'lov: faqat o'z buyurtmasiga, o'zgartirib bo'lmaydi", () => {
  const ctx = { u: op1, ownOrders: new Set(['x1']) };
  const pay = { id: 'y1', orderId: 'x1', amount: 5000 };
  const r1 = applyChanges([], { items: [pay] }, RULES.payments, ctx);
  assert.strictEqual(r1.list.length, 1);
  const r2 = applyChanges(r1.list, { items: [{ ...pay, amount: 1 }] }, RULES.payments, ctx);
  assert.strictEqual(r2.rejected, 1);
  const r3 = applyChanges([], { items: [{ id: 'y2', orderId: 'x9', amount: 5 }] }, RULES.payments, ctx);
  assert.strictEqual(r3.rejected, 1);
});

test("operator boshqa operatorning eslatmasini o'chira olmaydi", () => {
  const tasks = [{ id: 't1', operatorId: 'o2' }];
  assert.strictEqual(applyChanges(tasks, { deleted: ['t1'] }, RULES.tasks, { u: op1 }).rejected, 1);
  assert.strictEqual(applyChanges(tasks, { deleted: ['t1'] }, RULES.tasks, { u: op2 }).list.length, 0);
});
