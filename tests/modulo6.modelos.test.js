'use strict';
// Pruebas del modelo de pagos del Modulo 6 (B3) contra la BD, sin servidor HTTP.
// TODO ocurre dentro de UNA transaccion que se revierte al final (ROLLBACK): la base queda como estaba.
// Requiere los scripts 00 a 06b y TEST_ADMIN_CORREO en .env (ese usuario cobra y anula).
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { pool, query } = require('../src/config/db');
const Pago = require('../src/models/pago.model');

const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
let cx; // conexion con la transaccion abierta
let adminId;
let repId;
let contador = 0;
const unico = (e) => `${MARCA} ${e} ${++contador}`;
const sql = async (s, p = []) => (await cx.execute(s, p))[0];

async function tienda(limite = 500) {
  return (await sql(
    `INSERT INTO clientes (nombre, contacto, telefono, direccion, limite_credito, creado_por)
     VALUES (?, 'Ana', '0999990104', 'Calle 1', ?, ?)`, [unico('Tienda'), limite, adminId])).insertId;
}

async function pedido(clienteId, { tipo = 'credito', total = 100, estado = 'entregado', fecha = '2026-11-20', entregadoEn = '2026-11-21 03:30:00' } = {}) {
  return (await sql(
    `INSERT INTO pedidos (cliente_id, tipo_pago, total, fecha_pedido, creado_por, estado, entregado_en)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [clienteId, tipo, total, fecha, adminId, estado, estado === 'entregado' ? entregadoEn : null])).insertId;
}

const pagar = (pedidoId, monto, extra = {}) => Pago.crear({
  pedido_id: pedidoId, tipo: 'abono', monto, metodo: 'efectivo', fecha_pago: '2026-12-01', cobrado_por: adminId, ...extra,
}, cx);

describe('Modulo 6 (B3): modelo de pagos', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    const u = await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]);
    assert.ok(u[0], 'No existe el usuario administrador de pruebas');
    adminId = u[0].id;
    cx = await pool.getConnection();
    await cx.beginTransaction();
    repId = (await sql("INSERT INTO usuarios (nombre, correo, contrasena_hash, rol) VALUES (?, ?, 'x', 'repartidor')",
      [unico('Repartidor'), `${MARCA.toLowerCase()}r@prueba.local`])).insertId;
  });

  after(async () => {
    try {
      if (cx) { await cx.rollback(); cx.release(); }
      const quedan = await query('SELECT COUNT(*) AS n FROM clientes WHERE nombre LIKE ?', [`${MARCA}%`]);
      assert.equal(Number(quedan[0].n), 0, 'el ROLLBACK debio dejar la base como estaba');
    } finally {
      await pool.end();
    }
  });

  test('numero: PAG- con 6 digitos', () => {
    assert.equal(Pago.numero(7), 'PAG-000007');
    assert.equal(Pago.numero(1234567), 'PAG-1234567');
  });

  test('crear y buscarPorId: recurso Pago completo con montos number', async () => {
    const t = await tienda();
    const p = await pedido(t);
    const id = await pagar(p, 40, { metodo: 'transferencia', comprobante: 'TRX-1', observacion: 'primer abono' });
    const pg = await Pago.buscarPorId(id, cx);
    assert.deepEqual(Object.keys(pg).sort(), ['anulado_en', 'anulado_por', 'anulado_por_nombre', 'cliente_id', 'cliente_nombre',
      'cobrado_por', 'cobrado_por_nombre', 'cobrado_por_rol', 'comprobante', 'creado_en', 'estado', 'fecha_pago', 'id',
      'metodo', 'monto', 'motivo_anulacion', 'numero', 'observacion', 'pedido_id', 'pedido_numero', 'tiene_archivo', 'tipo'].sort()); // R2-3: tiene_archivo
    assert.equal(pg.numero, Pago.numero(id));
    assert.equal(pg.pedido_numero, `PED-${String(p).padStart(6, '0')}`);
    assert.equal(pg.cliente_id, t);
    assert.equal(pg.monto, 40);
    assert.equal(typeof pg.monto, 'number');
    assert.equal(pg.metodo, 'transferencia');
    assert.equal(pg.comprobante, 'TRX-1');
    assert.equal(pg.fecha_pago, '2026-12-01');
    assert.equal(pg.cobrado_por, adminId);
    assert.equal(pg.cobrado_por_rol, 'administrador');
    assert.equal(pg.estado, 'valido');
    assert.equal(pg.anulado_por, null);
    assert.ok(pg.creado_en instanceof Date);
    assert.equal(await Pago.buscarPorId(999999999, cx), null);
  });

  test('pagadoDePedido: suma solo validos, exacta en centavos (0,1 + 0,2)', async () => {
    const p = await pedido(await tienda());
    assert.equal(await Pago.pagadoDePedido(p, cx), 0);
    await pagar(p, 0.1);
    await pagar(p, 0.2);
    assert.equal(await Pago.pagadoDePedido(p, cx), 0.3);
    const x = await pagar(p, 50);
    await Pago.anular(x, adminId, 'error', cx);
    assert.equal(await Pago.pagadoDePedido(p, cx), 0.3);
  });

  test('bloquear y anular: logica, una sola vez, con quien y motivo (D5)', async () => {
    const p = await pedido(await tienda());
    const id = await pagar(p, 10);
    assert.deepEqual(await Pago.bloquear(id, cx), { id, pedido_id: p, tipo: 'abono', estado: 'valido' });
    assert.equal(await Pago.anular(id, adminId, 'Digitado dos veces', cx), 1);
    assert.equal(await Pago.anular(id, adminId, 'otra vez', cx), 0);
    const pg = await Pago.buscarPorId(id, cx);
    assert.equal(pg.estado, 'anulado');
    assert.equal(pg.anulado_por, adminId);
    assert.ok(pg.anulado_por_nombre);
    assert.ok(pg.anulado_en instanceof Date);
    assert.equal(pg.motivo_anulacion, 'Digitado dos veces');
    assert.equal(await Pago.bloquear(999999999, cx), null);
  });

  test('porPedido: validos y anulados, de la fecha mas reciente a la mas antigua', async () => {
    const p = await pedido(await tienda());
    const a = await pagar(p, 1, { fecha_pago: '2026-11-25' });
    const b = await pagar(p, 2, { fecha_pago: '2026-11-28' });
    const c = await pagar(p, 3, { fecha_pago: '2026-11-28' });
    await Pago.anular(a, adminId, 'prueba', cx);
    assert.deepEqual((await Pago.porPedido(p, cx)).map((x) => [x.id, x.estado]), [[c, 'valido'], [b, 'valido'], [a, 'anulado']]);
  });

  test('listar: filtros, paginacion y total_valido sin anulados (RNF-03)', async () => {
    const t = await tienda();
    const p = await pedido(t, { total: 500 });
    const ids = [];
    for (let i = 1; i <= 5; i++) ids.push(await pagar(p, i * 10, { fecha_pago: `2026-11-2${i}` }));
    await pagar(p, 7, { metodo: 'transferencia', comprobante: 'TRX-9', fecha_pago: '2026-11-30' });
    await Pago.anular(ids[0], adminId, 'prueba', cx);
    const todo = await Pago.listar({ pedido_id: p, pagina: 1, limite: 4 }, cx);
    assert.equal(todo.total, 6);
    assert.equal(todo.items.length, 4);
    assert.equal(todo.total_valido, 20 + 30 + 40 + 50 + 7); // sin el anulado de 10
    assert.equal(todo.items[0].fecha_pago, '2026-11-30');
    assert.equal((await Pago.listar({ pedido_id: p, pagina: 2, limite: 4 }, cx)).items.length, 2);
    assert.equal((await Pago.listar({ cliente_id: t, metodo: 'transferencia' }, cx)).total, 1);
    const anulados = await Pago.listar({ pedido_id: p, estado: 'anulado' }, cx);
    assert.deepEqual([anulados.total, anulados.total_valido], [1, 0]);
    const rango = await Pago.listar({ pedido_id: p, desde: '2026-11-22', hasta: '2026-11-24' }, cx);
    assert.deepEqual(rango.items.map((x) => x.monto), [40, 30, 20]);
    assert.equal((await Pago.listar({ pedido_id: p, tipo: 'contado' }, cx)).total, 0);
    assert.equal((await Pago.listar({ pedido_id: p, cobrado_por: repId }, cx)).total, 0);
  });

  test('cobradoHoyPor: solo pagos validos del usuario en ese dia (D14)', async () => {
    const p = await pedido(await tienda(), { total: 300 });
    await pagar(p, 15.5, { cobrado_por: repId, fecha_pago: '2026-12-02' });
    await pagar(p, 4.5, { cobrado_por: repId, fecha_pago: '2026-12-02' });
    await pagar(p, 100, { cobrado_por: repId, fecha_pago: '2026-12-01' });
    await pagar(p, 50, { fecha_pago: '2026-12-02' }); // lo cobro el administrador
    const x = await pagar(p, 9, { cobrado_por: repId, fecha_pago: '2026-12-02' });
    await Pago.anular(x, adminId, 'prueba', cx);
    assert.equal(await Pago.cobradoHoyPor(repId, '2026-12-02', cx), 20);
    assert.equal(await Pago.cobradoHoyPor(repId, '2026-12-03', cx), 0);
  });

  test('cuentas: saldo = credito vigente - pagos validos, con desglose exigible / por entregar (RF-43)', async () => {
    const conDeuda = await tienda(150);
    const entregado = await pedido(conDeuda, { total: 100, fecha: '2026-11-10' });
    await pedido(conDeuda, { total: 30, estado: 'despachado', fecha: '2026-11-15' });
    await pedido(conDeuda, { total: 20, estado: 'pendiente', fecha: '2026-11-16' });
    await pedido(conDeuda, { total: 999, estado: 'cancelado' });
    await pedido(conDeuda, { tipo: 'contado', total: 77 });
    await pagar(entregado, 40, { fecha_pago: '2026-11-20' });
    const anulado = await pagar(entregado, 5, { fecha_pago: '2026-11-29' });
    await Pago.anular(anulado, adminId, 'prueba', cx);
    const pagada = await tienda();
    const p2 = await pedido(pagada, { total: 25 });
    await pagar(p2, 25, { fecha_pago: '2026-11-22' });
    const sinCredito = await tienda();
    await pedido(sinCredito, { tipo: 'contado', total: 10 });

    // Solo las 3 tiendas de esta prueba (las anteriores de la misma transaccion tambien llevan la marca).
    const propias = (lista) => lista.filter((x) => [conDeuda, pagada, sinCredito].includes(x.cliente_id));
    const porDefecto = propias(await Pago.cuentas({ buscar: MARCA }, cx));
    assert.deepEqual(porDefecto.map((x) => x.cliente_id), [conDeuda]);
    const c = porDefecto[0];
    assert.deepEqual(Object.keys(c).sort(), ['cliente_estado', 'cliente_id', 'cliente_nombre', 'fecha_mas_antigua',
      'limite_credito', 'pedidos_con_saldo', 'ruta_id', 'ruta_nombre', 'saldo_exigible', 'saldo_pendiente',
      'saldo_por_entregar', 'ultimo_pago'].sort());
    assert.equal(c.saldo_pendiente, 60 + 30 + 20);
    assert.equal(c.saldo_exigible, 60);
    assert.equal(c.saldo_por_entregar, 50);
    assert.equal(c.pedidos_con_saldo, 3);
    assert.equal(c.fecha_mas_antigua, '2026-11-10');
    assert.equal(c.ultimo_pago, '2026-11-20'); // el anulado no cuenta
    assert.equal(c.limite_credito, 150);

    const todas = propias(await Pago.cuentas({ buscar: MARCA, incluir_sin_saldo: true, orden: 'nombre' }, cx));
    const ids = todas.map((x) => x.cliente_id);
    for (const id of [conDeuda, pagada, sinCredito]) assert.ok(ids.includes(id));
    const fila = (id) => todas.find((x) => x.cliente_id === id);
    assert.deepEqual([fila(pagada).saldo_pendiente, fila(pagada).pedidos_con_saldo, fila(pagada).fecha_mas_antigua], [0, 0, null]);
    assert.equal(fila(pagada).ultimo_pago, '2026-11-22');
    assert.deepEqual([fila(sinCredito).saldo_pendiente, fila(sinCredito).ultimo_pago], [0, null]);
    const nombres = todas.map((x) => x.cliente_nombre);
    assert.deepEqual(nombres, [...nombres].sort((a, b) => a.localeCompare(b)));

    const antiguedad = propias(await Pago.cuentas({ buscar: MARCA, incluir_sin_saldo: true, orden: 'antiguedad' }, cx));
    assert.equal(antiguedad[0].cliente_id, conDeuda); // los que no tienen fecha van al final
    assert.equal(propias(await Pago.cuentas({ buscar: MARCA, estado: 'inactivo' }, cx)).length, 0);
    // Orden por saldo (por defecto): de mayor a menor.
    const saldos = (await Pago.cuentas({ buscar: MARCA }, cx)).map((x) => x.saldo_pendiente);
    assert.deepEqual(saldos, [...saldos].sort((x, y) => y - x));
  });

  test('pedidosConSaldo: solo credito vigente con saldo; abonable solo si esta entregado (D3)', async () => {
    const t = await tienda();
    const e = await pedido(t, { total: 100, fecha: '2026-11-10' });
    const d = await pedido(t, { total: 30, estado: 'despachado', fecha: '2026-11-11' });
    const pagado = await pedido(t, { total: 20, fecha: '2026-11-12' });
    await pedido(t, { tipo: 'contado', total: 10 });
    await pedido(t, { total: 5, estado: 'cancelado' });
    await pagar(e, 40);
    await pagar(pagado, 20);
    const lista = await Pago.pedidosConSaldo(t, cx);
    assert.deepEqual(lista.map((x) => [x.pedido_id, x.total, x.pagado, x.saldo, x.estado, x.abonable]),
      [[e, 100, 40, 60, 'entregado', true], [d, 30, 0, 30, 'despachado', false]]);
    assert.equal(lista[0].numero, `PED-${String(e).padStart(6, '0')}`);
    assert.equal(lista[0].fecha_pedido, '2026-11-10');
  });

  test('referenciaEntrega: entregado_en, historial y fecha del pedido', async () => {
    const t = await tienda();
    const p = await pedido(t, { entregadoEn: '2026-11-21 03:30:00' });
    await sql("INSERT INTO pedido_estados (pedido_id, estado_anterior, estado_nuevo, usuario_id, creado_en) VALUES (?, 'despachado', 'entregado', ?, '2026-11-21 03:30:00')", [p, adminId]);
    const r = await Pago.referenciaEntrega(p, cx);
    assert.ok(r.entregado_en instanceof Date);
    assert.equal(r.entregado_en.toISOString(), '2026-11-21T03:30:00.000Z');
    assert.equal(r.entregado_historial.toISOString(), '2026-11-21T03:30:00.000Z');
    assert.equal(r.fecha_pedido, '2026-11-20');
    const viejo = await pedido(t, { estado: 'pendiente' });
    const r2 = await Pago.referenciaEntrega(viejo, cx);
    assert.deepEqual([r2.entregado_en, r2.entregado_historial], [null, null]);
    assert.equal(await Pago.referenciaEntrega(999999999, cx), null);
  });

  test('la base rechaza un segundo pago de contado valido del mismo pedido (06b)', async () => {
    const p = await pedido(await tienda(), { tipo: 'contado', total: 12 });
    await pagar(p, 12, { tipo: 'contado' });
    await assert.rejects(pagar(p, 12, { tipo: 'contado' }), { code: 'ER_DUP_ENTRY' });
    await assert.rejects(pagar(p, 1, { metodo: 'transferencia' }), /chk_pagos_comprobante/);
  });
});
