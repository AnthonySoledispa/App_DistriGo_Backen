'use strict';
// Pruebas de los modelos del Modulo 4 (T4): pedido.model y pedidoEstado.model contra la BD (sin servidor HTTP).
// Requiere BD con scripts 00 a 04 y TEST_ADMIN_CORREO en .env (se usa ese usuario como creador).
// Todos los datos llevan la marca T<EJECUCION> y se borran al final.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { pool, query, conTransaccion } = require('../src/config/db');
const Cliente = require('../src/models/cliente.model');
const Pedido = require('../src/models/pedido.model');
const PedidoEstado = require('../src/models/pedidoEstado.model');

const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
let contador = 0;
let adminId;
let unidadId;
let categoriaId;
let prodA;
let prodB;

const unico = (e) => `${MARCA} ${e} ${++contador}`;

async function nuevoCliente() {
  return Cliente.crear({
    nombre: unico('Tienda'), contacto: 'Ana', telefono: '0999990104', direccion: 'Calle 1',
    limiteCredito: 100, creadoPor: adminId,
  });
}

async function nuevoPedido(clienteId, { tipo = 'contado', total = 10, fecha = '2030-01-10', observacion = null, estado } = {}) {
  const id = await Pedido.crear({
    cliente_id: clienteId, tipo_pago: tipo, total, observacion, fecha_pedido: fecha, creado_por: adminId,
  });
  if (estado && estado !== 'pendiente') await Pedido.actualizarEstado(id, 'pendiente', estado);
  return id;
}

describe('Modulo 4 (T4): modelos de pedidos', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    const u = await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]);
    assert.ok(u[0], 'No existe el usuario administrador de pruebas');
    adminId = u[0].id;
    unidadId = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 1)',
      [unico('Unidad'), `u${crypto.randomBytes(3).toString('hex')}`])).insertId;
    categoriaId = (await query('INSERT INTO categorias (nombre) VALUES (?)', [unico('Categoria')])).insertId;
    const prod = async (nombre) => (await query(
      'INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta) VALUES (?, ?, ?, 2.5)',
      [nombre, categoriaId, unidadId])).insertId;
    prodA = await prod(unico('Producto A'));
    prodB = await prod(unico('Producto B'));
  });

  after(async () => {
    try {
      const marca = `${MARCA}%`;
      const ped = '(SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?))';
      // M6: pagos antes que los pedidos (FK RESTRICT de pagos.pedido_id).
      await query(`DELETE FROM pagos WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM pedido_estados WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM pedido_detalle WHERE pedido_id IN ${ped}`, [marca]);
      await query('DELETE FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?)', [marca]);
      await query('DELETE FROM clientes WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM productos WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM categorias WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM unidades_medida WHERE nombre LIKE ?', [marca]);
    } finally {
      await pool.end();
    }
  });

  test('crear + insertarLinea + registrar, y buscarPorId con tipos y numero', async () => {
    const clienteId = await nuevoCliente();
    const id = await Pedido.crear({
      cliente_id: clienteId, tipo_pago: 'credito', total: 12.35, observacion: 'Entregar temprano',
      fecha_pedido: '2030-02-03', creado_por: adminId,
    });
    assert.equal(typeof id, 'number');
    await Pedido.insertarLinea({ pedido_id: id, producto_id: prodA, cantidad: 2.5, precio_unitario: 2.5, subtotal: 6.25 });
    await Pedido.insertarLinea({ pedido_id: id, producto_id: prodB, cantidad: 2.44, precio_unitario: 2.5, subtotal: 6.1 });
    await PedidoEstado.registrar({ pedidoId: id, anterior: null, nuevo: 'pendiente', usuarioId: adminId });

    const p = await Pedido.buscarPorId(id);
    assert.equal(p.id, id);
    assert.equal(p.numero, `PED-${String(id).padStart(6, '0')}`);
    assert.match(p.numero, /^PED-\d{6,}$/);
    assert.equal(Pedido.formatearNumero(42), 'PED-000042');
    assert.equal(p.cliente_id, clienteId);
    assert.ok(p.cliente_nombre.startsWith(MARCA));
    assert.equal(p.cliente_estado, 'activo');
    assert.equal(p.tipo_pago, 'credito');
    assert.equal(p.estado, 'pendiente');
    assert.equal(p.cancelable, true);
    assert.equal(p.total, 12.35);
    assert.equal(typeof p.total, 'number');
    assert.equal(p.observacion, 'Entregar temprano');
    assert.equal(p.fecha_pedido, '2030-02-03');
    assert.equal(p.creado_por, adminId);
    assert.equal(typeof p.creado_por_nombre, 'string');
    assert.ok(p.creado_en instanceof Date);
    assert.ok(p.actualizado_en instanceof Date);
    assert.equal(p.lineas, undefined);
    assert.equal(await Pedido.buscarPorId(999999999), null);

    const lineas = await Pedido.lineasDe(id);
    assert.equal(lineas.length, 2);
    assert.deepEqual(lineas.map((l) => l.producto_id), [prodA, prodB]);
    assert.ok(lineas[0].id < lineas[1].id);
    assert.equal(lineas[0].cantidad, 2.5);
    assert.equal(lineas[1].cantidad, 2.44);
    assert.equal(lineas[0].precio_unitario, 2.5);
    assert.equal(lineas[0].subtotal, 6.25);
    for (const l of lineas) {
      assert.equal(typeof l.cantidad, 'number');
      assert.equal(typeof l.precio_unitario, 'number');
      assert.equal(typeof l.subtotal, 'number');
      assert.ok(l.producto_nombre.startsWith(MARCA));
      assert.ok(l.unidad_abreviatura.length > 0);
    }

    const h = await PedidoEstado.listarPorPedido(id);
    assert.equal(h.length, 1);
    assert.equal(h[0].estado_anterior, null);
    assert.equal(h[0].estado_nuevo, 'pendiente');
    assert.equal(h[0].motivo, null);
    assert.equal(h[0].usuario_id, adminId);
    assert.equal(typeof h[0].usuario_nombre, 'string');
    assert.ok(h[0].creado_en instanceof Date);
  });

  test('observacion ausente se guarda como NULL y cancelable es false si no esta pendiente', async () => {
    const id = await nuevoPedido(await nuevoCliente(), { estado: 'despachado' });
    const p = await Pedido.buscarPorId(id);
    assert.equal(p.observacion, null);
    assert.equal(p.estado, 'despachado');
    assert.equal(p.cancelable, false);
  });

  test('listarPorPedido ordena por fecha e id y guarda el motivo', async () => {
    const id = await nuevoPedido(await nuevoCliente());
    await PedidoEstado.registrar({ pedidoId: id, anterior: null, nuevo: 'pendiente', usuarioId: adminId });
    await PedidoEstado.registrar({ pedidoId: id, anterior: 'pendiente', nuevo: 'cancelado', usuarioId: adminId, motivo: 'Cliente desistio' });
    const h = await PedidoEstado.listarPorPedido(id);
    assert.deepEqual(h.map((x) => x.estado_nuevo), ['pendiente', 'cancelado']);
    assert.equal(h[1].estado_anterior, 'pendiente');
    assert.equal(h[1].motivo, 'Cliente desistio');
    assert.deepEqual(await PedidoEstado.listarPorPedido(999999999), []);
  });

  test('bloquear dentro de transaccion y actualizarEstado condicional', async () => {
    const id = await nuevoPedido(await nuevoCliente(), { tipo: 'credito', total: 7.5 });
    const b = await conTransaccion(async (c) => {
      const fila = await Pedido.bloquear(id, c);
      assert.equal(await Pedido.bloquear(999999999, c), null);
      // De incorrecto: no cambia nada.
      assert.equal(await Pedido.actualizarEstado(id, 'despachado', 'entregado', c), 0);
      assert.equal(await Pedido.actualizarEstado(id, 'pendiente', 'cancelado', c), 1);
      // Repetir: ya no esta pendiente.
      assert.equal(await Pedido.actualizarEstado(id, 'pendiente', 'cancelado', c), 0);
      return fila;
    });
    assert.deepEqual(Object.keys(b).sort(), ['cliente_id', 'estado', 'id', 'tipo_pago', 'total']);
    assert.equal(b.estado, 'pendiente');
    assert.equal(b.tipo_pago, 'credito');
    assert.equal(b.total, 7.5);
    assert.equal(typeof b.total, 'number');
    assert.equal((await Pedido.buscarPorId(id)).estado, 'cancelado');
  });

  test('listar: filtros, paginacion, orden y forma del item', async () => {
    const c1 = await nuevoCliente();
    const c2 = await nuevoCliente();
    const a = await nuevoPedido(c1, { fecha: '2030-03-01', tipo: 'contado', total: 5 });
    const b = await nuevoPedido(c1, { fecha: '2030-03-05', tipo: 'credito', total: 6, estado: 'despachado' });
    const c = await nuevoPedido(c1, { fecha: '2030-03-05', tipo: 'credito', total: 7 });
    const d = await nuevoPedido(c2, { fecha: '2030-03-10', tipo: 'contado', total: 8 });
    await Pedido.insertarLinea({ pedido_id: a, producto_id: prodA, cantidad: 1, precio_unitario: 2.5, subtotal: 2.5 });
    await Pedido.insertarLinea({ pedido_id: a, producto_id: prodB, cantidad: 1, precio_unitario: 2.5, subtotal: 2.5 });

    const todos = await Pedido.listar({ cliente_id: c1 });
    assert.equal(todos.total, 3);
    // fecha_pedido DESC, id DESC
    assert.deepEqual(todos.items.map((x) => x.id), [c, b, a]);
    const item = todos.items[2];
    assert.deepEqual(Object.keys(item).sort(), [
      'cliente_id', 'cliente_nombre', 'creado_en', 'creado_por_nombre', 'estado', 'fecha_pedido', 'id', 'numero',
      'tipo_pago', 'total', 'total_lineas'].sort());
    assert.equal(item.numero, Pedido.formatearNumero(a));
    assert.equal(item.total_lineas, 2);
    assert.equal(typeof item.total_lineas, 'number');
    assert.equal(item.total, 5);
    assert.equal(item.fecha_pedido, '2030-03-01');
    assert.equal(todos.items[0].total_lineas, 0);

    assert.deepEqual((await Pedido.listar({ cliente_id: c1, estado: 'despachado' })).items.map((x) => x.id), [b]);
    assert.deepEqual((await Pedido.listar({ cliente_id: c1, tipo_pago: 'credito' })).items.map((x) => x.id), [c, b]);
    assert.deepEqual((await Pedido.listar({ cliente_id: c1, desde: '2030-03-05' })).items.map((x) => x.id), [c, b]);
    assert.deepEqual((await Pedido.listar({ cliente_id: c1, hasta: '2030-03-04' })).items.map((x) => x.id), [a]);
    assert.deepEqual((await Pedido.listar({ desde: '2030-03-01', hasta: '2030-03-10', cliente_id: c2 })).items.map((x) => x.id), [d]);
    // Por fecha y estado sin cliente: solo hay datos de esta ejecucion en 2030-03.
    const rango = await Pedido.listar({ desde: '2030-03-01', hasta: '2030-03-31', estado: 'despachado' });
    assert.ok(rango.items.some((x) => x.id === b));

    const p1 = await Pedido.listar({ cliente_id: c1, pagina: 1, limite: 2 });
    const p2 = await Pedido.listar({ cliente_id: c1, pagina: 2, limite: 2 });
    assert.equal(p1.total, 3);
    assert.equal(p2.total, 3);
    assert.deepEqual(p1.items.map((x) => x.id), [c, b]);
    assert.deepEqual(p2.items.map((x) => x.id), [a]);
    assert.equal((await Pedido.listar({ cliente_id: c1, pagina: 3, limite: 2 })).items.length, 0);
    assert.equal((await Pedido.listar({ cliente_id: 999999999 })).total, 0);
  });

  test('listarPorCliente: saldo segun tipo y estado, cancelados con saldo 0, filtros y orden', async () => {
    const cli = await nuevoCliente();
    const contado = await nuevoPedido(cli, { tipo: 'contado', total: 10, fecha: '2030-04-01' });
    const credPend = await nuevoPedido(cli, { tipo: 'credito', total: 20, fecha: '2030-04-02' });
    const credCanc = await nuevoPedido(cli, { tipo: 'credito', total: 30, fecha: '2030-04-03', estado: 'cancelado' });
    const credEntr = await nuevoPedido(cli, { tipo: 'credito', total: 40.5, fecha: '2030-04-04', estado: 'despachado' });
    await Pedido.actualizarEstado(credEntr, 'despachado', 'entregado');
    // Garantiza un orden determinista por creado_en
    const r = await Pedido.listarPorCliente(cli, {});
    assert.equal(r.total, 4);
    assert.equal(r.items.length, 4);
    const por = new Map(r.items.map((x) => [x.pedido_id, x]));
    assert.equal(por.get(contado).saldo, 0);
    assert.equal(por.get(credPend).saldo, 20);
    assert.equal(por.get(credCanc).saldo, 0);
    assert.equal(por.get(credCanc).estado, 'cancelado');
    assert.equal(por.get(credEntr).saldo, 40.5);
    assert.equal(por.get(credEntr).total, 40.5);
    const it = por.get(credPend);
    assert.deepEqual(Object.keys(it).sort(), ['estado', 'fecha', 'numero', 'pedido_id', 'saldo', 'tipo_pago', 'total']);
    assert.equal(it.numero, Pedido.formatearNumero(credPend));
    assert.ok(it.fecha instanceof Date);
    assert.equal(typeof it.total, 'number');
    assert.equal(typeof it.saldo, 'number');
    // creado_en DESC, id DESC: el ultimo creado va primero.
    assert.equal(r.items[0].pedido_id, credEntr);
    assert.equal(r.items[3].pedido_id, contado);

    const rango = await Pedido.listarPorCliente(cli, { desde: '2030-04-02', hasta: '2030-04-03' });
    assert.equal(rango.total, 2);
    assert.deepEqual(rango.items.map((x) => x.pedido_id).sort(), [credPend, credCanc].sort());
    const pag = await Pedido.listarPorCliente(cli, { pagina: 2, limite: 3 });
    assert.equal(pag.total, 4);
    assert.equal(pag.items.length, 1);
    const vacio = await Pedido.listarPorCliente(999999999, {});
    assert.deepEqual(vacio, { items: [], total: 0 });
  });

  test('saldosCredito: varios clientes, ausentes y lista vacia', async () => {
    const a = await nuevoCliente();
    const b = await nuevoCliente();
    const c = await nuevoCliente(); // solo contado y cancelado: ausente
    const d = await nuevoCliente(); // sin pedidos
    await nuevoPedido(a, { tipo: 'credito', total: 10.25 });
    await nuevoPedido(a, { tipo: 'credito', total: 20, estado: 'despachado' });
    await nuevoPedido(a, { tipo: 'credito', total: 5, estado: 'cancelado' });
    await nuevoPedido(a, { tipo: 'contado', total: 99 });
    await nuevoPedido(b, { tipo: 'credito', total: 33.3, estado: 'despachado' });
    await nuevoPedido(c, { tipo: 'contado', total: 50 });
    await nuevoPedido(c, { tipo: 'credito', total: 60, estado: 'cancelado' });

    const m = await Pedido.saldosCredito([a, b, c, d]);
    assert.ok(m instanceof Map);
    assert.equal(m.get(a), 30.25);
    assert.equal(typeof m.get(a), 'number');
    assert.equal(m.get(b), 33.3);
    assert.equal(m.has(c), false);
    assert.equal(m.has(d), false);
    assert.equal(m.size, 2);

    const uno = await Pedido.saldosCredito([b]);
    assert.equal(uno.size, 1);
    assert.equal(uno.get(b), 33.3);

    const vacia = await Pedido.saldosCredito([]);
    assert.ok(vacia instanceof Map);
    assert.equal(vacia.size, 0);
  });
});
