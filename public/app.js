/* ============================================================
   Olcha CRM — kampaniya mijozlari uchun CRM (3-versiya)
   Ma'lumotlar brauzerning localStorage xotirasida saqlanadi.
   ============================================================ */
(function () {
  'use strict';
  // ---------- Sozlamalar ----------
  const STATUSES = {
    yangi: 'Yangi',
    aloqada: 'Aloqada',
    qiziqdi: 'Qiziqdi',
    sotib_oldi: 'Sotib oldi',
    rad_etdi: 'Rad etdi'
  };
  const SOURCES = ['Instagram', 'Telegram', 'Sayt'];
  const ROLES = { admin: 'Admin', operator: 'Operator' };
  const PAGE_SIZE = 15;
  // ---------- Yordamchi funksiyalar ----------
  const $ = (s, r = document) => r.querySelector(s);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const esc = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const pad = (n) => String(n).padStart(2, '0');
  const isoDate = (d) => {
    const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
    return z.toISOString().slice(0, 10);
  };
  const todayISO = () => isoDate(new Date());
  const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return isoDate(d); };
  const fmtDate = (iso) => {
    if (!iso) return '';
    const [y, m, d] = iso.slice(0, 10).split('-');
    return `${d}.${m}.${y}`;
  };
  const fmtDateTime = (iso) => {
    const d = new Date(iso);
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const fmtMoney = (n) => String(Math.round(+n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  function load(key, def) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return v == null ? def : v;
    } catch (e) { return def; }
  }
  // Ma'lumotni serverga (PostgreSQL / RDS) ham yuborish. crm_session faqat brauzerda qoladi.
  function syncToServer(key, val) {
    if (key === 'crm_session') return;
    fetch('/api/store/' + key, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(val)
    }).catch(() => {});
  }
  function save(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); syncToServer(key, val); }
    catch (e) { alert("Ma'lumotni saqlab bo'lmadi (brauzer xotirasi to'lgan bo'lishi mumkin)."); }
  }
  // Telefon raqamini bir xil ko'rinishga keltirish: +998 90 123 45 67
  function normalizePhone(raw) {
    let d = String(raw).replace(/\D/g, '');
    if (d.length === 9) d = '998' + d;
    if (d.length !== 12 || !d.startsWith('998')) return null;
    return `+998 ${d.slice(3, 5)} ${d.slice(5, 8)} ${d.slice(8, 10)} ${d.slice(10, 12)}`;
  }
  const phoneDigits = (p) => String(p).replace(/\D/g, '');
  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  // ---------- Ma'lumotlar ----------
  const state = {
    users: load('crm_users', null),
    customers: load('crm_customers', []),
    tasks: load('crm_tasks', []),
    sessionId: load('crm_session', null),
    view: 'home',
    f: { q: '', status: '', source: '', operator: '' },
    sort: 'new',
    page: 1,
    period: 'all'
  };
  if (!state.users) {
    state.users = [
      { id: uid(), name: 'Admin', login: 'admin', password: 'admin123', role: 'admin' },
      { id: uid(), name: 'Operator 1', login: 'operator1', password: 'oper123', role: 'operator' }
    ];
    save('crm_users', state.users);
  }
  // Eski boshlang'ich admin ismi "Menejer" → "Admin"
  if (state.users.some((u) => u.role === 'admin' && u.name === 'Menejer')) {
    state.users.forEach((u) => { if (u.role === 'admin' && u.name === 'Menejer') u.name = 'Admin'; });
    save('crm_users', state.users);
  }
  // Eski versiyadagi ma'lumotlarga yangi maydonlarni qo'shish
  function migrate() {
    state.customers.forEach((c) => {
      if (!Array.isArray(c.history)) c.history = [];
      if (c.amount == null) c.amount = 0;
      if (c.note == null) c.note = '';
    });
  }
  migrate();
  const saveUsers = () => save('crm_users', state.users);
  const saveCustomers = () => save('crm_customers', state.customers);
  const saveTasks = () => save('crm_tasks', state.tasks);
  const me = () => state.users.find((u) => u.id === state.sessionId) || null;
  const isAdmin = () => { const u = me(); return !!u && u.role === 'admin'; };
  const operators = () => state.users.filter((u) => u.role === 'operator');
  const userName = (id) => { const u = state.users.find((x) => x.id === id); return u ? u.name : '—'; };
  const findCustomer = (id) => state.customers.find((c) => c.id === id);
  // Operator faqat o'z mijozlarini ko'radi, admin hammasini
  function myCustomers() {
    const u = me();
    if (!u) return [];
    return isAdmin() ? state.customers : state.customers.filter((c) => c.operatorId === u.id);
  }
  function myTasks() {
    const u = me();
    if (!u) return [];
    return isAdmin() ? state.tasks : state.tasks.filter((t) => t.operatorId === u.id);
  }
  const SORTERS = {
    new: (a, b) => b.createdAt.localeCompare(a.createdAt),
    old: (a, b) => a.createdAt.localeCompare(b.createdAt),
    name: (a, b) => a.name.localeCompare(b.name)
  };
  function filteredCustomers() {
    const { q, status, source, operator } = state.f;
    const qt = q.trim().toLowerCase();
    const qd = phoneDigits(q);
    return myCustomers()
      .filter((c) => {
        if (status && c.status !== status) return false;
        if (source && c.source !== source) return false;
        if (operator && c.operatorId !== operator) return false;
        if (qt) {
          const byName = c.name.toLowerCase().includes(qt);
          const byNote = (c.note || '').toLowerCase().includes(qt);
          const byPhone = qd.length > 0 && phoneDigits(c.phone).includes(qd);
          if (!byName && !byNote && !byPhone) return false;
        }
        return true;
      })
      .sort(SORTERS[state.sort] || SORTERS.new);
  }
  function dueCount() {
    const t = todayISO();
    return myTasks().filter((x) => !x.done && x.date <= t).length;
  }
  // Mijoz tarixiga yozuv qo'shish
  function addHistory(c, type, text) {
    if (!Array.isArray(c.history)) c.history = [];
    c.history.push({ at: new Date().toISOString(), by: state.sessionId, type, text });
  }
  // Eng kam mijozi bor operatorni topish (avtomatik taqsimlash)
  function leastLoadedOperator() {
    const ops = operators();
    if (!ops.length) return '';
    let best = ops[0], bestN = Infinity;
    ops.forEach((o) => {
      const n = state.customers.filter((c) => c.operatorId === o.id).length;
      if (n < bestN) { best = o; bestN = n; }
    });
    return best.id;
  }
  function setStatus(c, newStatus) {
    if (c.status === newStatus) return;
    addHistory(c, 'status', `Holat: ${STATUSES[c.status]} → ${STATUSES[newStatus]}`);
    c.status = newStatus;
  }
  // "Sotib oldi" holatini faqat yetkazilgan buyurtma qo'yadi (qo'lda emas)
  function statusError(c, newStatus) {
    const delivered = c ? X.orders.some((o) => o.customerId === c.id && o.status === 'Yetkazildi') : false;
    if (newStatus === 'sotib_oldi' && !delivered && (!c || c.status !== 'sotib_oldi')) {
      return "\"Sotib oldi\" holati buyurtma \"Yetkazildi\" bo'lganda avtomatik qo'yiladi. Avval buyurtma qo'shing.";
    }
    if (delivered && newStatus !== 'sotib_oldi') {
      return "Bu mijozda yetkazilgan buyurtma bor, holatni o'zgartirib bo'lmaydi.";
    }
    return '';
  }
  function assignOperator(c, newId) {
    if (c.operatorId === newId) return;
    addHistory(c, 'assign', `Operator: ${userName(c.operatorId)} → ${userName(newId)}`);
    c.operatorId = newId;
    state.tasks.forEach((t) => { if (t.customerId === c.id) t.operatorId = newId; });
  }
  // ---------- Modal ----------
  function openModal(html) {
    $('#modal-root').innerHTML = `<div class="overlay" data-act="overlay"><div class="modal">${html}</div></div>`;
    const first = $('#modal-root input, #modal-root textarea, #modal-root select');
    if (first) first.focus();
    const fb = $('#files-box');
    if (fb) loadFiles(fb.dataset.id);
  }
  function closeModal() { $('#modal-root').innerHTML = ''; }
  // ---------- Login ----------
  function renderLogin() {
    $('#app').innerHTML = `
      <div class="login-wrap">
        <form class="login-card" id="login-form" autocomplete="off">
          <div class="logo">Olcha CRM</div>
          <p>Tizimga kirish</p>
          <label for="l-login">Login</label>
          <input id="l-login" required autocapitalize="off" autofocus>
          <label for="l-pass">Parol</label>
          <input id="l-pass" type="password" required>
          <div class="error" id="l-err"></div>
          <button class="btn primary block" type="submit">Kirish</button>
          <div class="hint">
            Boshlang'ich akkauntlar:<br>
            Admin — <b>admin</b> / <b>admin123</b><br>
            Operator — <b>operator1</b> / <b>oper123</b><br>
            Kirgandan so'ng parollarni o'zgartiring.
          </div>
        </form>
      </div>`;
  }
  function doLogin(e) {
    e.preventDefault();
    const login = $('#l-login').value.trim().toLowerCase();
    const pass = $('#l-pass').value;
    const u = state.users.find((x) => x.login.toLowerCase() === login && x.password === pass);
    if (!u) { $('#l-err').textContent = "Login yoki parol noto'g'ri"; return; }
    state.sessionId = u.id;
    save('crm_session', u.id);
    state.view = 'home';
    state.page = 1;
    state.f = { q: '', status: '', source: '', operator: '' };
    renderApp();
  }
  function logout() {
    state.sessionId = null;
    localStorage.removeItem('crm_session');
    closeModal();
    renderLogin();
  }
  // ---------- Asosiy qobiq ----------
  function renderApp() {
    const u = me();
    if (!u) { renderLogin(); return; }
    const due = dueCount();
    const nav = [
      ['home', 'Bosh sahifa', 0],
      ['customers', 'Mijozlar', 0],
      ['tasks', 'Eslatmalar', due],
      ['report', 'Hisobot', 0],
      ['sales', 'Sotuvlar', 0],
      ['products', 'Mahsulotlar', 0],
      ['orders', 'Buyurtmalar', 0],
      ['payments', "To'lovlar", 0]
    ];
    if (isAdmin()) nav.push(['staff', 'Xodimlar', 0]);
    if (isAdmin()) nav.push(['users', 'Sozlamalar', 0]);
    $('#app').innerHTML = `
      <div class="layout">
        <aside class="sidebar">
          <div class="brand">Olcha <span>CRM</span></div>
          <nav>
            ${nav.map(([k, label, n]) => `
              <button class="nav-btn ${state.view === k ? 'active' : ''}" data-nav="${k}">
                ${label}${n ? `<span class="badge">${n}</span>` : ''}
              </button>`).join('')}
          </nav>
          <div class="user-box">
            <div><b>${esc(u.name)}</b><small>${ROLES[u.role]}</small></div>
            <div class="ubtns">
              <button class="btn small" data-act="own-pass">Parol</button>
              <button class="btn small" data-act="logout">Chiqish</button>
            </div>
          </div>
        </aside>
        <main id="main"></main>
      </div>`;
    renderMain();
  }
  function renderMain() {
    const main = $('#main');
    if (!main) return;
    if (state.view === 'home') main.innerHTML = viewHome();
    else if (state.view === 'customers') { main.innerHTML = viewCustomers(); renderList(); }
    else if (state.view === 'tasks') main.innerHTML = viewTasks();
    else if (state.view === 'report') main.innerHTML = viewReport();
    else if (state.view === 'users' && isAdmin()) main.innerHTML = viewUsers();
    else if (PAGES[state.view]) main.innerHTML = PAGES[state.view]();
  }
  // ---------- Bosh sahifa ----------
  function viewHome() {
    const u = me();
    const list = myCustomers();
    const today = todayISO();
    const todayNew = list.filter((c) => isoDate(new Date(c.createdAt)) === today).length;
    const fresh = list.filter((c) => c.status === 'yangi').length;
    const bought = list.filter((c) => c.status === 'sotib_oldi');
    const sum = bought.reduce((s, c) => s + (+c.amount || 0), 0);
    const open = myTasks().filter((t) => !t.done && t.date <= today).sort((a, b) => a.date.localeCompare(b.date));
    const recent = list.slice().sort(SORTERS.new).slice(0, 6);
    return `
      <div class="page-head">
        <div><h1>Salom, ${esc(u.name)}!</h1><div class="muted">Bugun: ${fmtDate(today)}</div></div>
        <button class="btn primary" data-act="add-customer">+ Yangi mijoz</button>
      </div>
      <div class="stats">
        <div class="stat"><small>Jami mijozlar</small><b>${list.length}</b></div>
        <div class="stat"><small>Bugun kelgan</small><b>${todayNew}</b></div>
        <div class="stat"><small>Aloqa kutayotgan (Yangi)</small><b style="color:var(--primary)">${fresh}</b></div>
        <div class="stat"><small>Bugungi vazifalar</small><b style="color:var(--warn)">${open.length}</b></div>
        <div class="stat"><small>Sotib oldi</small><b style="color:var(--ok)">${bought.length}</b></div>
        <div class="stat"><small>Sotuv summasi</small><b style="font-size:20px">${fmtMoney(sum)} <small>so'm</small></b></div>
      </div>
      <div class="grid-2">
        <div>
          <div class="group-title" style="margin-top:0">Bugungi va muddati o'tgan eslatmalar (${open.length})</div>
          <div class="card" style="padding:0">
            ${open.length ? open.slice(0, 8).map(taskRow).join('') : `<div class="empty">Bugun uchun vazifa yo'q 🎉</div>`}
          </div>
        </div>
        <div>
          <div class="group-title" style="margin-top:0">Oxirgi mijozlar</div>
          <div class="card" style="padding:0">
            ${recent.length ? recent.map((c) => `
              <div class="mini">
                <div>
                  <button class="link" data-act="history" data-id="${c.id}">${esc(c.name)}</button>
                  <small>${esc(c.phone)} · ${esc(c.source)}</small>
                </div>
                <span class="status st-${c.status}">${STATUSES[c.status]}</span>
              </div>`).join('') : `<div class="empty">Hali mijoz yo'q.<br>"+ Yangi mijoz" tugmasini bosing.</div>`}
          </div>
        </div>
      </div>`;
  }
  // ---------- Mijozlar ----------
  function statusSelectOptions(sel, withAll) {
    return (withAll ? `<option value="">Barcha holatlar</option>` : '') +
      Object.entries(STATUSES).map(([k, v]) => `<option value="${k}" ${sel === k ? 'selected' : ''}>${v}</option>`).join('');
  }
  function sourceOptions(sel, withAll) {
    return (withAll ? `<option value="">Barcha manbalar</option>` : '') +
      SOURCES.map((s) => `<option value="${s}" ${sel === s ? 'selected' : ''}>${s}</option>`).join('');
  }
  function operatorOptions(sel, withAll, withAuto) {
    return (withAll ? `<option value="">Barcha operatorlar</option>` : '') +
      (withAuto ? `<option value="auto" ${sel === 'auto' ? 'selected' : ''}>Avtomatik (eng kam yuklangan)</option>` : '') +
      operators().map((o) => `<option value="${o.id}" ${sel === o.id ? 'selected' : ''}>${esc(o.name)}</option>`).join('');
  }
  function viewCustomers() {
    const f = state.f;
    const sorts = { new: 'Yangilari avval', old: 'Eskilari avval', name: 'Ism bo\'yicha (A–Z)' };
    return `
      <div class="page-head">
        <h1>Mijozlar</h1>
        <div class="btns">
          <button class="btn" data-act="import">⬆ CSV yuklash</button>
          <button class="btn" data-act="export">⬇ Excelga yuklash</button>
          <button class="btn primary" data-act="add-customer">+ Yangi mijoz</button>
        </div>
      </div>
      <div class="filters">
        <input id="f-q" type="search" placeholder="Ism, telefon yoki izoh bo'yicha qidirish..." value="${esc(f.q)}">
        <select id="f-status">${statusSelectOptions(f.status, true)}</select>
        <select id="f-source">${sourceOptions(f.source, true)}</select>
        ${isAdmin() ? `<select id="f-operator">${operatorOptions(f.operator, true, false)}</select>` : ''}
        <select id="f-sort">
          ${Object.entries(sorts).map(([k, v]) => `<option value="${k}" ${state.sort === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
      </div>
      <div id="list"></div>`;
  }
  function renderList() {
    const box = $('#list');
    if (!box) return;
    const list = filteredCustomers();
    if (!list.length) {
      box.innerHTML = `<div class="table-wrap"><div class="empty">Mijozlar topilmadi.<br>"+ Yangi mijoz" tugmasi orqali qo'shing.</div></div>`;
      return;
    }
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    if (state.page > pages) state.page = pages;
    if (state.page < 1) state.page = 1;
    const slice = list.slice((state.page - 1) * PAGE_SIZE, state.page * PAGE_SIZE);
    const admin = isAdmin();
    box.innerHTML = `
      <div class="table-wrap">
        <table class="responsive">
          <thead><tr>
            <th>Mijoz</th><th>Telefon</th><th>Manba</th><th>Holat</th>
            <th>Operator</th><th>Izoh</th><th>Sana</th><th></th>
          </tr></thead>
          <tbody>
            ${slice.map((c) => `
              <tr>
                <td data-label="Mijoz"><button class="link" data-act="history" data-id="${c.id}">${esc(c.name)}</button></td>
                <td data-label="Telefon"><a href="tel:${esc(phoneDigits(c.phone))}">${esc(c.phone)}</a></td>
                <td data-label="Manba">${esc(c.source)}</td>
                <td data-label="Holat">
                  <div>
                    <select data-change="status" data-id="${c.id}">${statusSelectOptions(c.status, false)}</select>
                    ${+c.amount > 0 ? `<span class="amt">${fmtMoney(c.amount)} so'm</span>` : ''}
                    ${debtOf(c.id) > 0 ? `<span class="amt debt">Qarz: ${fmtMoney(debtOf(c.id))} so'm</span>` : ''}
                  </div>
                </td>
                <td data-label="Operator">
                  ${admin
                    ? `<select data-change="operator" data-id="${c.id}">${operatorOptions(c.operatorId, false, false)}</select>`
                    : esc(userName(c.operatorId))}
                </td>
                <td data-label="Izoh" class="note-cell">${esc(c.note)}</td>
                <td data-label="Sana">${fmtDate(c.createdAt)}</td>
                <td class="no-label">
                  <div class="actions">
                    <button class="btn small" data-act="history" data-id="${c.id}">📋 Tarix</button>
                    <button class="btn small" data-act="add-task" data-id="${c.id}">⏰ Eslatma</button>
                    ${admin ? '' : `<button class="btn small" data-act="add-order" data-id="${c.id}">🛒 Buyurtma</button>`}
                    <button class="btn small" data-act="edit-customer" data-id="${c.id}">Tahrirlash</button>
                    ${admin ? `<button class="btn small danger" data-act="del-customer" data-id="${c.id}">O'chirish</button>` : ''}
                  </div>
                </td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
      ${pages > 1 ? `
        <div class="pager">
          <button class="btn small" data-act="page" data-p="${state.page - 1}" ${state.page <= 1 ? 'disabled' : ''}>‹ Oldingi</button>
          <span>${state.page} / ${pages}</span>
          <button class="btn small" data-act="page" data-p="${state.page + 1}" ${state.page >= pages ? 'disabled' : ''}>Keyingi ›</button>
        </div>` : ''}
      <p class="muted">Jami: ${list.length} ta mijoz</p>`;
  }
  function customerForm(c) {
    const edit = !!c;
    const admin = isAdmin();
    const ops = operators();
    return `
      <form id="customer-form" data-id="${edit ? c.id : ''}">
        <h2>${edit ? 'Mijozni tahrirlash' : 'Yangi mijoz'}</h2>
        <label>Ism</label>
        <input id="c-name" required value="${edit ? esc(c.name) : ''}">
        <label>Telefon</label>
        <input id="c-phone" type="tel" required placeholder="90 123 45 67" value="${edit ? esc(c.phone) : ''}">
        <label>Manba</label>
        <select id="c-source">${sourceOptions(edit ? c.source : 'Instagram', false)}</select>
        <label>Holat</label>
        <select id="c-status">${statusSelectOptions(edit ? c.status : 'yangi', false)}</select>
        ${admin ? `
          <label>Operator</label>
          <select id="c-operator" ${ops.length ? '' : 'disabled'}>
            ${ops.length
              ? operatorOptions(edit ? c.operatorId : 'auto', false, !edit)
              : '<option>Avval operator qo\'shing</option>'}
          </select>` : ''}
        <p class="muted" style="margin:6px 0 0">"Sotib oldi" holati va sotuv summasi buyurtma "Yetkazildi" bo'lganda avtomatik qo'yiladi.</p>
        <label>Izoh</label>
        <textarea id="c-note">${edit ? esc(c.note) : ''}</textarea>
        <div class="error" id="c-err"></div>
        <div class="modal-actions">
          <button type="button" class="btn" data-act="close">Bekor qilish</button>
          <button type="submit" class="btn primary">Saqlash</button>
        </div>
      </form>`;
  }
  function submitCustomer(e) {
    e.preventDefault();
    const id = e.target.dataset.id;
    const name = $('#c-name').value.trim();
    const phone = normalizePhone($('#c-phone').value);
    const err = $('#c-err');
    if (!name) { err.textContent = 'Ismni kiriting'; return; }
    if (!phone) { err.textContent = "Telefon raqami noto'g'ri (masalan: 90 123 45 67)"; return; }
    const dup = state.customers.find((c) => c.phone === phone && c.id !== id);
    if (dup) { err.textContent = `Bu raqam allaqachon mavjud: ${dup.name}`; return; }
    let operatorId = '';
    if (isAdmin()) {
      const sel = $('#c-operator');
      operatorId = sel && !sel.disabled ? sel.value : '';
      if (!operatorId) { err.textContent = "Avval operator qo'shing (Sozlamalar bo'limi)"; return; }
      if (operatorId === 'auto') operatorId = leastLoadedOperator();
    }
    const data = {
      name, phone,
      source: $('#c-source').value,
      note: $('#c-note').value.trim()
    };
    const status = $('#c-status').value;
    const stErr = statusError(id ? findCustomer(id) : null, status);
    if (stErr) { err.textContent = stErr; return; }
    if (id) {
      const c = findCustomer(id);
      Object.assign(c, data);
      setStatus(c, status);
      if (isAdmin()) assignOperator(c, operatorId);
    } else {
      const c = {
        id: uid(), ...data, status, amount: 0,
        operatorId: isAdmin() ? operatorId : me().id,
        createdAt: new Date().toISOString(),
        history: []
      };
      addHistory(c, 'create', `Mijoz qo'shildi (manba: ${c.source}, operator: ${userName(c.operatorId)})`);
      state.customers.push(c);
    }
    saveCustomers(); saveTasks();
    closeModal();
    renderMain();
  }
  function deleteCustomer(id) {
    const c = findCustomer(id);
    if (!c || !confirm(`"${c.name}" mijozini o'chirasizmi? Uning eslatmalari va tarixi ham o'chadi.`)) return;
    state.customers = state.customers.filter((x) => x.id !== id);
    state.tasks = state.tasks.filter((t) => t.customerId !== id);
    // Mijozning buyurtmalari va to'lovlari ham o'chadi (yetim yozuvlar qolmasin)
    const oids = new Set(X.orders.filter((o) => o.customerId === id).map((o) => o.id));
    X.orders = X.orders.filter((o) => !oids.has(o.id));
    X.payments = X.payments.filter((p) => !oids.has(p.orderId));
    save('crm_extra', X);
    saveCustomers(); saveTasks();
    renderApp();
  }
  // ---------- Hujjatlar (Amazon S3) ----------
  const fmtSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  async function loadFiles(cid) {
    const box = $('#files-list');
    if (!box) return;
    try {
      const r = await fetch('/api/files?customer=' + encodeURIComponent(cid));
      if (!r.ok) throw new Error('x');
      const list = await r.json();
      box.innerHTML = list.length ? list.map((f) => `
        <div class="file-row">
          <a href="/api/files/download?key=${encodeURIComponent(f.key)}">${esc(f.name)}</a>
          <small>${fmtSize(f.size)}</small>
          <button type="button" class="btn small danger" data-act="del-file" data-id="${esc(cid)}" data-key="${esc(f.key)}">✕</button>
        </div>`).join('') : "Hujjat yo'q";
    } catch (e) { box.textContent = "Hujjatlar serveridan yuklab bo'lmadi"; }
  }
  async function uploadFile(cid) {
    const inp = $('#file-input');
    const f = inp && inp.files[0];
    if (!f) return alert('Avval fayl tanlang');
    if (f.size > 10 * 1024 * 1024) return alert('Fayl 10 MB dan oshmasligi kerak');
    try {
      const r = await fetch('/api/files?customer=' + encodeURIComponent(cid) + '&name=' + encodeURIComponent(f.name), {
        method: 'POST',
        headers: { 'Content-Type': f.type || 'application/octet-stream' },
        body: f
      });
      if (!r.ok) throw new Error('x');
    } catch (e) { return alert("Yuklab bo'lmadi (fayl turi yoki hajmi mos emas, yoki server xatosi)"); }
    const c = findCustomer(cid);
    if (c) { addHistory(c, 'note', 'Hujjat yuklandi: ' + f.name); saveCustomers(); }
    openModal(historyHtml(cid));
  }
  async function deleteFile(key, cid) {
    if (!confirm("Hujjatni o'chirasizmi?")) return;
    try {
      const r = await fetch('/api/files?key=' + encodeURIComponent(key), { method: 'DELETE' });
      if (!r.ok) throw new Error('x');
    } catch (e) { return alert("O'chirib bo'lmadi"); }
    loadFiles(cid);
  }
  // ---------- Mijoz tarixi ----------
  function historyHtml(id) {
    const c = findCustomer(id);
    const items = (c.history || []).slice().reverse();
    return `
      <h2>${esc(c.name)}</h2>
      <div class="meta">
        <a href="tel:${esc(phoneDigits(c.phone))}">${esc(c.phone)}</a>
        <span>· ${esc(c.source)}</span>
        <span class="status st-${c.status}">${STATUSES[c.status]}</span>
        <span>· ${esc(userName(c.operatorId))}</span>
        ${+c.amount > 0 ? `<span class="amt" style="display:inline">${fmtMoney(c.amount)} so'm</span>` : ''}
        ${debtOf(c.id) > 0 ? `<span class="amt debt" style="display:inline">Qarz: ${fmtMoney(debtOf(c.id))} so'm</span>` : ''}
      </div>
      ${ordersBlock(c.id)}
      <div class="card" id="files-box" data-id="${c.id}" style="margin:12px 0">
        <h2>Hujjatlar</h2>
        <div id="files-list" class="muted">Yuklanmoqda...</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
          <input type="file" id="file-input" accept=".pdf,.png,.jpg,.jpeg,.doc,.docx,.xls,.xlsx,.txt">
          <button type="button" class="btn small" data-act="upload-file" data-id="${c.id}">⬆ Hujjat yuklash</button>
        </div>
      </div>
      <form id="note-form" data-id="${c.id}">
        <label>Yangi izoh / qo'ng'iroq natijasi</label>
        <textarea id="n-text" required placeholder="Masalan: Telefon ko'tarmadi, kechqurun qayta qo'ng'iroq qilaman"></textarea>
        <div class="modal-actions" style="margin-top:10px">
          <button type="button" class="btn" data-act="close">Yopish</button>
          <button type="submit" class="btn primary">Izoh qo'shish</button>
        </div>
      </form>
      <h2 style="margin-top:18px">Tarix</h2>
      <div class="timeline">
        ${items.length ? items.map((h) => `
          <div class="tl tl-${esc(h.type)}">
            <div class="tl-top">${fmtDateTime(h.at)} · ${esc(userName(h.by))}</div>
            <div>${esc(h.text)}</div>
          </div>`).join('') : '<div class="muted">Tarix bo\'sh</div>'}
      </div>`;
  }
  function submitNote(e) {
    e.preventDefault();
    const c = findCustomer(e.target.dataset.id);
    const text = $('#n-text').value.trim();
    if (!c || !text) return;
    addHistory(c, 'note', text);
    saveCustomers();
    openModal(historyHtml(c.id));
  }
  // ---------- Excelga yuklash (CSV) ----------
  function csvCell(v) {
    let s = String(v == null ? '' : v).replace(/\r?\n/g, ' ');
    if (/^[=@\-]/.test(s)) s = "'" + s; // formula in'ektsiyasidan himoya
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function exportCSV() {
    const list = filteredCustomers();
    if (!list.length) { alert("Yuklash uchun mijozlar yo'q"); return; }
    const head = ['№', 'Ism', 'Telefon', 'Manba', 'Holat', 'Operator', 'Summa', 'Izoh', "Qo'shilgan sana"];
    const rows = list.map((c, i) => [
      i + 1, c.name, c.phone, c.source, STATUSES[c.status], userName(c.operatorId), c.amount || 0, c.note, fmtDate(c.createdAt)
    ]);
    const csv = 'sep=;\r\n' + [head, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n');
    download(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }), `olcha_mijozlar_${todayISO()}.csv`);
  }
  // ---------- CSV'dan yuklash (import) ----------
  function parseCSV(text) {
    text = text.replace(/^\uFEFF/, '');
    let delim = null;
    const sepM = text.match(/^sep=(.)\r?\n/i);
    if (sepM) { delim = sepM[1]; text = text.slice(sepM[0].length); }
    if (!delim) {
      const first = text.split(/\r?\n/)[0] || '';
      const counts = { ';': 0, ',': 0, '\t': 0 };
      for (const ch of first) if (Object.prototype.hasOwnProperty.call(counts, ch)) counts[ch]++;
      delim = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    }
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cell += '"'; i++; } else q = false;
        } else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) { row.push(cell); cell = ''; }
      else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else if (ch !== '\r') cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim() !== ''));
  }
  function importForm() {
    return `
      <h2>Mijozlarni CSV fayldan yuklash</h2>
      <p class="muted">Ustunlar tartibi: <b>Ism; Telefon; Manba; Izoh</b>. Birinchi qator sarlavha bo'lishi mumkin
        (<i>Ism, Telefon, Manba, Izoh</i>). Excelda "CSV UTF-8" qilib saqlang. Manba: Instagram, Telegram yoki Sayt.
        ${isAdmin() ? 'Mijozlar operatorlarga avtomatik teng taqsimlanadi.' : "Mijozlar o'zingizga biriktiriladi."}
        Telefon raqami takrorlansa, o'tkazib yuboriladi.</p>
      <input type="file" id="import-file" accept=".csv,.txt,text/csv">
      <div id="import-result" class="import-result"></div>
      <div class="modal-actions"><button type="button" class="btn" data-act="close">Yopish</button></div>`;
  }
  function processImport(text) {
    const rows = parseCSV(text);
    if (!rows.length) return "Fayl bo'sh.";
    if (isAdmin() && !operators().length) return "Avval operator qo'shing (Sozlamalar bo'limi).";
    let idx = { name: 0, phone: 1, source: 2, note: 3 };
    const head = rows[0].map((x) => x.trim().toLowerCase());
    const hasHead = head.some((h) => ['ism', 'telefon', 'name', 'phone', 'manba'].includes(h));
    if (hasHead) {
      const find = (...names) => head.findIndex((h) => names.includes(h));
      idx = { name: find('ism', 'name'), phone: find('telefon', 'phone'), source: find('manba', 'source'), note: find('izoh', 'note') };
      rows.shift();
      if (idx.name < 0 || idx.phone < 0) return '"Ism" va "Telefon" ustunlari topilmadi.';
    }
    const existing = new Set(state.customers.map((c) => c.phone));
    let added = 0, dup = 0, bad = 0;
    rows.forEach((r) => {
      const name = (r[idx.name] || '').trim();
      const phone = normalizePhone(r[idx.phone] || '');
      if (!name || !phone) { bad++; return; }
      if (existing.has(phone)) { dup++; return; }
      existing.add(phone);
      const srcRaw = (idx.source >= 0 ? r[idx.source] : '') || '';
      const source = SOURCES.find((s) => s.toLowerCase() === srcRaw.trim().toLowerCase()) || 'Sayt';
      const c = {
        id: uid(), name, phone, source, status: 'yangi',
        note: idx.note >= 0 ? (r[idx.note] || '').trim() : '',
        amount: 0,
        operatorId: isAdmin() ? leastLoadedOperator() : me().id,
        createdAt: new Date().toISOString(),
        history: []
      };
      addHistory(c, 'create', `Mijoz CSV orqali yuklandi (manba: ${source})`);
      state.customers.push(c);
      added++;
    });
    saveCustomers();
    return `✔ ${added} ta mijoz qo'shildi<br>↺ ${dup} ta takroriy raqam o'tkazib yuborildi<br>✖ ${bad} ta qator noto'g'ri (ism yoki telefon xato)`;
  }
  // ---------- Eslatmalar ----------
  function taskForm(customerId) {
    const c = findCustomer(customerId);
    return `
      <form id="task-form" data-customer="${customerId}">
        <h2>Eslatma: ${esc(c.name)}</h2>
        <label>Vazifa</label>
        <input id="t-text" required value="Qayta qo'ng'iroq qilish">
        <label>Sana</label>
        <input id="t-date" type="date" required value="${addDays(1)}">
        <div class="modal-actions">
          <button type="button" class="btn" data-act="close">Bekor qilish</button>
          <button type="submit" class="btn primary">Saqlash</button>
        </div>
      </form>`;
  }
  function submitTask(e) {
    e.preventDefault();
    const customerId = e.target.dataset.customer;
    const c = findCustomer(customerId);
    const text = $('#t-text').value.trim();
    const date = $('#t-date').value;
    state.tasks.push({ id: uid(), customerId, operatorId: c.operatorId, text, date, done: false });
    addHistory(c, 'task', `Eslatma qo'yildi: ${text} (${fmtDate(date)})`);
    saveTasks(); saveCustomers();
    closeModal();
    renderApp();
  }
  function taskRow(t) {
    const c = findCustomer(t.customerId);
    const today = todayISO();
    let cls = '', label = fmtDate(t.date);
    if (!t.done) {
      if (t.date < today) { cls = 'late'; label = "Muddati o'tgan · " + label; }
      else if (t.date === today) { cls = 'today'; label = 'Bugun'; }
    }
    return `
      <div class="task ${t.done ? 'done' : ''}">
        <input type="checkbox" ${t.done ? 'checked' : ''} data-change="task-done" data-id="${t.id}">
        <div class="info">
          <div class="txt">${esc(t.text)}</div>
          <small>${c
            ? `<button class="link" data-act="history" data-id="${c.id}">${esc(c.name)}</button> · <a href="tel:${esc(phoneDigits(c.phone))}">${esc(c.phone)}</a>`
            : "Mijoz o'chirilgan"}${isAdmin() ? ' · ' + esc(userName(t.operatorId)) : ''}</small>
        </div>
        <span class="due ${cls}">${label}</span>
        ${t.done ? '' : `<button class="btn small" data-act="postpone-task" data-id="${t.id}" title="Ertaga qayta eslatish">Ertaga</button>`}
        <button class="btn small danger" data-act="del-task" data-id="${t.id}" title="O'chirish">✕</button>
      </div>`;
  }
  function viewTasks() {
    const today = todayISO();
    const all = myTasks();
    const open = all.filter((t) => !t.done).sort((a, b) => a.date.localeCompare(b.date));
    const late = open.filter((t) => t.date < today);
    const now = open.filter((t) => t.date === today);
    const next = open.filter((t) => t.date > today);
    const done = all.filter((t) => t.done).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20);
    const group = (title, arr) => arr.length
      ? `<div class="group-title">${title} (${arr.length})</div><div class="card" style="padding:0">${arr.map(taskRow).join('')}</div>`
      : '';
    return `
      <div class="page-head"><h1>Eslatmalar</h1></div>
      ${all.length ? '' : `<div class="card empty">Hozircha eslatmalar yo'q.<br>Mijozlar ro'yxatida "⏰ Eslatma" tugmasini bosing.</div>`}
      ${group("Muddati o'tgan", late)}
      ${group('Bugun', now)}
      ${group('Kelgusi', next)}
      ${group('Bajarilgan', done)}`;
  }
  // ---------- Hisobot ----------
  function periodFilter(list) {
    if (state.period === 'all') return list;
    const days = { today: 0, week: 6, month: 29 }[state.period];
    const from = addDays(-days);
    return list.filter((c) => isoDate(new Date(c.createdAt)) >= from);
  }
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const sumAmount = (arr) => arr.filter((c) => c.status === 'sotib_oldi').reduce((s, c) => s + (+c.amount || 0), 0);
  function dailyChart(list) {
    const days = [];
    for (let i = 13; i >= 0; i--) days.push(addDays(-i));
    const counts = days.map((d) => list.filter((c) => isoDate(new Date(c.createdAt)) === d).length);
    const max = Math.max(1, ...counts);
    return `<div class="chart">${days.map((d, i) => `
      <div class="col" title="${fmtDate(d)}: ${counts[i]} ta">
        <span class="v">${counts[i] || ''}</span>
        <div class="bw"><div class="b" style="height:${Math.round((counts[i] / max) * 100)}%"></div></div>
        <span class="l">${d.slice(8, 10)}.${d.slice(5, 7)}</span>
      </div>`).join('')}</div>`;
  }
  function viewReport() {
    const all = myCustomers();
    const list = periodFilter(all);
    const total = list.length;
    const bought = list.filter((c) => c.status === 'sotib_oldi').length;
    const rejected = list.filter((c) => c.status === 'rad_etdi').length;
    const inProgress = total - bought - rejected;
    const sources = SOURCES.map((s) => {
      const arr = list.filter((c) => c.source === s);
      const b = arr.filter((c) => c.status === 'sotib_oldi').length;
      return { s, n: arr.length, b, conv: pct(b, arr.length), sum: sumAmount(arr) };
    });
    const maxSrc = Math.max(1, ...sources.map((x) => x.n));
    const stat = Object.entries(STATUSES).map(([k, v]) => ({
      k, v, n: list.filter((c) => c.status === k).length
    }));
    let opBlock = '';
    if (isAdmin()) {
      const rows = operators().map((o) => {
        const arr = list.filter((c) => c.operatorId === o.id);
        const b = arr.filter((c) => c.status === 'sotib_oldi').length;
        return `<tr><td>${esc(o.name)}</td><td>${arr.length}</td><td>${b}</td><td>${pct(b, arr.length)}%</td><td>${fmtMoney(sumAmount(arr))}</td></tr>`;
      }).join('');
      opBlock = `
        <div class="card">
          <h2>Operatorlar bo'yicha</h2>
          <div class="table-wrap" style="border:0">
          <table>
            <thead><tr><th>Operator</th><th>Mijozlar</th><th>Sotib oldi</th><th>Konversiya</th><th>Summa (so'm)</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="5" class="empty">Operator yo\'q</td></tr>'}</tbody>
          </table>
          </div>
        </div>`;
    }
    return `
      <div class="page-head">
        <h1>Hisobot</h1>
        <select id="period" style="width:auto">
          <option value="all" ${state.period === 'all' ? 'selected' : ''}>Butun davr</option>
          <option value="today" ${state.period === 'today' ? 'selected' : ''}>Bugun</option>
          <option value="week" ${state.period === 'week' ? 'selected' : ''}>Oxirgi 7 kun</option>
          <option value="month" ${state.period === 'month' ? 'selected' : ''}>Oxirgi 30 kun</option>
        </select>
      </div>
      <div class="stats">
        <div class="stat"><small>Kelgan mijozlar</small><b>${total}</b></div>
        <div class="stat"><small>Sotib oldi</small><b style="color:var(--ok)">${bought}</b></div>
        <div class="stat"><small>Rad etdi</small><b style="color:var(--danger)">${rejected}</b></div>
        <div class="stat"><small>Jarayonda</small><b>${inProgress}</b></div>
        <div class="stat"><small>Konversiya</small><b>${pct(bought, total)}%</b></div>
        <div class="stat"><small>Sotuv summasi</small><b style="font-size:20px">${fmtMoney(sumAmount(list))} <small>so'm</small></b></div>
      </div>
      <div class="card">
        <h2>Oxirgi 14 kunda kelgan mijozlar</h2>
        ${dailyChart(all)}
      </div>
      <div class="grid-2">
        <div class="card">
          <h2>Manbalar bo'yicha taqqoslash</h2>
          <div class="table-wrap" style="border:0">
          <table>
            <thead><tr><th>Manba</th><th>Kelgan</th><th>Sotib oldi</th><th>Konv.</th><th>Summa</th><th></th></tr></thead>
            <tbody>
              ${sources.map((x) => `
                <tr>
                  <td><b>${x.s}</b></td><td>${x.n}</td><td>${x.b}</td><td>${x.conv}%</td><td>${fmtMoney(x.sum)}</td>
                  <td><div class="bar"><i style="width:${pct(x.n, maxSrc)}%"></i></div></td>
                </tr>`).join('')}
            </tbody>
          </table>
          </div>
        </div>
        <div class="card">
          <h2>Holatlar bo'yicha</h2>
          <table>
            <tbody>
              ${stat.map((x) => `
                <tr>
                  <td><span class="status st-${x.k}">${x.v}</span></td>
                  <td>${x.n}</td>
                  <td><div class="bar ${x.k === 'sotib_oldi' ? 'green' : ''}"><i style="width:${pct(x.n, total)}%"></i></div></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
      ${opBlock}`;
  }
  // ---------- Sozlamalar (faqat admin): foydalanuvchilar + zaxira ----------
  function viewUsers() {
    return `
      <div class="page-head">
        <h1>Sozlamalar</h1>
        <button class="btn primary" data-act="add-user">+ Yangi operator</button>
      </div>
      <div class="group-title" style="margin-top:0">Foydalanuvchilar</div>
      <div class="table-wrap">
        <table class="responsive">
          <thead><tr><th>Ism</th><th>Login</th><th>Rol</th><th>Mijozlar</th><th></th></tr></thead>
          <tbody>
            ${state.users.map((u) => `
              <tr>
                <td data-label="Ism"><b>${esc(u.name)}</b></td>
                <td data-label="Login">${esc(u.login)}</td>
                <td data-label="Rol">${ROLES[u.role]}</td>
                <td data-label="Mijozlar">${u.role === 'operator' ? state.customers.filter((c) => c.operatorId === u.id).length : '—'}</td>
                <td class="no-label">
                  <div class="actions">
                    <button class="btn small" data-act="pass-user" data-id="${u.id}">Parolni o'zgartirish</button>
                    ${u.id !== state.sessionId ? `<button class="btn small danger" data-act="del-user" data-id="${u.id}">O'chirish</button>` : ''}
                  </div>
                </td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div class="group-title">Zaxira nusxa</div>
      <div class="card">
        <p class="muted">Barcha ma'lumotlar shu brauzerda saqlanadi. Brauzer tozalansa yoki boshqa kompyuterga o'tsangiz,
          ma'lumot yo'qolishi mumkin. Shuning uchun muntazam zaxira nusxa oling va kerak bo'lsa shu fayldan tiklang.</p>
        <div class="btns">
          <button class="btn" data-act="backup">⬇ Zaxira yuklab olish (.json)</button>
          <button class="btn" data-act="restore">⬆ Zaxiradan tiklash</button>
        </div>
        <input type="file" id="restore-file" accept=".json,application/json" hidden>
      </div>`;
  }
  function userForm() {
    return `
      <form id="user-form">
        <h2>Yangi operator</h2>
        <label>Ism</label>
        <input id="u-name" required>
        <label>Login</label>
        <input id="u-login" required autocapitalize="off">
        <label>Parol (kamida 6 belgi)</label>
        <input id="u-pass" type="text" required minlength="6">
        <div class="error" id="u-err"></div>
        <div class="modal-actions">
          <button type="button" class="btn" data-act="close">Bekor qilish</button>
          <button type="submit" class="btn primary">Qo'shish</button>
        </div>
      </form>`;
  }
  function submitUser(e) {
    e.preventDefault();
    const name = $('#u-name').value.trim();
    const login = $('#u-login').value.trim().toLowerCase();
    const password = $('#u-pass').value;
    if (state.users.some((u) => u.login.toLowerCase() === login)) {
      $('#u-err').textContent = 'Bunday login mavjud'; return;
    }
    state.users.push({ id: uid(), name, login, password, role: 'operator' });
    saveUsers();
    closeModal();
    renderMain();
  }
  function changePassword(id) {
    const u = state.users.find((x) => x.id === id);
    const p = prompt(`"${u.name}" uchun yangi parol (kamida 6 belgi):`);
    if (p == null) return;
    if (p.length < 6) { alert('Parol juda qisqa'); return; }
    u.password = p;
    saveUsers();
    alert("Parol o'zgartirildi");
  }
  function deleteUser(id) {
    const u = state.users.find((x) => x.id === id);
    if (state.customers.some((c) => c.operatorId === id)) {
      alert("Bu operatorda mijozlar bor. Avval ularni boshqa operatorga biriktiring.");
      return;
    }
    if (!confirm(`"${u.name}" ni o'chirasizmi?`)) return;
    state.users = state.users.filter((x) => x.id !== id);
    state.tasks = state.tasks.filter((t) => t.operatorId !== id);
    saveUsers(); saveTasks();
    renderMain();
  }
  // O'z parolini o'zgartirish (har bir foydalanuvchi uchun)
  function passForm() {
    return `
      <form id="pass-form">
        <h2>Parolni o'zgartirish</h2>
        <label>Joriy parol</label>
        <input id="p-old" type="password" required>
        <label>Yangi parol (kamida 6 belgi)</label>
        <input id="p-new" type="password" required minlength="6">
        <label>Yangi parolni takrorlang</label>
        <input id="p-new2" type="password" required minlength="6">
        <div class="error" id="p-err"></div>
        <div class="modal-actions">
          <button type="button" class="btn" data-act="close">Bekor qilish</button>
          <button type="submit" class="btn primary">Saqlash</button>
        </div>
      </form>`;
  }
  function submitPass(e) {
    e.preventDefault();
    const u = me();
    const err = $('#p-err');
    if ($('#p-old').value !== u.password) { err.textContent = "Joriy parol noto'g'ri"; return; }
    const np = $('#p-new').value;
    if (np.length < 6) { err.textContent = 'Yangi parol juda qisqa'; return; }
    if (np !== $('#p-new2').value) { err.textContent = 'Yangi parollar bir xil emas'; return; }
    u.password = np;
    saveUsers();
    closeModal();
    alert("Parol o'zgartirildi");
  }
  // ---------- Zaxira nusxa ----------
  function backupJSON() {
    const data = {
      app: 'olcha-crm', version: 2, exportedAt: new Date().toISOString(),
      users: state.users, customers: state.customers, tasks: state.tasks, extra: X
    };
    download(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `olcha_zaxira_${todayISO()}.json`);
  }
  function restoreJSON(file) {
    const fr = new FileReader();
    fr.onload = () => {
      let d;
      try {
        d = JSON.parse(fr.result);
        if (!Array.isArray(d.users) || !Array.isArray(d.customers) || !Array.isArray(d.tasks)) throw new Error('format');
        if (!d.users.some((u) => u.role === 'admin')) throw new Error('admin');
      } catch (err) {
        alert("Fayl noto'g'ri yoki buzilgan.");
        return;
      }
      if (!confirm(`Zaxiradan tiklansinmi? Hozirgi ma'lumotlar o'chadi.\nMijozlar: ${d.customers.length}, eslatmalar: ${d.tasks.length}`)) return;
      state.users = d.users; state.customers = d.customers; state.tasks = d.tasks;
      if (d.extra) { X.products = d.extra.products || []; X.orders = d.extra.orders || []; X.payments = d.extra.payments || []; save('crm_extra', X); }
      migrate();
      saveUsers(); saveCustomers(); saveTasks();
      if (!me()) { logout(); alert('Tiklandi. Qaytadan kiring.'); return; }
      renderApp();
      alert('Ma\'lumotlar tiklandi.');
    };
    fr.readAsText(file);
  }
  // ---------- YANGI BO'LIMLAR: Sotuvlar, Mahsulotlar, Buyurtmalar, To'lovlar, Xodimlar ----------
  const X = load('crm_extra', { products: [], orders: [], payments: [] }); // yangi ma'lumotlar ombori
  const ORDER_ST = ['Yangi', 'Yetkazilmoqda', 'Yetkazildi', 'Rad etildi'];
  const opt = (list, sel) => list.map(([v, t]) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(t)}</option>`).join('');
  const prod = (id) => X.products.find((p) => p.id === id) || { name: '—', price: 0 };
  const cust = (id) => (findCustomer(id) || { name: '—' }).name;
  const sum = (o) => (o.price != null ? o.price : prod(o.productId).price) * o.qty;
  const orderName = (id) => { const o = X.orders.find((x) => x.id === id); return o ? `${cust(o.customerId)} — ${prod(o.productId).name}` : '—'; };
  const stSelect = (t, r, list) => `<select data-q="st" data-t="${t}" data-id="${r.id}">${opt(list.map((s) => [s, s]), r.status)}</select>`;
  // Hamma sahifa shu bitta funksiya bilan chiziladi: sarlavha + (forma) + jadval
  // O'chirish tugmasi faqat adminga ko'rinadi (operator buyurtma/to'lovni o'chirib "yashira" olmasin)
  const page = (title, form, head, rows, t, top = '') => {
    const del = t && isAdmin();
    return `
    <div class="page-head"><h1>${title}</h1></div>${top}
    ${form ? `<form class="card" data-q="add" data-t="${t}" style="display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">${form}<button class="btn primary">+ Qo'shish</button></form>` : ''}
    <div class="table-wrap"><table class="responsive"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}${del ? '<th></th>' : ''}</tr></thead><tbody>
    ${rows.length ? rows.map((r) => `<tr>${r.cells.map((c, i) => `<td data-label="${head[i]}">${c}</td>`).join('')}${del ? `<td><button class="btn small danger" data-q="del" data-t="${t}" data-id="${r.id}">✕</button></td>` : ''}</tr>`).join('') : '<tr><td colspan="9" class="empty">Hozircha bo\'sh</td></tr>'}
    </tbody></table></div>`;
  };
  const stat = (t, v) => `<div class="stat"><small>${t}</small><b>${v}</b></div>`;
  // Taklif qilinadigan mahsulotlar (o'zingiznikini yozing)
  const SUGGEST = [
    { name: 'Smartfon', price: 2500000 },
    { name: 'Quloqchin', price: 250000 },
    { name: 'Powerbank', price: 180000 },
    { name: "Telefon g'ilofi", price: 60000 },
    { name: 'Zaryadlovchi qurilma', price: 120000 }
  ];
  // Hali qo'shilmaganlarini taklif sifatida chiqaradi
  const suggestOptions = () => {
    const have = new Set(X.products.map((p) => p.name.toLowerCase()));
    return SUGGEST.filter((s) => !have.has(s.name.toLowerCase()))
      .map((s) => `<option value="${esc(s.name)}" label="${fmtMoney(s.price)} so'm"></option>`)
      .join('');
  };
  // ---------- Mahsulot rasmi ----------
  let pendingPhoto = '';
  // Rasmni kichraytirib (240px) saqlaymiz, shunda brauzer xotirasi tez to'lmaydi
  function resizeImage(file, max = 240) {
    return new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => {
        const img = new Image();
        img.onload = () => {
          const k = Math.min(1, max / Math.max(img.width, img.height));
          const c = document.createElement('canvas');
          c.width = Math.round(img.width * k);
          c.height = Math.round(img.height * k);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/jpeg', 0.75));
        };
        img.onerror = () => resolve('');
        img.src = fr.result;
      };
      fr.onerror = () => resolve('');
      fr.readAsDataURL(file);
    });
  }
  const thumb = (p, sm) => p.image
    ? `<img class="pimg ${sm ? 'sm' : ''}" src="${p.image}" alt="">`
    : (sm ? '' : '<div class="pimg ph">📦</div>');
  document.addEventListener('change', (e) => {
    if (e.target.id !== 'p-photo') return;
    const file = e.target.files && e.target.files[0];
    const prev = $('#p-prev');
    pendingPhoto = '';
    if (prev) prev.style.display = 'none';
    if (!file) return;
    resizeImage(file).then((url) => {
      pendingPhoto = url;
      if (prev && url) { prev.src = url; prev.style.display = 'block'; }
    });
  });
  // ---------- Mijoz bo'yicha buyurtma va qarz ----------
  // Foydalanuvchi ko'radigan buyurtma va to'lovlar (operator — faqat o'z mijozlariniki)
  function myOrders() {
    const ids = new Set(myCustomers().map((c) => c.id));
    return X.orders.filter((o) => ids.has(o.customerId));
  }
  // Eski versiyadagi "Qarz" holatli to'lov yozuvlari pul emas, ular hisobga olinmaydi
  const isPaid = (p) => p.status !== 'Qarz';
  function myPayments() {
    const ids = new Set(myOrders().map((o) => o.id));
    return X.payments.filter((p) => isPaid(p) && ids.has(p.orderId));
  }
  // To'langan = buyurtmaga kiritilgan to'lovlar; Qoldiq = buyurtma summasi − to'langan
  const paidOf = (oid) => X.payments.filter((p) => p.orderId === oid && isPaid(p)).reduce((a, p) => a + p.amount, 0);
  const dueOf = (o) => (o.status === 'Rad etildi' ? 0 : Math.max(0, sum(o) - paidOf(o.id)));
  // Qarz = mijozga yetkazib berilgan, lekin to'lanmagan summa
  const debtOf = (cid) => X.orders
    .filter((o) => o.customerId === cid && o.status === 'Yetkazildi')
    .reduce((a, o) => a + dueOf(o), 0);
  // Mijoz holati va summasi buyurtmalardan hisoblanadi (yagona manba):
  // yetkazilgan buyurtma bor → "Sotib oldi"; hammasi bekor bo'lsa → "Qiziqdi"ga qaytadi
  function syncCustomer(id) {
    const c = findCustomer(id);
    if (!c) return;
    const done = X.orders.filter((o) => o.customerId === id && o.status === 'Yetkazildi');
    c.amount = done.reduce((a, o) => a + sum(o), 0);
    if (done.length) setStatus(c, 'sotib_oldi');
    else if (c.status === 'sotib_oldi') setStatus(c, 'qiziqdi');
    saveCustomers();
  }
  function ordersBlock(id) {
    const list = X.orders.filter((o) => o.customerId === id);
    if (!list.length) return '';
    return `<div class="group-title" style="margin:12px 0 6px">Buyurtmalar (${list.length})</div>
      <div class="card" style="padding:0">${list.map((o) => `
        <div class="mini"><div>${thumb(prod(o.productId), true)}${esc(prod(o.productId).name)} × ${o.qty}
        <small>${fmtMoney(sum(o))} so'm · ${esc(o.status)}</small></div></div>`).join('')}</div>`;
  }
  function orderForm(cid) {
    const c = findCustomer(cid);
    if (isAdmin()) return `<p class="muted">Admin sotuv qilmaydi — buyurtmani operator kiritadi.</p>
      <div class="modal-actions"><button type="button" class="btn" data-act="close">Yopish</button></div>`;
    if (!X.products.length) {
      return `<h2>Buyurtma: ${esc(c.name)}</h2>
        <p class="muted">Avval "Mahsulotlar" bo'limiga mahsulot qo'shing.</p>
        <div class="modal-actions"><button type="button" class="btn" data-act="close">Yopish</button></div>`;
    }
    return `
      <form id="order-form" data-customer="${cid}">
        <h2>Buyurtma: ${esc(c.name)}</h2>
        <label>Mahsulot</label>
        <select id="o-prod">${opt(X.products.map((p) => [p.id, `${p.name} — ${fmtMoney(p.price)} so'm`]))}</select>
        <label>Soni</label>
        <input id="o-qty" type="number" min="1" value="1" required>
        <div class="modal-actions">
          <button type="button" class="btn" data-act="close">Bekor qilish</button>
          <button type="submit" class="btn primary">Saqlash</button>
        </div>
      </form>`;
  }
  function submitOrder(e) {
    e.preventDefault();
    const cid = e.target.dataset.customer;
    const c = findCustomer(cid);
    const p = X.products.find((x) => x.id === $('#o-prod').value);
    const qty = Math.max(1, parseInt($('#o-qty').value, 10) || 1);
    if (!c || !p || isAdmin() || c.operatorId !== me().id) return;
    X.orders.push({ id: uid(), customerId: cid, productId: p.id, qty, status: 'Yangi', price: p.price });
    addHistory(c, 'order', `Buyurtma: ${p.name} × ${qty} (${fmtMoney(p.price * qty)} so'm)`);
    saveCustomers();
    closeModal();
    saveX();
  }
  function debtorsBlock() {
    const rows = myCustomers().map((c) => ({ c, d: debtOf(c.id) })).filter((x) => x.d > 0).sort((a, b) => b.d - a.d);
    return `<div class="group-title" style="margin-top:0">Qarzdorlar (${rows.length})</div>
      <div class="card" style="padding:0">${rows.length ? rows.map(({ c, d }) => `
        <div class="mini"><div><button class="link" data-act="history" data-id="${c.id}">${esc(c.name)}</button><small>${esc(c.phone)}</small></div>
        <b style="color:var(--danger)">${fmtMoney(d)} so'm</b></div>`).join('') : `<div class="empty">Qarzdorlar yo'q 🎉</div>`}</div>`;
  }
  const PAGES = {
    // Sotuvlar: faqat "Yetkazildi" buyurtmalar (o'zi hisoblanadi, saqlanmaydi)
    sales: () => {
      const d = myOrders().filter((o) => o.status === 'Yetkazildi');
      return page('Sotuvlar', '', ['Mijoz', 'Mahsulot', 'Soni', 'Summa', 'Qoldiq (qarz)'],
        d.map((o) => ({ cells: [esc(cust(o.customerId)), thumb(prod(o.productId), true) + esc(prod(o.productId).name), o.qty, fmtMoney(sum(o)), fmtMoney(dueOf(o))] })), '',
        `<div class="stats">${stat('Sotuvlar soni', d.length)}${stat("Jami summa (so'm)", fmtMoney(d.reduce((s, o) => s + sum(o), 0)))}</div>`);
    },
    // Mahsulotlar: katalogni faqat admin boshqaradi, operator faqat ko'radi
    products: () => page('Mahsulotlar',
      isAdmin() ? `<input name="name" list="product-suggest" autocomplete="off" placeholder="Mahsulot nomi (yozing, taklif chiqadi)" required>
       <datalist id="product-suggest">${suggestOptions()}</datalist>
       <input name="price" type="number" min="1" placeholder="Narxi (so'm)" required>
       <input id="p-photo" type="file" accept="image/*">
       <img id="p-prev" class="pimg" alt="" style="display:none">` : '',
      ['Rasm', 'Nomi', "Narxi (so'm)"], X.products.map((p) => ({ id: p.id, cells: [thumb(p), esc(p.name), fmtMoney(p.price)] })), 'products',
      isAdmin() ? '' : `<p class="muted">Mahsulotlar ro'yxatini faqat admin o'zgartiradi.</p>`),
    // Buyurtmalar: operator kiritadi va holatini yuritadi, admin faqat ko'radi
    orders: () => {
      const custs = myCustomers();
      let form = '', note = '';
      if (isAdmin()) note = `<p class="muted">Admin sotuv qilmaydi — buyurtmalarni operatorlar kiritadi. Bu yerda faqat nazorat.</p>`;
      else if (!X.products.length) note = `<p class="muted">Hozircha mahsulot yo'q. Adminga mahsulot qo'shishni ayting.</p>`;
      else if (!custs.length) note = `<p class="muted">Avval mijoz qo'shing.</p>`;
      else form = `<select name="customerId" required>${opt(custs.map((c) => [c.id, c.name]))}</select>
       <select name="productId" required>${opt(X.products.map((p) => [p.id, `${p.name} — ${fmtMoney(p.price)}`]))}</select>
       <input name="qty" type="number" min="1" value="1" required><select name="status">${opt(ORDER_ST.map((s) => [s, s]))}</select>`;
      return page('Buyurtmalar', form,
        ['Mijoz', 'Mahsulot', 'Soni', 'Summa', "To'langan", 'Holat'],
        myOrders().map((o) => ({ id: o.id, cells: [esc(cust(o.customerId)), thumb(prod(o.productId), true) + esc(prod(o.productId).name), o.qty, fmtMoney(sum(o)), fmtMoney(paidOf(o.id)),
          isAdmin() ? esc(o.status) : stSelect('orders', o, ORDER_ST)] })), 'orders', note);
    },
    // To'lovlar: faqat haqiqatda olingan pul yoziladi; qarz buyurtmalardan o'zi hisoblanadi
    payments: () => {
      const pays = myPayments();
      const open = myOrders().filter((o) => dueOf(o) > 0);
      const debt = myCustomers().reduce((a, c) => a + debtOf(c.id), 0);
      let form = '', note = '';
      if (isAdmin()) note = `<p class="muted">To'lovlarni operatorlar kiritadi. Admin faqat nazorat qiladi.</p>`;
      else if (!open.length) note = `<p class="muted">To'lanmagan buyurtma yo'q.</p>`;
      else form = `<select name="orderId" required>${opt(open.map((o) => [o.id, `${orderName(o.id)} (qoldiq: ${fmtMoney(dueOf(o))})`]))}</select>
         <input name="amount" type="number" min="1" placeholder="Summa (so'm)" required>`;
      return page("To'lovlar", form,
        ['Buyurtma', "Summa (so'm)", 'Sana'],
        pays.map((p) => ({ id: p.id, cells: [esc(orderName(p.orderId)), fmtMoney(p.amount), p.at ? fmtDateTime(p.at) : '—'] })), 'payments',
        `${note}<div class="stats">${stat("To'langan (so'm)", fmtMoney(pays.reduce((a, p) => a + p.amount, 0)))}${stat("Qarz (so'm)", fmtMoney(debt))}</div>${debtorsBlock()}`);
    },
    // Xodimlar: foydalanuvchilar ro'yxati (faqat admin; qo'shish "Sozlamalar"da)
    staff: () => (isAdmin() ? page('Xodimlar', '', ['Ism', 'Login', 'Rol', 'Mijozlar'],
      state.users.map((u) => ({ cells: [esc(u.name), esc(u.login), ROLES[u.role], state.customers.filter((c) => c.operatorId === u.id).length] })), '') : '')
  };
  // Qo'shish / o'chirish / holatni o'zgartirish (hamma yangi sahifalar uchun umumiy)
  const saveX = () => { save('crm_extra', X); renderMain(); };
  document.addEventListener('submit', (e) => {
    const f = e.target;
    if (f.dataset.q !== 'add') return;
    e.preventDefault();
    const t = f.dataset.t;
    const o = Object.fromEntries(new FormData(f));
    ['price', 'qty', 'amount'].forEach((k) => { if (k in o) o[k] = +o[k]; });
    if (t === 'products') {
      if (!isAdmin()) return alert("Mahsulotni faqat admin qo'sha oladi.");
      o.name = String(o.name || '').trim();
      if (!o.name || !(o.price > 0)) return alert("Nomi va narxini to'g'ri kiriting.");
      if (X.products.some((p) => p.name.toLowerCase() === o.name.toLowerCase())) return alert('Bunday mahsulot allaqachon bor.');
      o.image = pendingPhoto; pendingPhoto = '';
    }
    if (t === 'orders') {
      if (isAdmin()) return alert('Admin sotuv qilmaydi.');
      const c = findCustomer(o.customerId);
      const p = X.products.find((x) => x.id === o.productId);
      if (!c || c.operatorId !== me().id || !p) return alert("Mijoz yoki mahsulot noto'g'ri.");
      if (!(o.qty >= 1)) return alert("Soni kamida 1 bo'lishi kerak.");
      o.price = p.price; // narx buyurtma paytida qotiriladi
      addHistory(c, 'order', `Buyurtma: ${p.name} × ${o.qty} (${fmtMoney(p.price * o.qty)} so'm)`);
      saveCustomers();
    }
    if (t === 'payments') {
      if (isAdmin()) return alert("To'lovni operator kiritadi.");
      const ord = myOrders().find((x) => x.id === o.orderId);
      if (!ord) return alert("Buyurtma noto'g'ri.");
      const due = dueOf(ord);
      if (!(o.amount > 0)) return alert("Summa 0 dan katta bo'lishi kerak.");
      if (o.amount > due) return alert(`Summa qoldiqdan oshib ketdi. Qoldiq: ${fmtMoney(due)} so'm`);
      o.status = "To'langan"; o.at = new Date().toISOString(); o.by = me().id;
      const c = findCustomer(ord.customerId);
      if (c) { addHistory(c, 'payment', `To'lov: ${fmtMoney(o.amount)} so'm (${prod(ord.productId).name})`); saveCustomers(); }
    }
    X[t].push({ id: uid(), ...o });
    if (t === 'orders') syncCustomer(o.customerId);
    saveX();
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-q="del"]');
    if (!b) return;
    if (!isAdmin()) return alert("O'chirish faqat admin uchun.");
    const t = b.dataset.t, id = b.dataset.id;
    if (t === 'products' && X.orders.some((o) => o.productId === id)) {
      return alert("Bu mahsulot buyurtmalarda ishlatilgan, o'chirib bo'lmaydi.");
    }
    if (!confirm("O'chirasizmi?")) return;
    if (t === 'orders') {
      const ord = X.orders.find((o) => o.id === id);
      X.payments = X.payments.filter((p) => p.orderId !== id); // buyurtma to'lovlari ham o'chadi
      X.orders = X.orders.filter((o) => o.id !== id);
      if (ord) syncCustomer(ord.customerId);
    } else {
      X[t] = X[t].filter((r) => r.id !== id);
    }
    saveX();
  });
  document.addEventListener('change', (e) => {
    const s = e.target;
    if (s.dataset.q !== 'st' || s.dataset.t !== 'orders') return;
    if (isAdmin()) { renderMain(); return; }
    const rec = myOrders().find((r) => r.id === s.dataset.id);
    if (!rec) return;
    if (s.value === 'Rad etildi' && paidOf(rec.id) > 0) {
      alert("Bu buyurtmaga to'lov qilingan. Bekor qilish uchun adminga murojaat qiling.");
      renderMain(); return;
    }
    const c = findCustomer(rec.customerId);
    if (c) addHistory(c, 'order', `Buyurtma holati: ${rec.status} → ${s.value} (${prod(rec.productId).name})`);
    rec.status = s.value;
    syncCustomer(rec.customerId);
    saveX();
  });
  // Taklifdan tanlanganda narx o'zi yoziladi
  document.addEventListener('input', (e) => {
    const el = e.target;
    if (el.name !== 'name' || !el.closest('form[data-t="products"]')) return;
    const hit = SUGGEST.find((s) => s.name.toLowerCase() === el.value.trim().toLowerCase());
    const price = el.form.elements.price;
    if (hit && price && !price.value) price.value = hit.price;
  });
  // ---------- Hodisalar ----------
  document.addEventListener('click', (e) => {
    const navBtn = e.target.closest('[data-nav]');
    if (navBtn) { state.view = navBtn.dataset.nav; renderApp(); return; }
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    const id = el.dataset.id;
    if (act === 'overlay') { if (e.target === el) closeModal(); return; }
    if (act === 'close') return closeModal();
    if (act === 'logout') return logout();
    if (act === 'own-pass') return openModal(passForm());
    if (act === 'add-customer') return openModal(customerForm(null));
    if (act === 'edit-customer') return openModal(customerForm(findCustomer(id)));
    if (act === 'del-customer') return deleteCustomer(id);
    if (act === 'history') return openModal(historyHtml(id));
    if (act === 'upload-file') return uploadFile(id);
    if (act === 'del-file') return deleteFile(el.dataset.key, id);
    if (act === 'export') return exportCSV();
    if (act === 'import') return openModal(importForm());
    if (act === 'page') {
      state.page = parseInt(el.dataset.p, 10) || 1;
      renderList();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (act === 'add-task') return openModal(taskForm(id));
    if (act === 'add-order') return openModal(orderForm(id));
    if (act === 'del-task') {
      state.tasks = state.tasks.filter((t) => t.id !== id);
      saveTasks(); renderApp(); return;
    }
    if (act === 'postpone-task') {
      const t = state.tasks.find((x) => x.id === id);
      if (t) { t.date = addDays(1); saveTasks(); renderApp(); }
      return;
    }
    if (act === 'add-user') return openModal(userForm());
    if (act === 'pass-user') return changePassword(id);
    if (act === 'del-user') return deleteUser(id);
    if (act === 'backup') return backupJSON();
    if (act === 'restore') { const inp = $('#restore-file'); if (inp) inp.click(); return; }
  });
  document.addEventListener('submit', (e) => {
    const id = e.target.id;
    if (id === 'login-form') return doLogin(e);
    if (id === 'customer-form') return submitCustomer(e);
    if (id === 'note-form') return submitNote(e);
    if (id === 'task-form') return submitTask(e);
    if (id === 'order-form') return submitOrder(e);
    if (id === 'user-form') return submitUser(e);
    if (id === 'pass-form') return submitPass(e);
  });
  document.addEventListener('input', (e) => {
    if (e.target.id === 'f-q') { state.f.q = e.target.value; state.page = 1; renderList(); }
  });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'f-status') { state.f.status = t.value; state.page = 1; renderList(); return; }
    if (t.id === 'f-source') { state.f.source = t.value; state.page = 1; renderList(); return; }
    if (t.id === 'f-operator') { state.f.operator = t.value; state.page = 1; renderList(); return; }
    if (t.id === 'f-sort') { state.sort = t.value; state.page = 1; renderList(); return; }
    if (t.id === 'period') { state.period = t.value; renderMain(); return; }
    if (t.id === 'import-file') {
      const file = t.files && t.files[0];
      if (!file) return;
      const fr = new FileReader();
      fr.onload = () => {
        const out = $('#import-result');
        if (out) out.innerHTML = processImport(String(fr.result));
        renderApp();
      };
      fr.readAsText(file);
      return;
    }
    if (t.id === 'restore-file') {
      const file = t.files && t.files[0];
      if (file) restoreJSON(file);
      t.value = '';
      return;
    }
    const kind = t.dataset.change;
    if (!kind) return;
    const id = t.dataset.id;
    if (kind === 'status') {
      const c = findCustomer(id);
      const stErr = statusError(c, t.value);
      if (stErr) { alert(stErr); renderList(); return; }
      setStatus(c, t.value); saveCustomers(); renderList();
    } else if (kind === 'operator') {
      const c = findCustomer(id);
      assignOperator(c, t.value); saveCustomers(); saveTasks(); renderList();
    } else if (kind === 'task-done') {
      const k = state.tasks.find((x) => x.id === id);
      k.done = t.checked;
      const c = findCustomer(k.customerId);
      if (c && k.done) { addHistory(c, 'task', `Vazifa bajarildi: ${k.text}`); saveCustomers(); }
      saveTasks();
      renderApp(); // belgi (badge) va ro'yxatni yangilash
    }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
  // ---------- Boshlash ----------
  if (!me()) { state.sessionId = null; }
  renderApp();
})();
