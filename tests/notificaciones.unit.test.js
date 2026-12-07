'use strict';
// Plan Firebase, fase F-1: configuracion FIREBASE_*, textos de los avisos, validacion del token y envio en modo registro.
// Sin cuenta de Firebase ni BD: cada caso corre en un proceso aparte con sus variables fijadas (dotenv no pisa variables que
// ya existen, asi que el .env real no influye). La clave de cuenta de servicio de prueba es falsa (no es una clave real).
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const ejecutar = promisify(execFile);
const RAIZ = path.join(__dirname, '..');
const SIN_FIREBASE = { FIREBASE_CREDENCIALES: '', NOTIFICACIONES_REGISTRO: '' };
const CLAVE_FALSA = '-----BEGIN PRIVATE KEY-----\nNOESUNACLAVEREALNOESUNACLAVEREAL\n-----END PRIVATE KEY-----\n';
let dir;

/** Ejecuta `codigo` (async, debe escribir JSON en stdout) en un proceso con las variables dadas. */
async function correr(codigo, variables = {}) {
  const { stdout, stderr } = await ejecutar(process.execPath, ['-e', `(async () => { ${codigo} })().catch((e) => {
    process.stdout.write(JSON.stringify({ lanzo: e.message })); })`], {
    cwd: RAIZ,
    env: { ...process.env, JWT_SECRET: 'x'.repeat(40), ...SIN_FIREBASE, ...variables },
    encoding: 'utf8',
  });
  return { ...JSON.parse(stdout), stderr };
}
const leerConfig = (variables) => correr(
  "const f = require('./src/config/env').firebase; process.stdout.write(JSON.stringify({ configurado: f.configurado, modo: f.modo, archivo: f.archivo ?? null, proyecto: f.credenciales?.projectId ?? null }));",
  variables);
const escribir = (nombre, contenido) => {
  const p = path.join(dir, nombre);
  fs.writeFileSync(p, typeof contenido === 'string' ? contenido : JSON.stringify(contenido));
  return p;
};
const cuenta = (extra = {}) => ({ type: 'service_account', project_id: 'distrigo-prueba', client_email: 'fcm@distrigo-prueba.iam.gserviceaccount.com', private_key: CLAVE_FALSA, ...extra });

before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrigo-fcm-')); });
after(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('configuracion FIREBASE_* (env.js)', () => {
  test('sin variables -> apagado', async () => {
    assert.deepEqual(await leerConfig(), { configurado: false, modo: 'apagado', archivo: null, proyecto: null, stderr: '' });
  });

  test('clave de cuenta de servicio valida -> modo firebase con el proyecto', async () => {
    const r = await leerConfig({ FIREBASE_CREDENCIALES: escribir('ok.json', cuenta()) });
    assert.equal(r.configurado, true);
    assert.equal(r.modo, 'firebase');
    assert.equal(r.proyecto, 'distrigo-prueba');
  });

  test('ruta relativa a la carpeta del backend', async () => {
    const rel = path.relative(RAIZ, escribir('rel.json', cuenta()));
    assert.equal((await leerConfig({ FIREBASE_CREDENCIALES: rel })).modo, 'firebase');
  });

  test('archivo inexistente, JSON roto o sin campos -> env.js lanza (el servidor no arranca) sin mostrar el contenido', async () => {
    const casos = [
      [path.join(dir, 'no-existe.json'), /no existe el archivo/],
      [escribir('roto.json', '{ esto no es json'), /no se pudo leer como JSON/],
      [escribir('tipo.json', cuenta({ type: 'authorized_user' })), /no es una clave de cuenta de servicio/],
      [escribir('faltan.json', cuenta({ private_key: '', client_email: undefined })), /faltan client_email, private_key/],
    ];
    for (const [ruta, esperado] of casos) {
      const r = await leerConfig({ FIREBASE_CREDENCIALES: ruta });
      assert.match(r.lanzo, esperado);
      assert.ok(!r.lanzo.includes('NOESUNACLAVEREAL'), 'el mensaje no muestra la clave');
    }
  });

  test('NOTIFICACIONES_REGISTRO (solo pruebas) tiene prioridad y da una ruta absoluta', async () => {
    const r = await leerConfig({ NOTIFICACIONES_REGISTRO: 'tmp/avisos.jsonl', FIREBASE_CREDENCIALES: path.join(dir, 'no-existe.json') });
    assert.equal(r.modo, 'registro');
    assert.equal(r.archivo, path.join(RAIZ, 'tmp', 'avisos.jsonl'));
  });
});

describe('notificaciones.service: token y textos', () => {
  const N = require('../src/services/notificaciones.service');
  const HOY = '2026-12-07';

  test('validarToken: obligatorio, hasta 512, solo letras, numeros y : _ - .', () => {
    const tokenReal = `dXk3:APA91b${'H'.repeat(140)}-_x.y`;
    assert.deepEqual(N.validarToken(`  ${tokenReal} `), { valor: tokenReal });
    for (const malo of [undefined, null, '', '   ', 123, {}]) assert.match(N.validarToken(malo).error, /Indique el token/);
    assert.match(N.validarToken('a'.repeat(513)).error, /512/);
    for (const malo of ['con espacio', 'tok<script>', 'a/b', 'ñandú']) assert.match(N.validarToken(malo).error, /no es valido/);
  });

  test('despacho: hoy u otro dia; numero, tienda y ruta; datos con tipo, fecha y pedido_id; etiqueta del dia', () => {
    const m = N.mensajeDespacho({ pedidoId: 123, pedidoNumero: 'PED-000123', tiendaNombre: 'Tienda Don Lucho', rutaNombre: 'Centro', fecha: HOY }, HOY);
    assert.deepEqual(m, {
      titulo: 'Nuevo pedido para hoy',
      cuerpo: 'PED-000123 · Tienda Don Lucho · Ruta Centro',
      datos: { tipo: 'pedido_despachado', fecha: HOY, pedido_id: 123 },
      etiqueta: `ruta-${HOY}`,
    });
    assert.equal(N.mensajeDespacho({ pedidoNumero: 'PED-1', fecha: '2026-12-08' }, HOY).titulo, 'Nuevo pedido para el 08/12');
  });

  test('ruta asignada (con y sin pendientes), reasignada y retirada', () => {
    assert.equal(N.mensajeRutaAsignada({ rutaNombre: 'Centro', fecha: HOY }, HOY).cuerpo, 'Ruta Centro para hoy');
    assert.equal(N.mensajeRutaAsignada({ rutaNombre: 'Centro', fecha: '2026-12-08', pendientes: 3 }, HOY).cuerpo, 'Ruta Centro para el 08/12 · 3 entregas pendientes');
    assert.equal(N.mensajeRutaAsignada({ rutaNombre: 'Centro', fecha: HOY, pendientes: 1 }, HOY).cuerpo, 'Ruta Centro para hoy · 1 entrega pendiente');
    const re = N.mensajeRutaReasignada({ rutaNombre: 'Centro', fecha: '2026-12-08' }, HOY);
    assert.deepEqual([re.titulo, re.cuerpo, re.datos.tipo], ['Ruta reasignada', 'La ruta Centro del 08/12 pasó a otro repartidor.', 'ruta_retirada']);
    const ret = N.mensajeRutaRetirada({ rutaNombre: 'Centro', fecha: HOY }, HOY);
    assert.deepEqual([ret.titulo, ret.cuerpo], ['Ruta retirada', 'Se quitó la ruta Centro de hoy.']);
    assert.equal(N.mensajeRutaAsignada({ rutaNombre: 'C', fecha: HOY }, HOY).datos.tipo, 'ruta_asignada');
  });

  test('D4: ningun aviso lleva montos, saldo, limite ni credito', () => {
    const todos = [
      N.mensajeDespacho({ pedidoId: 1, pedidoNumero: 'PED-1', tiendaNombre: 'T', rutaNombre: 'R', fecha: HOY }, HOY),
      N.mensajeRutaAsignada({ rutaNombre: 'R', fecha: HOY, pendientes: 2 }, HOY),
      N.mensajeRutaReasignada({ rutaNombre: 'R', fecha: HOY }, HOY),
      N.mensajeRutaRetirada({ rutaNombre: 'R', fecha: HOY }, HOY),
    ];
    for (const m of todos) assert.doesNotMatch(JSON.stringify(m), /\$|saldo|l[ií]mite|cr[eé]dito|monto|total/i);
  });

  test('esVigente: solo hoy en adelante', () => {
    assert.equal(N.esVigente(HOY, HOY), true);
    assert.equal(N.esVigente('2026-12-31', HOY), true);
    assert.equal(N.esVigente('2026-12-06', HOY), false);
    assert.equal(N.esVigente(undefined, HOY), false);
  });

  test('forma del mensaje a FCM: notification, data en texto, prioridad alta y etiqueta para agrupar', () => {
    const m = N.mensajeDespacho({ pedidoId: 7, pedidoNumero: 'PED-7', fecha: HOY }, HOY);
    assert.deepEqual(N.aMulticast(['t1', 't2'], m), {
      tokens: ['t1', 't2'],
      notification: { title: 'Nuevo pedido para hoy', body: 'PED-7' },
      data: { tipo: 'pedido_despachado', fecha: HOY, pedido_id: '7' },
      android: { priority: 'high', notification: { tag: `ruta-${HOY}` } },
    });
  });
});

describe('notificaciones.service: envio', () => {
  const ENVIAR = (tokens) => `const N = require('./src/services/notificaciones.service');
    const r = await N.enviarATokens(${JSON.stringify(tokens)}, N.mensajeRutaAsignada({ rutaNombre: 'Centro', fecha: '2026-12-08' }, '2026-12-07'));
    process.stdout.write(JSON.stringify(r));`;

  test('apagado o sin tokens: no envia nada y no falla', async () => {
    assert.deepEqual((({ stderr, ...r }) => r)(await correr(ENVIAR(['t1']))), { enviados: 0, rechazados: [] });
    const archivo = path.join(dir, 'vacio.jsonl');
    assert.deepEqual((({ stderr, ...r }) => r)(await correr(ENVIAR([]), { NOTIFICACIONES_REGISTRO: archivo })), { enviados: 0, rechazados: [] });
    assert.equal(fs.existsSync(archivo), false);
  });

  test('modo registro: una linea por aviso, tokens sin repetir; los rechazados vuelven para borrarlos', async () => {
    const archivo = path.join(dir, 'avisos.jsonl');
    const r = await correr(ENVIAR(['tok-a', 'tok-a', 'token-invalido-1', 'tok-b']), { NOTIFICACIONES_REGISTRO: archivo });
    assert.equal(r.enviados, 2);
    assert.deepEqual(r.rechazados, ['token-invalido-1']);
    const lineas = fs.readFileSync(archivo, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lineas.length, 1);
    assert.deepEqual(lineas[0].tokens, ['tok-a', 'token-invalido-1', 'tok-b']);
    assert.equal(lineas[0].titulo, 'Ruta asignada');
    assert.equal(lineas[0].cuerpo, 'Ruta Centro para el 08/12');
  });

  test('si el envio falla, no lanza: devuelve el error y avisa en el log sin el token completo', async () => {
    const archivo = path.join(dir, 'falla.jsonl');
    const token = 'falla-envio-1234567890SECRETO';
    const r = await correr(ENVIAR([token]), { NOTIFICACIONES_REGISTRO: archivo });
    assert.equal(r.lanzo, undefined);
    assert.deepEqual([r.enviados, r.rechazados, r.error], [0, [], 'registro/falla-simulada']);
    assert.match(r.stderr, /no se pudo enviar "Ruta asignada" a 1 dispositivo/);
    assert.ok(!r.stderr.includes(token));
    assert.equal(fs.existsSync(archivo), false);
  });

  test('modo firebase con una clave invalida: el error se captura (nunca lanza ni muestra la clave)', async () => {
    const r = await correr(ENVIAR(['tok-a']), { FIREBASE_CREDENCIALES: escribir('falsa.json', cuenta()) });
    assert.equal(r.lanzo, undefined);
    assert.equal(r.enviados, 0);
    assert.ok(r.error, 'trae el codigo del error');
    assert.ok(!r.stderr.includes('NOESUNACLAVEREAL'));
  });

  // F-5: con la clave REAL fallaba con "Cannot add property project_id, object is not extensible": cert() de
  // firebase-admin modifica el objeto que recibe y env.firebase.credenciales esta congelado. Se pasa una copia.
  test('modo firebase: cert() recibe una copia modificable de las credenciales (no el objeto congelado de env)', async () => {
    const r = await correr(`
      const app = require('firebase-admin/app');
      let visto = null;
      require.cache[require.resolve('firebase-admin/app')].exports = { ...app, cert: (c) => {
        visto = { extensible: Object.isExtensible(c), proyecto: c.projectId };
        c.project_id = c.projectId; // lo que hace firebase-admin por dentro
        throw Object.assign(new Error('cert simulado'), { code: 'prueba/cert' });
      } };
      const n = require('./src/services/notificaciones.service');
      const res = await n.enviarATokens(['tok-a'], n.mensajeRutaRetirada({ rutaNombre: 'Centro', fecha: '2099-01-01' }));
      process.stdout.write(JSON.stringify({ visto, error: res.error, congelado: Object.isFrozen(require('./src/config/env').firebase.credenciales) }));
    `, { FIREBASE_CREDENCIALES: escribir('copia.json', cuenta()) });
    assert.equal(r.lanzo, undefined);
    assert.deepEqual(r.visto, { extensible: true, proyecto: 'distrigo-prueba' });
    assert.equal(r.error, 'prueba/cert');
    assert.equal(r.congelado, true, 'la configuracion sigue congelada');
  });
});
