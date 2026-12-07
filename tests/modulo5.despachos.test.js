'use strict';
// Pruebas del Modulo 5, B6: despacho de pedidos (servicio, concurrencia y endpoint POST /pedidos/:id/despachar).
// Servicio con el pool + servidor HTTP propio en el puerto 3113 (permisos y validacion del cuerpo).
// Requiere BD con scripts 00 a 05 y TEST_ADMIN_* / TEST_REPARTIDOR_* en .env. Datos con marca T<EJECUCION>, borrados al final.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');

const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });

const { pool, query } = require('../src/config/db');
const { hoyNegocio, sumarDias } = require('../src/utils/fechas');
const Pedido = require('../src/models/pedido.model');
const PedidoEstado = require('../src/models/pedidoEstado.model');
const Producto = require('../src/models/producto.model');
const pedidosSvc = require('../src/services/pedidos.service');
const inventario = require('../src/services/inventario.service');
const { despacharPedido } = require('../src/services/despachos.service');

const PUERTO = 3113;
const BASE = `http://127.0.0.1:${PUERTO}/api`;
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const procesos = [];
let inicio; let contador = 0;
let adminId; let repartidorId; let repartidor2Id; let tokenAdmin; let tokenRepartidor;
let unidadDec; let unidadEnt; let catSinLotes; let catLotes;
const unico = (e) => `${MARCA} ${e} ${++contador}`;
const hoy = () => hoyNegocio();

async function api(metodo, ruta, { token = tokenAdmin, cuerpo } = {}) {
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  let body;
  if (cuerpo !== undefined) { body = JSON.stringify(cuerpo); h['Content-Type'] = 'application/json'; }
  const r = await fetch(BASE + ruta, { method: metodo, headers: h, body });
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
  const r = await api('POST', '/auth/login', { token: null, cuerpo: { correo, contrasena, cliente } });
  assert.equal(r.estado, 200, r.texto);
  return r.json.data;
}

// ---------- datos ----------
const nuevaRuta = async (estado = 'activo') => (await query('INSERT INTO rutas (nombre, estado) VALUES (?, ?)', [unico('Ruta'), estado])).insertId;
const nuevaAsignacion = async (rutaId, fecha = hoy(), repId = repartidorId) => (await query(
  'INSERT INTO asignaciones_ruta (ruta_id, repartidor_id, fecha, creado_por) VALUES (?, ?, ?, ?)', [rutaId, repId, fecha, adminId])).insertId;
const nuevoCliente = async (rutaId = null, estado = 'activo') => (await query(
  'INSERT INTO clientes (nombre, contacto, telefono, direccion, ruta_id, estado) VALUES (?, ?, ?, ?, ?, ?)',
  [unico('Tienda'), 'Ana', '0991234567', 'Calle 1', rutaId, estado])).insertId;
async function nuevoProducto({ stock = 10, decimal = false, lotes = false, estado = 'activo' } = {}) {
  return (await query(
    'INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual, estado) VALUES (?, ?, ?, 5, ?, ?)',
    [unico('Producto'), lotes ? catLotes : catSinLotes, decimal ? unidadDec : unidadEnt, stock, estado])).insertId;
}
const nuevoLote = async (productoId, codigo, caducidad, cantidad) => (await query(
  'INSERT INTO lotes (producto_id, codigo_lote, fecha_caducidad, cantidad_ingresada, cantidad_disponible) VALUES (?, ?, ?, ?, ?)',
  [productoId, codigo, caducidad, cantidad, cantidad])).insertId;
/** Pedido pendiente por el modelo (permite comprometer mas que el stock). lineas: [{producto, cantidad}] */
async function nuevoPedido(clienteId, lineas) {
  const id = await Pedido.crear({
    cliente_id: clienteId, tipo_pago: 'contado', total: 5 * lineas.length, observacion: null, fecha_pedido: hoy(), creado_por: adminId,
  });
  for (const l of lineas) {
    await Pedido.insertarLinea({ pedido_id: id, producto_id: l.producto, cantidad: l.cantidad, precio_unitario: 5, subtotal: 5 });
  }
  await PedidoEstado.registrar({ pedidoId: id, anterior: null, nuevo: 'pendiente', usuarioId: adminId, motivo: null });
  return id;
}
/** Escenario completo: ruta activa + asignacion hoy + tienda con esa ruta. */
async function escenario({ fecha = hoy() } = {}) {
  const rutaId = await nuevaRuta();
  const asignacionId = await nuevaAsignacion(rutaId, fecha);
  const clienteId = await nuevoCliente(rutaId);
  return { rutaId, asignacionId, clienteId };
}

/** Foto del estado relevante para comprobar que "no cambio nada". */
async function foto(pedidoId, productoIds) {
  const prod = []; const lotes = []; let movs = 0;
  for (const p of productoIds) {
    prod.push((await query('SELECT stock_actual FROM productos WHERE id = ?', [p]))[0].stock_actual);
    lotes.push(await query('SELECT id, cantidad_disponible FROM lotes WHERE producto_id = ? ORDER BY id', [p]));
    movs += (await query('SELECT COUNT(*) AS n FROM movimientos_inventario WHERE producto_id = ?', [p]))[0].n;
  }
  const ped = (await query('SELECT estado, asignacion_id, despachado_en FROM pedidos WHERE id = ?', [pedidoId]))[0];
  const hist = (await query('SELECT COUNT(*) AS n FROM pedido_estados WHERE pedido_id = ?', [pedidoId]))[0].n;
  return JSON.stringify({ prod, lotes, movs, ped, hist });
}
const stockDe = async (p) => (await query('SELECT stock_actual FROM productos WHERE id = ?', [p]))[0].stock_actual;
const movsDe = (pedidoId) => query(
  "SELECT * FROM movimientos_inventario WHERE referencia_tipo = 'pedido' AND referencia_id = ? ORDER BY id", [pedidoId]);
const despacha = (id, datos = {}) => despacharPedido(adminId, id, datos);
async function rechazo(promesa, estado, codigo) {
  await assert.rejects(promesa, (e) => {
    assert.equal(e.estado, estado, `${e.codigo} ${e.message}`);
    assert.equal(e.codigo, codigo);
    return true;
  });
}
async function errorDe(promesa) {
  try { await promesa; } catch (e) { return e; }
  assert.fail('Se esperaba un error');
}

describe('Modulo 5 B6: despacho de pedidos', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO && process.env.TEST_REPARTIDOR_CORREO, 'Faltan TEST_ADMIN_* / TEST_REPARTIDOR_* en .env');
    inicio = Date.now();
    adminId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]))[0].id;
    repartidorId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_REPARTIDOR_CORREO]))[0].id;
    repartidor2Id = (await query(
      "INSERT INTO usuarios (nombre, correo, contrasena_hash, rol) VALUES (?, ?, 'x', 'repartidor')",
      [unico('Repartidor'), `${MARCA.toLowerCase()}@prueba.local`])).insertId;
    const abre = () => `u${crypto.randomBytes(3).toString('hex')}`;
    unidadDec = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 1)', [unico('UnidadD'), abre()])).insertId;
    unidadEnt = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 0)', [unico('UnidadE'), abre()])).insertId;
    catSinLotes = (await query('INSERT INTO categorias (nombre) VALUES (?)', [unico('CatSin')])).insertId;
    catLotes = (await query('INSERT INTO categorias (nombre, controla_lotes) VALUES (?, 1)', [unico('CatLotes')])).insertId;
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
      await query('DELETE FROM usuarios WHERE id = ?', [repartidor2Id]);
    } finally {
      await pool.end();
      for (const p of procesos) p.kill();
    }
  });

  test('P5-11 sin lotes, 2 lineas (una 1,5 L): stock exacto, comprometido, movimientos e historial', async () => {
    const { rutaId, asignacionId, clienteId } = await escenario();
    const pA = await nuevoProducto({ stock: 10.25, decimal: true });
    const pB = await nuevoProducto({ stock: 20 });
    const id = await nuevoPedido(clienteId, [{ producto: pA, cantidad: 1.5 }, { producto: pB, cantidad: 3 }]);
    const antA = await Producto.buscarPorId(pA); const antB = await Producto.buscarPorId(pB);
    assert.equal(antA.stock_comprometido, 1.5);
    assert.equal(antA.stock_disponible, 8.75);

    const d = await despacha(id);
    assert.equal(d.estado, 'despachado');
    assert.equal(await stockDe(pA), 8.75);
    assert.equal(await stockDe(pB), 17);
    const dA = await Producto.buscarPorId(pA); const dB = await Producto.buscarPorId(pB);
    assert.equal(dA.stock_comprometido, 0);
    assert.equal(dB.stock_comprometido, 0);
    assert.equal(dA.stock_disponible, antA.stock_disponible, 'el disponible no cambia');
    assert.equal(dB.stock_disponible, antB.stock_disponible, 'el disponible no cambia');

    const movs = await movsDe(id);
    assert.equal(movs.length, 2);
    for (const m of movs) {
      assert.equal(m.tipo, 'salida'); assert.equal(m.motivo, 'despacho');
      assert.equal(m.referencia_tipo, 'pedido'); assert.equal(m.referencia_id, id);
      assert.equal(m.usuario_id, adminId); assert.equal(m.lote_id, null);
    }
    const mA = movs.find((m) => m.producto_id === pA);
    assert.equal(mA.cantidad, -1.5); assert.equal(mA.stock_anterior, 10.25); assert.equal(mA.stock_resultante, 8.75);
    assert.equal(movs.find((m) => m.producto_id === pB).cantidad, -3);

    const h = d.historial[d.historial.length - 1];
    assert.equal(d.historial.length, 2);
    assert.equal(h.estado_anterior, 'pendiente'); assert.equal(h.estado_nuevo, 'despachado'); assert.equal(h.usuario_id, adminId);
    const ruta = (await query('SELECT nombre FROM rutas WHERE id = ?', [rutaId]))[0].nombre;
    const rep = (await query('SELECT nombre FROM usuarios WHERE id = ?', [repartidorId]))[0].nombre;
    const f = hoy();
    assert.equal(h.motivo, `Ruta ${ruta} · repartidor ${rep} · entrega ${f.slice(8)}/${f.slice(5, 7)}/${f.slice(0, 4)}`);
    assert.equal(d.despacho.asignacion_id, asignacionId);
  });

  test('P5-12 FEFO: L1 vence antes que L2, L0 vencido intacto, un movimiento por lote', async () => {
    const { clienteId } = await escenario();
    const p = await nuevoProducto({ stock: 0, lotes: true });
    const l0 = await nuevoLote(p, 'L0', sumarDias(hoy(), -3), 5);
    const l2 = await nuevoLote(p, 'L2', sumarDias(hoy(), 30), 10);
    const l1 = await nuevoLote(p, 'L1', sumarDias(hoy(), 5), 4);
    await query('UPDATE productos SET stock_actual = 19 WHERE id = ?', [p]);
    const id = await nuevoPedido(clienteId, [{ producto: p, cantidad: 6 }]);
    assert.equal((await Producto.buscarPorId(p)).stock_vendible, 14);

    await despacha(id);
    const cant = async (l) => (await query('SELECT cantidad_disponible FROM lotes WHERE id = ?', [l]))[0].cantidad_disponible;
    assert.equal(await cant(l1), 0);
    assert.equal(await cant(l2), 8);
    assert.equal(await cant(l0), 5);
    assert.equal(await stockDe(p), 13);
    const movs = await movsDe(id);
    assert.equal(movs.length, 2);
    assert.deepEqual(movs.map((m) => [m.lote_id, m.cantidad]), [[l1, -4], [l2, -2]]);
    assert.ok(!movs.some((m) => m.lote_id === l0));
    assert.equal(movs[0].stock_anterior, 19); assert.equal(movs[1].stock_resultante, 13);
  });

  test('P5-13 vendible menor que lo pedido en una de dos lineas: 409 con todas las faltantes y NADA cambia', async () => {
    const { clienteId } = await escenario();
    const pOk = await nuevoProducto({ stock: 50 });
    const pL = await nuevoProducto({ stock: 0, lotes: true });
    await nuevoLote(pL, 'V', sumarDias(hoy(), -1), 20); // vencido: no cuenta como vendible
    await nuevoLote(pL, 'B', sumarDias(hoy(), 10), 2);
    await query('UPDATE productos SET stock_actual = 22 WHERE id = ?', [pL]);
    const pF = await nuevoProducto({ stock: 1 });
    const id = await nuevoPedido(clienteId, [{ producto: pOk, cantidad: 4 }, { producto: pL, cantidad: 3 }, { producto: pF, cantidad: 2 }]);
    const antes = await foto(id, [pOk, pL, pF]);
    const e = await errorDe(despacha(id));
    assert.equal(e.estado, 409); assert.equal(e.codigo, 'STOCK_INSUFICIENTE');
    assert.equal(e.detalles.lineas.length, 2);
    const porId = Object.fromEntries(e.detalles.lineas.map((l) => [l.producto_id, l]));
    assert.equal(porId[pL].solicitado, 3); assert.equal(porId[pL].disponible, 2);
    assert.equal(porId[pF].solicitado, 2); assert.equal(porId[pF].disponible, 1);
    assert.ok(!porId[pOk]);
    assert.equal(await foto(id, [pOk, pL, pF]), antes);
  });

  test('atomicidad: fallo en la segunda salida, en registrarDespacho y en cambiarEstado dejan todo como antes', async () => {
    const { clienteId } = await escenario();
    const pA = await nuevoProducto({ stock: 10 });
    const pB = await nuevoProducto({ stock: 0, lotes: true });
    await nuevoLote(pB, 'X', sumarDias(hoy(), 4), 3);
    await nuevoLote(pB, 'Y', sumarDias(hoy(), 9), 3);
    await query('UPDATE productos SET stock_actual = 6 WHERE id = ?', [pB]);
    const id = await nuevoPedido(clienteId, [{ producto: pA, cantidad: 2 }, { producto: pB, cantidad: 4 }]);
    const antes = await foto(id, [pA, pB]);

    const origSalida = inventario.registrarSalida;
    const origDespacho = Pedido.registrarDespacho;
    const origCambiar = pedidosSvc.cambiarEstado;
    try {
      // 1) La segunda salida (producto B, que ya habria tocado un lote) falla a mitad de camino.
      let n = 0;
      inventario.registrarSalida = async (cx, datos) => {
        const r = await origSalida(cx, datos);
        if (++n === 2) throw new Error('fallo simulado tras la segunda salida');
        return r;
      };
      await assert.rejects(despacha(id), /fallo simulado tras la segunda salida/);
      assert.equal(n, 2);
      assert.equal(await foto(id, [pA, pB]), antes);
      inventario.registrarSalida = origSalida;

      // 2) Falla registrarDespacho despues de descontar todo.
      Pedido.registrarDespacho = async () => { throw new Error('fallo simulado en registrarDespacho'); };
      await assert.rejects(despacha(id), /fallo simulado en registrarDespacho/);
      assert.equal(await foto(id, [pA, pB]), antes);
      Pedido.registrarDespacho = origDespacho;

      // 3) Falla cambiarEstado despues de registrarDespacho (asignacion_id y despachado_en ya escritos).
      pedidosSvc.cambiarEstado = async () => { throw new Error('fallo simulado en cambiarEstado'); };
      await assert.rejects(despacha(id), /fallo simulado en cambiarEstado/);
      assert.equal(await foto(id, [pA, pB]), antes);
    } finally {
      inventario.registrarSalida = origSalida;
      Pedido.registrarDespacho = origDespacho;
      pedidosSvc.cambiarEstado = origCambiar;
    }
    // Restaurado todo, el mismo pedido se despacha bien.
    const d = await despacha(id);
    assert.equal(d.estado, 'despachado');
    assert.equal(await stockDe(pA), 8);
    assert.equal(await stockDe(pB), 2);
    assert.equal((await movsDe(id)).length, 3);
  });

  test('P5-14 cancelado/despachado/entregado: 409 PEDIDO_NO_DESPACHABLE con estado; inexistente 404', async () => {
    const { clienteId } = await escenario();
    const p = await nuevoProducto({ stock: 100 });
    for (const estado of ['cancelado', 'despachado', 'entregado']) {
      const id = await nuevoPedido(clienteId, [{ producto: p, cantidad: 1 }]);
      if (estado === 'cancelado') await pedidosSvc.cancelarPedido(adminId, id, 'prueba');
      else {
        await despacha(id);
        if (estado === 'entregado') {
          await query("UPDATE pedidos SET entregado_en = NOW() WHERE id = ?", [id]);
          await query("UPDATE pedidos SET estado = 'entregado' WHERE id = ?", [id]);
        }
      }
      const antes = await foto(id, [p]);
      const e = await errorDe(despacha(id));
      assert.equal(e.estado, 409); assert.equal(e.codigo, 'PEDIDO_NO_DESPACHABLE');
      assert.deepEqual(e.detalles, { estado });
      assert.equal(await foto(id, [p]), antes);
    }
    await rechazo(despacha(2147483000), 404, 'PEDIDO_NO_ENCONTRADO');
  });

  test('P5-15 ruta por defecto, tienda sin ruta (400), otra ruta con asignacion, ruta inexistente e inactiva', async () => {
    const p = await nuevoProducto({ stock: 100 });
    // Por defecto: la ruta de la tienda.
    const e1 = await escenario();
    const id1 = await nuevoPedido(e1.clienteId, [{ producto: p, cantidad: 1 }]);
    const d1 = await despacha(id1);
    assert.equal(d1.despacho.ruta_id, e1.rutaId);

    // Sin ruta en la tienda ni en el cuerpo.
    const sinRuta = await nuevoPedido(await nuevoCliente(null), [{ producto: p, cantidad: 1 }]);
    const antes = await foto(sinRuta, [p]);
    const e = await errorDe(despacha(sinRuta));
    assert.equal(e.estado, 400); assert.equal(e.codigo, 'VALIDACION');
    assert.deepEqual(e.errores, [{ campo: 'ruta_id', mensaje: 'La tienda no tiene ruta: indique una.' }]);
    assert.equal(await foto(sinRuta, [p]), antes);

    // ruta_id explicita distinta de la de la tienda.
    const otra = await nuevaRuta();
    await nuevaAsignacion(otra, hoy(), repartidor2Id);
    const d2 = await despacha(sinRuta, { ruta_id: otra });
    assert.equal(d2.despacho.ruta_id, otra);
    assert.equal(d2.despacho.repartidor_id, repartidor2Id);
    const id3 = await nuevoPedido(e1.clienteId, [{ producto: p, cantidad: 1 }]);
    assert.equal((await despacha(id3, { ruta_id: otra })).despacho.ruta_id, otra, 'el cuerpo manda sobre la ruta de la tienda');

    // Ruta inexistente e inactiva.
    const id4 = await nuevoPedido(e1.clienteId, [{ producto: p, cantidad: 1 }]);
    const a4 = await foto(id4, [p]);
    await rechazo(despacha(id4, { ruta_id: 2147483000 }), 404, 'RUTA_NO_ENCONTRADA');
    const inactiva = await nuevaRuta('inactivo');
    await nuevaAsignacion(inactiva);
    await rechazo(despacha(id4, { ruta_id: inactiva }), 409, 'RUTA_INACTIVA');
    assert.equal(await foto(id4, [p]), a4);
  });

  test('P5-16 ruta sin asignacion para la fecha: 409 RUTA_SIN_REPARTIDOR con detalles y sin cambios', async () => {
    const rutaId = await nuevaRuta();
    await nuevaAsignacion(rutaId, sumarDias(hoy(), 1)); // solo manana
    const cliente = await nuevoCliente(rutaId);
    const p = await nuevoProducto({ stock: 10 });
    const id = await nuevoPedido(cliente, [{ producto: p, cantidad: 2 }]);
    const antes = await foto(id, [p]);
    const e = await errorDe(despacha(id));
    assert.equal(e.estado, 409); assert.equal(e.codigo, 'RUTA_SIN_REPARTIDOR');
    assert.deepEqual(e.detalles, { ruta_id: rutaId, fecha: hoy() });
    assert.equal(await foto(id, [p]), antes);
    // Con fecha_entrega de manana si hay asignacion.
    const d = await despacha(id, { fecha_entrega: sumarDias(hoy(), 1) });
    assert.equal(d.despacho.fecha_entrega, sumarDias(hoy(), 1));
    assert.match(d.historial[1].motivo, new RegExp(`entrega ${sumarDias(hoy(), 1).slice(8)}/`));
  });

  test('P5-17 tienda inactiva 409 sin cambios; producto inactivo si se despacha', async () => {
    const { rutaId } = await escenario();
    const p = await nuevoProducto({ stock: 10 });
    const tienda = await nuevoCliente(rutaId);
    const id = await nuevoPedido(tienda, [{ producto: p, cantidad: 2 }]);
    await query("UPDATE clientes SET estado = 'inactivo' WHERE id = ?", [tienda]);
    const antes = await foto(id, [p]);
    await rechazo(despacha(id), 409, 'CLIENTE_INACTIVO');
    assert.equal(await foto(id, [p]), antes);

    const tienda2 = await nuevoCliente(rutaId);
    const pInactivo = await nuevoProducto({ stock: 10, estado: 'inactivo' });
    const id2 = await nuevoPedido(tienda2, [{ producto: pInactivo, cantidad: 3 }]);
    assert.equal((await despacha(id2)).estado, 'despachado');
    assert.equal(await stockDe(pInactivo), 7);
  });

  test('repartidor de la asignacion desactivado o que ya no es repartidor: 409 REPARTIDOR_INACTIVO', async () => {
    const rutaId = await nuevaRuta();
    await nuevaAsignacion(rutaId, hoy(), repartidor2Id);
    const p = await nuevoProducto({ stock: 10 });
    const id = await nuevoPedido(await nuevoCliente(rutaId), [{ producto: p, cantidad: 2 }]);
    const antes = await foto(id, [p]);
    await query("UPDATE usuarios SET estado = 'inactivo' WHERE id = ?", [repartidor2Id]);
    try {
      const e = await errorDe(despacha(id));
      assert.equal(e.estado, 409); assert.equal(e.codigo, 'REPARTIDOR_INACTIVO');
      assert.deepEqual(e.detalles, { repartidor_id: repartidor2Id });
      assert.equal(await foto(id, [p]), antes);
      await query("UPDATE usuarios SET estado = 'activo', rol = 'administrador' WHERE id = ?", [repartidor2Id]);
      await rechazo(despacha(id), 409, 'REPARTIDOR_INACTIVO');
      assert.equal(await foto(id, [p]), antes);
    } finally {
      await query("UPDATE usuarios SET estado = 'activo', rol = 'repartidor' WHERE id = ?", [repartidor2Id]);
    }
  });

  test('fecha_entrega por defecto = hoyNegocio() (Ecuador)', async () => {
    const { clienteId } = await escenario();
    const p = await nuevoProducto({ stock: 10 });
    const id = await nuevoPedido(clienteId, [{ producto: p, cantidad: 1 }]);
    const d = await despacha(id, {});
    assert.equal(d.despacho.fecha_entrega, hoyNegocio());
    const mov = (await movsDe(id))[0];
    assert.equal(mov.fecha_movimiento, hoyNegocio());
  });

  test('P5-18 dos despachos simultaneos del mismo pedido: 200 + 409, stock baja una vez, una fila de historial', async () => {
    for (let i = 0; i < 3; i++) {
      const { clienteId } = await escenario();
      const p = await nuevoProducto({ stock: 10 });
      const id = await nuevoPedido(clienteId, [{ producto: p, cantidad: 4 }]);
      const r = await Promise.allSettled([despacha(id), despacha(id)]);
      const ok = r.filter((x) => x.status === 'fulfilled');
      const ko = r.filter((x) => x.status === 'rejected');
      assert.equal(ok.length, 1, JSON.stringify(r.map((x) => x.reason && x.reason.codigo)));
      assert.equal(ko.length, 1);
      assert.equal(ko[0].reason.estado, 409); assert.equal(ko[0].reason.codigo, 'PEDIDO_NO_DESPACHABLE');
      assert.equal(ko[0].reason.detalles.estado, 'despachado');
      assert.equal(await stockDe(p), 6);
      assert.equal((await movsDe(id)).length, 1);
      assert.equal((await query("SELECT COUNT(*) AS n FROM pedido_estados WHERE pedido_id = ? AND estado_nuevo = 'despachado'", [id]))[0].n, 1);
    }
  });

  test('P5-19 pedidos A(6) y B(4) con stock 7 despachados a la vez: uno 200, otro 409, stock >= 0', async () => {
    for (let i = 0; i < 3; i++) {
      const { rutaId } = await escenario();
      const p = await nuevoProducto({ stock: 7 });
      const a = await nuevoPedido(await nuevoCliente(rutaId), [{ producto: p, cantidad: 6 }]);
      const b = await nuevoPedido(await nuevoCliente(rutaId), [{ producto: p, cantidad: 4 }]);
      const r = await Promise.allSettled([despacha(a), despacha(b)]);
      assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1, JSON.stringify(r.map((x) => x.reason && x.reason.codigo)));
      const ko = r.find((x) => x.status === 'rejected').reason;
      assert.equal(ko.estado, 409); assert.equal(ko.codigo, 'STOCK_INSUFICIENTE');
      const stock = await stockDe(p);
      assert.ok(stock >= 0);
      assert.ok(stock === 1 || stock === 3, `stock ${stock}`);
      const perdedor = r[0].status === 'rejected' ? a : b;
      assert.equal((await query('SELECT estado FROM pedidos WHERE id = ?', [perdedor]))[0].estado, 'pendiente');
      assert.equal((await movsDe(perdedor)).length, 0);
    }
  });

  test('P5-20 despacho y cancelacion simultaneos (x5): una sola operacion gana y el estado final es coherente', async () => {
    for (let i = 0; i < 5; i++) {
      const { clienteId } = await escenario();
      const p = await nuevoProducto({ stock: 10 });
      const id = await nuevoPedido(clienteId, [{ producto: p, cantidad: 3 }]);
      const r = await Promise.allSettled([despacha(id), pedidosSvc.cancelarPedido(adminId, id, 'simultaneo')]);
      assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1, JSON.stringify(r.map((x) => x.reason && x.reason.codigo)));
      const ko = r.find((x) => x.status === 'rejected').reason;
      assert.equal(ko.estado, 409);
      const fila = (await query('SELECT estado, asignacion_id, despachado_en FROM pedidos WHERE id = ?', [id]))[0];
      const movs = await movsDe(id);
      const hist = await query('SELECT estado_nuevo FROM pedido_estados WHERE pedido_id = ? ORDER BY id', [id]);
      assert.equal(hist.length, 2);
      if (fila.estado === 'despachado') {
        assert.equal(r[0].status, 'fulfilled');
        assert.equal(ko.codigo, 'PEDIDO_NO_CANCELABLE');
        assert.equal(await stockDe(p), 7); assert.equal(movs.length, 1);
        assert.notEqual(fila.asignacion_id, null); assert.notEqual(fila.despachado_en, null);
      } else {
        assert.equal(fila.estado, 'cancelado');
        assert.equal(ko.codigo, 'PEDIDO_NO_DESPACHABLE');
        assert.equal(await stockDe(p), 10); assert.equal(movs.length, 0);
        assert.equal(fila.asignacion_id, null); assert.equal(fila.despachado_en, null);
      }
      assert.equal(hist[1].estado_nuevo, fila.estado);
    }
  });

  test('P5-21 y HTTP: despacho por la API devuelve el detalle completo, despachable=false y nota_numero', async () => {
    const { rutaId, asignacionId, clienteId } = await escenario();
    const p = await nuevoProducto({ stock: 10 });
    const id = await nuevoPedido(clienteId, [{ producto: p, cantidad: 2 }]);
    const r = await api('POST', `/pedidos/${id}/despachar`, { cuerpo: {} });
    assert.equal(r.estado, 200, r.texto);
    const d = r.json.data;
    assert.equal(r.json.ok, true);
    assert.equal(d.estado, 'despachado'); assert.equal(d.despachable, false); assert.equal(d.cancelable, false);
    assert.equal(d.despacho.asignacion_id, asignacionId); assert.equal(d.despacho.ruta_id, rutaId);
    assert.equal(d.despacho.repartidor_id, repartidorId); assert.equal(d.despacho.fecha_entrega, hoy());
    assert.equal(d.despacho.nota_numero, `NE-${String(id).padStart(6, '0')}`);
    assert.ok(d.despacho.despachado_en); assert.equal(d.despacho.entregado_en, null);
    assert.equal(await stockDe(p), 8);
    // Segundo intento por la API.
    const r2 = await api('POST', `/pedidos/${id}/despachar`);
    assert.equal(r2.estado, 409); assert.equal(r2.json.codigo, 'PEDIDO_NO_DESPACHABLE'); assert.deepEqual(r2.json.detalles, { estado: 'despachado' });
    assert.equal(await stockDe(p), 8);
    // Sin cuerpo en absoluto es valido (otro pedido).
    const id2 = await nuevoPedido(clienteId, [{ producto: p, cantidad: 1 }]);
    assert.equal((await api('POST', `/pedidos/${id2}/despachar`)).estado, 200);
    assert.equal((await api('POST', '/pedidos/2147483000/despachar')).json.codigo, 'PEDIDO_NO_ENCONTRADO');
    assert.equal((await api('POST', '/pedidos/abc/despachar')).estado, 400);
  });

  test('permisos: repartidor 403 y sin token 401, sin cambios', async () => {
    const { clienteId } = await escenario();
    const p = await nuevoProducto({ stock: 10 });
    const id = await nuevoPedido(clienteId, [{ producto: p, cantidad: 2 }]);
    const antes = await foto(id, [p]);
    const r = await api('POST', `/pedidos/${id}/despachar`, { token: tokenRepartidor, cuerpo: {} });
    assert.equal(r.estado, 403, r.texto);
    const s = await api('POST', `/pedidos/${id}/despachar`, { token: null, cuerpo: {} });
    assert.equal(s.estado, 401, s.texto);
    assert.equal(s.json.codigo, 'TOKEN_AUSENTE');
    assert.equal(await foto(id, [p]), antes);
  });

  test('validacion del cuerpo: campo extra, fecha de ayer, hoy+31, ruta_id invalido -> 400 sin cambios', async () => {
    const { clienteId } = await escenario();
    const p = await nuevoProducto({ stock: 10 });
    const id = await nuevoPedido(clienteId, [{ producto: p, cantidad: 2 }]);
    const antes = await foto(id, [p]);
    const casos = [
      [{ extra: 1 }, 'extra'],
      [{ fecha_entrega: sumarDias(hoy(), -1) }, 'fecha_entrega'],
      [{ fecha_entrega: sumarDias(hoy(), 31) }, 'fecha_entrega'],
      [{ fecha_entrega: '2026-02-30' }, 'fecha_entrega'],
      [{ ruta_id: 0 }, 'ruta_id'],
      [{ ruta_id: 'a' }, 'ruta_id'],
    ];
    for (const [cuerpo, campo] of casos) {
      const r = await api('POST', `/pedidos/${id}/despachar`, { cuerpo });
      assert.equal(r.estado, 400, r.texto);
      assert.equal(r.json.codigo, 'VALIDACION');
      assert.ok(r.json.errores.some((e) => e.campo === campo), r.texto);
    }
    assert.equal(await foto(id, [p]), antes);
  });
});
