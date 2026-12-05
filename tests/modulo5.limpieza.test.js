'use strict';
// Pruebas del Modulo 5, B11: limpieza E2E con despachos (P5-34) y rendimiento (P5-33, RNF-08).
// Servidor HTTP propio en el puerto 3116. Requiere BD con scripts 00 a 05 y TEST_ADMIN_* / TEST_REPARTIDOR_* en .env.
// Datos "E2E T<EJECUCION> ..." (los borra limpiar()) y datos reales con marca T<EJECUCION>, borrados al final.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');

const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });

const { pool, query } = require('../src/config/db');
const { hoyNegocio } = require('../src/utils/fechas');
const Pedido = require('../src/models/pedido.model');
const PedidoEstado = require('../src/models/pedidoEstado.model');
const inventario = require('../src/services/inventario.service');
const { despacharPedido } = require('../src/services/despachos.service');
const { limpiar } = require('../scripts/limpiar-datos-e2e');

const PUERTO = 3116;
const BASE = `http://127.0.0.1:${PUERTO}/api`;
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const E2E = `E2E ${MARCA}`;
const procesos = [];
let inicio; let contador = 0;
let adminId; let repartidorId; let tokenAdmin; let tokenRepartidor; let catId; let unidadId;
const unico = (prefijo, e) => `${prefijo} ${e} ${++contador}`;
const hoy = () => hoyNegocio();

async function api(metodo, ruta, token) {
  const r = await fetch(BASE + ruta, { method: metodo, headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const texto = await r.text();
  let json = null;
  try { json = JSON.parse(texto); } catch { /* sin JSON */ }
  return { estado: r.status, json, texto };
}

async function iniciarServidor() {
  const hijo = spawn(process.execPath, ['src/server.js'], {
    cwd: RAIZ, env: { ...process.env, PUERTO: String(PUERTO), HOST: '127.0.0.1', LOGIN_MAX_INTENTOS: '1000' }, stdio: 'ignore',
  });
  procesos.push(hijo);
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/salud`)).status === 200) return; } catch { /* aun no arranca */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`El servidor de pruebas no arranco en el puerto ${PUERTO}`);
}

async function login(correo, contrasena, cliente) {
  const r = await fetch(`${BASE}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ correo, contrasena, cliente }),
  });
  assert.equal(r.status, 200);
  return (await r.json()).data.token;
}

const nuevaRuta = async (nombre) => (await query('INSERT INTO rutas (nombre, estado) VALUES (?, ?)', [nombre, 'activo'])).insertId;
const nuevaAsignacion = async (rutaId) => (await query(
  'INSERT INTO asignaciones_ruta (ruta_id, repartidor_id, fecha, creado_por) VALUES (?, ?, ?, ?)', [rutaId, repartidorId, hoy(), adminId])).insertId;
const nuevoCliente = async (nombre, rutaId) => (await query(
  'INSERT INTO clientes (nombre, contacto, telefono, direccion, ruta_id, estado) VALUES (?, ?, ?, ?, ?, ?)',
  [nombre, 'Ana', '0991234567', 'Calle 1', rutaId, 'activo'])).insertId;
async function nuevoProducto(nombre, stock) {
  const id = (await query(
    'INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual, estado) VALUES (?, ?, ?, 5, 0, ?)',
    [nombre, catId, unidadId, 'activo'])).insertId;
  await inventario.registrarEntrada(adminId, { producto_id: id, cantidad: stock, fecha: hoy() });
  return id;
}
async function nuevoPedido(clienteId, productoId, cantidad) {
  const id = await Pedido.crear({
    cliente_id: clienteId, tipo_pago: 'contado', total: 5, observacion: null, fecha_pedido: hoy(), creado_por: adminId,
  });
  await Pedido.insertarLinea({ pedido_id: id, producto_id: productoId, cantidad, precio_unitario: 5, subtotal: 5 });
  await PedidoEstado.registrar({ pedidoId: id, anterior: null, nuevo: 'pendiente', usuarioId: adminId, motivo: null });
  return id;
}
const cuenta = async (sql, params) => (await query(sql, params))[0].n;

describe('Modulo 5 B11: limpieza E2E con despachos y rendimiento', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO && process.env.TEST_REPARTIDOR_CORREO, 'Faltan TEST_ADMIN_* / TEST_REPARTIDOR_* en .env');
    inicio = Date.now();
    adminId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]))[0].id;
    repartidorId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_REPARTIDOR_CORREO]))[0].id;
    unidadId = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 0)',
      [unico(MARCA, 'Unidad'), `u${crypto.randomBytes(3).toString('hex')}`])).insertId;
    catId = (await query('INSERT INTO categorias (nombre) VALUES (?)', [unico(MARCA, 'Cat')])).insertId;
    await iniciarServidor();
    tokenAdmin = await login(process.env.TEST_ADMIN_CORREO, process.env.TEST_ADMIN_CONTRASENA, 'web');
    tokenRepartidor = await login(process.env.TEST_REPARTIDOR_CORREO, process.env.TEST_REPARTIDOR_CONTRASENA, 'movil');
  });

  after(async () => {
    try {
      const marca = `%${MARCA}%`;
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

  test('P5-33 GET /repartidor/ruta-hoy y GET /asignaciones responden en menos de 3 s (RNF-08)', async () => {
    const casos = [['/repartidor/ruta-hoy', tokenRepartidor], [`/asignaciones?fecha=${hoy()}`, tokenAdmin], ['/asignaciones', tokenAdmin]];
    for (const [ruta, token] of casos) {
      const t0 = Date.now();
      const r = await api('GET', ruta, token);
      const ms = Date.now() - t0;
      assert.equal(r.estado, 200, r.texto);
      assert.ok(ms < 3000, `${ruta} tardo ${ms} ms`);
    }
  });

  test('P5-34 limpiar() con pedidos despachados: sin errores de FK, borra lo E2E y respeta lo real', async () => {
    // Datos E2E: ruta, tienda, producto con entrada, asignacion de hoy, pedido despachado y otro pendiente (los estados son pendiente, despachado, entregado, cancelado).
    const rutaE = await nuevaRuta(unico(E2E, 'Ruta'));
    const asigE = await nuevaAsignacion(rutaE);
    const tiendaE = await nuevoCliente(unico(E2E, 'Tienda'), rutaE);
    const prodE = await nuevoProducto(unico(E2E, 'Producto'), 20);
    const despE = await nuevoPedido(tiendaE, prodE, 3);
    const confE = await nuevoPedido(tiendaE, prodE, 2);
    await despacharPedido(adminId, despE, {});
    assert.ok(await cuenta('SELECT COUNT(*) AS n FROM movimientos_inventario WHERE referencia_id = ?', [despE]) >= 1);

    // Tienda E2E con un producto real: sus movimientos de salida tambien se borran (el stock real no se restaura).
    const prodR = await nuevoProducto(unico(MARCA, 'ProductoReal'), 30);
    const mixto = await nuevoPedido(tiendaE, prodR, 4);
    await despacharPedido(adminId, mixto, {});

    // Datos reales: ruta, asignacion, tienda con marca T..., producto normal y pedido despachado.
    const rutaR = await nuevaRuta(unico(MARCA, 'RutaReal'));
    const asigR = await nuevaAsignacion(rutaR);
    const tiendaR = await nuevoCliente(unico(MARCA, 'TiendaReal'), rutaR);
    const prodN = await nuevoProducto(unico(MARCA, 'ProductoNormal'), 10);
    const pedR = await nuevoPedido(tiendaR, prodN, 5);
    await despacharPedido(adminId, pedR, {});
    const stockRealAntes = (await query('SELECT stock_actual FROM productos WHERE id = ?', [prodN]))[0].stock_actual;

    const conteos = await limpiar();
    assert.ok(conteos.movimientos_de_pedidos >= 2, JSON.stringify(conteos));
    assert.ok(conteos.asignaciones_ruta >= 1, JSON.stringify(conteos));
    assert.ok(conteos.pedidos >= 3, JSON.stringify(conteos));

    // Nada E2E de esta ejecucion.
    const like = `${E2E}%`;
    const tres = [despE, confE, mixto];
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM pedidos WHERE id IN (?, ?, ?)', tres), 0);
    assert.equal(await cuenta("SELECT COUNT(*) AS n FROM movimientos_inventario WHERE referencia_tipo = 'pedido' AND referencia_id IN (?, ?, ?)", tres), 0);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM movimientos_inventario WHERE producto_id = ?', [prodE]), 0);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM pedido_estados WHERE pedido_id IN (?, ?, ?)', tres), 0);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM asignaciones_ruta WHERE id = ?', [asigE]), 0);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM rutas WHERE nombre LIKE ?', [like]), 0);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM clientes WHERE nombre LIKE ?', [like]), 0);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM productos WHERE nombre LIKE ?', [like]), 0);

    // Lo real sigue intacto.
    assert.equal((await query('SELECT estado FROM pedidos WHERE id = ?', [pedR]))[0].estado, 'despachado');
    assert.equal(await cuenta("SELECT COUNT(*) AS n FROM movimientos_inventario WHERE referencia_tipo = 'pedido' AND referencia_id = ?", [pedR]), 1);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM movimientos_inventario WHERE producto_id = ?', [prodN]), 2);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM asignaciones_ruta WHERE id = ?', [asigR]), 1);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM rutas WHERE id = ?', [rutaR]), 1);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM clientes WHERE id = ?', [tiendaR]), 1);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM pedido_estados WHERE pedido_id = ?', [pedR]), 2);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM pedido_detalle WHERE pedido_id = ?', [pedR]), 1);
    assert.equal((await query('SELECT stock_actual FROM productos WHERE id = ?', [prodN]))[0].stock_actual, stockRealAntes);
    // Limitacion documentada: el producto real del pedido E2E conserva el stock ya descontado (30 - 4).
    assert.equal((await query('SELECT stock_actual FROM productos WHERE id = ?', [prodR]))[0].stock_actual, 26);
  });

  test('P5-34b limpiar() con un pedido REAL en una asignacion de ruta E2E: falla, revierte todo y no borra nada', async () => {
    const rutaE = await nuevaRuta(unico(E2E, 'RutaMixta'));
    const asigE = await nuevaAsignacion(rutaE);
    const tiendaE = await nuevoCliente(unico(E2E, 'TiendaMixta'), rutaE);
    const prodE = await nuevoProducto(unico(E2E, 'ProductoMixto'), 20);
    const pedE = await nuevoPedido(tiendaE, prodE, 2);
    await despacharPedido(adminId, pedE, {});
    // Pedido real (tienda y producto sin prefijo E2E) despachado a la asignacion de la ruta E2E.
    const tiendaR = await nuevoCliente(unico(MARCA, 'TiendaRealMixta'), null);
    const prodR = await nuevoProducto(unico(MARCA, 'ProductoRealMixto'), 10);
    const pedR = await nuevoPedido(tiendaR, prodR, 3);
    await despacharPedido(adminId, pedR, { ruta_id: rutaE });
    assert.equal((await query('SELECT asignacion_id FROM pedidos WHERE id = ?', [pedR]))[0].asignacion_id, asigE);

    await assert.rejects(() => limpiar(), (err) => {
      assert.equal(err.code, 'PEDIDOS_REALES_EN_RUTA_E2E');
      assert.match(err.message, /1 pedido\(s\) real\(es\)/);
      return true;
    });
    // Rollback total: sigue todo lo E2E de este escenario y lo real.
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM pedidos WHERE id IN (?, ?)', [pedE, pedR]), 2);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM asignaciones_ruta WHERE id = ?', [asigE]), 1);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM rutas WHERE id = ?', [rutaE]), 1);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM clientes WHERE id = ?', [tiendaE]), 1);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM productos WHERE id = ?', [prodE]), 1);
    assert.equal(await cuenta("SELECT COUNT(*) AS n FROM movimientos_inventario WHERE referencia_tipo = 'pedido' AND referencia_id = ?", [pedE]), 1);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM pedido_estados WHERE pedido_id = ?', [pedE]), 2);
    assert.equal((await query('SELECT asignacion_id FROM pedidos WHERE id = ?', [pedR]))[0].asignacion_id, asigE);

    // Limpieza del escenario: se suelta el pedido real a mano y ahora limpiar() si pasa.
    await query('UPDATE pedidos SET asignacion_id = NULL WHERE id = ?', [pedR]);
    const conteos = await limpiar();
    assert.ok(conteos.asignaciones_ruta >= 1, JSON.stringify(conteos));
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM pedidos WHERE id = ?', [pedE]), 0);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM asignaciones_ruta WHERE id = ?', [asigE]), 0);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM rutas WHERE id = ?', [rutaE]), 0);
    assert.equal(await cuenta('SELECT COUNT(*) AS n FROM pedidos WHERE id = ?', [pedR]), 1);
  });
});
