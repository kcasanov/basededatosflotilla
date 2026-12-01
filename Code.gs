const SPREADSHEET_ID = '11SrpxYfydVP7uZdmcr2yPHl8nbtQPTKbD_JwI5_AU94';
const PLAN_PAGOS_FALLBACK_ID = '1OA-K2pNfP5GEhRDKhm4H4LBZBpNhWhbj0DnTMngjWq4';
const MAX_FAILS_BEFORE_TOKEN = 2;
const TOKEN_TTL_MIN = 10;
const SESSION_PREFIX = 'session_';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const TZ = 'America/Costa_Rica';
const DANNY_VEHICLE_ID_ = 's1';
const DANNY_QUOTA_NOTE_ = 'FLOTILLA_CUOTA_DANNY:';
const DANNY_TAIL_NOTE_ = 'FLOTILLA_CUOTAS_DIFERIDAS_DANNY';
const DANNY_WEEK_DAYS_ = 7;
const DANNY_ROUND_UP_CENTS_ = 50000;
const PAYMENT_TOLERANCE_CRC_ = 0.5; // ajuste de centavos por redondeo Uber.

/**
 * Backend V3.0 · Base de Datos Flotilla
 * Seguridad en Script Properties:
 * PIN_SALT, PIN_HASH, AUTH_EMAIL
 */
function doGet() {
  return json_({ok:true, service:'Base de Datos Flotilla', version:'3.0'});
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const action = String(body.action || '');
    let result;
    switch (action) {
      case 'login': result = login_(body); break;
      case 'requestToken': result = requestToken_(body); break;
      case 'validateSession': result = validateSession_(body); break;
      case 'logout': result = logout_(body); break;
      case 'bootstrap': result = protected_(body, bootstrap_); break;
      case 'markPayment': result = protected_(body, markPayment_); break;
      case 'unmarkPayment': result = protected_(body, unmarkPayment_); break;
      case 'reverseUberWeek': result = protected_(body, reverseUberWeek_); break;
      case 'createVehicle': result = protected_(body, createVehicle_); break;
      case 'updateVehicleConfig': result = protected_(body, updateVehicleConfig_); break;
      case 'updateAccount': result = protected_(body, updateAccount_); break;
      case 'createAccount': result = protected_(body, createAccount_); break;
      case 'deleteAccount': result = protected_(body, deleteAccount_); break;
      case 'getPlanDashboard': result = protected_(body, getPlanDashboard_); break;
      case 'saveUberWeek': result = protected_(body, saveUberWeek_); break;
      case 'editDannyQuota': result = protected_(body, editDannyQuota_); break;
      case 'syncCentral': result = {ok:true,disabled:true,message:'Sincronización pausada.'}; break;
      case 'syncGlobalAccount': result = protected_(body, syncCentralAction_); break;
      case 'getGlobalFundingStatus': result = protected_(body, globalFundingStatusAction_); break;
      case 'syncManagedGlobal': result = protected_(body, managedGlobalAction_); break;
      default: result = {ok:false, message:'Acción no válida'};
    }
    return json_(result);
  } catch (err) {
    return json_({ok:false, message:'Error del servidor', detail:String(err && err.message || err)});
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function props_() { return PropertiesService.getScriptProperties(); }
function isTestMode_() { return String(props_().getProperty('FLOTILLA_TEST_MODE') || '').toUpperCase() === 'TRUE'; }
function mainSpreadsheetId_() {
  if (!isTestMode_()) return SPREADSHEET_ID;
  const id = String(props_().getProperty('FLOTILLA_DATA_SPREADSHEET_ID') || '').trim();
  if (!id || id === SPREADSHEET_ID) throw new Error('Pruebas: configure una copia distinta de Base de datos flotilla.');
  return id;
}
function cache_() { return CacheService.getScriptCache(); }
function hash_(text) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  return bytes.map(b => ('0' + ((b < 0 ? b + 256 : b).toString(16))).slice(-2)).join('');
}
function randomToken_(digits) { let out=''; for(let i=0;i<digits;i++) out += Math.floor(Math.random()*10); return out; }
function randomSession_() { return Utilities.getUuid() + Utilities.getUuid().replace(/-/g,''); }
function safeDevice_(raw) { return String(raw || 'unknown').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,100) || 'unknown'; }
function ymd_(value) {
  if (!value) return '';
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value)) return Utilities.formatDate(value, TZ, 'yyyy-MM-dd');
  const s = String(value);
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const d = new Date(value);
  return isNaN(d) ? '' : Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
}
function num_(v) { const n = Number(v); return isFinite(n) ? n : 0; }
function legacyMoney_(v) {
  if (typeof v === 'number') return num_(v);
  let s = String(v == null ? '' : v).replace(/[₡\s\u00a0\u202f]/g, '').replace(/[^0-9,.-]/g, '');
  if (!s) return 0;
  const comma = s.lastIndexOf(','), dot = s.lastIndexOf('.');
  if (comma > dot) s = s.replace(/\./g, '').replace(',', '.');
  else if (dot > comma && comma >= 0) s = s.replace(/,/g, '');
  else if (comma >= 0) s = s.replace(',', '.');
  return num_(s);
}
function bool_(v) { return v === true || String(v).toUpperCase() === 'TRUE' || String(v) === '1'; }

function login_(body) {
  const p = props_(), device = safeDevice_(body.deviceId), pin = String(body.pin || ''), suppliedToken = String(body.token || '');
  const salt = p.getProperty('PIN_SALT'), expectedHash = p.getProperty('PIN_HASH'), email = p.getProperty('AUTH_EMAIL');
  if (!salt || !expectedHash || !email) return {ok:false, message:'La seguridad del backend todavía no está configurada.'};
  const failKey='fails_'+device, tokenModeKey='tokenmode_'+device;
  const fails=Number(cache_().get(failKey)||0), tokenRequired=cache_().get(tokenModeKey)==='1'||fails>=MAX_FAILS_BEFORE_TOKEN;
  const pinOk=hash_(salt+':'+pin)===expectedHash;
  if (!pinOk) {
    const nextFails=fails+1; cache_().put(failKey,String(nextFails),21600);
    if(nextFails>=MAX_FAILS_BEFORE_TOKEN){
      const alreadyRequired=cache_().get(tokenModeKey)==='1'; cache_().put(tokenModeKey,'1',21600);
      const sent=alreadyRequired?false:issueToken_(device,email);
      log_('AUTH',device,'PIN_FAIL_TOKEN_REQUIRED','Intento incorrecto #'+nextFails);
      return {ok:false,tokenRequired:true,tokenSent:sent,message:'PIN incorrecto. Ahora se requiere PIN + token.'};
    }
    log_('AUTH',device,'PIN_FAIL','Intento incorrecto #'+nextFails);
    return {ok:false,tokenRequired:false,message:'PIN incorrecto.'};
  }
  if(tokenRequired){
    const tokenHash=cache_().get('token_'+device);
    if(!suppliedToken||!tokenHash||hash_(suppliedToken)!==tokenHash){
      log_('AUTH',device,'TOKEN_FAIL','PIN correcto pero token ausente/incorrecto');
      return {ok:false,tokenRequired:true,message:'Ingresá el token temporal enviado al correo autorizado.'};
    }
  }
  const session = randomSession_();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return {ok:false, message:'Otro movimiento está en curso. Intentá ingresar nuevamente.'};
  try {
    const now = Date.now();
    if (tokenRequired && cache_().get('token_'+device) !== hash_(suppliedToken)) {
      return {ok:false,tokenRequired:true,message:'El token temporal ya se usó o venció. Solicitá otro.'};
    }
    const expired = sessionProperties_(p).filter(({data}) => !sessionIsCurrent_(data, now));
    expired.forEach(({key}) => p.deleteProperty(key));
    p.setProperty(SESSION_PREFIX+hash_(session), JSON.stringify({device, createdAt:now, lastSeen:now}));
    if (tokenRequired) cache_().remove('token_'+device);
  } finally { lock.releaseLock(); }
  cache_().remove(failKey); cache_().remove(tokenModeKey);
  log_('AUTH',device,'LOGIN_OK','Sesión iniciada');
  return {ok:true,sessionToken:session};
}
function requestToken_(body) {
  const device=safeDevice_(body.deviceId), email=props_().getProperty('AUTH_EMAIL');
  if(!email)return{ok:false,message:'Correo autorizado no configurado.'};
  const failKey='fails_'+device, tokenModeKey='tokenmode_'+device;
  const tokenRequired=cache_().get(tokenModeKey)==='1'||Number(cache_().get(failKey)||0)>=MAX_FAILS_BEFORE_TOKEN;
  if(!tokenRequired)return{ok:false,message:'El token solo se habilita después de 2 intentos de PIN incorrectos.'};
  const cooldownKey='token_cooldown_'+device;
  if(cache_().get(cooldownKey))return{ok:false,message:'Esperá un minuto antes de solicitar otro token.'};
  cache_().put(tokenModeKey,'1',21600); cache_().put(cooldownKey,'1',60);
  const sent=issueToken_(device,email); return{ok:sent,message:sent?'Token enviado.':'No se pudo enviar el token.'};
}
function issueToken_(device,email){
  try{
    const token=randomToken_(6); cache_().put('token_'+device,hash_(token),TOKEN_TTL_MIN*60);
    MailApp.sendEmail({to:email,subject:'Token de acceso · Base de Datos Flotilla',htmlBody:'<div style="font-family:Arial,sans-serif"><h2>Token de seguridad</h2><div style="font-size:32px;font-weight:800;letter-spacing:6px">'+token+'</div><p>Válido por '+TOKEN_TTL_MIN+' minutos y para un solo uso.</p><p>Si no intentaste ingresar, podés ignorar este mensaje.</p></div>'});
    return true;
  }catch(e){log_('AUTH',device,'TOKEN_SEND_ERROR',String(e));return false;}
}
function readSession_(raw) {
  try {
    const data = JSON.parse(raw);
    return data && typeof data.device === 'string' ? data : null;
  } catch (_) { return null; }
}

function sessionProperties_(properties) {
  return Object.entries(properties.getProperties())
    .filter(([key]) => /^session_[0-9a-f]{64}$/.test(key))
    .map(([key,raw]) => ({key, data:readSession_(raw)}));
}

function sessionIsCurrent_(data, now) {
  const createdAt = Number(data && (data.createdAt || data.lastSeen));
  return Number.isFinite(createdAt) && createdAt > 0 && now >= createdAt && now - createdAt < SESSION_TTL_MS;
}

function validateSession_(body) {
  const token = String(body.sessionToken || '');
  if (!token) return {ok:false};
  const key = SESSION_PREFIX + hash_(token);
  const p = props_();
  const raw = p.getProperty(key);
  if (!raw) return {ok:false};
  const data = readSession_(raw);
  if (!sessionIsCurrent_(data, Date.now())) {
    p.deleteProperty(key);
    return {ok:false};
  }
  return {ok:data.device === safeDevice_(body.deviceId)};
}

function logout_(body) {
  const token = String(body.sessionToken || '');
  if (token) {
    const p = props_();
    const key = SESSION_PREFIX + hash_(token);
    const data = readSession_(p.getProperty(key));
    if (data && data.device === safeDevice_(body.deviceId)) p.deleteProperty(key);
  }
  return {ok:true};
}

// Run only from the Apps Script editor to retain up to five current logins.
function reducirSesionesFlotillaACinco() {
  const p = props_(), now = Date.now(), lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const all = sessionProperties_(p);
    const keep = new Set(all.filter(s => sessionIsCurrent_(s.data, now))
      .sort((a,b) => Number(b.data.lastSeen || b.data.createdAt) - Number(a.data.lastSeen || a.data.createdAt))
      .slice(0,5).map(s => s.key));
    all.forEach(s => { if (!keep.has(s.key)) p.deleteProperty(s.key); });
    Logger.log('Sesiones conservadas: '+keep.size+'. Sesiones quitadas: '+(all.length-keep.size)+'.');
    return {kept:keep.size, removed:all.length-keep.size};
  } finally { lock.releaseLock(); }
}

function protected_(body,handler){
  const device = safeDevice_(body.deviceId);
  if (!validateSession_(body).ok) return {ok:false,authRequired:true,message:'La sesión terminó. Ingresá el PIN nuevamente.'};
  if (['markPayment','unmarkPayment','reverseUberWeek','saveUberWeek','editDannyQuota','updateAccount','createAccount','deleteAccount','syncManagedGlobal'].includes(String(body.action))) {
    const lock=LockService.getScriptLock();
    if(!lock.tryLock(10000))return {ok:false,message:'Otro movimiento está en curso. Reintentá.'};
    try{return handler(body,device);}finally{lock.releaseLock();}
  }
  return handler(body,device);
}

function bootstrap_(){
  const ss=SpreadsheetApp.openById(mainSpreadsheetId_());
  let dannyPlan = null;
  try { dannyPlan = dannyPlanRows_().rows; } catch (error) { console.warn('Plan Danny: '+error.message); }
  return{ok:true,dannyPlan,capabilities:{safeUber:true,reverseUberWeek:true,editDannyQuota:!!dannyPlan?.length,specificManualReversal:true,centralSyncReady:false,globalAccountSyncReady:globalSyncReady_()},vehicles:sheetObjects_(ss.getSheetByName('Vehiculos')),accounts:sheetObjects_(ss.getSheetByName('Cuentas')),payments:sheetObjects_(ss.getSheetByName('Pagos_Reales')),plans:sheetObjects_(ss.getSheetByName('Plan_Pagos')),reversedPayments:reversedPayments_(ss),uberWeeks:sheetObjects_(ss.getSheetByName('Uber_Semanas'))};
}

function markPayment_(body,device){
  const requested=num_(body.montoRecibido),vehicleId=String(body.vehicleId||''),date=ymd_(body.fechaProgramada);
  let expected=num_(body.montoEsperado);
  if(requested<=0)return{ok:false,message:'El abono debe ser mayor a ₡0.'};
  if(!vehicleId||!date)return{ok:false,message:'Vehículo y fecha programada son requeridos.'};
  const startedAt = Date.now();
  const vehicle=vehicleObjectById_(vehicleId);
  const ss=SpreadsheetApp.openById(mainSpreadsheetId_()), sh=ss.getSheetByName('Pagos_Reales');
  const dannyQuota = vehicleId === DANNY_VEHICLE_ID_ && bool_(vehicle?.PlanIntegracionActiva)
    ? dannyPlanRows_().rows.find(row => row.date === date) : null;
  if (vehicleId === DANNY_VEHICLE_ID_ && bool_(vehicle?.PlanIntegracionActiva)) {
    if (!dannyQuota) return {ok:false, message:'No encontré esta cuota en el plan de Danny.'};
    expected = dannyQuota.amount;
    if (expected <= 0) return {ok:false, message:'Esta semana no tiene cobro. El monto está diferido al final.'};
  }
  const paymentId = String(body.pagoId || '').trim();
  if (paymentId) {
    const existing = sheetObjects_(sh).find(payment => String(payment.PagoID) === paymentId);
    if (existing) {
      if (String(existing.VehicleID) !== vehicleId || ymd_(existing.FechaProgramada) !== date) {
        return {ok:false,message:'La referencia corresponde a otra cuota. Recargá antes de continuar.'};
      }
      const totalReceived = sumReceived_(ss, vehicleId, date);
      const pending = Math.max(0, expected - totalReceived);
      const globalDistribution = managedGlobalSyncSafe_(ss, managedEntity_(vehicle),
        [managedGlobalWeek_(existing)], managedGlobalRegisteredAt_(existing) || startedAt);
      return {ok:true,pagoId:paymentId,amountApplied:num_(existing.MontoRecibido),totalReceived,
        pending:pending > PAYMENT_TOLERANCE_CRC_ ? pending : 0,status:String(existing.Estado),globalDistribution};
    }
  }
  if(date<operationalTuesday_()&&vehicle&&bool_(vehicle.PlanIntegracionActiva)){
    const tab=SpreadsheetApp.openById(planSpreadsheetId_()).getSheetByName(String(vehicle.PlanSheetTab));
    const obligation=legacyObligationsTo_(tab,date).find(r=>r.date===date);
    if(!obligation||!pendingStatus_(obligation.state))return{ok:false,message:'Esta cuota histórica no está pendiente en el plan.'};
  }
  const already=sumReceived_(ss,vehicleId,date),remaining=expected>0?Math.max(0,expected-already):requested;
  if(expected>0&&remaining<=PAYMENT_TOLERANCE_CRC_)return{ok:false,message:'Esta cuota ya está completamente pagada.'};
  const amount=expected>0?Math.min(requested,remaining):requested,now=new Date(),pagoId=paymentId||Utilities.getUuid(),after=already+amount,state=expected>0&&after>=expected-PAYMENT_TOLERANCE_CRC_?'PAGADO':'PARCIAL';
  sh.appendRow([pagoId,body.planId||'',vehicleId,date,body.fechaReal||Utilities.formatDate(now,TZ,'yyyy-MM-dd'),expected,amount,state,body.nota||'',now,now,body.origen||'MANUAL',body.uberSemanaId||'']);
  syncLegacyStatusForPayment_(vehicleId,date,expected);
  log_('PAGO',pagoId,'ADD_PAYMENT',JSON.stringify({vehicleId:vehicleId,amount:amount,requested:requested,origin:body.origen||'MANUAL'}),device);
  const globalDistribution = managedGlobalSyncSafe_(ss, managedEntity_(vehicle),
    [managedGlobalWeek_({FechaProgramada:date, FechaReal:body.fechaReal, CreatedAt:now})], startedAt);
  return{ok:true,pagoId:pagoId,amountApplied:amount,totalReceived:after,pending:expected>0&&expected-after>PAYMENT_TOLERANCE_CRC_?Math.max(0,expected-after):0,status:state,globalDistribution};
}
function unmarkPayment_(body,device){
  const ss=SpreadsheetApp.openById(mainSpreadsheetId_()),sh=ss.getSheetByName('Pagos_Reales'),data=sh.getDataRange().getValues(),pagoId=String(body.pagoId||'');
  for(let r=data.length-1;r>=1;r--){
    if(String(data[r][0])===pagoId){
      if(String(data[r][11]||'MANUAL').toUpperCase()!=='MANUAL')return{ok:false,message:'Este pago debe corregirse desde Uber.'};
      const vehicleId=String(data[r][2]||''),date=ymd_(data[r][3]),expected=num_(data[r][5]),realDate=ymd_(data[r][4]);
      const audit={key:vehicleId+'|'+date,pagoId:pagoId,amount:num_(data[r][6]),date:realDate,origin:'MANUAL',createdAt:new Date().toISOString(),reversed:true};
      sh.deleteRow(r+1);
      syncLegacyStatusForPayment_(vehicleId,date,expected);
      log_('PAGO',pagoId,'DELETE_PAYMENT',JSON.stringify(audit),device);

      // Si este ingreso ya había completado una cuenta autorizada para el archivo global,
      // recalculamos únicamente las cuentas que ya tenían fondeo sincronizado en la semana
      // real del ingreso. La misma bitácora Central_Sync vuelve idempotente el ajuste.
      let globalAdjustment={ok:true,disabled:true,weekDate:realDate||'',message:'Sin aportes globales que ajustar.'};
      try{
        const sourceVehicle=vehicleObjectById_(vehicleId);
        const sourceEntity=String(sourceVehicle&&sourceVehicle.Entidad||'PERSONAL').toUpperCase();
        if(sourceEntity==='PERSONAL'&&typeof reconcileGlobalAfterPaymentReversal_==='function'){
          globalAdjustment=reconcileGlobalAfterPaymentReversal_(device,date,realDate,true);
        }
      }catch(err){
        globalAdjustment={ok:false,weekDate:realDate||'',error:String(err&&err.message||err)};
      }
      const globalDistribution = managedGlobalSyncSafe_(ss, managedEntity_(vehicleObjectById_(vehicleId)),
        [managedGlobalWeek_({FechaProgramada:date, FechaReal:realDate, CreatedAt:data[r][9]})]);
      return{
        ok:true,
        reversals:[audit],
        globalDistribution,
        globalAdjustment:globalAdjustment,
        warning:globalAdjustment&&globalAdjustment.ok===false
          ? 'El pago se reversó, pero quedó pendiente revisar el ajuste del archivo global.'
          : ''
      };
    }
  }
  const already = reversedPayments_(ss).find(r=>r.pagoId===pagoId && r.origin==='MANUAL');
  return already ? {ok:true,alreadyReversed:true,reversals:[already]} :
    {ok:false,notFound:true,message:'Pago no encontrado. Se actualizará el historial.'};
}

function createVehicle_(body,device){
  const payload=body.payload||{},v=payload.vehicle||{},c=payload.contract||{},projection=payload.projection||{},plan=Array.isArray(payload.plan)?payload.plan:[];
  if(!v.placa||!v.marca||!v.modelo||!c.cuota||!c.fechaFirma||!plan.length)return{ok:false,message:'Faltan datos requeridos del vehículo o del plan.'};
  const ss=SpreadsheetApp.openById(mainSpreadsheetId_()),vehicles=ss.getSheetByName('Vehiculos'),plans=ss.getSheetByName('Plan_Pagos'),now=new Date(),normalizedPlate=String(v.placa).trim().toUpperCase();
  const existing=vehicles.getDataRange().getValues();
  for(let r=1;r<existing.length;r++)if(String(existing[r][2]).trim().toUpperCase()===normalizedPlate)return{ok:false,message:'Ya existe un vehículo con esa placa.'};
  const vehicleId='veh_'+normalizedPlate.replace(/[^A-Z0-9]/g,'_')+'_'+Date.now(),firstDate=plan[0].fecha||'',lastDate=plan[plan.length-1].fecha||'',displayName=String(v.marca)+' '+String(v.modelo);
  vehicles.appendRow([vehicleId,displayName,normalizedPlate,v.marca||'',v.modelo||'',num_(v.anio),num_(c.cuota),firstDate,lastDate,0,num_(projection.semanas||plan.length),'ACTIVO','SEMANAL','Creado desde la aplicación',now,now,'','PERSONAL','','ACTIVO',false,'','PERSONAL']);
  const rows=plan.map((p,idx)=>([vehicleId+'-'+String(idx+1).padStart(4,'0'),vehicleId,num_(p.semana||idx+1),p.fecha||'',num_(p.saldoInicial),num_(p.cuotaTotal),num_(p.seguro),num_(p.iva),num_(p.cuotaUtil),num_(p.interes),num_(p.capital),num_(p.saldoFinal),0,0,p.estado||'Pendiente']));
  if(rows.length)plans.getRange(plans.getLastRow()+1,1,rows.length,rows[0].length).setValues(rows);
  log_('VEHICULO',vehicleId,'CREATE',JSON.stringify({placa:normalizedPlate,marca:v.marca,modelo:v.modelo,semanas:rows.length}),device);
  return{ok:true,vehicleId:vehicleId,planRows:rows.length};
}

function updateVehicleConfig_(body,device){
  const vehicleId=String(body.vehicleId||''); if(!vehicleId)return{ok:false,message:'VehicleID requerido.'};
  const ss=SpreadsheetApp.openById(mainSpreadsheetId_()),sh=ss.getSheetByName('Vehiculos'),values=sh.getDataRange().getValues(),headers=values[0].map(String),idx={}; headers.forEach((h,i)=>idx[h]=i);
  let row=-1; for(let r=1;r<values.length;r++)if(String(values[r][idx.VehicleID])===vehicleId){row=r+1;break;}
  if(row<0)return{ok:false,message:'Vehículo no encontrado.'};
  const type=String(body.tipoCobro||'').toUpperCase(),op=String(body.operacionEstado||'ACTIVO').toUpperCase();
  if(type&&['UBER','PERSONAL'].indexOf(type)<0)return{ok:false,message:'Tipo de cobro inválido.'};
  if(['ACTIVO','FINALIZADO','CANCELADO'].indexOf(op)<0)return{ok:false,message:'Estado operativo inválido.'};
  const entity=body.entidad===undefined?'':String(body.entidad||'').toUpperCase();
  if(entity&&['PERSONAL','NEGOCIO','CATA'].indexOf(entity)<0)return{ok:false,message:'Entidad inválida.'};
  if (body.nombre !== undefined) sh.getRange(row,idx.Nombre+1).setValue(String(body.nombre||''));
  if (body.placa !== undefined) sh.getRange(row,idx.Placa+1).setValue(String(body.placa||'').trim().toUpperCase());
  const vals=[[String(body.chofer||''),type,String(body.planSheetTab||''),op,Boolean(body.planIntegracionActiva),String(body.configNota||'')]];
  sh.getRange(row,idx.Chofer+1,1,6).setValues(vals);
  if(entity&&idx.Entidad!==undefined)sh.getRange(row,idx.Entidad+1).setValue(entity);
  log_('VEHICULO',vehicleId,'UPDATE_CONFIG',JSON.stringify({name:body.nombre||'',plate:body.placa||'',type:type,driver:body.chofer||'',tab:body.planSheetTab||'',state:op,entity:entity}),device);
  return{ok:true};
}

function planSpreadsheetId_(){
  if (isTestMode_()) {
    const id = String(props_().getProperty('FLOTILLA_PLAN_SPREADSHEET_ID') || '').trim();
    if (!id || id === PLAN_PAGOS_FALLBACK_ID) throw new Error('Pruebas: configure una copia distinta de Plan de pagos.');
    return id;
  }
  const ss=SpreadsheetApp.openById(mainSpreadsheetId_()),sh=ss.getSheetByName('Config'),rows=sheetObjects_(sh),match=rows.find(r=>String(r.Clave)==='PLAN_PAGOS_SPREADSHEET_ID');
  return match&&match.Valor?String(match.Valor):PLAN_PAGOS_FALLBACK_ID;
}
function vehicleObjectById_(vehicleId){
  const ss=SpreadsheetApp.openById(mainSpreadsheetId_()),rows=sheetObjects_(ss.getSheetByName('Vehiculos')); return rows.find(r=>String(r.VehicleID)===String(vehicleId))||null;
}

function legacyObligationsTo_(sh,targetDate){
  if(!sh||sh.getLastRow()<9)return[];
  const width=Math.min(26,sh.getLastColumn()),header=sh.getRange(8,1,1,width).getDisplayValues()[0];
  const norm=x=>String(x||'').trim().toLowerCase();
  const weekIdx=header.findIndex(x=>norm(x)==='semana'),dateIdx=header.findIndex(x=>norm(x)==='fecha'),stateIdx=header.findIndex(x=>norm(x)==='estado');
  let quotaIdx=header.findIndex(x=>norm(x)==='cuota total'); if(quotaIdx<0)quotaIdx=header.findIndex(x=>norm(x)==='cuota');
  if(weekIdx<0||dateIdx<0)return[];
  const values=sh.getRange(9,1,sh.getLastRow()-8,width).getValues(),out=[];
  values.forEach((r,i)=>{const date=ymd_(r[dateIdx]);if(!date||date>targetDate)return;out.push({row:i+9,week:num_(r[weekIdx]),date:date,amount:quotaIdx>=0?legacyMoney_(r[quotaIdx]):0,hasAmount:quotaIdx>=0&&r[quotaIdx]!=='',state:stateIdx>=0?String(r[stateIdx]||''):''});});
  return out.sort((a,b)=>a.date.localeCompare(b.date));
}

function dannyMoneyCell_(amount) {
  const [whole,cents] = amount.toFixed(2).split('.');
  return '₡'+whole.replace(/\B(?=(\d{3})+(?!\d))/g,' ')+','+cents;
}

function dannyPlanRows_(source) {
  const sheet = source || SpreadsheetApp.openById(planSpreadsheetId_()).getSheetByName('S1 Pro');
  if (!sheet || sheet.getLastRow() < 9) throw new Error('No se encontró el plan del S1 Pro.');
  const headers = sheet.getRange(8,1,1,8).getDisplayValues()[0].map(value=>value.trim().toLowerCase());
  const expected = ['semana','fecha','saldo inicial','cuota total','imp traspaso','cuota útil','saldo final','estado'];
  if (expected.some((name,i)=>headers[i]!==name)) {
    throw new Error('Cambió el formato del plan del S1 Pro.');
  }
  const range = sheet.getRange(9,1,sheet.getLastRow()-8,8);
  const values = range.getValues(), notes = range.getNotes();
  const rows = values.flatMap((row,i)=>{
    const date = ymd_(row[1]), week = num_(row[0]);
    if (!date || !week) return [];
    const amount = legacyMoney_(row[3]);
    const note = notes[i][3];
    const base = note.startsWith(DANNY_QUOTA_NOTE_) ? JSON.parse(note.slice(DANNY_QUOTA_NOTE_.length)) : null;
    return [{i,date,week,amount,baseAmount:base?.amount ?? amount,workedDays:base?.workedDays ?? null,state:String(row[7]||''),
      deferred:notes[i][0]===DANNY_TAIL_NOTE_}];
  });
  return {sheet,values,notes,rows};
}

function editDannyQuota_(body, device) {
  const vehicle = vehicleObjectById_(DANNY_VEHICLE_ID_);
  if (!vehicle || !bool_(vehicle.PlanIntegracionActiva) || vehicle.PlanSheetTab !== 'S1 Pro') {
    return {ok:false,message:'El plan del S1 Pro no está disponible para editar.'};
  }
  const date = ymd_(body.fechaProgramada), workedDays = body.diasTrabajados;
  if (!Number.isInteger(workedDays) || workedDays < 0 || workedDays > DANNY_WEEK_DAYS_) {
    return {ok:false,message:'Ingresá los días trabajados de la semana, de 0 a 7.'};
  }
  const {sheet,values,notes,rows} = dannyPlanRows_();
  const original = rows.filter(row=>!row.deferred);
  const target = original.find(row=>row.date===date), last = original[original.length-1];
  const weeklyCap = Math.round(num_(vehicle.CuotaSemanal)*100);
  if (!target || weeklyCap<=0) return {ok:false,message:'Seleccioná una semana válida del plan de Danny.'};
  const baseCents = Math.round(target.baseAmount*100);
  const roundedCents = Math.ceil(baseCents*workedDays/(DANNY_WEEK_DAYS_*DANNY_ROUND_UP_CENTS_))*DANNY_ROUND_UP_CENTS_;
  const amount = Math.min(baseCents,roundedCents)/100;
  const oldTail = rows.filter(row=>row.deferred);
  const firstTailIndex = oldTail[0]?.i ?? values.length;
  const baseDate = new Date(last.date+'T00:00:00Z').getTime();
  const tailDateAt = index => Utilities.formatDate(new Date(baseDate+(index+1)*604800000),'UTC','yyyy-MM-dd');
  const dueDate = tailDateAt(0);
  if (firstTailIndex<=last.i || oldTail.some((row,i)=>row.i!==firstTailIndex+i||row.date!==tailDateAt(i)||row.week!==last.week+i+1)) {
    return {ok:false,message:'Revisá la posición de las cuotas diferidas en el plan.'};
  }
  const previousDeferred = oldTail.reduce((sum,row)=>sum+Math.round(row.amount*100),0);
  const delta = centralRound_(target.amount-amount);
  const deferredCents = previousDeferred+Math.round(delta*100);
  if (deferredCents<0) return {ok:false,message:'El saldo de las cuotas diferidas requiere revisión.'};
  const deferred = deferredCents/100;
  const tailCount = Math.ceil(deferredCents/weeklyCap);
  const amountAt = i => Math.max(0,Math.min(weeklyCap,deferredCents-i*weeklyCap))/100;
  const result = {ok:true,amount,deferred,dueDate,tailCount,lastDueDate:tailCount?tailDateAt(tailCount-1):null};
  const unchangedSchedule = tailCount===oldTail.length && oldTail.every((row,i)=>row.amount===amountAt(i));
  if (amount===target.amount && unchangedSchedule) return result;

  const main = SpreadsheetApp.openById(mainSpreadsheetId_());
  const receipts = new Map();
  sheetObjects_(main.getSheetByName('Pagos_Reales')).forEach(payment=>{
    if (String(payment.VehicleID)!==DANNY_VEHICLE_ID_) return;
    const paidDate = ymd_(payment.FechaProgramada);
    receipts.set(paidDate,(receipts.get(paidDate)||0)+Math.round(num_(payment.MontoRecibido)*100));
  });
  const received = (receipts.get(date)||0)/100;
  if (amount<received-.005 || (!pendingStatus_(target.state) && received<=.005 && target.amount>0)) {
    return {ok:false,message:'La cuota no se puede reducir por debajo de lo recibido ni editar si ya figura pagada fuera de Flotilla.'};
  }
  const uber = main.getSheetByName('Uber_Semanas');
  const statement = sheetObjects_(uber).filter(row=>String(row.VehicleID)===DANNY_VEHICLE_ID_);
  if (statement.some(row=>ymd_(row.FechaProgramada)>date)) {
    return {ok:false,message:'Esta cuota es anterior a otro registro de Uber. Elegí una semana sin registros posteriores.'};
  }
  const slots = Math.max(oldTail.length,tailCount);
  for (let i=0;i<slots;i++) {
    const paidCents = receipts.get(tailDateAt(i))||0;
    if (paidCents>Math.round(amountAt(i)*100)) return {ok:false,message:'Hay pagos aplicados a una semana diferida que superan el nuevo monto de esa semana.'};
    const row = values[firstTailIndex+i];
    if (i>=oldTail.length && (row?.some(value=>value!=='') || notes[firstTailIndex+i]?.some(Boolean))) {
      return {ok:false,message:'Hay otros datos debajo del plan. Liberá las filas antes de agregar más cuotas.'};
    }
  }
  const row = values[target.i];
  const oldNote = notes[target.i][3];
  const oldFee = legacyMoney_(row[4]), oldNet = legacyMoney_(row[5]);
  const base = oldNote.startsWith(DANNY_QUOTA_NOTE_) ? JSON.parse(oldNote.slice(DANNY_QUOTA_NOTE_.length)) :
    {amount:target.amount,fee:oldFee,net:oldNet};
  const fee = Math.min(base.fee,amount);
  const feeDelta = centralRound_(oldFee-fee), netDelta = centralRound_(delta-feeDelta);
  let remainingFee = oldTail.reduce((sum,entry)=>sum+Math.round(legacyMoney_(values[entry.i][4])*100),0)+Math.round(feeDelta*100);
  if (remainingFee<0 || remainingFee>deferredCents) return {ok:false,message:'El desglose de las cuotas diferidas requiere revisión.'};
  let remainingPrincipal = deferredCents-remainingFee;
  const lastIndex = firstTailIndex+slots-1;
  const endRow = lastIndex+9;
  if (endRow>sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(),endRow-sheet.getMaxRows());
  const write = sheet.getRange(target.i+9,1,lastIndex-target.i+1,8);
  const previous = write.getValues(), formulas = write.getFormulas();
  const backup = previous.map((r,i)=>r.map((value,j)=>formulas[i][j]||value));
  const next = backup.map(r=>r.slice());
  const put = (i,j,value)=>{
    if (formulas[i-target.i][j]) throw new Error('El plan tiene una fórmula en una celda que se necesita ajustar.');
    next[i-target.i][j] = value;
  };
  original.filter(r=>r.i>=target.i).forEach(r=>{
    if (r.i>target.i) put(r.i,2,dannyMoneyCell_(centralRound_(legacyMoney_(values[r.i][2])+netDelta)));
    put(r.i,6,dannyMoneyCell_(centralRound_(legacyMoney_(values[r.i][6])+netDelta)));
  });
  put(target.i,3,dannyMoneyCell_(amount));
  put(target.i,4,dannyMoneyCell_(fee));
  put(target.i,5,dannyMoneyCell_(Math.max(0,centralRound_(base.net-((base.amount-base.fee)-(amount-fee))))));
  put(target.i,7,received>=amount-PAYMENT_TOLERANCE_CRC_?'Pagado':'Pendiente');
  const tailNotes = [];
  for (let i=0;i<slots;i++) {
    const index = firstTailIndex+i, due = tailDateAt(i), installment = amountAt(i);
    if (i>=tailCount) {
      for (let col=0;col<8;col++) put(index,col,'');
      tailNotes.push(['']);
      continue;
    }
    const feeCents = Math.min(remainingFee,Math.round(installment*100));
    const principal = Math.round(installment*100)-feeCents;
    const previousPrincipal = remainingPrincipal;
    remainingFee -= feeCents;
    remainingPrincipal -= principal;
    const paid = (receipts.get(due)||0)/100;
    [last.week+i+1,due,dannyMoneyCell_(previousPrincipal/100),dannyMoneyCell_(installment),
      dannyMoneyCell_(feeCents/100),dannyMoneyCell_(principal/100),dannyMoneyCell_(remainingPrincipal/100),
      paid>=installment-PAYMENT_TOLERANCE_CRC_?'Pagado':'Pendiente'].forEach((value,col)=>put(index,col,value));
    tailNotes.push([DANNY_TAIL_NOTE_]);
  }

  const quotaNote = sheet.getRange(target.i+9,4);
  const tailNote = slots ? sheet.getRange(firstTailIndex+9,1,slots,1) : null;
  const previousTailNotes = tailNote?.getNotes();
  const box = sheet.getRange('B5'), oldBox = box.getValue();
  const uberValues = statement.some(r=>ymd_(r.FechaProgramada)===date) ? uber.getDataRange().getValues() : [];
  const uberIndex = uberValues.findIndex((r,i)=>i>0&&String(r[1])===DANNY_VEHICLE_ID_&&ymd_(r[4])===date);
  const savedRange = uberIndex>0 ? uber.getRange(uberIndex+1,12,1,4) : null;
  const previousSaved = savedRange?.getValues();
  try {
    write.setValues(next);
    quotaNote.setNote(DANNY_QUOTA_NOTE_+JSON.stringify({...base,workedDays}));
    if (tailNote) tailNote.setNotes(tailNotes);
    if (savedRange) {
      const [oldQuota,oldBalance,available] = previousSaved[0];
      const state = received>=amount-PAYMENT_TOLERANCE_CRC_?'PAGADA':date<operationalTuesday_()?'CERRADA_PENDIENTE':'PENDIENTE';
      savedRange.setValues([[amount,centralRound_(num_(oldBalance)+num_(oldQuota)-amount),available,state]]);
      box.setValue(amount);
    }
    SpreadsheetApp.flush();
  } catch (error) {
    write.setValues(backup);
    quotaNote.setNote(oldNote);
    if (tailNote) tailNote.setNotes(previousTailNotes);
    if (savedRange) { savedRange.setValues(previousSaved); box.setValue(oldBox); }
    SpreadsheetApp.flush();
    throw error;
  }
  log_('CUOTA',DANNY_VEHICLE_ID_,'EDIT_QUOTA',JSON.stringify({date,before:target.amount,workedDays,amount,dueDate,deferred,tailCount}),device);
  return result;
}

function pendingDueObligations_(rows,todayIso){
  return rows.filter(r=>pendingStatus_(r.state)&&r.date<todayIso);
}

function getPlanDashboard_(){
  const main=SpreadsheetApp.openById(mainSpreadsheetId_()),vehicles=sheetObjects_(main.getSheetByName('Vehiculos')).filter(v=>String(v.OperacionEstado||'ACTIVO').toUpperCase()==='ACTIVO');
  const legacy=SpreadsheetApp.openById(planSpreadsheetId_()),todayIso=Utilities.formatDate(new Date(),TZ,'yyyy-MM-dd'),cards=[];
  vehicles.forEach(v=>{
    const tab=String(v.PlanSheetTab||''),integration=bool_(v.PlanIntegracionActiva);
    const card={vehicleId:String(v.VehicleID||''),name:String(v.Nombre||''),plate:String(v.Placa||''),driver:String(v.Chofer||''),type:String(v.TipoCobro||''),planSheetTab:tab,integrationActive:integration,summary:[],legacyPending:[]};
    if(tab&&integration){
      const sh=legacy.getSheetByName(tab);
      if(sh){
        card.summary=sh.getRange(1,1,6,2).getDisplayValues();
        const rows=legacyObligationsTo_(sh,todayIso);
        card.legacyPending=pendingDueObligations_(rows,todayIso).map(r=>({row:r.row,week:r.week,date:r.date,state:r.state||'Pendiente',quota:r.amount}));
      }
    }
    cards.push(card);
  });
  return{ok:true,cards:cards};
}

function saveUberWeek_(body,device){
  const startedAt = Date.now();
  const main=SpreadsheetApp.openById(mainSpreadsheetId_()),vehicleId=String(body.vehicleId||''),date=ymd_(body.fechaProgramada);
  const later=sheetObjects_(main.getSheetByName('Uber_Semanas')).filter(r=>String(r.VehicleID)===vehicleId&&ymd_(r.FechaProgramada)>date).sort((a,b)=>ymd_(a.FechaProgramada).localeCompare(ymd_(b.FechaProgramada)));
  // Validate before removing any previous allocation.
  const vehicle=vehicleObjectById_(vehicleId);
  if(!vehicle || String(vehicle.TipoCobro).toUpperCase()!=='UBER')return{ok:false,message:'Vehículo Uber requerido.'};
  const tab=SpreadsheetApp.openById(planSpreadsheetId_()).getSheetByName(String(vehicle.PlanSheetTab||''));
  if(!tab || !legacyObligationsTo_(tab,date).some(r=>r.date===date))return{ok:false,message:'No hay cuota del plan para esa fecha.'};
  for(const key of ['gananciasTotales','devolucionesGastos','ajustesAnteriores','efectivoChofer'])if(!Number.isFinite(Number(body[key])))return{ok:false,message:'Monto inválido: '+key};
  if(date>operationalTuesday_())return{ok:false,message:'No se puede registrar una semana futura.'};
  if(!bool_(vehicle.PlanIntegracionActiva))return{ok:false,message:'La integración del plan está deshabilitada para este vehículo.'};
  const entity = managedEntity_(vehicle);
  const runId = 'uber_'+vehicleId+'_'+date;
  const affectedRuns = new Set([runId, ...later.map(row => String(row.UberSemanaID))]);
  const affectedPayments = () => sheetObjects_(main.getSheetByName('Pagos_Reales'))
    .filter(p => affectedRuns.has(String(p.UberSemanaID)));
  const originalPayments = entity ? affectedPayments() : [];
  const backups=['Pagos_Reales','Uber_Semanas','Historial'].map(name=>backupSheet_(main.getSheetByName(name)));
  const box=tab.getRange('B2:B5'),boxValues=box.getValues();
  const header=tab.getRange(8,1,1,Math.min(26,tab.getLastColumn())).getDisplayValues()[0];
  const stateIdx=header.findIndex(x=>String(x).trim().toLowerCase()==='estado');
  const stateRange=stateIdx>=0&&tab.getLastRow()>8?tab.getRange(9,stateIdx+1,tab.getLastRow()-8,1):null;
  const stateValues=stateRange?stateRange.getValues():null;
  try {
    later.slice().reverse().forEach(r=>removeUberRun_(main,String(r.UberSemanaID)));
    const timingFor = id => originalPayments.find(p => String(p.UberSemanaID) === id);
    const result=saveUberWeekCore_(body,device,timingFor(runId));
    if(!result.ok)throw new Error(result.message);
    later.forEach(r=>{
      const replay=saveUberWeekCore_({vehicleId:vehicleId,fechaProgramada:ymd_(r.FechaProgramada),gananciasTotales:r.GananciasTotales,devolucionesGastos:r.DevolucionesGastos,ajustesAnteriores:r.AjustesAnteriores,efectivoChofer:r.EfectivoChofer,ocrTexto:r.OCRTexto},device,timingFor(String(r.UberSemanaID)));
      if(!replay.ok)throw new Error(replay.message);
    });
    closeUberWeeks_(main,vehicleId);
    if (entity) {
      const weeks = originalPayments.concat(affectedPayments()).map(managedGlobalWeek_);
      result.globalDistribution = managedGlobalSyncSafe_(main, entity, weeks, startedAt);
    }
    return result;
  } catch(err) {
    backups.forEach(restoreSheet_);box.setValues(boxValues);if(stateRange)stateRange.setValues(stateValues);
    return{ok:false,message:'La corrección se canceló y se restauraron los datos: '+String(err.message||err)};
  }
}
function saveUberWeekCore_(body,device,originalPayment){
  const vehicleId=String(body.vehicleId||''),targetDate=ymd_(body.fechaProgramada); if(!vehicleId||!targetDate)return{ok:false,message:'Vehículo y fecha programada son requeridos.'};
  const vehicle=vehicleObjectById_(vehicleId); if(!vehicle)return{ok:false,message:'Vehículo no encontrado.'};
  if(String(vehicle.TipoCobro||'').toUpperCase()!=='UBER')return{ok:false,message:'Este vehículo no está configurado como Uber.'};
  const tab=String(vehicle.PlanSheetTab||''); if(!tab)return{ok:false,message:'Falta configurar la pestaña de Plan de pagos.'};
  const main=SpreadsheetApp.openById(mainSpreadsheetId_()),legacy=SpreadsheetApp.openById(planSpreadsheetId_()),legacySh=legacy.getSheetByName(tab); if(!legacySh)return{ok:false,message:'No existe la pestaña '+tab+' en Plan de pagos.'};
  const gains=num_(body.gananciasTotales),returns=num_(body.devolucionesGastos),adjust=num_(body.ajustesAnteriores),cash=Math.abs(num_(body.efectivoChofer));

  const uberId='uber_'+vehicleId+'_'+targetDate;
  removeUberRun_(main,uberId);
  // External summary is a display, not proof of an unrecorded payment.

  const legacyRows=legacyObligationsTo_(legacySh,targetDate),fallback=serverScheduleTo_(vehicle,targetDate);
  const obligations=legacyRows.length?legacyRows.map(r=>({planId:vehicleId+'|'+r.date,week:r.week,date:r.date,amount:vehicleId===DANNY_VEHICLE_ID_&&r.hasAmount?r.amount:(r.amount||num_(vehicle.CuotaSemanal)),legacyState:String(r.state||''),legacyRow:r.row})):fallback.map(r=>Object.assign({},r,{legacyState:''}));
  if(!obligations.length)return{ok:false,message:'No encontré cuotas programadas hasta esa fecha.'};
  const target=obligations.find(o=>o.date===targetDate),week=target.week||weekNumberForDate_(vehicle,targetDate),quota=num_(target.amount ?? vehicle.CuotaSemanal);
  const carryIn=previousCarry_(main,vehicleId,targetDate,legacySh,week);
  const reimbursements=returns+adjust+carryIn;
  const rawAvailable=Math.max(0,gains+returns+adjust-cash);
  const saldoSemana=gains+reimbursements-cash-quota;

  // Update B2:B5 only; preserve B1 and the B6 formula.
  // B1 belongs to the external plan and must never be written by Uber.
  legacySh.getRange('B2').setValue(gains);
  legacySh.getRange('B3').setValue(reimbursements);
  legacySh.getRange('B4').setValue(cash);
  legacySh.getRange('B5').setValue(quota);
  SpreadsheetApp.flush();

  // El dinero de Uber cubre FIFO únicamente cuotas que el plan público mantiene Pendientes.
  // Esto evita reabrir semanas históricas que ya estaban Pagadas antes de iniciar esta app.
  let available=rawAvailable; const allocations=[];
  const paymentSheet=main.getSheetByName('Pagos_Reales'),now=new Date();
  const receivedDate = ymd_(originalPayment?.FechaReal) || Utilities.formatDate(now,TZ,'yyyy-MM-dd');
  const createdAt = originalPayment?.CreatedAt || now;
  obligations.forEach(o=>{
    if(available<=PAYMENT_TOLERANCE_CRC_)return;
    if(!pendingStatus_(o.legacyState))return;
    const received=sumReceived_(main,vehicleId,o.date),missing=Math.max(0,num_(o.amount)-received); if(missing<=PAYMENT_TOLERANCE_CRC_)return;
    const use=Math.min(missing,available); if(use<=0)return;
    const after=received+use,status=after>=num_(o.amount)-PAYMENT_TOLERANCE_CRC_?'PAGADO':'PARCIAL',pagoId=Utilities.getUuid();
    paymentSheet.appendRow([pagoId,o.planId||vehicleId+'|'+o.date,vehicleId,o.date,receivedDate,num_(o.amount),use,status,'Aplicado automáticamente desde Uber',createdAt,now,'UBER',uberId]);
    allocations.push({date:o.date,week:o.week,amount:use,status:status}); available-=use;
  });

  // Cliente solo ve Pagado o Pendiente. Parcial permanece Pendiente.
  obligations.filter(o=>pendingStatus_(o.legacyState)||allocations.some(a=>a.date===o.date)).forEach(o=>syncLegacyStatusForPayment_(vehicleId,o.date,num_(o.amount)));
  const targetReceived=sumReceived_(main,vehicleId,targetDate),targetState=!pendingStatus_(target.legacyState)||targetReceived>=quota-PAYMENT_TOLERANCE_CRC_?'PAGADA':targetDate<operationalTuesday_()?'CERRADA_PENDIENTE':'PENDIENTE';
  upsertUberWeek_(main,[uberId,vehicleId,tab,week,targetDate,gains,returns,adjust,carryIn,reimbursements,cash,quota,saldoSemana,rawAvailable,targetState,String(body.ocrTexto||''),now,now]);
  log_('UBER',uberId,'SAVE_WEEK',JSON.stringify({vehicleId:vehicleId,date:targetDate,rawAvailable:rawAvailable,carryIn:carryIn,allocations:allocations,unapplied:available}),device);
  return{ok:true,uberSemanaId:uberId,week:week,carryIn:carryIn,reimbursementsTotal:reimbursements,saldoSemana:saldoSemana,rawAvailable:rawAvailable,allocations:allocations,unapplied:available,targetReceived:targetReceived,targetPending:targetState==='PAGADA'||quota-targetReceived<=PAYMENT_TOLERANCE_CRC_?0:Math.max(0,quota-targetReceived),targetState:targetState};
}
function removeUberRun_(main,uberId,updatePlan=true){
  const pay=main.getSheetByName('Pagos_Reales'),pv=pay.getDataRange().getValues(),ph=pv[0].map(String),uIdx=ph.indexOf('UberSemanaID'),affected=[];
  if(uIdx>=0)for(let r=pv.length-1;r>=1;r--)if(String(pv[r][uIdx])===uberId){
    affected.push({vehicleId:String(pv[r][2]||''),date:ymd_(pv[r][3]),expected:num_(pv[r][5])});
    pay.deleteRow(r+1);
  }
  const ush=main.getSheetByName('Uber_Semanas');
  if(ush){const uv=ush.getDataRange().getValues();for(let r=uv.length-1;r>=1;r--)if(String(uv[r][0])===uberId)ush.deleteRow(r+1);}
  if(updatePlan)affected.forEach(a=>syncLegacyStatusForPayment_(a.vehicleId,a.date,a.expected));
  return affected;
}


function reverseUberWeek_(body, device) {
  const pagoId = String(body.pagoId||''), runId = String(body.uberSemanaId||'');
  if (!pagoId || !runId) return {ok:false,message:'Seleccioná el pago de Uber que querés reversar.'};
  const main = SpreadsheetApp.openById(mainSpreadsheetId_());
  const paymentSheet = main.getSheetByName('Pagos_Reales'), weeksSheet = main.getSheetByName('Uber_Semanas');
  const history = main.getSheetByName('Historial');
  const allPayments = sheetObjects_(paymentSheet);
  const payment = allPayments.find(row=>String(row.PagoID)===pagoId && String(row.UberSemanaID)===runId && String(row.Origen).toUpperCase()==='UBER');
  if (!payment) {
    const reversed = reversedPayments_(main).find(row=>row.pagoId===pagoId && row.uberSemanaId===runId);
    return reversed ? {ok:true,alreadyReversed:true,reversals:[reversed],uberSemanaId:runId} :
      {ok:false,notFound:true,message:'No se encontró ese pago de Uber. Se actualizará el historial.'};
  }

  const vehicleId = String(payment.VehicleID), vehicle = vehicleObjectById_(vehicleId);
  const related = sheetObjects_(weeksSheet).filter(row=>String(row.VehicleID)===vehicleId)
    .sort((a,b)=>ymd_(a.FechaProgramada).localeCompare(ymd_(b.FechaProgramada)));
  const run = related.find(row=>String(row.UberSemanaID)===runId);
  if (!run || !vehicle || !bool_(vehicle.PlanIntegracionActiva) || String(vehicle.TipoCobro).toUpperCase()!=='UBER') {
    return {ok:false,message:'No se encontró la liquidación de Uber y su plan activo.'};
  }
  if (run !== related[related.length-1]) return {ok:false,message:'Solo se puede reversar la liquidación de Uber más reciente de este vehículo.'};
  const date = ymd_(run.FechaProgramada), previous = related[related.length-2];
  const allocations = allPayments.filter(row=>String(row.UberSemanaID)===runId);
  if (allocations.some(row=>String(row.VehicleID)!==vehicleId || String(row.Origen).toUpperCase()!=='UBER')) {
    return {ok:false,message:'La liquidación contiene movimientos que requieren revisión.'};
  }
  const tab = SpreadsheetApp.openById(planSpreadsheetId_()).getSheetByName(String(vehicle.PlanSheetTab));
  if (!tab || tab.getLastRow()<9) return {ok:false,message:'No se encontró la pestaña del plan de pagos.'};
  const stateColumn = tab.getRange(8,1,1,Math.min(tab.getLastColumn(),26)).getDisplayValues()[0]
    .findIndex(value=>String(value).trim().toLowerCase()==='estado')+1;
  if (!stateColumn) return {ok:false,message:'Falta la columna Estado en el plan de pagos.'};
  const affectedDates = new Set(allocations.map(row=>ymd_(row.FechaProgramada)));
  const plan = legacyObligationsTo_(tab,date).filter(row=>affectedDates.has(row.date));
  if (plan.length!==affectedDates.size) return {ok:false,message:'No se encontraron todas las cuotas aplicadas por Uber en el plan.'};

  const retained = new Map();
  allPayments.forEach(row=>{
    if (String(row.VehicleID)!==vehicleId || String(row.UberSemanaID)===runId) return;
    const paidDate = ymd_(row.FechaProgramada);
    retained.set(paidDate,(retained.get(paidDate)||0)+num_(row.MontoRecibido));
  });
  const now = new Date(), entity = String(vehicle.Entidad||'PERSONAL').toUpperCase();
  const reversals = allocations.map(row=>({
    key:vehicleId+'|'+ymd_(row.FechaProgramada),pagoId:String(row.PagoID),amount:num_(row.MontoRecibido),
    date:ymd_(row.FechaReal||row.CreatedAt),origin:'UBER',createdAt:now.toISOString(),reversed:true,uberSemanaId:runId,entity
  }));
  const backs = [paymentSheet,weeksSheet,history].map(backupSheet_);
  const summary = tab.getRange('B2:B5'), summaryFormulas = summary.getFormulas();
  const oldSummary = summary.getValues().map((row,i)=>[summaryFormulas[i][0]||row[0]]);
  const oldStates = plan.map(row=>{
    const range = tab.getRange(row.row,stateColumn);
    return {range,value:range.getFormula()||range.getValue()};
  });
  try {
    removeUberRun_(main,runId,false);
    plan.forEach((row,i)=>{
      const expected = vehicleId===DANNY_VEHICLE_ID_ && row.hasAmount ? row.amount : row.amount||num_(vehicle.CuotaSemanal);
      oldStates[i].range.setValue((retained.get(row.date)||0)>=expected-PAYMENT_TOLERANCE_CRC_?'Pagado':'Pendiente');
    });
    summary.setValues(previous
      ? [[num_(previous.GananciasTotales)],[num_(previous.ReembolsosTotal)],[num_(previous.EfectivoChofer)],[num_(previous.Cuota)]]
      : [[0],[0],[0],[num_(run.Cuota)]]);
    const audit = reversals.map(row=>[Utilities.getUuid(),now,'PAGO',row.pagoId,'DELETE_PAYMENT',JSON.stringify(row),device,'AppsScript']);
    audit.push([Utilities.getUuid(),now,'UBER',runId,'REVERSE_WEEK',JSON.stringify({vehicleId,date,pagos:reversals.map(row=>row.pagoId)}),device,'AppsScript']);
    const firstAuditRow = history.getLastRow()+1;
    const missingRows = firstAuditRow+audit.length-1-history.getMaxRows();
    if (missingRows>0) history.insertRowsAfter(history.getMaxRows(),missingRows);
    history.getRange(firstAuditRow,1,audit.length,8).setValues(audit);
    SpreadsheetApp.flush();
    closeUberWeeks_(main,vehicleId,affectedDates);
    SpreadsheetApp.flush();
  } catch (error) {
    backs.forEach(restoreSheet_);
    oldStates.forEach(item=>item.range.setValue(item.value));
    summary.setValues(oldSummary);
    SpreadsheetApp.flush();
    return {ok:false,message:'La reversa se canceló y se restauraron los datos: '+String(error.message||error)};
  }

  const weeks = [...new Set(allocations.map(managedGlobalWeek_).filter(Boolean))];
  const globalDistribution = managedGlobalSyncSafe_(main,managedEntity_(vehicle),weeks);
  const globalAdjustment = {ok:true,totalRemoved:0,moved:[],errors:[]};
  if (entity==='PERSONAL') {
    const checked = new Set();
    allocations.forEach(row=>{
      const allocation = centralPaymentDistribution_(row.FechaProgramada,row.FechaReal||row.CreatedAt);
      if (!allocation.weekDate || allocation.debtRecovery || checked.has(allocation.weekDate)) return;
      checked.add(allocation.weekDate);
      try {
        const adjust = reconcileGlobalAfterPaymentReversal_(device,row.FechaProgramada,row.FechaReal||row.CreatedAt,true);
        globalAdjustment.totalRemoved += Number(adjust.totalRemoved||0);
        globalAdjustment.moved.push(...(adjust.moved||[]));
        globalAdjustment.errors.push(...(adjust.errors||[]));
      } catch (error) {
        globalAdjustment.errors.push({cuentaId:allocation.weekDate,message:String(error.message||error)});
      }
    });
    globalAdjustment.ok = !globalAdjustment.errors.length;
  }
  return {ok:true,reversals,globalDistribution,globalAdjustment,uberSemanaId:runId,
    warning:globalAdjustment.ok?'':'La liquidación se reversó y quedó pendiente revisar el archivo global.'};
}

function previousCarry_(main,vehicleId,targetDate,legacySh,targetWeek){
  try{
    const rows=legacyObligationsTo_(legacySh,targetDate).filter(r=>r.date<targetDate&&pendingStatus_(r.state));
    const debt=rows.reduce((sum,r)=>sum+Math.max(0,num_(r.amount)-sumReceived_(main,vehicleId,r.date)),0);
    if(debt>PAYMENT_TOLERANCE_CRC_)return -debt;
  }catch(e){}
  const sh=main.getSheetByName('Uber_Semanas');
  if(sh){
    const rows=sheetObjects_(sh).filter(r=>String(r.VehicleID)===vehicleId&&ymd_(r.FechaProgramada)<targetDate).sort((a,b)=>ymd_(b.FechaProgramada).localeCompare(ymd_(a.FechaProgramada)));
    if(rows.length)return Math.min(0,num_(rows[0].SaldoSemana));
  }
  return 0;
}
function upsertUberWeek_(main,row){ main.getSheetByName('Uber_Semanas').appendRow(row); }

function serverScheduleTo_(vehicle,targetDate){
  const main=SpreadsheetApp.openById(mainSpreadsheetId_()),plans=sheetObjects_(main.getSheetByName('Plan_Pagos')).filter(p=>String(p.VehicleID)===String(vehicle.VehicleID)&&ymd_(p.FechaProgramada)<=targetDate).sort((a,b)=>ymd_(a.FechaProgramada).localeCompare(ymd_(b.FechaProgramada)));
  if(plans.length)return plans.map(p=>({planId:String(p.PlanID||''),week:num_(p.Semana),date:ymd_(p.FechaProgramada),amount:num_(p.CuotaTotal||vehicle.CuotaSemanal)}));
  const start=ymd_(vehicle.FechaInicio),end=ymd_(vehicle.FechaFin); if(!start)return[];
  const out=[]; let d=new Date(start+'T00:00:00Z'),finish=new Date((end||targetDate)+'T00:00:00Z'),target=new Date(targetDate+'T00:00:00Z'),week=1;
  while(d<=finish&&d<=target&&week<400){out.push({planId:String(vehicle.VehicleID)+'|'+Utilities.formatDate(d,'UTC','yyyy-MM-dd'),week:week,date:Utilities.formatDate(d,'UTC','yyyy-MM-dd'),amount:num_(vehicle.CuotaSemanal)});d.setUTCDate(d.getUTCDate()+7);week++;}
  return out;
}
function weekNumberForDate_(vehicle,date){
  const start=ymd_(vehicle.FechaInicio); if(!start)return 0; return Math.floor((new Date(date+'T00:00:00Z')-new Date(start+'T00:00:00Z'))/604800000)+1;
}
function sumReceived_(main,vehicleId,date){
  const sh=main.getSheetByName('Pagos_Reales'),rows=sheetObjects_(sh); return rows.filter(r=>String(r.VehicleID)===vehicleId&&ymd_(r.FechaProgramada)===date).reduce((s,r)=>s+num_(r.MontoRecibido),0);
}
function syncLegacyStatusForPayment_(vehicleId,date,expected){
  try{
    const vehicle=vehicleObjectById_(vehicleId); if(!vehicle||!bool_(vehicle.PlanIntegracionActiva)||!vehicle.PlanSheetTab)return;
    const main=SpreadsheetApp.openById(mainSpreadsheetId_()),received=sumReceived_(main,vehicleId,ymd_(date));
    const legacy=SpreadsheetApp.openById(planSpreadsheetId_()),sh=legacy.getSheetByName(String(vehicle.PlanSheetTab)); if(!sh)return;
    const dannyQuota = vehicleId===DANNY_VEHICLE_ID_ ? legacyObligationsTo_(sh,ymd_(date)).find(r=>r.date===ymd_(date)) : null;
    const need=dannyQuota?.hasAmount ? dannyQuota.amount : expected>0?expected:num_(vehicle.CuotaSemanal);
    const state=received>=need-PAYMENT_TOLERANCE_CRC_?'Pagado':'Pendiente';
    setLegacyStatus_(sh,ymd_(date),state);
  }catch(e){log_('SYNC',vehicleId,'LEGACY_STATUS_ERROR',String(e));}
}
function setLegacyStatus_(sh,date,state){
  if(sh.getLastRow()<8)return false;
  const header=sh.getRange(8,1,1,Math.min(26,sh.getLastColumn())).getDisplayValues()[0],stateIdx=header.findIndex(x=>String(x).trim().toLowerCase()==='estado'); if(stateIdx<0)return false;
  const last=sh.getLastRow(),dates=sh.getRange(9,2,last-8,1).getValues();
  for(let i=0;i<dates.length;i++)if(ymd_(dates[i][0])===date){sh.getRange(i+9,stateIdx+1).setValue(state);return true;}
  return false;
}

function sheetObjects_(sheet){
  if(!sheet)return[]; const values=sheet.getDataRange().getValues(); if(values.length<2)return[]; const headers=values[0].map(String);
  return values.slice(1).filter(row=>row.some(v=>v!=='')).map(row=>{const o={};headers.forEach((h,i)=>o[h]=row[i]);return o;});
}
function log_(entity,entityId,action,detail,user){
  try{const sh=SpreadsheetApp.openById(mainSpreadsheetId_()).getSheetByName('Historial');sh.appendRow([Utilities.getUuid(),new Date(),entity,entityId,action,detail,user||'system','AppsScript']);}catch(e){}
}
function makePinHash_(salt,pin){return hash_(String(salt)+':'+String(pin));}


function updateAccount_(body,device){
  const accountId=String(body.accountId||'').trim();
  if(!accountId)return{ok:false,message:'Cuenta requerida.'};
  const ss=SpreadsheetApp.openById(mainSpreadsheetId_()),sh=ss.getSheetByName('Cuentas');
  const values=sh.getDataRange().getValues(),headers=values[0].map(String),idx={};headers.forEach((h,i)=>idx[h]=i);
  let row=-1;for(let r=1;r<values.length;r++)if(String(values[r][idx.CuentaID])===accountId){row=r+1;break;}
  if(row<0)return{ok:false,message:'Cuenta no encontrada.'};
  const type=String(body.tipo||'SEMANAL').toUpperCase(),priority=String(body.prioridad||'BAJA').toUpperCase();
  if(['SEMANAL','AUTOMATICO_PLAN','REMANENTE'].indexOf(type)<0)return{ok:false,message:'Tipo de cuenta inválido.'};
  if(['CRITICA','MEDIA','BAJA'].indexOf(priority)<0)return{ok:false,message:'Prioridad inválida.'};
  const amount=Math.max(0,num_(body.monto)),order=Math.max(1,Math.round(num_(body.orden)||1));
  const name=String(body.nombre||'').trim();if(!name)return{ok:false,message:'Nombre requerido.'};
  const from=String(body.vigenteDesde||''),to=String(body.vigenteHasta||'');
  sh.getRange(row,idx.Nombre+1).setValue(name);
  sh.getRange(row,idx.Tipo+1).setValue(type);
  sh.getRange(row,idx.Monto+1).setValue(type==='SEMANAL'?amount:0);
  sh.getRange(row,idx.Prioridad+1).setValue(priority);
  sh.getRange(row,idx.Orden+1).setValue(order);
  sh.getRange(row,idx.VigenteDesde+1).setValue(from);
  sh.getRange(row,idx.VigenteHasta+1).setValue(to);
  if(idx.Entidad!==undefined&&body.entidad!==undefined)sh.getRange(row,idx.Entidad+1).setValue(String(body.entidad||'PERSONAL').toUpperCase());
  if(idx.Periodicidad!==undefined&&body.periodicidad!==undefined)sh.getRange(row,idx.Periodicidad+1).setValue(String(body.periodicidad||'SEMANAL').toUpperCase());
  if(idx.Activa!==undefined)sh.getRange(row,idx.Activa+1).setValue(true);
  log_('CUENTA',accountId,'UPDATE_ACCOUNT',JSON.stringify({name:name,type:type,amount:type==='SEMANAL'?amount:0,priority:priority,order:order,from:from,to:to,entity:body.entidad||'',periodicity:body.periodicidad||''}),device);
  return{ok:true};
}

function createAccount_(body,device){
  const ss=SpreadsheetApp.openById(mainSpreadsheetId_()),sh=ss.getSheetByName('Cuentas');
  const headers=sh.getRange(1,1,1,sh.getLastColumn()).getValues()[0].map(String);
  const name=String(body.nombre||'').trim();if(!name)return{ok:false,message:'Nombre requerido.'};
  const entity=String(body.entidad||'NEGOCIO').toUpperCase();
  if(!['NEGOCIO','CATA'].includes(entity))return{ok:false,message:'La creación desde esta vista solo está habilitada para Negocio y Cata.'};
  const type=String(body.tipo||'SEMANAL').toUpperCase(),priority=String(body.prioridad||'BAJA').toUpperCase();
  if(['SEMANAL','AUTOMATICO_PLAN','REMANENTE'].indexOf(type)<0)return{ok:false,message:'Tipo de cuenta inválido.'};
  if(['CRITICA','MEDIA','BAJA'].indexOf(priority)<0)return{ok:false,message:'Prioridad inválida.'};
  const periodicity=String(body.periodicidad||'SEMANAL').toUpperCase();
  const base=String(body.accountId||name).toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'').slice(0,30)||'cuenta';
  const prefix=entity==='CATA'?'cata_':'soc_';
  const accountId=(base.indexOf(prefix)===0?base:prefix+base)+'_'+Date.now();
  const current=sheetObjects_(sh);if(current.some(r=>String(r.CuentaID)===accountId))return{ok:false,message:'La cuenta ya existe.'};
  const data={CuentaID:accountId,Nombre:name,Tipo:type,Monto:type==='SEMANAL'?Math.max(0,num_(body.monto)):0,Prioridad:priority,Orden:Math.max(1,Math.round(num_(body.orden)||99)),VigenteDesde:String(body.vigenteDesde||Utilities.formatDate(new Date(),TZ,'yyyy-MM-dd')),VigenteHasta:String(body.vigenteHasta||''),Activa:true,Entidad:entity,Periodicidad:periodicity};
  sh.appendRow(headers.map(h=>Object.prototype.hasOwnProperty.call(data,h)?data[h]:''));
  log_('CUENTA',accountId,'CREATE_ACCOUNT',JSON.stringify(data),device);
  return{ok:true,accountId:accountId};
}

function deleteAccount_(body,device){
  const accountId=String(body.accountId||'').trim();if(!accountId)return{ok:false,message:'Cuenta requerida.'};
  const ss=SpreadsheetApp.openById(mainSpreadsheetId_()),sh=ss.getSheetByName('Cuentas');
  const values=sh.getDataRange().getValues(),headers=values[0].map(String),idx={};headers.forEach((h,i)=>idx[h]=i);
  let row=-1;for(let r=1;r<values.length;r++)if(String(values[r][idx.CuentaID])===accountId){row=r+1;break;}
  if(row<0)return{ok:false,message:'Cuenta no encontrada.'};
  const entity=idx.Entidad!==undefined?String(sh.getRange(row,idx.Entidad+1).getValue()||'PERSONAL').toUpperCase():'PERSONAL';
  if(!['PERSONAL','NEGOCIO','CATA'].includes(entity))return{ok:false,message:'Entidad inválida.'};
  if(idx.Activa===undefined)return{ok:false,message:'La columna Activa no existe.'};
  sh.getRange(row,idx.Activa+1).setValue(false);
  log_('CUENTA',accountId,'DISABLE_ACCOUNT','Cuenta desactivada; historial conservado',device);
  return{ok:true};
}

function pendingStatus_(value){return ['PENDIENTE','PARCIAL','CERRADA_PENDIENTE'].includes(String(value||'').trim().toUpperCase());}
function operationalTuesday_(){
  const today=Utilities.formatDate(new Date(),TZ,'yyyy-MM-dd'),d=new Date(today+'T00:00:00Z');
  d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7+1);
  return Utilities.formatDate(d,'UTC','yyyy-MM-dd');
}
function pendingPlanCards_(){
  // Return the authoritative pending list with bootstrap; a missing external source
  // must fail the fresh read rather than silently manufacture historical debt.
  const legacy=SpreadsheetApp.openById(planSpreadsheetId_()),ss=SpreadsheetApp.openById(mainSpreadsheetId_());
  return sheetObjects_(ss.getSheetByName('Vehiculos')).map(v=>{
    const active=bool_(v.PlanIntegracionActiva),tab=String(v.PlanSheetTab||''),sh=active&&tab?legacy.getSheetByName(tab):null;
    if(active&&!sh)throw new Error('No se pudo leer el plan de '+String(v.Nombre||v.VehicleID));
    return {vehicleId:String(v.VehicleID),integrationActive:active,legacyPending:sh?legacyObligationsTo_(sh,'9999-12-31').filter(r=>pendingStatus_(r.state)).map(r=>({date:r.date,week:r.week,quota:r.amount,state:r.state})):[]};
  });
}
function reversedPayments_(ss){
  const sh=ss.getSheetByName('Historial');if(!sh)return[];
  return sh.getDataRange().getValues().slice(1).filter(r=>String(r[4])==='DELETE_PAYMENT').map(r=>{try{return JSON.parse(r[5]);}catch(e){return null;}}).filter(r=>r&&r.key&&r.reversed);
}
function closeUberWeeks_(main,vehicleId,affectedDates){
  const sh=main.getSheetByName('Uber_Semanas'),values=sh.getDataRange().getValues(),headers=values[0].map(String),stateIdx=headers.indexOf('Estado');
  if(stateIdx<0)return;
  for(let i=1;i<values.length;i++){
    if(String(values[i][1])!==vehicleId)continue;
    const date=ymd_(values[i][4]);
    if(affectedDates&&!affectedDates.has(date))continue;
    const quota=num_(values[i][11]),received=sumReceived_(main,vehicleId,date);
    const vehicle=vehicleObjectById_(vehicleId),tab=SpreadsheetApp.openById(planSpreadsheetId_()).getSheetByName(String(vehicle.PlanSheetTab));
    const plan=legacyObligationsTo_(tab,date).find(r=>r.date===date);
    const state=(plan&&!pendingStatus_(plan.state))||received>=quota-PAYMENT_TOLERANCE_CRC_?'PAGADA':date<operationalTuesday_()?'CERRADA_PENDIENTE':'PENDIENTE';
    sh.getRange(i+1,stateIdx+1).setValue(state);
  }
}

function backupSheet_(sheet){
  if(!sheet)return null;
  const range=sheet.getDataRange(),values=range.getValues(),formulas=range.getFormulas();
  return{sheet:sheet,values:values.map((row,i)=>row.map((v,j)=>formulas[i][j]||v))};
}
function restoreSheet_(backup){
  if(!backup)return;
  const sh=backup.sheet,rows=backup.values.length,width=backup.values[0].length;
  if(sh.getMaxRows()<rows)sh.insertRowsAfter(sh.getMaxRows(),rows-sh.getMaxRows());
  const current=sh.getLastRow();
  sh.getRange(1,1,rows,width).setValues(backup.values);
  if(current>rows)sh.getRange(rows+1,1,current-rows,width).clearContent();
}
