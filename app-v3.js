'use strict';

/* Base de Datos Flotilla · V3.0
   Extensión de producción: abonos parciales, configuración operativa,
   Uber/Plan de pagos, OCR opcional y comprobantes PNG.
*/
let uberWeeksV3 = [];
let planDashboardV3 = [];
let selectedPaymentV3 = null;
let reversedMovements = [];
let backendCapabilities = {};
let planDashboardLoadedV3 = false;
let planDashboardRequestV3 = null;
let planDashboardErrorV3 = '';

const loadProductionDataV22 = loadProductionData;

function openPaymentRowsV3(vehicleId) {
  const v = contractVehicles.find(x => x.id === vehicleId);
  if (!v) return [];
  const tuesday=weekDate(), start=new Date(tuesday), end=new Date(tuesday);
  start.setUTCDate(start.getUTCDate()-1);
  end.setUTCDate(end.getUTCDate()+5);
  const current=v.entity==='PERSONAL' ? rowsForCurrentWeek().filter(r => r.vehicleId === vehicleId) :
    scheduledEventsForVehicle(v,start,end).map(event=>({...event,...effectivePaymentState(event),key:paymentKey(v.id,event.date)}));
  const late = getLateRows().filter(r => r.vehicleId === vehicleId);
  const map = new Map();
  [...late, ...current].forEach(r => map.set(r.key, r));

  // El plan público puede conocer atrasos anteriores al inicio de esta app.
  // Se incorporan como cuotas abiertas sin inventar pagos internos.
  const dash = dashboardCardV3(vehicleId);
  if (v && dash && Array.isArray(dash.legacyPending)) {
    dash.legacyPending.forEach(p => {
      const date = normalizeSheetDate(p.date); if (!date) return;
      const key = paymentKey(vehicleId, date), st = getPaymentState(vehicleId, date), amount = Number(p.quota ?? v.weekly ?? 0);
      if (map.has(key)) return;
      map.set(key, {
        planId:key, vehicleId, vehicle:v.name, date, visualDate:date, amount,
        received:Number(st.received || 0), realDate:st.realDate || '', status:st.status || 'Pendiente',
        pagoId:st.pagoId || '', key, source:'legacy', legacyWeek:Number(p.week || 0)
      });
    });
  }
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}
function paymentStatusV3(row) {
  const exactPending = row.historicalApplied ? 0 : Math.max(0, Number(row.amount || 0) - Number(row.received || 0));
  const pending = exactPending <= .5 ? 0 : exactPending; // Uber: diferencia menor a medio colón.
  return { pending, paid: pending <= .01, partial: Number(row.received || 0) > 0 && pending > .01 };
}
function duePendingWeekV3(row, today = isoDate(crTodayUTC())) {
  return row.date < today && paymentStatusV3(row).pending > .01;
}

// Une atrasos históricos del Plan de pagos con los atrasos nacidos en esta app.
const getLateRowsV22 = getLateRows;
getLateRows = function () {
  const base = getLateRowsV22();
  const map = new Map(base.map(r => [r.key, r]));
  const cutoff = weekDate();
  planDashboardV3.forEach(card => {
    const v = contractVehicles.find(x => x.id === card.vehicleId);
    if (!v || v.entity !== 'PERSONAL' || !Array.isArray(card.legacyPending)) return;
    card.legacyPending.forEach(p => {
      const date = normalizeSheetDate(p.date);
      if (!date) return;
      const scheduledWeek = operationalTuesday(parseDate(date));
      if (scheduledWeek >= cutoff) return;
      const key = paymentKey(v.id, date), st = getPaymentState(v.id, date);
      if (map.has(key)) return;
      const amount = Number(p.quota ?? v.weekly ?? 0), missing = Math.max(0, amount - Number(st.received || 0));
      if (missing <= .5) return;
      const weeksLate = (cutoff - scheduledWeek) / 604800000;
      map.set(key, {
        planId:key, vehicleId:v.id, vehicle:v.name, date, amount, iva:amount * IVA_RATE, insurance:WEEKLY_INSURANCE,
        received:Number(st.received || 0), realDate:st.realDate || '', status:st.status || 'Pendiente', pagoId:st.pagoId || '',
        missing, weeksLate, key, source:'legacy'
      });
    });
  });
  return [...map.values()].sort((a,b) => a.date.localeCompare(b.date));
};

// Finalizado/cancelado deja de generar obligaciones nuevas, pero conserva historial.
allScheduledEventsBetween = function(start, end) {
  return contractVehicles
    .filter(v => v.entity === 'PERSONAL')
    .filter(v => !['FINALIZADO','CANCELADO'].includes(v.operationStatus || 'ACTIVO'))
    .flatMap(v => scheduledEventsForVehicle(v, start, end))
    .sort((a,b) => a.date.localeCompare(b.date));
};

const renderWeekV22 = renderWeek;
renderWeek = function () {
  renderWeekV22();
  const rows = rowsForCurrentWeek();
  $('weeklyIncomeBody').innerHTML = rows.length ? rows.map(r => {
    const s = paymentStatusV3(r);
    const label = r.amount === 0 ? 'Sin cobro' : r.historicalApplied ? 'Aplicado' : s.paid ? 'Pagado' : s.partial ? 'Parcial' : 'Pendiente';
    return `<tr>
      <td><span class="statuspill ${s.paid ? 'ok' : s.partial ? 'partial' : 'pending'}">${label}</span></td>
      <td>${escapeHtmlV3(r.vehicle)}${r.merged ? ' <span class="statuspill pending">fecha especial</span>' : ''}</td>
      <td>${fmtShort(r.date)}${r.week ? '<br><span class="miniNote">Semana '+r.week+'</span>' : ''}</td><td>${money(r.amount)}</td><td>${money(r.received)}</td><td><b>${money(s.pending)}</b></td><td>${fmtShort(r.realDate)}</td>
      <td><div class="rowActions"><button class="dark miniBtn" ${r.historicalApplied ? 'disabled' : ''} onclick="openPaymentV3('${encodeURIComponent(r.key)}')">${r.historicalApplied ? 'Aplicado en plan' : s.paid ? 'Ver pagos' : 'Abonar'}</button>${quotaEditButtonV5(r)}${undoLastPaymentButtonV5(r)}${canOpenUberV3(r.vehicleId) ? `<button class="light miniBtn" onclick="openUberFromWeekV3('${r.vehicleId}')">Ver Uber</button>` : ''}</div></td>
    </tr>`;
  }).join('') : '<tr><td colspan="8">No hay pagos programados para esta semana.</td></tr>';

  const lateRows = getLateRows();
  $('lateList').innerHTML = lateRows.length ? lateRows.map(r => {
    const received = Number(r.received || 0);
    return `<div class="lateItem">
      <div><b>${escapeHtmlV3(r.vehicle)} · pendiente ${money(r.missing)}</b><div class="lateMeta">Debía pagar ${fmtShort(r.date)} · recibido ${money(received)} · ${r.weeksLate} semana${r.weeksLate === 1 ? '' : 's'} de atraso</div></div>
      <div class="rowActions"><button class="dark" onclick="openPaymentV3('${encodeURIComponent(r.key)}')">Abonar</button>${quotaEditButtonV5(r)}</div>
    </div>`;
  }).join('') : planDashboardLoadedV3 ? '<div class="placeholder">No hay ingresos atrasados.</div>' : '';
  if (!planDashboardLoadedV3) $('lateList').insertAdjacentHTML('afterbegin',
    `<div class="note">${escapeHtmlV3(planDashboardErrorV3 || 'Actualizando pagos pendientes…')}</div>`);
};

function findPaymentRowV3(key) {
  const parts=String(key||'').split('|'), vehicleId=parts[0]||'';
  return openPaymentRowsV3(vehicleId).find(r => r.key === key) || [...getLateRows(), ...rowsForCurrentWeek()].find(r => r.key === key) || null;
}
function openPaymentV3(encodedKey) {
  const key = decodeURIComponent(encodedKey);
  const row = findPaymentRowV3(key);
  if (!row) return alert('No encontré esa cuota. Recargá la semana e intentá nuevamente.');
  selectedPaymentV3 = row;
  const s = paymentStatusV3(row);
  $('savePaymentButton').disabled = s.paid;
  $('paymentModalTitle').textContent = row.vehicle;
  $('paymentModalInfo').innerHTML = `<b>Cuota:</b> ${money(row.amount)} · <b>Recibido:</b> ${money(row.received)} · <b>Pendiente:</b> ${money(s.pending)}<br><span class="miniNote">Semana ${fmtShort(row.date)}</span>`;
  $('paymentAmount').value = s.pending > .5 ? Math.ceil(s.pending) : 0;
  $('paymentNote').value = '';
  $('paymentHistory').innerHTML = paymentHistoryHtmlV3(row.key);
  $('paymentModal').classList.add('show');
  setTimeout(() => $('paymentAmount').focus(), 50);
}

let activeQuotaEditV5 = null;

function quotaEditButtonV5(row) {
  if (!backendCapabilities.editVehicleQuota || row.historicalApplied || row.deferred) return '';
  const vehicle = contractVehicles.find(v=>v.id===row.vehicleId);
  if (!vehicle || !(vehicle.weekly>0)) return '';
  const key = escapeHtmlV3(encodeURIComponent(row.key).replace(/'/g,'%27'));
  return '<button class="light miniBtn" type="button" onclick="openVehicleQuotaV5(\''+key+'\')">Editar cuota</button>';
}

async function openVehicleQuotaV5(encodedKey, preferDays=false) {
  const [vehicleId, date]=decodeURIComponent(encodedKey).split('|');
  const dialog=$('vehicleQuotaDialog'), message=$('vehicleQuotaMessage'), info=$('vehicleQuotaInfo');
  const fields=$('vehicleQuotaFields');
  $('vehicleQuotaTitle').textContent='Editar cuota';
  info.textContent='';
  message.textContent='Cargando el plan de pagos…';
  fields.hidden=true;
  $('vehicleQuotaSave').disabled=true;
  const request={vehicleId,fechaProgramada:date,sessionToken:sessionStorage.getItem(SESSION_KEY)};
  activeQuotaEditV5=null;
  if (!dialog.open) dialog.showModal();
  try {
    const plan=await backend('getQuotaEdit',request);
    if (!dialog.open) return;
    if (!plan.ok) throw new Error(plan.message||'No se pudo consultar el plan.');
    if (plan.paidExternally) throw new Error('Esta cuota ya figura pagada en el plan.');
    activeQuotaEditV5={request,plan};
    $('vehicleQuotaTitle').textContent='Editar cuota · '+plan.vehicle;
    info.textContent=fmtShort(plan.date)+' · Original '+money(plan.base)+' · Vigente '+money(plan.current)+' · Recibido '+money(plan.received);
    $('vehicleQuotaMode').value=preferDays?'days':'amount';
    $('vehicleQuotaAmount').value=plan.current;
    $('vehicleQuotaAmount').min=plan.minimumAmount??plan.received;
    $('vehicleQuotaAmount').max=plan.base;
    $('vehicleQuotaDays').value=plan.workedDays??'';
    message.textContent='';
    fields.hidden=false;
    previewVehicleQuotaV5();
    $(preferDays?'vehicleQuotaDays':'vehicleQuotaAmount').select();
  } catch (error) {
    message.textContent=error.message;
  }
}

function vehicleQuotaInputV5() {
  const plan=activeQuotaEditV5?.plan;
  if (!plan) return null;
  const days=$('vehicleQuotaDays').valueAsNumber, amount=$('vehicleQuotaAmount').valueAsNumber;
  if ($('vehicleQuotaMode').value==='days') {
    if (!Number.isInteger(days)||days<0||days>7) return null;
    const cents=Math.round(plan.base*100);
    return {days,amount:Math.min(cents,Math.ceil(cents*days/(7*50000))*50000)/100};
  }
  return Number.isFinite(amount) && amount>=0 && amount<=plan.base ? {amount} : null;
}

function previewVehicleQuotaV5() {
  const plan=activeQuotaEditV5?.plan, input=vehicleQuotaInputV5();
  const days=$('vehicleQuotaMode').value==='days';
  $('vehicleQuotaByDays').hidden=!days;
  $('vehicleQuotaByAmount').hidden=days;
  $('vehicleQuotaDays').disabled=!days;
  $('vehicleQuotaAmount').disabled=days;
  const preview=$('vehicleQuotaPreview');
  const minimum=plan?.minimumAmount??plan?.received;
  const valid=input && input.amount>=minimum && input.amount!==plan.current;
  $('vehicleQuotaSave').disabled=!valid;
  if (!input) {
    preview.textContent=days?'Ingresá de 0 a 7 días.':'Ingresá un monto válido para la cuota.';
    return;
  }
  if (input.amount<minimum) {
    preview.textContent='La cuota debe cubrir los '+money(minimum)+' ya aplicados en otros abonos.';
    return;
  }
  const deferred=Math.round((plan.deferred+plan.current-input.amount)*100);
  const parts=deferred>0?Math.ceil(deferred/Math.round(plan.cap*100)):0;
  const release=plan.adjustableUberPaymentId && input.amount<plan.received
    ? ' · '+money(plan.received-input.amount)+' de Uber quedarán sin aplicar.' : '';
  preview.textContent='Cuota '+money(input.amount)+(parts ? ' · '+money(deferred/100)+' diferidos en '+parts+' '+(parts===1?'cuota':'cuotas')+' después del '+fmtShort(plan.lastDate) : ' · Sin saldo diferido.')+release;
}

async function saveVehicleQuotaV5(event) {
  event.preventDefault();
  const input=vehicleQuotaInputV5(), selection=activeQuotaEditV5;
  if (!input || !selection || $('vehicleQuotaSave').disabled) return;
  const {plan}=selection;
  const adjustable=plan.adjustableUberPaymentId && input.amount<plan.received;
  if (adjustable && !confirm('¿Ajustar la cuota a '+money(input.amount)+'? Se liberarán '+money(plan.received-input.amount)+
    ' del pago aplicado por Uber y quedarán sin aplicar. La diferencia de la cuota se pasará al final del plan.')) return;
  const controls=['vehicleQuotaSave','vehicleQuotaClose','vehicleQuotaMode','vehicleQuotaAmount','vehicleQuotaDays'].map($);
  controls.forEach(control=>control.disabled=true);
  const dialog=$('vehicleQuotaDialog'), message=$('vehicleQuotaMessage');
  const keepOpen=event=>event.preventDefault();
  dialog.addEventListener('cancel',keepOpen);
  message.textContent='Guardando el plan de pagos…';
  const progress = startSaveProgress('Guardando el plan de pagos');
  try {
    const result=await backend('editVehicleQuota',{...selection.request,cuotaAnterior:plan.current,
      reajustarPagoUberId:adjustable?plan.adjustableUberPaymentId:undefined,
      ...(input.days===undefined?{montoCuota:input.amount}:{diasTrabajados:input.days})});
    if (!result.ok) throw new Error(result.detail||result.message||'No se pudo guardar la cuota.');
    closePaymentV3();
    const extra=result.tailCount
      ? ' Diferido '+money(result.deferred)+' desde el '+fmtShort(result.dueDate)+(result.tailCount>1?' hasta el '+fmtShort(result.lastDueDate):'')+'.' : '';
    const release=result.uberReleased>0?' '+money(result.uberReleased)+' de Uber quedaron sin aplicar.':'';
    const globalWarning=result.globalAdjustment?.ok===false?' Quedó pendiente revisar el archivo global.':'';
    progress.step();
    try {
      await loadProductionData();
      renderAll();
      if ($('uber')?.classList.contains('active')) await loadPlanDashboardV3(true);
      else window.refreshPlanInBackgroundV34?.();
    } catch (_) {
      message.textContent='Cuota guardada.'+extra+release+globalWarning+' Recargá Flotilla para ver el cambio.';
      return;
    }
    dialog.close();
    progress.finish();
    alert('Cuota actualizada a '+money(result.amount)+'.'+extra+release+globalWarning);
  } catch (error) {
    message.textContent=error.message;
  } finally {
    progress.finish();
    dialog.removeEventListener('cancel',keepOpen);
    controls.forEach(control=>control.disabled=false);
    previewVehicleQuotaV5();
  }
}
window.openVehicleQuotaV5=openVehicleQuotaV5;

function paymentHistoryHtmlV3(key) {
  const st = paymentState[key];
  const movements = [...(st?.movements || []), ...reversedMovements.filter(m => m.key === key)];
  if (!movements.length) return '<div class="placeholder smallPlaceholder">Todavía no hay abonos.</div>';
  return `<div class="movementList">${movements.map(m => `<div class="movementRow"><span>${fmtShort(m.reversed ? m.createdAt : m.date)} · ${escapeHtmlV3(m.origin || 'MANUAL')}</span><b>${money(m.amount)}</b>${movementActionsV5(m, true)}</div>`).join('')}</div>`;
}
function closePaymentV3() { $('paymentModal').classList.remove('show'); selectedPaymentV3 = null; }
async function savePaymentV3() {
  if (!selectedPaymentV3) return;
  const row = selectedPaymentV3, amount = Number($('paymentAmount').value || 0), st = getPaymentState(row.vehicleId, row.date), pending = Math.max(0, row.amount - st.received);
  const entity = contractVehicles.find(v => v.id === row.vehicleId)?.entity || 'PERSONAL';
  const paymentIsPersonal = entity === 'PERSONAL';
  if (!(amount > 0)) return alert('Ingresá un monto mayor a ₡0.');
  if (pending <= .5) return alert('Esta cuota ya está completamente pagada (redondeada al colón).');
  // Permitir redondear hacia arriba a colones. El backend aplica solo el saldo real.
  if (amount > Math.ceil(pending) + .01) return alert(`El máximo que falta de esta cuota es ${money(Math.ceil(pending))}. Si existe dinero adicional, registralo en la siguiente semana correspondiente.`);
  row.pendingPaymentId ||= crypto.randomUUID();
  $('savePaymentButton').disabled = true;
  const realDate = isoDate(crTodayUTC());
  const fundingWeek = paymentDistributionForMovement(row.date, realDate, entity);
  const fundingTuesday = fundingWeek.week ? parseDate(fundingWeek.week) : operationalTuesday();
  const authorizePersonalFunding = paymentIsPersonal && !isCollectionsRole();
  const beforeCentral = authorizePersonalFunding ? centralFundingSnapshot(fundingTuesday) : null;
  const progress = startSaveProgress('Registrando el abono');
  try {
    const after = st.received + amount;
    const payment = {
      sessionToken: sessionStorage.getItem(SESSION_KEY), pagoId: row.pendingPaymentId, planId: row.planId || row.key, vehicleId: row.vehicleId,
      fechaProgramada: row.date, fechaReal: realDate, montoEsperado: row.amount, montoRecibido: amount,
      estado: after >= row.amount - .5 ? 'PAGADO' : 'PARCIAL', nota: $('paymentNote').value.trim(), origen: 'MANUAL'
    };
    const res = await submitPaymentV5(payment, entity);
    if (!res.ok) throw new Error(res.message || 'No se pudo registrar el abono');
    closePaymentV3();
    let distribution = res.globalDistribution;
    if (res.recovered && !isCollectionsRole()) {
      progress.step('Confirmando la distribución en el archivo global…');
      distribution = await confirmManagedDistributionV5(payment.sessionToken, entity);
    }
    progress.step();
    try {
      if (!res.recovered) await loadProductionData();
      renderAll();
      window.refreshPlanInBackgroundV34?.();
    } catch (_) {
      progress.finish();
      reportManagedPaymentSyncV5(distribution);
      alert('El abono quedó guardado. Recargá para ver la cuota actualizada.');
      return;
    }
    progress.finish();
    reportManagedPaymentSyncV5(distribution);
    if (authorizePersonalFunding) await offerCentralFunding(beforeCentral, fundingTuesday);
  } catch (e) {
    progress.finish();
    alert(e.message || 'Error registrando el abono');
  } finally {
    progress.finish();
    $('savePaymentButton').disabled = false;
  }
}
async function submitPaymentV5(payment, entity) {
  try {
    return await backend('markPayment', payment);
  } catch (error) {
    const responseLost = /^HTTP_50[234]$/.test(error.message) ||
      ['TimeoutError', 'AbortError', 'TypeError', 'SyntaxError'].includes(error.name);
    if (!responseLost || !['CATA', 'NEGOCIO'].includes(entity)) throw error;
  }

  let snapshot;
  try {
    snapshot = await loadProductionData();
  } catch (error) {
    if (error.authRequired) throw error;
  }
  const saved = snapshot?.payments?.some(row =>
    String(row.PagoID) === payment.pagoId && String(row.VehicleID) === payment.vehicleId &&
    normalizeSheetDate(row.FechaProgramada) === payment.fechaProgramada);
  if (saved) return {ok:true, recovered:true};

  throw new Error('Se agotó el tiempo de respuesta y no pude confirmar el abono. Podés volver a pulsar Guardar en este mismo formulario: se usará la misma referencia.');
}

async function confirmManagedDistributionV5(sessionToken, entity) {
  const pending = {ok:false, pending:true, entity, message:'Abono guardado en Flotilla. Verificando la distribución en el archivo global…'};
  if (typeof showManagedGlobalResultV5 === 'function') showManagedGlobalResultV5(pending);
  try {
    return await backend('syncManagedGlobal', {sessionToken, entidad:entity});
  } catch (_) {
    return {ok:false, entity, message:'La confirmación del archivo global quedó pendiente.'};
  }
}

function reportManagedPaymentSyncV5(result) {
  if (!result) return;
  if (typeof showManagedGlobalResultV5 === 'function') showManagedGlobalResultV5(result);
  if (!result.ok) alert(['Movimiento guardado en Flotilla.', result.message, result.detail].filter(Boolean).join('\n'));
}
function undoLastPaymentButtonV5(row) {
  const last=paymentState[row.key]?.movements?.at(-1);
  if (!(row.received>0)) return '';
  if (isCollectionsRole() && (!last || (String(last.origin).toUpperCase()==='UBER' &&
      !(backendCapabilities.reverseUberWeek && latestUberRunForMovementV5(last))))) return '';
  const key=escapeHtmlV3(encodeURIComponent(row.key).replace(/'/g,'%27'));
  return '<button class="light miniBtn" type="button" onclick="removeLastPaymentV3(\''+key+'\')">Deshacer último</button>';
}

async function removeLastPaymentV3(encodedKey) {
  const st=paymentState[decodeURIComponent(encodedKey)];
  const last = st?.movements?.at(-1);
  if (last) return reverseMovement(last.pagoId);
}

function isUberV3(vehicleId) {
  const v = contractVehicles.find(x => x.id === vehicleId);
  return !!v && v.paymentType === 'UBER';
}

function canOpenUberV3(vehicleId) {
  const vehicle=contractVehicles.find(v=>v.id===vehicleId);
  return isUberV3(vehicleId) && (!isCollectionsRole() || (backendCapabilities.safeUber && vehicle.planIntegrationActive));
}

async function loadPlanDashboardV3(force = false) {
  if (planDashboardRequestV3) return planDashboardRequestV3;
  if (planDashboardLoadedV3 && !force) { renderUberV3(); return true; }
  const box = $('uberCards');
  if (box && $('uber')?.classList.contains('active')) box.innerHTML = '<div class="placeholder">Cargando cuentas…</div>';
  const sessionToken = sessionStorage.getItem(SESSION_KEY);
  planDashboardRequestV3 = backend('getPlanDashboard', { sessionToken });
  try {
    const r = await planDashboardRequestV3;
    if (sessionToken !== sessionStorage.getItem(SESSION_KEY)) return false;
    if (!r.ok) throw new Error(r.message || 'No se pudo cargar Plan de pagos');
    planDashboardV3 = Array.isArray(r.cards) ? r.cards : [];
    planDashboardLoadedV3 = true;
    planDashboardErrorV3 = '';
    renderWeek();
    if (!isCollectionsRole()) { renderSummary(); renderVehicles(); }
    if ($('uber')?.classList.contains('active')) renderUberV3();
    return true;
  } catch (e) {
    planDashboardErrorV3 = isCollectionsRole()
      ? 'No se pudieron actualizar los pagos pendientes. Recargá Flotilla para reintentar.'
      : 'No se pudieron actualizar los pagos pendientes. Abrí Uber / Plan de pagos y pulsá Actualizar para reintentar.';
    if (box) box.innerHTML = `<div class="placeholder bad">${escapeHtmlV3(e.message || 'No se pudo cargar el backend V3.')}</div>`;
    renderWeek(); renderSummary();
    return false;
  } finally {
    planDashboardRequestV3 = null;
  }
}
function dashboardCardV3(vehicleId) { return planDashboardV3.find(c => c.vehicleId === vehicleId) || null; }
function renderUberV3() {
  const box = $('uberCards'); if (!box) return;
  const vehicles = contractVehicles.filter(v => (v.entity === 'PERSONAL' || canOpenUberV3(v.id)) &&
    !['INACTIVO','FINALIZADO','CANCELADO'].includes(v.operationStatus || 'ACTIVO'));
  if (!vehicles.length) { box.innerHTML = '<div class="placeholder">No hay vehículos activos.</div>'; return; }
  box.innerHTML = vehicles.map(v => {
    const open = openPaymentRowsV3(v.id), pending = open.filter(r => duePendingWeekV3(r)), pendingAmt = pending.reduce((s,r)=>s+paymentStatusV3(r).pending,0), dash = dashboardCardV3(v.id);
    const type = v.paymentType || 'SIN_CONFIGURAR', isUber = canOpenUberV3(v.id);
    return `<article class="vehicleControlCard ${isUber ? 'uberCard' : 'personalCard'}" id="controlCard_${safeIdV3(v.id)}">
      <button class="vehicleCardHead" onclick="toggleVehicleCardV3('${v.id}')">
        <span><b>${escapeHtmlV3(v.name)}</b><small>${escapeHtmlV3(v.driver || 'Chofer sin configurar')} · ${type === 'UBER' ? 'Uber' : type === 'PERSONAL' ? 'Uso personal' : 'Sin configurar'}${v.entity==='CATA'?' · Cata':v.entity==='NEGOCIO'?' · Sociedad':''}</small></span>
        <span class="cardTotals"><b>${money(v.weekly)}</b><small>${pending.length ? pending.length+' pendiente'+(pending.length===1?'':'s')+' · '+money(pendingAmt) : 'Al día'}</small></span>
      </button>
      <div class="vehicleCardBody ${isUber ? '' : 'collapsed'}" data-card-body="${v.id}">
        ${isUber ? uberBodyV3(v,dash,open) : personalBodyV3(v,open)}
      </div>
    </article>`;
  }).join('');
}
function personalBodyV3(v, rows) {
  const pending = rows.filter(r => duePendingWeekV3(r));
  return `<div class="personalCompact"><div class="note">Uso personal: no se muestra el cuadro de Uber.</div>${pending.length ? pending.map(r=>`<div class="pendingWeekLine"><span>${fmtShort(r.date)} · cuota ${money(r.amount)}</span><b>Pendiente ${money(paymentStatusV3(r).pending)}</b><button class="light miniBtn" onclick="openPaymentV3('${escapeHtmlV3(encodeURIComponent(r.key).replace(/'/g,'%27'))}')">Abonar</button></div>`).join('') : '<div class="placeholder smallPlaceholder">No hay semanas pendientes.</div>'}</div>`;
}
function uberBodyV3(v, dash, rows) {
  const currentDate=isoDate(operationalTuesday()),saved=uberWeeksV3.find(u=>u.vehicleId===v.id&&u.date===currentDate),carry=uberCarryV3(v,currentDate);
  const currentQuota = v.id==='s1' ? dannyPlan.find(row=>row.date===currentDate)?.amount : undefined;
  const pendingWeeks = rows.filter(r => duePendingWeekV3(r));
  const summary=[['Semana #',uberWeekNumberV3(v,currentDate)+' · '+fmtShort(currentDate)],['Ganancias Totales',saved?money(saved.gains):'—'],['Reembolsos',money(saved?saved.reimbursements:carry)],['Efectivo',saved?money(saved.cash):'—'],['Cuota',money(currentQuota ?? saved?.quota ?? v.weekly)],['Saldo Semana',saved?money(saved.balance):'—']];
  const targetRows = [...new Map([...rows, ...rowsForTuesday(operationalTuesday()).filter(r=>r.vehicleId===v.id), ...uberWeeksV3.filter(u=>u.vehicleId===v.id).map(u=>({date:u.date,amount:u.quota,received:getPaymentState(v.id,u.date).received}))].map(r=>[r.date,r])).values()].sort((a,b)=>a.date.localeCompare(b.date));
  const currentWeekIso = isoDate(operationalTuesday());
  const preferredDate = targetRows.some(r => r.date === currentWeekIso) ? currentWeekIso : (targetRows.length ? targetRows[targetRows.length - 1].date : '');
  const targetOptions = targetRows.map(r => `<option value="${r.date}" ${r.date === preferredDate ? 'selected' : ''}>Semana ${uberWeekNumberV3(v,r.date)} · ${fmtShort(r.date)} · ${r.amount===0?'sin cobro':paymentStatusV3(r).pending > .01 ? 'pendiente '+money(paymentStatusV3(r).pending) : 'pagada'}</option>`).join('');
  return `<div class="uberLayout">
    <div>
      <div class="legacySummary" id="legacySummary_${safeIdV3(v.id)}">${summary.map((r,i)=>`<div class="legacyRow ${i===5?'legacyBalance':''}"><span>${escapeHtmlV3(r[0]||'')}</span><b>${escapeHtmlV3(String(r[1]||''))}</b></div>`).join('')}</div>
      <div class="actions"><button class="light miniBtn" onclick="downloadUberReceiptV3('${v.id}')">Capturar cuadro</button><button class="light miniBtn" onclick="jumpToVehicleWeekV3('${v.id}')">Ir a Semana actual</button></div>
    </div>
    <div class="uberForm" data-uber-form="${v.id}"><div class="note">Vigente: Semana ${uberWeekNumberV3(v,currentWeekIso)} · ${fmtShort(currentWeekIso)}<br>Arrastre: ${money(uberCarryV3(v,currentWeekIso))}</div>
      <label>Semana a actualizar</label><select data-field="targetDate">${targetOptions || '<option value="">No hay cuota visible</option>'}</select>
      <div class="actions"><button class="light" type="button" onclick="editUberQuotaFromCardV3('${v.id}')">Editar cuota</button></div>
      <label>Screenshot de Uber</label><input data-field="screenshot" type="file" accept="image/*">
      <div class="actions"><button class="light miniBtn" onclick="readUberScreenshotV3('${v.id}')">Leer screenshot</button></div>
      <div data-field="ocrStatus" class="miniNote">La lectura automática es una ayuda; confirmá los montos antes de guardar.</div>
      <details class="miniNote"><summary>Ver texto leído del screenshot</summary><pre data-field="ocrDebug" style="white-space:pre-wrap"></pre></details>
      <div class="uberInputGrid">
        <div><label>Ganancias totales</label><input data-field="gains" type="number" step="0.01"></div>
        <div><label>Devoluciones y gastos</label><input data-field="returns" type="number" step="0.01" value="0"></div>
        <div><label>Ajustes periodos anteriores</label><input data-field="adjustments" type="number" step="0.01" value="0"></div>
        <div><label>Efectivo al chofer</label><input data-field="cash" type="number" step="0.01"></div>
      </div>
      <textarea data-field="ocrText" style="display:none"></textarea>
      <div class="actions"><button class="dark" data-field="save" onclick="saveUberWeekV3('${v.id}')">Guardar semana Uber</button></div>
    </div>
  </div>
  <div class="pendingWeeks"><h3>Semanas Uber registradas</h3>${uberWeeksV3.filter(u=>u.vehicleId===v.id).sort((a,b)=>b.date.localeCompare(a.date)).map(u=>`<div class="movementRow"><span>Semana ${u.week} · ${fmtShort(u.date)}</span><b>${escapeHtmlV3(paymentStatusV3({amount:u.quota || v.weekly,received:getPaymentState(v.id,u.date).received}).paid?'PAGADA':u.status)}</b></div>`).join('')}<h3>Semanas atrasadas</h3>${pendingWeeks.length ? pendingWeeks.map(r=>`<div class="pendingWeekLine"><span>${fmtShort(r.date)} · ${money(r.received)} de ${money(r.amount)}</span><b>${money(paymentStatusV3(r).pending)} pendiente</b><button class="light miniBtn" onclick="openPaymentV3('${escapeHtmlV3(encodeURIComponent(r.key).replace(/'/g,'%27'))}')">Abonar</button></div>`).join('') : '<div class="placeholder smallPlaceholder">Sin semanas pendientes.</div>'}</div>`;
}
function toggleVehicleCardV3(vehicleId) {
  const body = document.querySelector(`[data-card-body="${CSS.escape(vehicleId)}"]`); if (body) body.classList.toggle('collapsed');
}
function uberFormV3(vehicleId) { return document.querySelector(`[data-uber-form="${CSS.escape(vehicleId)}"]`); }
function fieldV3(form, name) { return form ? form.querySelector(`[data-field="${name}"]`) : null; }

async function readUberScreenshotV3(vehicleId) {
  const form = uberFormV3(vehicleId), fileInput = fieldV3(form,'screenshot'), status = fieldV3(form,'ocrStatus');
  const file = fileInput && fileInput.files && fileInput.files[0]; if (!file) return alert('Seleccioná primero el screenshot de Uber.');
  if (!window.Tesseract) { status.textContent = 'No cargó el lector automático. Podés ingresar los montos manualmente.'; return; }
  status.textContent = 'Leyendo screenshot…';
  try {
    const result = await Tesseract.recognize(file, 'spa+eng', { logger: m => { if (m.status === 'recognizing text') status.textContent = `Leyendo screenshot… ${Math.round((m.progress||0)*100)}%`; } });
    const text = result && result.data ? result.data.text : '';
    const parsed = parseUberOCRV3(text);
    if (parsed.gains !== null) fieldV3(form,'gains').value = parsed.gains;
    if (parsed.returns !== null) fieldV3(form,'returns').value = parsed.returns;
    if (parsed.adjustments !== null) fieldV3(form,'adjustments').value = parsed.adjustments;
    if (parsed.cash !== null) fieldV3(form,'cash').value = Math.abs(parsed.cash);
    fieldV3(form,'ocrText').value = text;
    fieldV3(form,'ocrDebug').textContent = text;
    const missing=Object.entries(parsed).filter(([,value])=>value===null).map(([key])=>({gains:'ganancias',returns:'devoluciones',adjustments:'ajustes',cash:'efectivo'})[key]);
    status.textContent = missing.length ? 'No se detectó: '+missing.join(', ')+'. Completá esos campos y revisá los montos.' :
      parsed.inferred ? 'El lector corrigió cifras usando ganancias netas. Confirmá los cuatro montos antes de guardar.' :
      'Lectura lista. Revisá los cuatro montos antes de guardar.';
  } catch (e) { status.textContent = 'No pude leerlo automáticamente. Ingresá los montos manualmente.'; }
}

function parseUberOCRV3(text) {
  const lines = String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .split(/\n+/).map(x=>x.replace(/\s+/g,' ').trim()).filter(Boolean);
  function amountOnLine(line, standalone = false) {
    // A bare "20" inside an OCR-corrupted word such as "perio20s" is not money.
    const matches = [...line.matchAll(/(^|[^\p{L}\d])([-−]?\s*[\p{Sc}]?\s*\d(?:[\d\s.,]*\d)?)(?=$|[^\p{L}\d])/gu)];
    for (const match of matches.reverse()) {
      const raw = match[2].trim();
      const looksMonetary = /[\p{Sc},.]|\d\s+\d{3}\b/u.test(raw);
      if (!looksMonetary && !(standalone && /^[-−]?\s*0$/.test(raw))) continue;
      const value = parseCRAmountV3(raw);
      if (value !== null) return value;
    }
    return null;
  }
  function find(label) {
    for (let i=0; i<lines.length; i++) {
      const match = lines[i].match(label);
      if (!match) continue;
      const sameLine = amountOnLine(lines[i].slice(match[0].length));
      if (sameLine !== null) return sameLine;
      const next = lines[i+1] || '';
      if (!/[\p{L}]/u.test(next)) return amountOnLine(next, true);
    }
    return null;
  }
  const gains = find(/^ganancias\s+totales\b/i);
  let returns = find(/^devoluc\S*\s+y\s+gastos\b/i);
  let adjustments = find(/^ajustes\s+(?:de\s+)?(?:peri\S*|semanas)\s+anteriores\b/i);
  const net = find(/^ganancias\s+netas\b/i);
  const deducted = find(/^ganancias\b(?!\s+(?:totales|netas)\b)/i);
  const directCash = find(/^efectivo(?:\s+al\s+chofer|\s+cobrado)?\b/i);
  let cash = directCash !== null ? Math.abs(directCash) : deducted !== null ? Math.abs(deducted) : null;
  let inferred = false;
  // OCR can mistake the minus/currency glyph for a leading digit. Recover
  // only when the remaining digits reconcile exactly with the net amount.
  if (gains !== null && net !== null && cash !== null &&
      (returns === null || adjustments === null)) {
    const expected = Math.round((gains + (returns || 0) + (adjustments || 0) - net) * 100) / 100;
    const zeroAdjustment = Math.round((gains + (returns || 0) - net) * 100) / 100;
    const cents = value => String(Math.round(value * 100));
    if (expected > 0 && cash > expected && cents(cash).endsWith(cents(expected))) {
      cash = expected;
      if (returns === null) returns = 0;
      if (adjustments === null) adjustments = 0;
      inferred = true;
    } else if (adjustments !== null && adjustments !== 0 && zeroAdjustment > 0 &&
               cash > zeroAdjustment && cents(cash).endsWith(cents(zeroAdjustment))) {
      // A spurious OCR amount on the adjustments line cannot reconcile with
      // the total, the net and the cash suffix; treat it as a missed zero.
      cash = zeroAdjustment;
      adjustments = 0;
      if (returns === null) returns = 0;
      inferred = true;
    }
  }
  if (gains !== null && returns !== null && adjustments !== null && net !== null) {
    const fromNet = Math.round((gains + returns + adjustments - net) * 100) / 100;
    if (cash === null && fromNet >= -0.01) cash = Math.max(0,fromNet);
    else if (cash !== null && Math.abs(cash - fromNet) > 1) cash = null;
  }
  const result = {gains, returns, adjustments, cash};
  Object.defineProperty(result,'inferred',{value:inferred});
  return result;
}
function parseCRAmountV3(raw) {
  let s=String(raw || '').replace(/[₡$\s]/g,'').replace('−','-');
  if (!/^-?\d[\d.,]*$/.test(s)) return null;
  const last=Math.max(s.lastIndexOf(','),s.lastIndexOf('.'));
  const decimal=last>=0 && s.length-last-1<=2;
  s=decimal?s.slice(0,last).replace(/[.,]/g,'')+'.'+s.slice(last+1):s.replace(/[.,]/g,'');
  const n=Number(s); return Number.isFinite(n)?n:null;
}
function uberWeekNumberV3(v,date) {
  const row=(v.id==='s1' && dannyPlan.find(p=>p.date===date)) || planPayments.find(p=>p.vehicleId===v.id&&p.date===date) || uberWeeksV3.find(p=>p.vehicleId===v.id&&p.date===date);
  if(row?.week)return row.week;
  const anchor=uberWeeksV3.filter(p=>p.vehicleId===v.id&&p.week).sort((a,b)=>b.date.localeCompare(a.date))[0];
  return anchor?anchor.week+Math.round((parseDate(date)-parseDate(anchor.date))/604800000):v.start?Math.floor((parseDate(date)-parseDate(v.start))/604800000)+1:'—';
}
function uberCarryV3(v,date) {
  const card=dashboardCardV3(v.id);
  const debts=(card?.legacyPending || []).filter(p=>p.date<date).reduce((sum,p)=>sum+Math.max(0,Number(p.quota || v.weekly)-getPaymentState(v.id,p.date).received),0);
  const summaryWeek=Number(card?.summary?.[0]?.[1] || 0),anchor=planPayments.find(p=>p.vehicleId===v.id&&p.week===summaryWeek) || uberWeeksV3.find(p=>p.vehicleId===v.id&&p.week===summaryWeek);
  const boxBalance=parseCRAmountV3(card?.summary?.[5]?.[1]);
  if(anchor?.date<date&&boxBalance<0)return Math.min(-debts,boxBalance);
  if(debts>.01)return -debts;
  const previous=uberWeeksV3.filter(p=>p.vehicleId===v.id&&p.date<date).sort((a,b)=>b.date.localeCompare(a.date))[0];
  return Math.min(0,previous?.balance || 0);
}


function openDannyQuotaV3() {
  if (!backendCapabilities.editDannyQuota) return alert('Para editar la cuota, actualizá el Apps Script y recargá Flotilla.');
  const dialog = $('dannyQuotaDialog'), select = $('dannyQuotaDate');
  const lastSave = uberWeeksV3.filter(row=>row.vehicleId==='s1').map(row=>row.date).sort().pop() || '';
  const current = fieldV3(uberFormV3('s1'),'targetDate')?.value;
  if (backendCapabilities.adjustDannyUberQuota && current && current===lastSave && getPaymentState('s1',current).received>0) {
    return openVehicleQuotaV5(encodeURIComponent(paymentKey('s1',current)),true);
  }
  const weeks = dannyPlan.filter(row=>!row.deferred && row.date>=lastSave &&
    (row.amount<row.baseAmount || isPendingStatus(row.state)) &&
    getPaymentState('s1',row.date).received<row.baseAmount-.005);
  if (!weeks.length) return alert('No hay cuotas disponibles para ajustar.');
  select.replaceChildren(...weeks.map(row=>new Option(`Semana ${row.week} · ${fmtShort(row.date)}`,row.date)));
  if (weeks.some(row=>row.date===current)) select.value=current;
  $('dannyQuotaMessage').textContent='';
  renderDannyQuotaV3();
  dialog.showModal();
}

function renderDannyQuotaV3() {
  const row=dannyPlan.find(item=>item.date===$('dannyQuotaDate').value);
  if (!row) return;
  const received=getPaymentState('s1',row.date).received;
  $('dannyQuotaDays').value=row.workedDays ?? '';
  $('dannyQuotaInfo').textContent='Cuota original '+money(row.baseAmount)+' · Cuota vigente '+money(row.amount)+' · Recibido '+money(received);
  updateDannyQuotaPreviewV3();
}

function updateDannyQuotaPreviewV3() {
  const row=dannyPlan.find(item=>item.date===$('dannyQuotaDate').value);
  const preview=$('dannyQuotaPreview'), status=$('dannyQuotaDeferred'), button=$('dannyQuotaSave');
  const days=$('dannyQuotaDays').valueAsNumber;
  const cap=Math.round(Number(contractVehicles.find(vehicle=>vehicle.id==='s1')?.weekly||0)*100);
  const previous=dannyPlan.filter(item=>item.deferred).reduce((sum,item)=>sum+Math.round(item.amount*100),0);
  if (!row || !cap || !Number.isInteger(days) || days<0 || days>7) {
    button.disabled=true;
    preview.textContent='Indicá de 0 a 7 días trabajados.';
    status.textContent=previous?'Ya hay '+money(previous/100)+' diferidos al final del plan.':'';
    return;
  }
  const base=Math.round(row.baseAmount*100);
  const amount=Math.min(base,Math.ceil(base*days/(7*50000))*50000);
  const deferred=previous+Math.round(row.amount*100)-amount;
  const received=Math.round(getPaymentState('s1',row.date).received*100);
  button.disabled=amount<received || deferred<0;
  preview.textContent='Cuota de esa semana '+money(amount/100)+' · Diferencia respecto de la original '+money((base-amount)/100)+'.';
  if (amount<received) {
    status.textContent='La cuota calculada queda por debajo de lo recibido.';
    return;
  }
  if (deferred<=0) {
    status.textContent=deferred===0?'El plan quedaría sin cuotas diferidas.':'El saldo diferido requiere revisión.';
    return;
  }
  const last=dannyPlan.filter(item=>!item.deferred).slice(-1)[0];
  const firstDate=parseDate(last.date); firstDate.setUTCDate(firstDate.getUTCDate()+7);
  const count=Math.floor(deferred/cap), remainder=deferred%cap, parts=[];
  if (count) parts.push(count+' cuota'+(count===1?'':'s')+' de '+money(cap/100));
  if (remainder) parts.push('1 cuota de '+money(remainder/100));
  status.textContent='Al final desde el '+fmtShort(isoDate(firstDate))+': '+parts.join(' y ')+' · Total '+money(deferred/100)+'.';
}

async function saveDannyQuotaV3(event) {
  event.preventDefault();
  const button=$('dannyQuotaSave'), days=$('dannyQuotaDays').valueAsNumber;
  if (button.disabled || !Number.isInteger(days) || days<0 || days>7) return;
  const controls=[button,$('dannyQuotaDate'),$('dannyQuotaDays'),$('dannyQuotaCancel')];
  controls.forEach(control=>control.disabled=true);
  const message=$('dannyQuotaMessage');
  message.textContent='Guardando…';
  const progress = startSaveProgress('Guardando la cuota');
  try {
    const result=await backend('editDannyQuota',{sessionToken:sessionStorage.getItem(SESSION_KEY),
      fechaProgramada:$('dannyQuotaDate').value,diasTrabajados:days});
    if (!result.ok) throw new Error(result.detail || result.message);
    const tailCount=Number(result.tailCount||0);
    const confirmation='Cuota actualizada a '+money(result.amount)+'. '+(tailCount
      ? money(result.deferred)+' diferidos en '+tailCount+' cuota'+(tailCount===1?'':'s')+' desde el '+fmtShort(result.dueDate)+'.'
      : 'El plan quedó sin cuotas diferidas.');
    message.textContent=confirmation;
    progress.step();
    try {
      const form=uberFormV3('s1');
      const fields=['targetDate','gains','returns','adjustments','cash','ocrText'];
      const draft=Object.fromEntries(fields.map(name=>[name,fieldV3(form,name)?.value]));
      await loadProductionData();
      await loadPlanDashboardV3(true);
      renderAll();
      const updated=uberFormV3('s1');
      fields.forEach(name=>{
        const field=fieldV3(updated,name);
        if (!field || draft[name]===undefined) return;
        if (name!=='targetDate'||[...field.options].some(option=>option.value===draft[name])) field.value=draft[name];
      });
      $('dannyQuotaDialog').close();
      progress.finish();
      alert(confirmation);
    } catch (_) { message.textContent=confirmation+' Recargá para ver los montos.'; }
  } catch(error) {
    message.textContent=error.message || 'No se pudo confirmar el ajuste.';
  } finally {
    progress.finish();
    controls.forEach(control=>control.disabled=false);
    updateDannyQuotaPreviewV3();
  }
}
window.openDannyQuotaV3=openDannyQuotaV3;

function editUberQuotaFromCardV3(vehicleId) {
  const date=fieldV3(uberFormV3(vehicleId),'targetDate')?.value;
  if (date) return openVehicleQuotaV5(encodeURIComponent(paymentKey(vehicleId,date)),vehicleId==='s1');
}

async function saveUberWeekV3(vehicleId) {
  if(!backendCapabilities.safeUber)return alert('El Apps Script activo debe actualizarse con Code.gs antes de guardar Uber.');
  const form=uberFormV3(vehicleId), button=fieldV3(form,'save');
  if(!form || button.disabled)return;
  const date=fieldV3(form,'targetDate').value; if(!date)return alert('Seleccioná la semana que querés actualizar.');
  if(['gains','cash'].some(k=>!fieldV3(form,k).value.trim()))return alert('Completá ganancias y efectivo; ingresá 0 si corresponde.');
  const payload={
    sessionToken:sessionStorage.getItem(SESSION_KEY),vehicleId,fechaProgramada:date,
    gananciasTotales:Number(fieldV3(form,'gains').value||0),devolucionesGastos:Number(fieldV3(form,'returns').value||0),
    ajustesAnteriores:Number(fieldV3(form,'adjustments').value||0),efectivoChofer:Math.abs(Number(fieldV3(form,'cash').value||0)),ocrTexto:fieldV3(form,'ocrText').value||''
  };
  if(!confirm(`Guardar actualización Uber para ${fmtShort(date)}?`))return;
  const inputKey=JSON.stringify(payload);
  if (form.dataset.saveInput!==inputKey) {
    form.dataset.saveInput=inputKey;
    form.dataset.saveRequestId=crypto.randomUUID();
  }
  payload.requestId=form.dataset.saveRequestId;
  const uberFundingWeek=paymentDistributionForMovement(date,isoDate(crTodayUTC()),contractVehicles.find(v=>v.id===vehicleId)?.entity);
  const uberFundingTuesday=uberFundingWeek.week?parseDate(uberFundingWeek.week):operationalTuesday();
  const uberIsPersonal=(contractVehicles.find(v=>v.id===vehicleId)?.entity||'PERSONAL')==='PERSONAL';
  const confirmPersonalFunding=uberIsPersonal && !isCollectionsRole();
  const beforeCentral=confirmPersonalFunding?centralFundingSnapshot(uberFundingTuesday):null;
  button.disabled=true;
  const progress = startSaveProgress('Guardando la semana de Uber');
  try{
    const r=await backend('saveUberWeek',payload); if(!r.ok)throw new Error(r.message||'No se pudo guardar');
    progress.step();
    await loadProductionData(); await loadPlanDashboardV3(true); renderAll();
    progress.finish();
    alert(`Semana guardada. Disponible Uber: ${money(r.rawAvailable)} · saldo arrastrado: ${money(r.carryIn||0)} · pendiente de esa cuota: ${money(r.targetPending)}${Number(r.unapplied||0)>0?' · sobrante no arrastrado: '+money(r.unapplied):''}.`);
    if(confirmPersonalFunding)await offerCentralFunding(beforeCentral,uberFundingTuesday);
    reportManagedPaymentSyncV5(r.globalDistribution);
  }catch(e){progress.finish(); alert(e.message||'Error guardando Uber');}
  finally{progress.finish(); button.disabled=false;}
}

function jumpToWeekV3(date) {
  const base=operationalTuesday(), target=operationalTuesday(parseDate(date)); weekOffset=Math.round((target-base)/604800000); goToView('semana'); renderWeek(); renderVehicles();
}
function jumpToVehicleWeekV3(vehicleId) { weekOffset=0; goToView('semana'); renderWeek(); }
function openUberFromWeekV3(vehicleId) { if (!canOpenUberV3(vehicleId)) return; goToView('uber'); loadPlanDashboardV3().then(()=>setTimeout(()=>{const el=$('controlCard_'+safeIdV3(vehicleId));if(el)el.scrollIntoView({behavior:'smooth',block:'start'});},80)); }

function downloadUberReceiptV3(vehicleId) {
  const v = contractVehicles.find(vehicle => vehicle.id === vehicleId);
  const summary = $('legacySummary_'+safeIdV3(vehicleId));
  const rows = Array.from(summary?.querySelectorAll('.legacyRow') ?? [], row => [
    row.firstElementChild?.textContent ?? '',
    row.lastElementChild?.textContent ?? ''
  ]);
  if (!v || !rows.length) return alert('Primero cargá el cuadro actualizado.');
  const canvas = document.createElement('canvas'); canvas.width=900; canvas.height=650; const c=canvas.getContext('2d');
  c.fillStyle='#090909';c.fillRect(0,0,900,650);c.fillStyle='#d7b928';c.fillRect(0,0,900,105);
  c.fillStyle='#171200';c.font='700 34px Arial';c.fillText(v.name,42,53);c.font='20px Arial';c.fillText(`${v.driver||'Chofer'} · ${v.plate||'Sin placa'}`,42,84);
  let y=140;rows.forEach((r,i)=>{c.fillStyle=i===rows.length-1?'#1c1c1c':'#111';c.fillRect(40,y,820,68);c.fillStyle='#ddd';c.font='22px Arial';c.fillText(String(r[0]||''),65,y+42);c.fillStyle=i===rows.length-1?'#d7b928':'#fff';c.font='700 25px Arial';c.textAlign='right';c.fillText(String(r[1]||''),835,y+42);c.textAlign='left';y+=76;});
  c.fillStyle='#888';c.font='16px Arial';c.fillText('Comprobante generado desde Base de Datos Flotilla',40,625);
  const a=document.createElement('a');a.href=canvas.toDataURL('image/png');a.download=`${safeFileV3(v.name)}_Semana_${safeFileV3(String(rows[0]&&rows[0][1]||''))}.png`;a.click();
}

function renderConfigV3() {
  const body=$('configVehiclesBody'); if(!body)return;
  body.innerHTML=contractVehicles.map(v=>`<tr data-config-row="${v.id}">
    <td><input data-c="name" value="${escapeAttrV3(v.name)}"></td><td><input data-c="plate" value="${escapeAttrV3(v.plate)}"></td><td><input data-c="driver" value="${escapeAttrV3(v.driver||'')}"></td>
    <td><select data-c="type"><option value="" ${!v.paymentType?'selected':''}>Sin configurar</option><option value="UBER" ${v.paymentType==='UBER'?'selected':''}>Uber</option><option value="PERSONAL" ${v.paymentType==='PERSONAL'?'selected':''}>Uso personal</option></select></td>
    <td><select data-c="entity"><option value="PERSONAL" ${v.entity==='PERSONAL'?'selected':''}>Personal</option><option value="CATA" ${v.entity==='CATA'?'selected':''}>Cata</option><option value="NEGOCIO" ${v.entity==='NEGOCIO'?'selected':''}>Sociedad</option></select></td>
    <td><input data-c="tab" value="${escapeAttrV3(v.planSheetTab||'')}" placeholder="Ej. S1 Pro"></td>
    <td><select data-c="state"><option value="ACTIVO" ${v.operationStatus==='ACTIVO'?'selected':''}>Activo</option><option value="FINALIZADO" ${v.operationStatus==='FINALIZADO'?'selected':''}>Finalizado</option><option value="CANCELADO" ${v.operationStatus==='CANCELADO'?'selected':''}>Cancelado</option></select></td>
    <td style="text-align:center"><input data-c="integration" type="checkbox" ${v.planIntegrationActive?'checked':''} style="width:auto"></td>
    <td><button class="dark miniBtn" onclick="saveVehicleConfigV3('${v.id}')">Guardar</button></td>
  </tr>`).join('');
}
async function manageCollectionsAccessV5(action) {
  if (isCollectionsRole() || !backendCapabilities.manageCollectionsAccess) return;
  const dialog=$('collectionsAccessDialog'), status=$('collectionsAccessStatus');
  const rotate=$('rotateCollectionsAccess'), revoke=$('revokeCollectionsAccess');
  const credential=$('collectionsCredential'), key=$('collectionsGeneratedKey');
  if (dialog.dataset.busy==='true') return;
  const active=dialog.dataset.active==='true';
  if (action==='rotateCollectionsAccess' && active &&
      !confirm('¿Generar otra clave para Tiffany? Su clave y sus sesiones actuales dejarán de funcionar.')) return;
  if (action==='revokeCollectionsAccess' &&
      !confirm('¿Revocar el acceso de Tiffany y cerrar sus sesiones?')) return;
  if (!dialog.open) dialog.showModal();
  const token=sessionStorage.getItem(SESSION_KEY);
  dialog.dataset.busy='true';
  rotate.disabled=true; revoke.disabled=true;
  credential.hidden=true; key.value='';
  status.textContent='Consultando acceso…';
  let complete=false;
  try {
    const result=await backend(action,{sessionToken:token});
    if (!dialog.open || token!==sessionStorage.getItem(SESSION_KEY)) return;
    if (!result.ok) throw new Error(result.message||'No se pudo confirmar el acceso.');
    dialog.dataset.active=String(result.active);
    rotate.textContent=result.active?'Renovar clave':'Generar clave';
    rotate.hidden=!!result.googleEmail;
    revoke.hidden=!result.active;
    status.textContent=result.googleEmail?'Acceso con Google · '+result.googleEmail
      : result.active?'Acceso de cobros activo.':'Acceso de cobros desactivado.';
    if (result.password) {
      key.value=result.password;
      credential.hidden=false;
      status.textContent='Copiá la clave antes de cerrar este cuadro.';
    }
    complete=true;
  } catch (error) {
    if (dialog.open && token===sessionStorage.getItem(SESSION_KEY)) status.textContent=error.message;
  } finally {
    dialog.dataset.busy='false';
    rotate.disabled=!complete;
    revoke.disabled=!complete;
  }
}

function bindCollectionsAccessV5() {
  const dialog=$('collectionsAccessDialog'), key=$('collectionsGeneratedKey');
  $('collectionsAccessButton').onclick=()=>manageCollectionsAccessV5('getCollectionsAccess');
  $('rotateCollectionsAccess').onclick=()=>manageCollectionsAccessV5('rotateCollectionsAccess');
  $('revokeCollectionsAccess').onclick=()=>manageCollectionsAccessV5('revokeCollectionsAccess');
  $('closeCollectionsAccess').onclick=()=>dialog.close();
  $('copyCollectionsKey').onclick=async()=>{
    if (!key.value) return;
    try {
      await navigator.clipboard.writeText(key.value);
      $('collectionsAccessStatus').textContent='Clave copiada.';
    } catch (_) {
      key.select();
      $('collectionsAccessStatus').textContent='La clave está seleccionada. Copiala con Ctrl+C.';
    }
  };
  dialog.addEventListener('close',()=>{
    key.value='';
    $('collectionsCredential').hidden=true;
  });
}

function openConfigV3(){
  if (isCollectionsRole()) return;
  renderConfigV3();
  $('collectionsAccessButton').hidden=!backendCapabilities.manageCollectionsAccess;
  $('configModal').classList.add('show');
}
function closeConfigV3(){$('configModal').classList.remove('show');}
async function saveVehicleConfigV3(vehicleId){
  const row=document.querySelector(`[data-config-row="${CSS.escape(vehicleId)}"]`);if(!row)return;
  const get=n=>row.querySelector(`[data-c="${n}"]`),payload={sessionToken:sessionStorage.getItem(SESSION_KEY),vehicleId,nombre:get('name').value.trim(),placa:get('plate').value.trim(),chofer:get('driver').value.trim(),tipoCobro:get('type').value,entidad:get('entity').value,planSheetTab:get('tab').value.trim(),operacionEstado:get('state').value,planIntegracionActiva:get('integration').checked};
  try{await saveAndRefresh('updateVehicleConfig',payload,'Guardando la configuración');renderConfigV3();window.refreshPlanInBackgroundV34?.();}
  catch(e){alert(e.message||'Error guardando configuración');}
}

const goToViewV22=goToView;
goToView=function(id){goToViewV22(id);window.goToView=goToView;if(id==='uber')loadPlanDashboardV3();};
const renderAllV22=renderAll;
renderAll=function(){renderAllV22();renderUberV3();renderMovementHistory();renderCollectionsActivityV3();};
const renderSummaryV22=renderSummary;
renderSummary=function(){
  if (isCollectionsRole()) return;
  renderSummaryV22();
  if(!planDashboardLoadedV3) {
    if(!getLateRows().length) $('sumLateRows').innerHTML='';
    $('sumLateRows').insertAdjacentHTML('afterbegin',
      `<div class="note">${escapeHtmlV3(planDashboardErrorV3 || 'Actualizando pagos pendientes…')}</div>`);
  }
};

function initV3UI(){
  $('vehicleQuotaForm').addEventListener('submit',saveVehicleQuotaV5);
  $('vehicleQuotaClose').addEventListener('click',()=>$('vehicleQuotaDialog').close());
  $('vehicleQuotaMode').addEventListener('change',previewVehicleQuotaV5);
  $('vehicleQuotaAmount').addEventListener('input',previewVehicleQuotaV5);
  $('vehicleQuotaDays').addEventListener('input',previewVehicleQuotaV5);
  $('dannyQuotaForm')?.addEventListener('submit',saveDannyQuotaV3);
  $('dannyQuotaDate')?.addEventListener('change',renderDannyQuotaV3);
  $('dannyQuotaDays')?.addEventListener('input',updateDannyQuotaPreviewV3);
  $('dannyQuotaCancel')?.addEventListener('click',()=>$('dannyQuotaDialog').close());
  if($('savePaymentButton'))$('savePaymentButton').onclick=savePaymentV3;
  if($('cancelPaymentButton'))$('cancelPaymentButton').onclick=closePaymentV3;
  if($('paymentAmount'))$('paymentAmount').addEventListener('keydown',e=>{if(e.key==='Enter')savePaymentV3();});
  if($('configButton'))$('configButton').onclick=openConfigV3;
  bindCollectionsAccessV5();
  if($('closeConfigButton'))$('closeConfigButton').onclick=closeConfigV3;
}

document.addEventListener('DOMContentLoaded',initV3UI);
window.openPaymentV3=openPaymentV3;
window.removeLastPaymentV3=removeLastPaymentV3;
window.openUberFromWeekV3=openUberFromWeekV3;
window.toggleVehicleCardV3=toggleVehicleCardV3;
window.readUberScreenshotV3=readUberScreenshotV3;
window.saveUberWeekV3=saveUberWeekV3;
window.downloadUberReceiptV3=downloadUberReceiptV3;
window.jumpToWeekV3=jumpToWeekV3;
window.jumpToVehicleWeekV3=jumpToVehicleWeekV3;
window.saveVehicleConfigV3=saveVehicleConfigV3;
window.goToView=goToView;

function safeIdV3(s){return String(s||'').replace(/[^a-zA-Z0-9_-]/g,'_');}
function safeFileV3(s){return String(s||'').replace(/[^a-zA-Z0-9_-]+/g,'_').replace(/^_+|_+$/g,'');}
function escapeHtmlV3(s){return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function escapeAttrV3(s){return escapeHtmlV3(s);}


/* V3.1 · Danny first, abonos desde Uber, gastos editables */
const renderUberV30 = renderUberV3;
renderUberV3 = function () {
  renderUberV30();
  const box = $('uberCards');
  if (!box) return;

  // Danny/S1 siempre primero porque es la cuenta operativa que se actualiza con mayor frecuencia.
  const danny = contractVehicles.find(v => String(v.driver || '').trim().toLowerCase() === 'danny');
  if (danny) {
    const card = $('controlCard_' + safeIdV3(danny.id));
    if (card) box.prepend(card);
  }

  // Cada semana pendiente puede abonarse directamente con el mismo modal de Semana actual.
  contractVehicles.forEach(v => {
    const card = $('controlCard_' + safeIdV3(v.id));
    if (!card) return;
    card.querySelectorAll('.pendingWeekLine').forEach(line => {
      if (line.querySelector('.quickAbonoV31')) return;
      const jump = [...line.querySelectorAll('button')].find(btn => /jumpToWeekV3/.test(btn.getAttribute('onclick') || ''));
      if (!jump) return;
      const match = (jump.getAttribute('onclick') || '').match(/jumpToWeekV3\('([^']+)'\)/);
      if (!match) return;
      const date = match[1];
      const row = openPaymentRowsV3(v.id).find(r => r.date === date && paymentStatusV3(r).pending > .01);
      if (!row) return;
      const abono = document.createElement('button');
      abono.className = 'dark miniBtn quickAbonoV31';
      abono.type = 'button';
      abono.textContent = 'Abonar';
      abono.onclick = () => openPaymentV3(encodeURIComponent(row.key));
      jump.textContent = 'Ver semana';
      line.appendChild(abono);
    });
  });
};

function moveLateBoxV31() {
  const section = $('semana'), late = $('lateBox');
  if (!section || !late) return;
  const cards = [...section.children].filter(el => el.classList && el.classList.contains('card') && el.id !== 'lateBox');
  if (cards.length < 2) return;
  late.classList.add('card');
  late.style.marginTop = '';
  cards[1].after(late);
}

function rawAccountTypeV31(type) {
  return type === 'automatic' ? 'AUTOMATICO_PLAN' : type === 'remainder' ? 'REMANENTE' : 'SEMANAL';
}
function rawPriorityV31(priority) {
  return priority === 'critical' ? 'CRITICA' : priority === 'medium' ? 'MEDIA' : 'BAJA';
}

renderExpenseConfig = function () {
  const body = $('expenseConfigBody');
  if (!body) return;
  body.innerHTML = expenseConfig.slice().sort((a, b) => a.order - b.order).map(e => {
    const rawType = rawAccountTypeV31(e.type), rawPriority = rawPriorityV31(e.priority);
    const amountDisabled = rawType !== 'SEMANAL' ? 'disabled' : '';
    return `<tr data-expense-row="${escapeAttrV3(e.id)}">
      <td><input data-e="order" type="number" min="1" step="1" value="${Number(e.order || 0)}" style="width:70px"></td>
      <td><input data-e="name" value="${escapeAttrV3(e.name)}" style="min-width:160px"></td>
      <td><select data-e="type"><option value="SEMANAL" ${rawType==='SEMANAL'?'selected':''}>Semanal</option><option value="AUTOMATICO_PLAN" ${rawType==='AUTOMATICO_PLAN'?'selected':''}>Automático plan</option><option value="REMANENTE" ${rawType==='REMANENTE'?'selected':''}>Remanente</option></select></td>
      <td><input data-e="amount" type="number" min="0" step="500" value="${Number(e.amount || 0)}" ${amountDisabled} style="width:120px"><div class="miniNote">${escapeHtmlV3(e.rule)}</div></td>
      <td><select data-e="priority"><option value="CRITICA" ${rawPriority==='CRITICA'?'selected':''}>Crítica</option><option value="MEDIA" ${rawPriority==='MEDIA'?'selected':''}>Media</option><option value="BAJA" ${rawPriority==='BAJA'?'selected':''}>Baja</option></select></td>
      <td><div class="expenseDatesV31"><input data-e="from" type="date" value="${escapeAttrV3(e.from || '')}"><span>→</span><input data-e="to" type="date" value="${escapeAttrV3(e.to || '')}"></div><button class="dark miniBtn" type="button" onclick="saveExpenseConfigV31('${escapeAttrV3(e.id)}')">Guardar</button></td>
    </tr>`;
  }).join('');
};

async function saveExpenseConfigV31(accountId) {
  const row = document.querySelector(`[data-expense-row="${CSS.escape(accountId)}"]`);
  if (!row) return;
  const get = name => row.querySelector(`[data-e="${name}"]`);
  const payload = {
    sessionToken: sessionStorage.getItem(SESSION_KEY),
    accountId,
    nombre: get('name').value.trim(),
    tipo: get('type').value,
    monto: Number(get('amount').value || 0),
    prioridad: get('priority').value,
    orden: Number(get('order').value || 0),
    vigenteDesde: get('from').value || '',
    vigenteHasta: get('to').value || ''
  };
  if (!payload.nombre || !(payload.orden > 0)) return alert('Revisá nombre y orden.');
  try {
    const r = await backend('updateAccount', payload);
    if (!r.ok) throw new Error(r.message || 'No se pudo guardar la cuenta');
    await loadProductionData();
    renderAll();
  } catch (e) {
    alert(e.message || 'Error guardando la cuenta');
  }
}

function initV31() {
  moveLateBoxV31();
  const add = $('addExpense');
  if (add) {
    add.textContent = '↻ Recargar';
    add.onclick = async () => {
      try { await loadProductionData(); renderAll(); }
      catch (e) { alert(e.message || 'No se pudieron recargar las cuentas'); }
    };
  }
  const style = document.createElement('style');
  style.textContent = `.expenseConfigTable input,.expenseConfigTable select{padding:7px 8px;font-size:12px;border:1px solid var(--l);border-radius:8px;background:inherit;color:inherit}.expenseDatesV31{display:flex;align-items:center;gap:6px;margin-bottom:7px}.expenseDatesV31 input{width:132px}.quickAbonoV31{margin-left:4px}body.dark .expenseConfigTable input,body.dark .expenseConfigTable select{background:#111;color:#f5f5f5;border-color:#2a2a2a}`;
  document.head.appendChild(style);
}

document.addEventListener('DOMContentLoaded', initV31);
window.saveExpenseConfigV31 = saveExpenseConfigV31;

// Consolidated progressive session and data loading.
'use strict';

/* V3.4 · Carga progresiva
   - Un solo bootstrap por actualización.
   - F5 vuelve a validar la sesión antes de mostrar los datos.
   - La actualización fresca ocurre en segundo plano.
   - Uber / Plan de pagos se consulta en segundo plano y nunca bloquea la pantalla principal.
   - Un timeout ya no dispara tres esperas consecutivas.
*/
(() => {
  const backendNetworkV34 = backend;
  let bootstrapOverrideV34 = null;
  let backgroundRefreshRunningV34 = false;
  let latestCoreRequestV34 = 0;
  let planBackgroundRunningV34 = false;
  let planRefreshQueuedV34 = false;

  // Previous versions cached complete admin responses here. Roles are validated online before displaying any data.
  sessionStorage.removeItem(SESSION_SNAPSHOT_KEY);

  // loadProductionDataV22 (capturado por app-v3.js) llama bootstrap internamente.
  // Le entregamos exactamente la respuesta que ya obtuvimos para evitar otra ida al backend.
  backend = async function(action, payload = {}) {
    if (action === 'bootstrap' && bootstrapOverrideV34) return bootstrapOverrideV34;
    return backendNetworkV34(action, payload);
  };
  window.backend = backend;

  function applyV3BootstrapV34(r) {
    const rawVehicles = Array.isArray(r.vehicles) ? r.vehicles : [];
    contractVehicles.forEach(v => {
      const raw = rawVehicles.find(x => String(x.VehicleID || '') === v.id) || {};
      v.driver = String(raw.Chofer || '');
      v.paymentType = String(raw.TipoCobro || '').toUpperCase();
      v.planSheetTab = String(raw.PlanSheetTab || '');
      v.operationStatus = String(raw.OperacionEstado || 'ACTIVO').toUpperCase();
      v.planIntegrationActive = raw.PlanIntegracionActiva === true || String(raw.PlanIntegracionActiva).toUpperCase() === 'TRUE';
      v.configNote = String(raw.ConfigNota || '');
      v.entity = String(raw.Entidad || v.entity || 'PERSONAL').toUpperCase();
    });

    reversedMovements = Array.isArray(r.reversedPayments) ? r.reversedPayments : [];
    const reversedIds = new Set(reversedMovements.map(m => m.pagoId).filter(Boolean));
    // Varios movimientos pueden pertenecer a una misma cuota.
    Object.keys(paymentState).forEach(k => delete paymentState[k]);
    (Array.isArray(r.payments) ? r.payments : []).forEach(p => {
      const date = normalizeSheetDate(p.FechaProgramada);
      const vehicleId = String(p.VehicleID || '');
      if (!date || !vehicleId || reversedIds.has(String(p.PagoID || ''))) return;
      const key = paymentKey(vehicleId, date);
      const current = paymentState[key] || {
        received: 0, realDate: '', status: 'Pendiente', pagoId: '', paymentIds: [], movements: [], expected: Number(p.MontoEsperado || 0)
      };
      const amount = Number(p.MontoRecibido || 0);
      current.received += amount;
      current.expected = Number(p.MontoEsperado || current.expected || 0);
      current.realDate = normalizeSheetDate(p.FechaReal) || current.realDate;
      current.pagoId = String(p.PagoID || current.pagoId || '');
      current.paymentIds.push(String(p.PagoID || ''));
      current.movements.push({
        pagoId: String(p.PagoID || ''), amount,
        date: normalizeSheetDate(p.FechaReal),
        status: String(p.Estado || ''), note: String(p.Nota || ''),
        createdAt: String(p.CreatedAt || p.FechaReal || ''), collectionSource:p.collectionSource, origin: String(p.Origen || 'MANUAL'), uberSemanaId: String(p.UberSemanaID || '')
      });
      current.status = current.expected && current.received >= current.expected - .5 ? 'PAGADO' : current.received > 0 ? 'PARCIAL' : 'PENDIENTE';
      paymentState[key] = current;
    });

    uberWeeksV3 = Array.isArray(r.uberWeeks) ? r.uberWeeks.map(x => ({
      id: String(x.UberSemanaID || ''), vehicleId: String(x.VehicleID || ''), tab: String(x.PlanSheetTab || ''),
      week: Number(x.Semana || 0), date: normalizeSheetDate(x.FechaProgramada), gains: Number(x.GananciasTotales || 0),
      returns: Number(x.DevolucionesGastos || 0), adjustments: Number(x.AjustesAnteriores || 0), carryIn: Number(x.SaldoArrastradoEntrada || 0),
      reimbursements: Number(x.ReembolsosTotal || 0), cash: Number(x.EfectivoChofer || 0), quota: Number(x.Cuota || 0),
      balance: Number(x.SaldoSemana || 0), rawAvailable: Number(x.MontoDisponibleBruto || 0), status: String(x.Estado || '')
    })) : [];

    backendCapabilities = r.capabilities || {};
    planDashboardV3 = Array.isArray(r.planCards) ? r.planCards : [];
    // Full summary refreshes in background.
    planDashboardLoadedV3 = false;
  }

  async function applyBootstrapV34(r) {
    if (!r || !r.ok) {
      const err = new Error((r && r.message) || 'No se pudieron cargar los datos.');
      err.authRequired = !!(r && r.authRequired);
      throw err;
    }

    bootstrapOverrideV34 = r;
    try {
      // Procesa Vehiculos, Cuentas, Plan_Pagos y la estructura base con el parser estable de app.js.
      await loadProductionDataV22();
    } finally {
      bootstrapOverrideV34 = null;
    }
    applyV3BootstrapV34(r);
  }

  // Sustituye la cadena anterior app.js -> app-v3.js -> getPlanDashboard.
  // Ahora hay una sola consulta core y nada externo bloquea la pantalla principal.
  loadProductionData = async function() {
    const sessionToken = sessionStorage.getItem(SESSION_KEY);
    if (!sessionToken) throw new Error('Sesión no disponible');

    const request = ++latestCoreRequestV34;
    const r = await backendNetworkV34('bootstrap', { sessionToken });
    if (sessionToken !== sessionStorage.getItem(SESSION_KEY)) throw new Error('La sesión cambió.');
    if (r?.ok) {
      const role = sessionToken.startsWith('tc_') ? 'collections' : 'admin';
      if ((r.role || 'admin') !== role) {
        lockApp();
        throw new Error('El servidor no confirmó el perfil.');
      }
      sessionRole = role;
    }
    if (request !== latestCoreRequestV34) return r;
    await applyBootstrapV34(r);
    return r;
  };
  window.loadProductionData = loadProductionData;

  function ensureFreshnessBadgeV34() {
    let badge = document.getElementById('freshnessBadgeV34');
    if (badge) return badge;
    badge = document.createElement('div');
    badge.id = 'freshnessBadgeV34';
    badge.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:12000;padding:8px 11px;border-radius:999px;font:700 11px Segoe UI,Arial,sans-serif;background:#171717;color:#d7b928;border:1px solid #514315;box-shadow:0 8px 24px rgba(0,0,0,.25);display:none';
    document.body.appendChild(badge);
    return badge;
  }

  function freshnessV34(text, mode) {
    const badge = ensureFreshnessBadgeV34();
    badge.textContent = text;
    badge.style.display = 'block';
    badge.style.color = mode === 'error' ? '#ffb4ab' : mode === 'ok' ? '#9ce5b6' : '#d7b928';
    clearTimeout(freshnessV34.timer);
    if (mode === 'ok') freshnessV34.timer = setTimeout(() => { badge.style.display = 'none'; }, 1800);
  }

  async function refreshPlanInBackgroundV34() {
    if (!sessionStorage.getItem(SESSION_KEY)) return;
    if (planBackgroundRunningV34) { planRefreshQueuedV34 = true; return; }
    planBackgroundRunningV34 = true;
    try {
      await loadPlanDashboardV3(true);
    } catch (_) {
      // El core ya está visible; un fallo del archivo externo no bloquea la app.
    } finally {
      planBackgroundRunningV34 = false;
      if (planRefreshQueuedV34) {
        planRefreshQueuedV34 = false;
        void refreshPlanInBackgroundV34();
      }
    }
  }

  async function refreshCoreInBackgroundV34() {
    if (backgroundRefreshRunningV34 || !sessionStorage.getItem(SESSION_KEY)) return;
    backgroundRefreshRunningV34 = true;
    freshnessV34('Actualizando datos…');
    try {
      await loadProductionData();
      renderAll();
      freshnessV34('Datos actualizados ✓', 'ok');
      void refreshPlanInBackgroundV34();
    } catch (_) {
      if (sessionStorage.getItem(SESSION_KEY)) freshnessV34('Actualización pendiente', 'error');
    } finally {
      backgroundRefreshRunningV34 = false;
    }
  }

  validateExistingSession = async function() {
    const token = sessionStorage.getItem(SESSION_KEY);
    if (!token) return false;

    if (typeof showGlobalLoaderV33 === 'function') showGlobalLoaderV33('Cargando datos…');
    try {
      // bootstrap es también una validación protegida de sesión; evitamos validateSession + bootstrap.
      const r = await loadProductionData();
      unlockApp();
      freshnessV34('Datos actualizados ✓', 'ok');
      void refreshPlanInBackgroundV34();
      return !!r;
    } catch (err) {
      if (err && err.authRequired) {
        lockApp();
        authMsg('La sesión terminó. Ingresá nuevamente.');
        return false;
      }
      authMsg('La sesión se conserva, pero el backend no respondió. Refrescá para reintentar.', false);
      return false;
    } finally {
      if (typeof hideGlobalLoaderV33 === 'function') hideGlobalLoaderV33(true);
    }
  };

  submitLogin = async function() {
    if ($('loginButton').disabled) return;
    const login=loginPayload();
    if (!login) return;

    $('loginButton').disabled = true;
    authMsg('Validando…', true);
    if (typeof showGlobalLoaderV33 === 'function') showGlobalLoaderV33('Validando acceso…');
    let authenticated = false;
    try {
      const r = await backendNetworkV34(login.action,login.payload);
      if (!(r && r.ok && r.sessionToken)) {
        if (r && r.tokenRequired) {
          setTokenRequired(true, r.message || 'Se requiere PIN + token.');
          if (r.tokenSent) authMsg('PIN incorrecto dos veces. Te envié un token al correo autorizado.');
        } else authMsg((r && r.message) || 'El servidor no autorizó el acceso.');
        return;
      }

      authenticated = true;
      sessionStorage.setItem(SESSION_KEY, r.sessionToken);
      $('loginPin').value = '';
      $('loginToken').value = '';
      $('loginPassword').value = '';
      if (sessionRole && !isCollectionsPortal()) {
        location.reload();
        return;
      }
      authMsg('Acceso correcto. Cargando datos…', true);
      if (typeof updateGlobalLoaderV33 === 'function') updateGlobalLoaderV33('Acceso correcto. Cargando datos…');

      // Una sola oportunidad bloqueante. Si la red falla, no esperamos otro minuto.
      await loadProductionData();
      unlockApp();
      freshnessV34('Datos actualizados ✓', 'ok');
      void refreshPlanInBackgroundV34();
    } catch (err) {
      if (authenticated || sessionStorage.getItem(SESSION_KEY)) {
        authMsg('La sesión se abrió, pero no se pudieron cargar los datos. Recargá para reintentar.', false);
      } else {
        authMsg('No se pudo contactar el servidor para validar el acceso.', false);
      }
    } finally {
      $('loginButton').disabled = false;
      if (typeof hideGlobalLoaderV33 === 'function') hideGlobalLoaderV33(true);
    }
  };

  window.validateExistingSession = validateExistingSession;
  window.submitLogin = submitLogin;
  window.refreshCoreInBackgroundV34 = refreshCoreInBackgroundV34;
  window.refreshPlanInBackgroundV34 = refreshPlanInBackgroundV34;
})();

function collectionPersonalFundingV3(movements) {
  const byWeek=new Map();
  for (const movement of movements) {
    if (movement.entity!=='PERSONAL') continue;
    const {week,debtRecovery}=paymentDistributionForMovement(movement.scheduled,movement.date,movement.entity);
    if (!week) continue;
    const group=byWeek.get(week)||{operational:0,debtRecovery:0,byVehicle:new Map()};
    group[debtRecovery?'debtRecovery':'operational']+=movement.amount;
    if (!debtRecovery) group.byVehicle.set(movement.vehicleId,(group.byVehicle.get(movement.vehicleId)||0)+movement.amount);
    byWeek.set(week,group);
  }
  return [...byWeek.entries()].sort(([a],[b])=>b.localeCompare(a)).flatMap(([week,contribution])=>{
    const date=parseDate(week), cash=cashAllocationForWeek(date), rows=rowsForTuesday(date);
    const beforeByVehicle=new Map(cash.byVehicle);
    for(const [vehicleId,amount] of contribution.byVehicle) {
      beforeByVehicle.set(vehicleId,Math.max(0,(beforeByVehicle.get(vehicleId)||0)-amount));
    }
    const before=allocateExpenses(currentExpenses(rows,date),
      Math.max(0,cash.operational-contribution.operational),Math.max(0,cash.debtRecovery-contribution.debtRecovery),beforeByVehicle);
    const after=allocateExpenses(currentExpenses(rows,date),cash.operational,cash.debtRecovery,cash.byVehicle);
    return after.flatMap((expense,i)=>{
      const added=expense.assigned-before[i].assigned;
      if (added<=.005) return [];
      const status=expense.type==='remainder'?'Remanente':expense.assigned>=expense.need-.005?'Cubierto':'Parcial';
      return [{week,name:expense.name,added,status}];
    });
  });
}

function renderCollectionsActivityV3() {
  const card=$('collectionsActivity');
  if (!card || isCollectionsRole()) return;
  const movements=[];
  const vehicles=new Map(contractVehicles.map(v=>[v.id,v]));
  for (const [key,state] of Object.entries(paymentState)) {
    const [vehicleId,scheduled]=key.split('|'), vehicle=vehicles.get(vehicleId);
    for (const movement of state.movements||[]) {
      const source=movement.collectionSource;
      if (!source || source.centralStatus==='sent' || !movement.pagoId) continue;
      movements.push({...movement,registered:Date.parse(source.registeredAt),scheduled,vehicleId,vehicle:vehicle?.name||vehicleId,
        entity:vehicle?.entity||'',paid:state.status==='PAGADO'});
    }
  }
  card.hidden=!movements.length;
  if (card.hidden) return;
  movements.sort((a,b)=>b.registered-a.registered);
  const funding=collectionPersonalFundingV3(movements);
  const entities={PERSONAL:'Personal',CATA:'Cata',NEGOCIO:'Sociedad'};
  const total=movements.reduce((sum,item)=>sum+item.amount,0);
  $('collectionsActivityBody').innerHTML='<p><strong>'+money(total)+'</strong> en '+movements.length+' movimiento'+(movements.length===1?'':'s')+'</p>'+
    '<div class="table"><table><thead><tr><th>Vehículo</th><th>Cuota</th><th>Recibido</th><th>Monto</th><th>Estado de la cuota</th><th>Archivo de cuentas</th></tr></thead><tbody>'+
    movements.map(item=>'<tr><td>'+escapeHtmlV3(item.vehicle)+' · '+(entities[item.entity]||'')+'</td><td>'+fmtShort(item.scheduled)+
      '</td><td>'+fmtShort(item.date)+'</td><td>'+money(item.amount)+'</td><td>'+(item.paid?'Pagado':'Parcial')+'</td><td>'+
      (item.collectionSource.centralStatus==='confirmed'?'Envío pendiente':'Por confirmar')+'</td></tr>').join('')+'</tbody></table></div>'+
    (funding.length ? '<h3>Aportes a gastos personales en Flotilla</h3><div class="table"><table><thead><tr><th>Semana</th><th>Cuenta</th><th>Aporte</th><th>Estado actual</th></tr></thead><tbody>'+
      funding.map(item=>'<tr><td>'+fmtShort(item.week)+'</td><td>'+escapeHtmlV3(item.name)+'</td><td>'+money(item.added)+'</td><td>'+item.status+'</td></tr>').join('')+
      '</tbody></table></div>' : '');
  const button=$('collectionsActivityRead');
  button.textContent=movements.every(item=>item.collectionSource.centralStatus==='confirmed')
    ? 'Reintentar envío' : 'Confirmar y enviar';
  button.disabled=collectionsCentralSending;
  button.hidden=false;
  button.onclick=()=>sendReviewedCollections(movements,entities);
}

let collectionsCentralSending = false;

async function sendReviewedCollections(movements, entities) {
  if (collectionsCentralSending) return;
  collectionsCentralSending = true;
  const button=$('collectionsActivityRead'), status=$('collectionsActivityStatus');
  button.disabled=true;
  status.textContent='';
  const progress=startSaveProgress('Confirmando cobros');
  const groups=new Map(), errors=[];
  let completed=0;
  try {
    for (const movement of movements) {
      const {week}=paymentDistributionForMovement(movement.scheduled,movement.date,movement.entity);
      const key=movement.entity+'|'+week;
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(movement.pagoId);
    }
    for (const [key,ids] of groups) {
      const [entity,week]=key.split('|');
      const label=(entities[entity]||'Cobros')+' · '+fmtShort(week);
      progress.step('Actualizando el archivo de cuentas · '+label+'…');
      for (let offset=0;offset<ids.length;offset+=150) {
        const paymentIds=ids.slice(offset,offset+150);
        try {
          const result=await backend('confirmCollectionsCentral',{
            sessionToken:sessionStorage.getItem(SESSION_KEY),paymentIds
          });
          if (!result?.ok || !result.sent) throw new Error(result?.message || 'Quedó pendiente el envío.');
          completed+=paymentIds.length;
        } catch (error) {
          errors.push(label+' · '+(error.message||'Quedó pendiente el envío.'));
        }
      }
    }
    progress.step();
    await loadProductionData();
    renderAll();
  } catch (error) {
    errors.push('Recargá Flotilla para ver el estado actualizado.');
  } finally {
    collectionsCentralSending=false;
    button.disabled=false;
    progress.finish();
  }
  if (errors.length) status.textContent=errors.join(' ');
  else if (completed && $('collectionsActivity').hidden) {
    $('collectionsActivity').hidden=false;
    $('collectionsActivityBody').textContent='Se procesaron '+completed+' movimiento'+(completed===1?'':'s')+' para el archivo de cuentas.';
    button.hidden=true;
  }
}

let movementHistoryLimit = 10;
function movementHistoryRows(entity = 'PERSONAL') {
  return [...Object.entries(paymentState).flatMap(([key,st])=>(st.movements || []).map((m,index)=>({...m,key,index}))),...reversedMovements]
    .filter(m => m.entity ? m.entity === entity : contractVehicles.some(v => v.id === String(m.key || '').split('|')[0] && v.entity === entity))
    .sort((a,b)=>String(b.createdAt || b.date).localeCompare(String(a.createdAt || a.date)) || b.index-a.index);
}

function latestUberRunForMovementV5(movement) {
  const run = uberWeeksV3.find(week => week.id === movement.uberSemanaId);
  if (run && !uberWeeksV3.some(week => week.vehicleId === run.vehicleId && week.date > run.date)) return run;
}

function movementActionsV5(movement, showUber) {
  if (movement.reversed) return '<span>Reversado</span>';
  if (!movement.pagoId) return '';
  const isManual = String(movement.origin || 'MANUAL').toUpperCase() === 'MANUAL';
  if (!isManual && !showUber) return '';
  const id = escapeHtmlV3(movement.pagoId);
  const canReverseUber = backendCapabilities.reverseUberWeek && latestUberRunForMovementV5(movement);
  if (isCollectionsRole() && !isManual && !canReverseUber) return '';
  const label = isManual ? 'Reversar' : canReverseUber ? 'Reversar liquidación Uber' : 'Corregir desde Uber';
  return '<button type="button" class="light miniBtn" data-payment-id="'+id+'">'+label+'</button>';
}

function bindMovementActionsV5(container) {
  if (!container || container.dataset.actionsBound) return;
  container.dataset.actionsBound = '1';
  container.addEventListener('click', async event => {
    const button = event.target.closest('[data-payment-id]');
    if (!button || button.disabled) return;
    button.disabled = true;
    try {
      await reverseMovement(button.dataset.paymentId);
    } finally { button.disabled = false; }
  });
}

function renderMovementHistory(entity = 'PERSONAL', boxId = 'movementHistory', moreId = 'moreMovements') {
  const box=$(boxId); if(!box)return;
  const rows=movementHistoryRows(entity);
  box.innerHTML=rows.slice(0,movementHistoryLimit).map(m=>{
    const vehicleId=m.key.split('|')[0],v=contractVehicles.find(v=>v.id===vehicleId);
    return '<tr><td>'+escapeHtmlV3(v?.name || vehicleId)+'</td><td>'+fmtShort(m.reversed ? m.createdAt : m.date || m.createdAt)+'</td><td>'+fmtShort(m.key.split('|')[1])+'</td><td><b>'+money(m.amount)+'</b></td><td>'+movementActionsV5(m, entity==='PERSONAL')+'</td></tr>';
  }).join('') || '<tr><td colspan="5">No hay movimientos.</td></tr>';
  bindMovementActionsV5(box);
  $(moreId).hidden=rows.length<=movementHistoryLimit;
}
function applyReversalsV5(result) {
  const known = new Set(reversedMovements.map(m => m.pagoId));
  for (const movement of result.reversals || []) {
    if (!known.has(movement.pagoId)) {
      known.add(movement.pagoId);
      reversedMovements.push(movement);
    }
    const state = paymentState[movement.key];
    if (!state?.movements) continue;
    state.movements = state.movements.filter(m => m.pagoId !== movement.pagoId);
    if (!state.movements.length) {
      delete paymentState[movement.key];
      continue;
    }
    const last = state.movements.at(-1);
    state.received = state.movements.reduce((amount, m) => amount + m.amount, 0);
    state.realDate = last.date;
    state.pagoId = last.pagoId;
    state.paymentIds = state.movements.map(m => m.pagoId);
    state.status = state.received >= state.expected - .5 ? 'PAGADO' : 'PARCIAL';
  }
  if (result.uberSemanaId) uberWeeksV3 = uberWeeksV3.filter(week => week.id !== result.uberSemanaId);
}

async function reverseMovement(id) {
  const entry = Object.entries(paymentState).find(([, st]) => st.movements?.some(m => m.pagoId === id));
  const movement = entry?.[1].movements.find(m => m.pagoId === id);
  if (!movement) return;
  const isUber = String(movement.origin || 'MANUAL').toUpperCase() === 'UBER';
  const run = isUber ? latestUberRunForMovementV5(movement) : null;
  if (isUber && (!run || !backendCapabilities.reverseUberWeek)) return openUberFromWeekV3(entry[0].split('|')[0]);
  if (!isUber && !backendCapabilities.specificManualReversal) {
    return alert('Actualizá Apps Script para reversar abonos desde el historial.');
  }
  const question = isUber
    ? '¿Reversar la liquidación de Uber del '+fmtShort(run.date)+'? Se anularán todos los pagos que generó esa liquidación.'
    : '¿Reversar este abono de '+money(movement.amount)+' del '+fmtShort(movement.date)+'?';
  if (!confirm(question)) return;

  const progress = startSaveProgress('Reversando el pago');
  try {
    const r = await backend(isUber ? 'reverseUberWeek' : 'unmarkPayment', {
      sessionToken: sessionStorage.getItem(SESSION_KEY), pagoId: id, uberSemanaId: run?.id
    });
    progress.step();
    if (r.notFound) {
      await loadProductionData();
      renderAll();
    }
    if (!r.ok) throw new Error(r.detail || r.message || 'No se pudo reversar');
    if (selectedPaymentV3) closePaymentV3();
    applyReversalsV5(r);
    renderAll();
    try {
      await loadProductionData();
      renderAll();
      if ($('uber')?.classList.contains('active')) await loadPlanDashboardV3(true);
      else window.refreshPlanInBackgroundV34?.();
    } catch (_) {
      progress.finish();
      reportManagedPaymentSyncV5(r.globalDistribution);
      alert('La reversa quedó guardada. Recargá la página para traer el resto de los datos actualizados.');
      return;
    }
    progress.finish();
    reportManagedPaymentSyncV5(r.globalDistribution);
    if (r.alreadyReversed) return alert('La reversa ya estaba registrada. Se actualizó el historial.');
    if (r.globalDistribution?.ok) return alert('Pago reversado. La distribución del archivo global quedó actualizada.');
    if(r.globalAdjustment?.ok===false){
      const detail=(r.globalAdjustment.errors||[]).map(x=>x.cuentaId+': '+x.message).join('\n');
      alert((r.warning||'El pago se reversó, pero quedó pendiente revisar el archivo global.')+(detail?'\n\n'+detail:''));
    }else if(Number(r.globalAdjustment?.totalRemoved||0)>0){
      const moved=Array.isArray(r.globalAdjustment?.moved)?r.globalAdjustment.moved:[];
      if(moved.length){
        const detail=moved.map(x=>
          (x.cuentaId||x.centralAccountId)+': '+money(x.beforeBalance)+' → '+money(x.afterBalance)+' ('+(x.delta>=0?'+':'')+money(x.delta)+')'
        ).join('\n');
        alert('Pago reversado y archivo global restaurado.\n\n'+detail);
      }else{
        alert('Pago reversado. También se descontaron '+money(r.globalAdjustment.totalRemoved)+' de los aportes autorizados del archivo global.');
      }
    } else if (isUber && !r.globalDistribution) {
      alert('Liquidación de Uber reversada. Se actualizaron la cuota y el historial.');
    } else if (isCollectionsRole()) {
      alert('Abono reversado. Se actualizaron la cuota y el historial.');
    }
  } catch (error) {
    progress.finish();
    alert(error.message==='HTTP_401'
      ? 'El sitio rechazó la reversa (HTTP 401). Recargá Flotilla y volvé a iniciar sesión si te lo pide.'
      : error.message);
  } finally {
    progress.finish();
  }
}
document.addEventListener('DOMContentLoaded',()=>{
  $('moreMovements').onclick=()=>{movementHistoryLimit+=10;renderMovementHistory();};
  bindMovementActionsV5($('paymentHistory'));
});
