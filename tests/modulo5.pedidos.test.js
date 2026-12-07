'use strict';
// Pruebas del Modulo 5, B5: modelo de pedido (despacho, entrega, entregas del repartidor) y detalle con despacho.
// Sin servidor HTTP: usa el pool. Requiere BD con scripts 00 a 05 y TEST_ADMIN_* / TEST_REPARTIDOR_* en .env.
// Datos con marca T<EJECUCION>, borrados al final.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { pool, query, conTransaccion } = require('../src/config/db');
const { hoyNegocio, sumarDias } = require('../src/utils/fechas');
const Pedido = require('../src/models/pedido.model');
const { obtenerDetalle, cambiarEstado } = require('../src/services/pedidos.service');

// La marca lleva una etiqueta fija de esta suite: asi `before` puede borrar lo que haya dejado una ejecucion
// interrumpida (proceso cortado antes de `after`), sin tocar datos de otras suites ni datos reales.
const ETIQUETA = 'M5PED';
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}-${ETIQUETA}`;
const PATRON_SUITE = `T%-${ETIQUETA} %`;

/**
 * Borra todo lo creado por esta suite que coincida con `patron` (LIKE), en orden de FK. Cada paso se intenta aunque
 * falle uno anterior; al final lanza el primer error, para que la prueba lo muestre sin dejar el resto sin limpiar.
 */
async function limpiarDatos(patron) {
  const ped = '(SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?))';
  const pasos = [
    [`DELETE FROM pagos WHERE pedido_id IN ${ped}`, [patron]], // M6: FK RESTRICT de pagos.pedido_id
    [`DELETE FROM movimientos_inventario WHERE referencia_id IN ${ped}`, [patron]],
    [`DELETE FROM pedido_estados WHERE pedido_id IN ${ped}`, [patron]],
    [`DELETE FROM pedido_detalle WHERE pedido_id IN ${ped}`, [patron]],
    ['DELETE FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?)', [patron]],
    ['DELETE FROM asignaciones_ruta WHERE ruta_id IN (SELECT id FROM rutas WHERE nombre LIKE ?)', [patron]],
    ['DELETE FROM clientes WHERE nombre LIKE ?', [patron]],
    ['DELETE FROM rutas WHERE nombre LIKE ?', [patron]],
    ['DELETE FROM productos WHERE nombre LIKE ?', [patron]],
    ['DELETE FROM categorias WHERE nombre LIKE ?', [patron]],
    ['DELETE FROM unidades_medida WHERE nombre LIKE ?', [patron]],
  ];
  let primerError = null;
  for (const [sql, params] of pasos) {
    try { await query(sql, params); } catch (err) { primerError ??= err; }
  }
  if (primerError) throw primerError;
}
let contador = 0;
let adminId; let repartidorId; let unidadId; let categoriaId; let productoId;
const unico = (e) => `${MARCA} ${e} ${++contador}`;
const hoy = () => hoyNegocio();

async function nuevaRuta(nombre = unico('Ruta')) {
  return (await query('INSERT INTO rutas (nombre) VALUES (?)', [nombre])).insertId;
}
async function nuevoCliente(rutaId = null, nombre = unico('Tienda')) {
  return (await query(
    'INSERT INTO clientes (nombre, contacto, telefono, direccion, ruta_id) VALUES (?, ?, ?, ?, ?)',
    [nombre, 'Ana', '0991234567', 'Calle 1', rutaId])).insertId;
}
async function nuevaAsignacion(rutaId, fecha, repId = repartidorId) {
  return (await query('INSERT INTO asignaciones_ruta (ruta_id, repartidor_id, fecha, creado_por) VALUES (?, ?, ?, ?)',
    [rutaId, repId, fecha, adminId])).insertId;
}
async function nuevoPedido(clienteId, { estado = 'pendiente', asignacionId = null, total = 10 } = {}) {
  const id = await Pedido.crear({
    cliente_id: clienteId, tipo_pago: 'contado', total, observacion: null, fecha_pedido: hoy(), creado_por: adminId,
  });
  await Pedido.insertarLinea({ pedido_id: id, producto_id: productoId, cantidad: 2, precio_unitario: total / 2, subtotal: total });
  if (asignacionId !== null) await query('UPDATE pedidos SET asignacion_id = ?, despachado_en = NOW() WHERE id = ?', [asignacionId, id]);
  if (estado !== 'pendiente') await Pedido.actualizarEstado(id, 'pendiente', estado);
  if (estado === 'entregado') await query('UPDATE pedidos SET entregado_en = NOW() WHERE id = ?', [id]);
  return id;
}
/** Pedido con su asignacion (ruta nueva salvo que se indique, fecha, repartidor). */
async function pedidoEn(fecha, estado, { repId = repartidorId, clienteNombre, rutaId } = {}) {
  const ruta = rutaId ?? await nuevaRuta();
  const asig = await nuevaAsignacion(ruta, fecha, repId);
  const cliente = await nuevoCliente(null, clienteNombre);
  return nuevoPedido(cliente, { estado, asignacionId: asig });
}

describe('Modulo 5 B5: modelo y detalle de pedidos con despacho', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO && process.env.TEST_REPARTIDOR_CORREO, 'Faltan TEST_ADMIN_* / TEST_REPARTIDOR_* en .env');
    // Restos de una ejecucion anterior de ESTA suite que se corto antes de `after`.
    await limpiarDatos(PATRON_SUITE);
    adminId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]))[0].id;
    repartidorId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_REPARTIDOR_CORREO]))[0].id;
    unidadId = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 1)',
      [unico('Unidad'), `u${crypto.randomBytes(3).toString('hex')}`])).insertId;
    categoriaId = (await query('INSERT INTO categorias (nombre) VALUES (?)', [unico('Categoria')])).insertId;
    productoId = (await query('INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta) VALUES (?, ?, ?, 5)',
      [unico('Producto'), categoriaId, unidadId])).insertId;
  });

  // node:test ejecuta `after` aunque fallen las pruebas; si el proceso se corta antes, lo limpia el `before` siguiente.
  after(async () => {
    try {
      await limpiarDatos(`${MARCA}%`);
    } finally {
      await pool.end();
    }
  });

  test('notaNumero y formatearNumero', () => {
    assert.equal(Pedido.notaNumero(42), 'NE-000042');
    assert.equal(Pedido.notaNumero(1234567), 'NE-1234567');
    assert.equal(Pedido.formatearNumero(42), 'PED-000042');
  });

  test('detalle de un pedido pendiente: despachable, sin despacho, ruta de la tienda', async () => {
    const rutaId = await nuevaRuta();
    const id = await nuevoPedido(await nuevoCliente(rutaId));
    const d = await obtenerDetalle(id);
    assert.equal(d.despachable, true);
    assert.equal(d.despacho, null);
    assert.equal(d.ruta_tienda.id, rutaId);
    assert.ok(d.ruta_tienda.nombre.startsWith(MARCA));
    assert.equal(d.cancelable, true);

    const sinRuta = await obtenerDetalle(await nuevoPedido(await nuevoCliente(null)));
    assert.equal(sinRuta.ruta_tienda, null);
    assert.equal(sinRuta.despacho, null);
  });

  test('detalle tras el despacho: bloque despacho completo y NE-xxxxxx', async () => {
    const rutaTienda = await nuevaRuta();
    const rutaEntrega = await nuevaRuta();
    const asig = await nuevaAsignacion(rutaEntrega, sumarDias(hoy(), 1));
    const id = await nuevoPedido(await nuevoCliente(rutaTienda));
    await conTransaccion(async (cx) => {
      assert.equal(await Pedido.registrarDespacho(id, asig, cx), 1);
      await cambiarEstado(cx, id, 'despachado', { usuarioId: adminId, motivo: 'prueba' });
    });
    const d = await obtenerDetalle(id);
    assert.equal(d.estado, 'despachado');
    assert.equal(d.despachable, false);
    assert.equal(d.ruta_tienda.id, rutaTienda);
    assert.equal(d.despacho.asignacion_id, asig);
    assert.equal(d.despacho.ruta_id, rutaEntrega);
    assert.ok(d.despacho.ruta_nombre.startsWith(MARCA));
    assert.equal(d.despacho.repartidor_id, repartidorId);
    assert.equal(typeof d.despacho.repartidor_nombre, 'string');
    assert.equal(d.despacho.fecha_entrega, sumarDias(hoy(), 1));
    assert.ok(d.despacho.despachado_en instanceof Date);
    assert.equal(d.despacho.entregado_en, null);
    assert.equal(d.despacho.nota_numero, `NE-${String(id).padStart(6, '0')}`);
    assert.match(d.despacho.nota_numero, /^NE-\d{6,}$/);

    // despachado_en se guarda en UTC (la sesion fija time_zone '+00:00'): cercano al instante actual.
    assert.ok(Math.abs(Date.now() - d.despacho.despachado_en.getTime()) < 60000);

    assert.equal(await Pedido.registrarEntrega(id, repartidorId), 1);
    assert.ok((await obtenerDetalle(id)).despacho.entregado_en instanceof Date);
  });

  test('registrarDespacho sobre no pendiente -> 0 filas y sin cambios', async () => {
    const asig = await nuevaAsignacion(await nuevaRuta(), hoy());
    const otra = await nuevaAsignacion(await nuevaRuta(), hoy());
    for (const estado of ['despachado', 'entregado', 'cancelado']) {
      const id = await nuevoPedido(await nuevoCliente(), { estado, asignacionId: asig });
      assert.equal(await Pedido.registrarDespacho(id, otra), 0, estado);
      assert.equal((await Pedido.bloquearConAsignacion(id)).asignacion_id, asig, estado);
    }
  });

  test('registrarEntrega sobre no despachado -> 0 filas', async () => {
    for (const estado of ['pendiente', 'entregado', 'cancelado']) {
      const id = await nuevoPedido(await nuevoCliente(), { estado });
      assert.equal(await Pedido.registrarEntrega(id, repartidorId), 0, estado);
    }
    const id = await nuevoPedido(await nuevoCliente(), { estado: 'entregado' });
    const antes = (await query('SELECT entregado_en FROM pedidos WHERE id = ?', [id]))[0].entregado_en;
    assert.equal(await Pedido.registrarEntrega(id, repartidorId), 0);
    assert.deepEqual((await query('SELECT entregado_en FROM pedidos WHERE id = ?', [id]))[0].entregado_en, antes);
  });

  test('bloquearConAsignacion devuelve los campos (con y sin asignacion) o null', async () => {
    const asig = await nuevaAsignacion(await nuevaRuta(), hoy());
    const conAsig = await nuevoPedido(await nuevoCliente(), { estado: 'despachado', asignacionId: asig });
    const sin = await nuevoPedido(await nuevoCliente());
    await conTransaccion(async (cx) => {
      const a = await Pedido.bloquearConAsignacion(conAsig, cx);
      assert.deepEqual(Object.keys(a).sort(), ['asignacion_id', 'cliente_id', 'estado', 'fecha_entrega', 'id', 'repartidor_id']);
      assert.equal(a.id, conAsig);
      assert.equal(a.estado, 'despachado');
      assert.equal(a.asignacion_id, asig);
      assert.equal(a.repartidor_id, repartidorId);
      assert.equal(a.fecha_entrega, hoy());
      const s = await Pedido.bloquearConAsignacion(sin, cx);
      assert.equal(s.estado, 'pendiente');
      assert.equal(s.asignacion_id, null);
      assert.equal(s.repartidor_id, null);
      assert.equal(s.fecha_entrega, null);
      assert.equal(await Pedido.bloquearConAsignacion(999999999, cx), null);
    });
  });

  test('entregasDeRepartidor (D6): inclusion, exclusion y orden', async () => {
    const ayer = sumarDias(hoy(), -1);
    const manana = sumarDias(hoy(), 1);
    const rutaA = await nuevaRuta(`${MARCA} Ruta A`);
    const rutaB = await nuevaRuta(`${MARCA} Ruta B`);
    const atrasado = await pedidoEn(ayer, 'despachado', { clienteNombre: `${MARCA} Z atrasado` });
    const hoyB = await pedidoEn(hoy(), 'despachado', { clienteNombre: `${MARCA} A hoy en B`, rutaId: rutaB });
    const hoyA = await pedidoEn(hoy(), 'despachado', { clienteNombre: `${MARCA} Z hoy en A`, rutaId: rutaA });
    const hoyEntregado = await pedidoEn(hoy(), 'entregado', { clienteNombre: `${MARCA} 0 entregado` });
    // Excluidos.
    const ayerEntregado = await pedidoEn(ayer, 'entregado');
    const futuro = await pedidoEn(manana, 'despachado');
    const futuroEntregado = await pedidoEn(manana, 'entregado');
    const pendiente = await pedidoEn(hoy(), 'pendiente');
    const cancelado = await pedidoEn(hoy(), 'cancelado');
    const ajeno = await pedidoEn(hoy(), 'despachado', { repId: adminId });

    // Otras pruebas del archivo dejan pedidos de hoy del mismo repartidor: se acota a los de esta prueba.
    const propios = new Set([atrasado, hoyB, hoyA, hoyEntregado, ayerEntregado, futuro, futuroEntregado, pendiente, cancelado, ajeno]);
    const filas = (await Pedido.entregasDeRepartidor(repartidorId, hoy())).filter((f) => propios.has(f.pedido_id));
    const ids = filas.map((f) => f.pedido_id);
    for (const x of [ayerEntregado, futuro, futuroEntregado, pendiente, cancelado, ajeno]) assert.ok(!ids.includes(x), `no debe incluir ${x}`);
    // Despachados primero (atrasado arriba), luego por ruta (A antes que B) y tienda; entregados al final.
    assert.deepEqual(ids, [atrasado, hoyA, hoyB, hoyEntregado]);

    const [f0, f1, , f3] = filas;
    assert.equal(f0.atrasada, true);
    assert.equal(f0.fecha_entrega, ayer);
    assert.equal(f1.atrasada, false);
    assert.equal(f1.estado, 'despachado');
    assert.equal(f3.estado, 'entregado');
    assert.ok(f3.entregado_en instanceof Date);
    assert.deepEqual(Object.keys(f1), ['pedido_id', 'numero', 'nota_numero', 'cliente_nombre', 'contacto', 'telefono',
      'direccion', 'ruta_nombre', 'fecha_entrega', 'atrasada', 'estado', 'tipo_pago', 'total', 'total_lineas', 'entregado_en']);
    assert.equal(f1.numero, Pedido.formatearNumero(f1.pedido_id));
    assert.equal(f1.nota_numero, Pedido.notaNumero(f1.pedido_id));
    assert.equal(f1.contacto, 'Ana');
    assert.equal(f1.direccion, 'Calle 1');
    assert.equal(f1.total, 10);
    assert.equal(f1.total_lineas, 1);
    assert.equal(f1.entregado_en, null);

    // Otro repartidor solo ve lo suyo.
    const deOtro = (await Pedido.entregasDeRepartidor(adminId, hoy())).filter((f) => propios.has(f.pedido_id));
    assert.deepEqual(deOtro.map((f) => f.pedido_id), [ajeno]);
  });
});
