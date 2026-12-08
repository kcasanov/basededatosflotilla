const FLOTILLA_BACKEND_URL_ = 'https://script.google.com/macros/s/AKfycby5hk0KM34Ts8VNhX9uF5cAbNhzL6ygQLIUJBcM3aPXuQSnXWuNWH1mIA3L5QnW5tea/exec';
const PORTAL_ACTIONS_ = new Set([
  'bootstrap','getPlanDashboard','getQuotaEdit','markPayment','unmarkPayment','saveUberWeek','reverseUberWeek','editVehicleQuota',
  'validateSession','logout'
]);

function doGet() {
  return HtmlService.createHtmlOutputFromFile('PortalCobros')
    .setTitle('Flotilla · Cobros')
    .addMetaTag('viewport','width=device-width, initial-scale=1');
}

function signCollectionsPortal_(value,key) {
  return Utilities.computeHmacSha256Signature(JSON.stringify(value),key,Utilities.Charset.UTF_8)
    .map(byte=>('0'+(byte&255).toString(16)).slice(-2)).join('');
}

function collectionsPortalRequest(body) {
  const action=String(body?.action||'');
  const login=action==='loginCollectionsGoogle';
  if (!login && !PORTAL_ACTIONS_.has(action)) {
    return JSON.stringify({ok:false,forbidden:true,message:'Acción reservada para administración.'});
  }
  const email=String(Session.getActiveUser().getEmail()||'').trim().toLowerCase();
  const effective=String(Session.getEffectiveUser().getEmail()||'').trim().toLowerCase();
  const properties=PropertiesService.getScriptProperties();
  const workspaceOwner=String(properties.getProperty('FLOTILLA_COBROS_WORKSPACE_OWNER')||'').trim().toLowerCase();
  const workspaceDomain=workspaceOwner.split('@')[1];
  // An internal Workspace deployment runs as its deployer; the active user remains the authenticated visitor.
  const identityMatches=workspaceOwner
    ? !!workspaceDomain && effective===workspaceOwner && email.endsWith('@'+workspaceDomain)
    : effective===email;
  if (!email || !identityMatches) {
    return JSON.stringify({ok:false,authRequired:true,message:'Abrí el portal con tu cuenta de Google autorizada.'});
  }
  if (!login && !String(body.sessionToken||'').startsWith('tc_')) {
    return JSON.stringify({ok:false,authRequired:true,message:'Ingresá con tu cuenta de Google.'});
  }
  const key=String(properties.getProperty('FLOTILLA_COBROS_GOOGLE_SHARED_KEY')||'');
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('El acceso con Google todavía requiere configuración.');
  const browserDevice=String(body.deviceId||'').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,100);
  if (!browserDevice) return JSON.stringify({ok:false,message:'Recargá el portal para iniciar sesión.'});
  const deviceId='google_'+signCollectionsPortal_(['flotilla-cobros-device-v1',email,browserDevice],key);
  let outgoing={...body,deviceId};
  if (login) {
    const googleIssuedAt=Date.now(), googleNonce=Utilities.getUuid();
    const googleSignature=signCollectionsPortal_(['flotilla-cobros-google-v1',email,deviceId,googleIssuedAt,googleNonce],key);
    outgoing={action,deviceId,googleEmail:email,googleIssuedAt,googleNonce,googleSignature};
  }
  const response=UrlFetchApp.fetch(FLOTILLA_BACKEND_URL_,{
    method:'post',contentType:'text/plain;charset=utf-8',payload:JSON.stringify(outgoing),
    followRedirects:true,muteHttpExceptions:true
  });
  if (response.getResponseCode()!==200) throw new Error('No se pudo contactar Flotilla.');
  return response.getContentText();
}
