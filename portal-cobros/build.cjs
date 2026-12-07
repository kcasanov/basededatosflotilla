const fs = require('node:fs');
const path = require('node:path');

const root = path.dirname(__dirname);
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
let html = read('index.html');

html = html.replace('<body class="auth-locked">', '<body class="auth-locked collections-only" data-collections-portal="true">')
  .replace('<title>Base de Datos Flotilla</title>', '<title>Flotilla · Cobros</title>')
  .replace('<p class="authSub">Acceso privado</p>', '<p class="authSub">Acceso de cobros con tu cuenta autorizada de Google</p>')
  .replace('<label for="loginMode">Tipo de acceso</label>', '')
  .replace('<select id="loginMode">', '<select id="loginMode" hidden aria-label="Tipo de acceso">')
  .replace('<option value="admin">Administración</option>', '')
  .replace('<div id="pinOnlyFields">', '<div id="pinOnlyFields" hidden>')
  .replace('class="authButton" type="button">Ingresar</button>', 'class="authButton" type="button" hidden>Entrar con Google</button>')
  .replace('id="loginMessage" class="authMessage"', 'id="loginMessage" class="authMessage" role="status"')
  .replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/tesseract\.js@5\/dist\/tesseract\.min\.js" defer><\/script>\r?\n/, '')
  .replace(/<script src="\.\/expenses\.js\?v=\d+"><\/script>\r?\n/, '');

for (const asset of ['app.js', 'app-v3.js', 'business.js']) {
  const sourceTag = new RegExp('<script src="\\./' + asset.replaceAll('.', '\\.') + '\\?v=\\d+"><\\/script>');
  if (!sourceTag.test(html)) throw new Error('No se encontró ' + asset + ' en index.html.');
  const code = read(asset).replace(/<\/script/gi, '<\\/script');
  html = html.replace(sourceTag, () => '<script>\n' + code + '\n</script>');
}

if (!html.includes('data-collections-portal="true"') || html.includes('<option value="admin">')) {
  throw new Error('No se pudo configurar el inicio de sesión exclusivo de cobros.');
}

fs.writeFileSync(path.join(__dirname, 'PortalCobros.html'), html);
