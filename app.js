/* Service Tracker — offline vehicle service tracker (PWA + Android APK) */
'use strict';

const APP_VERSION = '1.0';
const APP_BUILD = 0; // replaced with the GitHub Actions run number when the APK is built
const REPO = 'm9r1u5/Service-';
const APK_URL = 'https://github.com/' + REPO + '/releases/latest/download/Service-Tracker.apk';
const STORE_KEY = 'serviceTracker.v1';
const DAY = 86400000;

/* ---------- Pure helpers (also used by tests) ---------- */
function parseDate(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
function toISO(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function addMonths(d, n) {
  const day = d.getDate();
  const r = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate();
  r.setDate(Math.min(day, last));
  return r;
}
function daysBetween(a, b) { return Math.round((startOfDay(b) - startOfDay(a)) / DAY); }

function lastService(v) {
  if (!v.services || !v.services.length) return null;
  return v.services.slice().sort((a, b) => (b.date.localeCompare(a.date)) || (b.km - a.km))[0];
}

/* Average km per day from all odometer points (readings + services) over the last 365 days */
function avgKmPerDay(v, today) {
  const pts = [];
  (v.kmLog || []).forEach(p => pts.push({ date: p.date, km: Number(p.km) }));
  (v.services || []).forEach(s => pts.push({ date: s.date, km: Number(s.km) }));
  const cutoff = new Date(today.getTime() - 365 * DAY);
  const recent = pts.filter(p => parseDate(p.date) >= cutoff).sort((a, b) => a.date.localeCompare(b.date));
  const use = recent.length >= 2 ? recent : pts.sort((a, b) => a.date.localeCompare(b.date)).slice(-2);
  if (use.length < 2) return null;
  const first = use[0], last = use[use.length - 1];
  const days = daysBetween(parseDate(first.date), parseDate(last.date));
  const km = last.km - first.km;
  if (days < 7 || km <= 0) return null;
  return km / days;
}

function computeStatus(v, settings, today) {
  today = startOfDay(today || new Date());
  const ls = lastService(v);
  if (!ls) return null;
  const intervalKm = Number(v.intervalKm);
  const nextKm = Number(ls.km) + intervalKm;
  const nextDate = addMonths(parseDate(ls.date), Number(v.intervalMonths) || 12);
  const currentKm = Math.max(Number(v.currentKm) || 0, Number(ls.km));
  const kmLeft = nextKm - currentKm;
  const daysLeft = daysBetween(today, nextDate);
  const avg = avgKmPerDay(v, today);
  let projectedKmDate = null;
  if (avg && kmLeft > 0) projectedKmDate = new Date(today.getTime() + Math.ceil(kmLeft / avg) * DAY);

  const overKm = kmLeft <= 0, overDate = daysLeft < 0;
  const soonKm = !overKm && kmLeft <= settings.warnKm;
  const soonDate = !overDate && daysLeft <= settings.warnDays;
  let state = 'ok';
  if (overKm || overDate) state = 'over';
  else if (soonKm || soonDate) state = 'soon';

  // Which limit comes first?
  let dueBy = 'date', dueDate = nextDate;
  if (overKm && !overDate) dueBy = 'km';
  else if (projectedKmDate && projectedKmDate < nextDate) { dueBy = 'km'; dueDate = projectedKmDate; }
  else if (!projectedKmDate && soonKm && !soonDate) dueBy = 'km';

  const kmPct = Math.min(100, Math.max(0, ((currentKm - ls.km) / intervalKm) * 100));
  const totalDays = Math.max(1, daysBetween(parseDate(ls.date), nextDate));
  const datePct = Math.min(100, Math.max(0, ((totalDays - daysLeft) / totalDays) * 100));

  return { last: ls, nextKm, nextDate, currentKm, kmLeft, daysLeft, avg, projectedKmDate,
    overKm, overDate, soonKm, soonDate, state, dueBy, dueDate, kmPct, datePct };
}

if (typeof module !== 'undefined') {
  module.exports = { computeStatus, addMonths, avgKmPerDay, lastService, parseDate, toISO };
}

/* ---------- App (browser only) ---------- */
if (typeof window !== 'undefined') (function () {
  const $ = s => document.querySelector(s);
  const isNative = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const Notifs = isNative ? (window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications) ||
    (window.Capacitor.registerPlugin && window.Capacitor.registerPlugin('LocalNotifications')) : null;

  let data = load();
  let editingId = null, kmId = null, serviceCtx = null;

  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(STORE_KEY));
      if (d && Array.isArray(d.vehicles)) {
        d.settings = Object.assign(defaultSettings(), d.settings || {});
        return d;
      }
    } catch (e) { /* ignore */ }
    return { vehicles: [], settings: defaultSettings() };
  }
  function defaultSettings() { return { warnKm: 1000, warnDays: 30, weeklyReminder: true, lastWebNotify: '' }; }
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(data)); }
    catch (e) { toast('Phone storage for this app is full — remove a licence disc photo and try again'); return false; }
    render(); scheduleNotifications(); return true;
  }
  function discDays(v) { return v.disc && v.disc.expiry ? daysBetween(new Date(), parseDate(v.disc.expiry)) : null; }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function find(id) { return data.vehicles.find(v => v.id === id); }

  const fmtKm = n => Math.round(n).toLocaleString('en-ZA').replace(/,/g, ' ') + ' km';
  const fmtDate = d => (typeof d === 'string' ? parseDate(d) : d).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const name = v => v.make + ' ' + v.model;

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 2600);
  }

  function dayWord(n) { return Math.abs(n) === 1 ? 'day' : 'days'; }

  /* ---------- Render ---------- */
  function render() {
    $('#todayLabel').textContent = new Date().toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const list = $('#vehicleList'), alerts = $('#alerts');
    list.innerHTML = ''; alerts.innerHTML = '';
    $('#empty').classList.toggle('hidden', data.vehicles.length > 0);

    const rows = data.vehicles.map(v => ({ v, s: computeStatus(v, data.settings) }));
    const rank = { over: 0, soon: 1, ok: 2 };
    rows.sort((a, b) => (rank[a.s ? a.s.state : 'ok'] - rank[b.s ? b.s.state : 'ok']) || ((a.s ? a.s.dueDate : 0) - (b.s ? b.s.dueDate : 0)));

    rows.forEach(({ v, s }) => {
      if (s && s.state !== 'ok') {
        const a = document.createElement('div');
        a.className = 'alert ' + s.state;
        a.innerHTML = (s.state === 'over' ? '⛔ <b>' : '⚠️ <b>') + esc(name(v)) + ' (' + esc(v.reg) + ')</b> — ' + esc(reasonText(s));
        alerts.appendChild(a);
      }
      const dd = discDays(v);
      if (dd !== null && dd <= data.settings.warnDays) {
        const a = document.createElement('div');
        a.className = 'alert ' + (dd < 0 ? 'over' : 'soon');
        a.innerHTML = '🪪 <b>' + esc(name(v)) + ' (' + esc(v.reg) + ')</b> — licence disc ' +
          (dd < 0 ? 'expired ' + Math.abs(dd) + ' ' + dayWord(dd) + ' ago' : dd === 0 ? 'expires today' : 'expires in ' + dd + ' ' + dayWord(dd));
        alerts.appendChild(a);
      }
      list.appendChild(card(v, s));
    });
  }

  function reasonText(s) {
    const parts = [];
    if (s.overKm) parts.push('overdue by ' + fmtKm(-s.kmLeft));
    else if (s.soonKm) parts.push(fmtKm(s.kmLeft) + ' left');
    if (s.overDate) parts.push('date passed ' + Math.abs(s.daysLeft) + ' ' + dayWord(s.daysLeft) + ' ago');
    else if (s.soonDate) parts.push('due on date in ' + s.daysLeft + ' ' + dayWord(s.daysLeft));
    return (s.state === 'over' ? 'service overdue: ' : 'service due soon: ') + parts.join(', ');
  }

  function card(v, s) {
    const el = document.createElement('div');
    el.className = 'card ' + (s ? s.state : '');
    const badge = !s ? '' : s.state === 'over' ? '<span class="badge over">OVERDUE</span>' :
      s.state === 'soon' ? '<span class="badge soon">DUE SOON</span>' : '<span class="badge ok">OK</span>';
    let body = '';
    if (s) {
      const kmTxt = s.kmLeft <= 0 ? fmtKm(-s.kmLeft) + ' over' : fmtKm(s.kmLeft) + ' left';
      const dTxt = s.daysLeft < 0 ? Math.abs(s.daysLeft) + ' ' + dayWord(s.daysLeft) + ' over' : s.daysLeft + ' ' + dayWord(s.daysLeft) + ' left';
      const kmCls = s.overKm ? 'over' : s.soonKm ? 'soon' : '';
      const dCls = s.overDate ? 'over' : s.soonDate ? 'soon' : '';
      let est = '';
      if (s.state !== 'over') {
        est = 'Next service expected around <b>' + fmtDate(s.dueDate) + '</b> (' + (s.dueBy === 'km' ? 'km limit first' : 'date limit first') + ')';
        if (!s.avg) est += '<br>Update the km a few times so the app can estimate when the km limit will be reached.';
      }
      body = `
        <div class="stats">
          <div class="stat">
            <div class="lbl">By km</div>
            <div class="val">${kmTxt}</div>
            <div class="small">Due at ${fmtKm(s.nextKm)}</div>
            <div class="bar ${kmCls}"><span style="width:${s.kmPct.toFixed(0)}%"></span></div>
          </div>
          <div class="stat">
            <div class="lbl">By date</div>
            <div class="val">${dTxt}</div>
            <div class="small">Due ${fmtDate(s.nextDate)}</div>
            <div class="bar ${dCls}"><span style="width:${s.datePct.toFixed(0)}%"></span></div>
          </div>
        </div>
        <div class="meta">
          Odometer <b>${fmtKm(s.currentKm)}</b>${v.kmUpdated ? ' (updated ' + fmtDate(v.kmUpdated) + ')' : ''}<br>
          Last service <b>${fmtDate(s.last.date)}</b> at <b>${fmtKm(s.last.km)}</b><br>
          Interval: every ${fmtKm(v.intervalKm)} or ${v.intervalMonths} months, whichever first${s.avg ? '<br>Average use ≈ ' + fmtKm(s.avg * 30) + ' per month' : ''}
          ${est ? '<br>' + est : ''}
        </div>`;
    }
    const t = v.tyres || {};
    const sf = t.sizeFront || t.size || '', sr = t.sizeRear || '';
    if (t.front || t.rear || sf || sr) {
      let line = '🛞 Tyres:';
      if (t.front || t.rear) line += ' <b>Front ' + esc(t.front || '–') + '</b> · <b>Rear ' + esc(t.rear || '–') + '</b> ' + esc(t.unit) +
        ((t.frontLoaded || t.rearLoaded) ? ' <span class="muted">(loaded ' + esc(t.frontLoaded || '–') + ' / ' + esc(t.rearLoaded || '–') + ')</span>' : '');
      if (sf || sr) line += '<br>Size: <b>' + (sr && sr !== sf ? 'Front ' + esc(sf || '–') + ' · Rear ' + esc(sr) : esc(sf || sr)) + '</b>';
      body += '<div class="tyre-line">' + line + '</div>';
    }
    const dd = discDays(v);
    if (v.disc && (v.disc.img || v.disc.expiry)) {
      const cls = dd === null ? '' : dd < 0 ? ' over' : dd <= data.settings.warnDays ? ' soon' : '';
      body += '<div class="tyre-line disc-line' + cls + '">🪪 Licence disc' + (v.disc.expiry ? ' expires <b>' + fmtDate(v.disc.expiry) + '</b>' +
        (dd < 0 ? ' — <b>EXPIRED</b>' : dd <= data.settings.warnDays ? ' — ' + dd + ' ' + dayWord(dd) + ' left' : '') : '') +
        (v.disc.img ? ' · photo saved' : '') + '</div>';
    }
    if (!s) {
      body = '<div class="meta">No service recorded yet. Log a service to start tracking.</div>' + body;
    }
    el.innerHTML = `
      <div class="card-head">
        <div><h2>${esc(name(v))}${v.year ? ' <span class="muted">' + esc(v.year) + '</span>' : ''}</h2><span class="reg">${esc(v.reg)}</span></div>
        ${badge}
      </div>
      ${body}
      <div class="row-btns">
        <button class="btn primary small" data-act="km">Update km</button>
        <button class="btn small" data-act="service">Log service</button>
        <button class="btn small" data-act="history">History</button>
        <button class="btn small" data-act="tyres">Tyres</button>
        <button class="btn small" data-act="disc">Licence disc</button>
        <button class="btn small ghost" data-act="edit">Edit</button>
      </div>`;
    el.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => {
      const act = b.dataset.act;
      if (act === 'km') openKm(v.id);
      else if (act === 'service') openService(v.id);
      else if (act === 'history') openHistory(v.id);
      else if (act === 'tyres') openTyres(v.id);
      else if (act === 'disc') openDisc(v.id);
      else if (act === 'edit') openVehicle(v.id);
    }));
    return el;
  }

  /* ---------- Dialog helpers ---------- */
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));
  const today = () => toISO(new Date());

  /* Vehicle */
  const fV = $('#formVehicle');
  $('#selInterval').addEventListener('change', e => $('#customKmWrap').classList.toggle('hidden', e.target.value !== 'custom'));
  $('#btnAdd').addEventListener('click', () => openVehicle(null));

  function openVehicle(id) {
    editingId = id; fV.reset();
    const v = id ? find(id) : null;
    $('#vehicleTitle').textContent = v ? 'Edit vehicle' : 'Add vehicle';
    $('#lastServiceSet').classList.toggle('hidden', !!v);
    fV.lastDate.required = fV.lastKm.required = !v;
    $('#customKmWrap').classList.add('hidden');
    const old = fV.querySelector('.btn.danger'); if (old) old.remove();
    if (v) {
      fV.make.value = v.make; fV.model.value = v.model; fV.reg.value = v.reg; fV.year.value = v.year || '';
      if (['10000', '15000', '20000'].includes(String(v.intervalKm))) fV.intervalKm.value = String(v.intervalKm);
      else { fV.intervalKm.value = 'custom'; fV.customKm.value = v.intervalKm; $('#customKmWrap').classList.remove('hidden'); }
      fV.intervalMonths.value = v.intervalMonths; fV.currentKm.value = v.currentKm;
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'btn danger'; del.textContent = 'Delete';
      del.onclick = () => {
        if (confirm('Delete ' + name(v) + ' (' + v.reg + ') and all its service history?')) {
          data.vehicles = data.vehicles.filter(x => x.id !== v.id); $('#dlgVehicle').close(); save(); toast('Vehicle deleted');
        }
      };
      fV.querySelector('.actions').prepend(del);
    } else {
      fV.lastDate.value = today();
    }
    $('#dlgVehicle').showModal();
  }

  fV.addEventListener('submit', e => {
    e.preventDefault();
    let intervalKm = fV.intervalKm.value === 'custom' ? Number(fV.customKm.value) : Number(fV.intervalKm.value);
    if (!intervalKm || intervalKm < 500) { toast('Enter a valid service interval'); return; }
    const currentKm = Number(fV.currentKm.value);
    const base = {
      make: fV.make.value.trim(), model: fV.model.value.trim(), reg: fV.reg.value.trim().toUpperCase(),
      year: fV.year.value.trim(), intervalKm, intervalMonths: Number(fV.intervalMonths.value) || 12
    };
    if (editingId) {
      const v = find(editingId);
      Object.assign(v, base);
      if (currentKm !== Number(v.currentKm)) { v.currentKm = currentKm; v.kmUpdated = today(); v.kmLog.push({ date: today(), km: currentKm }); }
    } else {
      const lastKm = Number(fV.lastKm.value);
      if (lastKm > currentKm) { toast('Last service km can’t be more than the current km'); return; }
      data.vehicles.push(Object.assign(base, {
        id: uid(), currentKm, kmUpdated: today(),
        kmLog: [{ date: today(), km: currentKm }],
        services: [{ id: uid(), date: fV.lastDate.value, km: lastKm, type: 'Previous service', workshop: '', cost: '', notes: 'Entered when vehicle was added' }]
      }));
    }
    $('#dlgVehicle').close(); save(); toast('Saved');
  });

  /* Km */
  const fK = $('#formKm');
  function openKm(id) {
    kmId = id; const v = find(id); fK.reset();
    $('#kmVehicleLabel').textContent = name(v) + ' · ' + v.reg + ' · last reading ' + fmtKm(v.currentKm);
    fK.km.value = ''; fK.km.placeholder = String(v.currentKm); fK.date.value = today();
    $('#kmWarn').classList.add('hidden');
    $('#dlgKm').showModal(); setTimeout(() => fK.km.focus(), 50);
  }
  fK.km.addEventListener('input', () => {
    const v = find(kmId), km = Number(fK.km.value);
    const w = $('#kmWarn');
    if (fK.km.value && km < v.currentKm) { w.textContent = 'This is lower than the last reading (' + fmtKm(v.currentKm) + '). It will be saved as a correction.'; w.classList.remove('hidden'); }
    else w.classList.add('hidden');
  });
  fK.addEventListener('submit', e => {
    e.preventDefault();
    const v = find(kmId), km = Number(fK.km.value), date = fK.date.value;
    if (km < v.currentKm) v.kmLog = v.kmLog.filter(p => p.km <= km); // treat as correction
    v.kmLog.push({ date, km });
    v.kmLog.sort((a, b) => a.date.localeCompare(b.date));
    v.currentKm = km; v.kmUpdated = date;
    $('#dlgKm').close(); save(); toast('Km updated');
  });

  /* Service */
  const fS = $('#formService');
  function openService(id, serviceId, past) {
    const v = find(id); serviceCtx = { id, serviceId: serviceId || null }; fS.reset();
    $('#serviceVehicleLabel').textContent = name(v) + ' · ' + v.reg + (past ? ' — enter the date and km from the old invoice or service book' : '');
    $('#serviceTitle').textContent = serviceId ? 'Edit service' : past ? 'Add previous service' : 'Log service';
    fS.date.max = today();
    if (serviceId) {
      const s = v.services.find(x => x.id === serviceId);
      fS.date.value = s.date; fS.km.value = s.km; fS.type.value = s.type; fS.workshop.value = s.workshop || '';
      fS.cost.value = s.cost || ''; fS.notes.value = s.notes || '';
      if (![...fS.type.options].some(o => o.value === s.type)) { const o = new Option(s.type, s.type); fS.type.add(o); fS.type.value = s.type; }
    } else {
      if (past) { fS.date.value = ''; fS.km.value = ''; }
      else { fS.date.value = today(); fS.km.value = v.currentKm; }
    }
    $('#dlgService').showModal();
  }
  fS.addEventListener('submit', e => {
    e.preventDefault();
    const v = find(serviceCtx.id);
    const rec = { date: fS.date.value, km: Number(fS.km.value), type: fS.type.value, workshop: fS.workshop.value.trim(), cost: fS.cost.value, notes: fS.notes.value.trim() };
    if (serviceCtx.serviceId) Object.assign(v.services.find(x => x.id === serviceCtx.serviceId), rec);
    else v.services.push(Object.assign({ id: uid() }, rec));
    if (rec.km > v.currentKm) { v.currentKm = rec.km; v.kmUpdated = rec.date; }
    $('#dlgService').close();
    if ($('#dlgHistory').open) openHistory(v.id, true);
    save(); toast('Service saved');
  });

  /* History */
  function openHistory(id, refresh) {
    const v = find(id);
    $('#historyTitle').textContent = name(v) + ' · ' + v.reg;
    const svc = v.services.slice().sort((a, b) => b.date.localeCompare(a.date) || b.km - a.km);
    const total = svc.reduce((t, s) => t + (Number(s.cost) || 0), 0);
    let html = '<button type="button" class="btn primary" id="btnAddPast" style="width:100%">＋ Add previous service</button>';
    html += '<div class="hist-section">Services (' + svc.length + ')' + (total ? ' · total R ' + total.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '') + '</div>';
    if (!svc.length) html += '<p class="muted">No services yet.</p>';
    svc.forEach(s => {
      html += `<div class="hist-item">
        <div class="hist-top"><span>${fmtDate(s.date)}</span><span>${fmtKm(s.km)}</span></div>
        <div class="muted">${esc(s.type)}${s.workshop ? ' · ' + esc(s.workshop) : ''}${s.cost ? ' · R ' + Number(s.cost).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ''}</div>
        ${s.notes ? '<div class="muted">' + esc(s.notes) + '</div>' : ''}
        <div class="row-btns"><button class="btn small" data-edit="${s.id}">Edit</button><button class="btn small danger" data-del="${s.id}">Delete</button></div>
      </div>`;
    });
    const log = (v.kmLog || []).slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 15);
    html += '<div class="hist-section">Recent km readings</div>';
    log.forEach(p => { html += '<div class="muted">' + fmtDate(p.date) + ' — ' + fmtKm(p.km) + '</div>'; });
    const body = $('#historyBody'); body.innerHTML = html;
    $('#btnAddPast').onclick = () => openService(v.id, null, true);
    body.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => openService(v.id, b.dataset.edit));
    body.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
      if (confirm('Delete this service record?')) { v.services = v.services.filter(s => s.id !== b.dataset.del); save(); openHistory(v.id, true); }
    });
    if (!refresh) $('#dlgHistory').showModal();
  }

  /* Tyres */
  const fT = $('#formTyres');
  const TO_BAR = { bar: 1, kPa: 0.01, psi: 0.0689476 };
  const DEC = { bar: 2, kPa: 0, psi: 1 };
  let tyresId = null, tyreUnit = 'bar';
  const TFIELDS = ['front', 'rear', 'frontLoaded', 'rearLoaded', 'spare'];
  const fmtNum = (n, u) => String(Number(n.toFixed(DEC[u])));

  function openTyres(id) {
    tyresId = id; const v = find(id); fT.reset();
    const t = v.tyres || {};
    tyreUnit = t.unit || 'bar';
    $('#tyresVehicleLabel').textContent = name(v) + ' · ' + v.reg;
    fT.unit.value = tyreUnit;
    TFIELDS.forEach(k => { fT[k].value = t[k] || ''; });
    fT.sizeFront.value = t.sizeFront || t.size || ''; fT.sizeRear.value = t.sizeRear || ''; fT.notes.value = t.notes || '';
    tyreConversions();
    $('#dlgTyres').showModal();
  }
  // Changing the unit converts the numbers already typed in
  fT.unit.addEventListener('change', () => {
    const nu = fT.unit.value;
    TFIELDS.forEach(k => {
      const n = parseFloat(String(fT[k].value).replace(',', '.'));
      if (!isNaN(n)) fT[k].value = fmtNum(n * TO_BAR[tyreUnit] / TO_BAR[nu], nu);
    });
    tyreUnit = nu; tyreConversions();
  });
  fT.addEventListener('input', tyreConversions);
  function tyreConversions() {
    const u = fT.unit.value, out = [];
    [['front', 'Front'], ['rear', 'Rear']].forEach(([k, label]) => {
      const n = parseFloat(String(fT[k].value).replace(',', '.'));
      if (isNaN(n)) return;
      const bar = n * TO_BAR[u];
      out.push(label + ': ' + ['bar', 'kPa', 'psi'].map(x => fmtNum(bar / TO_BAR[x], x) + ' ' + x).join(' = '));
    });
    $('#tyreConv').textContent = out.join('\n');
  }
  fT.addEventListener('submit', e => {
    e.preventDefault();
    const v = find(tyresId), t = { unit: fT.unit.value, sizeFront: fT.sizeFront.value.trim().toUpperCase(), sizeRear: fT.sizeRear.value.trim().toUpperCase(), notes: fT.notes.value.trim() };
    TFIELDS.forEach(k => { t[k] = String(fT[k].value).replace(',', '.').trim(); });
    v.tyres = t;
    $('#dlgTyres').close(); save(); toast('Tyre pressures saved');
  });

  /* Licence disc */
  let discId = null, discImg = '';
  function openDisc(id) {
    discId = id; const v = find(id); const d = v.disc || {};
    discImg = d.img || '';
    $('#discVehicleLabel').textContent = name(v) + ' · ' + v.reg;
    $('#discExpiry').value = d.expiry || '';
    showDiscImg();
    $('#dlgDisc').showModal();
  }
  function showDiscImg() {
    const img = $('#discImg');
    img.classList.toggle('hidden', !discImg); $('#discNoImg').classList.toggle('hidden', !!discImg);
    $('#btnDiscRemove').classList.toggle('hidden', !discImg);
    if (discImg) img.src = discImg; else img.removeAttribute('src');
  }
  // Shrink the photo so it fits in the phone's app storage (max 1400 px, JPEG)
  function shrinkImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), im = new Image();
      im.onload = () => {
        const max = 1400, sc = Math.min(1, max / Math.max(im.width, im.height));
        const c = document.createElement('canvas');
        c.width = Math.round(im.width * sc); c.height = Math.round(im.height * sc);
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.8));
      };
      im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('img')); };
      im.src = url;
    });
  }
  async function pickDisc(e) {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try { discImg = await shrinkImage(f); showDiscImg(); }
    catch (err) { toast('Could not read that picture'); }
  }
  $('#btnDiscCamera').addEventListener('click', () => $('#fileDiscCamera').click());
  $('#btnDiscUpload').addEventListener('click', () => $('#fileDiscUpload').click());
  $('#fileDiscCamera').addEventListener('change', pickDisc);
  $('#fileDiscUpload').addEventListener('change', pickDisc);
  $('#btnDiscRemove').addEventListener('click', () => { if (confirm('Remove the licence disc photo?')) { discImg = ''; showDiscImg(); } });
  $('#discImg').addEventListener('click', () => { $('#discFullImg').src = discImg; $('#dlgDiscFull').showModal(); zoomer.reset(true); });
  $('#btnDiscFullClose').addEventListener('click', () => $('#dlgDiscFull').close());
  const zoomer = pinchZoom($('#discFullImg'), $('#dlgDiscFull'), () => $('#dlgDiscFull').close());
  $('#formDisc').addEventListener('submit', e => {
    e.preventDefault();
    const v = find(discId), old = v.disc;
    v.disc = { img: discImg, expiry: $('#discExpiry').value };
    if (save()) { $('#dlgDisc').close(); toast('Licence disc saved'); }
    else v.disc = old;
  });

  /* Settings */
  const fSet = $('#formSettings');
  $('#btnSettings').addEventListener('click', () => {
    fSet.warnKm.value = data.settings.warnKm; fSet.warnDays.value = data.settings.warnDays;
    fSet.weeklyReminder.checked = !!data.settings.weeklyReminder;
    $('#versionLabel').textContent = 'Service Tracker v' + APP_VERSION + (APP_BUILD ? '.' + APP_BUILD : '') + (isNative ? ' (APK)' : ' (web app)');
    $('#dlgSettings').showModal();
  });
  fSet.addEventListener('submit', e => {
    e.preventDefault();
    data.settings.warnKm = Math.max(0, Number(fSet.warnKm.value) || 0);
    data.settings.warnDays = Math.max(0, Number(fSet.warnDays.value) || 0);
    data.settings.weeklyReminder = fSet.weeklyReminder.checked;
    $('#dlgSettings').close(); save(); toast('Settings saved');
  });
  $('#btnNotify').addEventListener('click', async () => {
    const ok = await askNotifyPermission();
    toast(ok ? 'Notifications allowed' : 'Notifications are blocked — enable them in phone settings');
    if (ok) scheduleNotifications();
  });

  /* Backup */
  $('#btnExport').addEventListener('click', async () => {
    const json = JSON.stringify(data, null, 2);
    const fname = 'service-tracker-backup-' + today() + '.json';
    const file = new File([json], fname, { type: 'application/json' });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'Service Tracker backup' }); return; }
    } catch (e) { if (e.name === 'AbortError') return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file); a.download = fname; document.body.appendChild(a); a.click(); a.remove();
    toast('Backup saved to Downloads');
  });
  $('#btnImport').addEventListener('click', () => $('#fileImport').click());
  $('#fileImport').addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (!d || !Array.isArray(d.vehicles)) throw new Error('bad');
      if (!confirm('Replace current data with ' + d.vehicles.length + ' vehicle(s) from the backup?')) return;
      d.settings = Object.assign(defaultSettings(), d.settings || {});
      data = d; save(); $('#dlgSettings').close(); toast('Backup imported');
    } catch (err) { toast('That file is not a Service Tracker backup'); }
    e.target.value = '';
  });

  /* Update */
  $('#btnUpdate').addEventListener('click', async () => {
    if (isNative) {
      toast('Checking for updates…');
      try {
        const r = await fetch('https://api.github.com/repos/' + REPO + '/releases/latest', { cache: 'no-store' });
        const j = await r.json();
        const latest = Number(String(j.tag_name || '').split('.').pop()) || 0;
        if (latest > APP_BUILD) {
          if (confirm('Version ' + j.tag_name + ' is available. Download and install it now?')) window.location.href = APK_URL;
        } else toast('You have the latest version');
      } catch (e) { toast('Could not check for updates — are you online?'); }
    } else {
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) await reg.update();
        toast('Updating…');
        setTimeout(() => location.reload(), 800);
      } catch (e) { location.reload(); }
    }
  });

  /* ---------- Notifications ---------- */
  async function askNotifyPermission() {
    try {
      if (isNative && Notifs) {
        let p = await Notifs.checkPermissions();
        if (p.display !== 'granted') p = await Notifs.requestPermissions();
        return p.display === 'granted';
      }
      if ('Notification' in window) {
        if (Notification.permission === 'granted') return true;
        return (await Notification.requestPermission()) === 'granted';
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function at8(d) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 8, 0, 0); return x; }

  async function scheduleNotifications() {
    if (isNative && Notifs) {
      try {
        const perm = await Notifs.checkPermissions();
        if (perm.display !== 'granted') return;
        const pending = await Notifs.getPending();
        if (pending.notifications.length) await Notifs.cancel({ notifications: pending.notifications.map(n => ({ id: n.id })) });
        const now = new Date(), list = [];
        const push = (id, when, title, body) => { if (when > now) list.push({ id, title, body, schedule: { at: when, allowWhileIdle: true }, smallIcon: 'ic_stat_service' }); };
        data.vehicles.forEach((v, i) => {
          const s = computeStatus(v, data.settings); if (!s) return;
          const base = (i + 1) * 100, label = name(v) + ' (' + v.reg + ')';
          // Date limit: warning before, and on the day
          push(base + 1, at8(new Date(s.nextDate.getTime() - data.settings.warnDays * DAY)), 'Service due soon', label + ' must be serviced by ' + fmtDate(s.nextDate) + '.');
          push(base + 2, at8(s.nextDate), 'Service due today', label + ' has reached its ' + v.intervalMonths + '-month service date.');
          // Km limit: projected from average daily km
          if (s.avg && s.kmLeft > 0) {
            const warnDate = new Date(Date.now() + Math.max(0, (s.kmLeft - data.settings.warnKm) / s.avg) * DAY);
            push(base + 3, at8(warnDate), 'Service due soon (km)', label + ' is estimated to be within ' + fmtKm(data.settings.warnKm) + ' of its ' + fmtKm(s.nextKm) + ' service. Update the km reading.');
            push(base + 4, at8(s.projectedKmDate), 'Service due (km)', label + ' is estimated to reach ' + fmtKm(s.nextKm) + ' around now. Update the km reading.');
          }
          // Licence disc expiry
          if (v.disc && v.disc.expiry) {
            const ex = parseDate(v.disc.expiry);
            push(base + 51, at8(new Date(ex.getTime() - data.settings.warnDays * DAY)), 'Licence disc expiring', label + ' licence disc expires on ' + fmtDate(ex) + '. Time to renew.');
            push(base + 52, at8(ex), 'Licence disc expires today', label + ' licence disc expires today.');
          }
          // Overdue: daily nag at 08:00 for the next week
          if (s.state === 'over') {
            for (let d = 1; d <= 7; d++) push(base + 10 + d, at8(new Date(Date.now() + d * DAY)), 'Service overdue', label + ' is overdue for a service.');
          }
        });
        if (data.settings.weeklyReminder && data.vehicles.length) {
          const n = new Date(); const mon = at8(n); mon.setDate(n.getDate() + ((8 - n.getDay()) % 7 || 7));
          list.push({ id: 9001, title: 'Update your km readings', body: 'Tap to enter the odometer readings for your vehicles.', schedule: { at: mon, every: 'week', allowWhileIdle: true }, smallIcon: 'ic_stat_service' });
        }
        if (list.length) await Notifs.schedule({ notifications: list });
      } catch (e) { console.warn('notify', e); }
    }
  }

  /* Web app: show a summary notification once a day when opened */
  async function webNotifyOnOpen() {
    if (isNative || !('Notification' in window) || Notification.permission !== 'granted') return;
    if (data.settings.lastWebNotify === today()) return;
    const due = data.vehicles.map(v => ({ v, s: computeStatus(v, data.settings) })).filter(x => x.s && x.s.state !== 'ok');
    if (!due.length) return;
    data.settings.lastWebNotify = today(); localStorage.setItem(STORE_KEY, JSON.stringify(data));
    const body = due.map(x => name(x.v) + ' ' + x.v.reg + ': ' + (x.s.state === 'over' ? 'OVERDUE' : 'due soon')).join('\n');
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) reg.showNotification('Service Tracker', { body, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png' });
      else new Notification('Service Tracker', { body });
    } catch (e) { /* ignore */ }
  }

  /* ---------- Start ---------- */
  if ('serviceWorker' in navigator && !isNative) navigator.serviceWorker.register('sw.js').catch(() => {});
  render();
  if (isNative && Notifs) {
    askNotifyPermission().then(ok => { if (ok) scheduleNotifications(); });
    if (window.Capacitor.Plugins && window.Capacitor.Plugins.App) {
      window.Capacitor.Plugins.App.addListener('resume', () => { render(); scheduleNotifications(); });
    }
  } else {
    setTimeout(webNotifyOnOpen, 1500);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
})();


/* Pinch to zoom, drag to move, double-tap to zoom in/out. A single tap when not zoomed closes the photo. */
function pinchZoom(img, box, onTap) {
  const pts = new Map();
  let sc = 1, tx = 0, ty = 0;
  let start = null, moved = false, lastTap = 0, tapTimer = null;
  const MAX = 8;
  const apply = () => { img.style.transform = `translate(${tx}px, ${ty}px) scale(${sc})`; };
  function clamp() {
    // keep the photo covering the screen when zoomed in, centred when it is smaller
    const bw = box.clientWidth, bh = box.clientHeight;
    const w = img.offsetWidth * sc, h = img.offsetHeight * sc;
    const ox = img.offsetLeft, oy = img.offsetTop;
    if (w <= bw) tx = (bw - w) / 2 - ox; else tx = Math.min(-ox, Math.max(bw - w - ox, tx));
    if (h <= bh) ty = (bh - h) / 2 - oy; else ty = Math.min(-oy, Math.max(bh - h - oy, ty));
  }
  function zoomAt(newSc, cx, cy) {
    newSc = Math.max(1, Math.min(MAX, newSc));
    const ox = img.offsetLeft, oy = img.offsetTop;
    // keep the point under the fingers in the same place
    const px = (cx - ox - tx) / sc, py = (cy - oy - ty) / sc;
    sc = newSc;
    tx = cx - ox - px * sc; ty = cy - oy - py * sc;
    clamp(); apply();
  }
  function reset(showHint) {
    sc = 1; tx = 0; ty = 0; img.style.transition = ''; apply();
    const h = document.getElementById('discFullHint');
    if (h && showHint) { h.style.opacity = '.75'; setTimeout(() => { h.style.opacity = '0'; }, 2500); }
  }
  const boxPt = (e) => { const r = box.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  img.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    img.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, boxPt(e));
    img.style.transition = '';
    if (pts.size === 1) moved = false;
    start = snapshot();
  });
  function snapshot() {
    const p = [...pts.values()];
    if (p.length >= 2) {
      return { sc, tx, ty, d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y), cx: (p[0].x + p[1].x) / 2, cy: (p[0].y + p[1].y) / 2, n: 2 };
    }
    return p.length ? { sc, tx, ty, x: p[0].x, y: p[0].y, n: 1 } : null;
  }
  img.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId) || !start) return;
    pts.set(e.pointerId, boxPt(e));
    const p = [...pts.values()];
    if (p.length >= 2 && start.n === 2) {
      const d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
      const cx = (p[0].x + p[1].x) / 2, cy = (p[0].y + p[1].y) / 2;
      sc = start.sc; tx = start.tx + (cx - start.cx); ty = start.ty + (cy - start.cy);
      zoomAt(start.sc * d / start.d, cx, cy);
      moved = true;
    } else if (p.length === 1 && start.n === 1) {
      const dx = p[0].x - start.x, dy = p[0].y - start.y;
      if (Math.abs(dx) + Math.abs(dy) > 8) moved = true;
      if (sc > 1) { tx = start.tx + dx; ty = start.ty + dy; clamp(); apply(); }
    }
  });
  function up(e) {
    if (!pts.has(e.pointerId)) return;
    const pt = pts.get(e.pointerId);
    pts.delete(e.pointerId);
    start = snapshot();   // carry on smoothly with the finger that is left
    if (pts.size > 0) return;
    if (sc < 1.05) { sc = 1; clamp(); apply(); }
    if (moved) return;
    const now = Date.now();
    if (now - lastTap < 300) {
      // double-tap: zoom in where tapped, or back out
      clearTimeout(tapTimer); lastTap = 0;
      img.style.transition = 'transform .25s';
      if (sc > 1.05) { sc = 1; clamp(); apply(); } else zoomAt(3, pt.x, pt.y);
      return;
    }
    lastTap = now;
    tapTimer = setTimeout(() => { if (sc <= 1.05 && onTap) onTap(); }, 300);
  }
  img.addEventListener('pointerup', up);
  img.addEventListener('pointercancel', up);
  // tap on the black around the photo closes it when not zoomed
  box.addEventListener('click', (e) => { if (e.target === box && sc <= 1.05) onTap(); });
  window.addEventListener('resize', () => { if (box.open) { clamp(); apply(); } });
  return { reset };
}
