'use strict';
// Pruebas del Modulo 6 (B4): saldo real = credito vigente - pagos validos (RF-41), credito liberado para RB-02 y
// orden de bloqueos entre crear un pedido y registrar un abono (sin bloqueos cruzados). Sin servidor HTTP.
// Las pruebas de concurrencia necesitan dos conexiones que vean los mismos datos, asi que los datos se confirman:
// todos llevan la marca T<EJECUCION> y se borran al final (pagos primero, por la FK RESTRICT), como en las demas suites.
// El abono se simula con el mismo orden de bloqueos que tendra cobros.service (B5): pedido -> insertar pago.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { pool, query, conTransaccion } = require('../src/config/db');
const Cliente = require('../src/models/cliente.model');
const Pedido = require('../src/models/pedido.model');
const Pago = require('../src/models/pago.model');
const clientes = require('../src/services/clientes.service');
const pedidos = require('../src/services/pedidos.service');

const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
let contador = 0;
let adminId;
let unidad;
let categoria;
const unico = (e) => `${MARCA} ${e} ${++contador}`;

async function tienda(limite = 100) {
  return Cliente.crear({ nombre: unico('Tienda'), contacto: 'Ana', telefono: '0999990106', direccion: 'Calle 1', limiteCredito: limite, creadoPor: adminId });
}

async function producto(precio = 1, stock = 100000) {
  return (await query('INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual) VALUES (?, ?, ?, ?, ?)',
    [unico('Producto'), categoria, unidad, precio, stock])).insertId;
}

/** Pedido insertado directamente (sin lineas): para preparar saldos sin pasar por el stock. */
async function pedidoDirecto(clienteId, { tipo = 'credito', total = 100, estado = 'entregado' } = {}) {
  return (await query(
    `INSERT INTO pedidos (cliente_id, tipo_pago, total, fecha_pedido, creado_por, estado, entregado_en)
     VALUES (?, ?, ?, '2026-11-20', ?, ?, ?)`,
    [clienteId, tipo, total, adminId, estado, estado === 'entregado' ? '2026-11-21 03:30:00' : null])).insertId;
}

async function pagoDirecto(pedidoId, monto, extra = {}) {
  return Pago.crear({ pedido_id: pedidoId, tipo: 'abono', monto, metodo: 'efectivo', fecha_pago: '2026-12-01', cobrado_por: adminId, ...extra });
}

const credito = (clienteId) => clientes.obtenerEstadoCredito(null, clienteId);

/**
 * Abono con el orden de bloqueos de B5: bloquea el pedido, lee lo pagado e inserta el pago, todo en una transaccion.
 * `retener` (promesa) mantiene la transaccion abierta (con sus bloqueos) hasta que se resuelva.
 */
async function abono(pedidoId, monto, { retener, alBloquear } = {}) {
  return conTransaccion(async (cx) => {
    const p = await Pedido.bloquear(pedidoId, cx);
    const pagado = await Pago.pagadoDePedido(pedidoId, cx);
    if (Math.round(monto * 100) > Math.round((p.total - pagado) * 100)) throw Object.assign(new Error('excede'), { codigo: 'ABONO_EXCEDE_SALDO' });
    const id = await Pago.crear({ pedido_id: pedidoId, tipo: 'abono', monto, metodo: 'efectivo', fecha_pago: '2026-12-01', cobrado_por: adminId }, cx);
    if (alBloquear) alBloquear();
    if (retener) await retener;
    return id;
  });
}

const crearCredito = (clienteId, productoId, cantidad) =>
  pedidos.crearPedido(adminId, { cliente_id: clienteId, tipo_pago: 'credito', lineas: [{ producto_id: productoId, cantidad }] });

/** Falla si la promesa tarda mas de `ms` (estaria esperando un bloqueo). */
function aTiempo(promesa, ms, que) {
  let t;
  const limite = new Promise((_, rechazar) => { t = setTimeout(() => rechazar(new Error(`${que} espero mas de ${ms} ms: hay un bloqueo cruzado`)), ms); });
  return Promise.race([promesa, limite]).finally(() => clearTimeout(t));
}

function puerta() {
  let abrir;
  const p = new Promise((r) => { abrir = r; });
  return { p, abrir };
}

describe('Modulo 6 (B4): saldo real y bloqueos', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    const u = await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]);
    assert.ok(u[0], 'No existe el usuario administrador de pruebas');
    adminId = u[0].id;
    unidad = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 0)',
      [unico('Unidad'), `u${crypto.randomBytes(3).toString('hex')}`])).insertId;
    categoria = (await query('INSERT INTO categorias (nombre) VALUES (?)', [unico('Categoria')])).insertId;
  });

  after(async () => {
    try {
      const marca = `${MARCA}%`;
      const ped = '(SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?))';
      await query(`DELETE FROM pagos WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM pedido_estados WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM pedido_detalle WHERE pedido_id IN ${ped}`, [marca]);
      await query('DELETE FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?)', [marca]);
      await query('DELETE FROM clientes WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM movimientos_inventario WHERE producto_id IN (SELECT id FROM productos WHERE nombre LIKE ?)', [marca]);
      await query('DELETE FROM productos WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM categorias WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM unidades_medida WHERE nombre LIKE ?', [marca]);
      const quedan = await query('SELECT COUNT(*) AS n FROM clientes WHERE nombre LIKE ?', [marca]);
      assert.equal(Number(quedan[0].n), 0);
    } finally {
      await pool.end();
    }
  });

  test('RF-41: el saldo baja con cada pago valido, el credito disponible sube y la anulacion lo revierte', async () => {
    const t = await tienda(150);
    const e = await pedidoDirecto(t, { total: 100 });
    await pedidoDirecto(t, { total: 30, estado: 'despachado' });
    await pedidoDirecto(t, { total: 999, estado: 'cancelado' });
    await pedidoDirecto(t, { tipo: 'contado', total: 50 });
    assert.deepEqual(await credito(t), { cliente_id: t, estado: 'activo', limite_credito: 150, saldo_pendiente: 130, credito_disponible: 20, credito_excedido: false });
    const p1 = await pagoDirecto(e, 40);
    assert.deepEqual([(await credito(t)).saldo_pendiente, (await credito(t)).credito_disponible], [90, 60]);
    await pagoDirecto(e, 0.1);
    await pagoDirecto(e, 0.2);
    assert.equal((await credito(t)).saldo_pendiente, 89.7);
    await Pago.anular(p1, adminId, 'prueba');
    const c = await credito(t);
    assert.deepEqual([c.saldo_pendiente, c.credito_disponible], [129.7, 20.3]);
  });

  test('las claves del contrato de la tienda no cambian (adjuntarCredito)', async () => {
    const t = await tienda(100);
    const e = await pedidoDirecto(t, { total: 80 });
    await pagoDirecto(e, 30);
    const ficha = await clientes.adjuntarCredito(await Cliente.buscarPorId(t));
    assert.deepEqual(Object.keys(ficha), ['id', 'nombre', 'contacto', 'telefono', 'direccion', 'ruta_id', 'ruta_nombre', 'ruta_estado',
      'limite_credito', 'plazo_credito_dias', 'saldo_pendiente', 'credito_disponible', 'credito_excedido', 'estado', 'creado_por', 'creado_en', 'actualizado_en']);
    assert.deepEqual([ficha.saldo_pendiente, ficha.credito_disponible, ficha.credito_excedido], [50, 50, false]);
  });

  test('historial de compras: saldo por pedido = total - pagos validos; mismas claves', async () => {
    const t = await tienda(500);
    const e = await pedidoDirecto(t, { total: 100 });
    const pagado = await pedidoDirecto(t, { total: 20 });
    const contado = await pedidoDirecto(t, { tipo: 'contado', total: 10 });
    const cancelado = await pedidoDirecto(t, { total: 5, estado: 'cancelado' });
    await pagoDirecto(e, 25);
    const x = await pagoDirecto(e, 10);
    await Pago.anular(x, adminId, 'prueba');
    await pagoDirecto(pagado, 20);
    await pagoDirecto(contado, 10, { tipo: 'contado' });
    const { items } = await Pedido.listarPorCliente(t, {});
    assert.deepEqual(Object.keys(items[0]), ['pedido_id', 'numero', 'fecha', 'estado', 'tipo_pago', 'total', 'saldo']);
    const saldo = (id) => items.find((i) => i.pedido_id === id).saldo;
    assert.deepEqual([saldo(e), saldo(pagado), saldo(contado), saldo(cancelado)], [75, 0, 0, 0]);
  });

  test('un pedido con mas pagos que su total (dato inconsistente) no reduce la deuda de los demas', async () => {
    const t = await tienda(500);
    const a = await pedidoDirecto(t, { total: 10 });
    await pedidoDirecto(t, { total: 100 });
    await pagoDirecto(a, 60); // la base lo permite; el servicio (B5) nunca lo hara
    assert.equal((await credito(t)).saldo_pendiente, 100);
    assert.equal((await Pago.cuentas({ buscar: (await Cliente.buscarPorId(t)).nombre }))[0].saldo_pendiente, 100);
  });

  test('RB-02: el abono libera credito y el limite cuenta los pedidos a credito aun no entregados (CA-04)', async () => {
    const t = await tienda(100);
    const prod = await producto(1);
    const e = await pedidoDirecto(t, { total: 100 });
    await assert.rejects(crearCredito(t, prod, 1), { codigo: 'CREDITO_INSUFICIENTE' });
    await pagoDirecto(e, 50);
    const nuevo = await crearCredito(t, prod, 50); // queda pendiente: tambien cuenta como deuda
    assert.equal(nuevo.estado, 'pendiente');
    assert.deepEqual([(await credito(t)).saldo_pendiente, (await credito(t)).credito_disponible], [100, 0]);
    const err = await crearCredito(t, prod, 1).catch((x) => x);
    assert.equal(err.codigo, 'CREDITO_INSUFICIENTE');
    assert.equal(err.detalles.saldo_pendiente, 100);
  });

  test('bloqueos: un abono con el pedido bloqueado NO frena crear un pedido de la misma tienda', async () => {
    const t = await tienda(1000);
    const prod = await producto(1);
    const e = await pedidoDirecto(t, { total: 100 });
    const g = puerta(); const listo = puerta();
    const enCurso = abono(e, 40, { retener: g.p, alBloquear: listo.abrir });
    await listo.p; // el abono ya bloqueo el pedido e inserto el pago, sin confirmar
    try {
      const p = await aTiempo(crearCredito(t, prod, 10), 5000, 'crear pedido');
      assert.equal(p.estado, 'pendiente');
      // El abono aun no esta confirmado: el pedido se valido con el saldo anterior (mas estricto).
      assert.equal((await credito(t)).saldo_pendiente, 110);
    } finally {
      g.abrir();
      await enCurso;
    }
    assert.equal((await credito(t)).saldo_pendiente, 70);
  });

  test('bloqueos: crear un pedido con el cliente bloqueado NO frena un abono', async () => {
    const t = await tienda(1000);
    const e = await pedidoDirecto(t, { total: 100 });
    const g = puerta(); const listo = puerta();
    // Transaccion que retiene el cliente igual que crearPedido en su paso 5 (FOR UPDATE).
    const retenido = conTransaccion(async (cx) => {
      await Cliente.buscarParaCredito(t, { bloquear: true }, cx);
      listo.abrir();
      await g.p;
    });
    await listo.p;
    try {
      await aTiempo(abono(e, 25), 5000, 'el abono');
    } finally {
      g.abrir();
      await retenido;
    }
    assert.equal(await Pago.pagadoDePedido(e), 25);
  });

  test('concurrencia: pedidos a credito y abonos simultaneos sin deadlock, RB-02 respetado', async () => {
    const t = await tienda(100);
    const prod = await producto(1);
    const e = await pedidoDirecto(t, { total: 90 }); // disponible inicial: 10
    const resultados = await Promise.allSettled([
      crearCredito(t, prod, 8), abono(e, 10), crearCredito(t, prod, 8), abono(e, 10),
      crearCredito(t, prod, 8), abono(e, 10), crearCredito(t, prod, 8), abono(e, 10),
    ]);
    for (const r of resultados) {
      if (r.status === 'rejected') {
        assert.notEqual(r.reason.code, 'ER_LOCK_DEADLOCK', 'no debe haber deadlock');
        assert.notEqual(r.reason.code, 'ER_LOCK_WAIT_TIMEOUT', 'no debe haber esperas largas');
        assert.equal(r.reason.codigo, 'CREDITO_INSUFICIENTE', `error inesperado: ${r.reason.code || r.reason.message}`);
      }
    }
    // Los 4 abonos entran (40 sobre 90). El saldo final nunca supera el limite.
    assert.equal(await Pago.pagadoDePedido(e), 40);
    const c = await credito(t);
    assert.ok(c.saldo_pendiente <= 100, `saldo ${c.saldo_pendiente} supera el limite`);
    assert.equal(c.credito_excedido, false);
    const aceptados = resultados.filter((r, i) => i % 2 === 0 && r.status === 'fulfilled').length;
    assert.equal(c.saldo_pendiente, 90 - 40 + aceptados * 8);
  });
});
