const FLOTILLA_BACKEND_URL_ = 'https://script.google.com/macros/s/AKfycby5hk0KM34Ts8VNhX9uF5cAbNhzL6ygQLIUJBcM3aPXuQSnXWuNWH1mIA3L5QnW5tea/exec';
const PORTAL_ACTIONS_ = new Set([
  'bootstrap','getPlanDashboard','getQuotaEdit','markPayment','unmarkPayment','reverseUberWeek','editVehicleQuota',
  'validateSession','logout'
]);

function doGet() {
  return HtmlService.createHtmlOutputFromFile('PortalCobros')
    .setTitle('Flotilla · Cobros')
    .addMetaTag('viewport','width=device-width, initial-scale=1');
}

function collectionsPortalRequest(body) {
  const action=String(body?.action||'');
  if (action!=='loginCollections') {
    if (!PORTAL_ACTIONS_.has(action)) {
      return JSON.stringify({ok:false,forbidden:true,message:'Acción reservada para administración.'});
    }
    if (!String(body.sessionToken||'').startsWith('tc_')) {
      return JSON.stringify({ok:false,authRequired:true,message:'Ingresá con tu cuenta de cobros.'});
    }
  }
  const response=UrlFetchApp.fetch(FLOTILLA_BACKEND_URL_,{
    method:'post',contentType:'text/plain;charset=utf-8',payload:JSON.stringify(body),
    followRedirects:true,muteHttpExceptions:true
  });
  if (response.getResponseCode()!==200) throw new Error('No se pudo contactar Flotilla.');
  return response.getContentText();
}
