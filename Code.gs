const SPREADSHEET_ID = '11SrpxYfydVP7uZdmcr2yPHl8nbtQPTKbD_JwI5_AU94';
const PLAN_PAGOS_FALLBACK_ID = '1OA-K2pNfP5GEhRDKhm4H4LBZBpNhWhbj0DnTMngjWq4';
const MAX_FAILS_BEFORE_TOKEN = 2;
const TOKEN_TTL_MIN = 10;
const SESSION_PREFIX = 'session_';
const COLLECTION_SESSION_PREFIX_ = 'collection_session_';
const COLLECTION_TOKEN_PREFIX_ = 'tc_';
const COLLECTION_KEY_PROPERTY_ = 'FLOTILLA_TIFFANY_KEY_HASH';
const COLLECTION_GOOGLE_EMAIL_PROPERTY_ = 'FLOTILLA_TIFFANY_GOOGLE_EMAIL';
const COLLECTION_GOOGLE_TEST_EMAIL_PROPERTY_ = 'FLOTILLA_COBROS_TEST_GOOGLE_EMAIL';
const COLLECTION_GOOGLE_BRIDGE_PROPERTY_ = 'FLOTILLA_COBROS_GOOGLE_SHARED_KEY';
const COLLECTION_GOOGLE_PROOF_MS_ = 60000;
const COLLECTION_USERNAME_ = 'tiffany';
const COLLECTION_ACTIONS_ = new Set([
  'bootstrap','getPlanDashboard','getQuotaEdit','markPayment','unmarkPayment','saveUberWeek','reverseUberWeek','editVehicleQuota'
]);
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
      case 'loginCollections': result = loginCollections_(body); break;
      case 'loginCollectionsGoogle': result = loginCollectionsGoogle_(body); break;
      case 'getCollectionsAccess': result = protected_(body, getCollectionsAccess_); break;
      case 'rotateCollectionsAccess': result = protected_(body, rotateCollectionsAccess_); break;
      case 'revokeCollectionsAccess': result = protected_(body, revokeCollectionsAccess_); break;
      case 'requestToken': result = requestToken_(body); break;
      case 'validateSession': {
        const {ok,role}=validateSession_(body);
        result={ok,role}; break;
      }
      case 'logout': result = logout_(body); break;
      case 'bootstrap': result = protected_(body, bootstrap_); break;
      case 'markPayment': result = protected_(body, markPayment_); break;
      case 'unmarkPayment': result = protected_(body, unmarkPayment_); break;
      case 'reverseUberWeek': result = protected_(body, reverseUberWeek_); break;
      case 'createVehicle': result = protected_(body, createVehicle_); break;
      case 'updateVehicleConfig': result = protected_(body, updateVehicleConfig_); break;
      case 'updateAccount': result = protected_(body, updateAccount_); break;
      case 'updateManagedExpenses': result = protected_(body, updateManagedExpenses_); break;
      case 'setCataEnvelope': result = protected_(body, setCataEnvelope_); break;
      case 'createAccount': result = protected_(body, createAccount_); break;
      case 'deleteAccount': result = protected_(body, deleteAccount_); break;
      case 'getPlanDashboard': result = protected_(body, getPlanDashboard_); break;
      case 'saveUberWeek': result = protected_(body, saveUberWeek_); break;
      case 'getQuotaEdit': result = protected_(body, getQuotaEdit_); break;
      case 'editVehicleQuota': result = protected_(body, editVehicleQuota_); break;
      case 'editDannyQuota': result = protected_(body, editDannyQuota_); break;
      case 'syncCentral': result = {ok:true,disabled:true,message:'Sincronización pausada.'}; break;
      case 'syncGlobalAccount': result = protected_(body, syncCentralAction_); break;
      case 'confirmCollectionsCentral': result = protected_(body, confirmCollectionsCentral_); break;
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
  return {ok:true,sessionToken:session,role:'admin'};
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
function secureEqual_(a,b) {
  if (!a || !b || a.length!==b.length) return false;
  let difference=0;
  for (let i=0;i<a.length;i++) difference |= a.charCodeAt(i)^b.charCodeAt(i);
  return difference===0;
}

function loginCollections_(body) {
  const username=String(body.username||'').trim().toLowerCase();
  const credential=String(body.password||'').trim();
  const denied={ok:false,message:'Usuario o clave incorrectos.'};
  if (username!==COLLECTION_USERNAME_ || !/^[0-9a-f-]{68}$/i.test(credential)) return denied;
  const properties=props_(), actual=hash_(credential), device=safeDevice_(body.deviceId);
  const lock=LockService.getScriptLock();
  if (!lock.tryLock(10000)) return {ok:false,message:'Otro movimiento está en curso. Intentá ingresar nuevamente.'};
  try {
    if (collectionGoogleSettings_(properties)) return {ok:false,message:'Ingresá con Google desde el portal de cobros.'};
    if (!secureEqual_(actual,properties.getProperty(COLLECTION_KEY_PROPERTY_))) return denied;
    const session=COLLECTION_TOKEN_PREFIX_+randomSession_(), now=Date.now();
    sessionProperties_(properties).filter(item=>!sessionIsCurrent_(item.data,now))
      .forEach(item=>properties.deleteProperty(item.key));
    properties.setProperty(sessionKey_(session),JSON.stringify({device,createdAt:now,keyHash:actual}));
    return {ok:true,sessionToken:session,role:'collections'};
  } finally { lock.releaseLock(); }
}

function collectionGoogleSettings_(properties) {
  const email=String(properties.getProperty(COLLECTION_GOOGLE_EMAIL_PROPERTY_)||'').trim().toLowerCase();
  const key=String(properties.getProperty(COLLECTION_GOOGLE_BRIDGE_PROPERTY_)||'');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^[0-9a-f]{64}$/.test(key)) return null;
  const testEmail=String(properties.getProperty(COLLECTION_GOOGLE_TEST_EMAIL_PROPERTY_)||'').trim().toLowerCase();
  return {email,key,testEmail};
}

function collectionGoogleActor_(settings,email) {
  if (!settings || !email) return null;
  if (settings.email===email) return 'Tiffany';
  return settings.testEmail===email ? email : null;
}

function loginCollectionsGoogle_(body) {
  const denied={ok:false,message:'Esta cuenta de Google no tiene acceso a Cobros.'};
  const email=String(body.googleEmail||'').trim().toLowerCase();
  const stamp=body.googleIssuedAt, nonce=String(body.googleNonce||'');
  const signature=String(body.googleSignature||''), device=safeDevice_(body.deviceId);
  if (!Number.isSafeInteger(stamp) || Math.abs(Date.now()-stamp)>COLLECTION_GOOGLE_PROOF_MS_ ||
      !/^[0-9a-f-]{36}$/i.test(nonce) || !/^[0-9a-f]{64}$/.test(signature) ||
      !/^google_[0-9a-f]{64}$/.test(device)) return denied;
  const properties=props_(), settings=collectionGoogleSettings_(properties);
  if (!collectionGoogleActor_(settings,email)) return denied;
  const material=JSON.stringify(['flotilla-cobros-google-v1',email,device,stamp,nonce]);
  const expected=Utilities.computeHmacSha256Signature(material,settings.key,Utilities.Charset.UTF_8)
    .map(byte=>('0'+(byte&255).toString(16)).slice(-2)).join('');
  if (!secureEqual_(signature,expected)) return denied;

  const lock=LockService.getScriptLock();
  if (!lock.tryLock(10000)) return {ok:false,message:'Otro movimiento está en curso. Intentá ingresar nuevamente.'};
  try {
    const current=collectionGoogleSettings_(properties);
    const actor=collectionGoogleActor_(current,email);
    if (!actor || !secureEqual_(current.key,settings.key) ||
        Math.abs(Date.now()-stamp)>COLLECTION_GOOGLE_PROOF_MS_) return denied;
    const nonceKey='google_cobros_nonce_'+nonce;
    if (cache_().get(nonceKey)) return denied;
    cache_().put(nonceKey,'1',2*COLLECTION_GOOGLE_PROOF_MS_/1000);
    const session=COLLECTION_TOKEN_PREFIX_+randomSession_(), now=Date.now();
    sessionProperties_(properties).filter(item=>!sessionIsCurrent_(item.data,now))
      .forEach(item=>properties.deleteProperty(item.key));
    properties.setProperty(sessionKey_(session),JSON.stringify({device,createdAt:now,googleEmail:email,googleKeyHash:hash_(current.key)}));
    log_('AUTH',actor,'COLLECTION_GOOGLE_LOGIN','Sesión de Cobros iniciada con Google',actor);
    return {ok:true,sessionToken:session,role:'collections'};
  } finally { lock.releaseLock(); }
}

function getCollectionsAccess_() {
  const properties=props_(), google=collectionGoogleSettings_(properties);
  return {ok:true,username:COLLECTION_USERNAME_,active:!!google||!!properties.getProperty(COLLECTION_KEY_PROPERTY_),
    googleEmail:google?.email||null};
}

function rotateCollectionsAccess_(body, device) {
  const properties=props_();
  if (collectionGoogleSettings_(properties)) return {ok:false,message:'El acceso de Tiffany está configurado con Google.'};
  const password=randomSession_();
  properties.setProperty(COLLECTION_KEY_PROPERTY_,hash_(password));
  revokeCollectionSessions_(properties);
  log_('AUTH','Tiffany','COLLECTION_KEY_ROTATED','Acceso de cobros habilitado',device);
  return {ok:true,username:COLLECTION_USERNAME_,password,active:true};
}

function revokeCollectionsAccess_(body, device) {
  const properties=props_();
  properties.deleteProperty(COLLECTION_KEY_PROPERTY_);
  properties.deleteProperty(COLLECTION_GOOGLE_EMAIL_PROPERTY_);
  properties.deleteProperty(COLLECTION_GOOGLE_TEST_EMAIL_PROPERTY_);
  revokeCollectionSessions_(properties);
  log_('AUTH','Tiffany','COLLECTION_ACCESS_REVOKED','Acceso de cobros deshabilitado',device);
  return {ok:true,username:COLLECTION_USERNAME_,active:false};
}

function revokeCollectionSessions_(properties) {
  sessionProperties_(properties).filter(item=>item.key.startsWith(COLLECTION_SESSION_PREFIX_))
    .forEach(item=>properties.deleteProperty(item.key));
}

function sessionKey_(token) {
  return (token.startsWith(COLLECTION_TOKEN_PREFIX_) ? COLLECTION_SESSION_PREFIX_ : SESSION_PREFIX)+hash_(token);
}

function readSession_(raw) {
  try {
    const data = JSON.parse(raw);
    return data && typeof data.device === 'string' ? data : null;
  } catch (_) { return null; }
}

function sessionProperties_(properties) {
  return Object.entries(properties.getProperties())
    .filter(([key]) => /^(?:collection_)?session_[0-9a-f]{64}$/.test(key))
    .map(([key,raw]) => ({key, data:readSession_(raw)}));
}

function sessionIsCurrent_(data, now) {
  const createdAt = Number(data && (data.createdAt || data.lastSeen));
  return Number.isFinite(createdAt) && createdAt > 0 && now >= createdAt && now - createdAt < SESSION_TTL_MS;
}

function validateSession_(body) {
  const token = String(body.sessionToken || '');
  if (!token) return {ok:false};
  const key = sessionKey_(token);
  const p = props_();
  const raw = p.getProperty(key);
  if (!raw) return {ok:false};
  const data = readSession_(raw);
  if (!sessionIsCurrent_(data, Date.now())) {
    p.deleteProperty(key);
    return {ok:false};
  }
  if (data.device!==safeDevice_(body.deviceId)) return {ok:false};
  if (key.startsWith(COLLECTION_SESSION_PREFIX_)) {
    const google=collectionGoogleSettings_(p);
    if (google) {
      const actor=collectionGoogleActor_(google,data.googleEmail);
      if (!actor || !secureEqual_(data.googleKeyHash,hash_(google.key))) return {ok:false};
      return {ok:true,role:'collections',actor};
    }
    if (!secureEqual_(data.keyHash,p.getProperty(COLLECTION_KEY_PROPERTY_))) return {ok:false};
    return {ok:true,role:'collections',actor:'Tiffany'};
  }
  return {ok:true,role:'admin'};
}

function logout_(body) {
  const token = String(body.sessionToken || '');
  if (token) {
    const p = props_();
    const key = sessionKey_(token);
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

function protected_(body, handler) {
  const action=String(body.action||''), session=validateSession_(body);
  if (!session.ok) return {ok:false,authRequired:true,message:'La sesión terminó. Ingresá nuevamente.'};
  const collections=session.role==='collections';
  if (collections && !COLLECTION_ACTIONS_.has(action)) return {ok:false,forbidden:true,message:'Acción reservada para administración.'};
  const actor=collections ? session.actor : safeDevice_(body.deviceId);
  const invoke=()=>{
    try {
      const result=handler(body,actor,session);
      return collections ? collectionResponse_(action,result) : result;
    } catch (error) {
      if (!collections) throw error;
      console.error(error);
      return {ok:false,message:'No se pudo completar el movimiento. Recargá los datos antes de reintentar.'};
    }
  };
  const mutations=['updateVehicleConfig','markPayment','unmarkPayment','reverseUberWeek','saveUberWeek','editDannyQuota','editVehicleQuota',
    'updateAccount','updateManagedExpenses','setCataEnvelope','createAccount','deleteAccount','syncManagedGlobal','confirmCollectionsCentral','rotateCollectionsAccess','revokeCollectionsAccess'];
  if (!mutations.includes(action)) return invoke();
  const lock=LockService.getScriptLock();
  if (!lock.tryLock(10000)) return {ok:false,message:'Otro movimiento está en curso. Reintentá.'};
  try {
    if (collections && !validateSession_(body).ok) return {ok:false,authRequired:true,message:'La sesión terminó. Ingresá nuevamente.'};
    return invoke();
  } finally { lock.releaseLock(); }
}

function selectFields_(row, fields) {
  return Object.fromEntries(fields.filter(field=>Object.prototype.hasOwnProperty.call(row,field)).map(field=>[field,row[field]]));
}

function collectionReversal_(row) {
  return selectFields_(row,['key','pagoId','amount','date','origin','createdAt','reversed','uberSemanaId','entity','quotaAdjustment']);
}

function collectionResponse_(action,result) {
  if (['bootstrap','getPlanDashboard','getQuotaEdit'].includes(action)) return result;
  const publicResult=selectFields_(result,['ok','message','notFound','alreadyReversed','pagoId','amountApplied','totalReceived','pending',
    'status','uberSemanaId','amount','deferred','dueDate','tailCount','lastDueDate','uberReleased',
    'rawAvailable','carryIn','targetPending','unapplied']);
  if (Array.isArray(result.reversals)) publicResult.reversals=result.reversals.map(collectionReversal_);
  return publicResult;
}

function collectionUberVehicle_(vehicle) {
  return vehicle && String(vehicle.TipoCobro||'').toUpperCase()==='UBER' &&
    String(vehicle.OperacionEstado||'ACTIVO').toUpperCase()==='ACTIVO' &&
    String(vehicle.Estado||'ACTIVO').toUpperCase()!=='INACTIVO' && bool_(vehicle.PlanIntegracionActiva);
}

function collectionPaymentSources_(history) {
  const sources=new Map();
  for (const row of history) {
    const [ ,timestamp,entity,reference,action,detail,actor]=row;
    if (action!=='ADD_PAYMENT' && action!=='SAVE_WEEK' && action!=='ADJUST_WEEK_QUOTA') continue;
    let payload;
    try { payload=JSON.parse(detail); } catch (_) { continue; }
    if (!payload) continue;
    if (action==='ADJUST_WEEK_QUOTA') {
      const previous=sources.get(String(payload.previousPaymentId||''));
      if (previous && payload.paymentId) sources.set(String(payload.paymentId),previous);
      continue;
    }
    const wasCollections=payload.collections===true ||
      (action==='ADD_PAYMENT' && entity==='PAGO' && actor==='Tiffany');
    const date=new Date(timestamp);
    if (!Number.isFinite(date.getTime())) continue;
    const registeredAt=date.toISOString();
    if (action==='ADD_PAYMENT' && wasCollections) {
      sources.set(String(reference),{actor:String(actor),registeredAt,requiresApproval:payload.requiresCentralApproval===true});
    }
    if (action==='SAVE_WEEK' && Array.isArray(payload.allocations)) {
      payload.allocations.forEach(allocation=>{
        const source=allocation.collectionSource || (wasCollections ? {actor:String(actor),registeredAt,requiresApproval:payload.requiresCentralApproval===true} : null);
        if (allocation.pagoId && source) sources.set(String(allocation.pagoId),source);
      });
    }
  }
  return sources;
}

function collectionCentralReview_(history) {
  const review = new Map();
  for (const [,,,reference,action,detail] of history) {
    if (!['COLLECTIONS_CENTRAL_CONFIRMED','COLLECTIONS_CENTRAL_SENT','ADJUST_WEEK_QUOTA','SAVE_WEEK'].includes(action)) continue;
    const payload = parseUberAudit_(detail);
    if (!payload) continue;
    if (action === 'COLLECTIONS_CENTRAL_CONFIRMED' || action === 'COLLECTIONS_CENTRAL_SENT') {
      for (const id of payload.paymentIds || []) {
        if (action === 'COLLECTIONS_CENTRAL_SENT') review.set(id,'sent');
        else if (!review.has(id)) review.set(id,'confirmed');
      }
    } else {
      const replacements = action === 'SAVE_WEEK' ? payload.allocations || [] :
        [{previousPaymentId:payload.previousPaymentId,pagoId:payload.paymentId}];
      for (const item of replacements) {
        const prior = review.get(String(item.previousPaymentId || ''));
        if (prior && item.pagoId) review.set(String(item.pagoId),prior);
      }
    }
  }
  return review;
}

function paymentEligibleForCentral_(payment, sources, review) {
  const id = String(payment.PagoID);
  return !sources.get(id)?.requiresApproval || review.has(id);
}

function confirmCollectionsCentral_(body, actor) {
  const ids = body.paymentIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > 150 ||
      ids.some(id => typeof id !== 'string' || !id || id.length > 100)) {
    return {ok:false,message:'Seleccioná los movimientos de cobros que querés confirmar.'};
  }

  const main = SpreadsheetApp.openById(mainSpreadsheetId_());
  const historySheet = main.getSheetByName('Historial');
  const history = historySheet.getDataRange().getValues().slice(1);
  const sources = collectionPaymentSources_(history);
  const review = collectionCentralReview_(history);
  const payments = new Map(sheetObjects_(main.getSheetByName('Pagos_Reales')).map(payment => [String(payment.PagoID),payment]));
  const vehicles = new Map(sheetObjects_(main.getSheetByName('Vehiculos')).map(vehicle => [String(vehicle.VehicleID),vehicle]));
  const pending = [...new Set(ids)].filter(id => review.get(id) !== 'sent');
  if (!pending.length) return {ok:true,sent:true};

  const groups = new Set();
  for (const id of pending) {
    const payment = payments.get(id);
    if (!payment || !sources.has(id)) {
      return {ok:false,message:'Un cobro cambió o fue reversado. Recargá para revisar los movimientos vigentes.'};
    }
    const vehicle = vehicles.get(String(payment.VehicleID));
    const entity = vehicle && String(vehicle.Entidad || 'PERSONAL').toUpperCase();
    const week = centralPaymentDistribution_(payment.FechaProgramada, payment.FechaReal || payment.CreatedAt, entity).weekDate;
    if (!['PERSONAL','CATA','NEGOCIO'].includes(entity) || !week) {
      return {ok:false,message:'Un cobro carece de entidad o semana de distribución.'};
    }
    groups.add(entity+'|'+week);
  }
  if (groups.size !== 1) return {ok:false,message:'Confirmá juntos los cobros de una misma entidad y semana.'};
  const [entity,week] = [...groups][0].split('|');
  const writeReview = (action,paymentIds) => {
    appendFlotillaHistory_(historySheet,'CENTRAL_SYNC',entity+'|'+week,action,{paymentIds},actor);
    SpreadsheetApp.flush();
  };
  const newlyConfirmed = pending.filter(id => !review.has(id));
  if (newlyConfirmed.length) {
    writeReview('COLLECTIONS_CENTRAL_CONFIRMED',newlyConfirmed);
    newlyConfirmed.forEach(id => review.set(id,'confirmed'));
  }

  try {
    const result = entity === 'PERSONAL'
      ? syncConfirmedPersonalCollections_(main,week,pending,sources,review,actor)
      : managedGlobalSyncSafe_(main,entity,[week],Math.min(...pending.map(id => managedGlobalRegisteredAt_(payments.get(id)))) || Date.now());
    const error = result?.results?.find(row => row.error)?.error || result?.detail;
    if (!result?.ok || error || result.disabled || result.skipped) {
      return {ok:true,sent:false,message:error || result?.message || 'Quedó pendiente el envío al archivo de cuentas.'};
    }
    writeReview('COLLECTIONS_CENTRAL_SENT',pending);
    return {ok:true,sent:true,
      message:result.message || 'Movimientos confirmados en el archivo de cuentas.'};
  } catch (error) {
    return {ok:true,sent:false,message:String(error.message || error)};
  }
}

function bootstrap_(body, actor, session) {
  const ss=SpreadsheetApp.openById(mainSpreadsheetId_()), collections=session?.role==='collections';
  let dannyPlan = null;
  try { dannyPlan = dannyPlanRows_().rows; } catch (error) { console.warn('Plan Danny: '+error.message); }
  const history=ss.getSheetByName('Historial')?.getDataRange().getValues().slice(1)||[];
  const vehicles=sheetObjects_(ss.getSheetByName('Vehiculos'));
  const data={ok:true,role:collections?'collections':'admin',
    capabilities:{editVehicleQuota:true,adjustDannyUberQuota:true,safeUber:true,reverseUberWeek:true,editDannyQuota:!collections&&!!dannyPlan?.length,
      specificManualReversal:true,centralSyncReady:false,globalAccountSyncReady:!collections&&globalSyncReady_(),manageCollectionsAccess:!collections},
    dannyPlan,quotaAdjustments:readQuotaAdjustments_(ss),vehicles,
    accounts:collections?[]:sheetObjects_(ss.getSheetByName('Cuentas')),
    payments:sheetObjects_(ss.getSheetByName('Pagos_Reales')),plans:plansWithExternalSchedule_(vehicles,sheetObjects_(ss.getSheetByName('Plan_Pagos'))),
    reversedPayments:reversedPayments_(ss,history),uberWeeks:sheetObjects_(ss.getSheetByName('Uber_Semanas'))};
  if (!collections) {
    data.cataEnvelopes = cataEnvelopeRows_(ss.getSheetByName(CATA_ENVELOPE_SHEET_))
      .map(({week,accountId,cents}) => ({week,accountId,cents}));
    const sources=collectionPaymentSources_(history);
    const review=collectionCentralReview_(history);
    data.payments.forEach(payment=>{
      const source=sources.get(String(payment.PagoID));
      if (source) payment.collectionSource={...source, centralStatus:review.get(String(payment.PagoID)) || 'awaiting'};
    });
    return data;
  }
  const uberIds=new Set(data.vehicles.filter(collectionUberVehicle_).map(v=>String(v.VehicleID)));
  data.uberWeeks=data.uberWeeks.map(row=>uberIds.has(String(row.VehicleID)) ? selectFields_(row,[
    'UberSemanaID','VehicleID','Semana','FechaProgramada','Cuota','Estado','GananciasTotales','DevolucionesGastos',
    'AjustesAnteriores','SaldoArrastradoEntrada','ReembolsosTotal','EfectivoChofer','SaldoSemana','MontoDisponibleBruto'
  ]) : selectFields_(row,['UberSemanaID','VehicleID','Semana','FechaProgramada','Cuota','Estado']));
  const fields={
    vehicles:['VehicleID','Nombre','Marca','Modelo','CuotaSemanal','FechaInicio','FechaFin','Estado','Frecuencia','CreatedAt','Entidad','TipoCobro','OperacionEstado','PlanIntegracionActiva'],
    plans:['PlanID','VehicleID','Semana','FechaProgramada','CuotaTotal','EstadoPlan','PlanExterno'],
    payments:['PagoID','PlanID','VehicleID','FechaProgramada','FechaReal','MontoEsperado','MontoRecibido','Estado','CreatedAt','Origen','UberSemanaID'],
    quotaAdjustments:['VehicleID','FechaProgramada','Semana','CuotaTotal','Diferida','FinOriginal']
  };
  Object.keys(fields).forEach(key=>data[key]=data[key].map(row=>selectFields_(row,fields[key])));
  data.dannyPlan=dannyPlan?.map(row=>selectFields_(row,['date','week','amount','state','deferred']))||[];
  data.reversedPayments=data.reversedPayments.map(collectionReversal_);
  return data;
}

function collectionExpectedPayment_(book, vehicle, date) {
  const plans=sheetObjects_(book.getSheetByName('Plan_Pagos')).filter(row=>String(row.VehicleID)===String(vehicle.VehicleID));
  const explicit=plans.find(row=>ymd_(row.FechaProgramada)===date);
  if (explicit) return num_(explicit.CuotaTotal ?? vehicle.CuotaSemanal);
  if (!plans.length && calendarQuotaDates_(vehicle).includes(date)) return num_(vehicle.CuotaSemanal);
  return 0;
}

function markPayment_(body,device,session){
  const requested=num_(body.montoRecibido),vehicleId=String(body.vehicleId||''),date=ymd_(body.fechaProgramada);
  let expected=num_(body.montoEsperado);
  if(requested<=0)return{ok:false,message:'El abono debe ser mayor a ₡0.'};
  if(!vehicleId||!date)return{ok:false,message:'Vehículo y fecha programada son requeridos.'};
  const startedAt = Date.now();
  const vehicle=vehicleObjectById_(vehicleId);
  const ss=SpreadsheetApp.openById(mainSpreadsheetId_()), sh=ss.getSheetByName('Pagos_Reales');
  const collections=session?.role==='collections';
  if (collections) {
    if (!vehicle || !/^\d{4}-\d{2}-\d{2}$/.test(String(body.fechaProgramada||'')) ||
        ['FINALIZADO','CANCELADO'].includes(String(vehicle.OperacionEstado||vehicle.Estado).toUpperCase())) {
      return {ok:false,message:'Seleccioná una cuota de un vehículo activo.'};
    }
    const reference=String(body.pagoId||'').trim();
    if (reference && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(reference)) {
      return {ok:false,message:'La referencia del abono no es válida.'};
    }
    const note=String(body.nota||'').slice(0,500);
    body={...body,planId:vehicleId+'|'+date,fechaReal:Utilities.formatDate(new Date(),TZ,'yyyy-MM-dd'),
      origen:'MANUAL',uberSemanaId:'',nota:/^\s*[=+@-]/.test(note)?"'"+note:note};
  }
  const paymentId = String(body.pagoId || '').trim();
  if (paymentId) {
    const existing = sheetObjects_(sh).find(payment => String(payment.PagoID) === paymentId);
    if (existing) {
      if (String(existing.VehicleID) !== vehicleId || ymd_(existing.FechaProgramada) !== date) {
        return {ok:false,message:'La referencia corresponde a otra cuota. Recargá antes de continuar.'};
      }
      const totalReceived = sumReceived_(ss, vehicleId, date);
      const pending = Math.max(0, num_(existing.MontoEsperado) - totalReceived);
      const globalDistribution = collections ? null : managedGlobalSyncSafe_(ss, managedEntity_(vehicle),
        [managedGlobalWeek_(existing)], managedGlobalRegisteredAt_(existing) || startedAt);
      return {ok:true,pagoId:paymentId,amountApplied:num_(existing.MontoRecibido),totalReceived,
        pending:pending > PAYMENT_TOLERANCE_CRC_ ? pending : 0,status:String(existing.Estado),globalDistribution};
    }
    if (reversedPayments_(ss).some(payment=>payment.pagoId===paymentId)) {
      return {ok:false,message:'Este abono ya se reversó. Abrí la cuota para registrar otro.'};
    }
  }
  const adjusted = readQuotaAdjustments_(ss).find(row=>String(row.VehicleID)===vehicleId && ymd_(row.FechaProgramada)===date);
  if (adjusted) expected=num_(adjusted.CuotaTotal);
  const dannyQuota = vehicleId === DANNY_VEHICLE_ID_ && bool_(vehicle?.PlanIntegracionActiva)
    ? dannyPlanRows_().rows.find(row => row.date === date) : null;
  if (vehicleId === DANNY_VEHICLE_ID_ && bool_(vehicle?.PlanIntegracionActiva)) {
    if (!dannyQuota) return {ok:false, message:'No encontré esta cuota en el plan de Danny.'};
    expected = dannyQuota.amount;
    if (date<operationalTuesday_() && dannyQuota.state && !pendingStatus_(dannyQuota.state)) {
      return {ok:false,message:'Esta cuota histórica no está pendiente en el plan.'};
    }
    if (expected <= 0) return {ok:false, message:'Esta semana no tiene cobro. El monto está diferido al final.'};
  }
  if (adjusted && expected<=0) return {ok:false,message:'Esta cuota quedó en cero y el monto está diferido al final.'};
  if (!adjusted && !dannyQuota) {
    const external=vehicle && bool_(vehicle.PlanIntegracionActiva) && externalPlanSheet_(vehicle);
    if (external) {
      const quota=legacyObligationsTo_(external,date).find(r=>r.date===date && r.hasAmount);
      if (!quota || quota.amount<=0) return {ok:false,message:'Esta fecha no tiene una cuota abierta en el plan.'};
      if (date<operationalTuesday_() && quota.state && !pendingStatus_(quota.state)) {
        return {ok:false,message:'Esta cuota histórica no está pendiente en el plan.'};
      }
      const actual=Math.round(quota.amount*100)/100;
      if (Math.abs(expected-actual)>.005) {
        return {ok:false,message:'El monto del plan cambió. Recargá Flotilla para registrar el abono con la cuota actual.'};
      }
      expected=actual;
    } else if (collections) expected=collectionExpectedPayment_(ss,vehicle,date);
  }
  if (collections && expected<=0) return {ok:false,message:'La fecha no corresponde a una cuota disponible para cobrar.'};
  const already=sumReceived_(ss,vehicleId,date),remaining=expected>0?Math.max(0,expected-already):requested;
  if(expected>0&&remaining<=PAYMENT_TOLERANCE_CRC_)return{ok:false,message:'Esta cuota ya está completamente pagada.'};
  const amount=expected>0?Math.min(requested,remaining):requested,now=new Date(),pagoId=paymentId||Utilities.getUuid(),after=already+amount,state=expected>0&&after>=expected-PAYMENT_TOLERANCE_CRC_?'PAGADO':'PARCIAL';
  const audit = {vehicleId,amount,requested,origin:body.origen||'MANUAL',collections,requiresCentralApproval:collections};
  if (collections) {
    // Persist the approval gate before exposing the payment to any Central sync.
    appendFlotillaHistory_(ss.getSheetByName('Historial'),'PAGO',pagoId,'ADD_PAYMENT',audit,device);
    SpreadsheetApp.flush();
  }
  sh.appendRow([pagoId,body.planId||'',vehicleId,date,body.fechaReal||Utilities.formatDate(now,TZ,'yyyy-MM-dd'),expected,amount,state,body.nota||'',now,now,body.origen||'MANUAL',body.uberSemanaId||'']);
  syncLegacyStatusForPayment_(vehicleId,date,expected);
  if (!collections) log_('PAGO',pagoId,'ADD_PAYMENT',JSON.stringify(audit),device);
  const globalDistribution = collections ? null : managedGlobalSyncSafe_(ss, managedEntity_(vehicle),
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
function externalPlanSheet_(vehicle, books) {
  const tab=String(vehicle && vehicle.PlanSheetTab || '').trim();
  if (!tab) return null;
  // All test operations use the isolated plan workbook, even when production vehicles have a source override.
  const override=isTestMode_() ? '' : String(vehicle.PlanSpreadsheetID || '').trim();
  if (!books) return SpreadsheetApp.openById(override || planSpreadsheetId_()).getSheetByName(tab);
  if (!books.has(override)) books.set(override,SpreadsheetApp.openById(override || planSpreadsheetId_()));
  return books.get(override).getSheetByName(tab);
}

function quotaPlanIdentity_(vehicle, sheet) {
  if (!sheet) throw new Error('No se encontró la pestaña vinculada de '+String(vehicle.Nombre||vehicle.VehicleID)+'. Revisá Configuración antes de editar.');
  if (isTestMode_()) return sheet;
  const normalize=value=>String(value||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
  const expected=normalize(vehicle.Placa), header=sheet.getRange(1,1,7,Math.min(12,sheet.getLastColumn())).getDisplayValues();
  for(let r=0;r<header.length-1;r++) for(let col=0;col<header[r].length;col++){
    if(normalize(header[r][col])!=='PLACA') continue;
    const found=normalize(header[r+1][col]);
    if(!expected || !found || expected!==found) throw new Error('La placa del plan de '+String(vehicle.Nombre||vehicle.VehicleID)+' no coincide con Flotilla ('+expected+' / '+found+'). No se modificó ningún dato.');
    return sheet;
  }
  // Historical templates do not contain a plate. They retain their exact configured book/tab.
  return sheet;
}

function vehicleObjectById_(vehicleId){
  const ss=SpreadsheetApp.openById(mainSpreadsheetId_()),rows=sheetObjects_(ss.getSheetByName('Vehiculos')); return rows.find(r=>String(r.VehicleID)===String(vehicleId))||null;
}

function legacyObligationsTo_(sheet,targetDate){
  return legacyQuotaRows_(sheet,legacyQuotaLayout_(sheet)).filter(row=>row.date<=targetDate);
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


function dannyUberQuotaMovement_(payments, statements, date) {
  const vehicleId=DANNY_VEHICLE_ID_;
  const weeks=statements.filter(row=>String(row.VehicleID)===vehicleId);
  if (weeks.some(row=>ymd_(row.FechaProgramada)>date)) return null;
  const runs=weeks.filter(row=>ymd_(row.FechaProgramada)===date);
  if (runs.length!==1) return null;
  const runId=String(runs[0].UberSemanaID||'');
  if (!runId) return null;
  const applied=payments.filter(row=>String(row.VehicleID)===vehicleId &&
    ymd_(row.FechaProgramada)===date && String(row.UberSemanaID)===runId &&
    String(row.Origen).toUpperCase()==='UBER');
  return applied.length===1 && applied[0].PagoID ? applied[0] : null;
}

function stageDannyUberQuotaMovement_(paymentSheet, history, payment, adjustedAmount, amountApplied, device) {
  const data=paymentSheet.getDataRange().getValues();
  const columns=data[0].map(String);
  const idCol=columns.indexOf('PagoID'), expectedCol=columns.indexOf('MontoEsperado'), amountCol=columns.indexOf('MontoRecibido');
  const updatedCol=columns.indexOf('UpdatedAt');
  const index=data.findIndex((row,i)=>i>0&&String(row[idCol])===String(payment.PagoID));
  if (index<1 || [expectedCol,amountCol,updatedCol].some(col=>col<0) || !history) {
    throw new Error('No se pudo identificar el movimiento de Uber para ajustar.');
  }
  const old=data[index], next=old.slice(), now=new Date();
  const existingAmount=num_(payment.MontoRecibido), release=centralRound_(existingAmount-amountApplied);
  const audit={key:DANNY_VEHICLE_ID_+'|'+ymd_(payment.FechaProgramada),pagoId:String(payment.PagoID),
    amount:existingAmount,date:ymd_(payment.FechaReal||payment.CreatedAt),origin:'UBER',createdAt:now.toISOString(),
    reversed:true,uberSemanaId:String(payment.UberSemanaID),entity:'PERSONAL',quotaAdjustment:true};
  const keep=amountApplied>0;
  next[idCol]=keep ? Utilities.getUuid() : '';
  next[expectedCol]=adjustedAmount;
  next[amountCol]=amountApplied;
  next[updatedCol]=now;
  const stateCol=columns.indexOf('Estado'), noteCol=columns.indexOf('Nota');
  if (stateCol>=0) next[stateCol]='PAGADO';
  if (noteCol>=0) next[noteCol]='Aplicado desde Uber tras el ajuste de cuota';
  const movement=paymentSheet.getRange(index+1,1,1,old.length);
  const originalFormulas=movement.getFormulas()[0];
  const before=old.map((value,col)=>originalFormulas[col]||value);
  const entries=[
    [Utilities.getUuid(),now,'PAGO',audit.pagoId,'DELETE_PAYMENT',JSON.stringify(audit),device,'AppsScript'],
    [Utilities.getUuid(),now,'UBER',audit.uberSemanaId,'ADJUST_WEEK_QUOTA',
      JSON.stringify({date:ymd_(payment.FechaProgramada),before:existingAmount,applied:amountApplied,released:release,
        previousPaymentId:audit.pagoId,paymentId:next[idCol]||null}),device,'AppsScript']
  ];
  // Keeping the row position makes restoring the original movement possible even if Sheets fails mid-write.
  const auditRow=history.getLastRow()+1;
  const missingRows=auditRow+entries.length-1-history.getMaxRows();
  if (missingRows>0) history.insertRowsAfter(history.getMaxRows(),missingRows);
  const auditRange=history.getRange(auditRow,1,entries.length,8);
  return {
    release,
    write() {
      if (keep) movement.setValues([next]);
      else movement.clearContent();
      auditRange.setValues(entries);
    },
    restore() {
      movement.setValues([before]);
      auditRange.clearContent();
    }
  };
}

function editDannyQuota_(body, device) {
  const vehicle = vehicleObjectById_(DANNY_VEHICLE_ID_);
  if (!vehicle || !bool_(vehicle.PlanIntegracionActiva) || vehicle.PlanSheetTab !== 'S1 Pro') {
    return {ok:false,message:'El plan del S1 Pro no está disponible para editar.'};
  }
  const date = ymd_(body.fechaProgramada), workedDays = body.diasTrabajados;
  if (body.montoCuota === undefined && (!Number.isInteger(workedDays) || workedDays < 0 || workedDays > DANNY_WEEK_DAYS_)) {
    return {ok:false,message:'Ingresá los días trabajados de la semana, de 0 a 7.'};
  }
  const {sheet,values,notes,rows} = dannyPlanRows_(quotaPlanIdentity_(vehicle,externalPlanSheet_(vehicle)));
  if (new Set(rows.map(row=>row.date)).size!==rows.length) return {ok:false,message:'Hay fechas repetidas en el plan de Danny; no se modificó ninguna cuota.'};
  const original = rows.filter(row=>!row.deferred);
  const target = original.find(row=>row.date===date), last = original[original.length-1];
  const weeklyCap = Math.round(num_(vehicle.CuotaSemanal)*100);
  if (!target || weeklyCap<=0) return {ok:false,message:'Seleccioná una semana válida del plan de Danny.'};
  const baseCents = Math.round(target.baseAmount*100);
  const cents = quotaFromInput_(body,baseCents);
  if (cents===null) return {ok:false,message:'Ingresá un importe válido para la cuota de Danny.'};
  const amount = cents/100;
  const oldTail = rows.filter(row=>row.deferred);
  const firstTailIndex = oldTail[0]?.i ?? last.i+1;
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
  const paymentSheet=main.getSheetByName('Pagos_Reales');
  const payments=sheetObjects_(paymentSheet), receipts = new Map();
  payments.forEach(payment=>{
    if (String(payment.VehicleID)!==DANNY_VEHICLE_ID_) return;
    const paidDate = ymd_(payment.FechaProgramada);
    receipts.set(paidDate,(receipts.get(paidDate)||0)+Math.round(num_(payment.MontoRecibido)*100));
  });
  const originalReceivedCents=receipts.get(date)||0;
  const uber = main.getSheetByName('Uber_Semanas');
  const statement = sheetObjects_(uber).filter(row=>String(row.VehicleID)===DANNY_VEHICLE_ID_);
  if (statement.some(row=>ymd_(row.FechaProgramada)>date)) {
    return {ok:false,message:'Esta cuota es anterior a otro registro de Uber. Elegí una semana sin registros posteriores.'};
  }
  let adjustablePayment=null, adjustedUberAmount=null;
  if (cents<originalReceivedCents) {
    adjustablePayment=dannyUberQuotaMovement_(payments,statement,date);
    if (!adjustablePayment || String(adjustablePayment.PagoID)!==String(body.reajustarPagoUberId||'')) {
      return {ok:false,message:'Confirmá el ajuste de la liquidación de Uber más reciente para bajar esta cuota.'};
    }
    const otherReceived=originalReceivedCents-quotaCents_(num_(adjustablePayment.MontoRecibido));
    if (cents<otherReceived) return {ok:false,message:'La cuota no puede bajar de los otros abonos ya registrados.'};
    adjustedUberAmount=(cents-otherReceived)/100;
  }
  if (!pendingStatus_(target.state) && originalReceivedCents===0 && target.amount>0) {
    return {ok:false,message:'Esta cuota figura pagada fuera de Flotilla.'};
  }
  const received=adjustablePayment ? amount : originalReceivedCents/100;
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
  if (adjustablePayment && !savedRange) return {ok:false,message:'No se encontró la fila de la liquidación de Uber.'};
  const adjustment=adjustablePayment
    ? stageDannyUberQuotaMovement_(paymentSheet,main.getSheetByName('Historial'),adjustablePayment,amount,adjustedUberAmount,device)
    : null;
  let paymentWriteStarted=false;
  try {
    write.setValues(next);
    quotaNote.setNote(DANNY_QUOTA_NOTE_+JSON.stringify({...base,workedDays:workedDays??null}));
    if (tailNote) tailNote.setNotes(tailNotes);
    if (savedRange) {
      const [oldQuota,oldBalance,available] = previousSaved[0];
      const state = received>=amount-PAYMENT_TOLERANCE_CRC_?'PAGADA':date<operationalTuesday_()?'CERRADA_PENDIENTE':'PENDIENTE';
      savedRange.setValues([[amount,centralRound_(num_(oldBalance)+num_(oldQuota)-amount),available,state]]);
      box.setValue(amount);
    }
    if (adjustment) {
      paymentWriteStarted=true;
      adjustment.write();
    }
    SpreadsheetApp.flush();
    const confirmed=dannyPlanRows_(sheet).rows, confirmedTail=confirmed.filter(row=>row.deferred);
    if (new Set(confirmed.map(row=>row.date)).size!==confirmed.length ||
      !confirmed.some(row=>row.date===date&&quotaCents_(row.amount)===cents) ||
      confirmedTail.length!==tailCount || confirmedTail.some((row,i)=>row.date!==tailDateAt(i)||row.week!==last.week+i+1||quotaCents_(row.amount)!==quotaCents_(amountAt(i)))) {
      throw new Error('No se confirmó el calendario completo de Danny después de guardar.');
    }
  } catch (error) {
    let restored=true;
    const steps=[
      ()=>{if(paymentWriteStarted) adjustment.restore();},
      ()=>write.setValues(backup),
      ()=>quotaNote.setNote(oldNote),
      ()=>{if(tailNote) tailNote.setNotes(previousTailNotes);},
      ()=>{if(savedRange) savedRange.setValues(previousSaved);},
      ()=>{if(savedRange) box.setValue(oldBox);},
      ()=>SpreadsheetApp.flush()
    ];
    for (const undo of steps) {
      try { undo(); } catch (rollbackError) { restored=false; console.error(rollbackError); }
    }
    return {ok:false,message:(restored?'El ajuste se canceló y se restauró el plan. ':'No se pudo restaurar todo el plan. Revisá el archivo antes de reintentar. ')+error.message};
  }
  log_('CUOTA',DANNY_VEHICLE_ID_,'EDIT_QUOTA',JSON.stringify({date,before:target.amount,workedDays,amount,dueDate,deferred,tailCount}),device);
  if (adjustment) {
    result.uberReleased=adjustment.release;
    try {
      result.globalAdjustment=reconcileGlobalAfterPaymentReversal_(device,date,ymd_(adjustablePayment.FechaReal||adjustablePayment.CreatedAt),true);
    } catch (error) {
      result.globalAdjustment={ok:false,error:String(error.message||error)};
    }
  }
  return result;
}


const QUOTA_ADJUSTMENTS_TAB_ = 'Ajustes_Cuotas';
const QUOTA_ADJUSTMENT_HEADERS_ = [
  'VehicleID','FechaProgramada','Semana','CuotaOriginal','CuotaTotal','Diferida','Seguro','IVA','FinOriginal'
];
const EXTERNAL_QUOTA_NOTE_ = 'Flotilla: cuota original ';
const EXTERNAL_TAIL_NOTE_ = 'Flotilla: cuota diferida al cierre del contrato';

function readQuotaAdjustments_(main) {
  return sheetObjects_(main.getSheetByName(QUOTA_ADJUSTMENTS_TAB_));
}

function calendarQuotaDates_(vehicle) {
  const start = ymd_(vehicle.FechaInicio), end = ymd_(vehicle.FechaFin);
  if (!start || !end || start > end) return [];
  const semiMonthly = String(vehicle.Frecuencia).toUpperCase() === 'QUINCENAL_15_FIN_MES';
  const dates = [];
  let date = semiMonthly ? nextQuotaDueDate_(new Date(start+'T00:00:00Z'), true, true) : new Date(start+'T00:00:00Z');
  const finish = new Date(end+'T00:00:00Z');
  while (date <= finish) {
    dates.push(Utilities.formatDate(date,'UTC','yyyy-MM-dd'));
    date = nextQuotaDueDate_(date, semiMonthly);
  }
  return dates;
}

function nextQuotaDueDate_(date, semiMonthly, includingDate) {
  const y = date.getUTCFullYear(), m = date.getUTCMonth(), d = date.getUTCDate();
  if (!semiMonthly) return new Date(Date.UTC(y,m,d+7));
  if (d < 15 || (includingDate && d === 15)) return new Date(Date.UTC(y,m,15));
  const last = new Date(Date.UTC(y,m+1,0));
  return date < last || (includingDate && date.getTime() === last.getTime()) ? last : new Date(Date.UTC(y,m+1,15));
}

function quotaCents_(amount) {
  return Math.round(Number(amount)*100);
}

function quotaFromInput_(body, baseCents) {
  if (body.diasTrabajados !== undefined) {
    const days = body.diasTrabajados;
    if (!Number.isInteger(days) || days < 0 || days > DANNY_WEEK_DAYS_) return null;
    return Math.min(baseCents, Math.ceil(baseCents*days/(DANNY_WEEK_DAYS_*DANNY_ROUND_UP_CENTS_))*DANNY_ROUND_UP_CENTS_);
  }
  const amount = body.montoCuota;
  const cents = quotaCents_(amount);
  return typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 &&
    Math.abs(amount*100-cents)<.001 && cents <= baseCents ? cents : null;
}

function deferredQuotaSchedule_(cents, cap, last, semiMonthly) {
  if (cap<=0 || cents<0) throw new Error('El saldo diferido o la cuota regular requieren revisión.');
  const result = [];
  let date = new Date(last.date+'T00:00:00Z');
  while (cents>0) {
    date = nextQuotaDueDate_(date, semiMonthly);
    const amount = Math.min(cents,cap);
    result.push({date:Utilities.formatDate(date,'UTC','yyyy-MM-dd'), week:last.week+result.length+1, amount:amount/100});
    cents -= amount;
  }
  return result;
}

function legacyQuotaLayout_(sheet) {
  if (!sheet || sheet.getLastRow()<9) return null;
  const width = Math.min(26,sheet.getLastColumn());
  const headerRows = sheet.getRange(8,1,Math.min(5,sheet.getLastRow()-7),width).getDisplayValues();
  for (let i=0; i<headerRows.length; i++) {
    const headers=headerRows[i].map(value=>String(value).trim().toLowerCase());
    const week = headers.indexOf('semana'), date = headers.indexOf('fecha'), state = headers.indexOf('estado');
    const total = headers.includes('cuota total') ? headers.indexOf('cuota total') : headers.indexOf('cuota');
    if ([week,date,state,total].every(index=>index>=0)) return {start:i+9,width,week,date,total,state};
  }
  return null;
}

function legacyQuotaRows_(sheet, layout) {
  if (!layout || sheet.getLastRow()<layout.start) return [];
  const {start,width,week,date,total,state}=layout;
  const values=sheet.getRange(start,1,sheet.getLastRow()-start+1,width).getValues();
  const optionalStart=values.findIndex(row=>/^financiamiento opcional$/i.test(String(row[week]||'').trim()));
  const schedule=optionalStart<0 ? values : values.slice(0,optionalStart);
  return schedule.flatMap((row,i)=>{
    const due=ymd_(row[date]), weekNo=num_(row[week]), raw=row[total];
    if (!due || !weekNo) return [];
    const hasAmount=raw!=='' && raw!=null;
    return [{row:i+start,week:weekNo,date:due,amount:legacyMoney_(raw),hasAmount,
      state:String(row[state]||''),raw}];
  }).sort((a,b)=>a.date.localeCompare(b.date));
}

function plansWithExternalSchedule_(vehicles, savedPlans) {
  const books=new Map(), linked=new Set(), live=[];
  vehicles.forEach(vehicle=>{
    const id=String(vehicle.VehicleID||'');
    if (!id || id===DANNY_VEHICLE_ID_ || !bool_(vehicle.PlanIntegracionActiva) ||
        String(vehicle.OperacionEstado||'ACTIVO').toUpperCase()!=='ACTIVO' ||
        String(vehicle.Estado||'ACTIVO').toUpperCase()==='INACTIVO') return;
    const sheet=externalPlanSheet_(vehicle,books);
    const dates=new Set();
    const rows=legacyQuotaRows_(sheet,legacyQuotaLayout_(sheet)).filter(row=>{
      if (!row.hasAmount || dates.has(row.date)) return false;
      dates.add(row.date);
      return true;
    });
    if (!rows.length) {
      console.warn('Plan de pagos sin cuotas disponibles para '+id+'.');
      return;
    }
    linked.add(id);
    const originals=new Map(savedPlans.filter(row=>String(row.VehicleID)===id)
      .map(row=>[ymd_(row.FechaProgramada),row]));
    rows.forEach(row=>{
      const original=originals.get(row.date), amount=Math.round(row.amount*100)/100;
      live.push({
        ...original,PlanID:original?.PlanID||id+'|'+row.date,VehicleID:id,Semana:row.week,FechaProgramada:row.date,
        CuotaTotal:amount,IVA:Math.round(amount*13)/100,Seguro:amount>0?5000:0,
        EstadoPlan:row.state,PlanExterno:true
      });
    });
  });
  return savedPlans.filter(row=>!linked.has(String(row.VehicleID))).concat(live);
}

function quotaEditContext_(body) {
  const vehicleId = String(body.vehicleId||''), date = ymd_(body.fechaProgramada);
  const vehicle = vehicleObjectById_(vehicleId);
  if (!vehicle || !date || num_(vehicle.CuotaSemanal)<=0) throw new Error('Seleccioná una cuota de un contrato con monto semanal o quincenal.');
  const main=SpreadsheetApp.openById(mainSpreadsheetId_());
  const receipts=new Map();
  const payments=sheetObjects_(main.getSheetByName('Pagos_Reales'));
  payments.forEach(row=>{
    if (String(row.VehicleID)!==vehicleId) return;
    const due=ymd_(row.FechaProgramada);
    receipts.set(due,(receipts.get(due)||0)+quotaCents_(num_(row.MontoRecibido)));
  });
  if (vehicleId===DANNY_VEHICLE_ID_) {
    const rows=dannyPlanRows_(quotaPlanIdentity_(vehicle,externalPlanSheet_(vehicle))).rows, target=rows.find(row=>row.date===date && !row.deferred);
    if (!target) throw new Error('Seleccioná una cuota regular del S1 Pro.');
    const adjustableUber=dannyUberQuotaMovement_(payments,sheetObjects_(main.getSheetByName('Uber_Semanas')),date);
    return {vehicle,vehicleId,main,receipts,date,base:target.baseAmount,current:target.amount,workedDays:target.workedDays,
      target,original:rows.filter(row=>!row.deferred),oldTail:rows.filter(row=>row.deferred),semiMonthly:false,adjustableUber};
  }

  const records=readQuotaAdjustments_(main).filter(row=>String(row.VehicleID)===vehicleId);
  if (new Set(records.map(row=>ymd_(row.FechaProgramada))).size!==records.length) throw new Error('Existen ajustes duplicados; no se modificó el contrato.');
  const overrides=new Map(records.filter(row=>!bool_(row.Diferida)).map(row=>[ymd_(row.FechaProgramada),row]));
  const oldTail=records.filter(row=>bool_(row.Diferida)).map(row=>({date:ymd_(row.FechaProgramada),week:num_(row.Semana),amount:num_(row.CuotaTotal)}))
    .sort((a,b)=>a.date.localeCompare(b.date));
  const external=bool_(vehicle.PlanIntegracionActiva)
    ? quotaPlanIdentity_(vehicle,externalPlanSheet_(vehicle)) : null;
  const layout=legacyQuotaLayout_(external);
  if (external && !layout) throw new Error('No se reconoció el formato del plan de '+vehicle.Nombre+'.');
  const externalRows=legacyQuotaRows_(external,layout).filter(row=>row.hasAmount);
  if (external && !externalRows.length) throw new Error('El plan vinculado no contiene cuotas válidas; no se modificó.');
  if (new Set(externalRows.map(row=>row.date)).size!==externalRows.length) throw new Error('El plan tiene fechas repetidas; revisá el contrato antes de editar.');
  const tailDates=new Set(oldTail.map(row=>row.date));
  const externalOriginal=externalRows.filter(row=>!tailDates.has(row.date));
  const explicit=sheetObjects_(main.getSheetByName('Plan_Pagos')).filter(row=>String(row.VehicleID)===vehicleId)
    .map(row=>({date:ymd_(row.FechaProgramada),week:num_(row.Semana),amount:num_(row.CuotaTotal),state:row.EstadoPlan}))
    .sort((a,b)=>a.date.localeCompare(b.date));
  const fallback=()=>calendarQuotaDates_(vehicle).map((due,i)=>({date:due,week:i+1,amount:num_(vehicle.CuotaSemanal)}));
  const original=externalOriginal.length ? externalOriginal : explicit.length ? explicit : fallback();
  if (external && records.some(record=>ymd_(record.FinOriginal)!==original[original.length-1]?.date)) throw new Error('El vencimiento del contrato cambió respecto a los ajustes guardados. Revisá el plan antes de editar.');
  if (external && original.length && ymd_(vehicle.FechaInicio) && original[0].date!==ymd_(vehicle.FechaInicio)) throw new Error('La fecha inicial del plan no coincide con el contrato de '+String(vehicle.Nombre||vehicle.VehicleID)+'.');
  const target=original.find(row=>row.date===date);
  if (!target) throw new Error('Seleccioná una cuota original del contrato. Las cuotas diferidas se calculan a partir de esos ajustes.');
  const saved=overrides.get(date);
  if (externalOriginal.length && externalOriginal.some((row,i)=>i>0 && row.date===externalOriginal[i-1].date)) {
    throw new Error('El plan tiene cuotas repetidas para una misma fecha.');
  }
  return {vehicle,vehicleId,main,receipts,date,base:saved ? num_(saved.CuotaOriginal) : target.amount,
    current:saved ? num_(saved.CuotaTotal) : target.amount,target,original,oldTail,overrides,
    external,layout,externalRows,semiMonthly:String(vehicle.Frecuencia).toUpperCase()==='QUINCENAL_15_FIN_MES'};
}

function quotaEditSummary_(context) {
  const {vehicle,vehicleId,date,base,current,target,receipts,oldTail,original,semiMonthly,workedDays}=context;
  const received=(receipts.get(date)||0)/100;
  const paidExternally=!!target.state && !pendingStatus_(target.state) && received===0 && current>0;
  const last=original[original.length-1];
  const deferred=oldTail.reduce((sum,row)=>sum+quotaCents_(row.amount),0)/100;
  const adjustable=context.adjustableUber;
  const minimumAmount=adjustable ? Math.max(0,centralRound_(received-num_(adjustable.MontoRecibido))) : received;
  return {ok:true,vehicleId,vehicle:String(vehicle.Nombre||vehicleId),date,base,current,received,paidExternally,
    cap:num_(vehicle.CuotaSemanal),lastDate:last.date,deferred,semiMonthly,workedDays,minimumAmount,
    adjustableUberPaymentId:adjustable ? String(adjustable.PagoID) : null};
}

function getQuotaEdit_(body) {
  try { return quotaEditSummary_(quotaEditContext_(body)); }
  catch (error) { return {ok:false,message:error.message}; }
}

function editVehicleQuota_(body, device) {
  let context;
  try { context=quotaEditContext_(body); }
  catch (error) { return {ok:false,message:error.message}; }
  const summary=quotaEditSummary_(context);
  const {vehicle,vehicleId,main,receipts,date,target,original,oldTail,overrides,externalRows,semiMonthly}=context;
  const newCents=quotaFromInput_(body,quotaCents_(summary.base));
  if (newCents===null) return {ok:false,message:'Ingresá un monto entre ₡0 y la cuota original, o indicá los días trabajados.'};
  if (quotaCents_(body.cuotaAnterior)!==quotaCents_(summary.current) && newCents!==quotaCents_(summary.current)) {
    return {ok:false,message:'La cuota cambió desde que abriste el formulario. Cerralo y volvé a abrirlo para ver el monto vigente.'};
  }
  if (vehicleId===DANNY_VEHICLE_ID_) return editDannyQuota_(body,device);
  if (newCents<quotaCents_(summary.received) || summary.paidExternally) {
    return {ok:false,message:'El monto no puede ser menor al abono recibido ni cambiar una cuota pagada fuera de Flotilla.'};
  }
  if (String(vehicle.TipoCobro).toUpperCase()==='UBER' &&
      sheetObjects_(main.getSheetByName('Uber_Semanas')).some(row=>String(row.VehicleID)===vehicleId&&ymd_(row.FechaProgramada)>date)) {
    return {ok:false,message:'Hay un registro de Uber posterior. Elegí una cuota sin liquidaciones posteriores.'};
  }
  const newAmount=newCents/100, last=original[original.length-1];
  const unchanged=newAmount===summary.current;
  const insurance=centralDefaultInsurance_(vehicle);
  const edited={VehicleID:vehicleId,FechaProgramada:date,Semana:target.week,CuotaOriginal:summary.base,CuotaTotal:newAmount,
    Seguro:Math.min(insurance,newAmount),IVA:centralRound_(newAmount*.13),Diferida:false,FinOriginal:last.date};
  overrides.set(date,edited);
  const deferred=[...overrides.values()].reduce((sum,row)=>sum+quotaCents_(num_(row.CuotaOriginal))-quotaCents_(num_(row.CuotaTotal)),0);
  const tail=deferredQuotaSchedule_(deferred,quotaCents_(summary.cap),last,semiMonthly);
  const tailByDate=new Map(tail.map(row=>[row.date,quotaCents_(row.amount)]));
  for (const row of oldTail) {
    const paid=receipts.get(row.date)||0, next=tailByDate.get(row.date)||0;
    const fileRow=externalRows?.find(item=>item.date===row.date);
    if (paid>next || (fileRow?.state && !pendingStatus_(fileRow.state) && paid===0 && next!==quotaCents_(row.amount))) {
      return {ok:false,message:'El nuevo ajuste modificaría una cuota diferida que ya recibió pagos.'};
    }
  }

  const result={ok:true,amount:newAmount,deferred:deferred/100,dueDate:tail[0]?.date||null,
    lastDueDate:tail[tail.length-1]?.date||null,tailCount:tail.length};
  // Saving the same amount never adds another tail; nevertheless verify the external mirror.
  if (unchanged && !context.external) return result;
  const appended=tail.map(row=>({VehicleID:vehicleId,FechaProgramada:row.date,Semana:row.week,CuotaOriginal:0,CuotaTotal:row.amount,
    Seguro:0,IVA:centralRound_(row.amount*.13),Diferida:true,FinOriginal:last.date}));
  const records=readQuotaAdjustments_(main).filter(row=>String(row.VehicleID)!==vehicleId)
    .concat([...overrides.values()],appended);
  const table=getQuotaAdjustmentSheet_(main);
  const backup=backupSheet_(table);
  let mirror, statement;
  try {
    mirror=stageExternalQuotaWrite_(context,summary,newAmount,tail);
    statement=unchanged ? null : stageUberQuotaWrite_(context,newAmount);
    mirror?.write();
    statement?.write();
    if (!unchanged) writeQuotaAdjustments_(table,records);
    SpreadsheetApp.flush();
    mirror?.verify();
    if (!unchanged) {
      const saved=readQuotaAdjustments_(main).filter(row=>String(row.VehicleID)===vehicleId);
      if(saved.length!==overrides.size+appended.length || new Set(saved.map(row=>ymd_(row.FechaProgramada))).size!==saved.length ||
          [...overrides.values(),...appended].some(row=>!saved.some(item=>ymd_(item.FechaProgramada)===row.FechaProgramada && num_(item.Semana)===row.Semana && quotaCents_(num_(item.CuotaTotal))===quotaCents_(num_(row.CuotaTotal)) && bool_(item.Diferida)===row.Diferida))) throw new Error('No se confirmaron los ajustes guardados en Flotilla.');
    }
  } catch (error) {
    let restored=true;
    for (const undo of [()=>mirror?.restore(),()=>statement?.restore(),()=>restoreSheet_(backup),()=>SpreadsheetApp.flush()]) {
      try { undo(); } catch (rollbackError) { restored=false; console.error(rollbackError); }
    }
    return {ok:false,message:(restored?'El ajuste se canceló. ':'No se pudo restaurar todo el plan. Revisá el archivo antes de reintentar. ')+error.message};
  }
  if (!unchanged) log_('CUOTA',vehicleId,'EDIT_QUOTA',JSON.stringify({date,original:summary.base,before:summary.current,...result}),device);
  return result;
}

function stageUberQuotaWrite_(context,amount) {
  if (String(context.vehicle.TipoCobro).toUpperCase()!=='UBER') return null;
  const sheet=context.main.getSheetByName('Uber_Semanas');
  if (!sheet) return null;
  const values=sheet.getDataRange().getValues();
  const index=values.findIndex((row,i)=>i>0&&String(row[1])===context.vehicleId&&ymd_(row[4])===context.date);
  if (index<0) return null;
  const range=sheet.getRange(index+1,12,1,4), saved=range.getValues();
  const [quota,balance,available]=saved[0];
  const paid=(context.receipts.get(context.date)||0)/100;
  const state=paid>=amount-PAYMENT_TOLERANCE_CRC_?'PAGADA':context.date<operationalTuesday_()?'CERRADA_PENDIENTE':'PENDIENTE';
  return {
    write:()=>range.setValues([[amount,centralRound_(num_(balance)+num_(quota)-amount),available,state]]),
    restore:()=>range.setValues(saved)
  };
}

function getQuotaAdjustmentSheet_(main) {
  const current=main.getSheetByName(QUOTA_ADJUSTMENTS_TAB_);
  if (current) {
    const headers=current.getRange(1,1,1,QUOTA_ADJUSTMENT_HEADERS_.length).getValues()[0];
    if (headers.join('|')!==QUOTA_ADJUSTMENT_HEADERS_.join('|')) throw new Error('Revisá los encabezados de '+QUOTA_ADJUSTMENTS_TAB_+'.');
    return current;
  }
  const sheet=main.insertSheet(QUOTA_ADJUSTMENTS_TAB_);
  sheet.appendRow(QUOTA_ADJUSTMENT_HEADERS_);
  sheet.setFrozenRows(1);
  return sheet;
}

function writeQuotaAdjustments_(sheet, records) {
  const width=QUOTA_ADJUSTMENT_HEADERS_.length;
  const oldCount=sheet.getLastRow()-1, count=Math.max(records.length,oldCount);
  if (!count) return;
  if (count+1>sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(),count+1-sheet.getMaxRows());
  const values=Array.from({length:count},(_,i)=>QUOTA_ADJUSTMENT_HEADERS_.map(header=>records[i]?.[header]??''));
  sheet.getRange(2,1,count,width).setValues(values);
}

function stageExternalQuotaWrite_(context, summary, newAmount, tail) {
  const {external:sheet,layout,target,receipts,externalRows,oldTail,original,overrides}=context;
  if (!sheet) return null;
  const last=original[original.length-1],first=last.row+1;
  const previous=new Map(oldTail.map(row=>[row.date,externalRows.find(entry=>entry.date===row.date)]));
  const present=oldTail.filter(row=>previous.get(row.date));
  // A missing suffix can be reconstructed from the saved adjustments. Never overwrite an unrelated row.
  if (present.some((row,i)=>row.date!==oldTail[i].date || previous.get(row.date).row!==first+i ||
      previous.get(row.date).week!==row.week || quotaCents_(previous.get(row.date).amount)!==quotaCents_(row.amount)))
    throw new Error('Las cuotas diferidas existentes no coinciden con los ajustes guardados. Revisá el contrato.');
  for (const row of present) {
    const entry=previous.get(row.date), note=sheet.getRange(entry.row,layout.week+1).getNote();
    if(note!==EXTERNAL_TAIL_NOTE_) throw new Error('Hay una cuota no identificada como diferida en '+row.date+'. No se sobrescribió.');
  }
  const width=Math.max(layout.week,layout.date,layout.total,layout.state)+1;
  const slots=Math.max(present.length,tail.length),toInsert=slots-present.length;
  const encode=amount=>typeof target.raw==='string' ? dannyMoneyCell_(amount) : amount;
  const status=(date,amount)=>(receipts.get(date)||0)>=quotaCents_(amount)-PAYMENT_TOLERANCE_CRC_*100?'Pagado':'Pendiente';
  const edits=[];
  for (const [date,record] of overrides) {
    const row=original.find(entry=>entry.date===date),base=num_(record.CuotaOriginal),amount=num_(record.CuotaTotal);
    if (!row || row.week!==num_(record.Semana)) throw new Error('Falta la cuota original del '+date+'.');
    const priorAmount=date===context.date?summary.current:amount;
    if (![quotaCents_(base),quotaCents_(priorAmount),quotaCents_(amount)].includes(quotaCents_(row.amount)))
      throw new Error('La cuota del '+date+' cambió fuera de Flotilla; se requiere revisión.');
    const quota=sheet.getRange(row.row,layout.total+1),state=sheet.getRange(row.row,layout.state+1);
    if(quota.getFormula() || state.getFormula()) throw new Error('La cuota o el estado usa una fórmula que requiere revisión.');
    const oldQuota=quota.getValue(),oldNote=quota.getNote(),oldState=state.getValue();
    if ((receipts.get(date)||0)>quotaCents_(amount)+PAYMENT_TOLERANCE_CRC_*100) throw new Error('El abono existente supera la cuota ajustada del '+date+'.');
    const nextState=(receipts.get(date)||0)===0 && row.amount===amount && !pendingStatus_(oldState) && oldState ? oldState : status(date,amount);
    if (!pendingStatus_(oldState) && (receipts.get(date)||0)===0 && row.amount!==amount) throw new Error('La cuota del '+date+' figura pagada fuera de Flotilla; no se modificó.');
    const notes=oldNote.split('\n').filter(line=>!line.startsWith(EXTERNAL_QUOTA_NOTE_)).filter(Boolean);
    if(amount!==base) notes.push(EXTERNAL_QUOTA_NOTE_+dannyMoneyCell_(base)+' · Diferido '+dannyMoneyCell_(base-amount)+'.');
    edits.push({quota,state,oldQuota,oldNote,oldState,amount,nextState,note:notes.join('\n'),row,date});
  }
  const oldTailRange=present.length ? sheet.getRange(first,1,present.length,width):null;
  const oldTailValues=oldTailRange?.getValues(),oldTailNotes=oldTailRange?.getNotes();
  if (oldTailRange?.getFormulas().some(row=>row.some(Boolean))) throw new Error('Hay fórmulas en las cuotas diferidas.');
  let inserted=false,changed=false;
  return {
    write() {
      if(toInsert){sheet.insertRowsAfter(first+present.length-1,toInsert);inserted=true;}
      changed=true;
      edits.forEach(e=>{
        if(quotaCents_(legacyMoney_(e.oldQuota))!==quotaCents_(e.amount)) e.quota.setValue(typeof e.oldQuota==='string'?dannyMoneyCell_(e.amount):e.amount);
        if(e.oldNote!==e.note)e.quota.setNote(e.note);
        if(e.oldState!==e.nextState)e.state.setValue(e.nextState);
      });
      if(!slots)return;
      const sameTail=tail.length===present.length && present.every((row,i)=>row.date===tail[i].date&&row.week===tail[i].week&&quotaCents_(row.amount)===quotaCents_(tail[i].amount));
      if(sameTail)return;
      const values=Array.from({length:slots},(_,i)=>{
        const row=Array(width).fill(''),entry=tail[i];if(!entry)return row;
        row[layout.week]=entry.week;row[layout.date]=new Date(entry.date+'T12:00:00Z');row[layout.total]=encode(entry.amount);
        const before=previous.get(entry.date);
        row[layout.state]=before?.amount===entry.amount&&!pendingStatus_(before.state)&&before.state ? before.state:status(entry.date,entry.amount);
        return row;
      });
      if(toInsert){
        const destination=sheet.getRange(first+present.length,1,toInsert,width);
        sheet.getRange(last.row,1,1,width).copyFormatToRange(sheet,1,width,first+present.length,first+slots-1);
        const validations=sheet.getRange(last.row,1,1,width).getDataValidations()[0];
        destination.setDataValidations(Array.from({length:toInsert},()=>validations.slice()));
      }
      sheet.getRange(first,1,slots,width).setValues(values);
      sheet.getRange(first,layout.date+1,slots,1).setNumberFormat(sheet.getRange(last.row,layout.date+1).getNumberFormat());
      sheet.getRange(first,layout.week+1,slots,1).setNotes(values.map(row=>[row[layout.week]?EXTERNAL_TAIL_NOTE_:'']));
    },
    verify() {
      const rows=legacyQuotaRows_(sheet,layout).filter(row=>row.hasAmount);
      if(new Set(rows.map(row=>row.date)).size!==rows.length)throw new Error('Se detectaron fechas duplicadas al comprobar el archivo.');
      for(const e of edits)if(!rows.some(row=>row.date===e.date&&row.week===e.row.week&&quotaCents_(row.amount)===quotaCents_(e.amount)))throw new Error('No se confirmó la cuota del '+e.date+'.');
      const actual=rows.filter(row=>row.date>last.date);
      if(actual.length!==tail.length||actual.some((row,i)=>row.date!==tail[i].date||row.week!==tail[i].week||quotaCents_(row.amount)!==quotaCents_(tail[i].amount)))throw new Error('No se confirmó el calendario diferido completo.');
    },
    restore(){
      if(inserted)sheet.deleteRows(first+present.length,toInsert);
      if(!changed)return;
      edits.forEach(e=>{e.quota.setValue(e.oldQuota).setNote(e.oldNote);e.state.setValue(e.oldState);});
      if(oldTailRange)oldTailRange.setValues(oldTailValues).setNotes(oldTailNotes);
    }
  };
}

function pendingDueObligations_(rows,todayIso){
  return rows.filter(r=>pendingStatus_(r.state)&&r.date<todayIso);
}

function getPlanDashboard_(body, actor, session){
  const collections=session?.role==='collections';
  const main=SpreadsheetApp.openById(mainSpreadsheetId_()),vehicles=sheetObjects_(main.getSheetByName('Vehiculos')).filter(v=>String(v.OperacionEstado||'ACTIVO').toUpperCase()==='ACTIVO');
  const books=new Map(),todayIso=Utilities.formatDate(new Date(),TZ,'yyyy-MM-dd'),cards=[];
  vehicles.forEach(v=>{
    const tab=String(v.PlanSheetTab||''),integration=bool_(v.PlanIntegracionActiva);
    const card={vehicleId:String(v.VehicleID||''),name:String(v.Nombre||''),plate:String(v.Placa||''),driver:String(v.Chofer||''),type:String(v.TipoCobro||''),planSheetTab:tab,integrationActive:integration,summary:[],legacyPending:[]};
    if(tab&&integration){
      const sh=externalPlanSheet_(v,books);
      if(sh){
        if (!collections) card.summary=sh.getRange(1,1,6,2).getDisplayValues();
        const rows=legacyObligationsTo_(sh,todayIso);
        card.legacyPending=pendingDueObligations_(rows,todayIso).map(r=>({row:r.row,week:r.week,date:r.date,state:r.state||'Pendiente',quota:r.amount}));
      }
    }
    cards.push(collections ? selectFields_(card,['vehicleId','integrationActive','legacyPending']) : card);
  });
  return{ok:true,cards:cards};
}

function saveUberWeek_(body,device,session){
  const collections=session?.role==='collections';
  const startedAt = Date.now();
  const main=SpreadsheetApp.openById(mainSpreadsheetId_()),vehicleId=String(body.vehicleId||''),date=ymd_(body.fechaProgramada);
  const later=sheetObjects_(main.getSheetByName('Uber_Semanas')).filter(r=>String(r.VehicleID)===vehicleId&&ymd_(r.FechaProgramada)>date).sort((a,b)=>ymd_(a.FechaProgramada).localeCompare(ymd_(b.FechaProgramada)));
  // Validate before removing any previous allocation.
  const vehicle=vehicleObjectById_(vehicleId);
  if(!vehicle || String(vehicle.TipoCobro).toUpperCase()!=='UBER')return{ok:false,message:'Vehículo Uber requerido.'};
  if(collections && !collectionUberVehicle_(vehicle))return{ok:false,message:'Seleccioná un vehículo activo de Uber con un plan integrado.'};
  const tab=externalPlanSheet_(vehicle);
  if(!tab || !legacyObligationsTo_(tab,date).some(r=>r.date===date))return{ok:false,message:'No hay cuota del plan para esa fecha.'};
  for(const key of ['gananciasTotales','devolucionesGastos','ajustesAnteriores','efectivoChofer'])if(!Number.isFinite(Number(body[key])))return{ok:false,message:'Monto inválido: '+key};
  if(date>operationalTuesday_())return{ok:false,message:'No se puede registrar una semana futura.'};
  if(!bool_(vehicle.PlanIntegracionActiva))return{ok:false,message:'La integración del plan está deshabilitada para este vehículo.'};
  const entity = managedEntity_(vehicle);
  const runId = 'uber_'+vehicleId+'_'+date;
  if (collections) {
    const requestId=String(body.requestId||'');
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)) {
      return {ok:false,message:'Recargá el portal antes de actualizar Uber.'};
    }
    const ocr=String(body.ocrTexto||'').slice(0,15000);
    body={...body,requestId,ocrTexto:/^\s*[=+@-]/.test(ocr)?"'"+ocr:ocr};
  }
  const affectedRuns = new Set([runId, ...later.map(row => String(row.UberSemanaID))]);
  const affectedPayments = () => sheetObjects_(main.getSheetByName('Pagos_Reales'))
    .filter(p => affectedRuns.has(String(p.UberSemanaID)));
  const originalPayments = affectedPayments();
  const history=main.getSheetByName('Historial').getDataRange().getValues().slice(1);
  if (collections) {
    const last=history.slice().reverse().find(row=>row[3]===runId && row[4]==='SAVE_WEEK');
    const prior=parseUberAudit_(last?.[5]);
    const saved=prior?.requestId===body.requestId
      ? sheetObjects_(main.getSheetByName('Uber_Semanas')).find(row=>row.UberSemanaID===runId) : null;
    if (saved) {
      const pending=Math.max(0,num_(saved.Cuota)-sumReceived_(main,vehicleId,date));
      return {ok:true,uberSemanaId:runId,rawAvailable:num_(saved.MontoDisponibleBruto),
        carryIn:num_(saved.SaldoArrastradoEntrada),targetPending:pending<=PAYMENT_TOLERANCE_CRC_?0:pending,unapplied:num_(prior.unapplied)};
    }
  }
  const collectionSources=collectionPaymentSources_(history);
  const centralReview=collectionCentralReview_(history);
  const backups=['Pagos_Reales','Uber_Semanas','Historial'].map(name=>backupSheet_(main.getSheetByName(name)));
  const box=tab.getRange('B2:B5'),boxValues=box.getValues();
  const layout=legacyQuotaLayout_(tab);
  const stateRange=layout&&tab.getLastRow()>=layout.start
    ? tab.getRange(layout.start,layout.state+1,tab.getLastRow()-layout.start+1,1) : null;
  const stateValues=stateRange?stateRange.getValues():null;
  try {
    later.slice().reverse().forEach(r=>removeUberRun_(main,String(r.UberSemanaID)));
    const paymentsFor = id => originalPayments.filter(p => String(p.UberSemanaID) === id);
    const result=saveUberWeekCore_(body,device,paymentsFor(runId),collections,collectionSources);
    if(!result.ok)throw new Error(result.message);
    later.forEach(r=>{
      const replay=saveUberWeekCore_({vehicleId:vehicleId,fechaProgramada:ymd_(r.FechaProgramada),gananciasTotales:r.GananciasTotales,devolucionesGastos:r.DevolucionesGastos,ajustesAnteriores:r.AjustesAnteriores,efectivoChofer:r.EfectivoChofer,ocrTexto:r.OCRTexto},device,paymentsFor(String(r.UberSemanaID)),false,collectionSources);
      if(!replay.ok)throw new Error(replay.message);
    });
    closeUberWeeks_(main,vehicleId);
    const replacesSynced = originalPayments.some(payment => paymentEligibleForCentral_(payment, collectionSources, centralReview));
    if (entity && (!collections || replacesSynced)) {
      const weeks = originalPayments.concat(affectedPayments()).map(managedGlobalWeek_);
      result.globalDistribution = managedGlobalSyncSafe_(main, entity, weeks, startedAt);
    }
    return result;
  } catch(err) {
    backups.forEach(restoreSheet_);box.setValues(boxValues);if(stateRange)stateRange.setValues(stateValues);
    return{ok:false,message:'La corrección se canceló y se restauraron los datos: '+String(err.message||err)};
  }
}
function parseUberAudit_(detail) {
  try { return JSON.parse(detail); } catch (_) { return null; }
}

function saveUberWeekCore_(body,device,originalPayments,collections,collectionSources){
  const originalPayment=originalPayments[0];
  const vehicleId=String(body.vehicleId||''),targetDate=ymd_(body.fechaProgramada); if(!vehicleId||!targetDate)return{ok:false,message:'Vehículo y fecha programada son requeridos.'};
  const vehicle=vehicleObjectById_(vehicleId); if(!vehicle)return{ok:false,message:'Vehículo no encontrado.'};
  if(String(vehicle.TipoCobro||'').toUpperCase()!=='UBER')return{ok:false,message:'Este vehículo no está configurado como Uber.'};
  const tab=String(vehicle.PlanSheetTab||''); if(!tab)return{ok:false,message:'Falta configurar la pestaña de Plan de pagos.'};
  const main=SpreadsheetApp.openById(mainSpreadsheetId_()),legacySh=externalPlanSheet_(vehicle); if(!legacySh)return{ok:false,message:'No existe la pestaña '+tab+' en Plan de pagos.'};
  const gains=num_(body.gananciasTotales),returns=num_(body.devolucionesGastos),adjust=num_(body.ajustesAnteriores),cash=Math.abs(num_(body.efectivoChofer));

  const uberId='uber_'+vehicleId+'_'+targetDate;
  removeUberRun_(main,uberId);
  // External summary is a display, not proof of an unrecorded payment.

  const legacyRows=legacyObligationsTo_(legacySh,targetDate),fallback=serverScheduleTo_(vehicle,targetDate);
  const obligations=legacyRows.length?legacyRows.map(r=>({planId:vehicleId+'|'+r.date,week:r.week,date:r.date,amount:r.hasAmount?r.amount:num_(vehicle.CuotaSemanal),legacyState:String(r.state||''),legacyRow:r.row})):fallback.map(r=>Object.assign({},r,{legacyState:''}));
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
    const original=originalPayments.find(p=>ymd_(p.FechaProgramada)===o.date);
    const collectionSource=collections ? null : collectionSources.get(String(original?.PagoID||''));
    const previousPaymentId = !collections && collectionSource && quotaCents_(num_(original.MontoRecibido)) === quotaCents_(use)
      ? String(original.PagoID) : undefined;
    allocations.push({date:o.date,week:o.week,amount:use,status,pagoId,collectionSource,previousPaymentId}); available-=use;
  });

  // Cliente solo ve Pagado o Pendiente. Parcial permanece Pendiente.
  obligations.filter(o=>pendingStatus_(o.legacyState)||allocations.some(a=>a.date===o.date)).forEach(o=>syncLegacyStatusForPayment_(vehicleId,o.date,num_(o.amount)));
  const targetReceived=sumReceived_(main,vehicleId,targetDate),targetState=!pendingStatus_(target.legacyState)||targetReceived>=quota-PAYMENT_TOLERANCE_CRC_?'PAGADA':targetDate<operationalTuesday_()?'CERRADA_PENDIENTE':'PENDIENTE';
  upsertUberWeek_(main,[uberId,vehicleId,tab,week,targetDate,gains,returns,adjust,carryIn,reimbursements,cash,quota,saldoSemana,rawAvailable,targetState,String(body.ocrTexto||''),now,now]);
  const audit = {vehicleId,date:targetDate,rawAvailable,carryIn,allocations,unapplied:available,
    collections,requiresCentralApproval:collections,requestId:collections?body.requestId:undefined};
  if (collections || allocations.some(item => item.collectionSource)) {
    appendFlotillaHistory_(main.getSheetByName('Historial'),'UBER',uberId,'SAVE_WEEK',audit,device);
    SpreadsheetApp.flush();
  } else log_('UBER',uberId,'SAVE_WEEK',JSON.stringify(audit),device);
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
    return reversed ? {ok:true,alreadyReversed:true,reversals:[reversed],uberSemanaId:reversed.quotaAdjustment ? null : runId} :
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
  const tab = externalPlanSheet_(vehicle);
  if (!tab || tab.getLastRow()<9) return {ok:false,message:'No se encontró la pestaña del plan de pagos.'};
  const layout=legacyQuotaLayout_(tab);
  const stateColumn=layout ? layout.state+1 : 0;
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
      const expected = row.hasAmount ? row.amount : num_(vehicle.CuotaSemanal);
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
    const sh=externalPlanSheet_(vehicle); if(!sh)return;
    const dannyQuota = vehicleId===DANNY_VEHICLE_ID_ ? legacyObligationsTo_(sh,ymd_(date)).find(r=>r.date===ymd_(date)) : null;
    const adjusted=readQuotaAdjustments_(main).find(row=>String(row.VehicleID)===vehicleId&&ymd_(row.FechaProgramada)===ymd_(date));
    const need=adjusted ? num_(adjusted.CuotaTotal) : dannyQuota?.hasAmount ? dannyQuota.amount : expected>0?expected:num_(vehicle.CuotaSemanal);
    const state=received>=need-PAYMENT_TOLERANCE_CRC_?'Pagado':'Pendiente';
    setLegacyStatus_(sh,ymd_(date),state);
  }catch(e){log_('SYNC',vehicleId,'LEGACY_STATUS_ERROR',String(e));}
}
function setLegacyStatus_(sheet,date,state){
  const layout=legacyQuotaLayout_(sheet);
  const row=legacyQuotaRows_(sheet,layout).find(entry=>entry.date===date&&entry.hasAmount);
  if (!row) return false;
  sheet.getRange(row.row,layout.state+1).setValue(state);
  return true;
}

function sheetObjects_(sheet){
  if(!sheet)return[]; const values=sheet.getDataRange().getValues(); if(values.length<2)return[]; const headers=values[0].map(String);
  return values.slice(1).filter(row=>row.some(v=>v!=='')).map(row=>{const o={};headers.forEach((h,i)=>o[h]=row[i]);return o;});
}
function appendFlotillaHistory_(sheet, entity, reference, action, payload, actor) {
  sheet.appendRow([Utilities.getUuid(),new Date(),entity,reference,action,JSON.stringify(payload),actor,'AppsScript']);
}

function log_(entity,entityId,action,detail,user){
  try{const sh=SpreadsheetApp.openById(mainSpreadsheetId_()).getSheetByName('Historial');sh.appendRow([Utilities.getUuid(),new Date(),entity,entityId,action,detail,user||'system','AppsScript']);}catch(e){}
}
function makePinHash_(salt,pin){return hash_(String(salt)+':'+String(pin));}


const CATA_ENVELOPE_SHEET_ = 'Cata_Sobres';
const CATA_ENVELOPE_HEADERS_ = ['Semana','CuentaID','GuardadoCentimos','Actualizado','ActualizadoPor'];

function cataEnvelopeRows_(sheet) {
  if (!sheet || sheet.getLastRow() < 2) return [];
  return sheet.getRange(2,1,sheet.getLastRow()-1,3).getValues().map(([week,accountId,cents],i) => ({
    week:ymd_(week), accountId:String(accountId), cents:num_(cents), row:i+2
  }));
}

function setCataEnvelope_(body, actor) {
  const {week, accountId, cents, previousCents} = body;
  const date = new Date(week+'T00:00:00Z');
  if (typeof week !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(week) ||
      date.getUTCDay() !== 2 || date.toISOString().slice(0,10) !== week ||
      typeof accountId !== 'string' || !accountId ||
      ![cents,previousCents].every(value => Number.isSafeInteger(value) && value >= 0)) {
    return {ok:false,message:'Seleccioná una cuenta, una semana de Cata y un monto válido.'};
  }

  const main = SpreadsheetApp.openById(mainSpreadsheetId_());
  const account = sheetObjects_(main.getSheetByName('Cuentas')).find(item =>
    String(item.CuentaID) === accountId && managedEntity_(item) === 'CATA' &&
    String(item.Activa).toUpperCase() !== 'FALSE' &&
    (!item.VigenteDesde || week >= ymd_(item.VigenteDesde)) &&
    (!item.VigenteHasta || week <= ymd_(item.VigenteHasta)));
  if (!account) return {ok:false,message:'La cuenta ya no está disponible en esta semana de Cata.'};

  let sheet = main.getSheetByName(CATA_ENVELOPE_SHEET_);
  if (sheet && sheet.getRange(1,1,1,CATA_ENVELOPE_HEADERS_.length).getValues()[0].join('|') !== CATA_ENVELOPE_HEADERS_.join('|')) {
    return {ok:false,message:'La hoja Cata_Sobres tiene encabezados distintos a los esperados.'};
  }
  const existing = cataEnvelopeRows_(sheet).find(item => item.week === week && item.accountId === accountId);
  if (existing?.cents === cents) return {ok:true};
  if ((existing?.cents ?? 0) !== previousCents) {
    return {ok:false,message:'Esta confirmación cambió en otra sesión. Recargá la semana para revisar el monto.'};
  }

  if (!sheet) {
    sheet = main.insertSheet(CATA_ENVELOPE_SHEET_);
    sheet.appendRow(CATA_ENVELOPE_HEADERS_);
    sheet.setFrozenRows(1);
  }
  const values = [week,accountId,cents,new Date(),actor];
  if (existing) sheet.getRange(existing.row,1,1,values.length).setValues([values]);
  else sheet.appendRow(values);
  return {ok:true};
}

function updateManagedExpenses_(body, actor) {
  const entity = body.entidad, request = body.changes;
  const fail = message => ({ok:false,message});
  if (!['NEGOCIO','CATA'].includes(entity) || !Array.isArray(request) || request.length === 0) {
    return fail('Seleccioná los gastos de Negocio o Cata que querés cambiar.');
  }
  const sheet = SpreadsheetApp.openById(mainSpreadsheetId_()).getSheetByName('Cuentas');
  const [headers, ...values] = sheet.getDataRange().getValues();
  const index = Object.fromEntries(headers.map((name,i) => [name,i]));
  const required = ['CuentaID','Entidad','Activa','Nombre','Tipo','Periodicidad','Monto','Prioridad','Orden'];
  if (!required.every(name => index[name] !== undefined)) return fail('Faltan columnas de configuración en Cuentas.');
  const byId = new Map(values.map((values,i) => [String(values[index.CuentaID]), {values, row:i+2}]));
  const priorities = {critical:'CRITICA', medium:'MEDIA', low:'BAJA'};
  const types = {SEMANAL:'SEMANAL', MENSUAL:'SEMANAL', AUTOMATICO:'AUTOMATICO_PLAN', REMANENTE:'REMANENTE'};
  const seen = new Set(), updates = [];

  for (const patch of request) {
    const {id, before, changes} = patch || {};
    const account = byId.get(id);
    if (!account || seen.has(id) ||
        String(account.values[index.Entidad]).toUpperCase() !== entity ||
        String(account.values[index.Activa]).toUpperCase() === 'FALSE') {
      return fail('Una cuenta cambió o ya no pertenece a esta vista. Recargá Flotilla.');
    }
    seen.add(id);
    if (!before || !changes || Object.keys(changes).some(key => !['name','period','amount','priority','order'].includes(key))) {
      return fail('Hay cambios de gastos inválidos.');
    }

    const oldType = account.values[index.Tipo], oldPriority = account.values[index.Prioridad];
    const stored = {
      name:String(account.values[index.Nombre] || id),
      period:oldType === 'AUTOMATICO_PLAN' ? 'AUTOMATICO' : oldType === 'REMANENTE' ? 'REMANENTE' :
        String(account.values[index.Periodicidad]).toUpperCase() === 'MENSUAL' ? 'MENSUAL' : 'SEMANAL',
      amount:Number(account.values[index.Monto] || 0),
      priority:oldPriority === 'CRITICA' ? 'critical' : oldPriority === 'MEDIA' ? 'medium' : 'low',
      order:Number(account.values[index.Orden] || 99)
    };
    const desired = {...changes};
    if (desired.name !== undefined) {
      if (typeof desired.name !== 'string' || !desired.name.trim()) return fail('Ingresá un nombre para cada cuenta.');
      desired.name = desired.name.trim();
    }
    if (desired.period !== undefined && !Object.prototype.hasOwnProperty.call(types,desired.period)) return fail('La periodicidad no es válida.');
    if (desired.priority !== undefined && !Object.prototype.hasOwnProperty.call(priorities,desired.priority)) return fail('La prioridad no es válida.');
    if (desired.amount !== undefined && (!Number.isFinite(desired.amount) || desired.amount < 0)) return fail('El monto no es válido.');
    if (desired.order !== undefined && (!Number.isSafeInteger(desired.order) || desired.order < 1)) return fail('La posición no es válida.');
    const period = desired.period ?? stored.period;
    if (desired.amount !== undefined && types[period] !== 'SEMANAL') delete desired.amount;

    const fields = {};
    for (const [key, value] of Object.entries(desired)) {
      if (stored[key] === value) continue;
      if (stored[key] !== before[key]) return fail('Otra sesión editó una de estas cuentas. Recargá Flotilla antes de guardar.');
      if (key === 'name') fields.Nombre = value;
      if (key === 'amount') fields.Monto = value;
      if (key === 'priority') fields.Prioridad = priorities[value];
      if (key === 'order') fields.Orden = value;
      if (key === 'period') {
        fields.Tipo = types[value];
        fields.Periodicidad = value;
      }
    }
    if (Object.keys(fields).length) updates.push({id, row:account.row, fields});
  }

  for (const update of updates) {
    for (const [name, value] of Object.entries(update.fields)) {
      const cell = sheet.getRange(update.row, index[name]+1);
      const text = name === 'Nombre' && value.startsWith('=') ? "'"+value : value;
      cell.setValue(text);
    }
  }
  if (updates.length) log_('CUENTA',entity,'UPDATE_MANAGED_EXPENSES',
    JSON.stringify(updates.map(({id,fields}) => ({id,...fields}))),actor);
  return {ok:true,updated:updates.length};
}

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
  const books=new Map(),ss=SpreadsheetApp.openById(mainSpreadsheetId_());
  return sheetObjects_(ss.getSheetByName('Vehiculos')).map(v=>{
    const active=bool_(v.PlanIntegracionActiva),sh=active?externalPlanSheet_(v,books):null;
    if(active&&!sh)throw new Error('No se pudo leer el plan de '+String(v.Nombre||v.VehicleID));
    return {vehicleId:String(v.VehicleID),integrationActive:active,legacyPending:sh?legacyObligationsTo_(sh,'9999-12-31').filter(r=>pendingStatus_(r.state)).map(r=>({date:r.date,week:r.week,quota:r.amount,state:r.state})):[]};
  });
}
function reversedPayments_(ss, history){
  const rows=history || ss.getSheetByName('Historial')?.getDataRange().getValues().slice(1) || [];
  return rows.filter(r=>String(r[4])==='DELETE_PAYMENT').map(r=>{try{return JSON.parse(r[5]);}catch(e){return null;}}).filter(r=>r&&r.key&&r.reversed);
}
function closeUberWeeks_(main,vehicleId,affectedDates){
  const sh=main.getSheetByName('Uber_Semanas'),values=sh.getDataRange().getValues(),headers=values[0].map(String),stateIdx=headers.indexOf('Estado');
  if(stateIdx<0)return;
  for(let i=1;i<values.length;i++){
    if(String(values[i][1])!==vehicleId)continue;
    const date=ymd_(values[i][4]);
    if(affectedDates&&!affectedDates.has(date))continue;
    const quota=num_(values[i][11]),received=sumReceived_(main,vehicleId,date);
    const vehicle=vehicleObjectById_(vehicleId),tab=externalPlanSheet_(vehicle);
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
