'use strict';
// Plan R2, fase R2-3, por HTTP: subida firmada, verificacion del CONTENIDO REAL al vincular (tamano y primeros bytes),
// borrado si no coincide, vinculo al pago (confirmar entrega y abono del administrador) y lectura solo del admin.
// Sin cuenta de Cloudflare: R2 se reemplaza por un servidor HTTP local que imita S3 (PUT, HEAD, GET con Range,
// DELETE), apuntado con R2_ENDPOINT. Dos servidores propios: 3120 con R2 (simulado) y 3121 sin R2.
// Requiere BD con scripts 00 a 06c y TEST_ADMIN_* en .env. Datos con marca T<EJECUCION>, borrados al final
// (comprobantes_archivo y pagos primero).
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const crypto = require('node:crypto');

const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });

const { pool, query } = require('../src/config/db');
const { hoyNegocio } = require('../src/utils/fechas');
const { hashear } = require('../src/utils/password');
const Pedido = require('../src/models/pedido.model');
const PedidoEstado = require('../src/models/pedidoEstado.model');
const { despacharPedido } = require('../src/services/despachos.service');
const { limpiar } = require('../scripts/limpiar-datos-e2e');

const CON_R2 = 3120;
const SIN_R2 = 3121;
const BUCKET = 'distrigo-comprobantes-prueba';
const SECRETO = 'secreto-de-prueba-no-real';
const VARS_R2 = { R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef', R2_ACCESS_KEY_ID: 'AKPRUEBA', R2_SECRET_ACCESS_KEY: SECRETO, R2_BUCKET: BUCKET };
const VACIAS_R2 = { R2_ACCOUNT_ID: '', R2_ACCESS_KEY_ID: '', R2_SECRET_ACCESS_KEY: '', R2_BUCKET: '', R2_ENDPOINT: '', R2_COMPROBANTE_MAX_MB: '' };
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const CLAVE_TEMP = `Tmp${crypto.randomBytes(6).toString('hex')}!9`;
const MSJ_INVALIDO = 'El archivo del comprobante no es una imagen JPG/PNG ni un PDF válido. Vuelva a adjuntarlo.';
const procesos = [];
const usuariosTemp = [];
let inicio; let contador = 0;
let adminId; let tokenAdmin; let rep; let rep2; let unidadId; let catId; let productoId;
const unico = (e) => `${MARCA} ${e} ${++contador}`;
const hoy = () => hoyNegocio();

// ---- R2 simulado (imita las respuestas S3 que usa el SDK) ----
const objetos = new Map(); // llave -> { cuerpo: Buffer, tipo }
const llamadas = []; // 'METODO llave'
let r2Caido = false;
let servidorR2; let puertoR2;
const llaveDe = (url) => decodeURIComponent(url.split('?')[0].replace(`/${BUCKET}/`, ''));

function manejarR2(req, res) {
  const partes = [];
  req.on('data', (c) => partes.push(c));
  req.on('end', () => {
    const llave = llaveDe(req.url);
    llamadas.push(`${req.method} ${llave}`);
    if (r2Caido) { res.writeHead(500, { 'Content-Type': 'application/xml' }); return res.end('<Error><Code>InternalError</Code></Error>'); }
    const o = objetos.get(llave);
    if (req.method === 'PUT') {
      objetos.set(llave, { cuerpo: Buffer.concat(partes), tipo: req.headers['content-type'] });
      res.writeHead(200, { ETag: '"x"' }); return res.end();
    }
    if (req.method === 'DELETE') { objetos.delete(llave); res.writeHead(204); return res.end(); }
    if (!o) {
      res.writeHead(404, { 'Content-Type': 'application/xml' });
      return res.end(req.method === 'HEAD' ? undefined : '<Error><Code>NoSuchKey</Code></Error>');
    }
    if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Length': o.cuerpo.length, 'Content-Type': o.tipo }); return res.end(); }
    if (req.method === 'GET') {
      const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
      if (!m) { res.writeHead(200, { 'Content-Length': o.cuerpo.length, 'Content-Type': o.tipo }); return res.end(o.cuerpo); }
      const desde = Number(m[1]);
      if (desde >= o.cuerpo.length) {
        res.writeHead(416, { 'Content-Type': 'application/xml' }); return res.end('<Error><Code>InvalidRange</Code></Error>');
      }
      const trozo = o.cuerpo.subarray(desde, Number(m[2]) + 1);
      res.writeHead(206, { 'Content-Length': trozo.length, 'Content-Type': o.tipo,
        'Content-Range': `bytes ${desde}-${desde + trozo.length - 1}/${o.cuerpo.length}` });
      return res.end(trozo);
    }
    res.writeHead(405); return res.end();
  });
}

// ---- Contenidos de prueba ----
const FIRMA = { 'image/jpeg': [0xFF, 0xD8, 0xFF, 0xE0], 'image/png': [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], 'application/pdf': [...Buffer.from('%PDF-1.7')] };
/** Contenido de `n` bytes que empieza con la firma de `tipo` (o con los bytes dados). */
function contenido(tipo, n = 2048) {
  const b = Buffer.alloc(n, 0x41);
  Buffer.from(Array.isArray(tipo) ? tipo : FIRMA[tipo]).copy(b);
  return b;
}

// ---- API ----
async function api(metodo, ruta, { token = tokenAdmin, cuerpo, puerto = CON_R2 } = {}) {
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  let body;
  if (cuerpo !== undefined) { body = JSON.stringify(cuerpo); h['Content-Type'] = 'application/json'; }
  const r = await fetch(`http://127.0.0.1:${puerto}/api${ruta}`, { method: metodo, headers: h, body });
  const texto = await r.text();
  let json = null;
  try { json = JSON.parse(texto); } catch { /* sin JSON */ }
  return { estado: r.status, json, texto, cabeceras: r.headers };
}

async function iniciarServidor(puerto, variables) {
  const hijo = spawn(process.execPath, ['src/server.js'], {
    cwd: RAIZ,
    env: { ...process.env, PUERTO: String(puerto), HOST: '127.0.0.1', LOGIN_MAX_INTENTOS: '1000', ...variables },
    stdio: 'ignore',
  });
  procesos.push(hijo);
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${puerto}/api/salud`)).status === 200) return; } catch { /* aun no arranca */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`El servidor de pruebas no arranco en el puerto ${puerto}`);
}

async function login(correo, contrasena, cliente, puerto = CON_R2) {
  const r = await api('POST', '/auth/login', { token: null, cuerpo: { correo, contrasena, cliente }, puerto });
  assert.equal(r.estado, 200, r.texto);
  return r.json.data;
}

async function nuevoRepartidor() {
  const correo = `${MARCA.toLowerCase()}r${++contador}@prueba.local`;
  const id = (await query("INSERT INTO usuarios (nombre, correo, contrasena_hash, rol) VALUES (?, ?, ?, 'repartidor')",
    [unico('Repartidor'), correo, await hashear(CLAVE_TEMP)])).insertId;
  usuariosTemp.push(id);
  const { token } = await login(correo, CLAVE_TEMP, 'movil');
  return { id, token };
}

/** Pedido DESPACHADO hoy para el repartidor `r` (total 10). */
async function despachado(r, { tipo = 'contado' } = {}) {
  const rutaId = (await query('INSERT INTO rutas (nombre, estado) VALUES (?, ?)', [unico('Ruta'), 'activo'])).insertId;
  await query('INSERT INTO asignaciones_ruta (ruta_id, repartidor_id, fecha, creado_por) VALUES (?, ?, ?, ?)', [rutaId, r.id, hoy(), adminId]);
  const clienteId = (await query(
    "INSERT INTO clientes (nombre, contacto, telefono, direccion, ruta_id, limite_credito, estado) VALUES (?, 'Ana', '0991234567', 'Calle 1', ?, 1000, 'activo')",
    [unico('Tienda'), rutaId])).insertId;
  const id = await Pedido.crear({ cliente_id: clienteId, tipo_pago: tipo, total: 10, observacion: null, fecha_pedido: hoy(), creado_por: adminId });
  await Pedido.insertarLinea({ pedido_id: id, producto_id: productoId, cantidad: 2, precio_unitario: 5, subtotal: 10 });
  await PedidoEstado.registrar({ pedidoId: id, anterior: null, nuevo: 'pendiente', usuarioId: adminId, motivo: null });
  await despacharPedido(adminId, id, { ruta_id: rutaId, fecha_entrega: hoy() });
  return id;
}

/** Pedido a credito ya ENTREGADO (sin abono), para el abono del administrador. */
async function creditoEntregado() {
  const id = await despachado(rep, { tipo: 'credito' });
  const r = await confirmar(id, rep, {});
  assert.equal(r.estado, 200, r.texto);
  return id;
}

const confirmar = (id, r, cuerpo, puerto = CON_R2) => api('PATCH', `/repartidor/entregas/${id}/confirmar`, { token: r.token, cuerpo, puerto });
const pedirSubida = (id, r, cuerpo, puerto = CON_R2) => api('POST', `/repartidor/entregas/${id}/comprobante`, { token: r.token, cuerpo, puerto });

/** Pide la URL (repartidor) y sube `cuerpoArchivo` con PUT tal como lo haria la app. Devuelve la llave. */
async function subirRepartidor(id, r, tipo, cuerpoArchivo, { declarado = cuerpoArchivo.length } = {}) {
  const s = await pedirSubida(id, r, { tipo_mime: tipo, tamano_bytes: declarado });
  assert.equal(s.estado, 201, s.texto);
  const put = await fetch(s.json.data.url_subida, { method: 'PUT', headers: s.json.data.cabeceras, body: cuerpoArchivo });
  assert.equal(put.status, 200);
  return s.json.data.llave;
}

const transferencia = (monto, archivo) => ({ cobro: { monto, metodo: 'transferencia', comprobante: 'TRX-R2-1', archivo } });
const estadoDe = async (id) => (await query('SELECT estado FROM pedidos WHERE id = ?', [id]))[0].estado;
const pagosDe = (id) => query('SELECT id, tipo, monto, metodo FROM pagos WHERE pedido_id = ? ORDER BY id', [id]);
const filaDe = async (llave) => (await query('SELECT id, pedido_id, subido_por, tipo_mime, tamano_bytes, pago_id FROM comprobantes_archivo WHERE llave = ?', [llave]))[0] ?? null;
const campos = (r) => (r.json?.errores ?? []).map((e) => e.campo);

describe('R2-3: archivo del comprobante por HTTP (R2 simulado)', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    inicio = Date.now();
    servidorR2 = http.createServer(manejarR2);
    await new Promise((ok) => servidorR2.listen(0, '127.0.0.1', ok));
    puertoR2 = servidorR2.address().port;
    adminId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]))[0].id;
    unidadId = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 0)',
      [unico('Unidad'), `u${crypto.randomBytes(3).toString('hex')}`])).insertId;
    catId = (await query('INSERT INTO categorias (nombre) VALUES (?)', [unico('Cat')])).insertId;
    productoId = (await query('INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual, estado) VALUES (?, ?, ?, 5, 100000, ?)',
      [unico('Producto'), catId, unidadId, 'activo'])).insertId;
    await iniciarServidor(CON_R2, { ...VACIAS_R2, ...VARS_R2, R2_ENDPOINT: `http://127.0.0.1:${puertoR2}` });
    await iniciarServidor(SIN_R2, VACIAS_R2);
    tokenAdmin = (await login(process.env.TEST_ADMIN_CORREO, process.env.TEST_ADMIN_CONTRASENA, 'web')).token;
    rep = await nuevoRepartidor();
    rep2 = await nuevoRepartidor();
  });

  after(async () => {
    try {
      const marca = `${MARCA}%`;
      const ped = '(SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?))';
      const prod = '(SELECT id FROM productos WHERE nombre LIKE ?)';
      await query(`DELETE FROM comprobantes_archivo WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM pagos WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM movimientos_inventario WHERE (referencia_tipo = 'pedido' AND referencia_id IN ${ped}) OR producto_id IN ${prod}`, [marca, marca]);
      await query(`DELETE FROM pedido_estados WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM pedido_detalle WHERE pedido_id IN ${ped}`, [marca]);
      await query('DELETE FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?)', [marca]);
      await query('DELETE FROM asignaciones_ruta WHERE ruta_id IN (SELECT id FROM rutas WHERE nombre LIKE ?)', [marca]);
      await query('DELETE FROM clientes WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM rutas WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM productos WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM categorias WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM unidades_medida WHERE nombre LIKE ?', [marca]);
      for (const id of usuariosTemp) await query('DELETE FROM sesiones WHERE usuario_id = ?', [id]);
      await query('DELETE FROM sesiones WHERE usuario_id = ? AND creada_en >= FROM_UNIXTIME(?)', [adminId, Math.floor(inicio / 1000) - 5]);
      for (const id of usuariosTemp) await query('DELETE FROM usuarios WHERE id = ?', [id]);
    } finally {
      await pool.end();
      for (const p of procesos) p.kill();
      if (servidorR2) await new Promise((ok) => servidorR2.close(ok));
    }
  });

  test('sin R2: subida y vinculo -> 503 ALMACENAMIENTO_NO_CONFIGURADO; confirmar sin archivo sigue igual', async () => {
    const id = await despachado(rep);
    const s = await pedirSubida(id, rep, { tipo_mime: 'image/jpeg', tamano_bytes: 100 }, SIN_R2);
    assert.deepEqual([s.estado, s.json.codigo], [503, 'ALMACENAMIENTO_NO_CONFIGURADO']);
    const a = await api('POST', '/pagos/comprobante', { cuerpo: { pedido_id: id, tipo_mime: 'image/jpeg', tamano_bytes: 100 }, puerto: SIN_R2 });
    assert.deepEqual([a.estado, a.json.codigo], [503, 'ALMACENAMIENTO_NO_CONFIGURADO']);
    const llaveFalsa = `comprobantes/2026/12/${crypto.randomUUID()}.jpg`;
    const c = await confirmar(id, rep, transferencia(10, llaveFalsa), SIN_R2);
    assert.deepEqual([c.estado, c.json.codigo], [503, 'ALMACENAMIENTO_NO_CONFIGURADO']);
    assert.equal(await estadoDe(id), 'despachado');
    const ok = await confirmar(id, rep, { cobro: { monto: 10, metodo: 'transferencia', comprobante: 'TRX-SIN' } }, SIN_R2);
    assert.equal(ok.estado, 200, ok.texto);
  });

  test('subida del repartidor: URL PUT firmada (5 min, tipo y tamano firmados, sin secreto), pendiente en BD, sin cache', async () => {
    const id = await despachado(rep);
    const s = await pedirSubida(id, rep, { tipo_mime: 'image/jpeg', tamano_bytes: 812345 });
    assert.equal(s.estado, 201, s.texto);
    assert.equal(s.cabeceras.get('cache-control'), 'no-store');
    const d = s.json.data;
    assert.deepEqual(Object.keys(d).sort(), ['cabeceras', 'expira_en', 'llave', 'metodo', 'tamano_bytes', 'tipo_mime', 'url_subida']);
    assert.match(d.llave, /^comprobantes\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.jpg$/);
    assert.deepEqual([d.metodo, d.tipo_mime, d.tamano_bytes, d.cabeceras], ['PUT', 'image/jpeg', 812345, { 'Content-Type': 'image/jpeg' }]);
    const u = new URL(d.url_subida);
    assert.equal(u.host, `127.0.0.1:${puertoR2}`);
    assert.equal(decodeURIComponent(u.pathname), `/${BUCKET}/${d.llave}`);
    assert.equal(u.searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-type;host');
    assert.equal(u.searchParams.get('X-Amz-Expires'), '300');
    assert.ok(!d.url_subida.includes(SECRETO));
    assert.deepEqual(await filaDe(d.llave), { id: (await filaDe(d.llave)).id, pedido_id: id, subido_por: rep.id, tipo_mime: 'image/jpeg', tamano_bytes: 812345, pago_id: null });
  });

  test('subida del repartidor: validaciones, entrega ajena -> 404, entrega ya confirmada -> 409', async () => {
    const id = await despachado(rep);
    const casos = [
      [{ tipo_mime: 'image/gif', tamano_bytes: 10 }, ['tipo_mime']],
      [{ tipo_mime: 'image/jpeg', tamano_bytes: 5 * 1024 * 1024 + 1 }, ['tamano_bytes']],
      [{ tipo_mime: 'image/jpeg', tamano_bytes: 0 }, ['tamano_bytes']],
      [{ tipo_mime: 'image/jpeg', tamano_bytes: 10, llave: 'x' }, ['llave']],
      [{}, ['tipo_mime', 'tamano_bytes']],
    ];
    for (const [cuerpo, esperados] of casos) {
      const r = await pedirSubida(id, rep, cuerpo);
      assert.deepEqual([r.estado, campos(r)], [400, esperados], JSON.stringify(cuerpo));
    }
    const ajena = await pedirSubida(id, rep2, { tipo_mime: 'image/jpeg', tamano_bytes: 10 });
    assert.deepEqual([ajena.estado, ajena.json.codigo], [404, 'ENTREGA_NO_ENCONTRADA']);
    assert.equal((await confirmar(id, rep, { cobro: { monto: 10 } })).estado, 200);
    const yaEntregada = await pedirSubida(id, rep, { tipo_mime: 'image/jpeg', tamano_bytes: 10 });
    assert.deepEqual([yaEntregada.estado, yaEntregada.json.codigo], [409, 'COMPROBANTE_NO_PERMITIDO']);
  });

  test('flujo completo JPEG: confirmar contado con archivo -> pago vinculado; el admin lo ve y lee (5 min, inline); el repartidor no', async () => {
    const id = await despachado(rep);
    const llave = await subirRepartidor(id, rep, 'image/jpeg', contenido('image/jpeg'));
    const r = await confirmar(id, rep, transferencia(10, llave));
    assert.equal(r.estado, 200, r.texto);
    const [pago] = await pagosDe(id);
    assert.deepEqual([pago.tipo, pago.monto, pago.metodo], ['contado', 10, 'transferencia']);
    assert.equal((await filaDe(llave)).pago_id, pago.id);
    assert.ok(llamadas.includes(`HEAD ${llave}`) && llamadas.includes(`GET ${llave}`), 'verifica tamano y primeros bytes en R2');
    assert.ok(!llamadas.includes(`DELETE ${llave}`));

    const detalle = await api('GET', `/pagos/${pago.id}`);
    assert.equal(detalle.json.data.tiene_archivo, true);
    const lista = await api('GET', `/pagos?pedido_id=${id}`);
    assert.equal(lista.json.data.items[0].tiene_archivo, true);
    assert.ok(!lista.texto.includes('X-Amz-Signature'), 'el listado nunca lleva URL firmadas');
    const ver = await api('GET', `/pagos/${pago.id}/comprobante`);
    assert.equal(ver.estado, 200, ver.texto);
    assert.equal(ver.cabeceras.get('cache-control'), 'no-store');
    assert.deepEqual(Object.keys(ver.json.data).sort(), ['expira_en', 'tipo_mime', 'url_lectura']);
    assert.equal(ver.json.data.tipo_mime, 'image/jpeg');
    const u = new URL(ver.json.data.url_lectura);
    assert.equal(decodeURIComponent(u.pathname), `/${BUCKET}/${llave}`);
    assert.deepEqual([u.searchParams.get('X-Amz-Expires'), u.searchParams.get('response-content-disposition')], ['300', 'inline']);
    const leido = await fetch(ver.json.data.url_lectura);
    assert.deepEqual(Buffer.from(await leido.arrayBuffer()), contenido('image/jpeg'));
    const delRepartidor = await api('GET', `/pagos/${pago.id}/comprobante`, { token: rep.token });
    assert.equal(delRepartidor.estado, 403);

    const sinArchivo = await despachado(rep);
    await confirmar(sinArchivo, rep, { cobro: { monto: 10 } });
    const [p2] = await pagosDe(sinArchivo);
    assert.equal((await api('GET', `/pagos/${p2.id}`)).json.data.tiene_archivo, false);
    const no = await api('GET', `/pagos/${p2.id}/comprobante`);
    assert.deepEqual([no.estado, no.json.codigo], [404, 'COMPROBANTE_NO_ENCONTRADO']);
  });

  test('PNG y PDF validos se aceptan (abono a credito al entregar)', async () => {
    for (const tipo of ['image/png', 'application/pdf']) {
      const id = await despachado(rep, { tipo: 'credito' });
      const llave = await subirRepartidor(id, rep, tipo, contenido(tipo, 3000));
      const r = await confirmar(id, rep, transferencia(3, llave));
      assert.equal(r.estado, 200, `${tipo}: ${r.texto}`);
      const [pago] = await pagosDe(id);
      assert.deepEqual([pago.tipo, pago.monto], ['abono', 3]);
      assert.equal((await filaDe(llave)).pago_id, pago.id);
    }
  });

  test('contenido real que no coincide -> 400, el objeto se BORRA de R2 y el pendiente desaparece; la entrega sigue despachada', async () => {
    const casos = [
      ['PNG declarado como JPEG', 'image/jpeg', contenido('image/png')],
      ['texto declarado como PDF', 'application/pdf', Buffer.from('hola, esto no es un pdf')],
      ['JPEG con bytes al azar', 'image/jpeg', contenido([0x00, 0x11, 0x22, 0x33])],
      ['tamano real distinto del registrado', 'image/jpeg', contenido('image/jpeg', 50), 100],
      ['archivo vacio', 'image/png', Buffer.alloc(0), 1],
    ];
    for (const [nombre, tipo, cuerpo, declarado] of casos) {
      const id = await despachado(rep);
      const llave = await subirRepartidor(id, rep, tipo, cuerpo, { declarado: declarado ?? cuerpo.length });
      const r = await confirmar(id, rep, transferencia(10, llave));
      assert.equal(r.estado, 400, `${nombre}: ${r.texto}`);
      assert.deepEqual(r.json.errores, [{ campo: 'cobro.archivo', mensaje: MSJ_INVALIDO }], nombre);
      assert.ok(llamadas.includes(`DELETE ${llave}`), `${nombre}: se envio el DELETE`);
      assert.equal(objetos.has(llave), false, `${nombre}: ya no esta en R2`);
      assert.equal(await filaDe(llave), null, `${nombre}: el pendiente se borro`);
      assert.equal(await estadoDe(id), 'despachado', nombre);
      assert.deepEqual(await pagosDe(id), [], nombre);
    }
  });

  test('R2 caido durante la verificacion -> 503, nada se borra ni se registra', async () => {
    const id = await despachado(rep);
    const llave = await subirRepartidor(id, rep, 'image/jpeg', contenido('image/jpeg'));
    r2Caido = true;
    let r;
    try { r = await confirmar(id, rep, transferencia(10, llave)); } finally { r2Caido = false; }
    assert.deepEqual([r.estado, r.json.codigo], [503, 'ALMACENAMIENTO_NO_DISPONIBLE']);
    assert.ok(!llamadas.includes(`DELETE ${llave}`));
    assert.ok(objetos.has(llave));
    assert.equal((await filaDe(llave)).pago_id, null);
    assert.equal(await estadoDe(id), 'despachado');
    assert.deepEqual(await pagosDe(id), []);
    // Con R2 de vuelta, el mismo archivo se vincula sin volver a subirlo.
    assert.equal((await confirmar(id, rep, transferencia(10, llave))).estado, 200);
  });

  test('llave ajena, de otro pedido, vencida, no subida o mal formada -> 400 en cobro.archivo, sin borrar nada', async () => {
    const id = await despachado(rep);
    const llave = await subirRepartidor(id, rep, 'image/jpeg', contenido('image/jpeg'));
    const otro = await despachado(rep);
    const idRep2 = await despachado(rep2);
    const casos = [
      ['otro repartidor', () => confirmar(idRep2, rep2, transferencia(10, llave)), 'El archivo del comprobante no corresponde a este pedido.'],
      ['otro pedido del mismo repartidor', () => confirmar(otro, rep, transferencia(10, llave)), 'El archivo del comprobante no corresponde a este pedido.'],
      ['mal formada', () => confirmar(otro, rep, transferencia(10, '../secreto.jpg')), 'El archivo del comprobante no es válido.'],
    ];
    for (const [nombre, llamar, mensaje] of casos) {
      const r = await llamar();
      assert.equal(r.estado, 400, `${nombre}: ${r.texto}`);
      assert.deepEqual(r.json.errores, [{ campo: 'cobro.archivo', mensaje }], nombre);
    }
    // No subida: se pidio la URL pero nunca se hizo el PUT.
    const s = await pedirSubida(otro, rep, { tipo_mime: 'image/jpeg', tamano_bytes: 100 });
    const nunca = await confirmar(otro, rep, transferencia(10, s.json.data.llave));
    assert.deepEqual(nunca.json.errores, [{ campo: 'cobro.archivo', mensaje: 'El archivo del comprobante no se subió. Vuelva a adjuntarlo.' }]);
    assert.ok(await filaDe(s.json.data.llave), 'el pendiente se deja para la limpieza');
    // Vencida: el pendiente tiene mas de 1 hora.
    await query('UPDATE comprobantes_archivo SET creado_en = NOW() - INTERVAL 2 HOUR WHERE llave = ?', [llave]);
    const vencida = await confirmar(id, rep, transferencia(10, llave));
    assert.deepEqual(vencida.json.errores, [{ campo: 'cobro.archivo', mensaje: 'El archivo del comprobante venció. Vuelva a adjuntarlo.' }]);
    assert.ok(!llamadas.includes(`DELETE ${llave}`) && objetos.has(llave));
    for (const p of [id, otro, idRep2]) assert.equal(await estadoDe(p), 'despachado');
  });

  test('archivo con efectivo -> 400 (app y panel)', async () => {
    const id = await despachado(rep);
    const llave = `comprobantes/2026/12/${crypto.randomUUID()}.jpg`;
    const r = await confirmar(id, rep, { cobro: { monto: 10, metodo: 'efectivo', archivo: llave } });
    assert.deepEqual([r.estado, campos(r)], [400, ['cobro.archivo']]);
    const a = await api('POST', '/pagos', { cuerpo: { pedido_id: id, monto: 1, metodo: 'efectivo', archivo: llave } });
    assert.deepEqual([a.estado, campos(a)], [400, ['archivo']]);
  });

  test('abono del administrador con archivo; la misma llave en un segundo pago -> 409 COMPROBANTE_YA_USADO', async () => {
    const id = await creditoEntregado();
    const s = await api('POST', '/pagos/comprobante', { cuerpo: { pedido_id: id, tipo_mime: 'application/pdf', tamano_bytes: 4000 } });
    assert.equal(s.estado, 201, s.texto);
    await fetch(s.json.data.url_subida, { method: 'PUT', headers: s.json.data.cabeceras, body: contenido('application/pdf', 4000) });
    const abono = { pedido_id: id, monto: 2, metodo: 'transferencia', comprobante: 'TRX-ADM-1', archivo: s.json.data.llave };
    const r = await api('POST', '/pagos', { cuerpo: abono });
    assert.equal(r.estado, 201, r.texto);
    assert.equal(r.json.data.pago.tiene_archivo, true);
    assert.equal((await filaDe(s.json.data.llave)).subido_por, adminId);
    const otra = await api('POST', '/pagos', { cuerpo: { ...abono, comprobante: 'TRX-ADM-2' } });
    assert.deepEqual([otra.estado, otra.json.codigo], [409, 'COMPROBANTE_YA_USADO']);
    assert.equal((await pagosDe(id)).length, 1, 'el segundo abono se revirtio');
  });

  test('subida del administrador: validaciones y pedido no abonable', async () => {
    const r1 = await api('POST', '/pagos/comprobante', { cuerpo: { tipo_mime: 'image/jpeg', tamano_bytes: 10 } });
    assert.deepEqual([r1.estado, campos(r1)], [400, ['pedido_id']]);
    const contado = await despachado(rep);
    const r2 = await api('POST', '/pagos/comprobante', { cuerpo: { pedido_id: contado, tipo_mime: 'image/jpeg', tamano_bytes: 10 } });
    assert.deepEqual([r2.estado, r2.json.codigo], [409, 'PEDIDO_NO_ABONABLE']);
    const r3 = await api('POST', '/pagos/comprobante', { cuerpo: { pedido_id: 999999999, tipo_mime: 'image/jpeg', tamano_bytes: 10 } });
    assert.deepEqual([r3.estado, r3.json.codigo], [404, 'PEDIDO_NO_ENCONTRADO']);
    const r4 = await api('POST', '/pagos/comprobante', { token: rep.token, cuerpo: { pedido_id: contado, tipo_mime: 'image/jpeg', tamano_bytes: 10 } });
    assert.equal(r4.estado, 403);
  });

  test('limpieza de huerfanos: borra de R2 y de la BD los pendientes de mas de 24 h; nunca los vinculados; --simular no cambia nada', async () => {
    const id = await despachado(rep);
    const viejo = await subirRepartidor(id, rep, 'image/jpeg', contenido('image/jpeg'));
    const reciente = await subirRepartidor(id, rep, 'image/png', contenido('image/png'));
    const vinculado = await subirRepartidor(id, rep, 'image/jpeg', contenido('image/jpeg', 999));
    assert.equal((await confirmar(id, rep, transferencia(10, vinculado))).estado, 200);
    await query('UPDATE comprobantes_archivo SET creado_en = NOW() - INTERVAL 25 HOUR WHERE llave IN (?, ?)', [viejo, vinculado]);
    // En un proceso aparte con R2 simulado y acotado a ESTE pedido (no toca datos reales).
    const correr = async (simular) => JSON.parse((await promisify(execFile)(process.execPath, ['-e',
      `require('./scripts/limpiar-comprobantes-huerfanos').limpiarHuerfanos({ simular: ${simular}, pedidoIds: [${id}] })
        .then((c) => { process.stdout.write(JSON.stringify(c)); return require('./src/config/db').pool.end(); })`], {
      cwd: RAIZ, encoding: 'utf8',
      env: { ...process.env, ...VACIAS_R2, ...VARS_R2, R2_ENDPOINT: `http://127.0.0.1:${puertoR2}` },
    })).stdout);
    assert.deepEqual(await correr(true), { huerfanos: 1, borrados: 0, fallidos: 0 });
    assert.ok(await filaDe(viejo) && objetos.has(viejo), 'la simulacion no borra');
    assert.deepEqual(await correr(false), { huerfanos: 1, borrados: 1, fallidos: 0 });
    assert.equal(await filaDe(viejo), null);
    assert.ok(llamadas.includes(`DELETE ${viejo}`) && !objetos.has(viejo));
    assert.ok(await filaDe(reciente), 'el reciente (menos de 24 h) se queda');
    assert.ok((await filaDe(vinculado)).pago_id && objetos.has(vinculado), 'el vinculado nunca se borra');
  });

  test('limpiar:e2e borra los archivos de comprobante de pedidos E2E antes que sus pagos (sin error de FK)', async () => {
    const id = await despachado(rep);
    const llave = await subirRepartidor(id, rep, 'image/jpeg', contenido('image/jpeg'));
    assert.equal((await confirmar(id, rep, transferencia(10, llave))).estado, 200);
    const clienteId = (await query('SELECT cliente_id FROM pedidos WHERE id = ?', [id]))[0].cliente_id;
    await query('UPDATE clientes SET nombre = ? WHERE id = ?', [`E2E ${MARCA} tienda r2`, clienteId]);
    try {
      const conteos = await limpiar({ simular: true }); // hace todo y revierte: no cambia nada
      assert.ok(conteos.comprobantes_archivo >= 1 && conteos.pagos >= 1, JSON.stringify(conteos));
      assert.ok(await filaDe(llave), 'la simulacion revirtio');
    } finally {
      await query('UPDATE clientes SET nombre = ? WHERE id = ?', [unico('Tienda'), clienteId]);
    }
  });
});
