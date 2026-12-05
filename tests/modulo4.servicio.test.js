'use strict';
// Pruebas del servicio de pedidos (Modulo 4, T5) llamandolo directamente (sin HTTP).
// Requiere BD con scripts 00 a 04 y TEST_ADMIN_CORREO en .env. Los datos llevan la marca T<EJECUCION> y se borran al final.

const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { pool, query, conTransaccion } = require('../src/config/db');
const Cliente = require('../src/models/cliente.model');
const S = require('../src/services/pedidos.service');
const { obtenerEstadoCredito } = require('../src/services/clientes.service');

const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
let contador = 0;
let adminId;
let unidadEntera;
let unidadDecimal;
let categoria;
let categoriaLotes;

const unico = (e) => `${MARCA} ${e} ${++contador}`;

async function nuevoCliente({ limite = 100, estado = 'activo' } = {}) {
  const id = await Cliente.crear({
    nombre: unico('Tienda'), contacto: 'Ana', telefono: '0999990105', direccion: 'Calle 1',
    limiteCredito: limite, creadoPor: adminId,
  });
  if (estado !== 'activo') await query('UPDATE clientes SET estado = ? WHERE id = ?', [estado, id]);
  return id;
}

async function nuevoProducto({ decimal = false, stock = 10, precio = 2.5, cat = categoria, estado = 'activo' } = {}) {
  const id = (await query(
    'INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual, estado) VALUES (?, ?, ?, ?, ?, ?)',
    [unico('Producto'), cat, decimal ? unidadDecimal : unidadEntera, precio, stock, estado])).insertId;
  return id;
}

const contar = async (tabla) => (await query(`SELECT COUNT(*) AS n FROM ${tabla}`))[0].n;
async function conteos() {
  return [await contar('pedidos'), await contar('pedido_detalle'), await contar('pedido_estados')];
}
const stockDe = async (id) => (await query('SELECT stock_actual FROM productos WHERE id = ?', [id]))[0].stock_actual;
const disponibleDe = async (id) => {
  const { obtenerStockVendible } = require('../src/services/inventario.service');
  return obtenerStockVendible(null, id);
};

async function falla(promesa, estado, codigo) {
  try {
    await promesa;
  } catch (err) {
    assert.equal(err.estado, estado, `estado ${err.estado} ${err.message}`);
    assert.equal(err.codigo, codigo);
    return err;
  }
  assert.fail(`Se esperaba ${codigo}`);
  return null;
}

const crear = (cliente, tipo, lineas, observacion = null) =>
  S.crearPedido(adminId, { cliente_id: cliente, tipo_pago: tipo, lineas, observacion });

describe('Modulo 4 (T5): servicio de pedidos', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    const u = await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]);
    assert.ok(u[0], 'No existe el usuario administrador de pruebas');
    adminId = u[0].id;
    const abre = () => `u${crypto.randomBytes(3).toString('hex')}`;
    unidadEntera = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 0)',
      [unico('UnidadE'), abre()])).insertId;
    unidadDecimal = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 1)',
      [unico('UnidadD'), abre()])).insertId;
    categoria = (await query('INSERT INTO categorias (nombre) VALUES (?)', [unico('Categoria')])).insertId;
    categoriaLotes = (await query('INSERT INTO categorias (nombre, controla_lotes) VALUES (?, 1)', [unico('CategoriaL')])).insertId;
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
      const prod = '(SELECT id FROM productos WHERE nombre LIKE ?)';
      await query(`DELETE FROM movimientos_inventario WHERE producto_id IN ${prod}`, [marca]);
      await query(`DELETE FROM lotes WHERE producto_id IN ${prod}`, [marca]);
      await query('DELETE FROM productos WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM categorias WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM unidades_medida WHERE nombre LIKE ?', [marca]);
    } finally {
      await pool.end();
    }
  });

  test('P4-03 contado con dos lineas (entera y decimal): total exacto e historial de 1 fila', async () => {
    const cli = await nuevoCliente();
    const a = await nuevoProducto({ stock: 20, precio: 2.5 });
    const b = await nuevoProducto({ decimal: true, stock: 20, precio: 2.99 });
    const d = await crear(cli, 'contado', [{ producto_id: a, cantidad: 3 }, { producto_id: b, cantidad: 0.333 }], 'Entregar temprano');
    assert.match(d.numero, /^PED-\d{6,}$/);
    assert.equal(d.estado, 'pendiente');
    assert.equal(d.cancelable, true);
    assert.equal(d.tipo_pago, 'contado');
    assert.equal(d.observacion, 'Entregar temprano');
    assert.equal(d.lineas.length, 2);
    assert.deepEqual(d.lineas.map((l) => l.producto_id), [a, b]);
    assert.equal(d.lineas[0].subtotal, 7.5);
    assert.equal(d.lineas[1].subtotal, 1); // 0,333 x 2,99 = 0,99567 -> 1,00
    assert.equal(d.total, 8.5);
    assert.equal(d.historial.length, 1);
    assert.equal(d.historial[0].estado_anterior, null);
    assert.equal(d.historial[0].estado_nuevo, 'pendiente');
    assert.equal(d.historial[0].motivo, null);
    assert.equal(d.historial[0].usuario_id, adminId);
    assert.match(d.fecha_pedido, /^\d{4}-\d{2}-\d{2}$/);
  });

  test('P4-05 stock 5 y pide 6: 409 con disponible 5 y sin filas nuevas (CA-03)', async () => {
    const cli = await nuevoCliente();
    const p = await nuevoProducto({ stock: 5 });
    const antes = await conteos();
    const e = await falla(crear(cli, 'contado', [{ producto_id: p, cantidad: 6 }]), 409, 'STOCK_INSUFICIENTE');
    assert.equal(e.detalles.disponible, 5);
    assert.equal(e.detalles.producto_id, p);
    assert.match(e.message, /Disponible: 5/);
    assert.deepEqual(await conteos(), antes);
  });

  test('P4-06 dos lineas insuficientes: un solo 409 con 2 lineas; mensaje de la primera en orden original', async () => {
    const cli = await nuevoCliente();
    const p1 = await nuevoProducto({ stock: 5 });
    const p2 = await nuevoProducto({ stock: 2 });
    const p3 = await nuevoProducto({ stock: 50 });
    // Orden original: p2 primero (id mayor), luego p3 (ok), luego p1.
    const e = await falla(crear(cli, 'contado', [
      { producto_id: p2, cantidad: 3 }, { producto_id: p3, cantidad: 1 }, { producto_id: p1, cantidad: 9 },
    ]), 409, 'STOCK_INSUFICIENTE');
    assert.equal(e.detalles.lineas.length, 2);
    assert.deepEqual(e.detalles.lineas.map((l) => l.producto_id), [p2, p1]);
    assert.equal(e.detalles.producto_id, p2);
    assert.equal(e.detalles.disponible, 2);
    assert.deepEqual(Object.keys(e.detalles.lineas[0]).sort(),
      ['disponible', 'producto_id', 'producto_nombre', 'solicitado', 'unidad_abreviatura']);
    assert.equal(e.detalles.lineas[1].solicitado, 9);
    assert.match(e.message, /^Stock insuficiente\. Disponible: 2 u/);
  });

  test('P4-07 stock comprometido: B solo puede pedir lo disponible y tras cancelar A si puede', async () => {
    const cli = await nuevoCliente();
    const p = await nuevoProducto({ stock: 10 });
    const a = await crear(cli, 'contado', [{ producto_id: p, cantidad: 6 }]);
    const e = await falla(crear(cli, 'contado', [{ producto_id: p, cantidad: 6 }]), 409, 'STOCK_INSUFICIENTE');
    assert.equal(e.detalles.disponible, 4);
    const v = await disponibleDe(p);
    assert.equal(v.stock_comprometido, 6);
    assert.equal(v.stock_disponible, 4);
    await S.cancelarPedido(adminId, a.id, 'Cliente desistio');
    const b = await crear(cli, 'contado', [{ producto_id: p, cantidad: 6 }]);
    assert.equal(b.estado, 'pendiente');
  });

  test('P4-08 con lotes: vendible 5 y vencido 3, pide 6 -> disponible 5', async () => {
    const cli = await nuevoCliente();
    const p = await nuevoProducto({ stock: 8, cat: categoriaLotes });
    await query(
      `INSERT INTO lotes (producto_id, codigo_lote, fecha_caducidad, cantidad_ingresada, cantidad_disponible)
       VALUES (?, 'V1', '2099-01-01', 5, 5), (?, 'X1', '2020-01-01', 3, 3)`, [p, p]);
    const e = await falla(crear(cli, 'contado', [{ producto_id: p, cantidad: 6 }]), 409, 'STOCK_INSUFICIENTE');
    assert.equal(e.detalles.disponible, 5);
    const ok = await crear(cli, 'contado', [{ producto_id: p, cantidad: 5 }]);
    assert.equal(ok.estado, 'pendiente');
  });

  test('P4-09 credito: limite 50 y total 60 -> 409 CREDITO_INSUFICIENTE sin filas (CA-04)', async () => {
    const cli = await nuevoCliente({ limite: 50 });
    const p = await nuevoProducto({ stock: 100, precio: 10 });
    const antes = await conteos();
    const e = await falla(crear(cli, 'credito', [{ producto_id: p, cantidad: 6 }]), 409, 'CREDITO_INSUFICIENTE');
    assert.equal(e.detalles.limite_credito, 50);
    assert.equal(e.detalles.monto, 60);
    assert.deepEqual(await conteos(), antes);
  });

  test('P4-10 limite 100: 60 ok y luego 50 -> 409; saldo 60', async () => {
    const cli = await nuevoCliente({ limite: 100 });
    const p = await nuevoProducto({ stock: 100, precio: 10 });
    await crear(cli, 'credito', [{ producto_id: p, cantidad: 6 }]);
    assert.equal((await obtenerEstadoCredito(null, cli)).saldo_pendiente, 60);
    await falla(crear(cli, 'credito', [{ producto_id: p, cantidad: 5 }]), 409, 'CREDITO_INSUFICIENTE');
  });

  test('P4-11 limite 0: credito 409 y contado 201', async () => {
    const cli = await nuevoCliente({ limite: 0 });
    const p = await nuevoProducto({ stock: 100, precio: 1 });
    await falla(crear(cli, 'credito', [{ producto_id: p, cantidad: 1 }]), 409, 'CREDITO_INSUFICIENTE');
    const d = await crear(cli, 'contado', [{ producto_id: p, cantidad: 1 }]);
    assert.equal(d.estado, 'pendiente');
  });

  test('P4-12 cancelar un pedido a credito con motivo: historial de 2 filas con usuario y motivo', async () => {
    const cli = await nuevoCliente();
    const p = await nuevoProducto({ stock: 10 });
    const d = await crear(cli, 'credito', [{ producto_id: p, cantidad: 2 }]);
    const c = await S.cancelarPedido(adminId, d.id, '  Cliente desistio  ');
    assert.equal(c.estado, 'cancelado');
    assert.equal(c.cancelable, false);
    assert.equal(c.historial.length, 2);
    assert.equal(c.historial[1].estado_anterior, 'pendiente');
    assert.equal(c.historial[1].estado_nuevo, 'cancelado');
    assert.equal(c.historial[1].motivo, 'Cliente desistio');
    assert.equal(c.historial[1].usuario_id, adminId);
    assert.equal((await obtenerEstadoCredito(null, cli)).saldo_pendiente, 0);
  });

  test('cancelar sin motivo: 400 VALIDACION en motivo y el pedido sigue pendiente', async () => {
    const cli = await nuevoCliente();
    const p = await nuevoProducto({ stock: 10 });
    const d = await crear(cli, 'contado', [{ producto_id: p, cantidad: 1 }]);
    for (const m of [undefined, '', '   ', null]) {
      const e = await falla(S.cancelarPedido(adminId, d.id, m), 400, 'VALIDACION');
      assert.equal(e.errores[0].campo, 'motivo');
    }
    assert.equal((await S.obtenerDetalle(d.id)).estado, 'pendiente');
    await falla(S.cancelarPedido(adminId, 999999999, 'Motivo valido'), 404, 'PEDIDO_NO_ENCONTRADO');
  });

  test('P4-13 cancelar cancelado, despachado y entregado: 409 PEDIDO_NO_CANCELABLE con estado', async () => {
    const cli = await nuevoCliente();
    const p = await nuevoProducto({ stock: 50 });
    for (const estado of ['cancelado', 'despachado', 'entregado']) {
      const d = await crear(cli, 'contado', [{ producto_id: p, cantidad: 1 }]);
      await query('UPDATE pedidos SET estado = ? WHERE id = ?', [estado, d.id]);
      const e = await falla(S.cancelarPedido(adminId, d.id, 'Motivo valido'), 409, 'PEDIDO_NO_CANCELABLE');
      assert.equal(e.detalles.estado, estado);
      assert.equal(e.message, 'Solo un pedido pendiente puede cancelarse.');
      assert.equal((await S.obtenerDetalle(d.id)).historial.length, 1);
    }
  });

  test('P4-14 dos cancelaciones simultaneas: una ok, una 409 e historial de exactamente 2', async () => {
    const cli = await nuevoCliente();
    const p = await nuevoProducto({ stock: 10 });
    const d = await crear(cli, 'contado', [{ producto_id: p, cantidad: 1 }]);
    const r = await Promise.allSettled([
      S.cancelarPedido(adminId, d.id, 'Primera cancelacion'), S.cancelarPedido(adminId, d.id, 'Segunda cancelacion'),
    ]);
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
    const rech = r.filter((x) => x.status === 'rejected');
    assert.equal(rech.length, 1);
    assert.equal(rech[0].reason.codigo, 'PEDIDO_NO_CANCELABLE');
    assert.equal((await S.obtenerDetalle(d.id)).historial.length, 2);
  });

  test('P4-15 dos pedidos simultaneos 6+6 con stock 10: uno 201 y otro 409; comprometido 6', async () => {
    const cli = await nuevoCliente();
    const p = await nuevoProducto({ stock: 10 });
    const r = await Promise.allSettled([
      crear(cli, 'contado', [{ producto_id: p, cantidad: 6 }]), crear(cli, 'contado', [{ producto_id: p, cantidad: 6 }]),
    ]);
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
    const rech = r.filter((x) => x.status === 'rejected');
    assert.equal(rech.length, 1);
    assert.equal(rech[0].reason.codigo, 'STOCK_INSUFICIENTE');
    assert.equal((await disponibleDe(p)).stock_comprometido, 6);
  });

  test('P4-16 dos creditos simultaneos que juntos superan el limite: uno 201 y otro 409', async () => {
    const cli = await nuevoCliente({ limite: 100 });
    const p1 = await nuevoProducto({ stock: 100, precio: 10 });
    const p2 = await nuevoProducto({ stock: 100, precio: 10 });
    const r = await Promise.allSettled([
      crear(cli, 'credito', [{ producto_id: p1, cantidad: 6 }]), crear(cli, 'credito', [{ producto_id: p2, cantidad: 6 }]),
    ]);
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal(r.find((x) => x.status === 'rejected').reason.codigo, 'CREDITO_INSUFICIENTE');
    assert.equal((await obtenerEstadoCredito(null, cli)).saldo_pendiente, 60);
  });

  test('P4-17 tienda inexistente (404) e inactiva (409)', async () => {
    const p = await nuevoProducto({ stock: 10 });
    await falla(crear(999999999, 'contado', [{ producto_id: p, cantidad: 1 }]), 404, 'CLIENTE_NO_ENCONTRADO');
    const inactiva = await nuevoCliente({ estado: 'inactivo' });
    await falla(crear(inactiva, 'contado', [{ producto_id: p, cantidad: 1 }]), 409, 'CLIENTE_INACTIVO');
    await falla(crear(inactiva, 'credito', [{ producto_id: p, cantidad: 1 }]), 409, 'CLIENTE_INACTIVO');
  });

  test('P4-18 producto inexistente (404) e inactivo (409) con producto_id en detalles', async () => {
    const cli = await nuevoCliente();
    const ok = await nuevoProducto({ stock: 10 });
    const inactivo = await nuevoProducto({ stock: 10, estado: 'inactivo' });
    const e1 = await falla(crear(cli, 'contado', [{ producto_id: ok, cantidad: 1 }, { producto_id: 999999999, cantidad: 1 }]),
      404, 'PRODUCTO_NO_ENCONTRADO');
    assert.equal(e1.detalles.producto_id, 999999999);
    const e2 = await falla(crear(cli, 'contado', [{ producto_id: inactivo, cantidad: 1 }]), 409, 'PRODUCTO_INACTIVO');
    assert.equal(e2.detalles.producto_id, inactivo);
    assert.match(e2.message, /está inactivo y no puede pedirse\.$/);
  });

  test('decimales en unidad entera: 400 en lineas[i].cantidad con el indice original', async () => {
    const cli = await nuevoCliente();
    const entera = await nuevoProducto({ stock: 10 });
    const dec = await nuevoProducto({ decimal: true, stock: 10 });
    const antes = await conteos();
    // La linea entera esta en el indice 1, aunque su id es menor que el del producto decimal.
    const e = await falla(crear(cli, 'contado', [{ producto_id: dec, cantidad: 1.5 }, { producto_id: entera, cantidad: 1.5 }]),
      400, 'VALIDACION');
    assert.equal(e.errores[0].campo, 'lineas[1].cantidad');
    assert.deepEqual(await conteos(), antes);
  });

  test('total redondeado a 0,00 (0,001 x 4,99): 400 VALIDACION en lineas, en contado y en credito, sin filas', async () => {
    const cli = await nuevoCliente({ limite: 100 });
    const p = await nuevoProducto({ decimal: true, stock: 10, precio: 4.99 });
    const antes = await conteos();
    for (const tipo of ['contado', 'credito']) {
      const e = await falla(crear(cli, tipo, [{ producto_id: p, cantidad: 0.001 }]), 400, 'VALIDACION');
      assert.equal(e.errores[0].campo, 'lineas');
      assert.equal(e.errores[0].mensaje, 'El total del pedido debe ser mayor que cero.');
    }
    assert.deepEqual(await conteos(), antes);
  });

  test('P4-20 el precio cambia despues: el pedido conserva precio y total', async () => {
    const cli = await nuevoCliente();
    const p = await nuevoProducto({ stock: 10, precio: 4 });
    const d = await crear(cli, 'contado', [{ producto_id: p, cantidad: 2 }]);
    await query('UPDATE productos SET precio_venta = 9 WHERE id = ?', [p]);
    const r = await S.obtenerDetalle(d.id);
    assert.equal(r.total, 8);
    assert.equal(r.lineas[0].precio_unitario, 4);
    assert.equal(r.lineas[0].subtotal, 8);
  });

  test('P4-26 cambiarEstado: pendiente a despachado a entregado con historial; entregado a cancelado es 409', async () => {
    const cli = await nuevoCliente();
    const p = await nuevoProducto({ stock: 10 });
    const d = await crear(cli, 'contado', [{ producto_id: p, cantidad: 1 }]);
    await conTransaccion((c) => S.cambiarEstado(c, d.id, 'despachado', { usuarioId: adminId }));
    await conTransaccion((c) => S.cambiarEstado(c, d.id, 'entregado', { usuarioId: adminId, motivo: 'Recibido' }));
    const r = await S.obtenerDetalle(d.id);
    assert.equal(r.estado, 'entregado');
    assert.deepEqual(r.historial.map((h) => [h.estado_anterior, h.estado_nuevo]),
      [[null, 'pendiente'], ['pendiente', 'despachado'], ['despachado', 'entregado']]);
    assert.equal(r.historial[2].motivo, 'Recibido');
    const e = await falla(conTransaccion((c) => S.cambiarEstado(c, d.id, 'cancelado', { usuarioId: adminId })),
      409, 'TRANSICION_NO_PERMITIDA');
    assert.deepEqual(e.detalles, { estado_actual: 'entregado', estado_solicitado: 'cancelado' });
    await falla(conTransaccion((c) => S.cambiarEstado(c, 999999999, 'despachado', { usuarioId: adminId })), 404, 'PEDIDO_NO_ENCONTRADO');
    assert.equal((await S.obtenerDetalle(d.id)).historial.length, 3);
  });

  test('P4-28 crear y cancelar no cambian stock_actual ni crean movimientos', async () => {
    const cli = await nuevoCliente();
    const p = await nuevoProducto({ stock: 10 });
    const movs = async () => (await query('SELECT COUNT(*) AS n FROM movimientos_inventario WHERE producto_id = ?', [p]))[0].n;
    const d = await crear(cli, 'contado', [{ producto_id: p, cantidad: 4 }]);
    assert.equal(await stockDe(p), 10);
    assert.equal(await movs(), 0);
    await S.cancelarPedido(adminId, d.id, 'Cancelado por prueba');
    assert.equal(await stockDe(p), 10);
    assert.equal(await movs(), 0);
  });

  test('obtenerDetalle 404 y listarPedidos con filtros y paginacion', async () => {
    await falla(S.obtenerDetalle(999999999), 404, 'PEDIDO_NO_ENCONTRADO');
    const cli = await nuevoCliente();
    const p = await nuevoProducto({ stock: 50 });
    const a = await crear(cli, 'contado', [{ producto_id: p, cantidad: 1 }]);
    const b = await crear(cli, 'credito', [{ producto_id: p, cantidad: 1 }]);
    const r = await S.listarPedidos({ cliente_id: cli, pagina: 1, limite: 1 });
    assert.equal(r.total, 2);
    assert.equal(r.pagina, 1);
    assert.equal(r.limite, 1);
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].id, b.id);
    const c = await S.listarPedidos({ cliente_id: cli, tipo_pago: 'contado' });
    assert.deepEqual(c.items.map((x) => x.id), [a.id]);
    assert.equal(c.limite, 20);
  });
});
