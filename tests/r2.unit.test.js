'use strict';
// Plan R2, fase R2-1: validaciones del archivo del comprobante, configuracion R2_* y servicio de almacenamiento.
// Sin cuenta de Cloudflare ni BD: la configuracion y el servicio se prueban en procesos aparte con variables fijadas
// (dotenv no pisa variables que ya existen, asi que el .env real no influye), y R2 se reemplaza por un servidor HTTP
// local que imita las respuestas de HEAD/DELETE de S3.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const V = require('../src/utils/validacionesComprobanteArchivo');

const ejecutar = promisify(execFile);
const RAIZ = path.join(__dirname, '..');
const MB = 1024 * 1024;
const SIN_R2 = { R2_ACCOUNT_ID: '', R2_ACCESS_KEY_ID: '', R2_SECRET_ACCESS_KEY: '', R2_BUCKET: '', R2_ENDPOINT: '', R2_COMPROBANTE_MAX_MB: '' };
const CUENTA = '0123456789abcdef0123456789abcdef';
const SECRETO = 'secreto-de-prueba-no-real';
const CON_R2 = { R2_ACCOUNT_ID: CUENTA, R2_ACCESS_KEY_ID: 'AKPRUEBA', R2_SECRET_ACCESS_KEY: SECRETO, R2_BUCKET: 'distrigo-comprobantes' };
const LLAVE = 'comprobantes/2026/12/3f1c2b9e-8a4d-4c1e-9b2a-1d2e3f4a5b6c.jpg';

/** Ejecuta `codigo` (async, debe escribir JSON en stdout) en un proceso con las variables dadas. */
async function correr(codigo, variables = {}) {
  const { stdout } = await ejecutar(process.execPath, ['-e', `(async () => { ${codigo} })().catch((e) => {
    process.stdout.write(JSON.stringify({ lanzo: e.message, estado: e.estado, codigo: e.codigo })); })`], {
    cwd: RAIZ,
    env: { ...process.env, JWT_SECRET: 'x'.repeat(40), ...SIN_R2, ...variables },
    encoding: 'utf8',
  });
  return JSON.parse(stdout);
}
const leerConfig = (variables) => correr(
  "const r = require('./src/config/env').r2; process.stdout.write(JSON.stringify({ configurado: r.configurado, maxBytes: r.maxBytes, endpoint: r.endpoint ?? null }));",
  variables);

describe('validarSolicitudSubida', () => {
  const campos = (r) => r.errores.map((e) => e.campo);
  test('JPG, PNG y PDF hasta el maximo', () => {
    assert.deepEqual(V.validarSolicitudSubida({ tipo_mime: 'image/jpeg', tamano_bytes: 812345 }, 5 * MB).valor,
      { tipoMime: 'image/jpeg', tamanoBytes: 812345, extension: 'jpg' });
    assert.equal(V.validarSolicitudSubida({ tipo_mime: ' IMAGE/PNG ', tamano_bytes: 1 }, 5 * MB).valor.extension, 'png');
    assert.equal(V.validarSolicitudSubida({ tipo_mime: 'application/pdf', tamano_bytes: 5 * MB }, 5 * MB).valor.extension, 'pdf');
  });
  test('campos no permitidos', () => {
    assert.deepEqual(V.validarSolicitudSubida({ tipo_mime: 'image/png', tamano_bytes: 5, llave: 'x' }, 5 * MB).errores,
      [{ campo: 'llave', mensaje: 'Campo no permitido.' }]);
  });
  test('faltan los dos campos o el cuerpo no es objeto', () => {
    for (const c of [{}, null, [], 'x']) assert.deepEqual(campos(V.validarSolicitudSubida(c, 5 * MB)), ['tipo_mime', 'tamano_bytes']);
  });
  test('tipo no permitido', () => {
    for (const tipo of ['image/gif', 'image/webp', 'text/plain', 'application/octet-stream', 5, 'toString']) {
      const r = V.validarSolicitudSubida({ tipo_mime: tipo, tamano_bytes: 10 }, 5 * MB);
      assert.deepEqual(r.errores, [{ campo: 'tipo_mime', mensaje: 'El comprobante debe ser una imagen JPG o PNG, o un PDF.' }]);
    }
  });
  test('tamano invalido o mayor al maximo', () => {
    for (const t of [0, -1, 1.5, '100', Number.NaN, Infinity]) {
      assert.deepEqual(campos(V.validarSolicitudSubida({ tipo_mime: 'image/jpeg', tamano_bytes: t }, 5 * MB)), ['tamano_bytes']);
    }
    assert.deepEqual(V.validarSolicitudSubida({ tipo_mime: 'image/jpeg', tamano_bytes: 5 * MB + 1 }, 5 * MB).errores,
      [{ campo: 'tamano_bytes', mensaje: 'El archivo supera el máximo de 5 MB.' }]);
  });
});

describe('generarLlave / validarLlave / tipoDeLlave', () => {
  test('llave con el mes del negocio, uuid v4 y extension; nunca se repite', () => {
    const a = V.generarLlave('jpg', '2026-12-06');
    assert.match(a, /^comprobantes\/2026\/12\/[0-9a-f-]{36}\.jpg$/);
    assert.deepEqual(V.validarLlave(a), { valor: a });
    assert.notEqual(V.generarLlave('jpg', '2026-12-06'), a);
    assert.equal(V.tipoDeLlave(V.generarLlave('pdf')), 'application/pdf');
    assert.throws(() => V.generarLlave('exe'), /no permitida/);
  });
  test('vacio -> null; formas invalidas -> error', () => {
    for (const v of [undefined, null, '']) assert.deepEqual(V.validarLlave(v), { valor: null });
    for (const v of [5, {}, 'comprobantes/2026/12/x.jpg', '../comprobantes/2026/12/3f1c2b9e-8a4d-4c1e-9b2a-1d2e3f4a5b6c.jpg',
      'comprobantes/2026/13/3f1c2b9e-8a4d-4c1e-9b2a-1d2e3f4a5b6c.jpg', LLAVE.replace('.jpg', '.exe'), `${LLAVE}?x=1`, LLAVE.toUpperCase()]) {
      assert.deepEqual(V.validarLlave(v), { error: 'El archivo del comprobante no es válido.' }, String(v));
    }
  });
});

describe('coincideFirma (contenido real, R2-3)', () => {
  const b = (...x) => Buffer.from(x);
  test('JPEG FF D8 FF, PNG 89 50 4E 47 0D 0A 1A 0A, PDF %PDF', () => {
    assert.equal(V.coincideFirma('image/jpeg', b(0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0)), true);
    assert.equal(V.coincideFirma('image/png', b(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)), true);
    assert.equal(V.coincideFirma('application/pdf', Buffer.from('%PDF-1.7')), true);
  });
  test('tipo cruzado, firma incompleta, vacio, null o tipo desconocido -> false', () => {
    assert.equal(V.coincideFirma('image/jpeg', b(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)), false);
    assert.equal(V.coincideFirma('image/png', b(0x89, 0x50, 0x4E, 0x47, 0, 0, 0, 0)), false, 'PNG exige los 8 bytes');
    assert.equal(V.coincideFirma('application/pdf', Buffer.from('%PD')), false);
    assert.equal(V.coincideFirma('image/jpeg', Buffer.alloc(0)), false);
    assert.equal(V.coincideFirma('image/jpeg', null), false);
    assert.equal(V.coincideFirma('image/gif', Buffer.from('GIF89a')), false);
  });
});

describe('campo archivo en cobro y abono (R2-3)', () => {
  const C = require('../src/utils/validacionesCobros');
  test('con transferencia se acepta; vacio = sin archivo; mal formado -> error', () => {
    assert.deepEqual(C.validarCobroEntrega({ monto: 5, metodo: 'transferencia', comprobante: 'TRX-1', archivo: LLAVE }).valor,
      { monto: 5, metodo: 'transferencia', comprobante: 'TRX-1', archivo: LLAVE });
    assert.deepEqual(C.validarCobroEntrega({ monto: 5, metodo: 'transferencia', comprobante: 'TRX-1', archivo: null }).valor,
      { monto: 5, metodo: 'transferencia', comprobante: 'TRX-1' });
    assert.deepEqual(C.validarCobroEntrega({ monto: 5, metodo: 'transferencia', comprobante: 'TRX-1', archivo: 'x.jpg' }).errores,
      [{ campo: 'cobro.archivo', mensaje: 'El archivo del comprobante no es válido.' }]);
    const r = C.validarRegistroPago({ pedido_id: 1, monto: 5, metodo: 'transferencia', comprobante: 'TRX-1', archivo: LLAVE });
    assert.deepEqual([r.errores, r.datos.archivo], [[], LLAVE]);
    assert.equal('archivo' in C.validarRegistroPago({ pedido_id: 1, monto: 5, archivo: '' }).datos, false);
  });
  test('con efectivo (explicito o por defecto) -> error en archivo', () => {
    const msj = 'El archivo del comprobante solo se adjunta a pagos por transferencia.';
    assert.deepEqual(C.validarCobroEntrega({ monto: 5, archivo: LLAVE }).errores, [{ campo: 'cobro.archivo', mensaje: msj }]);
    assert.deepEqual(C.validarCobroEntrega({ monto: 5, metodo: 'efectivo', archivo: LLAVE }).errores, [{ campo: 'cobro.archivo', mensaje: msj }]);
    assert.deepEqual(C.validarRegistroPago({ pedido_id: 1, monto: 5, archivo: LLAVE }).errores, [{ campo: 'archivo', mensaje: msj }]);
  });
});

describe('configuracion R2_* (env.js)', () => {
  test('ninguna variable -> apagado, maximo 5 MB por defecto', async () => {
    assert.deepEqual(await leerConfig({}), { configurado: false, maxBytes: 5 * MB, endpoint: null });
    assert.equal((await leerConfig({ R2_BUCKET: '   ' })).configurado, false, 'solo espacios cuenta como vacia');
  });
  test('las 4 -> configurado con el endpoint de la cuenta; R2_ENDPOINT lo reemplaza', async () => {
    assert.deepEqual(await leerConfig(CON_R2), { configurado: true, maxBytes: 5 * MB, endpoint: `https://${CUENTA}.r2.cloudflarestorage.com` });
    assert.equal((await leerConfig({ ...CON_R2, R2_ENDPOINT: 'http://127.0.0.1:9000/x' })).endpoint, 'http://127.0.0.1:9000');
    assert.equal((await leerConfig({ ...CON_R2, R2_COMPROBANTE_MAX_MB: '2' })).maxBytes, 2 * MB);
  });
  test('a medias -> env.js lanza (el servidor no arranca), dice cuales faltan y no imprime valores', async () => {
    const r = await leerConfig({ R2_ACCOUNT_ID: CUENTA, R2_SECRET_ACCESS_KEY: SECRETO });
    assert.match(r.lanzo, /^Configuracion de R2 incompleta: falta R2_ACCESS_KEY_ID, R2_BUCKET\./);
    assert.ok(!r.lanzo.includes(SECRETO) && !r.lanzo.includes(CUENTA));
  });
  test('valores invalidos -> env.js lanza (el servidor no arranca)', async () => {
    const casos = [
      [{ R2_ACCOUNT_ID: 'abc' }, /R2_ACCOUNT_ID invalida/],
      [{ R2_BUCKET: 'Mi_Bucket' }, /R2_BUCKET invalida/],
      [{ R2_ENDPOINT: 'ftp://x' }, /R2_ENDPOINT invalida/],
      [{ R2_COMPROBANTE_MAX_MB: '11' }, /R2_COMPROBANTE_MAX_MB invalida/],
      [{ R2_COMPROBANTE_MAX_MB: '0' }, /R2_COMPROBANTE_MAX_MB invalida/],
    ];
    for (const [extra, error] of casos) {
      const r = await leerConfig({ ...CON_R2, ...extra });
      assert.match(r.lanzo ?? 'sin error', error, JSON.stringify(extra));
    }
  });
});

describe('almacenamiento.service', () => {
  test('sin R2: todo responde 503 ALMACENAMIENTO_NO_CONFIGURADO', async () => {
    const r = await correr(`const A = require('./src/services/almacenamiento.service');
      const res = { configurado: A.configurado() };
      for (const f of ['urlSubida', 'urlLectura', 'existe', 'borrar']) {
        try { await A[f]('${LLAVE}', 'image/jpeg', 10); res[f] = 'sin error'; } catch (e) { res[f] = e.estado + ' ' + e.codigo; }
      }
      process.stdout.write(JSON.stringify(res));`);
    assert.deepEqual(r, { configurado: false, urlSubida: '503 ALMACENAMIENTO_NO_CONFIGURADO', urlLectura: '503 ALMACENAMIENTO_NO_CONFIGURADO',
      existe: '503 ALMACENAMIENTO_NO_CONFIGURADO', borrar: '503 ALMACENAMIENTO_NO_CONFIGURADO' });
  });

  test('URL de subida: 5 min, firma Content-Type y Content-Length, sin el secreto; lectura inline', async () => {
    const r = await correr(`const A = require('./src/services/almacenamiento.service');
      const s = await A.urlSubida('${LLAVE}', 'image/jpeg', 812345);
      const l = await A.urlLectura('${LLAVE}');
      process.stdout.write(JSON.stringify({ s, l }));`, CON_R2);
    const u = new URL(r.s.url);
    assert.equal(u.host, `${CUENTA}.r2.cloudflarestorage.com`);
    assert.equal(u.pathname, `/distrigo-comprobantes/${LLAVE}`);
    assert.equal(u.searchParams.get('X-Amz-Expires'), '300');
    assert.equal(u.searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-type;host');
    assert.deepEqual(r.s.cabeceras, { 'Content-Type': 'image/jpeg' });
    const faltan = Date.parse(r.s.expira_en) - Date.now();
    assert.ok(faltan > 280_000 && faltan <= 300_000, `expira_en a ${faltan} ms`);
    for (const url of [r.s.url, r.l.url]) assert.ok(!url.includes(SECRETO), 'la URL no lleva el secreto');
    const ul = new URL(r.l.url);
    assert.equal(ul.searchParams.get('response-content-disposition'), 'inline');
    assert.equal(ul.searchParams.get('X-Amz-Expires'), '300');
  });

  test('R2-6: las URL firmadas no llevan checksum automatico (x-amz-checksum-*, calculado sobre un cuerpo vacio)', async () => {
    // Con el valor por defecto del SDK la URL de subida traia x-amz-checksum-crc32 del cuerpo vacio y el almacenamiento
    // (SeaweedFS en la prueba real) rechazaba el archivo con 400 BadDigest.
    const r = await correr(`const A = require('./src/services/almacenamiento.service');
      const s = await A.urlSubida('${LLAVE}', 'image/png', 2048);
      const l = await A.urlLectura('${LLAVE}');
      process.stdout.write(JSON.stringify({ s: s.url, l: l.url }));`, CON_R2);
    for (const url of [r.s, r.l]) {
      const claves = [...new URL(url).searchParams.keys()].map((k) => k.toLowerCase());
      assert.deepEqual(claves.filter((k) => k.startsWith('x-amz-checksum') || k === 'x-amz-sdk-checksum-algorithm'), [], url);
    }
  });

  describe('existe / borrar contra un R2 simulado', () => {
    let servidor; let puerto; const vistas = [];
    let modo = 'normal'; const rangos = [];
    const JPEG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(100, 0x41)]);
    before(async () => {
      servidor = http.createServer((req, res) => {
        vistas.push(`${req.method} ${req.url.split('?')[0]}`);
        if (modo === 'caido') { res.writeHead(500); return res.end(); }
        if (req.method === 'HEAD' && req.url.startsWith(`/distrigo-comprobantes/${LLAVE}`)) {
          res.writeHead(200, { 'Content-Length': '812345', 'Content-Type': 'image/jpeg' }); return res.end();
        }
        if (req.method === 'GET' && req.url.startsWith(`/distrigo-comprobantes/${LLAVE}`)) {
          rangos.push(req.headers.range);
          const m = /^bytes=0-(\d+)$/.exec(req.headers.range || '');
          const trozo = m ? JPEG.subarray(0, Number(m[1]) + 1) : JPEG;
          res.writeHead(m ? 206 : 200, { 'Content-Length': trozo.length, 'Content-Type': 'image/jpeg' }); return res.end(trozo);
        }
        if (req.method === 'GET') { rangos.push(req.headers.range); res.writeHead(404, { 'Content-Type': 'application/xml' }); return res.end('<Error><Code>NoSuchKey</Code></Error>'); }
        if (req.method === 'DELETE') { res.writeHead(204); return res.end(); }
        res.writeHead(404); return res.end();
      });
      await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok));
      puerto = servidor.address().port;
    });
    after(() => new Promise((ok) => servidor.close(ok)));

    const llamar = (codigo) => correr(`const A = require('./src/services/almacenamiento.service'); ${codigo}`,
      { ...CON_R2, R2_ENDPOINT: `http://127.0.0.1:${puerto}` });

    test('existe: tamano y tipo si esta; null si no esta (404)', async () => {
      const r = await llamar(`process.stdout.write(JSON.stringify({ si: await A.existe('${LLAVE}'),
        no: await A.existe('${LLAVE.replace('.jpg', '.png')}') }));`);
      assert.deepEqual(r, { si: { tamanoBytes: 812345, tipoMime: 'image/jpeg' }, no: null });
      assert.ok(vistas.includes(`HEAD /distrigo-comprobantes/${LLAVE}`));
    });
    test('primerosBytes: GET con Range de los primeros n bytes; null si no existe', async () => {
      const r = await llamar(`const b = await A.primerosBytes('${LLAVE}', 8);
        process.stdout.write(JSON.stringify({ si: [...b], no: await A.primerosBytes('${LLAVE.replace('.jpg', '.png')}', 8) }));`);
      assert.deepEqual(r, { si: [0xFF, 0xD8, 0xFF, 0xE0, 0x41, 0x41, 0x41, 0x41], no: null });
      assert.equal(rangos.at(-2), 'bytes=0-7');
    });
    test('borrar: envia DELETE de esa llave', async () => {
      const r = await llamar(`await A.borrar('${LLAVE}'); process.stdout.write(JSON.stringify({ ok: true }));`);
      assert.deepEqual(r, { ok: true });
      assert.ok(vistas.includes(`DELETE /distrigo-comprobantes/${LLAVE}`));
    });
    test('R2 caido (500): existe y borrar -> 503 ALMACENAMIENTO_NO_DISPONIBLE, sin datos internos', async () => {
      modo = 'caido';
      try {
        for (const f of ['existe', 'borrar']) {
          const r = await llamar(`await A.${f}('${LLAVE}'); process.stdout.write('{}');`);
          assert.deepEqual(r, { lanzo: 'No se pudo contactar el almacenamiento de comprobantes. Intente de nuevo.', estado: 503, codigo: 'ALMACENAMIENTO_NO_DISPONIBLE' });
        }
      } finally { modo = 'normal'; }
    });
  });
});
