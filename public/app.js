/* ============================================================
   Olcha CRM — mijozlar, buyurtmalar va to'lovlar uchun CRM (6-versiya)
   Ma'lumotlar serverda (Amazon RDS) saqlanadi. Brauzer faqat ko'rsatadi
   va o'zgarishlarni yuboradi; ruxsatlar server tomonda ham tekshiriladi.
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
  // ---------- Xabar (toast) ----------
  let toastTimer = 0;
  function toast(msg, kind = '') {
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'show ' + kind;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = ''; }, 3500);
  }
  // ---------- Server bilan ishlash ----------
  async function api(method, url, body) {
    const r = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    let data = {};
    try { data = await r.json(); } catch (e) { /* bo'sh javob */ }
    if (r.status === 401 && url !== '/api/login') {
      alert('Sessiya tugadi. Qaytadan kiring.');
      location.reload();
      throw new Error('auth');
    }
    if (!r.ok) throw new Error(data.error || 'Server xatosi');
    return data;
  }
  // Serverga faqat o'zgarishlar yuboriladi: yozuvlar (items) + o'chirilganlar (deleted).
  // So'rovlar navbat bilan ketadi, shuning uchun tartib buzilmaydi.
  const synced = {};
  const idsOf = (arr) => new Set((arr || []).map((x) => x.id));
  function delta(name, arr) {
    const now = idsOf(arr);
    const deleted = [...(synced[name] || [])].filter((id) => !now.has(id));
    synced[name] = now;
    return { items: arr, deleted };
  }
  let queue = Promise.resolve();
  function save(key, val) {
    let body;
    if (key === 'crm_extra') {
      body = { products: delta('products', val.products), orders: delta('orders', val.orders), payments: delta('payments', val.payments) };
    } else if (key === 'crm_customers' || key === 'crm_tasks') {
      body = delta(key, val);
    } else return;
    queue = queue
      .then(() => api('PUT', '/api/store/' + key, body))
      .then((r) => { if (r.rejected) toast("Ba'zi o'zgarishlar saqlanmadi: bunga ruxsatingiz yo'q", 'error'); })
      .catch((e) => { if (e.message !== 'auth') toast("Serverga saqlab bo'lmadi. Internetni tekshirib, sahifani yangilang.", 'error'); });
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
  const BOOT = window.__CRM || {};
  const state = {
    users: BOOT.crm_users || [],
    customers: BOOT.crm_customers || [],
    tasks: BOOT.crm_tasks || [],
    sessionId: BOOT.me ? BOOT.me.id : null,
    view: 'home',
    f: { q: '', status: '', source: '', operator: '' },
    sort: 'new',
    page: 1,
    period: 'month',
    homePeriod: '30',
    pf: { q: '', op: '' },
    ordersView: 'board',
    payF: { q: '', st: '' }
  };
  // Eski versiyadagi ma'lumotlarga yangi maydonlarni qo'shish
  function migrate() {
    state.customers.forEach((c) => {
      if (!Array.isArray(c.history)) c.history = [];
      if (c.amount == null) c.amount = 0;
      if (c.note == null) c.note = '';
    });
  }
  migrate();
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
        <form class="login-card" id="login-form">
          <div class="logo">${mascot('lg')}<span>Olcha <em>CRM</em></span></div>
          <p>Hisobingizga kiring</p>
          <label for="l-login">Login</label>
          <input id="l-login" required autocapitalize="off" autocomplete="username" autofocus>
          <label for="l-pass">Parol</label>
          <input id="l-pass" type="password" required autocomplete="current-password">
          <div class="error" id="l-err">${window.__CRM_OFFLINE ? "Server bilan aloqa yo'q. Internetni tekshiring." : ''}</div>
          <button class="btn primary block" type="submit">Kirish</button>
          <div class="hint">Login va parolni administrator beradi.</div>
        </form>
      </div>`;
  }
  async function doLogin(e) {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    const err = $('#l-err');
    btn.disabled = true;
    err.textContent = '';
    try {
      await api('POST', '/api/login', { login: $('#l-login').value.trim(), password: $('#l-pass').value });
      location.reload(); // ma'lumotlar foydalanuvchi roliga mos ravishda serverdan qayta yuklanadi
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  }
  async function logout() {
    try { await api('POST', '/api/logout'); } catch (e) { /* baribir chiqamiz */ }
    location.reload();
  }
  // ---------- Ikonkalar (chiziqli, 18px) ----------
  const ICONS = {
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 14.8c1.6.8 2.6 2.6 3 5.2"/>',
    bell: '<path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    cart: '<circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2.5 3.5h2.8l2.4 12h11.6l2-8.5H6.4"/>',
    wallet: '<rect x="3" y="6" width="18" height="14" rx="2.5"/><path d="M3 10h18M16 15h2"/>',
    check: '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.7 2.7L16.5 9.5"/>',
    box: '<path d="m3 7.5 9-4.5 9 4.5v9L12 21l-9-4.5z"/><path d="m3 7.5 9 4.5 9-4.5M12 12v9"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    kanban: '<rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="9.5" y="4" width="5" height="11" rx="1.5"/><rect x="16" y="4" width="5" height="7" rx="1.5"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>'
  };
  const icon = (k) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[k] || ''}</svg>`;
  // ---------- Maskot: ko'zlari kursorni kuzatadigan olcha ----------
  let mascotN = 0;
  function mascot(size = '') {
    const g = 'mg' + (++mascotN);
    return `<svg class="mascot ${size}" viewBox="0 0 64 64" aria-hidden="true">
      <defs><radialGradient id="${g}" cx="35%" cy="35%" r="70%">
        <stop offset="0" stop-color="#ff6b7a"/><stop offset=".55" stop-color="#e0203a"/><stop offset="1" stop-color="#9c0f27"/>
      </radialGradient></defs>
      <path d="M33 24c0-9 3-15 9-20" fill="none" stroke="#3f8f3a" stroke-width="3" stroke-linecap="round"/>
      <path d="M42 5c6-3 13-1 16 4-6 3-13 2-16-4z" fill="#4fb346"/>
      <circle cx="32" cy="41" r="20" fill="url(#${g})"/>
      <ellipse cx="23" cy="30" rx="5" ry="3" fill="#fff" opacity=".35" transform="rotate(-30 23 30)"/>
      <g class="eyes">
        <circle cx="25" cy="39" r="5.6" fill="#fff"/><circle cx="39" cy="39" r="5.6" fill="#fff"/>
        <circle class="pupil" data-cx="25" data-cy="39" cx="25" cy="39" r="2.9" fill="#1d1a24"/>
        <circle class="pupil" data-cx="39" data-cy="39" cx="39" cy="39" r="2.9" fill="#1d1a24"/>
      </g>
      <path d="M27 49q5 4 10 0" fill="none" stroke="#5a0715" stroke-width="2.2" stroke-linecap="round"/>
    </svg>`;
  }
  // Ko'z qorachiqlari kursor tomonga suriladi (harakatni kamaytirish sozlamasi yoqilgan bo'lsa — yo'q)
  if (window.matchMedia && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    let mx = 0, my = 0, raf = 0;
    const look = () => {
      raf = 0;
      document.querySelectorAll('.mascot').forEach((svg) => {
        const r = svg.getBoundingClientRect();
        if (!r.width) return;
        const k = r.width / 64;
        svg.querySelectorAll('.pupil').forEach((p) => {
          const dx = mx - (r.left + p.dataset.cx * k), dy = my - (r.top + p.dataset.cy * k);
          const d = Math.hypot(dx, dy) || 1;
          const m = Math.min(2.6, d / 40); // ko'z ichida qoladi
          p.setAttribute('transform', `translate(${((dx / d) * m).toFixed(2)} ${((dy / d) * m).toFixed(2)})`);
        });
      });
    };
    document.addEventListener('pointermove', (e) => { mx = e.clientX; my = e.clientY; if (!raf) raf = requestAnimationFrame(look); });
  }
  // ---------- Asosiy qobiq ----------
  function renderApp() {
    const u = me();
    if (!u) { renderLogin(); return; }
    const due = dueCount();
    // Menyu: [kalit, nom, belgi soni, ikonka] — guruhlarga bo'lingan
    const groups = [
      ['', [['home', 'Bosh sahifa', 0, 'home'], ['customers', 'Mijozlar', 0, 'users'], ['pipeline', 'Voronka', 0, 'kanban'], ['tasks', 'Eslatmalar', due, 'bell'], ['report', 'Hisobot', 0, 'chart']]],
      ['Savdo', [['orders', 'Buyurtmalar', 0, 'cart'], ['payments', "To'lovlar", 0, 'wallet'], ['sales', 'Sotuvlar', 0, 'check'], ['products', 'Mahsulotlar', 0, 'box']]]
    ];
    if (isAdmin()) groups.push(['Boshqaruv', [['users', 'Sozlamalar', 0, 'gear']]]);
    $('#app').innerHTML = `
      <div class="layout">
        <aside class="sidebar">
          <div class="brand">${mascot()}<b>Olcha</b> <span>CRM</span></div>
          <nav aria-label="Asosiy menyu">
            ${groups.map(([title, items]) => `
              ${title ? `<div class="nav-group">${title}</div>` : ''}
              ${items.map(([k, label, n, ic]) => `
                <button class="nav-btn ${state.view === k ? 'active' : ''}" data-nav="${k}" ${state.view === k ? 'aria-current="page"' : ''}>
                  <span class="nav-l">${icon(ic)}${label}</span>${n ? `<span class="badge">${n}</span>` : ''}
                </button>`).join('')}`).join('')}
          </nav>
          <div class="user-box">
            <div class="ubtns">
              <button class="btn small" data-act="own-pass">Parol</button>
              <button class="btn small" data-act="logout">Chiqish</button>
            </div>
          </div>
        </aside>
        <div class="content">
          <header class="topbar">
            <label class="gsearch">${icon('search')}<input id="g-search" type="search" placeholder="Mijozni qidirish (ism yoki telefon) va Enter" aria-label="Mijozni qidirish"></label>
            <button class="tb-btn" data-nav="tasks" aria-label="Eslatmalar: ${due} ta">${icon('bell')}${due ? `<span class="dot">${due}</span>` : ''}</button>
            <div class="tb-user">${avatar(u.name)}<div><b>${esc(u.name)}</b><small>${ROLES[u.role]}</small></div></div>
          </header>
          <main id="main"></main>
        </div>
      </div>`;
    renderMain();
  }
  function renderMain() {
    const main = $('#main');
    if (!main) return;
    if (state.view === 'home') main.innerHTML = viewHome();
    else if (state.view === 'customers') { main.innerHTML = viewCustomers(); renderList(); }
    else if (state.view === 'pipeline') main.innerHTML = viewPipeline();
    else if (state.view === 'tasks') main.innerHTML = viewTasks();
    else if (state.view === 'report') main.innerHTML = viewReport();
    else if (state.view === 'users' && isAdmin()) main.innerHTML = viewUsers();
    else if (PAGES[state.view]) main.innerHTML = PAGES[state.view]();
  }
  // ---------- Umumiy: avatar, qisqa summa ----------
  const AV_COLORS = ['#7c4ddb', '#2f7be0', '#16915a', '#d98a0b', '#d93f4c', '#0e9aa7', '#b4459c', '#5b6b8a'];
  function avatar(name, size = '') {
    const parts = String(name || '?').trim().split(/\s+/);
    const ini = ((parts[0] || '?')[0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
    let h = 0; for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return `<span class="av ${size}" style="--av:${AV_COLORS[h % AV_COLORS.length]}" aria-hidden="true">${esc(ini)}</span>`;
  }
  function fmtShort(n) {
    n = +n || 0;
    if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 0 : 1).replace('.0', '') + ' mlrd';
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace('.0', '') + ' mln';
    if (n >= 1e3) return Math.round(n / 1e3) + ' ming';
    return String(Math.round(n));
  }
  // ---------- Sotuv hodisalari: yetkazilgan buyurtmalar (+ eski versiyadagi qo'lda summalar) ----------
  function salesEvents() {
    const mine = myCustomers();
    const ids = new Set(mine.map((c) => c.id));
    const ev = [];
    const withOrders = new Set();
    X.orders.forEach((o) => {
      if (o.status !== 'Yetkazildi' || !ids.has(o.customerId)) return;
      const c = findCustomer(o.customerId);
      withOrders.add(o.customerId);
      ev.push({ date: isoDate(new Date(o.doneAt || o.at || c.createdAt)), amount: sum(o) });
    });
    mine.forEach((c) => {
      if (c.status === 'sotib_oldi' && +c.amount > 0 && !withOrders.has(c.id)) ev.push({ date: isoDate(new Date(c.createdAt)), amount: +c.amount });
    });
    return ev;
  }
  // ---------- Bosh sahifa: davr ----------
  const HOME_PERIODS = [['7', '7 kun'], ['30', '30 kun'], ['365', '1 yil'], ['all', 'Hammasi']];
  function periodRange(p) {
    if (p === 'all') return null;
    const n = +p;
    return { from: addDays(-(n - 1)), to: todayISO(), pfrom: addDays(-(2 * n - 1)), pto: addDays(-n) };
  }
  function trend(cur, prev, inv = false) {
    if (prev == null) return '';
    if (!prev) return cur ? `<span class="trend ${inv ? '' : 'up'}">↗ yangi</span>` : '<span class="trend">—</span>';
    const d = ((cur - prev) / prev) * 100;
    const good = inv ? d < 0 : d > 0;
    const cls = Math.abs(d) <= 0.05 ? '' : good ? 'up' : 'down';
    return `<span class="trend ${cls}">${d > 0 ? '↗' : d < 0 ? '↘' : '→'} ${Math.abs(d).toFixed(1)}%</span>`;
  }
  // Kartochka: qiymat, o'tgan davr bilan solishtirish, chiziqda o'tgan davr belgisi
  function kpi(title, value, cur, prev, unit = '', barPct = null, inv = false) {
    const max = Math.max(cur, prev || 0) || 1;
    const fill = barPct != null ? barPct : Math.round((cur / max) * 100);
    const mark = barPct != null || prev == null ? null : Math.round(((prev || 0) / max) * 100);
    return `<div class="kpi">
      <div class="kpi-top"><span>${title}</span>${prev != null ? '<small>o\'tgan davrga nisbatan</small>' : ''}</div>
      <div class="kbar"><i style="width:${fill}%"></i>${mark != null ? `<b style="left:${mark}%" title="O'tgan davr"></b>` : ''}</div>
      <div class="kpi-val"><strong>${value}</strong>${unit ? `<em>${unit}</em>` : ''}${trend(cur, prev, inv)}</div>
    </div>`;
  }
  // ---------- Kichik grafiklar: yarim doira, doira, ustunlar, mini maydon ----------
  const SEG_COLORS = ['var(--primary)', 'var(--info)', 'var(--ok)', 'var(--warn)', 'var(--danger)'];
  // parts: [{ label, v, color }] — yarim doira (gauge)
  function gauge(parts, center, fmt = fmtShort) {
    const total = parts.reduce((a, p) => a + p.v, 0);
    const L = Math.PI * 80;
    let off = 0;
    const arcs = parts.map((p, i) => {
      const len = total ? (p.v / total) * L : 0;
      const s = `<path d="M20,100 A80,80 0 0 1 180,100" pathLength="${L.toFixed(2)}" style="stroke:${p.color || SEG_COLORS[i]}" stroke-dasharray="${len.toFixed(2)} ${L.toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}"/>`;
      off += len;
      return s;
    }).join('');
    return `<div class="gauge">
      <svg viewBox="0 0 200 110" aria-hidden="true"><path class="g-bg" d="M20,100 A80,80 0 0 1 180,100"/>${total ? arcs : ''}</svg>
      <div class="g-center"><b>${center}</b></div>
      ${legend(parts, total, fmt)}
    </div>`;
  }
  // To'liq doira (donut)
  function donut(parts, center, sub, fmt = fmtShort) {
    const total = parts.reduce((a, p) => a + p.v, 0);
    const L = 2 * Math.PI * 60;
    let off = 0;
    const arcs = parts.map((p, i) => {
      const len = total ? (p.v / total) * L : 0;
      const s = `<circle cx="80" cy="80" r="60" style="stroke:${p.color || SEG_COLORS[i]}" stroke-dasharray="${len.toFixed(2)} ${L.toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}"/>`;
      off += len;
      return s;
    }).join('');
    return `<div class="donut">
      <div class="d-wrap"><svg viewBox="0 0 160 160" aria-hidden="true"><circle class="g-bg" cx="80" cy="80" r="60"/>${total ? arcs : ''}</svg>
      <div class="d-center"><b>${center}</b>${sub ? `<small>${sub}</small>` : ''}</div></div>
      ${legend(parts, total, fmt)}
    </div>`;
  }
  function legend(parts, total, fmt) {
    return `<ul class="legend">${parts.map((p, i) => `<li><i style="background:${p.color || SEG_COLORS[i]}"></i><span>${esc(p.label)}</span><b>${fmt(p.v)}</b><small>${total ? Math.round((p.v / total) * 100) : 0}%</small></li>`).join('')}</ul>`;
  }
  // Ustunli grafik (foiz yoki son); items: [{ label, title, v }]
  function bars(items, unit = '', max = null) {
    const m = max || Math.max(1, ...items.map((x) => x.v));
    const every = items.length > 14 ? 5 : 1;
    return `<div class="chart">${items.map((b, i) => `
      <div class="col" title="${esc(b.title || b.label)}: ${Math.round(b.v)}${unit}">
        <span class="v">${b.v ? Math.round(b.v) + unit : ''}</span>
        <div class="bw"><div class="b" style="height:${Math.round((b.v / m) * 100)}%"></div></div>
        <span class="l">${i % every === 0 || i === items.length - 1 ? esc(b.label) : ''}</span>
      </div>`).join('')}</div>`;
  }
  // Mini maydon grafigi (to'lovlar dinamikasi)
  function spark(values) {
    const n = values.length, W = 300, H = 90, m = Math.max(1, ...values) * 1.1;
    const pts = values.map((v, i) => `${((i / Math.max(1, n - 1)) * W).toFixed(1)},${(H - (v / m) * H).toFixed(1)}`);
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      <polygon class="area" points="0,${H} ${pts.join(' ')} ${W},${H}"/><polyline class="ln" points="${pts.join(' ')}"/></svg>`;
  }
  const lastMonths = (n) => {
    const out = [];
    let [y, m] = todayISO().slice(0, 7).split('-').map(Number);
    for (let i = 0; i < n; i++) { out.unshift({ key: `${y}-${pad(m)}`, label: MONTHS[m - 1], title: `${MONTHS[m - 1]} ${y}` }); if (--m < 1) { m = 12; y--; } }
    return out;
  };
  // ---------- Daromad grafigi (SVG maydon grafigi + kursor ostida qiymat) ----------
  let chartSeries = [];
  function revenueChart(p) {
    const ev = salesEvents();
    let buckets = [];
    if (p === 'all' || p === '365') {
      const now = todayISO().slice(0, 7);
      let start = p === '365' ? addDays(-364).slice(0, 7) : (ev.length ? ev.map((e) => e.date.slice(0, 7)).sort()[0] : now);
      const allC = myCustomers().map((c) => c.createdAt.slice(0, 7)).sort()[0];
      if (p === 'all' && allC && allC < start) start = allC;
      let [y, m] = start.split('-').map(Number);
      const [ny, nm] = now.split('-').map(Number);
      while (y < ny || (y === ny && m <= nm)) {
        const key = `${y}-${pad(m)}`;
        buckets.push({ key, label: `${MONTHS[m - 1]} ${String(y).slice(2)}`, full: `${MONTHS[m - 1]} ${y}`, match: (d) => d.slice(0, 7) === key });
        if (++m > 12) { m = 1; y++; }
      }
      if (buckets.length < 2) buckets.unshift({ key: 'x', label: '', full: '', match: () => false });
    } else {
      const n = +p;
      for (let i = n - 1; i >= 0; i--) {
        const d = addDays(-i);
        buckets.push({ key: d, label: `${d.slice(8, 10)}.${d.slice(5, 7)}`, full: fmtDate(d), match: (x) => x === d });
      }
    }
    chartSeries = buckets.map((b) => ({ label: b.full, v: ev.filter((e) => b.match(e.date)).reduce((a, e) => a + e.amount, 0) }));
    const total = chartSeries.reduce((a, s) => a + s.v, 0);
    const max = Math.max(1, ...chartSeries.map((s) => s.v)) * 1.12;
    const W = 1000, H = 260, n = chartSeries.length;
    const pts = chartSeries.map((s, i) => [(i / (n - 1)) * W, H - (s.v / max) * H]);
    // silliq egri chiziq (Catmull-Rom → Bezier)
    let line = `M${pts[0][0]},${pts[0][1]}`;
    for (let i = 0; i < n - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6, Math.min(H, p1[1] + (p2[1] - p0[1]) / 6)];
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6, Math.min(H, p2[1] - (p3[1] - p1[1]) / 6)];
      line += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
    }
    const every = Math.ceil(n / 8);
    const grid = [0.25, 0.5, 0.75, 1].map((f) => `<span class="gy" style="bottom:${f * (100 / 1.12)}%">${fmtShort((max / 1.12) * f)}</span>`).join('');
    return `<div class="card rcard">
      <div class="card-head"><h2>Sotuv dinamikasi</h2><span class="muted">Jami: <b>${fmtMoney(total)}</b> so'm</span></div>
      ${total ? `<div class="rchart" data-n="${n}">
        <div class="gys">${grid}</div>
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id="rgrad" x1="0" y1="0" x2="0" y2="1">
            <stop class="stop-a" offset="0"/><stop class="stop-b" offset="1"/>
          </linearGradient></defs>
          <path d="${line} L${W},${H} L0,${H} Z" class="area"/>
          <path d="${line}" class="ln"/>
        </svg>
        <div class="rguide" hidden><i></i><span></span></div>
      </div>
      <div class="rx">${chartSeries.map((s, i) => `<span style="left:${(i / (n - 1)) * 100}%">${i % every === 0 || i === n - 1 ? esc(buckets[i].label) : ''}</span>`).join('')}</div>`
      : `<div class="chart-empty">Bu davrda yetkazilgan buyurtma yo'q.${p !== 'all' ? ' <button class="link" data-act="home-period" data-p="all">Butun davrni ko\'rish</button>' : ''}</div>`}
    </div>`;
  }
  document.addEventListener('pointermove', (e) => {
    const box = e.target.closest && e.target.closest('.rchart');
    if (!box || !chartSeries.length) return;
    const r = box.getBoundingClientRect();
    const n = chartSeries.length;
    const i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))));
    const g = box.querySelector('.rguide');
    g.hidden = false;
    g.style.left = (i / (n - 1)) * 100 + '%';
    g.querySelector('span').innerHTML = `${esc(chartSeries[i].label)} · <b>${fmtMoney(chartSeries[i].v)} so'm</b>`;
    g.classList.toggle('flip', i > n * 0.7);
    const mx = Math.max(1, ...chartSeries.map((x) => x.v)) * 1.12;
    g.style.setProperty('--y', (100 - (chartSeries[i].v / mx) * 100) + '%');
  });
  document.addEventListener('pointerleave', (e) => {
    if (e.target.classList && e.target.classList.contains('rchart')) { const g = e.target.querySelector('.rguide'); if (g) g.hidden = true; }
  }, true);
  // ---------- Bosh sahifa ----------
  function viewHome() {
    const u = me();
    const list = myCustomers();
    const p = state.homePeriod;
    const rg = periodRange(p);
    const inR = (d, a, b) => !rg || (d >= a && d <= b);
    const cDate = (c) => isoDate(new Date(c.createdAt));
    const ev = salesEvents();
    const calc = (a, b) => {
      const s = ev.filter((e) => inR(e.date, a, b));
      const custs = list.filter((c) => inR(cDate(c), a, b));
      const won = custs.filter((c) => c.status === 'sotib_oldi').length;
      const rev = s.reduce((x, e) => x + e.amount, 0);
      return { rev, deals: s.length, avg: s.length ? rev / s.length : 0, newC: custs.length, conv: custs.length ? (won / custs.length) * 100 : 0 };
    };
    const cur = calc(rg && rg.from, rg && rg.to);
    const prev = rg ? calc(rg.pfrom, rg.pto) : null;
    const today = todayISO();
    const open = myTasks().filter((t) => !t.done && t.date <= today).sort((a, b) => a.date.localeCompare(b.date));
    const recent = list.slice().sort(SORTERS.new).slice(0, 6);
    return `
      <div class="page-head">
        <div><h1>Salom, ${esc(u.name)}!</h1><div class="muted">Bugun: ${fmtDate(today)}${isAdmin() ? ' · barcha operatorlar' : ''}</div></div>
        <div class="btns">
          <div class="seg" role="tablist" aria-label="Davr">${HOME_PERIODS.map(([k, t]) => `<button role="tab" aria-selected="${p === k}" class="${p === k ? 'on' : ''}" data-act="home-period" data-p="${k}">${t}</button>`).join('')}</div>
          <button class="btn primary" data-act="add-customer">+ Yangi mijoz</button>
        </div>
      </div>
      <div class="stats home-stats">
        <button class="stat" data-act="home-filter" data-st=""><small>Jami mijozlar</small><b>${list.length}</b></button>
        <button class="stat" data-act="home-filter" data-st=""><small>Bugun kelganlar</small><b>${list.filter((c) => cDate(c) === today).length}</b></button>
        <button class="stat" data-act="home-filter" data-st="yangi"><small>Aloqa kutayotganlar</small><b style="color:var(--info)">${list.filter((c) => c.status === 'yangi').length}</b></button>
        <button class="stat" data-nav="tasks"><small>Bugungi vazifalar</small><b style="color:var(--warn)">${open.length}</b></button>
        <button class="stat" data-act="home-filter" data-st="sotib_oldi"><small>Sotib olganlar</small><b style="color:var(--ok)">${list.filter((c) => c.status === 'sotib_oldi').length}</b></button>
        <div class="stat"><small>Sotuv summasi (jami)</small><b>${fmtShort(salesEvents().reduce((a, e) => a + e.amount, 0))} <small>so'm</small></b></div>
      </div>
      <div class="kpis">
        ${kpi('Sotuv summasi', fmtShort(cur.rev), cur.rev, prev && prev.rev, "so'm")}
        ${kpi("O'rtacha chek", fmtShort(cur.avg), cur.avg, prev && prev.avg, "so'm")}
        ${kpi('Konversiya', Math.round(cur.conv), cur.conv, prev && prev.conv, '%', Math.round(cur.conv))}
        ${kpi('Yangi mijozlar', cur.newC, cur.newC, prev && prev.newC)}
      </div>
      ${revenueChart(p)}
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
                <div class="who">${avatar(c.name)}<div>
                  <button class="link" data-act="history" data-id="${c.id}">${esc(c.name)}</button>
                  <small>${esc(c.phone)} · ${esc(c.source)}</small>
                </div></div>
                <span class="status st-${c.status}">${STATUSES[c.status]}</span>
              </div>`).join('') : `<div class="empty">Hali mijoz yo'q.<br>"+ Yangi mijoz" tugmasini bosing.</div>`}
          </div>
        </div>
      </div>`;
  }
  // ---------- Sotuv voronkasi (kanban): mijozni sudrab boshqa bosqichga o'tkazish ----------
  function viewPipeline() {
    const q = state.pf.q.trim().toLowerCase();
    const qd = phoneDigits(state.pf.q);
    const list = myCustomers().filter((c) => {
      if (state.pf.op && c.operatorId !== state.pf.op) return false;
      if (!q) return true;
      return c.name.toLowerCase().includes(q) || (qd && phoneDigits(c.phone).includes(qd));
    });
    const today = todayISO();
    const dealValue = (c) => X.orders.filter((o) => o.customerId === c.id && o.status !== 'Rad etildi').reduce((a, o) => a + sum(o), 0);
    const lastAct = (c) => ((c.history || []).slice(-1)[0] || {}).at || c.createdAt;
    const nextTask = (c) => myTasks().filter((t) => t.customerId === c.id && !t.done).sort((a, b) => a.date.localeCompare(b.date))[0];
    const card = (c) => {
      const t = nextTask(c);
      const debt = debtOf(c.id);
      return `<article class="kcard" draggable="true" data-kid="${c.id}" tabindex="0" aria-label="${esc(c.name)}">
        <div class="kc-top">${avatar(c.name)}<div class="kc-name"><button class="link" data-act="history" data-id="${c.id}">${esc(c.name)}</button><small>${esc(c.phone)}</small></div>
          <button class="kc-edit" data-act="edit-customer" data-id="${c.id}" title="Tahrirlash" aria-label="${esc(c.name)}ni tahrirlash">${icon('edit')}</button></div>
        <div class="kc-meta">
          <span class="chip">${esc(c.source)}</span>
          ${dealValue(c) ? `<span class="chip ${c.status === 'sotib_oldi' ? 'ok' : ''}">${fmtShort(dealValue(c))} so'm</span>` : ''}
          ${debt > 0 ? `<span class="chip bad">Qarz ${fmtShort(debt)}</span>` : ''}
          ${t ? `<span class="chip ${t.date < today ? 'bad' : t.date === today ? 'warn' : ''}" title="${esc(t.text)}">⏰ ${t.date === today ? 'Bugun' : fmtDate(t.date).slice(0, 5)}</span>` : ''}
        </div>
        ${isAdmin() ? `<div class="kc-op">${avatar(userName(c.operatorId), 'xs')}${esc(userName(c.operatorId))}</div>` : ''}
        <select class="kc-move" data-change="status" data-id="${c.id}" aria-label="Bosqichni o'zgartirish">${statusSelectOptions(c.status, false)}</select>
      </article>`;
    };
    return `
      <div class="page-head">
        <div><h1>Sotuv voronkasi</h1><div class="muted">${list.length} ta mijoz · oxirgi faollik bo'yicha · kartani sudrab bosqichni o'zgartiring</div></div>
        <button class="btn primary" data-act="add-customer">+ Yangi mijoz</button>
      </div>
      <div class="filters kfilters">
        <input id="pf-q" type="search" placeholder="Ism yoki telefon bo'yicha qidirish..." value="${esc(state.pf.q)}">
        ${isAdmin() ? `<select id="pf-op" aria-label="Operator">${operatorOptions(state.pf.op, true, false)}</select>` : ''}
      </div>
      <div class="kanban">
        ${Object.entries(STATUSES).map(([k, v]) => {
          const cs = list.filter((c) => c.status === k).sort((a, b) => String(lastAct(b)).localeCompare(String(lastAct(a))));
          const total = cs.reduce((a, c) => a + dealValue(c), 0);
          return `<section class="kcol st-${k}" data-kstatus="${k}" aria-label="${v}">
            <header><span class="status st-${k}">${v}</span><b>${cs.length}</b><small>${fmtShort(total)} so'm</small></header>
            <div class="kcards">${cs.map(card).join('') || '<div class="kempty">Bo\'sh</div>'}</div>
            ${k === 'yangi' ? '<button class="kadd" data-act="add-customer">+ Mijoz qo\'shish</button>' : ''}
          </section>`;
        }).join('')}
      </div>`;
  }
  // Sudrab o'tkazish (HTML5 drag & drop). Biznes qoidalari: statusError()
  let dragId = null, dragKind = '';
  document.addEventListener('dragstart', (e) => {
    const c = e.target.closest && e.target.closest('.kcard[draggable="true"]');
    if (!c) return;
    dragKind = c.dataset.oid ? 'order' : 'cust';
    dragId = c.dataset.oid || c.dataset.kid;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
    c.classList.add('dragging');
  });
  document.addEventListener('dragend', (e) => {
    const c = e.target.closest && e.target.closest('.kcard');
    if (c) c.classList.remove('dragging');
    document.querySelectorAll('.kcol.over').forEach((x) => x.classList.remove('over'));
  });
  document.addEventListener('dragover', (e) => {
    const col = e.target.closest && e.target.closest(dragKind === 'order' ? '.kcol[data-ostatus]' : '.kcol[data-kstatus]');
    if (!col || !dragId) return;
    e.preventDefault();
    document.querySelectorAll('.kcol.over').forEach((x) => { if (x !== col) x.classList.remove('over'); });
    col.classList.add('over');
  });
  document.addEventListener('drop', (e) => {
    const col = e.target.closest && e.target.closest(dragKind === 'order' ? '.kcol[data-ostatus]' : '.kcol[data-kstatus]');
    if (!col || !dragId) return;
    e.preventDefault();
    if (dragKind === 'order') {
      const rec = myOrders().find((r) => r.id === dragId);
      dragId = null;
      const to = col.dataset.ostatus;
      if (!rec || rec.status === to) { renderMain(); return; }
      const err = setOrderStatus(rec, to);
      if (err) { toast(err, 'error'); renderMain(); return; }
      toast(`${prod(rec.productId).name}: ${to}`, 'ok');
      return;
    }
    const c = findCustomer(dragId);
    dragId = null;
    const to = col.dataset.kstatus;
    if (!c || c.status === to) { renderMain(); return; }
    const err = statusError(c, to);
    if (err) { toast(err, 'error'); renderMain(); return; }
    setStatus(c, to);
    saveCustomers();
    renderMain();
    toast(`${c.name}: ${STATUSES[to]}`, 'ok');
  });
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
          <button class="btn" data-act="export-xlsx">⬇ Excel</button>
          <button class="btn" data-act="export">⬇ CSV</button>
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
                <td data-label="Mijoz"><div class="who">${avatar(c.name)}<button class="link" data-act="history" data-id="${c.id}">${esc(c.name)}</button></div></td>
                <td data-label="Telefon"><a href="tel:${esc(phoneDigits(c.phone))}">${esc(c.phone)}</a></td>
                <td data-label="Manba">${esc(c.source)}</td>
                <td data-label="Holat">
                  <div>
                    <select data-change="status" data-id="${c.id}">${statusSelectOptions(c.status, false)}</select>
                    ${c.status === 'sotib_oldi' && +c.amount > 0 ? `<span class="amt">${fmtMoney(c.amount)} so'm</span>` : ''}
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
      box.dataset.names = JSON.stringify(list.map((f) => f.name));
      box.innerHTML = list.length ? list.map((f) => `
        <div class="file-row">
          <a href="/api/files/download?key=${encodeURIComponent(f.key)}">📄 ${esc(f.name)}</a>
          <small>${fmtSize(f.size)}</small>
          ${isAdmin() ? `<button type="button" class="btn small danger" data-act="del-file" data-id="${esc(cid)}" data-key="${esc(f.key)}" aria-label="O'chirish">✕</button>` : ''}
        </div>`).join('') : "Hujjat yo'q";
    } catch (e) { box.textContent = "Hujjatlar serveridan yuklab bo'lmadi"; }
  }
  async function uploadFile(cid) {
    const inp = $('#file-input');
    const f = inp && inp.files[0];
    if (!f) return alert('Avval fayl tanlang');
    if (f.size > 10 * 1024 * 1024) return alert('Fayl 10 MB dan oshmasligi kerak');
    const btn = $('[data-act="upload-file"]');
    if (btn && btn.disabled) return; // yuklanayotgan paytda qayta bosish
    let names = [];
    try { names = JSON.parse(($('#files-list') || {}).dataset?.names || '[]'); } catch (e) { /* bo'sh */ }
    if (names.includes(f.name) && !confirm(`"${f.name}" nomli hujjat allaqachon yuklangan. Yana yuklaysizmi?`)) return;
    if (btn) { btn.disabled = true; btn.textContent = 'Yuklanmoqda...'; }
    try {
      const r = await fetch('/api/files?customer=' + encodeURIComponent(cid) + '&name=' + encodeURIComponent(f.name), {
        method: 'POST',
        headers: { 'Content-Type': f.type || 'application/octet-stream' },
        body: f
      });
      if (!r.ok) throw new Error('x');
    } catch (e) {
      if (btn) { btn.disabled = false; btn.textContent = '⬆ Hujjat yuklash'; }
      return alert("Yuklab bo'lmadi (fayl turi yoki hajmi mos emas, yoki server xatosi)");
    }
    toast('Hujjat yuklandi: ' + f.name, 'ok');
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
        ${c.status === 'sotib_oldi' && +c.amount > 0 ? `<span class="amt" style="display:inline">${fmtMoney(c.amount)} so'm</span>` : ''}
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
  // ---------- Haqiqiy Excel (.xlsx) fayl: kutubxonasiz, oddiy ZIP (siqmasdan) + SpreadsheetML ----------
  const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  function zipStore(files) { // files: [[nom, matn]]
    const enc = new TextEncoder(), parts = [], central = [];
    let offset = 0;
    const d = new Date(), dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    for (const [name, text] of files) {
      const nb = enc.encode(name), data = enc.encode(text), crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint16(10, dosTime, true); h.setUint16(12, dosDate, true); h.setUint32(14, crc, true);
      h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nb.length, true); h.setUint16(28, 0, true);
      parts.push(new Uint8Array(h.buffer), nb, data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
      c.setUint16(12, dosTime, true); c.setUint16(14, dosDate, true); c.setUint32(16, crc, true);
      c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nb.length, true);
      c.setUint32(42, offset, true);
      central.push(new Uint8Array(c.buffer), nb);
      offset += 30 + nb.length + data.length;
    }
    const cdSize = central.reduce((a, x) => a + x.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, cdSize, true); e.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  function xlsxBlob(sheetName, head, rows, widths) {
    const x = (v) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const col = (i) => String.fromCharCode(65 + i);
    const cell = (v, r, i, s) => typeof v === 'number' && isFinite(v)
      ? `<c r="${col(i)}${r}"${s ? ` s="${s}"` : ''}><v>${v}</v></c>`
      : `<c r="${col(i)}${r}" t="inlineStr"${s ? ` s="${s}"` : ''}><is><t xml:space="preserve">${x(v)}</t></is></c>`;
    const sheetRows = [head, ...rows].map((r, ri) => `<row r="${ri + 1}">${r.map((v, i) => cell(v, ri + 1, i, ri === 0 ? 1 : (typeof v === 'number' && i > 0 ? 2 : 0))).join('')}</row>`).join('');
    const ns = 'http://schemas.openxmlformats.org';
    return zipStore([
      ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
      ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets><sheet name="${x(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${ns}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
      ['xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="${ns}/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF1EEFB"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`],
      ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${ns}/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${sheetRows}</sheetData><autoFilter ref="A1:${col(head.length - 1)}${rows.length + 1}"/></worksheet>`]
    ]);
  }
  // ---------- Mijozlarni yuklab olish: Excel (.xlsx) va CSV ----------
  function csvCell(v) {
    let s = String(v == null ? '' : v).replace(/\r?\n/g, ' ');
    if (/^[=@\-]/.test(s)) s = "'" + s; // formula in'ektsiyasidan himoya
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function exportRows() {
    const list = filteredCustomers();
    if (!list.length) { alert("Yuklash uchun mijozlar yo'q"); return null; }
    const head = ['№', 'Ism', 'Telefon', 'Manba', 'Holat', 'Operator', "Summa (so'm)", 'Izoh', "Qo'shilgan sana"];
    const rows = list.map((c, i) => [
      i + 1, c.name, c.phone, c.source, STATUSES[c.status], userName(c.operatorId), +c.amount || 0, c.note || '', fmtDate(isoDate(new Date(c.createdAt)))
    ]);
    return { head, rows };
  }
  function exportXLSX() {
    const r = exportRows(); if (!r) return;
    // formula in'ektsiyasidan himoya: matn "=" bilan boshlansa, apostrof qo'shiladi
    const safe = r.rows.map((row) => row.map((v) => (typeof v === 'string' && /^[=+@\-]/.test(v) ? "'" + v : v)));
    download(xlsxBlob('Mijozlar', r.head, safe, [6, 24, 18, 12, 12, 16, 16, 36, 16]), `olcha_mijozlar_${todayISO()}.xlsx`);
  }
  function exportCSV() {
    const r = exportRows(); if (!r) return;
    const { head, rows } = r;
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
    const days = { week: 6, month: 29 }[state.period];
    const from = addDays(-days);
    return list.filter((c) => isoDate(new Date(c.createdAt)) >= from);
  }
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const sumAmount = (arr) => arr.filter((c) => c.status === 'sotib_oldi').reduce((s, c) => s + (+c.amount || 0), 0);
  // Diagramma tanlangan davrga moslashadi: 7/30 kun — kunlar, butun davr — oylar bo'yicha
  const MONTHS = ['Yan', 'Fev', 'Mar', 'Apr', 'May', 'Iyun', 'Iyul', 'Avg', 'Sen', 'Okt', 'Noy', 'Dek'];
  function trendBuckets(all) {
    const p = state.period;
    if (p === 'all') {
      const months = all.map((c) => c.createdAt.slice(0, 7));
      const now = todayISO().slice(0, 7);
      let start = months.length ? months.reduce((a, b) => (a < b ? a : b)) : now;
      const out = [];
      let [y, m] = start.split('-').map(Number);
      const [ny, nm] = now.split('-').map(Number);
      while (y < ny || (y === ny && m <= nm)) {
        const key = `${y}-${pad(m)}`;
        out.push({ key, label: `${MONTHS[m - 1]} ${String(y).slice(2)}`, title: `${MONTHS[m - 1]} ${y}`, match: (c) => c.createdAt.slice(0, 7) === key });
        if (++m > 12) { m = 1; y++; }
      }
      return { title: "Oylar bo'yicha kelgan mijozlar", items: out.slice(-12) };
    }
    const n = p === 'month' ? 30 : 7;
    const items = [];
    for (let i = n - 1; i >= 0; i--) {
      const d = addDays(-i);
      items.push({ key: d, label: `${d.slice(8, 10)}.${d.slice(5, 7)}`, title: fmtDate(d), match: (c) => isoDate(new Date(c.createdAt)) === d });
    }
    return { title: `Oxirgi ${n} kunda kelgan mijozlar`, items };
  }
  function trendChart(all) {
    const { title, items } = trendBuckets(all);
    const counts = items.map((b) => all.filter(b.match).length);
    const total = counts.reduce((a, b) => a + b, 0);
    const max = Math.max(1, ...counts);
    const every = items.length > 14 ? 5 : 1; // zich bo'lsa, har 5-yorliq
    const body = total
      ? `<div class="chart" role="img" aria-label="${esc(title)}">${items.map((b, i) => `
          <div class="col" title="${b.title}: ${counts[i]} ta">
            <span class="v">${counts[i] || ''}</span>
            <div class="bw"><div class="b" style="height:${Math.round((counts[i] / max) * 100)}%"></div></div>
            <span class="l">${i % every === 0 || i === items.length - 1 ? b.label : ''}</span>
          </div>`).join('')}</div>`
      : `<div class="chart-empty">Bu davrda yangi mijoz kelmagan.
          ${state.period !== 'all' ? '<button class="link" data-act="period-all">Butun davrni ko\'rish</button>' : ''}</div>`;
    return `<div class="card"><div class="card-head"><h2>${title}</h2><span class="muted">Jami: ${total}</span></div>${body}</div>`;
  }
  function viewReport() {
    const all = myCustomers();
    const list = periodFilter(all);
    const total = list.length;
    const bought = list.filter((c) => c.status === 'sotib_oldi').length;
    const P = { week: '7', month: '30', all: 'all' }[state.period];
    const rg = periodRange(P);
    const inR = (d, a, b) => !rg || (d >= a && d <= b);
    const cDate = (c) => isoDate(new Date(c.createdAt));
    const delivered = myOrders().filter((o) => o.status === 'Yetkazildi');
    const oDate = (o) => isoDate(new Date(o.doneAt || o.at || (findCustomer(o.customerId) || {}).createdAt));
    const calc = (a, b) => {
      const ds = delivered.filter((o) => inR(oDate(o), a, b));
      const rev = ds.reduce((x, o) => x + sum(o), 0);
      const custs = all.filter((c) => inR(cDate(c), a, b));
      const won = custs.filter((c) => c.status === 'sotib_oldi').length;
      const cyc = ds.map((o) => { const c = findCustomer(o.customerId); return c ? (new Date(o.doneAt || o.at || c.createdAt) - new Date(c.createdAt)) / 864e5 : 0; });
      const acts = custs.reduce((x, c) => x + (c.history || []).length, 0);
      return { rev, deals: ds.length, conv: custs.length ? (won / custs.length) * 100 : 0, avg: ds.length ? rev / ds.length : 0,
        cycle: cyc.length ? cyc.reduce((x, y) => x + y, 0) / cyc.length : 0, act: custs.length ? acts / custs.length : 0 };
    };
    const cur = calc(rg && rg.from, rg && rg.to);
    const prev = rg ? calc(rg.pfrom, rg.pto) : null;
    // Manbalar bo'yicha sotuv summasi (xarita o'rniga: bizda mijoz manzili yo'q, manba bor)
    const bySrc = SOURCES.map((s, i) => ({ label: s, v: delivered.filter((o) => inR(oDate(o), rg && rg.from, rg && rg.to) && (findCustomer(o.customerId) || {}).source === s).reduce((x, o) => x + sum(o), 0), color: SEG_COLORS[i] }));
    // Oylik konversiya (oxirgi 12 oy)
    const conv = lastMonths(12).map((m) => {
      const cs = all.filter((c) => c.createdAt.slice(0, 7) === m.key);
      return { label: m.label, title: `${m.title} · ${cs.length} mijoz`, v: cs.length ? (cs.filter((c) => c.status === 'sotib_oldi').length / cs.length) * 100 : 0 };
    });
    const sources = SOURCES.map((s) => {
      const arr = list.filter((c) => c.source === s);
      const b = arr.filter((c) => c.status === 'sotib_oldi').length;
      return { s, n: arr.length, b, conv: pct(b, arr.length), sum: sumAmount(arr) };
    });
    const maxSrc = Math.max(1, ...sources.map((x) => x.n));
    const stat = Object.entries(STATUSES).map(([k, v]) => ({ k, v, n: list.filter((c) => c.status === k).length }));
    let opBlock = '';
    if (isAdmin()) {
      const rows = operators().map((o) => {
        const arr = list.filter((c) => c.operatorId === o.id);
        const b = arr.filter((c) => c.status === 'sotib_oldi').length;
        return `<tr><td><div class="who">${avatar(o.name)}${esc(o.name)}</div></td><td>${arr.length}</td><td>${b}</td><td>${pct(b, arr.length)}%</td><td>${fmtMoney(sumAmount(arr))}</td></tr>`;
      }).join('');
      opBlock = `
        <div class="card">
          <h2>Operatorlar bo'yicha</h2>
          <div class="table-wrap" style="border:0;box-shadow:none">
          <table>
            <thead><tr><th>Operator</th><th>Mijozlar</th><th>Sotib oldi</th><th>Konversiya</th><th>Summa (so'm)</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="5" class="empty">Operator yo\'q</td></tr>'}</tbody>
          </table>
          </div>
        </div>`;
    }
    const dayFmt = (v) => (v ? v.toFixed(1) : '0');
    return `
      <div class="page-head">
        <div><h1>Hisobot</h1><div class="muted">${isAdmin() ? 'Barcha operatorlar' : 'Faqat sizning mijozlaringiz'}${rg ? ` · o'tgan davr bilan solishtirilgan` : ''}</div></div>
        <select id="period" style="width:auto" aria-label="Davr">
          <option value="week" ${state.period === 'week' ? 'selected' : ''}>Oxirgi 7 kun</option>
          <option value="month" ${state.period === 'month' ? 'selected' : ''}>Oxirgi 30 kun</option>
          <option value="all" ${state.period === 'all' ? 'selected' : ''}>Butun davr</option>
        </select>
      </div>
      <div class="kpis k6">
        ${kpi('Sotuv summasi', fmtShort(cur.rev), cur.rev, prev && prev.rev, "so'm")}
        ${kpi('Yopilgan bitimlar', cur.deals, cur.deals, prev && prev.deals)}
        ${kpi('Konversiya', Math.round(cur.conv), cur.conv, prev && prev.conv, '%', Math.round(cur.conv))}
        ${kpi("O'rtacha chek", fmtShort(cur.avg), cur.avg, prev && prev.avg, "so'm")}
        ${kpi("O'rtacha sotuv sikli", dayFmt(cur.cycle), cur.cycle, prev && prev.cycle, 'kun', null, true)}
        ${kpi('Mijozga faollik', dayFmt(cur.act), cur.act, prev && prev.act, 'amal')}
      </div>
      <div class="grid-2 r-top">
        ${revenueChart(P)}
        <div class="card">
          <div class="card-head"><h2>Manbalar bo'yicha sotuv</h2><span class="muted">so'm</span></div>
          ${gauge(bySrc, fmtShort(bySrc.reduce((a, x) => a + x.v, 0)))}
        </div>
      </div>
      <div class="grid-2 r-mid">
        <div class="card">
          <div class="card-head"><h2>Holatlar bo'yicha mijozlar</h2><span class="muted">${total} ta</span></div>
          ${donut(stat.map((x) => ({ label: x.v, v: x.n, color: { yangi: 'var(--info)', aloqada: 'var(--warn)', qiziqdi: 'var(--primary)', sotib_oldi: 'var(--ok)', rad_etdi: 'var(--danger)' }[x.k] })), total, 'mijoz', (v) => v)}
        </div>
        <div class="card">
          <div class="card-head"><h2>Oylik konversiya</h2><span class="muted">kelgan mijozlardan sotib olganlar, %</span></div>
          ${conv.some((x) => x.v) ? bars(conv, '%', 100) : '<div class="chart-empty">Hali sotuv yo\'q.</div>'}
        </div>
      </div>
      <div class="card">
        <h2>Manbalar bo'yicha taqqoslash</h2>
        <div class="table-wrap" style="border:0;box-shadow:none">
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
      ${opBlock}`;
  }
  // ---------- Rollar va ruxsatlar (README'dagi jadval bilan bir xil) ----------
  // [amal, admin, operator]  — server ham aynan shu qoidalarni tekshiradi
  const PERMS = [
    ['Barcha mijozlarni ko\'rish', true, false],
    ['O\'z mijozlarini ko\'rish va tahrirlash', true, true],
    ['Mijoz qo\'shish', true, true],
    ['Mijozni operatorga biriktirish', true, false],
    ['Mijozni o\'chirish', true, false],
    ['Eslatma qo\'yish', true, true],
    ['Buyurtma kiritish va holatini o\'zgartirish', false, true],
    ['To\'lov kiritish', false, true],
    ['Buyurtma va to\'lovni o\'chirish', true, false],
    ['Mahsulot katalogini boshqarish', true, false],
    ['Hujjat yuklash (S3)', true, true],
    ['Hujjatni o\'chirish', true, false],
    ['To\'liq hisobot va operatorlar natijasi', true, false],
    ['O\'z hisoboti', true, true],
    ['Xodim qo\'shish, parolini tiklash', true, false],
    ['Zaxira nusxa olish va tiklash', true, false],
    ['O\'z parolini o\'zgartirish', true, true]
  ];
  const yes = (v) => (v ? '<span class="perm yes" aria-label="Ruxsat bor">✓</span>' : '<span class="perm no" aria-label="Ruxsat yo\'q">—</span>');
  // ---------- Sozlamalar (faqat admin): foydalanuvchilar, ruxsatlar, zaxira ----------
  function viewUsers() {
    return `
      <div class="page-head">
        <div><h1>Sozlamalar</h1><div class="muted">Xodimlar, ruxsatlar va zaxira nusxa</div></div>
        <button class="btn primary" data-act="add-user">+ Yangi operator</button>
      </div>
      <div class="group-title" style="margin-top:0">Foydalanuvchilar</div>
      <div class="table-wrap">
        <table class="responsive">
          <thead><tr><th>Ism</th><th>Login</th><th>Rol</th><th>Mijozlar</th><th></th></tr></thead>
          <tbody>
            ${state.users.map((u) => `
              <tr>
                <td data-label="Ism"><b>${esc(u.name)}</b>${u.id === state.sessionId ? ' <span class="muted">(siz)</span>' : ''}</td>
                <td data-label="Login">${esc(u.login)}</td>
                <td data-label="Rol"><span class="role role-${esc(u.role)}">${ROLES[u.role]}</span></td>
                <td data-label="Mijozlar">${u.role === 'operator' ? state.customers.filter((c) => c.operatorId === u.id).length : '—'}</td>
                <td class="no-label">
                  <div class="actions">
                    ${u.id !== state.sessionId ? `<button class="btn small" data-act="pass-user" data-id="${u.id}">Parolni tiklash</button>
                    <button class="btn small danger" data-act="del-user" data-id="${u.id}">O'chirish</button>` : ''}
                  </div>
                </td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div class="group-title">Rollar va ruxsatlar</div>
      <div class="table-wrap">
        <table class="perms">
          <thead><tr><th>Amal</th><th>Admin</th><th>Operator</th></tr></thead>
          <tbody>${PERMS.map(([a, ad, op]) => `<tr><td>${a}</td><td>${yes(ad)}</td><td>${yes(op)}</td></tr>`).join('')}</tbody>
        </table>
      </div>
      <div class="group-title">Zaxira nusxa</div>
      <div class="card">
        <p class="muted">Ma'lumotlar Amazon RDS bazasida saqlanadi va baza har kuni avtomatik zaxiralanadi.
          Qo'shimcha ravishda bu yerdan JSON fayl ko'rinishida nusxa olib qo'yishingiz mumkin.
          Foydalanuvchilar va parollar faylga kirmaydi.</p>
        <div class="btns">
          <button class="btn" data-act="backup">⬇ Zaxira yuklab olish (.json)</button>
          <button class="btn" data-act="restore">⬆ Zaxiradan tiklash</button>
        </div>
        <input type="file" id="restore-file" accept=".json,application/json" hidden>
      </div>`;
  }
  const PASS_HINT = 'kamida 8 belgi';
  function userForm() {
    return `
      <form id="user-form">
        <h2>Yangi operator</h2>
        <label for="u-name">Ism</label>
        <input id="u-name" required>
        <label for="u-login">Login</label>
        <input id="u-login" required autocapitalize="off" pattern="[a-zA-Z0-9._\\-]{3,32}" title="3-32 belgi: harf, raqam, . _ -">
        <label for="u-pass">Parol (${PASS_HINT})</label>
        <input id="u-pass" type="text" required minlength="8" autocomplete="new-password">
        <div class="error" id="u-err"></div>
        <div class="modal-actions">
          <button type="button" class="btn" data-act="close">Bekor qilish</button>
          <button type="submit" class="btn primary">Qo'shish</button>
        </div>
      </form>`;
  }
  async function submitUser(e) {
    e.preventDefault();
    try {
      const r = await api('POST', '/api/users', {
        name: $('#u-name').value.trim(), login: $('#u-login').value.trim(), password: $('#u-pass').value
      });
      state.users = r.users;
      closeModal(); renderMain(); toast("Operator qo'shildi", 'ok');
    } catch (ex) { $('#u-err').textContent = ex.message; }
  }
  async function changePassword(id) {
    const u = state.users.find((x) => x.id === id);
    const p = prompt(`"${u.name}" uchun yangi parol (${PASS_HINT}):`);
    if (p == null) return;
    try {
      await api('POST', `/api/users/${encodeURIComponent(id)}/password`, { password: p });
      toast("Parol o'zgartirildi", 'ok');
    } catch (ex) { alert(ex.message); }
  }
  async function deleteUser(id) {
    const u = state.users.find((x) => x.id === id);
    if (!confirm(`"${u.name}" ni o'chirasizmi?`)) return;
    try {
      const r = await api('DELETE', `/api/users/${encodeURIComponent(id)}`);
      state.users = r.users;
      renderMain(); toast("Xodim o'chirildi", 'ok');
    } catch (ex) { alert(ex.message); }
  }
  // O'z parolini o'zgartirish (har bir foydalanuvchi uchun)
  function passForm() {
    return `
      <form id="pass-form">
        <h2>Parolni o'zgartirish</h2>
        <label for="p-old">Joriy parol</label>
        <input id="p-old" type="password" required autocomplete="current-password">
        <label for="p-new">Yangi parol (${PASS_HINT})</label>
        <input id="p-new" type="password" required minlength="8" autocomplete="new-password">
        <label for="p-new2">Yangi parolni takrorlang</label>
        <input id="p-new2" type="password" required minlength="8" autocomplete="new-password">
        <div class="error" id="p-err"></div>
        <div class="modal-actions">
          <button type="button" class="btn" data-act="close">Bekor qilish</button>
          <button type="submit" class="btn primary">Saqlash</button>
        </div>
      </form>`;
  }
  async function submitPass(e) {
    e.preventDefault();
    const err = $('#p-err');
    const np = $('#p-new').value;
    if (np !== $('#p-new2').value) { err.textContent = 'Yangi parollar bir xil emas'; return; }
    try {
      await api('POST', '/api/password', { oldPassword: $('#p-old').value, newPassword: np });
      closeModal(); toast("Parol o'zgartirildi", 'ok');
    } catch (ex) { err.textContent = ex.message; }
  }
  // ---------- Zaxira nusxa (faqat admin) ----------
  function backupJSON() {
    const data = {
      app: 'olcha-crm', version: 6, exportedAt: new Date().toISOString(),
      customers: state.customers, tasks: state.tasks, extra: X
    };
    download(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `olcha_zaxira_${todayISO()}.json`);
  }
  function restoreJSON(file) {
    const fr = new FileReader();
    fr.onload = async () => {
      let d;
      try {
        d = JSON.parse(fr.result);
        if (!Array.isArray(d.customers) || !Array.isArray(d.tasks)) throw new Error('format');
      } catch (err) { alert("Fayl noto'g'ri yoki buzilgan."); return; }
      if (!confirm(`Zaxiradan tiklansinmi? Hozirgi mijozlar, eslatmalar va savdo ma'lumotlari almashtiriladi.\nMijozlar: ${d.customers.length}, eslatmalar: ${d.tasks.length}`)) return;
      try {
        await api('POST', '/api/restore', { customers: d.customers, tasks: d.tasks, extra: d.extra || {} });
        alert("Ma'lumotlar tiklandi.");
        location.reload();
      } catch (ex) { alert('Tiklab bo\'lmadi: ' + ex.message); }
    };
    fr.readAsText(file);
  }
  // ---------- YANGI BO'LIMLAR: Sotuvlar, Mahsulotlar, Buyurtmalar, To'lovlar, Xodimlar ----------
  const X = BOOT.crm_extra || { products: [], orders: [], payments: [] }; // savdo ma'lumotlari (serverdan)
  ['products', 'orders', 'payments'].forEach((k) => { if (!Array.isArray(X[k])) X[k] = []; });
  // Serverda allaqachon bor yozuvlar ro'yxati (o'chirilganini aniqlash uchun)
  synced.crm_customers = idsOf(state.customers);
  synced.crm_tasks = idsOf(state.tasks);
  ['products', 'orders', 'payments'].forEach((k) => { synced[k] = idsOf(X[k]); });
  const ORDER_ST = ['Yangi', 'Yetkazilmoqda', 'Yetkazildi', 'Rad etildi'];
  const opt = (list, sel) => list.map(([v, t]) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(t)}</option>`).join('');
  const prod = (id) => X.products.find((p) => p.id === id) || { name: '—', price: 0 };
  const cust = (id) => (findCustomer(id) || { name: '—' }).name;
  const sum = (o) => (o.price != null ? o.price : prod(o.productId).price) * o.qty;
  const orderName = (id) => { const o = X.orders.find((x) => x.id === id); return o ? `${cust(o.customerId)} — ${prod(o.productId).name}` : '—'; };
  const stSelect = (t, r, list) => `<select data-q="st" data-t="${t}" data-id="${r.id}">${opt(list.map((s) => [s, s]), r.status)}</select>`;
  // Hamma sahifa shu bitta funksiya bilan chiziladi: sarlavha + (forma) + jadval
  // O'chirish tugmasi faqat adminga ko'rinadi (operator buyurtma/to'lovni o'chirib "yashira" olmasin)
  const page = (title, form, head, rows, t, top = '', mid = '') => {
    const del = t && isAdmin();
    return `
    <div class="page-head"><h1>${title}</h1></div>${top}
    ${form ? `<form class="card" data-q="add" data-t="${t}" style="display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">${form}<button class="btn primary">+ Qo'shish</button></form>` : ''}
    ${mid}
    ${head ? `<div class="table-wrap"><table class="responsive"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}${del ? '<th></th>' : ''}</tr></thead><tbody>
    ${rows.length ? rows.map((r) => `<tr>${r.cells.map((c, i) => `<td data-label="${head[i]}">${c}</td>`).join('')}${del ? `<td><button class="btn small danger" data-q="del" data-t="${t}" data-id="${r.id}">✕</button></td>` : ''}</tr>`).join('') : '<tr><td colspan="9" class="empty">Hozircha bo\'sh</td></tr>'}
    </tbody></table></div>` : ''}`;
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
  // Rasmni kichraytirib (600px) saqlaymiz: kartada tiniq, hajmi kichik
  function resizeImage(file, max = 600) {
    return new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => {
        const img = new Image();
        img.onload = () => {
          const k = Math.min(1, max / Math.max(img.width, img.height));
          const c = document.createElement('canvas');
          c.width = Math.round(img.width * k);
          c.height = Math.round(img.height * k);
          const g = c.getContext('2d');
          g.fillStyle = '#fff'; // shaffof PNG JPEG'da qora bo'lmasin
          g.fillRect(0, 0, c.width, c.height);
          g.drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/jpeg', 0.82));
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
    X.orders.push({ id: uid(), customerId: cid, productId: p.id, qty, status: 'Yangi', price: p.price, at: new Date().toISOString() });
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
  // ---------- Buyurtma holatini o'zgartirish (jadval, kanban va sudrash uchun yagona joy) ----------
  function setOrderStatus(rec, val) {
    if (isAdmin()) return "Buyurtma holatini operator yuritadi.";
    if (!rec || rec.status === val) return null;
    if (val === 'Rad etildi' && paidOf(rec.id) > 0) return "Bu buyurtmaga to'lov qilingan. Bekor qilish uchun adminga murojaat qiling.";
    const c = findCustomer(rec.customerId);
    if (c) addHistory(c, 'order', `Buyurtma holati: ${rec.status} → ${val} (${prod(rec.productId).name})`);
    rec.status = val;
    if (val === 'Yetkazildi') rec.doneAt = new Date().toISOString();
    syncCustomer(rec.customerId);
    saveX();
    return null;
  }
  const ORDER_COLORS = { Yangi: 'var(--info)', Yetkazilmoqda: 'var(--warn)', Yetkazildi: 'var(--ok)', 'Rad etildi': 'var(--danger)' };
  // To'lov holati: [kalit, matn]
  function payState(o) {
    if (o.status === 'Rad etildi') return ['off', 'Bekor'];
    const paid = paidOf(o.id), total = sum(o);
    if (paid >= total) return ['ok', "To'langan"];
    if (paid > 0) return ['part', 'Qisman'];
    return o.status === 'Yetkazildi' ? ['bad', "To'lanmagan"] : ['wait', 'Kutilmoqda'];
  }
  const payChip = (o) => { const [k, t] = payState(o); return `<span class="pchip p-${k}">${t}</span>`; };
  function orderCard(o) {
    const p = prod(o.productId), c = findCustomer(o.customerId) || { id: '', name: '—', phone: '' };
    const paid = paidOf(o.id);
    return `<article class="kcard ocard" ${isAdmin() ? '' : 'draggable="true"'} data-oid="${o.id}">
      <div class="oc-img">${p.image ? `<img src="${p.image}" alt="${esc(p.name)}" loading="lazy">` : icon('box')}</div>
      <div class="oc-head"><b>${esc(p.name)}</b>${payChip(o)}</div>
      <dl class="oc-dl">
        <dt>Mijoz</dt><dd><button class="link" data-act="history" data-id="${c.id}">${esc(c.name)}</button></dd>
        <dt>Soni</dt><dd>${o.qty} ta</dd>
        <dt>Summa</dt><dd><b>${fmtMoney(sum(o))} so'm</b></dd>
        <dt>To'langan</dt><dd>${paid ? fmtMoney(paid) + " so'm" : '—'}</dd>
        ${isAdmin() ? `<dt>Operator</dt><dd>${esc(userName(c.operatorId))}</dd>` : ''}
        <dt>Sana</dt><dd>${o.at ? fmtDate(isoDate(new Date(o.at))) : '—'}</dd>
      </dl>
      ${isAdmin() ? '' : `<div class="kc-move">${stSelect('orders', o, ORDER_ST)}</div>`}
    </article>`;
  }
  function ordersBoard(list) {
    return `<div class="kanban">${ORDER_ST.map((s) => {
      const os = list.filter((o) => o.status === s).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
      const total = os.reduce((a, o) => a + sum(o), 0);
      return `<section class="kcol" style="--c:${ORDER_COLORS[s]}" data-ostatus="${s}" aria-label="${s}">
        <header><span class="status" style="--c:${ORDER_COLORS[s]}">${s}</span><b>${os.length}</b>${total ? `<small>${fmtShort(total)} so'm</small>` : ''}</header>
        <div class="kcards">${os.map(orderCard).join('') || '<div class="kempty">Bo\'sh</div>'}</div>
      </section>`;
    }).join('')}</div>`;
  }
  const viewSeg = (key, cur, opts) => `<div class="seg" role="tablist">${opts.map(([k, t]) => `<button role="tab" aria-selected="${cur === k}" class="${cur === k ? 'on' : ''}" data-act="view-mode" data-key="${key}" data-v="${k}">${t}</button>`).join('')}</div>`;
  // Kartochka: rangli ikonka + qiymat + o'tgan oyga nisbatan
  const pkCard = (ic, color, title, value, cur, prev) => `<div class="pk"><span class="pk-ic" style="--c:${color}">${icon(ic)}</span>
    <div><small>${title}</small><b>${value} <em>so'm</em></b>${prev != null ? `<span class="pk-t">${trend(cur, prev)} <small>o'tgan oyga nisbatan</small></span>` : ''}</div></div>`;
  function paymentsTop() {
    const ords = myOrders(), pays = myPayments();
    const live = ords.filter((o) => o.status !== 'Rad etildi');
    const m0 = todayISO().slice(0, 7), m1 = lastMonths(2)[0].key;
    const inM = (d, m) => String(d || '').slice(0, 7) === m;
    const salesM = (m) => live.filter((o) => inM(o.at, m)).reduce((a, o) => a + sum(o), 0);
    const paidM = (m) => pays.filter((p) => inM(p.at, m)).reduce((a, p) => a + p.amount, 0);
    const totalSales = live.reduce((a, o) => a + sum(o), 0);
    const paid = pays.reduce((a, p) => a + p.amount, 0);
    const debt = myCustomers().reduce((a, c) => a + debtOf(c.id), 0);
    const waiting = live.filter((o) => o.status !== 'Yetkazildi').reduce((a, o) => a + dueOf(o), 0);
    // So'nggi 30 kun to'lovlari
    const days = []; for (let i = 29; i >= 0; i--) days.push(addDays(-i));
    const daily = days.map((d) => pays.filter((p) => p.at && isoDate(new Date(p.at)) === d).reduce((a, p) => a + p.amount, 0));
    const f = state.payF;
    const q = f.q.trim().toLowerCase();
    const rows = ords.filter((o) => {
      const c = findCustomer(o.customerId) || { name: '', phone: '' };
      if (f.st && payState(o)[0] !== f.st) return false;
      return !q || c.name.toLowerCase().includes(q) || prod(o.productId).name.toLowerCase().includes(q) || phoneDigits(c.phone).includes(phoneDigits(q) || '@');
    }).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const states = [['', 'Barchasi'], ['ok', "To'langan"], ['part', 'Qisman'], ['bad', "To'lanmagan"], ['wait', 'Kutilmoqda'], ['off', 'Bekor']];
    return `
      <div class="pks">
        ${pkCard('cart', 'var(--info)', 'Jami savdo', fmtMoney(totalSales), salesM(m0), salesM(m1))}
        ${pkCard('wallet', 'var(--ok)', "To'langan", fmtMoney(paid), paidM(m0), paidM(m1))}
        ${pkCard('bell', 'var(--danger)', 'Qarz (yetkazilgan)', fmtMoney(debt))}
      </div>
      <div class="pay-grid">
        <div class="card inv">
          <div class="card-head"><h2>Hisob-kitoblar</h2>
            <div class="inv-tools">
              <input id="pay-q" type="search" placeholder="Mijoz yoki mahsulot..." value="${esc(f.q)}" aria-label="Qidirish">
              <select id="pay-st" aria-label="To'lov holati">${opt(states, f.st)}</select>
            </div>
          </div>
          <div class="table-wrap" style="border:0;box-shadow:none;margin:0">
          <table class="responsive">
            <thead><tr><th>Mijoz</th><th>Mahsulot</th><th>Buyurtma</th><th>To'lov</th><th>Summa</th><th>Qoldiq</th></tr></thead>
            <tbody>${rows.length ? rows.map((o) => { const c = findCustomer(o.customerId) || { id: '', name: '—', phone: '' }; return `<tr>
              <td data-label="Mijoz"><div class="who">${avatar(c.name)}<div><button class="link" data-act="history" data-id="${c.id}">${esc(c.name)}</button><small>${esc(c.phone)}</small></div></div></td>
              <td data-label="Mahsulot">${thumb(prod(o.productId), true)}${esc(prod(o.productId).name)} × ${o.qty}</td>
              <td data-label="Buyurtma"><span class="status" style="--c:${ORDER_COLORS[o.status]}">${esc(o.status)}</span></td>
              <td data-label="To'lov">${payChip(o)}</td>
              <td data-label="Summa"><b>${fmtMoney(sum(o))}</b></td>
              <td data-label="Qoldiq">${dueOf(o) ? fmtMoney(dueOf(o)) : '—'}</td></tr>`; }).join('') : '<tr><td colspan="6" class="empty">Topilmadi</td></tr>'}</tbody>
          </table></div>
        </div>
        <div class="pay-side">
          <div class="card">
            <div class="card-head"><h2>To'lovlar</h2><span class="muted">30 kun</span></div>
            <div class="spark-val">${fmtMoney(daily.reduce((a, v) => a + v, 0))} <small>so'm</small></div>
            ${spark(daily)}
            <div class="spark-x"><span>${fmtDate(days[0])}</span><span>${fmtDate(days[29])}</span></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>Pul holati</h2></div>
            ${donut([{ label: "To'langan", v: paid, color: 'var(--ok)' }, { label: 'Qarz', v: debt, color: 'var(--danger)' }, { label: 'Kutilmoqda', v: waiting, color: 'var(--warn)' }], fmtShort(paid), "to'langan")}
          </div>
        </div>
      </div>`;
  }
  const PAGES = {
    // Sotuvlar: faqat "Yetkazildi" buyurtmalar (o'zi hisoblanadi, saqlanmaydi)
    sales: () => {
      const d = myOrders().filter((o) => o.status === 'Yetkazildi');
      return page('Sotuvlar', '', ['Mijoz', 'Mahsulot', 'Soni', 'Summa', 'Qoldiq (qarz)'],
        d.map((o) => ({ cells: [`<div class="who">${avatar(cust(o.customerId))}<button class="link" data-act="history" data-id="${o.customerId}">${esc(cust(o.customerId))}</button></div>`, thumb(prod(o.productId), true) + esc(prod(o.productId).name), o.qty, fmtMoney(sum(o)), fmtMoney(dueOf(o))] })), '',
        `<div class="stats">${stat('Sotuvlar soni', d.length)}${stat("Jami summa (so'm)", fmtMoney(d.reduce((s, o) => s + sum(o), 0)))}${stat("O'rtacha chek (so'm)", fmtMoney(d.length ? Math.round(d.reduce((s, o) => s + sum(o), 0) / d.length) : 0))}${stat("Qarz (so'm)", fmtMoney(d.reduce((s, o) => s + dueOf(o), 0)))}</div>
        <p class="muted" style="margin-top:-12px">Sotuv — holati "Yetkazildi" bo'lgan buyurtma. Bosqichlar bo'yicha ko'rish: <button class="link" data-nav="pipeline">Voronka</button>.</p>`);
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
      const seg = `<div class="toolbar">${viewSeg('ordersView', state.ordersView, [['board', 'Kanban'], ['table', 'Jadval']])}
        <span class="muted">${isAdmin() ? '' : 'Kartani sudrab holatini o\'zgartiring'}</span></div>`;
      if (state.ordersView === 'board') return page('Buyurtmalar', form, null, [], 'orders', note + seg, ordersBoard(myOrders()));
      return page('Buyurtmalar', form,
        ['Mijoz', 'Mahsulot', 'Soni', 'Summa', "To'langan", 'Holat'],
        myOrders().map((o) => ({ id: o.id, cells: [esc(cust(o.customerId)), thumb(prod(o.productId), true) + esc(prod(o.productId).name), o.qty, fmtMoney(sum(o)), fmtMoney(paidOf(o.id)),
          isAdmin() ? esc(o.status) : stSelect('orders', o, ORDER_ST)] })), 'orders', note + seg);
    },
    // To'lovlar: faqat haqiqatda olingan pul yoziladi; qarz buyurtmalardan o'zi hisoblanadi
    payments: () => {
      const pays = myPayments();
      const open = myOrders().filter((o) => dueOf(o) > 0);
      let form = '', note = '';
      if (isAdmin()) note = `<p class="muted">To'lovlarni operatorlar kiritadi. Admin faqat nazorat qiladi.</p>`;
      else if (!open.length) note = `<p class="muted">To'lanmagan buyurtma yo'q.</p>`;
      else form = `<select name="orderId" required>${opt(open.map((o) => [o.id, `${orderName(o.id)} (qoldiq: ${fmtMoney(dueOf(o))})`]))}</select>
         <input name="amount" type="number" min="1" placeholder="Summa (so'm)" required>`;
      const hist = pays.slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
      return page("To'lovlar", form,
        ['Buyurtma', "Summa (so'm)", 'Sana', 'Kiritdi'],
        hist.map((p) => ({ id: p.id, cells: [esc(orderName(p.orderId)), `<b style="color:var(--ok)">+${fmtMoney(p.amount)}</b>`, p.at ? fmtDateTime(p.at) : '—', p.by ? esc(userName(p.by)) : '—'] })), 'payments',
        note + paymentsTop(),
        `<div class="grid-2">${debtorsBlock()}<div></div></div><div class="group-title" style="margin-top:0">To'lovlar tarixi (${pays.length})</div>`);
    }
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
      const same = X.orders.find((x) => x.customerId === c.id && x.productId === p.id && x.status !== 'Rad etildi');
      if (same && !confirm(`${c.name} uchun "${p.name}" buyurtmasi allaqachon bor (${same.status}). Takror emasmi? Yana qo'shilsinmi?`)) return;
      o.price = p.price; // narx buyurtma paytida qotiriladi
      o.at = new Date().toISOString();
      if (o.status === 'Yetkazildi') o.doneAt = o.at;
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
    const rec = myOrders().find((r) => r.id === s.dataset.id);
    const err = setOrderStatus(rec, s.value);
    if (err) { toast(err, 'error'); renderMain(); }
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
    if (act === 'period-all') { state.period = 'all'; renderMain(); return; }
    if (act === 'home-period') { state.homePeriod = el.dataset.p; renderMain(); return; }
    if (act === 'view-mode') { state[el.dataset.key] = el.dataset.v; renderMain(); return; }
    if (act === 'export') return exportCSV();
    if (act === 'export-xlsx') return exportXLSX();
    if (act === 'home-filter') { state.f = { q: '', status: el.dataset.st || '', source: '', operator: '' }; state.page = 1; state.view = 'customers'; renderApp(); return; }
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
    if (t.id === 'pf-op') { state.pf.op = t.value; renderMain(); return; }
    if (t.id === 'pay-st') { state.payF.st = t.value; renderMain(); return; }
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
      const redraw = state.view === 'pipeline' ? renderMain : renderList;
      if (stErr) { toast(stErr, 'error'); redraw(); return; }
      setStatus(c, t.value); saveCustomers(); redraw();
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
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal();
    // Yuqori paneldagi qidiruv: Enter → Mijozlar sahifasi shu so'z bilan
    if (e.key === 'Enter' && e.target.id === 'g-search') {
      state.f.q = e.target.value; state.page = 1; state.view = 'customers'; renderApp();
      const f = $('#f-q'); if (f) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
    }
    // Voronka kartochkasi: Enter → mijoz tarixi
    if (e.key === 'Enter' && e.target.classList && e.target.classList.contains('kcard')) openModal(historyHtml(e.target.dataset.kid));
  });
  document.addEventListener('input', (e) => {
    const live = { 'pf-q': (v) => { state.pf.q = v; }, 'pay-q': (v) => { state.payF.q = v; } }[e.target.id];
    if (live) {
      const id = e.target.id, pos = e.target.selectionStart;
      live(e.target.value);
      renderMain();
      const f = $('#' + id); if (f) { f.focus(); f.setSelectionRange(pos, pos); }
    }
  });
  // ---------- Boshlash ----------
  if (!me()) { state.sessionId = null; }
  renderApp();
})();
