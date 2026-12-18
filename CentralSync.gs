/*
 * Base de Datos Flotilla · Aportes directos al archivo global de Drive
 *
 * El aporte se ejecuta después del pago y solo con autorización en la interfaz.
 * La Central lee el mismo archivo global; Flotilla no llama a su Apps Script.
 *
 * Script Properties: FLOTILLA_GLOBAL_SYNC_ENABLED=TRUE y, en pruebas,
 * FLOTILLA_GLOBAL_SPREADSHEET_ID=<copia distinta del archivo global>.
 */

var GLOBAL_ACCOUNTS_SPREADSHEET_ID_ = '1JzFD2DDcCNWebZQ9F3Xw_zztU_mBfjD4';

function globalSpreadsheetId_() {
  if (!isTestMode_()) return GLOBAL_ACCOUNTS_SPREADSHEET_ID_;
  var id = String(props_().getProperty('FLOTILLA_GLOBAL_SPREADSHEET_ID') || '').trim();
  if (!id || id === GLOBAL_ACCOUNTS_SPREADSHEET_ID_) {
    throw new Error('Pruebas: configurá una copia distinta del archivo global.');
  }
  return id;
}

function globalSyncReady_() {
  if (String(props_().getProperty('FLOTILLA_GLOBAL_SYNC_ENABLED') || '').toUpperCase() !== 'TRUE') return false;
  try { globalSpreadsheetId_(); return true; } catch (_) { return false; }
}

function authorizeCentralConnection() {
  var result = centralApiGetAccounts_();
  Logger.log(JSON.stringify(result));
  return result;
}

function syncCentralCurrentWeekNow() {
  return {ok:false, message:'Elegí una cuenta desde Flotilla para confirmar su sincronización.'};
}

function syncCentralAction_(body, device) {
  var weekDate = ymd_(body.weekDate) || centralCurrentTuesday_();
  var cuentaId = String(body.cuentaId || '').trim();
  if (!['casa','omoda','coopealianza','u','seguros','pago_deudas'].includes(cuentaId)) {
    return {ok:false, message:'Seleccioná una cuenta válida para sincronizar.'};
  }
  return syncCentralCurrentWeek_(device || 'system', weekDate, cuentaId);
}

function globalFundingStatusAction_(body, device) {
  var weekDate = ymd_(body.weekDate) || centralCurrentTuesday_();
  if (!globalSyncReady_()) {
    return {ok:true, disabled:true, weekDate:weekDate, items:[], message:'Aportes al archivo global desactivados.'};
  }

  var start = centralConfigValue_('CENTRAL_SYNC_START', '2026-09-29');
  if (start && weekDate < start) {
    return {ok:true, skipped:true, weekDate:weekDate, items:[]};
  }

  var model = centralBuildWeekModel_(weekDate);
  var mappings = centralActiveMappings_();
  var desired = centralDesiredItems_(model, mappings);
  var accountsResult = centralApiGetAccounts_();
  if (!accountsResult.ok) return {ok:false, weekDate:weekDate, items:[], message:accountsResult.error || 'No se pudo leer el archivo global.'};
  var accounts = accountsResult.accounts || [];

  var items = desired.map(function(item) {
    var centralId = String(item.map && item.map.CentralAccountID || '').trim();
    var desiredAmount = item.cuentaId === 'pago_deudas' ? centralRound_(item.desiredAmount) : centralRoundUp500_(item.desiredAmount);
    var appliedAmount = centralId ? centralGlobalSyncedAmount_(weekDate, item.syncKey, centralId) : 0;
    var account = centralFindAccount_(accounts, centralId);
    return {
      cuentaId:String(item.cuentaId || ''),
      syncKey:String(item.syncKey || ''),
      centralAccountId:centralId,
      desiredAmount:desiredAmount,
      appliedAmount:centralRound_(appliedAmount),
      pending:desiredAmount > appliedAmount + 0.005,
      currentBalance:account ? centralRound_(account.balance) : null
    };
  }).filter(function(item) {
    return item.desiredAmount > 0.005;
  });

  return {ok:true, weekDate:weekDate, items:items};
}

function syncCentralCurrentWeekSafe_(device, weekDate) {
  try {
    return syncCentralCurrentWeek_(device || 'system', weekDate || centralCurrentTuesday_());
  } catch (err) {
    log_('CENTRAL_SYNC', String(weekDate || 'current_week'), 'SYNC_ERROR', String(err && err.message || err), device || 'system');
    return {ok:false, message:String(err && err.message || err)};
  }
}

function syncCentralCurrentWeek_(device, weekDate, onlyAccount, lockAlreadyHeld, providedModel) {
  weekDate = ymd_(weekDate) || centralCurrentTuesday_();
  if (!globalSyncReady_()) return {ok:true, disabled:true, weekDate:weekDate, message:'Aportes al archivo global desactivados.'};
  var requestedAccounts = Array.isArray(onlyAccount) ? onlyAccount : [onlyAccount];
  if (!requestedAccounts.length || requestedAccounts.some(id => !['casa','omoda','coopealianza','u','seguros','pago_deudas'].includes(id))) {
    return {ok:false, weekDate:weekDate, message:'Falta seleccionar una cuenta para sincronizar.'};
  }

  var start = centralConfigValue_('CENTRAL_SYNC_START', '2026-09-29');
  if (start && weekDate < start) {
    return {ok:true, skipped:true, weekDate:weekDate, message:'Semana anterior al inicio de sincronización.'};
  }

  var lock = null;
  if (!lockAlreadyHeld) {
    lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) return {ok:false, busy:true, weekDate:weekDate, message:'Ya hay otra sincronización en proceso.'};
  }
  try {
    var model = providedModel || centralBuildWeekModel_(weekDate);
    var mappings = centralActiveMappings_();
    var desired = centralDesiredItems_(model, mappings).filter(function(item) {
      return requestedAccounts.includes(item.cuentaId);
    });
    if (!desired.length) return centralSummarizeResult_({ok:true, configured:true, weekDate:weekDate, results:[]});

    var snapshot = centralApiGetAccounts_();
    if (!snapshot.ok) throw new Error(snapshot.error || 'No se pudieron leer las cuentas del archivo global.');
    var accounts = snapshot.accounts || [];
    var results = [];

    desired.forEach(function(item) {
      var map = item.map;
      var centralId = String(map.CentralAccountID || '').trim();
      if (!centralId) {
        results.push({syncKey:item.syncKey, skipped:true, reason:'CentralAccountID vacío'});
        return;
      }

      var prior = centralSyncState_(weekDate, item.syncKey);
      var desiredAmount = item.cuentaId === 'pago_deudas' ? centralRound_(item.desiredAmount) : centralRoundUp500_(item.desiredAmount);
      var pending = prior && String(prior.LastStatus || prior.Status || '') === 'PENDING' && String(prior.OperationID || '');
      var syncedBefore = pending
        ? num_(prior.SyncedAmount)
        : centralGlobalSyncedAmount_(weekDate, item.syncKey, centralId);
      var delta = centralRound_(desiredAmount - syncedBefore);
      if (!pending && (Math.abs(delta) < 0.01 || (providedModel && delta < 0))) {
        results.push({syncKey:item.syncKey, centralAccountId:centralId, desiredAmount:desiredAmount, delta:0, status:'SIN_CAMBIOS'});
        return;
      }

      var account = centralFindAccount_(accounts, centralId);
      if (!account) {
        results.push({syncKey:item.syncKey, error:'Cuenta no encontrada en el archivo global: ' + centralId});
        return;
      }

      if (pending && Math.abs(num_(prior.DesiredAmount) - desiredAmount) > 0.005) {
        results.push({syncKey:item.syncKey, error:'Hay una operación pendiente de verificar; no se puede cambiar su monto todavía.'});
        return;
      }

      if (pending) {
        var check = centralApiGetOperation_(String(prior.OperationID));
        if (!check.ok) {
          results.push({syncKey:item.syncKey, error:check.error || 'No se pudo verificar la operación pendiente.'});
          return;
        }
        if (check.found) {
          var previousOperation = check.operation || {};
          if (String(previousOperation.accountId || '') !== centralId ||
              Math.abs(num_(previousOperation.movement) - num_(prior.LastDelta ?? prior.Delta)) > 0.005 ||
              Math.abs(num_(previousOperation.newBalance) - num_(prior.TargetBalance)) > 0.005) {
            results.push({syncKey:item.syncKey, error:'La operación registrada en Central no coincide; requiere revisión manual.'});
            return;
          }
          centralUpsertSyncState_(weekDate, item, desiredAmount, desiredAmount, num_(prior.LastDelta ?? prior.Delta), 'OK', prior);
          results.push({syncKey:item.syncKey, centralAccountId:centralId, desiredAmount:desiredAmount, delta:0, status:'RECUPERADA'});
          return;
        }
        if (Math.abs(num_(account.balance) - num_(prior.BeforeBalance)) > 0.005) {
          results.push({syncKey:item.syncKey, error:'El saldo del archivo global cambió durante una operación pendiente; requiere revisión manual.'});
          return;
        }
      }

      var beforeBalance = pending ? num_(prior.BeforeBalance) : num_(account.balance);
      var afterBalance = centralRound_(beforeBalance + delta);
      if (afterBalance < -0.01) {
        centralUpsertSyncState_(weekDate, item, desiredAmount, syncedBefore, delta, 'ERROR_SALDO_NEGATIVO');
        results.push({syncKey:item.syncKey, error:'La corrección dejaría saldo negativo en ' + centralId});
        return;
      }
      afterBalance = Math.max(0, afterBalance);

      var operationId = pending ? String(prior.OperationID) :
        'FLOTILLA_' + weekDate.replace(/-/g, '') + '_' + item.syncKey + '_' + Utilities.getUuid();
      var operation = {OperationID:operationId, BeforeBalance:beforeBalance, TargetBalance:afterBalance};
      if (!pending) {
        centralUpsertSyncState_(weekDate, item, desiredAmount, syncedBefore, delta, 'PENDING', operation);
        SpreadsheetApp.flush();
      }
      var updated = centralApiPost_({
        action:'updateBalance',
        id:centralId,
        balance:afterBalance,
        context:{
          type:'Fondeo automático Flotilla',
          operationId:operationId,
          expectedBalance:beforeBalance,
          month:weekDate.slice(0,7),
          week:weekDate
        }
      });

      if (!updated.ok) {
        // La respuesta puede perderse después de la escritura: se conserva
        // PENDING para verificar el historial del archivo global antes de reintentar.
        results.push({syncKey:item.syncKey, error:updated.error || 'No se pudo actualizar Central'});
        return;
      }

      account.balance = afterBalance;
      centralUpsertSyncState_(weekDate, item, desiredAmount, desiredAmount, delta, 'OK', operation);
      log_('CENTRAL_SYNC', operationId, 'SYNC_ACCOUNT', JSON.stringify({
        weekDate:weekDate,
        cuentaId:item.cuentaId,
        vehicleId:item.vehicleId,
        centralAccountId:centralId,
        beforeBalance:beforeBalance,
        delta:delta,
        afterBalance:afterBalance
      }), device);

      results.push({
        syncKey:item.syncKey,
        centralAccountId:centralId,
        desiredAmount:desiredAmount,
        beforeBalance:beforeBalance,
        delta:delta,
        newBalance:afterBalance,
        status:'OK'
      });
    });

    return centralSummarizeResult_({ok:true, configured:true, weekDate:weekDate, results:results});
  } finally {
    if (lock) lock.releaseLock();
  }
}

function centralSyncedAccountIdsForWeek_(weekDate) {
  var ss = SpreadsheetApp.openById(mainSpreadsheetId_());
  var sh = ss.getSheetByName('Central_Sync');
  if (!sh || sh.getLastRow() < 2) return [];
  var allowed = ['casa','omoda','coopealianza','u','seguros','pago_deudas'];
  var seen = {};
  return sheetObjects_(sh).filter(function(row) {
    if (ymd_(row.WeekDate) !== weekDate) return false;
    var cuentaId = String(row.CuentaID || '').trim();
    if (allowed.indexOf(cuentaId) < 0) return false;
    var active = Math.abs(num_(row.SyncedAmount)) > 0.005 || String(row.Status || '').toUpperCase() === 'PENDING';
    if (!active || seen[cuentaId]) return false;
    seen[cuentaId] = true;
    return true;
  }).map(function(row) {
    return String(row.CuentaID || '').trim();
  });
}

function reconcileGlobalAfterPaymentReversal_(device, scheduledDate, realDate, lockAlreadyHeld) {
  var allocation = centralPaymentDistribution_(scheduledDate, realDate);
  var weekDate = allocation.weekDate || centralCurrentTuesday_(ymd_(realDate));
  if (allocation.debtRecovery) {
    return {ok:true, weekDate:weekDate, results:[], totalRemoved:0, debtRecovery:true, message:'La reversa solo afecta Pago de deudas; no había aporte global que ajustar.'};
  }
  if (!globalSyncReady_()) {
    return {ok:true, disabled:true, weekDate:weekDate, results:[], totalRemoved:0, message:'Aportes al archivo global desactivados.'};
  }

  var accounts = centralSyncedAccountIdsForWeek_(weekDate);
  if (!accounts.length) {
    return {ok:true, weekDate:weekDate, results:[], totalRemoved:0, message:'No había aportes autorizados en esa semana.'};
  }

  var results = [], totalRemoved = 0, errors = [];
  accounts.forEach(function(cuentaId) {
    var response = syncCentralCurrentWeek_(device || 'system', weekDate, cuentaId, !!lockAlreadyHeld);
    results.push({cuentaId:cuentaId, response:response});
    totalRemoved += num_(response && response.totalRemoved);
    if (!response || response.ok === false || (response.results || []).some(function(r){return !!r.error;})) {
      errors.push({
        cuentaId:cuentaId,
        message:response && (response.message || (response.results || []).find(function(r){return r.error;})?.error) || 'No se pudo reconciliar.'
      });
    }
  });

  var moved = [];
  results.forEach(function(entry) {
    (entry.response && entry.response.moved || []).forEach(function(change) {
      moved.push({
        cuentaId:entry.cuentaId,
        centralAccountId:String(change.centralAccountId || ''),
        beforeBalance:centralRound_(change.beforeBalance),
        delta:centralRound_(change.delta),
        afterBalance:centralRound_(change.afterBalance)
      });
    });
  });

  return {
    ok:errors.length===0,
    weekDate:weekDate,
    accounts:accounts,
    results:results,
    moved:moved,
    totalRemoved:centralRound_(totalRemoved),
    errors:errors,
    message:errors.length ? 'El pago se reversó, pero uno o más aportes globales quedaron pendientes de revisión.' : 'Aportes globales reconciliados.'
  };
}

function centralSummarizeResult_(result) {
  var moved = (result.results || []).filter(function(r) {
    return r.status === 'OK' && Math.abs(num_(r.delta)) > 0.005;
  }).map(function(r) {
    var delta = centralRound_(r.delta);
    var after = centralRound_(r.newBalance);
    var before = r.beforeBalance !== undefined ? centralRound_(r.beforeBalance) : centralRound_(after - delta);
    return {
      syncKey:String(r.syncKey || ''),
      centralAccountId:String(r.centralAccountId || ''),
      beforeBalance:before,
      delta:delta,
      afterBalance:after
    };
  });
  result.moved = moved;
  result.totalAdded = centralRound_(moved.reduce(function(sum,r){return sum + Math.max(0,num_(r.delta));},0));
  result.totalRemoved = centralRound_(moved.reduce(function(sum,r){return sum + Math.max(0,-num_(r.delta));},0));
  result.totalNet = centralRound_(moved.reduce(function(sum,r){return sum + num_(r.delta);},0));
  return result;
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

function centralBuildWeekModel_(weekDate, ss, sources, review) {
  ss = ss || SpreadsheetApp.openById(mainSpreadsheetId_());
  if (!sources || !review) {
    const history = ss.getSheetByName('Historial').getDataRange().getValues().slice(1);
    sources = collectionPaymentSources_(history);
    review = collectionCentralReview_(history);
  }
  // Las cuentas de Personal se fondean desde ingresos de vehículos de Personal.
  var allPersonalVehicles = sheetObjects_(ss.getSheetByName('Vehiculos')).filter(v =>
    String(v.Entidad || 'PERSONAL').toUpperCase() === 'PERSONAL');
  var vehicles = allPersonalVehicles.filter(function(v) {
    var op = String(v.OperacionEstado || 'ACTIVO').toUpperCase();
    return op !== 'FINALIZADO' &&
      op !== 'CANCELADO' &&
      String(v.Estado || 'ACTIVO').toUpperCase() !== 'INACTIVO';
  });
  var personalVehicleIds = new Set(allPersonalVehicles.map(vehicle => String(vehicle.VehicleID)));
  var plans = plansWithExternalSchedule_(vehicles,sheetObjects_(ss.getSheetByName('Plan_Pagos')));
  var rows = centralScheduledRows_(vehicles, plans, weekDate, true, readQuotaAdjustments_(ss));

  const scheduledVehicleIds = new Set(vehicles.map(vehicle=>String(vehicle.VehicleID)));
  const accountRows = sheetObjects_(ss.getSheetByName('Cuentas'));
  const restrictedVehicleIds = new Set(accountRows.filter(a =>
    String(a.Entidad || 'PERSONAL').toUpperCase() === 'PERSONAL' &&
    String(a.Activa || '').toUpperCase() !== 'FALSE' &&
    (!a.VigenteDesde || weekDate >= ymd_(a.VigenteDesde)) &&
    (!a.VigenteHasta || weekDate <= ymd_(a.VigenteHasta))).map(a => String(a.VehiculoOrigen || '').trim()).filter(Boolean));
  var personalPayments = sheetObjects_(ss.getSheetByName('Pagos_Reales')).filter(function(payment) {
    const vehicleId = String(payment.VehicleID || '');
    return (scheduledVehicleIds.has(vehicleId) || (personalVehicleIds.has(vehicleId) && restrictedVehicleIds.has(vehicleId))) &&
      paymentEligibleForCentral_(payment,sources,review);
  });
  var cash = centralCashAllocationForWeek_(personalPayments, weekDate);
  var available = cash.operational;
  var automaticIVA = rows.reduce(function(sum,r) { return sum + num_(r.iva); }, 0);
  var automaticInsurance = rows.reduce(function(sum,r) { return sum + num_(r.insurance); }, 0);

  var accounts = accountRows.filter(function(a) {
    var from = ymd_(a.VigenteDesde), to = ymd_(a.VigenteHasta);
    var entity = String(a.Entidad || 'PERSONAL').toUpperCase();
    return entity === 'PERSONAL' &&
      (!from || weekDate >= from) &&
      (!to || weekDate <= to) &&
      String(a.Activa || '').toUpperCase() !== 'FALSE';
  }).map(function(a) {
    var id = String(a.CuentaID || '');
    var type = String(a.Tipo || 'SEMANAL').toUpperCase();
    var need = 0;
    const sourceVehicleId = String(a.VehiculoOrigen || '').trim();
    if (sourceVehicleId && type === 'SEMANAL') {
      need = installmentReserveForTuesday(num_(a.Monto),num_(a.CuotasMensuales),ymd_(a.VigenteDesde),new Date(weekDate+'T00:00:00Z'));
    } else if (id === 'iva') need = automaticIVA;
    else if (id === 'seguros') need = automaticInsurance;
    else if (type === 'SEMANAL') need = (id === 'casa' && centralIsFifthTuesday_(new Date(weekDate + 'T00:00:00Z'))) ? 0 : num_(a.Monto);
    return {
      id:id,
      type:type,
      sourceVehicleId,
      need:need,
      assigned:0,
      priority:String(a.Prioridad || 'BAJA').toUpperCase(),
      order:num_(a.Orden || 99)
    };
  });

  var priorityRank = {CRITICA:0, MEDIA:1, BAJA:2};
  var regular = accounts.filter(function(a){return a.type !== 'REMANENTE';}).sort(function(a,b){
    var ar = priorityRank[a.priority] == null ? 2 : priorityRank[a.priority];
    var br = priorityRank[b.priority] == null ? 2 : priorityRank[b.priority];
    return ar - br || a.order - b.order;
  });
  var remaining = available, threshold = 0;
  const reserves = new Map();
  for (const account of regular.filter(a=>a.sourceVehicleId)) {
    const vehicle = account.sourceVehicleId;
    const reserved = reserves.get(vehicle) || 0;
    const source = Math.max(0, (cash.byVehicle.get(vehicle) || 0) - reserved);
    account.assigned = Math.min(account.need, remaining, source);
    reserves.set(vehicle,reserved+account.assigned);
    remaining -= account.assigned;
  }
  regular.filter(a=>!a.sourceVehicleId).forEach(function(a) {
    threshold += a.need;
    a.fundingThreshold = threshold;
    a.assigned = Math.min(a.need, remaining);
    remaining -= a.assigned;
  });
  var rem = accounts.find(function(a){return a.type === 'REMANENTE';});
  if (rem) {
    rem.need = Math.max(0, remaining + cash.debtRecovery);
    rem.assigned = Math.max(0, remaining + cash.debtRecovery);
  }

  return {weekDate:weekDate, rows:rows, accounts:accounts, payments:personalPayments, reserves, available:cash.total, operationalAvailable:cash.operational, debtRecovery:cash.debtRecovery};
}
function syncConfirmedPersonalCollections_(main, week, ids, sources, review, actor) {
  if (!globalSyncReady_()) return {ok:false,message:'Los aportes al archivo global están desactivados.'};
  const model = centralBuildWeekModel_(week,main,sources,review);
  const selected = new Set(ids);
  const accounts = model.accounts.filter(account => centralFullyFunded_(account) &&
    ['casa','omoda','coopealianza','u','seguros','pago_deudas'].includes(account.id));
  let available = 0;
  const funded = new Set(), reserves = new Map(model.reserves);
  model.payments.slice().sort((a,b) => managedGlobalRegisteredAt_(a)-managedGlobalRegisteredAt_(b)).forEach(payment => {
    const {weekDate,debtRecovery} = centralPaymentDistribution_(payment.FechaProgramada,payment.FechaReal||payment.CreatedAt);
    if (weekDate !== week || debtRecovery) return;
    const before = available;
    const amount = num_(payment.MontoRecibido), vehicleId = String(payment.VehicleID || '');
    const withheld = Math.min(amount,reserves.get(vehicleId) || 0);
    reserves.set(vehicleId,(reserves.get(vehicleId) || 0)-withheld);
    available += amount-withheld;
    if (!selected.has(String(payment.PagoID))) return;
    accounts.forEach(account => {
      if (Math.min(available,account.fundingThreshold) - Math.max(before,account.fundingThreshold-account.need) > .005) {
        funded.add(account.id);
      }
    });
  });
  if (week >= '2026-12-15' && accounts.some(a=>a.id==='pago_deudas')) funded.add('pago_deudas');
  if (!funded.size) return {ok:true,message:'Confirmado. Estos cobros no completan un aporte vinculado para esta semana.'};
  return syncCentralCurrentWeek_(actor,week,[...funded],true,model);
}

function centralPreviousCalendarMonthDate_(date) {
  var d = new Date(date);
  var firstTarget = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  var lastDay = new Date(Date.UTC(firstTarget.getUTCFullYear(), firstTarget.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(firstTarget.getUTCFullYear(), firstTarget.getUTCMonth(), Math.min(d.getUTCDate(), lastDay)));
}
function centralPaymentDistribution_(scheduledDate, realDate, entity) {
  // Las cuotas personales pertenecen a la semana programada, sin límite de antigüedad.
  if (!entity || entity === 'PERSONAL') {
    var due = ymd_(scheduledDate);
    return {weekDate:due ? centralCurrentTuesday_(due) : '',debtRecovery:false};
  }
  var scheduled = ymd_(scheduledDate), real = ymd_(realDate);
  if (!scheduled || !real) return {weekDate:'',debtRecovery:false};
  var scheduledObj = new Date(scheduled + 'T00:00:00Z');
  var realObj = new Date(real + 'T00:00:00Z');
  var debtRecovery = scheduledObj < centralPreviousCalendarMonthDate_(realObj);
  return {
    weekDate:centralCurrentTuesday_(debtRecovery ? real : scheduled),
    debtRecovery:debtRecovery
  };
}
function centralCashAllocationForWeek_(payments, weekDate) {
  var result = {operational:0,debtRecovery:0,total:0,byVehicle:new Map()};
  payments.forEach(function(p) {
    var allocation = centralPaymentDistribution_(p.FechaProgramada, p.FechaReal || p.CreatedAt);
    if (allocation.weekDate !== weekDate) return;
    var amount = num_(p.MontoRecibido);
    if (allocation.debtRecovery) result.debtRecovery += amount;
    else {
      result.operational += amount;
      const id = String(p.VehicleID || '');
      result.byVehicle.set(id,(result.byVehicle.get(id)||0)+amount);
    }
  });
  result.total = result.operational + result.debtRecovery;
  return result;
}
function centralCashReceivedForWeek_(payments,start,end) {
  var startDate = new Date(String(start) + 'T00:00:00Z');
  startDate.setUTCDate(startDate.getUTCDate() + 1);
  var weekDate = Utilities.formatDate(startDate,'UTC','yyyy-MM-dd');
  return centralCashAllocationForWeek_(payments,weekDate).total;
}

function centralDesiredItems_(model, mappings) {
  var out = [];

  ['casa','omoda','coopealianza','u','pago_deudas'].forEach(function(cuentaId) {
    if (cuentaId === 'pago_deudas' && model.weekDate < '2026-12-15') return;
    var expense = model.accounts.find(function(a){return a.id === cuentaId;});
    var map = mappings.find(function(m){
      return String(m.CuentaID || '') === cuentaId && !String(m.VehicleID || '');
    });
    // La copia existente no tenía Cuentas casa en Central_Map.
    if (cuentaId === 'pago_deudas') map = {SyncKey:'golpes_prestamo',CuentaID:cuentaId,CentralAccountID:'golpes_prestamo'};
    if (!map && cuentaId === 'casa') map = {SyncKey:'casa',CuentaID:'casa',CentralAccountID:'cuentas_casa'};
    if (map && cuentaId === 'u') {
      var weekNumber = Math.ceil(Number(String(model.weekDate || '').slice(8,10)) / 7);
      if (weekNumber < 1 || weekNumber > 5) return;
      map = Object.assign({}, map, {CentralAccountID:'semana_' + weekNumber});
    }
    if (expense && map) {
      out.push({
        syncKey:String(map.SyncKey || cuentaId),
        cuentaId:cuentaId,
        vehicleId:'',
        desiredAmount:centralFullyFunded_(expense) ? num_(expense.need) : 0,
        map:map
      });
    }
  });

  var insurance = model.accounts.find(function(a){return a.id === 'seguros';});
  var assignedInsurance = centralFullyFunded_(insurance) ? num_(insurance.need) : 0;
  var totalInsurance = model.rows.reduce(function(sum,r){return sum + num_(r.insurance);},0);
  if (totalInsurance <= 0) return out;

  var mappedNeed = 0;
  model.rows.forEach(function(row) {
    var map = mappings.find(function(m){
      return String(m.CuentaID || '') === 'seguros' &&
             String(m.Modo || '').toUpperCase() === 'INSURANCE' &&
             String(m.VehicleID || '') === String(row.vehicleId);
    });
    if (!map || num_(row.insurance) <= 0) return;
    mappedNeed += num_(row.insurance);
    out.push({
      syncKey:String(map.SyncKey || ('seguro_' + row.vehicleId)),
      cuentaId:'seguros',
      vehicleId:String(row.vehicleId),
      desiredAmount:centralRound_(assignedInsurance * num_(row.insurance) / totalInsurance),
      map:map
    });
  });

  // El seguro del S1 no existe como cuenta en Central. La porción de Seguros
  // que no tiene subcuenta de vehículo alimenta Spark Celeste mientras este
  // todavía no tiene plan propio en Flotilla.
  var excessNeed = Math.max(0, totalInsurance - mappedNeed);
  var excessMap = mappings.find(function(m){
    return String(m.CuentaID || '') === 'seguros' && String(m.Modo || '').toUpperCase() === 'INSURANCE_EXCESS';
  });
  if (excessMap && excessNeed > 0.005) {
    out.push({
      syncKey:String(excessMap.SyncKey || 'seguro_sparkceleste'),
      cuentaId:'seguros',
      vehicleId:'',
      desiredAmount:centralRound_(assignedInsurance * excessNeed / totalInsurance),
      map:excessMap
    });
  }

  return out;
}

function centralFullyFunded_(account) {
  return !!account && num_(account.need) > 0.005 &&
    num_(account.assigned) >= num_(account.need) - 0.005;
}

function centralDefaultInsurance_(vehicle) {
  return String(vehicle.Frecuencia || '').toUpperCase() === 'QUINCENAL_15_FIN_MES' ? 10000 : 5000;
}

function centralSpecialDatesForWindow_(vehicle, start, end) {
  var result = [];
  var cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  var hardStart = ymd_(vehicle.FechaInicio), hardEnd = ymd_(vehicle.FechaFin);
  while (cursor <= end) {
    var y = cursor.getUTCFullYear(), m = cursor.getUTCMonth();
    var last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    [15,last].forEach(function(day) {
      var d = new Date(Date.UTC(y,m,day));
      var iso = Utilities.formatDate(d,'UTC','yyyy-MM-dd');
      if (d >= start && d <= end && (!hardStart || iso >= hardStart) && (!hardEnd || iso <= hardEnd)) result.push(iso);
    });
    cursor = new Date(Date.UTC(y,m+1,1));
  }
  return result;
}

function centralCurrentTuesday_(date) {
  var parts = (date ? ymd_(date) : Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd')).split('-').map(Number);
  var d = new Date(Date.UTC(parts[0], parts[1]-1, parts[2]));
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7 + 1);
  return Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
}

function centralIsFifthTuesday_(date) {
  return Math.floor((date.getUTCDate() - 1) / 7) + 1 >= 5;
}

function centralConfigValue_(key, fallback) {
  var ss = SpreadsheetApp.openById(mainSpreadsheetId_());
  var rows = sheetObjects_(ss.getSheetByName('Config'));
  var hit = rows.find(function(r){return String(r.Clave || '') === String(key);});
  return hit && hit.Valor !== '' && hit.Valor != null ? String(hit.Valor) : fallback;
}

function centralActiveMappings_() {
  var ss = SpreadsheetApp.openById(mainSpreadsheetId_());
  return sheetObjects_(ss.getSheetByName('Central_Map')).filter(function(r){return bool_(r.Activo) && String(r.Modo || '').toUpperCase() !== 'ENTIDAD';});
}

function centralSyncState_(weekDate, syncKey) {
  var ss = SpreadsheetApp.openById(mainSpreadsheetId_());
  var sh = ss.getSheetByName('Central_Sync');
  if (!sh) return null;
  var key = String(weekDate) + '|' + String(syncKey);
  return sheetObjects_(sh).find(function(r){return String(r.StateKey || '') === key;}) || null;
}

function centralUpsertSyncState_(weekDate, item, desired, synced, delta, status, operation) {
  var ss = SpreadsheetApp.openById(mainSpreadsheetId_());
  var sh = ss.getSheetByName('Central_Sync');
  if (!sh) throw new Error('Falta la hoja Central_Sync para registrar la operación.');
  var values = sh.getDataRange().getValues();
  var headers = values[0].map(String), idx = {};
  if (headers.length < 13) {
    sh.getRange(1,11,1,3).setValues([['OperationID','BeforeBalance','TargetBalance']]);
    values = sh.getDataRange().getValues();
    headers = values[0].map(String);
  }
  headers.forEach(function(h,i){idx[h]=i;});
  var key = String(weekDate) + '|' + String(item.syncKey), row = -1;
  for (var r=1;r<values.length;r++) {
    if (String(values[r][idx.StateKey]) === key) {row=r+1;break;}
  }
  operation = operation || {};
  var data = [
    key,weekDate,item.cuentaId,item.vehicleId,String(item.map.CentralAccountID || ''),
    desired,synced,delta,status,new Date(),
    String(operation.OperationID || ''),num_(operation.BeforeBalance),num_(operation.TargetBalance)
  ];
  if (row < 0) sh.appendRow(data);
  else sh.getRange(row,1,1,data.length).setValues([data]);
}

// Estos nombres se conservan para el cálculo existente; todas las operaciones
// leen y escriben el archivo global directamente, sin llamadas HTTP a Central.
function centralGlobalSheets_() {
  var ss = SpreadsheetApp.openById(globalSpreadsheetId_());
  var accounts = ss.getSheetByName('Cuentas mensuales');
  var history = ss.getSheetByName('Historial');
  if (!accounts || !history) throw new Error('Faltan Cuentas mensuales o Historial en el archivo global.');
  return {accounts:accounts,history:history};
}

function centralGlobalAccount_(sheet, id) {
  var last = sheet.getLastRow();
  if (last < 4) return null;
  var rows = sheet.getRange(4,1,last-3,5).getValues();
  var key = String(id || '').trim().toLowerCase();
  for (var i=0;i<rows.length;i++) {
    if (String(rows[i][3] || '').trim().toLowerCase() === key &&
        String(rows[i][2] || '').trim().toLowerCase() === 'cuenta') {
      return {row:i+4,id:String(rows[i][3]),name:String(rows[i][0]),balance:num_(rows[i][1])};
    }
  }
  return null;
}

function centralGlobalSyncedAmount_(weekDate, syncKey, centralId) {
  try {
    var history = centralGlobalSheets_().history, last = history.getLastRow();
    if (last < 2) return 0;
    var rows = history.getRange(2,1,last-1,10).getValues();
    var prefix = 'FLOTILLA_' + String(weekDate || '').replace(/-/g,'') + '_' + String(syncKey || '') + '_';
    var accountKey = String(centralId || '').trim().toLowerCase();
    return centralRound_(rows.reduce(function(sum,row) {
      var operationId = String(row[1] || '');
      var accountId = String(row[4] || '').trim().toLowerCase();
      if (operationId.indexOf(prefix) !== 0 || accountId !== accountKey) return sum;
      return sum + num_(row[6]);
    },0));
  } catch (e) {
    throw new Error('No se pudo verificar el historial real del archivo global: ' + String(e && e.message || e));
  }
}

function centralApiGetOperation_(operationId) {
  try {
    var history = centralGlobalSheets_().history, last = history.getLastRow();
    if (last < 2) return {ok:true,found:false};
    var ids = history.getRange(2,2,last-1,1).getValues();
    for (var i=ids.length-1;i>=0;i--) {
      if (String(ids[i][0] || '') !== String(operationId)) continue;
      var row = history.getRange(i+2,5,1,4).getValues()[0];
      return {ok:true,found:true,operation:{accountId:String(row[0]),movement:num_(row[2]),newBalance:num_(row[3])}};
    }
    return {ok:true,found:false};
  } catch (e) { return {ok:false,error:String(e && e.message || e)}; }
}

function centralApiGetAccounts_() {
  try {
    var sheet = centralGlobalSheets_().accounts, last = sheet.getLastRow();
    if (last < 4) return {ok:true,accounts:[]};
    return {ok:true,accounts:sheet.getRange(4,1,last-3,5).getValues()
      .filter(function(r){return String(r[3] || '') && String(r[2] || '').toLowerCase() === 'cuenta';})
      .map(function(r){return {id:String(r[3]),name:String(r[0]),balance:num_(r[1])};})};
  } catch (e) { return {ok:false,error:String(e && e.message || e)}; }
}

function centralApiPost_(payload) {
  try {
    if (payload.action !== 'updateBalance') return {ok:false,error:'Solo se permite sumar a una cuenta existente.'};
    var sheets = centralGlobalSheets_();
    var account = centralGlobalAccount_(sheets.accounts,payload.id);
    if (!account) return {ok:false,error:'Cuenta no encontrada en el archivo global: ' + payload.id};
    var ctx = payload.context || {};
    if (!ctx.operationId || !isFinite(Number(payload.balance))) return {ok:false,error:'Operación o saldo inválido.'};
    var previous = centralApiGetOperation_(ctx.operationId);
    if (!previous.ok) return previous;
    if (previous.found) return {ok:true,alreadyApplied:true,balance:account.balance};
    if (Math.abs(account.balance - num_(ctx.expectedBalance)) > 0.005) {
      return {ok:false,error:'El saldo del archivo global cambió; recargá antes de aplicar el aporte.'};
    }
    var target = centralRound_(payload.balance), movement = centralRound_(target-account.balance);
    if (target < 0 || Math.abs(movement) < 0.005) return {ok:false,error:'El movimiento no cambia un saldo válido.'};
    sheets.accounts.getRange(account.row,2).setValue(target);
    sheets.history.appendRow([new Date(),ctx.operationId,'Aporte Flotilla',account.name,account.id,
      account.balance,movement,target,String(ctx.month || ''),String(ctx.week || '')]);
    SpreadsheetApp.flush();
    return {ok:true,balance:target,movement:movement};
  } catch (e) { return {ok:false,error:String(e && e.message || e)}; }
}

function centralFindAccount_(accounts, id) {
  var key = String(id || '').trim().toLowerCase();
  return (accounts || []).find(function(a){return String(a.id || '').trim().toLowerCase() === key;}) || null;
}

function centralRound_(value) {
  return Math.round(num_(value) * 100) / 100;
}

function centralRoundUp500_(value) {
  var amount = Math.max(0, centralRound_(value));
  return Math.ceil((amount - 0.000001) / 500) * 500;
}

function centralScheduledRows_(vehicles, plans, weekDate, includeDannyPlan, adjustments) {
  adjustments=adjustments||[];
  var weekStart = new Date(weekDate + 'T00:00:00Z');
  weekStart.setUTCDate(weekStart.getUTCDate() - 1);
  var weekEnd = new Date(weekStart.getTime());
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 6);
  var rows = [];

  vehicles.forEach(function(v) {
    var vehicleId = String(v.VehicleID || '');
    if (includeDannyPlan && vehicleId === DANNY_VEHICLE_ID_ && bool_(v.PlanIntegracionActiva)) {
      dannyPlanRows_().rows.forEach(function(row) {
        var date = new Date(row.date+'T00:00:00Z');
        if (date < weekStart || date > weekEnd) return;
        rows.push({vehicleId:vehicleId,date:row.date,amount:row.amount,iva:row.amount*0.13,
          insurance:row.deferred?0:centralDefaultInsurance_(v)});
      });
      return;
    }
    var vPlans = plans.filter(function(p) { return String(p.VehicleID || '') === vehicleId; });
    if (vPlans.length) {
      vPlans.forEach(function(p) {
        var date = ymd_(p.FechaProgramada);
        if (!date) return;
        var d = new Date(date + 'T00:00:00Z');
        if (d < weekStart || d > weekEnd) return;
        rows.push({
          vehicleId:vehicleId,
          date:date,
          amount:num_(p.PlanExterno ? p.CuotaTotal : p.CuotaTotal || v.CuotaSemanal),
          iva:num_(p.PlanExterno ? p.IVA : p.IVA || num_(p.CuotaTotal || v.CuotaSemanal) * 0.13),
          insurance:num_(p.PlanExterno ? p.Seguro : p.Seguro || centralDefaultInsurance_(v))
        });
      });
      return;
    }

    var frequency = String(v.Frecuencia || 'SEMANAL').toUpperCase();
    if (frequency === 'QUINCENAL_15_FIN_MES') {
      centralSpecialDatesForWindow_(v, weekStart, weekEnd).forEach(function(date) {
        rows.push({
          vehicleId:vehicleId,
          date:date,
          amount:num_(v.CuotaSemanal),
          iva:num_(v.CuotaSemanal) * 0.13,
          insurance:centralDefaultInsurance_(v)
        });
      });
      return;
    }

    var start = ymd_(v.FechaInicio), end = ymd_(v.FechaFin);
    if (!start || !end) return;
    var d = new Date(start + 'T00:00:00Z');
    var finish = new Date(end + 'T00:00:00Z');
    while (d < weekStart) d.setUTCDate(d.getUTCDate() + 7);
    while (d <= weekEnd && d <= finish) {
      var date = Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
      rows.push({
        vehicleId:vehicleId,
        date:date,
        amount:num_(v.CuotaSemanal),
        iva:num_(v.CuotaSemanal) * 0.13,
        insurance:centralDefaultInsurance_(v)
      });
      d.setUTCDate(d.getUTCDate() + 7);
    }
  });

  if (!adjustments.length) return rows;
  const first=Utilities.formatDate(weekStart,'UTC','yyyy-MM-dd'), last=Utilities.formatDate(weekEnd,'UTC','yyyy-MM-dd');
  const ends=new Map(), overrides=new Map(), ids=new Set(vehicles.map(v=>String(v.VehicleID)));
  adjustments.forEach(row=>{
    const vehicleId=String(row.VehicleID), date=ymd_(row.FechaProgramada);
    if (!ids.has(vehicleId) || !date) return;
    const end=ymd_(row.FinOriginal);
    if (end) ends.set(vehicleId,end);
    if (date<first || date>last) return;
    overrides.set(vehicleId+'|'+date,{vehicleId,date,amount:num_(row.CuotaTotal),iva:num_(row.IVA),insurance:num_(row.Seguro)});
  });
  return rows.filter(row=>(!ends.has(row.vehicleId)||row.date<=ends.get(row.vehicleId)) &&
    !overrides.has(row.vehicleId+'|'+row.date)).concat([...overrides.values()]);
}

/*
 * Entity balances are owned by Centro de Cuentas. Flotilla sends only the
 * difference between the allocated amount and what Centro already received.
 */
const MANAGED_GLOBAL_OWNERS_ = {CATA:'cata', NEGOCIO:'sociedad'};
const MANAGED_GLOBAL_STATE_HEADERS_ = ['Entidad','Semana','CuentaFlotilla','CuentaCentral','AplicadoCentimos','PendienteCentimos','OperacionID'];

function managedEntity_(vehicle) {
  const entity = String(vehicle && vehicle.Entidad || '').toUpperCase();
  return Object.prototype.hasOwnProperty.call(MANAGED_GLOBAL_OWNERS_, entity) ? entity : '';
}

function managedGlobalWeek_(payment) {
  return centralPaymentDistribution_(payment.FechaProgramada, payment.FechaReal || payment.CreatedAt, 'MANAGED').weekDate;
}

function managedGlobalAction_(body) {
  const entity = managedEntity_({Entidad:body.entidad});
  if (!entity) return {ok:false,message:'Seleccioná Cata o Sociedad.'};
  return managedGlobalSyncSafe_(SpreadsheetApp.openById(mainSpreadsheetId_()), entity, []) ||
    {ok:false, entity, message:'Guardá un abono para iniciar la sincronización.'};
}

function managedGlobalSyncSafe_(main, entity, weeks, savedAt) {
  if (!entity) return null;
  const errorResult = (message, detail) => ({ok:false, entity, message, detail});
  try {
    const prefix = isTestMode_() ? 'FLOTILLA_TEST_CENTRO_' : 'FLOTILLA_CENTRO_';
    let start = props_().getProperty(prefix+'INICIO');
    if (!start && !savedAt) return null;
    if (!start) {
      // Save the cutover before talking to Centro, so a failed connection
      // cannot exclude this first abono when the sync is retried.
      start = new Date(savedAt).toISOString();
      props_().setProperty(prefix+'INICIO', start);
    }
    const {url, token} = managedGlobalCredentials_();
    const settings = {url, token, owner:MANAGED_GLOBAL_OWNERS_[entity], start:new Date(start).getTime()};
    if (!Number.isFinite(settings.start)) throw new Error('La fecha de inicio del enlace no es válida.');
    return managedGlobalSync_(main, entity, weeks, settings);
  } catch (error) {
    const detail = String(error && error.message || error);
    log_('CENTRAL_SYNC', entity, 'MANAGED_SYNC_ERROR', detail);
    return errorResult('La distribución quedó pendiente. Se reintentará al guardar otro abono de esta vista.', detail);
  }
}

function managedGlobalCredentials_() {
  const prefix = isTestMode_() ? 'FLOTILLA_TEST_CENTRO_' : 'FLOTILLA_CENTRO_';
  const url = String(props_().getProperty(prefix+'URL') || '').trim();
  const token = String(props_().getProperty(prefix+'TOKEN') || '').trim();
  if (!url || !token) throw new Error('Falta configurar FLOTILLA_CENTRO_URL y FLOTILLA_CENTRO_TOKEN en Apps Script.');
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) {
    throw new Error('La URL de Centro de Cuentas debe ser la dirección publicada de Apps Script.');
  }
  if (isTestMode_() && (!props_().getProperty('FLOTILLA_CENTRO_URL') || url === props_().getProperty('FLOTILLA_CENTRO_URL'))) {
    throw new Error('Configurá primero la URL de producción y usá una implementación de Centro de Cuentas distinta para las pruebas.');
  }
  return {prefix, url, token};
}

function verificarEnlaceCentroCuentas() {
  const {url, token} = managedGlobalCredentials_();
  const main = SpreadsheetApp.openById(mainSpreadsheetId_());
  const accounts = sheetObjects_(main.getSheetByName('Cuentas'));
  const expectedSheets = {CATA:'Cuentas mensuales Cata', NEGOCIO:'Cuentas sociedad'};
  const results = Object.entries(MANAGED_GLOBAL_OWNERS_).map(([entity, owner]) => {
    const result = managedGlobalRequest_({url,token,owner}, 'getEntityOverview');
    if (result.owner !== owner || result.sheetName !== expectedSheets[entity]) {
      throw new Error('Centro de Cuentas devolvió una pestaña inesperada para '+owner+'.');
    }
    const centralIds = new Set((result.accounts || [])
      .filter(account => account.type === 'cuenta')
      .map(account => String(account.id || '').trim().toLowerCase()));
    const mapping = managedGlobalDestinations_(main, entity);
    const missing = [];
    let confirmed = 0;
    accounts.filter(account => managedEntity_(account) === entity && account.CuentaID &&
      String(account.Activa).toUpperCase() !== 'FALSE' &&
      !(entity === 'CATA' && account.CuentaID === 'mami')).forEach(account => {
      const destinations = mapping.get(String(account.CuentaID)) || [];
      const invalid = destinations.filter(id => !centralIds.has(id));
      confirmed += destinations.length - invalid.length;
      if (!destinations.length || invalid.length) {
        missing.push(String(account.Nombre || account.CuentaID) +
          (invalid.length ? ' (destino no encontrado: '+invalid.join(', ')+')' : ' (sin enlace)'));
      }
    });
    Logger.log(result.sheetName+' · '+confirmed+' destinos confirmados' +
      (missing.length ? ' · Pendientes: '+missing.join(', ') : ' · Sin pendientes'));
    return {sheet:result.sheetName, confirmed, missing};
  });
  return {ok:results.every(item => !item.missing.length), results};
}

function managedGlobalRequest_(settings, action, payload) {
  let response;
  try {
    response = payload
      ? UrlFetchApp.fetch(settings.url, {
        method:'post', contentType:'application/json', muteHttpExceptions:true,
        payload:JSON.stringify(Object.assign({},payload,{action,token:settings.token,owner:settings.owner}))
      })
      : UrlFetchApp.fetch(settings.url+'?action='+encodeURIComponent(action)+'&owner='+encodeURIComponent(settings.owner)+'&token='+encodeURIComponent(settings.token),
        {muteHttpExceptions:true});
  } catch (_) {
    throw new Error('No se pudo contactar a Centro de Cuentas. Revisá la autorización de Apps Script.');
  }
  let result;
  try { result = JSON.parse(response.getContentText()); } catch (_) {
    throw new Error('Centro de Cuentas no devolvió una respuesta válida. Revisá la URL y los permisos de la implementación.');
  }
  if (response.getResponseCode() !== 200 || result?.ok !== true) {
    const reason = String(result?.error || result?.message || 'Centro de Cuentas rechazó el movimiento.');
    throw new Error(reason.split(settings.token).join('[oculto]'));
  }
  return result;
}

function managedGlobalAllocated_(accounts, iva, week, cash) {
  const priority = {CRITICA:0, MEDIA:1, BAJA:2};
  const regular = accounts.filter(a => a.Tipo !== 'REMANENTE').sort((a,b) =>
    (priority[a.Prioridad] ?? 2) - (priority[b.Prioridad] ?? 2) ||
    num_(a.Orden || 99) - num_(b.Orden || 99));
  const monthDays = new Date(Date.UTC(Number(week.slice(0,4)), Number(week.slice(5,7)), 0)).getUTCDate();
  const tuesdays = Math.ceil((monthDays - (Number(week.slice(8,10)) - 1) % 7) / 7);
  let remaining = cash.operational;
  const assigned = new Map();
  regular.forEach(a => {
    const need = a.Tipo === 'AUTOMATICO_PLAN' ? iva :
      Math.round(num_(a.Monto) * 100 / (a.Periodicidad === 'MENSUAL' ? tuesdays : 1));
    const amount = Math.min(remaining, Math.max(0, need));
    assigned.set(String(a.CuentaID), amount);
    remaining -= amount;
  });
  const remainder = accounts.find(a => a.Tipo === 'REMANENTE');
  assigned.set(remainder ? String(remainder.CuentaID) : '__sin_asignar', remaining + cash.debtRecovery);
  return assigned;
}


function managedGlobalStateSheet_(main) {
  const title = 'Central_Entidades_Sync';
  const existing = main.getSheetByName(title);
  if (existing) {
    if (existing.getRange(1,1,1,MANAGED_GLOBAL_STATE_HEADERS_.length).getValues()[0].join('|') !== MANAGED_GLOBAL_STATE_HEADERS_.join('|')) {
      throw new Error('La hoja de control de sincronización tiene otros encabezados.');
    }
    return existing;
  }
  const sheet = main.insertSheet(title);
  sheet.appendRow(MANAGED_GLOBAL_STATE_HEADERS_);
  sheet.setFrozenRows(1);
  return sheet;
}

function managedGlobalWriteState_(sheet, state) {
  const values = [state.entity,state.week,state.source,state.destination,state.applied,
    state.operation ? state.pending : '',state.operation || ''];
  if (!state.row) state.row = sheet.getLastRow()+1;
  if (state.row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 1);
  sheet.getRange(state.row,1,1,values.length).setValues([values]);
  SpreadsheetApp.flush();
}

function managedGlobalApply_(sheet, state, desired, settings) {
  // Save the operation ID before the network call. Centro de Cuentas uses
  // the same ID to acknowledge a retry without charging the subaccount again.
  const complete = () => {
    const delta = state.pending - state.applied;
    managedGlobalRequest_(settings, 'postEntityMovement', {
      movementAction:delta > 0 ? 'abonar' : 'rebajar',
      accountId:state.destination, amount:Math.abs(delta)/100,
      operationId:state.operation, reference:'Flotilla · '+state.week,
      note:'Distribución de cuotas · '+state.source
    });
    state.applied = state.pending;
    state.operation = '';
    managedGlobalWriteState_(sheet, state);
  };
  if (state.operation) complete();
  if (desired === state.applied) return;
  state.pending = desired;
  state.operation = 'FLOTILLA_ENT_'+Utilities.getUuid();
  managedGlobalWriteState_(sheet, state);
  complete();
}

function managedGlobalDestinations_(main, entity) {
  const result = new Map();
  centralActiveMappingsForManaged_(main, entity).forEach(row => {
    const key = String(row.CuentaID || '').trim();
    const id = String(row.CentralAccountID || '').trim().toLowerCase();
    if (!key || !id) return;
    if (!result.has(key)) result.set(key, []);
    const dest = result.get(key);
    if (!dest.includes(id)) dest.push(id);
  });
  return result;
}

function centralActiveMappingsForManaged_(main, entity) {
  return sheetObjects_(main.getSheetByName('Central_Map')).filter(row =>
    bool_(row.Activo) && String(row.SyncKey || '').startsWith(entity+':') &&
    String(row.Modo || '').toUpperCase() === 'ENTIDAD');
}

function managedGlobalRegisteredAt_(payment) {
  const created = new Date(payment.CreatedAt || payment.FechaReal).getTime();
  return Number.isFinite(created) ? created : 0;
}

function managedGlobalSync_(main, entity, weeks, settings) {
  const pendingKey = 'FLOTILLA_CENTRO_PENDIENTE:'+settings.url+':'+entity;
  const pending = new Set(JSON.parse(props_().getProperty(pendingKey) || '[]'));
  weeks.filter(Boolean).forEach(week => pending.add(week));
  if (pending.size) props_().setProperty(pendingKey, JSON.stringify([...pending]));

  const sheet = managedGlobalStateSheet_(main);
  const statesByWeek = new Map();
  const stateRows = sheet.getLastRow() > 1
    ? sheet.getRange(2,1,sheet.getLastRow()-1,MANAGED_GLOBAL_STATE_HEADERS_.length).getValues() : [];
  stateRows.forEach(([owner, date, source, destination, applied, target, operation], i) => {
    if (owner !== entity) return;
    const week = ymd_(date);
    const state = {row:i+2,entity,week,source:String(source),
      destination:String(destination),applied:num_(applied),
      pending:num_(target),operation:String(operation || '')};
    if (!statesByWeek.has(week)) statesByWeek.set(week, new Map());
    statesByWeek.get(week).set(state.source+'|'+state.destination, state);
    if (state.operation) pending.add(week);
  });

  const vehicles = sheetObjects_(main.getSheetByName('Vehiculos')).filter(v => managedEntity_(v) === entity);
  const ids = new Set(vehicles.map(v => String(v.VehicleID)));
  const activeVehicles = vehicles.filter(v => !['FINALIZADO','CANCELADO'].includes(v.OperacionEstado || 'ACTIVO'));
  const accounts = sheetObjects_(main.getSheetByName('Cuentas')).filter(a => managedEntity_(a) === entity && a.CuentaID);
  const enabled = accounts.filter(a => String(a.Activa).toUpperCase() !== 'FALSE');
  const names = new Map(accounts.map(a => [String(a.CuentaID), String(a.Nombre || a.CuentaID)]));
  names.set('__sin_asignar', 'Sin asignar');
  const mappings = managedGlobalDestinations_(main, entity);
  const cashByWeek = new Map();
  const history = main.getSheetByName('Historial').getDataRange().getValues().slice(1);
  const sources = collectionPaymentSources_(history), review = collectionCentralReview_(history);
  sheetObjects_(main.getSheetByName('Pagos_Reales')).forEach(p => {
    if (!ids.has(String(p.VehicleID)) || !paymentEligibleForCentral_(p,sources,review)) return;
    const allocation = centralPaymentDistribution_(p.FechaProgramada, p.FechaReal || p.CreatedAt, entity);
    if (!allocation.weekDate) return;
    const cash = cashByWeek.get(allocation.weekDate) || {
      before:{operational:0,debtRecovery:0}, total:{operational:0,debtRecovery:0}, included:false
    };
    const key = allocation.debtRecovery ? 'debtRecovery' : 'operational';
    const cents = Math.round(num_(p.MontoRecibido) * 100);
    cash.total[key] += cents;
    if (bool_(p.IncluirCentral) || managedGlobalRegisteredAt_(p) >= settings.start) cash.included = true;
    else cash.before[key] += cents;
    cashByWeek.set(allocation.weekDate, cash);
    if (cash.included && !statesByWeek.has(allocation.weekDate)) pending.add(allocation.weekDate);
  });

  const plans = pending.size ? plansWithExternalSchedule_(activeVehicles,sheetObjects_(main.getSheetByName('Plan_Pagos'))) : [];
  const adjustments = pending.size ? readQuotaAdjustments_(main) : [];
  const errors = new Set();
  pending.forEach(week => {
    let incomplete = false;
    const states = statesByWeek.get(week) || new Map();
    const desired = new Map();
    const cash = cashByWeek.get(week);
    if (cash?.included) {
      const applicable = enabled.filter(a =>
        (!a.VigenteDesde || week >= ymd_(a.VigenteDesde)) &&
        (!a.VigenteHasta || week <= ymd_(a.VigenteHasta)));
      const iva = Math.round(centralScheduledRows_(activeVehicles, plans, week, false, adjustments).reduce((sum,row) => sum + row.iva, 0) * 100);
      const before = managedGlobalAllocated_(applicable, iva, week, cash.before);
      const total = managedGlobalAllocated_(applicable, iva, week, cash.total);
      total.forEach((cents,source) => {
        // Mami stays in the weekly budget. Its transfer is confirmed in the browser.
        if (entity === 'CATA' && source === 'mami') return;
        const delta = cents - (before.get(source) || 0);
        if (!delta) return;
        const dest = mappings.get(source);
        if (!dest?.length) {
          errors.add('Falta destino para '+(names.get(source) || source)+'.');
          incomplete = true;
          return;
        }
        // A common budget for several vehicles is divided equally, to the cent.
        dest.forEach((destination,i) => {
          const key = source+'|'+destination;
          const share = Math.floor(delta/dest.length) + (i < delta%dest.length ? 1 : 0);
          desired.set(key, share);
          if (!states.has(key)) states.set(key, {entity,week,source,destination,applied:0});
        });
      });
    }

    states.forEach((state,key) => {
      // A removed mapping needs review before affecting a historical subaccount.
      if (!mappings.get(state.source)?.includes(state.destination) && cash?.included) {
        incomplete = true;
        errors.add('Revisá el enlace de '+(names.get(state.source) || state.source)+' con '+state.destination+'.');
        return;
      }
      try {
        managedGlobalApply_(sheet, state, desired.get(key) || 0, settings);
      } catch (error) {
        incomplete = true;
        errors.add((names.get(state.source) || state.source)+' → '+state.destination+': '+error.message);
      }
    });
    if (!incomplete) pending.delete(week);
  });

  if (pending.size) props_().setProperty(pendingKey, JSON.stringify([...pending]));
  else props_().deleteProperty(pendingKey);
  if (errors.size) return {ok:false,entity,message:'Hay aportes pendientes en Centro de Cuentas.',detail:[...errors].join(' ')};
  return {ok:true,entity,url:'https://docs.google.com/spreadsheets/d/'+GLOBAL_ACCOUNTS_SPREADSHEET_ID_+'/edit'};
}
