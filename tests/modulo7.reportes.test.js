'use strict';
// Pruebas del Modulo 7 por HTTP: /reportes (administrador). RF-45 a RF-50, CA-08, RNF-01, RNF-02, D7-1 a D7-8.
// Servidor propio en 3140. Requiere BD con scripts 00 a 08 y TEST_ADMIN_* en .env.
// CA-08: datos con montos conocidos (marca T<EJECUCION>) y totales esperados escritos a mano. Las consultas se acotan
// con ruta_id / cliente_id / buscar para que los datos reales de la base no entren en las sumas. Todo se borra al final.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');

const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });

const { pool, query } = require('../src/config/db');
const { hoyNegocio, sumarDias } = require('../src/utils/fechas');
const { hashear } = require('../src/utils/password');
const reportes = require('../src/services/reportes.service');
const { datosNota } = require('../src/services/notaEntrega.service');
const { generarPdf } = require('../src/utils/pdfReporte');

const PUERTO = 3140;
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const CLAVE_TEMP = `Tmp${crypto.randomBytes(6).toString('hex')}!9`;
let servidor; let inicio; let contador = 0;
let adminId; let tokenAdmin; let rep; let repartidorId;
const unico = (e) => `${MARCA} ${e} ${++contador}`;
const H = hoyNegocio();
const dia = (n) => sumarDias(H, n);
const D = dia(-10); // dia de las ventas de prueba

const ids = {}; // rutas, tiendas, productos, pedidos

async function api(metodo, ruta, { token = tokenAdmin, cuerpo } = {}) {
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  let body;
  if (cuerpo !== undefined) { body = JSON.stringify(cuerpo); h['Content-Type'] = 'application/json'; }
  const r = await fetch(`http://127.0.0.1:${PUERTO}/api${ruta}`, { method: metodo, headers: h, body });
  const buf = Buffer.from(await r.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString('utf8')); } catch { /* sin JSON (PDF) */ }
  return { estado: r.status, json, buf, cabeceras: r.headers };
}

const ok = async (ruta) => {
  const r = await api('GET', ruta);
  assert.equal(r.estado, 200, `${ruta}: ${r.buf.toString().slice(0, 300)}`);
  return r.json.data;
};

async function iniciarServidor() {
  servidor = spawn(process.execPath, ['src/server.js'], {
    cwd: RAIZ, env: { ...process.env, PUERTO: String(PUERTO), HOST: '127.0.0.1', LOGIN_MAX_INTENTOS: '1000' }, stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PUERTO}/api/salud`)).status === 200) return; } catch { /* aun no arranca */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('El servidor de pruebas no arranco');
}

async function login(correo, contrasena, cliente) {
  const r = await api('POST', '/auth/login', { token: null, cuerpo: { correo, contrasena, cliente } });
  assert.equal(r.estado, 200, r.buf.toString());
  return r.json.data;
}

/** Instante UTC ('AAAA-MM-DD HH:MM:SS') de una hora de pared de Ecuador (UTC-5). */
const ec = (fecha, hora) => new Date(`${fecha}T${hora}-05:00`).toISOString().slice(0, 19).replace('T', ' ');

const nuevaRuta = async () => (await query('INSERT INTO rutas (nombre, estado) VALUES (?, ?)', [unico('Ruta'), 'activo'])).insertId;
const nuevaTienda = async (rutaId, plazo) => (await query(
  "INSERT INTO clientes (nombre, contacto, telefono, direccion, ruta_id, limite_credito, plazo_credito_dias, creado_por) VALUES (?, 'Ana', '0991234567', 'Calle 1', ?, 5000, ?, ?)",
  [unico('Tienda'), rutaId, plazo, adminId])).insertId;
const nuevaAsignacion = async (rutaId, fecha) => (await query(
  'INSERT INTO asignaciones_ruta (ruta_id, repartidor_id, fecha, creado_por) VALUES (?, ?, ?, ?)', [rutaId, repartidorId, fecha, adminId])).insertId;
const nuevoProducto = async (catId, uniId, { precio, stock, minimo, estado = 'activo' }) => (await query(
  'INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual, stock_minimo, estado, creado_por) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  [unico('Producto'), catId, uniId, precio, stock, minimo, estado, adminId])).insertId;

/**
 * Pedido directo en BD. lineas: [[productoId, cantidad, precio]]; el total es la suma de los subtotales (en centavos).
 * entregado: instante UTC 'AAAA-MM-DD HH:MM:SS' o null. fecha_pedido = dia de entrega (o `fecha`).
 */
async function pedido(clienteId, { tipo, estado = 'entregado', entregado = null, fecha, asig = null, lineas = [], total } = {}) {
  const subs = lineas.map(([, cant, precio]) => Math.round(cant * precio * 100));
  const tot = total ?? subs.reduce((a, b) => a + b, 0) / 100;
  const id = (await query(
    `INSERT INTO pedidos (cliente_id, tipo_pago, total, fecha_pedido, creado_por, estado, asignacion_id, entregado_en)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [clienteId, tipo, tot, fecha ?? (entregado ? entregado.slice(0, 10) : H), adminId, estado, asig, entregado])).insertId;
  for (let i = 0; i < lineas.length; i++) {
    await query('INSERT INTO pedido_detalle (pedido_id, producto_id, cantidad, precio_unitario, subtotal) VALUES (?, ?, ?, ?, ?)',
      [id, lineas[i][0], lineas[i][1], lineas[i][2], subs[i] / 100]);
  }
  await query("INSERT INTO pedido_estados (pedido_id, estado_anterior, estado_nuevo, usuario_id) VALUES (?, NULL, 'pendiente', ?)", [id, adminId]);
  return id;
}

const REPORTES = ['/reportes/inicio', '/reportes/ventas?agrupar=tienda', '/reportes/ventas/pdf?agrupar=tienda', '/reportes/mas-vendidos',
  '/reportes/mas-vendidos/pdf', '/reportes/stock', '/reportes/stock/pdf', '/reportes/cuentas-por-cobrar', '/reportes/cuentas-por-cobrar/pdf'];

describe('Modulo 7: /reportes', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    inicio = Date.now();
    adminId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]))[0].id;
    const correo = `${MARCA.toLowerCase()}r@prueba.local`;
    repartidorId = (await query("INSERT INTO usuarios (nombre, correo, contrasena_hash, rol) VALUES (?, ?, ?, 'repartidor')",
      [unico('Repartidor'), correo, await hashear(CLAVE_TEMP)])).insertId;
    await iniciarServidor();
    tokenAdmin = (await login(process.env.TEST_ADMIN_CORREO, process.env.TEST_ADMIN_CONTRASENA, 'web')).token;
    rep = { id: repartidorId, token: (await login(correo, CLAVE_TEMP, 'movil')).token };

    // Rutas, tiendas (plazos distintos), unidades, categorias y productos.
    ids.r1 = await nuevaRuta(); ids.r2 = await nuevaRuta();
    ids.t1 = await nuevaTienda(ids.r1, 5); ids.t2 = await nuevaTienda(ids.r1, 0); ids.t3 = await nuevaTienda(ids.r2, 30);
    const abrev = MARCA.slice(-8);
    ids.uUd = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 0)', [unico('Unidad'), `${abrev}u`])).insertId;
    ids.uKg = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 1)', [unico('Unidad'), `${abrev}k`])).insertId;
    ids.cat = (await query('INSERT INTO categorias (nombre, controla_lotes) VALUES (?, 0)', [unico('Categoria')])).insertId;
    ids.catL = (await query('INSERT INTO categorias (nombre, controla_lotes) VALUES (?, 1)', [unico('Categoria')])).insertId;
    ids.p1 = await nuevoProducto(ids.cat, ids.uUd, { precio: 2.5, stock: 4, minimo: 5 });
    ids.p2 = await nuevoProducto(ids.cat, ids.uKg, { precio: 4, stock: 0, minimo: 2 });
    ids.p3 = await nuevoProducto(ids.catL, ids.uUd, { precio: 3, stock: 35, minimo: 5 });
    ids.p4 = await nuevoProducto(ids.cat, ids.uUd, { precio: 10, stock: 7, minimo: 1, estado: 'inactivo' });
    for (const [codigo, dias, cant] of [['A', 10, 10], ['B', 3, 5], ['C', -1, 20]]) {
      await query('INSERT INTO lotes (producto_id, codigo_lote, fecha_caducidad, cantidad_ingresada, cantidad_disponible) VALUES (?, ?, ?, ?, ?)',
        [ids.p3, `${MARCA}${codigo}`, dia(dias), cant, cant]);
    }

    // Asignaciones (una por ruta y dia).
    const aR1D = await nuevaAsignacion(ids.r1, D); const aR2D = await nuevaAsignacion(ids.r2, D);
    const aR1D1 = await nuevaAsignacion(ids.r1, dia(-9)); const aR1Dm1 = await nuevaAsignacion(ids.r1, dia(-11));
    const { p1, p2 } = ids; const { t1, t2, t3 } = ids;

    // Ventas (entregadas). Total esperado por pedido al final de cada linea.
    ids.A = await pedido(t1, { tipo: 'contado', entregado: ec(D, '12:00:00'), asig: aR1D, lineas: [[p1, 4, 2.5], [p2, 2.5, 4]] }); // 20.00
    ids.B = await pedido(t1, { tipo: 'credito', entregado: ec(D, '20:00:00'), asig: aR1D, lineas: [[p1, 2, 2.5]] }); // 5.00
    ids.C = await pedido(t3, { tipo: 'contado', entregado: ec(D, '09:00:00'), asig: aR2D, lineas: [[p1, 1, 2.5]] }); // 2.50
    ids.E = await pedido(t2, { tipo: 'credito', entregado: ec(D, '23:59:59'), asig: aR1D, lineas: [[p2, 3, 4]] }); // 12.00 (justo antes de medianoche)
    ids.F = await pedido(t2, { tipo: 'contado', entregado: ec(dia(-9), '00:00:00'), asig: aR1D1, lineas: [[p1, 6, 2.5]] }); // 15.00 (justo despues)
    ids.G = await pedido(t2, { tipo: 'contado', entregado: ec(D, '10:00:00'), asig: null, lineas: [[p2, 1.75, 4]] }); // 7.00 sin asignacion
    ids.I = await pedido(t1, { tipo: 'contado', entregado: ec(D, '00:00:00'), asig: aR1D, lineas: [[p1, 1, 2.5]] }); // 2.50 (primer segundo del dia)
    ids.J = await pedido(t1, { tipo: 'credito', entregado: ec(dia(-11), '23:59:59'), asig: aR1Dm1, lineas: [[p2, 0.75, 4]] }); // 3.00 (ultimo segundo del dia anterior)
    // No son venta: pendiente, despachado (credito, por entregar) y cancelado.
    ids.K = await pedido(t1, { tipo: 'contado', estado: 'pendiente', fecha: D, total: 100, lineas: [[p1, 40, 2.5]] });
    ids.L = await pedido(t1, { tipo: 'credito', estado: 'despachado', fecha: D, asig: aR1D, total: 200, lineas: [[p1, 80, 2.5]] });
    ids.M = await pedido(t1, { tipo: 'credito', estado: 'cancelado', fecha: D, total: 300, lineas: [[p1, 120, 2.5]] });
    // Deuda antigua de la tienda 3 (plazo 30): 10 vencido 10 dias, 20 vencido 20, 30 vencido 40 y 40 al dia.
    for (const [antiguedad, monto] of [[-40, 10], [-50, 20], [-70, 30], [-5, 40]]) {
      await pedido(t3, { tipo: 'credito', entregado: ec(dia(antiguedad), '12:00:00'), total: monto });
    }
    // Abonos de B: uno valido (2.00) y uno anulado (1.00, no cuenta).
    await query("INSERT INTO pagos (pedido_id, tipo, monto, metodo, fecha_pago, cobrado_por) VALUES (?, 'abono', 2, 'efectivo', ?, ?)", [ids.B, D, adminId]);
    await query(
      "INSERT INTO pagos (pedido_id, tipo, monto, metodo, fecha_pago, cobrado_por, estado, anulado_por, anulado_en, motivo_anulacion) VALUES (?, 'abono', 1, 'efectivo', ?, ?, 'anulado', ?, UTC_TIMESTAMP(), 'prueba')",
      [ids.B, D, adminId, adminId]);
  });

  after(async () => {
    try {
      const marca = `${MARCA}%`;
      const ped = '(SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?))';
      await query(`DELETE FROM pagos WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM pedido_estados WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM pedido_detalle WHERE pedido_id IN ${ped}`, [marca]);
      await query('DELETE FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?)', [marca]);
      await query('DELETE FROM asignaciones_ruta WHERE ruta_id IN (SELECT id FROM rutas WHERE nombre LIKE ?)', [marca]);
      await query('DELETE FROM clientes WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM rutas WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM lotes WHERE producto_id IN (SELECT id FROM productos WHERE nombre LIKE ?)', [marca]);
      await query('DELETE FROM productos WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM categorias WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM unidades_medida WHERE nombre LIKE ?', [marca]);
      if (repartidorId) {
        await query('DELETE FROM sesiones WHERE usuario_id = ?', [repartidorId]);
        await query('DELETE FROM usuarios WHERE id = ?', [repartidorId]);
      }
      await query('DELETE FROM sesiones WHERE usuario_id = ? AND creada_en >= FROM_UNIXTIME(?)', [adminId, Math.floor(inicio / 1000) - 5]);
    } finally {
      await pool.end();
      if (servidor) servidor.kill();
    }
  });

  test('RNF-01 / RNF-02: el repartidor recibe 403 ACCESO_DENEGADO y sin sesion 401 en todos los reportes', async () => {
    for (const ruta of REPORTES) {
      const r = await api('GET', ruta, { token: rep.token });
      assert.equal(r.estado, 403, ruta);
      assert.equal(r.json.codigo, 'ACCESO_DENEGADO', ruta);
      assert.equal((await api('GET', ruta, { token: null })).estado, 401, `${ruta} sin token`);
    }
  });

  test('filtros invalidos -> 400 VALIDACION con errores por campo (tambien en los PDF)', async () => {
    const casos = [
      ['/reportes/ventas', 'agrupar'], ['/reportes/ventas?agrupar=dia', 'agrupar'],
      [`/reportes/ventas?agrupar=tienda&desde=${dia(-1)}&hasta=${dia(-5)}`, 'desde'],
      [`/reportes/ventas?agrupar=tienda&hasta=${dia(1)}`, 'hasta'],
      [`/reportes/ventas?agrupar=tienda&desde=${dia(-400)}&hasta=${H}`, 'hasta'],
      ['/reportes/ventas?agrupar=tienda&desde=ayer', 'desde'], ['/reportes/ventas?agrupar=tienda&ruta_id=0', 'ruta_id'],
      ['/reportes/ventas?agrupar=ruta&categoria_id=1', 'categoria_id'],
      ['/reportes/mas-vendidos?limite=4', 'limite'], ['/reportes/mas-vendidos?limite=51', 'limite'], ['/reportes/mas-vendidos?criterio=peso', 'criterio'],
      ['/reportes/stock?estado=borrado', 'estado'], ['/reportes/stock?solo_bajo=si', 'solo_bajo'], ['/reportes/cuentas-por-cobrar?ruta_id=x', 'ruta_id'],
      ['/reportes/ventas/pdf?agrupar=mes', 'agrupar'], ['/reportes/mas-vendidos/pdf?limite=1', 'limite'],
    ];
    for (const [ruta, campo] of casos) {
      const r = await api('GET', ruta);
      assert.equal(r.estado, 400, ruta);
      assert.equal(r.json.codigo, 'VALIDACION', ruta);
      assert.ok(r.json.errores.some((e) => e.campo === campo), `${ruta}: ${JSON.stringify(r.json.errores)}`);
    }
  });

  test('CA-08 ventas por tienda: totales exactos, contado/credito y solo pedidos entregados (D7-1, D7-3)', async () => {
    const d = await ok(`/reportes/ventas?agrupar=tienda&desde=${D}&hasta=${D}&ruta_id=${ids.r1}`);
    assert.deepEqual(d.filtros, { desde: D, hasta: D, agrupar: 'tienda', ruta_id: ids.r1 });
    assert.deepEqual(d.items.map((x) => x.cliente_id), [ids.t1, ids.t2]); // total desc
    const [t1, t2] = d.items;
    assert.deepEqual([t1.pedidos, t1.total, t1.total_contado, t1.total_credito], [3, 27.5, 22.5, 5]); // A + B + I
    assert.deepEqual([t2.pedidos, t2.total, t2.total_contado, t2.total_credito], [1, 12, 0, 12]); // E (G no tiene ruta)
    assert.deepEqual(d.totales, { pedidos: 4, total: 39.5, total_contado: 22.5, total_credito: 17 });
    // Los pedidos pendiente, despachado y cancelado de la tienda 1 (600 en total) no cuentan.
  });

  test('CA-08 ventas por ruta (ruta de la asignacion, D7-2) incluye "Sin ruta" y no pierde pedidos', async () => {
    const r1 = await ok(`/reportes/ventas?agrupar=ruta&desde=${D}&hasta=${D}&ruta_id=${ids.r1}`);
    assert.equal(r1.items.length, 1);
    const x = r1.items[0];
    assert.deepEqual([x.ruta_id, x.tiendas, x.pedidos, x.total, x.total_contado, x.total_credito], [ids.r1, 2, 4, 39.5, 22.5, 17]);
    // La tienda 2 tambien tiene la venta G, sin asignacion: aparece como "Sin ruta" y el total de la tienda cuadra.
    const t2 = await ok(`/reportes/ventas?agrupar=ruta&desde=${D}&hasta=${D}&cliente_id=${ids.t2}`);
    assert.deepEqual(t2.items.map((i) => [i.ruta_id, i.ruta_nombre === 'Sin ruta', i.total]), [[ids.r1, false, 12], [null, true, 7]]);
    assert.equal(t2.totales.total, 19);
  });

  test('la ruta de la venta es la de su asignacion aunque la tienda cambie de ruta (D7-2)', async () => {
    await query('UPDATE clientes SET ruta_id = ? WHERE id = ?', [ids.r1, ids.t3]); // la tienda 3 (vendida por la ruta 2) se mueve
    const r2 = await ok(`/reportes/ventas?agrupar=ruta&desde=${D}&hasta=${D}&ruta_id=${ids.r2}`);
    assert.deepEqual(r2.items.map((i) => [i.ruta_id, i.tiendas, i.pedidos, i.total]), [[ids.r2, 1, 1, 2.5]]);
    const tienda = await ok(`/reportes/ventas?agrupar=tienda&desde=${D}&hasta=${D}&ruta_id=${ids.r2}`);
    assert.deepEqual(tienda.items.map((i) => [i.cliente_id, i.total, i.ruta_id]), [[ids.t3, 2.5, ids.r1]]); // ruta actual = r1
    const r1 = await ok(`/reportes/ventas?agrupar=ruta&desde=${D}&hasta=${D}&ruta_id=${ids.r1}`);
    assert.equal(r1.items[0].total, 39.5); // la venta no se mueve a la ruta 1
  });

  test('CA-08 ventas por producto: cantidades y montos de las lineas; el total coincide con el de tiendas', async () => {
    const d = await ok(`/reportes/ventas?agrupar=producto&desde=${D}&hasta=${D}&ruta_id=${ids.r1}`);
    assert.deepEqual(d.items.map((x) => [x.producto_id, x.cantidad, x.monto, x.pedidos, x.unidad_abreviatura.slice(-1)]),
      [[ids.p2, 5.5, 22, 2, 'k'], [ids.p1, 7, 17.5, 3, 'u']]); // p2: A 2.5 + E 3; p1: A 4 + B 2 + I 1
    assert.deepEqual(d.totales, { productos: 2, monto: 39.5 });
    const porCat = await ok(`/reportes/ventas?agrupar=producto&desde=${D}&hasta=${D}&ruta_id=${ids.r1}&categoria_id=${ids.catL}`);
    assert.deepEqual(porCat.items, []);
    const porCliente = await ok(`/reportes/ventas?agrupar=producto&desde=${D}&hasta=${D}&cliente_id=${ids.t1}`);
    assert.deepEqual(porCliente.items.map((x) => [x.producto_id, x.cantidad, x.monto]), [[ids.p1, 7, 17.5], [ids.p2, 2.5, 10]]);
  });

  test('bordes de medianoche en hora de Ecuador: 23:59:59 es del dia, 00:00:00 del dia siguiente', async () => {
    const consulta = async (desde, hasta) => (await ok(`/reportes/ventas?agrupar=tienda&desde=${desde}&hasta=${hasta}&ruta_id=${ids.r1}`)).totales;
    assert.deepEqual(await consulta(D, D), { pedidos: 4, total: 39.5, total_contado: 22.5, total_credito: 17 }); // A B E I (I a las 00:00:00 y E a las 23:59:59 entran)
    assert.deepEqual(await consulta(dia(-9), dia(-9)), { pedidos: 1, total: 15, total_contado: 15, total_credito: 0 }); // solo F
    assert.deepEqual(await consulta(dia(-11), dia(-11)), { pedidos: 1, total: 3, total_contado: 0, total_credito: 3 }); // solo J
    assert.deepEqual(await consulta(dia(-11), dia(-9)), { pedidos: 6, total: 57.5, total_contado: 37.5, total_credito: 20 }); // J + dia + F
  });

  test('precio congelado: cambiar el precio del producto no cambia las ventas pasadas', async () => {
    await query('UPDATE productos SET precio_venta = 99 WHERE id = ?', [ids.p1]);
    const d = await ok(`/reportes/ventas?agrupar=producto&desde=${D}&hasta=${D}&ruta_id=${ids.r1}`);
    assert.deepEqual(d.items.map((x) => [x.producto_id, x.monto]), [[ids.p2, 22], [ids.p1, 17.5]]);
  });

  test('CA-08 mas vendidos: por monto (D7-6) y por cantidad; limite 5 a 50', async () => {
    const mias = (d) => d.items.filter((x) => [ids.p1, ids.p2].includes(x.producto_id));
    const porMonto = await ok(`/reportes/mas-vendidos?desde=${D}&hasta=${D}&limite=50`);
    assert.deepEqual(porMonto.filtros, { desde: D, hasta: D, limite: 50, criterio: 'monto' });
    assert.deepEqual(mias(porMonto).map((x) => [x.producto_id, x.cantidad, x.monto, x.pedidos]), [[ids.p2, 7.25, 29, 3], [ids.p1, 8, 20, 4]]);
    const porCantidad = await ok(`/reportes/mas-vendidos?desde=${D}&hasta=${D}&limite=50&criterio=cantidad`);
    assert.deepEqual(mias(porCantidad).map((x) => x.producto_id), [ids.p1, ids.p2]);
    const topPorDefecto = await ok(`/reportes/mas-vendidos?desde=${D}&hasta=${D}`);
    assert.ok(topPorDefecto.items.length <= 10);
    assert.ok((await ok(`/reportes/mas-vendidos?desde=${D}&hasta=${D}&limite=5`)).items.length <= 5);
    for (let i = 1; i < porMonto.items.length; i++) assert.ok(porMonto.items[i - 1].monto >= porMonto.items[i].monto);
  });

  test('CA-08 stock: estado, valor a precio de venta y lote mas proximo (RF-46)', async () => {
    const q = `buscar=${encodeURIComponent(MARCA)}`;
    const d = await ok(`/reportes/stock?${q}`);
    assert.deepEqual(d.items.map((x) => [x.producto_id, x.estado_stock]), [[ids.p2, 'agotado'], [ids.p1, 'bajo'], [ids.p3, 'normal']]); // por holgura
    const por = (id) => d.items.find((x) => x.producto_id === id);
    assert.equal(por(ids.p1).valor_inventario, 396); // 4 x 99 (precio nuevo)
    assert.equal(por(ids.p2).valor_inventario, 0);
    assert.deepEqual([por(ids.p3).stock_actual, por(ids.p3).stock_vendible, por(ids.p3).stock_vencido, por(ids.p3).valor_inventario], [35, 15, 20, 45]);
    assert.deepEqual([por(ids.p3).proximo_vencimiento, por(ids.p3).dias_para_vencer], [dia(3), 3]);
    assert.equal(por(ids.p1).proximo_vencimiento, null);
    assert.deepEqual(d.totales, { productos: 3, agotados: 1, bajos: 1, valor_inventario: 441 });
    assert.deepEqual((await ok(`/reportes/stock?${q}&solo_bajo=true`)).items.map((x) => x.producto_id), [ids.p2, ids.p1]);
    const todos = await ok(`/reportes/stock?${q}&estado=todos`);
    assert.deepEqual([todos.totales.productos, todos.totales.valor_inventario], [4, 511]);
    assert.deepEqual((await ok(`/reportes/stock?${q}&estado=inactivo`)).items.map((x) => x.producto_id), [ids.p4]);
    assert.deepEqual((await ok(`/reportes/stock?${q}&categoria_id=${ids.catL}`)).items.map((x) => x.producto_id), [ids.p3]);
  });

  test('CA-08 cuentas por cobrar: saldo, vencimiento por plazo y antiguedad en tramos (D7-7 B)', async () => {
    const d = await ok(`/reportes/cuentas-por-cobrar?buscar=${encodeURIComponent(MARCA)}`);
    const tienda = (id) => d.items.find((x) => x.cliente_id === id);
    const t1 = tienda(ids.t1); const t2 = tienda(ids.t2); const t3 = tienda(ids.t3);
    // Tienda 1 (plazo 5): B (5 - abono 2, entregado en D) y J (3, entregado en D-1); L (200) esta despachado: por entregar.
    assert.deepEqual([t1.saldo_pendiente, t1.saldo_exigible, t1.saldo_por_entregar, t1.saldo_vencido, t1.dias_vencido_max, t1.plazo_credito_dias],
      [206, 6, 200, 6, 6, 5]);
    const pB = t1.pedidos.find((p) => p.pedido_id === ids.B);
    assert.deepEqual([pB.saldo, pB.fecha_entrega, pB.fecha_limite, pB.dias_vencido, pB.tramo], [3, D, dia(-5), 5, 'de_1_a_15']);
    assert.deepEqual(t1.pedidos.map((p) => p.pedido_id).sort(), [ids.B, ids.J].sort());
    // Tienda 2 sin plazo: nunca vence.
    assert.deepEqual([t2.saldo_pendiente, t2.saldo_vencido, t2.dias_vencido_max, t2.pedidos[0].fecha_limite, t2.antiguedad.sin_plazo], [12, 0, 0, null, 12]);
    // Tienda 3 (plazo 30): 10, 20 y 30 vencidos (10, 20 y 40 dias) y 40 al dia.
    assert.deepEqual([t3.saldo_pendiente, t3.saldo_vencido, t3.dias_vencido_max], [100, 60, 40]);
    assert.deepEqual(t3.antiguedad, { sin_plazo: 0, al_dia: 40, de_1_a_15: 10, de_16_a_30: 20, mas_de_30: 30 });
    assert.deepEqual(d.resumen, { tiendas: 3, total_por_cobrar: 318, total_exigible: 118, total_vencido: 66 });
    assert.deepEqual(d.antiguedad, { sin_plazo: 12, al_dia: 40, de_1_a_15: 16, de_16_a_30: 20, mas_de_30: 30 });
    // Misma formula que el Modulo 6: las tiendas coinciden con /cuentas-por-cobrar.
    const m6 = await ok(`/cuentas-por-cobrar?buscar=${encodeURIComponent(MARCA)}`);
    assert.deepEqual(m6.items.map((x) => [x.cliente_id, x.saldo_pendiente]).sort(), d.items.map((x) => [x.cliente_id, x.saldo_pendiente]).sort());
    assert.equal(m6.resumen.total_por_cobrar, d.resumen.total_por_cobrar);
    const porRuta = await ok(`/reportes/cuentas-por-cobrar?buscar=${encodeURIComponent(MARCA)}&ruta_id=${ids.r2}`);
    assert.deepEqual(porRuta.items, []); // la tienda 3 ya esta en la ruta 1
  });

  test('cuentas por cobrar por tienda (cliente_id) y plazo tomado de la tienda aunque solo deba por entregar', async () => {
    // Filtro cliente_id: solo esa tienda, con el resumen recalculado para ella (sin depender del nombre).
    const t3 = await ok(`/reportes/cuentas-por-cobrar?cliente_id=${ids.t3}`);
    assert.deepEqual(t3.items.map((x) => x.cliente_id), [ids.t3]);
    assert.deepEqual(t3.resumen, { tiendas: 1, total_por_cobrar: 100, total_exigible: 100, total_vencido: 60 });
    assert.deepEqual(t3.antiguedad, { sin_plazo: 0, al_dia: 40, de_1_a_15: 10, de_16_a_30: 20, mas_de_30: 30 });
    assert.equal(t3.items[0].plazo_credito_dias, 30);
    assert.equal(t3.filtros.cliente_id, ids.t3);
    // Tienda con plazo 20 que solo debe un pedido despachado (por entregar): el plazo sale de la tienda, no null.
    const t4 = await nuevaTienda(ids.r1, 20);
    await pedido(t4, { tipo: 'credito', estado: 'despachado', fecha: D, asig: null, total: 50, lineas: [[ids.p1, 20, 2.5]] });
    const d4 = await ok(`/reportes/cuentas-por-cobrar?cliente_id=${t4}`);
    assert.deepEqual(d4.items.map((x) => [x.cliente_id, x.saldo_por_entregar, x.saldo_exigible, x.plazo_credito_dias, x.pedidos.length]),
      [[t4, 50, 0, 20, 0]]);
    // Combinado con ruta_id: la tienda 3 ya no esta en la ruta 2 (la movio una prueba anterior), asi que no sale.
    assert.deepEqual((await ok(`/reportes/cuentas-por-cobrar?cliente_id=${ids.t3}&ruta_id=${ids.r2}`)).items, []);
    // cliente_id invalido -> 400 por campo; tambien en el PDF.
    for (const ruta of ['/reportes/cuentas-por-cobrar', '/reportes/cuentas-por-cobrar/pdf']) {
      const r = await api('GET', `${ruta}?cliente_id=0`);
      assert.equal(r.estado, 400, ruta);
      assert.deepEqual(r.json.errores.map((e) => e.campo), ['cliente_id']);
    }
  });

  test('plazo de credito en tiendas: crear, editar y ficha (0 a 90); nota de entrega con "Pagar hasta"', async () => {
    const cuerpo = { nombre: unico('Nueva'), contacto: 'Luis', telefono: '0987654321', direccion: 'Av. Principal 123', limite_credito: 50 };
    const sin = await api('POST', '/clientes', { cuerpo });
    assert.equal(sin.estado, 201, sin.buf.toString());
    assert.equal(sin.json.data.plazo_credito_dias, 0);
    const con = await api('POST', '/clientes', { cuerpo: { ...cuerpo, nombre: unico('Nueva'), plazo_credito_dias: 15 } });
    assert.equal(con.estado, 201); assert.equal(con.json.data.plazo_credito_dias, 15);
    const id = con.json.data.id;
    const mal = await api('PUT', `/clientes/${id}`, { cuerpo: { plazo_credito_dias: 91 } });
    assert.equal(mal.estado, 400); assert.equal(mal.json.errores[0].campo, 'plazo_credito_dias');
    assert.equal((await api('PUT', `/clientes/${id}`, { cuerpo: { plazo_credito_dias: -1 } })).estado, 400);
    assert.equal((await api('PUT', `/clientes/${id}`, { cuerpo: { plazo_credito_dias: 1.5 } })).estado, 400);
    const edit = await api('PUT', `/clientes/${id}`, { cuerpo: { plazo_credito_dias: 90 } });
    assert.equal(edit.estado, 200); assert.equal(edit.json.data.plazo_credito_dias, 90);
    assert.equal((await ok(`/clientes/${id}`)).plazo_credito_dias, 90);
    assert.equal((await api('PUT', `/clientes/${id}`, { cuerpo: { plazo_credito_dias: 0 } })).json.data.plazo_credito_dias, 0);

    // Nota del pedido L (credito, despachado para el dia D) de la tienda 1 (plazo 5): pagar hasta D + 5.
    const nota = await datosNota(ids.L);
    assert.equal(nota.pagar_hasta, dia(-5).split('-').reverse().join('/'));
    assert.equal((await api('GET', `/pedidos/${ids.L}/nota-entrega`)).estado, 200);
    // Pedido de contado despachado: sin "Pagar hasta".
    const asig = (await query('SELECT id FROM asignaciones_ruta WHERE ruta_id = ? AND fecha = ?', [ids.r1, D]))[0].id;
    const contado = await pedido(ids.t1, { tipo: 'contado', estado: 'despachado', fecha: D, asig, lineas: [[ids.p1, 1, 2.5]] });
    assert.ok(!('pagar_hasta' in await datosNota(contado)));
  });

  test('RF-49 PDF: cabeceras, nombre de archivo y contenido igual al JSON', async () => {
    const rutas = [
      [`/reportes/ventas/pdf?agrupar=tienda&desde=${D}&hasta=${D}&ruta_id=${ids.r1}`, `reporte-ventas-tienda-${D}_${D}.pdf`],
      [`/reportes/ventas/pdf?agrupar=producto&desde=${D}&hasta=${D}&ruta_id=${ids.r1}`, `reporte-ventas-producto-${D}_${D}.pdf`],
      [`/reportes/ventas/pdf?agrupar=ruta&desde=${D}&hasta=${D}`, `reporte-ventas-ruta-${D}_${D}.pdf`],
      [`/reportes/mas-vendidos/pdf?desde=${D}&hasta=${D}`, `reporte-mas-vendidos-${D}_${D}.pdf`],
      [`/reportes/stock/pdf?buscar=${encodeURIComponent(MARCA)}`, `reporte-stock-${H}.pdf`],
      [`/reportes/cuentas-por-cobrar/pdf?buscar=${encodeURIComponent(MARCA)}`, `reporte-cuentas-por-cobrar-${H}.pdf`],
    ];
    for (const [ruta, nombre] of rutas) {
      const r = await api('GET', ruta);
      assert.equal(r.estado, 200, `${ruta}: ${r.buf.toString().slice(0, 200)}`);
      assert.equal(r.cabeceras.get('content-type'), 'application/pdf', ruta);
      assert.equal(r.cabeceras.get('content-disposition'), `attachment; filename="${nombre}"`, ruta);
      assert.equal(r.cabeceras.get('cache-control'), 'no-store', ruta);
      assert.equal(r.buf.subarray(0, 4).toString('latin1'), '%PDF', ruta);
      assert.match(r.buf.subarray(-16).toString('latin1'), /%%EOF\s*$/, ruta);
    }
    // El texto del PDF sale de los mismos datos que el JSON (sin comprimir para poder leerlo).
    const espec = await reportes.especificacionPdf('ventas', { agrupar: 'tienda', desde: D, hasta: D, ruta_id: String(ids.r1) });
    const buf = await generarPdf({ ...espec, negocio: 'DistriGO', generadoPor: 'Prueba', generadoEn: '07/12/2026 10:00' }, { compress: false });
    const texto = [...buf.toString('latin1').matchAll(/\[([^\]]*)\]\s*TJ/g)]
      .map((m) => [...m[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join('')).join('\n');
    for (const s of ['Reporte de ventas por tienda', '$39,50', '$27,50', '$22,50', '$12,00', 'TOTAL', `Periodo: ${D.split('-').reverse().join('/')}`]) {
      assert.ok(texto.includes(s), `Falta "${s}" en el PDF`);
    }
  });

  test('RF-50 inicio: tarjetas coherentes con los reportes; una venta de hoy suma al total de hoy', async () => {
    const antes = await ok('/reportes/inicio');
    assert.deepEqual(Object.keys(antes), ['fecha', 'ventas_hoy', 'pedidos', 'stock_bajo', 'por_cobrar']);
    assert.equal(antes.fecha, H);
    assert.ok(antes.stock_bajo.cantidad >= 2 && antes.stock_bajo.criticos.length <= 5);
    const holguras = antes.stock_bajo.criticos.map((x) => x.stock_vendible - x.stock_minimo);
    assert.deepEqual([...holguras].sort((a, b) => a - b), holguras);
    assert.ok(antes.pedidos.pendientes >= 1 && antes.pedidos.despachados >= 1); // K y L
    const cxc = await ok('/reportes/cuentas-por-cobrar');
    assert.equal(antes.por_cobrar.total, cxc.resumen.total_por_cobrar);
    assert.equal(antes.por_cobrar.vencido, cxc.resumen.total_vencido);
    assert.equal(antes.por_cobrar.exigible, cxc.resumen.total_exigible);

    await pedido(ids.t1, { tipo: 'contado', entregado: new Date().toISOString().slice(0, 19).replace('T', ' '), total: 30 });
    const despues = await ok('/reportes/inicio');
    assert.equal(despues.ventas_hoy.pedidos, antes.ventas_hoy.pedidos + 1);
    assert.equal(Math.round((despues.ventas_hoy.total - antes.ventas_hoy.total) * 100), 3000);
  });
});
