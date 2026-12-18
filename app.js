'use strict';

const $ = id => document.getElementById(id);
const money = n => new Intl.NumberFormat('es-CR', {
  style: 'currency', currency: 'CRC', maximumFractionDigits: 0
}).format(Math.round(Number(n) || 0));

// Reglas del modelo. Los datos operativos (vehículos, cuentas y pagos) vienen de Google Sheets.
const IVA_RATE = 0.13;
const WEEKLY_INSURANCE = 5000;
const MORNING_INSURANCE = 10000;
// The Morning has no external plan. Earlier unrecorded installments are not imported as debt.
const MORNING_MANUAL_TRACKING_FROM = '2026-11-30';
const INTEREST_FACTOR = 0.006;
const APP_BASE = location.pathname.startsWith('/kcasanova/baseflotilla') ? '/kcasanova/baseflotilla' : '';
const BACKEND_URL = APP_BASE + '/api';
const SESSION_KEY = 'flotilla_session';
const COLLECTIONS_LOGOUT_KEY = 'flotilla_collections_signed_out';
const SESSION_SNAPSHOT_KEY = 'flotilla_bootstrap_snapshot_v34';
let sessionRole = '';
const collectionViews = new Set(['semana','historial','uber']);
function isCollectionsRole() { return sessionRole === 'collections'; }
function isCollectionsPortal() { return document.body.dataset.collectionsPortal === 'true'; }
function flotillaPreferences() { return isCollectionsPortal() ? sessionStorage : localStorage; }
function loginPayload() {
  if (isCollectionsPortal()) return {action:'loginCollectionsGoogle',payload:{}};
  if ($('loginMode')?.value === 'collections') {
    const username = $('loginUsername').value.trim(), password = $('loginPassword').value.trim();
    if (!username || !password) { authMsg('Ingresá tu usuario y tu clave.'); return null; }
    return {action:'loginCollections', payload:{username,password}};
  }
  const pin = $('loginPin').value.trim(), token = $('loginToken').value.trim();
  if (!pin) { authMsg('Ingresá el PIN.'); return null; }
  return {action:'login', payload:{pin,token}};
}
const DEVICE_KEY = 'flotilla_device_id';

let months = 36;
let quotePlan = [];
let weekOffset = 0;
let pendingLatePayment = null;

let expenseConfig = [];
let businessExpenseConfig = [];
let cataExpenseConfig = [];
let cataEnvelopeChecks = new Map();
let contractVehicles = [];
let planPayments = [];
let dannyPlan = [];
let quotaAdjustments = new Map();
const paymentState = Object.create(null);
const globalFundingStatusByWeek = Object.create(null);
const globalFundingStatusRequests = Object.create(null);
const GLOBAL_FUNDING_PENDING_KEY = 'flotilla_global_funding_pending_v1';
let globalFundingPollTimer = null;
let globalFundingModalResolver = null;

function crTodayUTC() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Costa_Rica', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
  return new Date(Date.UTC(Number(map.year), Number(map.month) - 1, Number(map.day)));
}
function isoDate(d) { return d.toISOString().slice(0, 10); }
function parseDate(iso) { return iso ? new Date(String(iso).slice(0, 10) + 'T00:00:00Z') : null; }
function normalizeSheetDate(value) {
  if (!value) return '';
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(value);
  return isNaN(d) ? '' : d.toISOString().slice(0, 10);
}
function nextOrSameTuesday(date) {
  const d = new Date(date);
  const add = (2 - d.getUTCDay() + 7) % 7;
  d.setUTCDate(d.getUTCDate() + add);
  return d;
}
function previousOrSameTuesday(date) {
  const d = new Date(date);
  const sub = (d.getUTCDay() - 2 + 7) % 7;
  d.setUTCDate(d.getUTCDate() - sub);
  return d;
}
function operationalTuesday(date = crTodayUTC()) {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7 + 1);
  return d;
}
function weekDate() {
  const base = operationalTuesday();
  base.setUTCDate(base.getUTCDate() + weekOffset * 7);
  return base;
}
function fmtShort(value) {
  const iso = normalizeSheetDate(value);
  if (!iso) return '—';
  return new Intl.DateTimeFormat('es-CR', {
    day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC'
  }).format(parseDate(iso));
}
function priorityLabel(p) { return p === 'critical' ? 'Crítica' : p === 'medium' ? 'Media' : 'Baja'; }
function priorityClass(p) { return p === 'critical' ? 'critical' : p === 'medium' ? 'medium' : 'low'; }
function priorityRank(p) { return p === 'critical' ? 0 : p === 'medium' ? 1 : 2; }
function monthEndDay(year, monthIndex) { return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate(); }
function monthKey(d) { return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'); }
function dateInRange(iso, from, to) { return (!from || iso >= from) && (!to || iso <= to); }
function isVehicleOperational(v, iso) {
  return v.status !== 'INACTIVO' && (!v.start || iso >= v.start) && (!v.end || iso <= v.end);
}
function paymentKey(vehicleId, scheduledDate) { return vehicleId + '|' + scheduledDate; }
function getPaymentState(vehicleId, scheduledDate) {
  return paymentState[paymentKey(vehicleId, scheduledDate)] || { received: 0, realDate: '', status: 'Pendiente', pagoId: '' };
}
function previousCalendarMonthDate(date) {
  const d = new Date(date);
  const firstTarget = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  const lastDay = new Date(Date.UTC(firstTarget.getUTCFullYear(), firstTarget.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(firstTarget.getUTCFullYear(), firstTarget.getUTCMonth(), Math.min(d.getUTCDate(), lastDay)));
}
function paymentDistributionForMovement(scheduledDate, realDate, entity = 'PERSONAL') {
  // En Personales cada abono financia la semana de la cuota, incluso si se cobra meses después.
  if (entity === 'PERSONAL') {
    const due = normalizeSheetDate(scheduledDate);
    return {week: due ? isoDate(operationalTuesday(parseDate(due))) : '', debtRecovery: false};
  }
  const scheduled = normalizeSheetDate(scheduledDate), real = normalizeSheetDate(realDate);
  if (!scheduled || !real) return { week: '', debtRecovery: false };
  const scheduledDateObj = parseDate(scheduled), realDateObj = parseDate(real);
  const cutoff = previousCalendarMonthDate(realDateObj);
  const debtRecovery = scheduledDateObj < cutoff;
  const target = debtRecovery ? operationalTuesday(realDateObj) : operationalTuesday(scheduledDateObj);
  return { week: isoDate(target), debtRecovery };
}
function cashAllocationForWeek(tuesday = weekDate()) {
  const targetWeek = isoDate(tuesday);
  const byVehicle = new Map();
  let operational = 0, debtRecovery = 0;
  Object.entries(paymentState).forEach(([key, state]) => {
    const parts = key.split('|');
    const vehicleId = parts[0] || '';
    const scheduledDate = parts[1] || '';
    const vehicle = contractVehicles.find(v => v.id === vehicleId);
    if (!vehicle || vehicle.entity !== 'PERSONAL') return;
    const movements = state.movements?.length ? state.movements : [{date:state.realDate,amount:state.received}];
    movements.forEach(movement => {
      const allocation = paymentDistributionForMovement(scheduledDate, movement.date);
      if (allocation.week !== targetWeek) return;
      const amount = Number(movement.amount || 0);
      if (allocation.debtRecovery) debtRecovery += amount;
      else {
        operational += amount;
        byVehicle.set(vehicleId, (byVehicle.get(vehicleId) || 0) + amount);
      }
    });
  });
  return { operational, debtRecovery, byVehicle, total: operational + debtRecovery };
}
function receivedCashForWeek(tuesday = weekDate()) {
  return cashAllocationForWeek(tuesday).total;
}

function isPendingStatus(value) {
  return ['PENDIENTE','PARCIAL','CERRADA_PENDIENTE'].includes(String(value || '').trim().toUpperCase());
}
function effectivePaymentState(ev) {
  const st = getPaymentState(ev.vehicleId, ev.date);
  if (ev.vehicleId === 'morning' && (ev.date >= MORNING_MANUAL_TRACKING_FROM || st.received > 0)) return st;
  if (ev.date >= isoDate(operationalTuesday()) || ev.source === 'quotaAdjustment') return st;
  if (typeof reversedMovements !== 'undefined' && reversedMovements.some(m => m.key === paymentKey(ev.vehicleId, ev.date))) return st;
  if (ev.live && ev.legacyState) {
    return /^PAGAD[AO]$/i.test(ev.legacyState.trim()) && ev.amount>0 ? {...st,status:'APLICADO',historicalApplied:true} : st;
  }
  if (ev.vehicleId === 's1' && ev.legacyState) {
    return isPendingStatus(ev.legacyState) || ev.amount <= 0
      ? st : {...st,status:'APLICADO',historicalApplied:true};
  }
  const explicit = planPayments.find(p => p.vehicleId === ev.vehicleId && p.date === ev.date);
  const card = typeof planDashboardV3 !== 'undefined' && planDashboardV3.find(c => c.vehicleId === ev.vehicleId);
  const listed = card && (card.legacyPending || []).some(p => normalizeSheetDate(p.date) === ev.date);
  const pending = card && card.integrationActive ? listed : explicit && isPendingStatus(explicit.status);
  return pending ? st : {...st, status: 'APLICADO', historicalApplied: true};
}
function getDeviceId() {
  const storage=flotillaPreferences();
  let id = storage.getItem(DEVICE_KEY);
  if (!id) {
    id = crypto.randomUUID ? crypto.randomUUID() : (Date.now() + '-' + Math.random().toString(36).slice(2));
    storage.setItem(DEVICE_KEY, id);
  }
  return id;
}
function startSaveProgress(title = 'Guardando cambios') {
  const dialog = $('saveProgress');
  if (!dialog) return { step() {}, finish() {} };
  $('saveProgressTitle').textContent = title;
  const step = (text = 'Recargando datos y actualizando la vista…') => { $('saveProgressStep').textContent = text; };
  step('Conectando con Google Sheets…');
  if (!dialog.open) dialog.showModal();
  return { step, finish() { if (dialog.open) dialog.close(); } };
}

async function saveAndRefresh(action, payload, title) {
  const progress = startSaveProgress(title);
  let saved = false;
  try {
    const response = await backend(action, payload);
    if (!response?.ok) throw new Error(response?.message || 'No se pudo guardar el cambio.');
    saved = true;
    progress.step();
    await loadProductionData();
    renderAll();
    return response;
  } catch (error) {
    if (saved) throw new Error('El cambio quedó guardado. Recargá Flotilla para ver los datos actualizados.');
    throw error;
  } finally {
    progress.finish();
  }
}

function bindExpenseOrdering(container, move) {
  let source = null;
  const rows = [...container.querySelectorAll('[data-order-id]')];
  const clear = () => rows.forEach(row => row.classList.remove('dragOverLocal'));
  rows.forEach(row => {
    const handle = row.querySelector('[draggable="true"]');
    if (handle) {
      handle.ondragstart = event => {
        source = row;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', row.dataset.orderId);
      };
      handle.ondragend = () => { source = null; clear(); };
      handle.onkeydown = event => {
        if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        const group = rows.filter(item => item.dataset.orderPriority === row.dataset.orderPriority);
        const target = group[group.indexOf(row) + (event.key === 'ArrowUp' ? -1 : 1)];
        if (!target) return;
        const id = row.dataset.orderId;
        move(id, target.dataset.orderId);
        container.querySelector('[data-order-id="' + CSS.escape(id) + '"] [draggable="true"]')?.focus();
      };
    }
    row.ondragover = event => {
      if (!source || source === row || source.dataset.orderPriority !== row.dataset.orderPriority) return;
      event.preventDefault();
      row.classList.add('dragOverLocal');
    };
    row.ondragleave = () => row.classList.remove('dragOverLocal');
    row.ondrop = event => {
      if (!source || source === row || source.dataset.orderPriority !== row.dataset.orderPriority) return;
      event.preventDefault();
      const id = source.dataset.orderId;
      source = null;
      clear();
      move(id, row.dataset.orderId);
    };
  });
}

async function backend(action, payload = {}) {
  if(action==='syncCentral')return {ok:true,disabled:true};
  if(action==='syncGlobalAccount' && (typeof backendCapabilities === 'undefined' || !backendCapabilities.globalAccountSyncReady))return {ok:true,disabled:true};
  const body={action,deviceId:getDeviceId(),...payload};
  const result=isCollectionsPortal() ? await requestCollectionsPortal(body) : await requestFlotilla(body);
  if (result.authRequired && payload.sessionToken &&
      payload.sessionToken === sessionStorage.getItem(SESSION_KEY)) {
    lockApp();
    authMsg('La sesión terminó. Ingresá nuevamente.');
  }
  return result;
}

async function requestFlotilla(body) {
  const res=await fetch(BACKEND_URL,{
    method:'POST',
    signal:AbortSignal.timeout(45000),
    headers:{'Content-Type':'text/plain;charset=utf-8'},
    body:JSON.stringify(body)
  });
  if (!res.ok) throw new Error('HTTP_'+res.status);
  return res.json();
}

function requestCollectionsPortal(body) {
  return new Promise((resolve,reject)=>{
    const api=window.google?.script?.run;
    if (!api) { reject(new Error('El portal de cobros no está disponible.')); return; }
    const timeout=setTimeout(()=>reject(new DOMException('Se agotó el tiempo de respuesta.','TimeoutError')),45000);
    api.withSuccessHandler(json=>{
      clearTimeout(timeout);
      try { resolve(JSON.parse(json)); } catch (error) { reject(error); }
    }).withFailureHandler(()=>{
      clearTimeout(timeout);
      reject(new TypeError('No se pudo contactar el portal de cobros.'));
    }).collectionsPortalRequest(body);
  });
}

function mapPriority(v) {
  const s = String(v || '').toUpperCase();
  return s === 'CRITICA' ? 'critical' : s === 'MEDIA' ? 'medium' : 'low';
}
function mapAccountType(v) {
  const s = String(v || '').toUpperCase();
  if (s === 'AUTOMATICO_PLAN') return 'automatic';
  if (s === 'REMANENTE') return 'remainder';
  return 'weekly';
}
async function loadProductionData() {
  const sessionToken = sessionStorage.getItem(SESSION_KEY);
  if (!sessionToken) throw new Error('Sesión no disponible');
  const r = await backend('bootstrap', { sessionToken });
  if (!r.ok) throw new Error(r.message || 'No se pudieron cargar los datos');

  contractVehicles = Array.isArray(r.vehicles) ? r.vehicles.map(v => ({
    id: String(v.VehicleID || ''),
    name: String(v.Nombre || [v.Marca, v.Modelo].filter(Boolean).join(' ') || v.VehicleID || ''),
    plate: String(v.Placa || ''),
    brand: String(v.Marca || ''),
    model: String(v.Modelo || ''),
    year: Number(v['Año'] || 0),
    weekly: Number(v.CuotaSemanal || 0),
    start: normalizeSheetDate(v.FechaInicio),
    end: normalizeSheetDate(v.FechaFin),
    storedCurrentWeek: Number(v.SemanaActual || 0),
    storedTotalWeeks: Number(v.SemanaFinal || 0),
    status: String(v.Estado || 'ACTIVO').toUpperCase(),
    frequency: String(v.Frecuencia || 'SEMANAL').toUpperCase(),
    note: String(v.Nota || ''),
    createdAt: normalizeSheetDate(v.CreatedAt),
    updatedAt: normalizeSheetDate(v.UpdatedAt),
    entity: String(v.Entidad || 'PERSONAL').toUpperCase()
  })).filter(v => v.id) : [];

  const mappedAccounts = Array.isArray(r.accounts) ? r.accounts
    .filter(a => String(a.Activa).toUpperCase() !== 'FALSE')
    .map(a => {
      const type = mapAccountType(a.Tipo);
      const amount = Number(a.Monto || 0);
      const entity = String(a.Entidad || 'PERSONAL').toUpperCase();
      const periodicity = String(a.Periodicidad || (type === 'automatic' ? 'AUTOMATICO' : type === 'remainder' ? 'REMANENTE' : 'SEMANAL')).toUpperCase();
      return {
        id: String(a.CuentaID || ''),
        order: Number(a.Orden || 99),
        name: String(a.Nombre || a.CuentaID || ''),
        type,
        amount,
        rule: type === 'automatic' ? 'Según pagos programados' : type === 'remainder' ? 'Todo el remanente' : periodicity === 'MENSUAL' ? money(amount) + ' mensual' : money(amount) + ' semanal',
        priority: mapPriority(a.Prioridad),
        from: normalizeSheetDate(a.VigenteDesde) || null,
        to: normalizeSheetDate(a.VigenteHasta) || null,
        entity,
        periodicity,
        sourceVehicleId: entity === 'PERSONAL' ? String(a.VehiculoOrigen || '').trim() : '',
        installments: Number(a.CuotasMensuales || 0)
      };
    }) : [];
  expenseConfig = mappedAccounts.filter(a => a.entity === 'PERSONAL');
  businessExpenseConfig = mappedAccounts.filter(a => a.entity === 'NEGOCIO');
  cataExpenseConfig = mappedAccounts.filter(a => a.entity === 'CATA');
  cataEnvelopeChecks = new Map((r.cataEnvelopes || []).map(row => [row.week+'|'+row.accountId, row.cents]));

  planPayments = Array.isArray(r.plans) ? r.plans.map(p => ({
    planId: String(p.PlanID || ''),
    vehicleId: String(p.VehicleID || ''),
    week: Number(p.Semana || 0),
    date: normalizeSheetDate(p.FechaProgramada),
    total: Number(p.CuotaTotal || 0),
    insurance: Number(p.Seguro || 0),
    iva: Number(p.IVA || 0),
    useful: Number(p.CuotaUtil || 0),
    interest: Number(p.Interes || 0),
    capital: Number(p.Capital || 0),
    startBalance: Number(p.SaldoInicial || 0),
    endBalance: Number(p.SaldoFinal || 0),
    status: String(p.EstadoPlan || ''), live: p.PlanExterno === true
  })).filter(p => p.vehicleId && p.date) : [];

  dannyPlan = Array.isArray(r.dannyPlan) ? r.dannyPlan : [];
  quotaAdjustments = new Map();
  for (const raw of r.quotaAdjustments || []) {
    const vehicleId = String(raw.VehicleID || ''), date = normalizeSheetDate(raw.FechaProgramada);
    if (!vehicleId || !date) continue;
    if (!quotaAdjustments.has(vehicleId)) quotaAdjustments.set(vehicleId, new Map());
    quotaAdjustments.get(vehicleId).set(date, {
      date, week:Number(raw.Semana)||0, amount:Number(raw.CuotaTotal), iva:Number(raw.IVA), insurance:Number(raw.Seguro),
      originalEnd:normalizeSheetDate(raw.FinOriginal), deferred:raw.Diferida === true || String(raw.Diferida).toUpperCase() === 'TRUE'
    });
  }
  Object.keys(paymentState).forEach(k => delete paymentState[k]);
  if (Array.isArray(r.payments)) {
    r.payments.forEach(p => {
      const date = normalizeSheetDate(p.FechaProgramada);
      const vehicleId = String(p.VehicleID || '');
      if (!date || !vehicleId) return;
      paymentState[paymentKey(vehicleId, date)] = {
        received: Number(p.MontoRecibido || 0),
        realDate: normalizeSheetDate(p.FechaReal),
        status: String(p.Estado || 'Pagado'),
        pagoId: String(p.PagoID || ''),
        note: String(p.Nota || '')
      };
    });
  }
}

function plansForVehicle(vehicleId) {
  return planPayments.filter(p => p.vehicleId === vehicleId).sort((a, b) => a.date.localeCompare(b.date));
}
function morningEventsBetween(v, start, end) {
  const out = [];
  let cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  const hardStart = parseDate(v.start);
  const hardEnd = parseDate(v.end);
  while (cursor <= end) {
    const y = cursor.getUTCFullYear(), m = cursor.getUTCMonth();
    const last = monthEndDay(y, m);
    [15, last].forEach(day => {
      const d = new Date(Date.UTC(y, m, day));
      if (d >= start && d <= end && (!hardStart || d >= hardStart) && (!hardEnd || d <= hardEnd)) {
        out.push({
          planId: paymentKey(v.id, isoDate(d)), vehicleId: v.id, vehicle: v.name,
          date: isoDate(d), amount: v.weekly, iva: v.weekly * IVA_RATE,
          insurance: MORNING_INSURANCE, source: 'derived'
        });
      }
    });
    cursor = new Date(Date.UTC(y, m + 1, 1));
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
function derivedWeeklyEventsBetween(v, start, end) {
  const out = [];
  const first = parseDate(v.start), final = parseDate(v.end);
  if (!first || !final) return out;
  let d = new Date(first);
  while (d < start) d.setUTCDate(d.getUTCDate() + 7);
  while (d <= end && d <= final) {
    out.push({
      planId: paymentKey(v.id, isoDate(d)), vehicleId: v.id, vehicle: v.name,
      date: isoDate(d), amount: v.weekly, iva: v.weekly * IVA_RATE,
      insurance: WEEKLY_INSURANCE, source: 'derived'
    });
    d.setUTCDate(d.getUTCDate() + 7);
  }
  return out;
}
function scheduledEventsForVehicle(v, start, end) {
  const scheduled = baseScheduledEventsForVehicle(v, start, end);
  const adjustments = quotaAdjustments.get(v.id);
  if (!adjustments?.size) return scheduled;
  const first = isoDate(start), last = isoDate(end);
  const originalEnd = adjustments.values().next().value.originalEnd;
  const dates = scheduled.filter(row => (!originalEnd || row.date <= originalEnd) && !adjustments.has(row.date));
  for (const row of adjustments.values()) {
    if (row.date < first || row.date > last) continue;
    dates.push({...row, planId:paymentKey(v.id,row.date), vehicleId:v.id, vehicle:v.name, source:'quotaAdjustment'});
  }
  return dates.sort((a,b)=>a.date.localeCompare(b.date));
}
function baseScheduledEventsForVehicle(v, start, end) {
  if (v.id === 's1' && dannyPlan.length) {
    const first = isoDate(start), last = isoDate(end);
    return dannyPlan.filter(row=>row.date>=first&&row.date<=last).map(row=>({
      planId:paymentKey(v.id,row.date), vehicleId:v.id, vehicle:v.name,
      date:row.date, week:row.week, amount:row.amount, iva:row.amount*IVA_RATE,
      insurance:row.deferred?0:WEEKLY_INSURANCE, source:'legacy', legacyState:row.state, deferred:row.deferred
    }));
  }
  const plans = plansForVehicle(v.id).filter(p => {
    const d = parseDate(p.date);
    return d >= start && d <= end;
  });
  if (plans.length || plansForVehicle(v.id).length) {
    return plans.map(p => ({
      planId: p.planId || paymentKey(v.id, p.date), vehicleId: v.id, vehicle: v.name,
      date: p.date, week: p.week, amount: p.live ? p.total : p.total || v.weekly,
      iva: p.live ? p.total * IVA_RATE : p.iva || (p.total || v.weekly) * IVA_RATE,
      insurance: p.live && p.total === 0 ? 0 : p.insurance || WEEKLY_INSURANCE,
      source: 'plan', live: p.live, legacyState: p.status
    }));
  }
  if (v.frequency === 'QUINCENAL_15_FIN_MES') return morningEventsBetween(v, start, end);
  return derivedWeeklyEventsBetween(v, start, end);
}
function allScheduledEventsBetween(start, end) {
  return contractVehicles
    .filter(v => v.entity === 'PERSONAL')
    .flatMap(v => scheduledEventsForVehicle(v, start, end))
    .sort((a, b) => a.date.localeCompare(b.date));
}
function rowsForTuesday(tuesday) {
  const start = new Date(tuesday); start.setUTCDate(start.getUTCDate() - 1);
  const next = new Date(tuesday); next.setUTCDate(next.getUTCDate() + 5);
  const events = allScheduledEventsBetween(start, next);
  return events.map(ev => {
    const st = effectivePaymentState(ev);
    const visualDate = (contractVehicles.find(v => v.id === ev.vehicleId)?.frequency === 'QUINCENAL_15_FIN_MES') ? isoDate(tuesday) : ev.date;
    return {
      ...ev,
      visualDate,
      merged: visualDate !== ev.date,
      received: st.received,
      realDate: st.realDate,
      status: st.status,
      historicalApplied: !!st.historicalApplied,
      pagoId: st.pagoId,
      key: paymentKey(ev.vehicleId, ev.date)
    };
  });
}
function rowsForCurrentWeek() { return rowsForTuesday(weekDate()); }
function trackingStartDate() {
  const created = contractVehicles.filter(v => v.entity === 'PERSONAL').map(v => v.createdAt).filter(Boolean).sort()[0];
  if (created) return nextOrSameTuesday(parseDate(created));
  return nextOrSameTuesday(crTodayUTC());
}
function getLateRows() {
  if (!contractVehicles.length) return [];
  const cutoff = weekDate();
  const start = trackingStartDate();
  // The selected week begins on Monday, one day before its Tuesday label.
  const end = new Date(cutoff); end.setUTCDate(end.getUTCDate() - 2);
  if (end < start) return [];
  return allScheduledEventsBetween(start, end).map(ev => {
    const st = effectivePaymentState(ev);
    const missing = st.historicalApplied ? 0 : Math.max(0, ev.amount - st.received);
    const weeksLate = (cutoff - operationalTuesday(parseDate(ev.date))) / 604800000;
    return { ...ev, ...st, missing, weeksLate, key: paymentKey(ev.vehicleId, ev.date) };
  }).filter(r => r.missing > 0.5);
}

function isFifthTuesday(tuesday) {
  return Math.floor((tuesday.getUTCDate() - 1) / 7) + 1 >= 5;
}
function installmentReserveForTuesday(amount, installments, from, tuesday) {
  if (!from || !Number.isInteger(installments) || installments < 1) return 0;
  const start = new Date(from+'T00:00:00Z');
  const year = tuesday.getUTCFullYear(), month = tuesday.getUTCMonth();
  const monthIndex = (year-start.getUTCFullYear())*12 + month-start.getUTCMonth();
  if (!Number.isFinite(monthIndex) || monthIndex < 0 || monthIndex >= installments) return 0;

  const total = Math.max(0, Math.round(Number(amount)*100));
  const monthly = Math.floor(total*(monthIndex+1)/installments) - Math.floor(total*monthIndex/installments);
  const day = tuesday.getUTCDate(), index = Math.floor((day-1)/7);
  const lastDay = new Date(Date.UTC(year,month+1,0)).getUTCDate();
  const weeks = index + 1 + Math.floor((lastDay-day)/7);
  return (Math.round(monthly*(index+1)/weeks)-Math.round(monthly*index/weeks))/100;
}

function currentExpenses(expectedRows, tuesday = weekDate()) {
  const iso = isoDate(tuesday);
  const automaticIVA = expectedRows.reduce((s, r) => s + Number(r.iva || 0), 0);
  const automaticInsurance = expectedRows.reduce((s, r) => s + Number(r.insurance || 0), 0);
  return expenseConfig
    .filter(e => dateInRange(iso, e.from, e.to))
    .map(e => {
      let need = 0;
      if (e.sourceVehicleId && e.type === 'weekly') {
        need = installmentReserveForTuesday(e.amount, e.installments, e.from, tuesday);
      } else if (e.id === 'iva' || e.name === 'IVA') need = automaticIVA;
      else if (e.id === 'seguros' || e.name === 'Seguros') need = automaticInsurance;
      else if (e.type === 'weekly') {
        need = (e.id === 'casa' || e.name === 'Cuentas casa') && isFifthTuesday(tuesday) ? 0 : e.amount;
      }
      return { ...e, need, assigned: 0 };
    });
}
function allocateExpenses(rows, available, debtRecovery = 0, byVehicle = new Map()) {
  let remaining = Math.max(0, Number(available || 0));
  const availableByVehicle = new Map(byVehicle);
  const regular = rows.filter(x => x.type !== 'remainder')
    .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || a.order - b.order);
  for (const e of regular.filter(item => item.sourceVehicleId)) {
    const source = Math.max(0, availableByVehicle.get(e.sourceVehicleId) || 0);
    e.assigned = Math.min(e.need, remaining, source);
    availableByVehicle.set(e.sourceVehicleId, source - e.assigned);
    remaining -= e.assigned;
  }
  for (const e of regular.filter(item => !item.sourceVehicleId)) {
    e.assigned = Math.min(e.need, remaining);
    remaining -= e.assigned;
  }
  const rem = rows.find(x => x.type === 'remainder');
  if (rem) {
    const directDebt = Math.max(0, Number(debtRecovery || 0));
    rem.need = Math.max(0, remaining + directDebt);
    rem.assigned = Math.max(0, remaining + directDebt);
    remaining = 0;
  }
  return rows;
}
function centralFundingSnapshot(tuesday = operationalTuesday()) {
  const rows = rowsForTuesday(tuesday);
  const cash = cashAllocationForWeek(tuesday);
  const expenses = allocateExpenses(currentExpenses(rows, tuesday), cash.operational, cash.debtRecovery, cash.byVehicle);
  return Object.fromEntries(expenses
    .filter(e => ['casa','omoda','coopealianza','u','seguros'].includes(e.id) ||
      (e.id === 'pago_deudas' && isoDate(tuesday) >= '2026-12-15'))
    .map(e => [e.id, {
      name:e.name,
      ready:e.need > .005 && e.assigned >= e.need - .005,
      amount:e.id === 'pago_deudas' ? Math.round(e.assigned*100)/100 : Math.ceil(Math.max(0,e.need) / 500) * 500
    }]));
}
function readLocalGlobalFundingPending() {
  try {
    const raw = localStorage.getItem(GLOBAL_FUNDING_PENDING_KEY);
    const data = raw ? JSON.parse(raw) : {};
    return data && typeof data === 'object' ? data : {};
  } catch (_) { return {}; }
}
function writeLocalGlobalFundingPending(data) {
  try { localStorage.setItem(GLOBAL_FUNDING_PENDING_KEY, JSON.stringify(data || {})); } catch (_) {}
}
function rememberGlobalFundingPending(cuentaId, tuesday, account) {
  const week = isoDate(tuesday);
  const data = readLocalGlobalFundingPending();
  data[week] = data[week] || {};
  data[week][cuentaId] = {name:account?.name || cuentaId, amount:Number(account?.amount || 0), savedAt:Date.now()};
  writeLocalGlobalFundingPending(data);
}
function clearGlobalFundingPending(cuentaId, tuesday) {
  const week = isoDate(tuesday);
  const data = readLocalGlobalFundingPending();
  if (!data[week]?.[cuentaId]) return;
  delete data[week][cuentaId];
  if (!Object.keys(data[week]).length) delete data[week];
  writeLocalGlobalFundingPending(data);
}
function localGlobalFundingPending(cuentaId, tuesday = weekDate()) {
  return readLocalGlobalFundingPending()[isoDate(tuesday)]?.[cuentaId] || null;
}

function hasGlobalFundingPending(tuesday = weekDate()) {
  const week = isoDate(tuesday);
  const local = readLocalGlobalFundingPending()[week] || {};
  const remote = globalFundingStatusByWeek[week]?.items || [];
  return Object.keys(local).length > 0 || remote.some(x => x.pending);
}
function stopGlobalFundingPoller() {
  if (globalFundingPollTimer) clearInterval(globalFundingPollTimer);
  globalFundingPollTimer = null;
}
function ensureGlobalFundingPoller() {
  if (!hasGlobalFundingPending()) {
    stopGlobalFundingPoller();
    return;
  }
  if (globalFundingPollTimer) return;
  globalFundingPollTimer = setInterval(async () => {
    if (!hasGlobalFundingPending()) return stopGlobalFundingPoller();
    await refreshGlobalFundingStatus(weekDate(), true);
    renderWeek();
    if (!hasGlobalFundingPending()) stopGlobalFundingPoller();
  }, 5000);
}
function askGlobalFunding(account) {
  const modal = $('globalFundingModal');
  if (!modal) return Promise.resolve(confirm(`Se cubrió ${account.name} (${money(account.amount)}). ¿Deseás sumar este monto a su cuenta en el archivo global de Drive?`));
  if (globalFundingModalResolver) {
    globalFundingModalResolver(false);
    globalFundingModalResolver = null;
  }
  $('globalFundingModalTitle').textContent = `Aporte pendiente · ${account.name}`;
  $('globalFundingModalText').textContent = `Se cubrió ${account.name} por ${money(account.amount)}. ¿Deseás aplicar este monto al archivo global de Drive?`;
  modal.classList.add('show');
  return new Promise(resolve => {
    globalFundingModalResolver = resolve;
    const finish = value => {
      modal.classList.remove('show');
      globalFundingModalResolver = null;
      resolve(value);
    };
    $('globalFundingApplyButton').onclick = () => finish(true);
    $('globalFundingLaterButton').onclick = () => finish(false);
  });
}

function pendingGlobalFundingItem(cuentaId, tuesday = weekDate()) {
  const status = globalFundingStatusByWeek[isoDate(tuesday)];
  const backendPending = status?.items?.find(x => x.cuentaId === cuentaId && x.pending) || null;
  return backendPending || localGlobalFundingPending(cuentaId, tuesday);
}
async function refreshGlobalFundingStatus(tuesday = weekDate(), force = false) {
  if (typeof backendCapabilities === 'undefined' || !backendCapabilities.globalAccountSyncReady) return null;
  const week = isoDate(tuesday);
  if (!force && globalFundingStatusByWeek[week]) return globalFundingStatusByWeek[week];
  if (globalFundingStatusRequests[week]) return globalFundingStatusRequests[week];
  globalFundingStatusRequests[week] = (async () => {
    try {
      const result = await backend('getGlobalFundingStatus', {
        sessionToken:sessionStorage.getItem(SESSION_KEY),
        weekDate:week
      });
      if (result?.ok && !result.disabled) {
        globalFundingStatusByWeek[week] = result;
        const snapshot = centralFundingSnapshot(parseDate(week));
        Object.entries(snapshot).forEach(([cuentaId, account]) => {
          if (!account?.ready) clearGlobalFundingPending(cuentaId, parseDate(week));
        });
        if (isoDate(weekDate()) === week) renderWeek();
      }
      return result;
    } catch (_) {
      return null;
    } finally {
      delete globalFundingStatusRequests[week];
    }
  })();
  return globalFundingStatusRequests[week];
}
async function applyGlobalFundingAccount(cuentaId, account, tuesday = weekDate(), ask = true) {
  rememberGlobalFundingPending(cuentaId, tuesday, account);
  ensureGlobalFundingPoller();
  if (ask && !await askGlobalFunding(account)) {
    await refreshGlobalFundingStatus(tuesday, true);
    ensureGlobalFundingPoller();
    renderWeek();
    return false;
  }
  const progress = startSaveProgress('Actualizando el archivo global');
  try {
    const result = await backend('syncGlobalAccount', {
      sessionToken:sessionStorage.getItem(SESSION_KEY),
      weekDate:isoDate(tuesday), cuentaId
    });
    if (!result.ok || result.disabled || (result.results || []).some(x => x.error)) {
      throw new Error(result.message || (result.results || []).find(x => x.error)?.error || 'No se pudo actualizar el archivo global.');
    }
    progress.step();
    await refreshGlobalFundingStatus(tuesday, true);
    renderWeek();
    progress.finish();
    const moved = Array.isArray(result.moved) ? result.moved : [];
    if (moved.length) {
      const detail = moved.map(x =>
        `${account.name}: ${money(x.beforeBalance)} → ${money(x.afterBalance)} (${x.delta >= 0 ? '+' : ''}${money(x.delta)})`
      ).join('\n');
      alert('Cuenta actualizada en el archivo global de Drive.\n\n' + detail);
    } else {
      const row = (result.results || [])[0] || {};
      const reason = row.status === 'SIN_CAMBIOS'
        ? 'El backend calculó que no había un cambio pendiente para aplicar.'
        : result.message || 'La operación terminó sin registrar un movimiento.';
      alert('No se modificó el archivo global de Drive.\n\n' + reason);
    }
    if (moved.length > 0 || (result.results || []).some(x => ['SIN_CAMBIOS','RECUPERADA'].includes(x.status))) {
      clearGlobalFundingPending(cuentaId, tuesday);
    }
    if (hasGlobalFundingPending(tuesday)) ensureGlobalFundingPoller(); else stopGlobalFundingPoller();
    renderWeek();
    return moved.length > 0;
  } catch (error) {
    progress.step();
    await refreshGlobalFundingStatus(tuesday, true);
    ensureGlobalFundingPoller();
    renderWeek();
    progress.finish();
    alert(error.message || 'No se pudo actualizar el archivo global.');
    return false;
  } finally {
    progress.finish();
  }
}
async function retryGlobalFunding(cuentaId) {
  const tuesday = weekDate();
  const snapshot = centralFundingSnapshot(tuesday);
  const account = snapshot[cuentaId];
  if (!account?.ready) return alert('Esta cuenta ya no está completamente cubierta.');
  await applyGlobalFundingAccount(cuentaId, account, tuesday, true);
}

async function offerCentralFunding(before, tuesday = operationalTuesday()) {
  if (typeof backendCapabilities === 'undefined' || !backendCapabilities.globalAccountSyncReady) return;
  const after = centralFundingSnapshot(tuesday);
  const newlyReady = Object.entries(after).filter(([cuentaId, account]) =>
    account.ready && (!before?.[cuentaId]?.ready || (cuentaId === 'pago_deudas' && account.amount > before[cuentaId].amount + .005))
  );
  newlyReady.forEach(([cuentaId, account]) =>
    rememberGlobalFundingPending(cuentaId, tuesday, account)
  );
  if (isoDate(weekDate()) === isoDate(tuesday)) renderWeek();
  for (const [cuentaId, account] of newlyReady) {
    await applyGlobalFundingAccount(cuentaId, account, tuesday, cuentaId !== 'pago_deudas');
  }
  await refreshGlobalFundingStatus(tuesday, true);
}
function loanAllocationState(assigned, gap) {
  const week = isoDate(weekDate());
  if (assigned < .005) return gap > .005 ? '⚪ Primero se cubren los gastos' : 'Sin excedente';
  if (week < '2026-12-15') return 'Asignado · anterior al inicio';
  const item = globalFundingStatusByWeek[week]?.items?.find(x => x.cuentaId === 'pago_deudas');
  if (item && Math.abs(item.appliedAmount - assigned) < .005) {
    return '🟢 Completa · Abonado<small style="display:block">Saldo global: ' + money(item.currentBalance) + '</small>';
  }
  if (item?.pending) return '🟡 Pendiente de abonar ' + money(item.desiredAmount-item.appliedAmount) +
    '<br><button class="light miniBtn" onclick="retryGlobalFunding(\'pago_deudas\')">Reintentar abono</button>';
  return 'Por verificar en Central<br><button class="light miniBtn" onclick="refreshGlobalFundingStatus(weekDate(),true)">Verificar saldo</button>';
}
function renderExpenseAllocation(expenses, available) {
  const used = expenses.reduce((s, e) => s + e.assigned, 0);
  const gap = expenses.filter(e => e.type !== 'remainder').reduce((s, e) => s + Math.max(0, e.need - e.assigned), 0);
  const rows = rowsForCurrentWeek();
  const expected = rows.reduce((s, r) => s + r.amount, 0);
  const received = rows.reduce((s, r) => s + r.received, 0);
  const latePending = getLateRows().reduce((s, r) => s + r.missing, 0);
  const incoming = Math.max(0, expected - received) + latePending;

  $('allocAvailable').textContent = money(available);
  $('allocUsed').textContent = money(used);
  $('allocGap').textContent = money(gap);
  $('allocGapNote').textContent = 'Gastos que todavía no logramos cubrir';
  $('allocIncoming').textContent = money(incoming);
  const visibleExpenses=[...expenses].sort((a,b)=>priorityRank(a.priority)-priorityRank(b.priority)||Number(a.order||99)-Number(b.order||99));
  $('expenseBody').innerHTML = visibleExpenses.map(e => {
    const falta = Math.max(0, e.need - e.assigned);
    let state = falta <= .01 ? '🟢 Completa' : e.assigned > 0 ? '🟡 Parcial' : (e.priority === 'critical' ? '🔴 Pendiente' : '⚪ Pendiente');
    if (e.id === 'pago_deudas') state = loanAllocationState(e.assigned, gap);
    if (falta > .01) clearGlobalFundingPending(e.id, weekDate());
    const globalPending = falta <= .01 ? pendingGlobalFundingItem(e.id) : null;
    const globalButton = globalPending
      ? `<div style="margin-top:6px"><button class="light miniBtn" onclick="retryGlobalFunding('${e.id}')">Pendiente de aplicar en file global</button></div>`
      : '';
    return `<tr><td><span class="priority ${priorityClass(e.priority)}">${priorityLabel(e.priority)}</span></td><td>${e.name}${globalButton}</td><td>${money(e.need)}</td><td>${money(e.assigned)}</td><td>${money(falta)}</td><td>${state}</td></tr>`;
  }).join('');
}
window.addEventListener?.('storage', event => {
  if (event.key === GLOBAL_FUNDING_PENDING_KEY) {
    renderWeek();
    ensureGlobalFundingPoller();
  }
});
document.addEventListener?.('visibilitychange', () => {
  if (!document.hidden && hasGlobalFundingPending()) {
    void refreshGlobalFundingStatus(weekDate(), true).then(() => {
      renderWeek();
      ensureGlobalFundingPoller();
    });
  }
});

function renderExpenseConfig() {
  $('expenseConfigBody').innerHTML = expenseConfig.slice().sort((a, b) => a.order - b.order).map(e => `<tr>
    <td>${e.order}</td><td>${e.name}</td><td>${e.type}</td><td>${e.rule}</td>
    <td><span class="priority ${priorityClass(e.priority)}">${priorityLabel(e.priority)}</span></td>
    <td>${e.from || '—'}${e.to ? ' → ' + e.to : ' → en adelante'}</td>
  </tr>`).join('');
}

function renderWeek() {
  const d = weekDate();
  $('weekLabel').textContent = 'Semana de cobro · martes ' + new Intl.DateTimeFormat('es-CR', {
    day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC'
  }).format(d);

  const rows = rowsForCurrentWeek();
  const expected = rows.reduce((s, r) => s + r.amount, 0);
  const cash = cashAllocationForWeek(d);
  const received = cash.total;
  const lateRows = getLateRows();
  const late = lateRows.reduce((s, r) => s + r.missing, 0);
  const pending = rows.reduce((s,r)=>s+(r.historicalApplied?0:Math.max(0,r.amount-r.received)),0) + late;

  $('wkExpected').textContent = money(expected);
  $('wkReceived').textContent = money(received);
  $('wkLate').textContent = money(late);
  $('wkPending').textContent = money(pending);

  $('weeklyIncomeBody').innerHTML = rows.length ? rows.map(r => {
    const paid = r.received >= r.amount - .5;
    const partial = r.received > 0 && !paid;
    const label = paid ? 'Pagado' : partial ? 'Parcial' : 'Pendiente';
    return `<tr>
      <td><span class="statuspill ${paid ? 'ok' : 'pending'}">${label}</span></td>
      <td>${r.vehicle}${r.merged ? ' <span class="statuspill pending">fecha especial</span>' : ''}</td>
      <td>${fmtShort(r.date)}</td><td>${money(r.amount)}</td><td>${money(r.received)}</td><td>${fmtShort(r.realDate)}</td>
      <td>${paid ? `<button class="light" onclick="unmarkPaid('${encodeURIComponent(r.key)}')">Desmarcar</button>` : `<button class="light" onclick="markWeekRowPaid('${encodeURIComponent(r.key)}')">Marcar pagado</button>`}</td>
    </tr>`;
  }).join('') : '<tr><td colspan="7">No hay pagos programados para esta semana.</td></tr>';

  $('lateList').innerHTML = lateRows.length ? lateRows.map((r, i) => `<div class="lateItem">
    <div><b>${r.vehicle} · ${money(r.missing)}</b><div class="lateMeta">Debía pagar ${fmtShort(r.date)} · ${r.weeksLate} semana${r.weeksLate === 1 ? '' : 's'} de atraso</div></div>
    <button class="dark" onclick="openLatePayment(${i})">Marcar recibido</button>
  </div>`).join('') : '<div class="placeholder">No hay ingresos atrasados.</div>';

  if (isCollectionsRole()) return;
  const expenses = allocateExpenses(currentExpenses(rows, d), cash.operational, cash.debtRecovery, cash.byVehicle);
  renderExpenseAllocation(expenses, received);
  renderSummary();
  void refreshGlobalFundingStatus(d).then(() => {
    if (hasGlobalFundingPending(d)) ensureGlobalFundingPoller();
  });
}
async function markWeekRowPaid(encodedKey) {
  const key = decodeURIComponent(encodedKey);
  const row = rowsForCurrentWeek().find(r => r.key === key);
  if (!row) return;
  const sessionToken = sessionStorage.getItem(SESSION_KEY);
  const realDate = isoDate(crTodayUTC());
  const fundingWeek = paymentDistributionForMovement(row.date, realDate);
  const fundingTuesday = fundingWeek.week ? parseDate(fundingWeek.week) : operationalTuesday();
  const beforeCentral = centralFundingSnapshot(fundingTuesday);
  const progress = startSaveProgress('Registrando el pago');
  try {
    const response = await backend('markPayment', {
      sessionToken, planId: row.planId || row.key, vehicleId: row.vehicleId,
      fechaProgramada: row.date, fechaReal: realDate,
      montoEsperado: row.amount, montoRecibido: row.amount, estado: 'PAGADO'
    });
    if (!response.ok) throw new Error(response.message || 'No se pudo registrar el pago');
    progress.step(); await loadProductionData(); renderAll();
    progress.finish();
    await offerCentralFunding(beforeCentral, fundingTuesday);
  } catch (e) { alert(e.message || 'Error registrando el pago'); } finally { progress.finish(); }
}
async function unmarkPaid(encodedKey) {
  const key = decodeURIComponent(encodedKey), st = paymentState[key];
  if (!st) return;
  const sessionToken = sessionStorage.getItem(SESSION_KEY);
  const progress = startSaveProgress('Reversando el pago');
  try {
    if (st.pagoId) {
      const response = await backend('unmarkPayment', { sessionToken, pagoId: st.pagoId });
      if (!response.ok) throw new Error(response.message || 'No se pudo desmarcar');
    }
    progress.step();
    await loadProductionData();
    renderAll();
  } catch (e) { alert(e.message || 'Error desmarcando el pago'); } finally { progress.finish(); }
}
function distributeCurrentWeek() {
  const tuesday = weekDate();
  const rows = rowsForCurrentWeek();
  const cash = cashAllocationForWeek(tuesday);
  renderExpenseAllocation(allocateExpenses(currentExpenses(rows, tuesday), cash.operational, cash.debtRecovery, cash.byVehicle), cash.total);
}
function openLatePayment(i) {
  const rows = getLateRows();
  pendingLatePayment = rows[i] || null;
  if (!pendingLatePayment) return;
  $('latePaymentInfo').innerHTML = `<b>${pendingLatePayment.vehicle}</b><br>${money(pendingLatePayment.missing)} pendientes del ${fmtShort(pendingLatePayment.date)}.`;
  $('manualLateAccount').innerHTML = expenseConfig.map(e => `<option>${e.name}</option>`).join('');
  $('latePaymentModal').classList.add('show');
}
function closeLateModal() { $('latePaymentModal').classList.remove('show'); pendingLatePayment = null; }
async function confirmLatePayment() {
  const r = pendingLatePayment;
  if (!r) return;
  const mode = $('lateAllocationMode').value;
  const note = 'Asignación: ' + mode + (mode === 'manual' ? ' · ' + $('manualLateAccount').value : '');
  const sessionToken = sessionStorage.getItem(SESSION_KEY);
  const realDate = isoDate(crTodayUTC());
  const fundingWeek = paymentDistributionForMovement(r.date, realDate);
  const fundingTuesday = fundingWeek.week ? parseDate(fundingWeek.week) : operationalTuesday();
  const beforeCentral = centralFundingSnapshot(fundingTuesday);
  const progress = startSaveProgress('Registrando el pago atrasado');
  try {
    const response = await backend('markPayment', {
      sessionToken, planId: r.planId || r.key, vehicleId: r.vehicleId,
      fechaProgramada: r.date, fechaReal: realDate,
      montoEsperado: r.amount, montoRecibido: r.amount, estado: 'PAGADO_ATRASADO', nota: note
    });
    if (!response.ok) throw new Error(response.message || 'No se pudo registrar');
    closeLateModal(); progress.step(); await loadProductionData(); renderAll();
    progress.finish();
    await offerCentralFunding(beforeCentral, fundingTuesday);
  } catch (e) { alert(e.message || 'Error registrando el pago atrasado'); } finally { progress.finish(); }
}

function fullScheduleForVehicle(v) {
  const adjustmentDates = [...(quotaAdjustments.get(v.id)?.keys() || [])];
  if (v.id === 's1') adjustmentDates.push(...dannyPlan.map(row=>row.date));
  const endDate = [v.end, ...adjustmentDates].filter(Boolean).sort().at(-1);
  const start = parseDate(v.start), end = parseDate(endDate);
  if (!start || !end) return [];
  return scheduledEventsForVehicle(v, start, end);
}
function vehicleLateRows(v) { return getLateRows().filter(x => x.vehicleId === v.id); }
function vehicleStats(v) {
  const schedule = fullScheduleForVehicle(v);
  const ref = weekDate();
  const currentCount = schedule.filter(x => parseDate(x.date) <= ref).length;
  const futureEvents = schedule.filter(x => parseDate(x.date) > ref);
  const historicalEvents = schedule.filter(x => parseDate(x.date) <= ref);
  return {
    schedule, currentCount, totalWeeks: schedule.length,
    remaining: futureEvents.length,
    historical: historicalEvents.reduce((s, x) => s + x.amount, 0),
    future: futureEvents.reduce((s, x) => s + x.amount, 0),
    total: schedule.reduce((s, x) => s + x.amount, 0)
  };
}
function renderVehicles() {
  const personalVehicles = contractVehicles.filter(v => v.entity === 'PERSONAL');
  $('vehiclesBody').innerHTML = personalVehicles.length ? personalVehicles.map(v => {
    const st = vehicleStats(v), lateRows = vehicleLateRows(v), lateAmt = lateRows.reduce((s, x) => s + x.missing, 0);
    return `<tr>
      <td>${v.name}</td><td>${money(v.weekly)}</td><td>${st.currentCount}</td><td>${st.totalWeeks}</td><td>${st.remaining}</td>
      <td>${money(st.historical)}</td><td>${money(st.future)}</td>
      <td>${lateRows.length ? `<span class="vehicleLateBadge clickable" onclick="openVehicle('${v.id}')">${lateRows.length} · ${money(lateAmt)}</span>` : '—'}</td>
      <td><button class="light" onclick="openVehicle('${v.id}')">Ver contrato</button></td>
    </tr>`;
  }).join('') : '<tr><td colspan="9">No hay vehículos registrados.</td></tr>';
}
function openVehicle(id) {
  const v = contractVehicles.find(x => x.id === id); if (!v) return;
  const st = vehicleStats(v), lateRows = vehicleLateRows(v), lateAmt = lateRows.reduce((s, x) => s + x.missing, 0);
  $('vehicleModalTitle').textContent = v.name;
  $('vehicleModalSub').textContent = `Contrato ${fmtShort(v.start)} → ${fmtShort(v.end)} · ${v.status}`;
  $('vehicleDetailKpis').innerHTML = `
    <div class="metric">Semana actual<b>${st.currentCount}</b></div>
    <div class="metric">Semana final<b>${st.totalWeeks}</b></div>
    <div class="metric">Semanas restantes<b>${st.remaining}</b></div>
    <div class="metric">Atrasado<b>${money(lateAmt)}</b></div>`;
  $('vehicleLateDetail').innerHTML = lateRows.length ? `<div class="lateList">${lateRows.map(x => `<div class="lateItem"><div><b>${fmtShort(x.date)} · ${money(x.missing)}</b><div class="lateMeta">${x.weeksLate} semana${x.weeksLate === 1 ? '' : 's'} de atraso</div></div></div>`).join('')}</div>` : '<div class="placeholder">No hay semanas atrasadas registradas.</div>';
  $('vehicleHistoryDetail').innerHTML = `<b>Programado hasta la semana actual:</b> ${money(st.historical)}<br>
    <b>Futuro programado:</b> ${money(st.future)}<br><b>Total programado del contrato:</b> ${money(st.total)}
    ${v.note ? '<br><br><b>Nota:</b> ' + v.note : ''}`;
  $('vehicleModal').classList.add('show');
}

function payInfo(iso) {
  if (!iso) return null;
  const sign = parseDate(iso); let add = (2 - sign.getUTCDay() + 7) % 7; if (add === 0) add = 7;
  const next = new Date(sign); next.setUTCDate(next.getUTCDate() + add);
  const deferred = add < 3, first = new Date(next); if (deferred) first.setUTCDate(first.getUTCDate() + 7);
  return { first, days: deferred ? add + 7 : add, deferred, add };
}
function quoteWeeks(m, iso) {
  const i = payInfo(iso); if (!i) return 0;
  const f = i.first;
  const ann = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() + m, f.getUTCDate()));
  const bound = new Date(Date.UTC(ann.getUTCFullYear(), ann.getUTCMonth() + 1, ann.getUTCDate()));
  let n = 0, d = new Date(f);
  while (d <= bound) { n++; d.setUTCDate(d.getUTCDate() + 7); if (n > 320) break; }
  return n;
}
function quoteNet(cuota, factor = 1) {
  const total = cuota * factor, seg = WEEKLY_INSURANCE, iva = total * IVA_RATE;
  return { total, seg, iva, util: Math.max(0, total - seg - iva) };
}
function readQuote() {
  return {
    marca: $('marca').value.trim(), modelo: $('modelo').value.trim(), placa: $('placa').value.trim().toUpperCase(),
    anio: +$('anio').value || 0, km: +$('km').value || 0, valor: +$('valor').value || 0,
    prima: +$('prima').value || 0, cuota: +$('cuota').value || 0, firma: $('firma').value
  };
}
function quoteScenario(v, m) {
  const n = quoteWeeks(m, v.firma), i = payInfo(v.firma); if (!i || !v.cuota || !n) return { n, saldo: 0, util: 0 };
  const ff = i.days / 7, normal = quoteNet(v.cuota), first = quoteNet(v.cuota, ff);
  let saldo = first.util / Math.pow(1 + INTEREST_FACTOR, ff);
  if (n > 1) saldo += (normal.util * (1 - Math.pow(1 + INTEREST_FACTOR, -(n - 1))) / INTEREST_FACTOR) / Math.pow(1 + INTEREST_FACTOR, ff);
  return { n, saldo, util: normal.util };
}
function buildQuotePlan(v, c) {
  const out = [], i = payInfo(v.firma); if (!i || !v.cuota) return out;
  let saldo = c.saldo;
  for (let x = 1; x <= c.n; x++) {
    const factor = x === 1 ? i.days / 7 : 1, p = quoteNet(v.cuota, factor), interest = saldo * INTEREST_FACTOR * factor;
    let capital = Math.max(0, p.util - interest); if (x === c.n || capital > saldo) capital = saldo;
    const endBalance = Math.max(0, saldo - capital), date = new Date(i.first); date.setUTCDate(i.first.getUTCDate() + (x - 1) * 7);
    out.push({ semana: x, fecha: isoDate(date), saldoInicial: saldo, cuotaTotal: p.total, seguro: p.seg, iva: p.iva, cuotaUtil: p.util, interes: interest, capital, saldoFinal: endBalance, estado: 'Pendiente' });
    saldo = endBalance;
  }
  return out;
}
function renderQuotePlan() {
  $('tbody').innerHTML = quotePlan.map(r => `<tr><td>${r.semana}</td><td>${r.fecha}</td><td>${money(r.saldoInicial)}</td><td>${money(r.cuotaTotal)}</td><td>${money(r.seguro)}</td><td>${money(r.iva)}</td><td>${money(r.cuotaUtil)}</td><td>${money(r.interes)}</td><td>${money(r.capital)}</td><td>${money(r.saldoFinal)}</td><td>${r.estado}</td></tr>`).join('');
}
function recalcQuote() {
  const v = readQuote(), c = quoteScenario(v, months);
  $('sem').textContent = c.n; $('saldo').textContent = money(c.saldo);
  [24, 30, 32, 36].forEach(m => { const x = quoteScenario(v, m); $('s' + m).textContent = v.cuota ? money(x.saldo) + ' · ' + x.n + ' pagos' : '—'; });
  const i = payInfo(v.firma); if (i) $('first').innerHTML = '<b>Primera cuota:</b> ' + isoDate(i.first) + ' · ' + i.days + ' días' + (i.deferred ? ' (periodo acumulado)' : '');
  quotePlan = buildQuotePlan(v, c);
  const interestTotal = quotePlan.reduce((s, r) => s + r.interes, 0);
  $('interesesTotal').textContent = money(interestTotal); $('netoSinAhorros').textContent = money(c.saldo + interestTotal);
  renderQuotePlan();
}
function quotePayload() {
  const v = readQuote(), c = quoteScenario(v, months);
  return {
    version: 'PERSONAL_V2_2',
    vehicle: { placa: v.placa, marca: v.marca, modelo: v.modelo, anio: v.anio, kilometraje: v.km, valorMercado: v.valor },
    contract: { prima: v.prima, cuota: v.cuota, seguro: WEEKLY_INSURANCE, ivaPct: IVA_RATE, tasaFactor: INTEREST_FACTOR, plazoMeses: months, fechaFirma: v.firma },
    projection: { saldoInicial: c.saldo, semanas: c.n }, plan: quotePlan
  };
}
async function saveVehicle() {
  const p = quotePayload(), s = $('saveStatus');
  if (!p.vehicle.placa || !p.vehicle.marca || !p.vehicle.modelo || !p.contract.cuota || !p.contract.fechaFirma) {
    s.textContent = 'Completá placa, marca, modelo, cuota y fecha de firma.'; s.className = 'status bad'; return;
  }
  const progress = startSaveProgress('Guardando el vehículo y su plan');
  try {
    s.textContent = 'Guardando vehículo y plan…'; s.className = 'status';
    const r = await backend('createVehicle', { sessionToken: sessionStorage.getItem(SESSION_KEY), payload: p });
    if (!r.ok) throw new Error(r.message || 'No se pudo guardar');
    s.textContent = `Guardado correctamente · ${r.planRows || 0} pagos creados.`; s.className = 'status ok';
    progress.step(); await loadProductionData(); renderAll();
    window.refreshPlanInBackgroundV34?.();
  } catch (e) { s.textContent = e.message || 'Error al guardar.'; s.className = 'status bad'; } finally { progress.finish(); }
}
function downloadQuoteJson() {
  const p = quotePayload(), b = new Blob([JSON.stringify(p, null, 2)], { type: 'application/json' }), u = URL.createObjectURL(b), a = document.createElement('a');
  a.href = u; a.download = 'Flotilla_' + (p.vehicle.placa || 'vehiculo') + '.json'; a.click(); URL.revokeObjectURL(u);
}

function projectionWindow() {
  const now = crTodayUTC(), mode = $('projectionRange').value;
  let start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), end;
  if (mode === 'quarter') end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 3, 0));
  else if (mode === 'semester') end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 6, 0));
  else if (mode === 'year') end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 12, 0));
  else {
    start = parseDate($('projectionStart').value) || new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    end = parseDate($('projectionEnd').value) || new Date(Date.UTC(now.getUTCFullYear() + 1, now.getUTCMonth(), 0));
  }
  return { start, end };
}
function tuesdaysInMonth(y, m) {
  const out = [], last = monthEndDay(y, m);
  for (let day = 1; day <= last; day++) {
    const d = new Date(Date.UTC(y, m, day)); if (d.getUTCDay() === 2) out.push(d);
  }
  return out;
}
function projectMonth(y, m, extraCars = 0, extraWeekly = 80000) {
  const start = new Date(Date.UTC(y, m, 1)), end = new Date(Date.UTC(y, m + 1, 0));
  const events = allScheduledEventsBetween(start, end);
  const income = events.reduce((s, e) => s + e.amount, 0);
  const iva = events.reduce((s, e) => s + e.iva, 0);
  const insurance = events.reduce((s, e) => s + e.insurance, 0);
  let fixed = 0;
  const tuesdays = tuesdaysInMonth(y, m);
  tuesdays.forEach(t => {
    const iso = isoDate(t);
    expenseConfig.filter(e => e.type === 'weekly' && dateInRange(iso, e.from, e.to)).forEach(e => {
      if ((e.id === 'casa' || e.name === 'Cuentas casa') && isFifthTuesday(t)) return;
      fixed += e.sourceVehicleId
        ? installmentReserveForTuesday(e.amount, e.installments, e.from, t)
        : e.amount;
    });
  });
  const expenses = fixed + iva + insurance;
  const net = income - expenses;
  const extraPayments = tuesdays.length * extraCars;
  const extraIncome = extraPayments * extraWeekly;
  const extraNet = extraIncome - extraIncome * IVA_RATE - extraPayments * WEEKLY_INSURANCE;
  return { income, expenses, net, scenarioNet: net + extraNet, extraNet, tuesdays: tuesdays.length };
}
function calcProjection() {
  const { start, end } = projectionWindow();
  const extra = +$('extraCars').value || 0, extraWeekly = +$('extraCarWeekly').value || 80000;
  $('customStartWrap').style.display = $('projectionRange').value === 'custom' ? 'block' : 'none';
  $('customEndWrap').style.display = $('projectionRange').value === 'custom' ? 'block' : 'none';
  const vals = [];
  let cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  while (cursor <= end) {
    const key = monthKey(cursor), x = projectMonth(cursor.getUTCFullYear(), cursor.getUTCMonth(), extra, extraWeekly);
    vals.push([key, x]); cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
  }
  const income = vals.reduce((s, [, x]) => s + x.income, 0), expenses = vals.reduce((s, [, x]) => s + x.expenses, 0), net = vals.reduce((s, [, x]) => s + x.net, 0), extraImpact = vals.reduce((s, [, x]) => s + x.extraNet, 0);
  $('projIncome').textContent = money(income); $('projExpenses').textContent = money(expenses); $('projNet').textContent = money(net); $('projExtra').textContent = money(extraImpact);
  $('projectionBody').innerHTML = vals.map(([k, x]) => `<tr><td>${k}</td><td>${money(x.income)}</td><td>${money(x.expenses)}</td><td>${money(x.net)}</td><td>${money(x.scenarioNet)}</td></tr>`).join('');
  const max = Math.max(1, ...vals.map(([, x]) => Math.abs(x.scenarioNet)));
  $('projectionBars').innerHTML = vals.map(([k, x]) => `<div class="barRow"><div>${k}</div><div class="barTrack"><div class="barFill" style="width:${Math.max(2, Math.abs(x.scenarioNet) / max * 100)}%"></div></div><div>${money(x.scenarioNet)}</div></div>`).join('');
  const impacts = [1, 2, 3].map(n => vals.reduce((s, [k]) => {
    const [yy, mm] = k.split('-').map(Number); return s + projectMonth(yy, mm - 1, n, extraWeekly).extraNet;
  }, 0));
  $('scenarioSummary').innerHTML = `<div class="note"><b>Neto base:</b> ${money(net)}<br><br><b>+1 carro:</b> ${money(net + impacts[0])}<br><b>+2 carros:</b> ${money(net + impacts[1])}<br><b>+3 carros:</b> ${money(net + impacts[2])}<br><br><span style="color:#667085">Simulación sobre la programación vigente cargada en Google Sheets.</span></div>`;
}
function monthProjectionSummary() {
  const d = weekDate(); return projectMonth(d.getUTCFullYear(), d.getUTCMonth(), 0, 0);
}
function renderSummary() {
  if (isCollectionsRole()) return;
  const rows = rowsForCurrentWeek(), expected = rows.reduce((s, r) => s + r.amount, 0), received = receivedCashForWeek(weekDate()), lateRows = getLateRows(), late = lateRows.reduce((s, r) => s + r.missing, 0);
  $('sumWeekExpected').textContent = money(expected); $('sumWeekReceived').textContent = money(received); $('sumLate').textContent = money(late);
  const wd = weekDate(), weekStart = new Date(wd), weekEnd = new Date(wd); weekStart.setUTCDate(wd.getUTCDate() - 1); weekEnd.setUTCDate(wd.getUTCDate() + 5);
  const fmtLong = new Intl.DateTimeFormat('es-CR', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' });
  $('sumWeekLabel').textContent = 'Semana de cobro · martes ' + fmtLong.format(wd); $('sumWeekPeriod').textContent = 'Periodo mostrado: ' + fmtLong.format(weekStart) + ' al ' + fmtLong.format(weekEnd);
  $('sumWeekRows').innerHTML = rows.length ? rows.map(r => `<div class="summaryRow"><span>${r.vehicle}</span><span>${r.received >= r.amount ? '🟢' : '🟡'} ${money(r.received)} / ${money(r.amount)}</span></div>`).join('') : '<div class="placeholder">No hay pagos programados.</div>';
  $('sumLateRows').innerHTML = lateRows.length ? lateRows.map(r => `<div class="lateItem"><div><b>${r.vehicle} · ${money(r.missing)}</b><div class="lateMeta">${r.weeksLate} semana${r.weeksLate === 1 ? '' : 's'} de atraso · ${fmtShort(r.date)}</div></div></div>`).join('') : '<div class="placeholder">No hay atrasos pendientes.</div>';
  const p = monthProjectionSummary();
  $('sumMonthIncome').textContent = money(p.income); $('sumMonthExpenses').textContent = money(p.expenses); $('sumMonthNet').textContent = money(p.net); $('sumMonthNet2').textContent = money(p.net); $('sumTuesdays').textContent = p.tuesdays;
  const pct = p.income ? Math.max(2, Math.min(100, Math.abs(p.net) / p.income * 100)) : 0;
  $('sumMonthBar').innerHTML = `<div class="barRow"><div>Neto</div><div class="barTrack"><div class="barFill" style="width:${pct}%"></div></div><div>${money(p.net)}</div></div>`;
  $('sumQuickText').textContent = `Este mes tiene ${p.tuesdays} martes. Proyectás ${money(p.income)} de ingresos y ${money(p.net)} netos después de gastos.`;
}

function goToView(id) {
  if (isCollectionsRole() && !collectionViews.has(id)) id='semana';
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active')); $(id).classList.add('active');
  document.querySelectorAll('.navbtn').forEach(x => x.className = 'light navbtn');
  const b = [...document.querySelectorAll('.navbtn')].find(x => x.dataset.v === id); if (b) b.className = 'dark navbtn';
}
function applyTheme(t) {
  document.body.classList.toggle('dark', t === 'dark'); $('themeToggle').textContent = t === 'dark' ? '☀️ Modo claro' : '🌙 Modo oscuro'; flotillaPreferences().setItem('flotilla_theme', t);
}
function renderAll() {
  renderWeek();
  if (isCollectionsRole()) return;
  renderExpenseConfig(); renderVehicles(); calcProjection(); renderSummary();
}

function authMsg(text, ok = false) {
  const el = $('loginMessage'); el.textContent = text || ''; el.style.color = ok ? '#93dfb2' : '#f0b7b7';
}
function unlockApp() {
  if (isCollectionsPortal() && isCollectionsRole()) sessionStorage.removeItem(COLLECTIONS_LOGOUT_KEY);
  document.body.classList.toggle('collections-only',isCollectionsRole());
  const scope=$('scopeSelector')?.value || 'PERSONAL';
  if (isCollectionsRole()) {
    if (typeof applyScopeV4 === 'function') applyScopeV4(scope);
    else goToView('semana');
  }
  document.body.classList.remove('auth-locked');
  $('authGate').classList.add('hidden');
  $('appShell').style.display = '';
  renderAll();
}
function lockApp() {
  sessionStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(SESSION_SNAPSHOT_KEY);
  stopGlobalFundingPoller();
  if ($('collectionsAccessDialog')?.open) $('collectionsAccessDialog').close();
  if ($('collectionsGeneratedKey')) $('collectionsGeneratedKey').value='';
  for (const id of ['vehicleQuotaDialog','dannyQuotaDialog']) if ($(id)?.open) $(id).close();
  document.body.classList.add('auth-locked');
  $('authGate').classList.remove('hidden');
}
async function closeFlotillaSession() {
  const button = $('logoutButton');
  if (button.disabled) return;
  const sessionToken = sessionStorage.getItem(SESSION_KEY);
  if (isCollectionsPortal()) sessionStorage.setItem(COLLECTIONS_LOGOUT_KEY, '1');
  lockApp();
  setTokenRequired(false);
  authMsg('Cerrando sesión…', true);
  if (!sessionToken) return;
  button.disabled = true;
  $('loginButton').disabled = true;
  try {
    const result = await backend('logout', {sessionToken});
    if (!result.ok) throw new Error('No se confirmó el cierre remoto.');
    authMsg('Sesión cerrada.', true);
  } catch (_) {
    authMsg('Sesión cerrada en este navegador. El acceso en el servidor vence automáticamente.');
  } finally {
    button.disabled = false;
    $('loginButton').disabled = false;
  }
}
async function validateExistingSession() {
  const token = sessionStorage.getItem(SESSION_KEY); if (!token) return false;
  try {
    const r = await backend('validateSession', { sessionToken: token });
    if (r.ok) { await loadProductionData(); unlockApp(); return true; }
  } catch (e) {}
  sessionStorage.removeItem(SESSION_KEY); return false;
}
function setTokenRequired(required, message) {
  required = required && $('loginMode')?.value !== 'collections';
  $('tokenFields').style.display = required ? 'block' : 'none'; $('requestTokenButton').style.display = required ? 'block' : 'none';
  if (message) authMsg(message); if (required) $('loginToken').focus();
}
async function requestSecurityToken() {
  authMsg('Enviando token…', true);
  try { const r = await backend('requestToken', {}); authMsg(r.ok ? 'Token enviado al correo autorizado.' : (r.message || 'No se pudo enviar el token.'), r.ok); }
  catch (e) { authMsg('No se pudo contactar el backend.'); }
}
async function submitLogin() {
  if ($('loginButton').disabled) return;
  const login = loginPayload();
  if (!login) return;
  $('loginButton').disabled = true; authMsg('Validando…', true);
  try {
    const r = await backend(login.action, login.payload);
    if (r.ok && r.sessionToken) {
      sessionStorage.setItem(SESSION_KEY, r.sessionToken); $('loginPin').value = ''; $('loginToken').value = '';
      await loadProductionData(); unlockApp(); return;
    }
    if (r.tokenRequired) { setTokenRequired(true, r.message || 'Se requiere PIN + token.'); if (r.tokenSent) authMsg('PIN incorrecto dos veces. Te envié un token al correo autorizado.'); }
    else authMsg(r.message || 'PIN incorrecto.');
  } catch (e) { authMsg('No se pudo contactar el backend.'); }
  finally { $('loginButton').disabled = false; }
}

function bindAuthUI() {
  const mode = $('loginMode');
  if (mode && !mode.dataset.authBound) {
    mode.dataset.authBound='1';
    mode.addEventListener('change',()=>{
      const collections=mode.value==='collections';
      $('pinOnlyFields').hidden=collections;
      $('collectionsLoginFields').hidden=!collections;
      $('loginPin').value='';
      $('loginToken').value='';
      $('loginPassword').value='';
      setTokenRequired(false);
      authMsg('');
    });
    for (const id of ['loginUsername','loginPassword']) $(id).addEventListener('keydown',event=>{
      if (event.key==='Enter') submitLogin();
    });
  }
  const logoutButton = $('logoutButton');
  if (logoutButton) logoutButton.onclick = closeFlotillaSession;
  const button = $('loginButton');
  if (button && !button.dataset.authBound) {
    button.dataset.authBound = '1';
    button.addEventListener('click', () => submitLogin());
  }
  const requestButton = $('requestTokenButton');
  if (requestButton && !requestButton.dataset.authBound) {
    requestButton.dataset.authBound = '1';
    requestButton.addEventListener('click', () => requestSecurityToken());
  }
  const pin = $('loginPin');
  if (pin && !pin.dataset.authBound) {
    pin.dataset.authBound = '1';
    pin.addEventListener('keydown', e => { if (e.key === 'Enter') submitLogin(); });
  }
  const token = $('loginToken');
  if (token && !token.dataset.authBound) {
    token.dataset.authBound = '1';
    token.addEventListener('keydown', e => { if (e.key === 'Enter') submitLogin(); });
  }
}

async function startFlotillaSession() {
  if (!isCollectionsPortal()) return validateExistingSession();

  const button = $('loginButton');
  if (sessionStorage.getItem(COLLECTIONS_LOGOUT_KEY)) {
    button.hidden = false;
    authMsg('Sesión cerrada.', true);
    return;
  }

  button.hidden = true;
  authMsg('Comprobando tu cuenta de Google…', true);
  try {
    const restored = await validateExistingSession();
    if (!restored && !sessionStorage.getItem(SESSION_KEY)) await submitLogin();
  } finally {
    button.hidden = false;
  }
}

function init() {
  $('saveProgress')?.addEventListener('cancel', event => event.preventDefault());
  // Auth first: even if another optional UI initializer fails, login stays usable.
  bindAuthUI();
  document.querySelectorAll('.navbtn').forEach(b => b.addEventListener('click', () => goToView(b.dataset.v)));
  $('prevWeek').onclick = () => { weekOffset--; renderWeek(); renderVehicles(); };
  $('nextWeek').onclick = () => { weekOffset++; renderWeek(); renderVehicles(); };
  $('autoAllocate').onclick = distributeCurrentWeek;
  $('lateAllocationMode').onchange = () => { $('manualLateArea').style.display = $('lateAllocationMode').value === 'manual' ? 'block' : 'none'; };
  $('cancelLatePayment').onclick = closeLateModal; $('confirmLatePayment').onclick = confirmLatePayment;
  $('closeVehicleModal').onclick = () => $('vehicleModal').classList.remove('show');
  $('addExpense').onclick = () => alert('Las cuentas se administran desde la pestaña Cuentas del archivo Base de datos flotilla.');

  $('recalc').onclick = recalcQuote; $('toggle').onclick = () => { $('planBox').style.display = $('planBox').style.display === 'none' ? 'block' : 'none'; };
  $('save').onclick = saveVehicle; $('json').onclick = downloadQuoteJson;
  document.querySelectorAll('.scen').forEach(b => b.onclick = () => { months = +b.dataset.m; document.querySelectorAll('.scen').forEach(x => x.classList.remove('active')); b.classList.add('active'); recalcQuote(); });
  ['marca','modelo','placa','anio','km','valor','prima','cuota','firma'].forEach(id => $(id).addEventListener('change', recalcQuote));

  ['projectionRange','projectionStart','projectionEnd','extraCars','extraCarWeekly'].forEach(id => $(id).addEventListener('change', () => { calcProjection(); renderSummary(); }));
  $('themeToggle').onclick = () => applyTheme(document.body.classList.contains('dark') ? 'light' : 'dark');
  applyTheme(flotillaPreferences().getItem('flotilla_theme') || 'light');

  $('firma').value = isoDate(crTodayUTC()); recalcQuote();
  void startFlotillaSession();
}

window.markWeekRowPaid = markWeekRowPaid;
window.unmarkPaid = unmarkPaid;
window.openLatePayment = openLatePayment;
window.openVehicle = openVehicle;
window.goToView = goToView;

document.addEventListener('DOMContentLoaded', () => {
  bindAuthUI();
  try {
    init();
  } catch (error) {
    console.error('UI init error', error);
    authMsg('La interfaz cargó parcialmente. Podés intentar iniciar sesión mientras se revisa la inicialización.');
  }
});
