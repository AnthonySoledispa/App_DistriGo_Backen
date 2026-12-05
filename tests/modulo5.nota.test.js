'use strict';
// Pruebas del Modulo 5, B8/B9: nota de entrega en PDF (GET /pedidos/:id/nota-entrega, datosNota, generarPdf).
// Servidor HTTP propio en el puerto 3114. Requiere BD con scripts 00 a 05 y TEST_ADMIN_* / TEST_REPARTIDOR_* en .env.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });

const { pool, query } = require('../src/config/db');
const { hoyNegocio } = require('../src/utils/fechas');
const Pedido = require('../src/models/pedido.model');
const PedidoEstado = require('../src/models/pedidoEstado.model');
const { despacharPedido, confirmarEntrega } = require('../src/services/despachos.service');
const { datosNota, armarDatos } = require('../src/services/notaEntrega.service');
const { generarPdf, seguro, dinero, cantidad } = require('../src/utils/pdfNotaEntrega');

const PUERTO = 3114;
const BASE = `http://127.0.0.1:${PUERTO}/api`;
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const MUESTRA = 'C:\\Users\\josse\\AppData\\Local\\Temp\\claude\\538c3f9600623112\\ba244726-6dbc-4442-80a8-aa1889400f99\\scratchpad\\nota-muestra.pdf';
const procesos = [];
let inicio; let contador = 0;
let adminId; let repartidorId; let tokenAdmin; let tokenRepartidor; let unidadId; let catId; let productoId;
const unico = (e) => `${MARCA} ${e} ${++contador}`;

async function api(metodo, ruta, { token = tokenAdmin, cuerpo } = {}) {
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  let body;
  if (cuerpo !== undefined) { body = JSON.stringify(cuerpo); h['Content-Type'] = 'application/json'; }
  const r = await fetch(BASE + ruta, { method: metodo, headers: h, body });
  const buf = Buffer.from(await r.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString('utf8')); } catch { /* sin JSON */ }
  return { estado: r.status, json, buf, cabeceras: r.headers };
}

// Origen de prueba del panel para comprobar las cabeceras CORS (el servidor de la suite solo admite este).
const ORIGEN_PANEL = 'http://panel.prueba.local';

async function iniciarServidor() {
  const hijo = spawn(process.execPath, ['src/server.js'], {
    cwd: RAIZ,
    env: { ...process.env, PUERTO: String(PUERTO), HOST: '127.0.0.1', LOGIN_MAX_INTENTOS: '1000', CORS_ORIGENES: ORIGEN_PANEL },
    stdio: 'ignore',
  });
  procesos.push(hijo);
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/salud`)).status === 200) return; } catch { /* aun no arranca */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`El servidor de pruebas no arranco en el puerto ${PUERTO}`);
}

async function login(correo, contrasena, cliente) {
  const r = await api('POST', '/auth/login', { token: null, cuerpo: { correo, contrasena, cliente } });
  assert.equal(r.estado, 200, r.buf.toString());
  return r.json.data;
}

const nuevaRuta = async () => (await query('INSERT INTO rutas (nombre, estado) VALUES (?, ?)', [unico('Ruta'), 'activo'])).insertId;
const nuevaAsignacion = async (rutaId) => (await query(
  'INSERT INTO asignaciones_ruta (ruta_id, repartidor_id, fecha, creado_por) VALUES (?, ?, ?, ?)', [rutaId, repartidorId, hoyNegocio(), adminId])).insertId;
const nuevoCliente = async (rutaId) => (await query(
  'INSERT INTO clientes (nombre, contacto, telefono, direccion, ruta_id, estado) VALUES (?, ?, ?, ?, ?, ?)',
  [unico('Tienda Ñandú'), 'Ana', '0991234567', 'Calle 1', rutaId, 'activo'])).insertId;
async function nuevoPedido(clienteId, tipo = 'contado') {
  const id = await Pedido.crear({
    cliente_id: clienteId, tipo_pago: tipo, total: 10, observacion: null, fecha_pedido: hoyNegocio(), creado_por: adminId,
  });
  await Pedido.insertarLinea({ pedido_id: id, producto_id: productoId, cantidad: 2, precio_unitario: 5, subtotal: 10 });
  await PedidoEstado.registrar({ pedidoId: id, anterior: null, nuevo: 'pendiente', usuarioId: adminId, motivo: null });
  return id;
}
async function despachado(tipo) {
  const rutaId = await nuevaRuta();
  await nuevaAsignacion(rutaId);
  const id = await nuevoPedido(await nuevoCliente(rutaId), tipo);
  await despacharPedido(adminId, id, { ruta_id: rutaId, fecha_entrega: hoyNegocio() });
  return id;
}
const nota = (id, token) => api('GET', `/pedidos/${id}/nota-entrega`, token === undefined ? {} : { token });
/** Texto de un PDF sin comprimir: une las cadenas hexadecimales (WinAnsi = latin1) de cada operador TJ, una linea por operador. */
function textoDePdf(buf) {
  const lineas = [];
  for (const m of buf.toString('latin1').matchAll(/\[([^\]]*)\]\s*TJ/g)) {
    lineas.push([...m[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join(''));
  }
  return lineas;
}

describe('Modulo 5 B8: nota de entrega en PDF', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO && process.env.TEST_REPARTIDOR_CORREO, 'Faltan TEST_ADMIN_* / TEST_REPARTIDOR_* en .env');
    inicio = Date.now();
    adminId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]))[0].id;
    repartidorId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_REPARTIDOR_CORREO]))[0].id;
    const abre = `u${crypto.randomBytes(3).toString('hex')}`;
    unidadId = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 0)', [unico('Unidad'), abre])).insertId;
    catId = (await query('INSERT INTO categorias (nombre) VALUES (?)', [unico('Cat')])).insertId;
    productoId = (await query(
      'INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual, estado) VALUES (?, ?, ?, 5, 100000, ?)',
      [unico('Producto'), catId, unidadId, 'activo'])).insertId;
    await iniciarServidor();
    tokenAdmin = (await login(process.env.TEST_ADMIN_CORREO, process.env.TEST_ADMIN_CONTRASENA, 'web')).token;
    tokenRepartidor = (await login(process.env.TEST_REPARTIDOR_CORREO, process.env.TEST_REPARTIDOR_CONTRASENA, 'movil')).token;
  });

  after(async () => {
    try {
      const marca = `${MARCA}%`;
      const ped = '(SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?))';
      const prod = '(SELECT id FROM productos WHERE nombre LIKE ?)';
      await query(`DELETE FROM movimientos_inventario WHERE (referencia_tipo = 'pedido' AND referencia_id IN ${ped}) OR producto_id IN ${prod}`, [marca, marca]);
      await query(`DELETE FROM lotes WHERE producto_id IN ${prod}`, [marca]);
      // M6: pagos antes que los pedidos (FK RESTRICT de pagos.pedido_id).
      await query(`DELETE FROM pagos WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM pedido_estados WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM pedido_detalle WHERE pedido_id IN ${ped}`, [marca]);
      await query('DELETE FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?)', [marca]);
      await query('DELETE FROM asignaciones_ruta WHERE ruta_id IN (SELECT id FROM rutas WHERE nombre LIKE ?)', [marca]);
      await query('DELETE FROM clientes WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM rutas WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM productos WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM categorias WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM unidades_medida WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM sesiones WHERE usuario_id IN (?, ?) AND creada_en >= FROM_UNIXTIME(?)',
        [adminId, repartidorId, Math.floor(inicio / 1000) - 5]);
    } finally {
      await pool.end();
      for (const p of procesos) p.kill();
    }
  });

  test('P5-29 despachado: 200 PDF valido con cabeceras correctas', async () => {
    const id = await despachado('credito');
    const r = await nota(id);
    assert.equal(r.estado, 200, r.buf.toString().slice(0, 200));
    assert.equal(r.cabeceras.get('content-type'), 'application/pdf');
    assert.equal(r.cabeceras.get('content-disposition'), `attachment; filename="${Pedido.notaNumero(id)}.pdf"`);
    assert.equal(r.cabeceras.get('cache-control'), 'no-store');
    assert.equal(Number(r.cabeceras.get('content-length')), r.buf.length);
    assert.equal(r.buf.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.match(r.buf.subarray(-16).toString('latin1'), /%%EOF\s*$/);
  });

  test('P5-29 CORS: el panel (otro origen) puede leer el nombre del archivo (Content-Disposition expuesto)', async () => {
    const id = await despachado('contado');
    const r = await fetch(`${BASE}/pedidos/${id}/nota-entrega`, { headers: { Authorization: `Bearer ${tokenAdmin}`, Origin: ORIGEN_PANEL } });
    await r.arrayBuffer();
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), ORIGEN_PANEL);
    assert.match(r.headers.get('access-control-expose-headers') ?? '', /content-disposition/i);
  });

  test('P5-29 entregado: 200 y el servicio refleja la hora de entrega', async () => {
    const id = await despachado('contado');
    // M6: al contado se confirma con su cobro por el total (COBRO_CONTADO_OBLIGATORIO=true por defecto).
    const { total } = (await query('SELECT total FROM pedidos WHERE id = ?', [id]))[0];
    await confirmarEntrega(repartidorId, id, null, { monto: Number(total) });
    const r = await nota(id);
    assert.equal(r.estado, 200);
    assert.equal(r.buf.subarray(0, 4).toString('latin1'), '%PDF');
    const d = await datosNota(id);
    assert.equal(d.pedido.estado, 'Entregado');
    assert.match(d.entregado_en, /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
    assert.equal(d.pedido.tipo_pago, 'Contado');
  });

  test('P5-29 pendiente y cancelado -> 409 NOTA_NO_DISPONIBLE en JSON', async () => {
    const rutaId = await nuevaRuta();
    const clienteId = await nuevoCliente(rutaId);
    const pend = await nuevoPedido(clienteId);
    const canc = await nuevoPedido(clienteId);
    await query("UPDATE pedidos SET estado = 'cancelado' WHERE id = ?", [canc]);
    for (const id of [pend, canc]) {
      const r = await nota(id);
      assert.equal(r.estado, 409);
      assert.match(r.cabeceras.get('content-type'), /application\/json/);
      assert.equal(r.json.ok, false);
      assert.equal(r.json.codigo, 'NOTA_NO_DISPONIBLE');
      assert.equal(r.json.mensaje, 'La nota de entrega solo existe para pedidos despachados o entregados.');
    }
  });

  test('P5-29 inexistente 404, id invalido 400, repartidor 403, sin token 401', async () => {
    const id = await despachado();
    const nf = await nota(2147483000);
    assert.equal(nf.estado, 404); assert.equal(nf.json.codigo, 'PEDIDO_NO_ENCONTRADO');
    const mal = await nota('abc');
    assert.equal(mal.estado, 400); assert.equal(mal.json.codigo, 'VALIDACION');
    assert.equal((await nota(id, tokenRepartidor)).estado, 403);
    const sin = await nota(id, null);
    assert.equal(sin.estado, 401); assert.equal(sin.json.codigo, 'TOKEN_AUSENTE');
  });

  test('datosNota: horas en America/Guayaquil y sin saldo ni credito', async () => {
    const id = await despachado('credito');
    const d = await datosNota(id);
    assert.equal(d.nota_numero, Pedido.notaNumero(id));
    assert.equal(d.pedido.numero, Pedido.formatearNumero(id));
    assert.equal(d.pedido.estado, 'Despachado');
    assert.equal(d.pedido.tipo_pago, 'Crédito');
    assert.equal(d.entregado_en, null);
    assert.equal(d.lineas.length, 1);
    assert.equal(d.total, 10);
    assert.equal(d.tienda.contacto, 'Ana');
    assert.ok(d.repartidor && d.ruta && d.negocio);
    assert.ok(!/saldo|credito_|limite/i.test(JSON.stringify(Object.keys(d)) + JSON.stringify(Object.keys(d.tienda))));
    // Conversion de UTC a la zona del negocio (UTC-5).
    const x = armarDatos({
      pedido_id: 123, estado: 'entregado', tipo_pago: 'contado', total: 1, despachado_en: new Date('2026-12-02T19:47:43Z'),
      entregado_en: new Date('2026-12-03T03:05:00Z'), fecha_entrega: '2026-12-02', ruta_nombre: 'R', cliente_nombre: 'T', repartidor_nombre: 'P',
    }, [], 'DistriGO');
    assert.equal(x.despachado_en, '02/12/2026 14:47');
    assert.equal(x.fecha_despacho, '02/12/2026');
    assert.equal(x.entregado_en, '02/12/2026 22:05');
    assert.equal(x.fecha_entrega, '02/12/2026');
    assert.equal(x.nota_numero, 'NE-000123');
  });

  test('formatos de montos, cantidades y saneo de caracteres', () => {
    assert.equal(dinero(1234.5), '$1.234,50');
    assert.equal(dinero(0), '$0,00');
    assert.equal(dinero(1234567.891), '$1.234.567,89');
    assert.equal(cantidad(2), '2');
    assert.equal(cantidad(2.5), '2,5');
    assert.equal(cantidad(1234.125), '1.234,125');
    assert.equal(seguro('Ñandú Café Ü · ½'), 'Ñandú Café Ü · ½');
    assert.equal(seguro('Té 😀 日本'), 'Té ? ??'); // emoji y CJK -> '?'
    assert.equal(seguro('Łódź'), '?ódz'); // Ł no tiene equivalente (?), ź pierde el acento
  });

  test('generarPdf: tildes y ñ se escriben bien (sin comprimir) y el PDF es valido', async () => {
    const d = armarDatos({
      pedido_id: 7, estado: 'despachado', tipo_pago: 'contado', total: 1234.5, despachado_en: new Date('2026-12-02T19:47:43Z'),
      entregado_en: null, fecha_entrega: '2026-12-02', ruta_nombre: 'Ruta Ñuñoa · Norte',
      cliente_nombre: 'Tienda Ñandú Ü', contacto: 'José Peña', telefono: '0991234567', direccion: 'Av. Amazonas y Colón', repartidor_nombre: 'Andrés Núñez',
    }, [{ producto_nombre: 'Café molido 😀 áéíóúü', cantidad: 2.5, unidad_abreviatura: 'kg', precio_unitario: 5, subtotal: 12.5 }], 'Distribuidora Peña');
    const buf = await generarPdf(d, { compress: false });
    assert.equal(buf.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.match(buf.subarray(-16).toString('latin1'), /%%EOF\s*$/);
    const l = textoDePdf(buf);
    for (const esperado of ['Distribuidora Peña', 'NOTA DE ENTREGA NE-000007', 'Fecha de despacho: 02/12/2026', 'Pedido: PED-000007',
      'Forma de pago: Contado', 'Ñandú Ü', 'José Peña', 'Av. Amazonas y Colón', 'Ruta Ñuñoa · Norte', 'Andrés Núñez', 'Fecha de entrega',
      'Café molido ? áéíóúü', '2,5 kg', '$5,00', '$12,50', 'TOTAL: $1.234,50', 'Entregado por', 'Recibido por (nombre y firma)']) {
      assert.ok(l.some((x) => x.includes(esperado)), `falta en el PDF: ${esperado}`);
    }
    assert.ok(!l.some((x) => x.includes('Entregado el')), 'no entregado: sin linea de entrega');
    assert.match(buf.toString('latin1'), /\/Title /);
    assert.equal((buf.toString('latin1').match(/\/Type \/Page\b/g) || []).length, 1);
    // Entregado: aparece la hora en la zona del negocio.
    const e = await generarPdf({ ...d, entregado_en: '02/12/2026 17:30' }, { compress: false });
    assert.ok(textoDePdf(e).some((x) => x.includes('Entregado el 02/12/2026 17:30')));
  });

  test('generarPdf: 60 lineas -> varias paginas, cabecera repetida y PDF valido; guarda muestra', async () => {
    const lineas = [];
    for (let i = 1; i <= 60; i++) {
      lineas.push({
        producto_nombre: `Producto de prueba ${i} · Piñata áéíóú ${i % 7 === 0 ? 'con un nombre bastante largo que ocupa dos renglones en la tabla' : ''}`,
        cantidad: i % 3 === 0 ? 1.5 : i, unidad_abreviatura: i % 3 === 0 ? 'kg' : 'und', precio_unitario: 1234.5, subtotal: 1234.5 * i,
      });
    }
    const d = armarDatos({
      pedido_id: 123, estado: 'entregado', tipo_pago: 'credito', total: 98765.4, despachado_en: new Date('2026-12-02T19:47:43Z'),
      entregado_en: new Date('2026-12-02T22:30:00Z'), fecha_entrega: '2026-12-02', ruta_nombre: 'Ruta Centro · Mañana',
      cliente_nombre: 'Tienda Ñandú (muestra)', contacto: 'María Pérez', telefono: '0990000000', direccion: 'Calle Falsa 123 y Av. Ejemplo, Guayaquil',
      repartidor_nombre: 'Juan Muñoz',
    }, lineas.map((l) => l), 'DistriGO');
    const sin = await generarPdf(d, { compress: false });
    const paginas = (sin.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
    assert.ok(paginas >= 3, `paginas: ${paginas}`);
    const txt = textoDePdf(sin);
    const cab = txt.filter((x) => x.includes('Precio unit.')).length; // una por pagina con lineas (la ultima puede ser solo total y firmas)
    assert.ok(cab >= 2 && cab >= paginas - 1 && cab <= paginas, `cabeceras ${cab} en ${paginas} paginas`);
    assert.equal(txt.filter((x) => x.startsWith('Producto de prueba')).length, 60);
    assert.equal(txt.filter((x) => x.includes('TOTAL:')).length, 1);
    assert.match(sin.subarray(-16).toString('latin1'), /%%EOF\s*$/);
    const comprimido = await generarPdf(d);
    assert.equal(comprimido.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.match(comprimido.subarray(-16).toString('latin1'), /%%EOF\s*$/);
    assert.ok(comprimido.length < sin.length);
    fs.mkdirSync(path.dirname(MUESTRA), { recursive: true });
    fs.writeFileSync(MUESTRA, comprimido);
  });
});
