'use strict';
// Pruebas del servicio de cobros del Modulo 6 (B5) contra la BD, sin servidor HTTP: reglas de abonos y anulaciones,
// cobro al confirmar la entrega (los dos modos de COBRO_CONTADO_OBLIGATORIO), cuentas por cobrar y concurrencia.
// Las pruebas de concurrencia usan varias conexiones, asi que los datos se confirman: llevan la marca T<EJECUCION> y se
// borran al final (pagos primero), como en las demas suites.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { pool, query, conTransaccion } = require('../src/config/db');
const { hoyNegocio, sumarDias } = require('../src/utils/fechas');
const Pedido = require('../src/models/pedido.model');
const Pago = require('../src/models/pago.model');
const S = require('../src/services/cobros.service');

const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
let contador = 0;
let adminId;
let repId;
const unico = (e) => `${MARCA} ${e} ${++contador}`;
const hoy = hoyNegocio();

async function tienda({ limite = 500, estado = 'activo' } = {}) {
  return (await query(
    "INSERT INTO clientes (nombre, contacto, telefono, direccion, limite_credito, creado_por, estado) VALUES (?, 'Ana', '0999990108', 'Calle 1', ?, ?, ?)",
    [unico('Tienda'), limite, adminId, estado])).insertId;
}

// Entrega a las 03:30 UTC del 21/11 = 22:30 del 20/11 en Ecuador: el dia de la entrega es el 20/11.
async function pedido(clienteId, { tipo = 'credito', total = 100, estado = 'entregado', fecha = '2026-11-18', entregadoEn = '2026-11-21 03:30:00' } = {}) {
  return (await query(
    `INSERT INTO pedidos (cliente_id, tipo_pago, total, fecha_pedido, creado_por, estado, entregado_en)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [clienteId, tipo, total, fecha, adminId, estado, estado === 'entregado' ? entregadoEn : null])).insertId;
}

const abonar = (pedidoId, monto, extra = {}) => S.registrarPago(adminId, { pedido_id: pedidoId, monto, ...extra });
const filasPago = async (pedidoId) => Number((await query('SELECT COUNT(*) AS n FROM pagos WHERE pedido_id = ?', [pedidoId]))[0].n);

async function falla(promesa, estado, codigo) {
  try {
    await promesa;
  } catch (err) {
    assert.equal(err.estado, estado, `estado ${err.estado} ${err.codigo} ${err.message}`);
    assert.equal(err.codigo, codigo);
    return err;
  }
  assert.fail(`Se esperaba ${codigo}`);
  return null;
}
const campos = (err) => err.errores.map((e) => e.campo);

/** Cobro al confirmar, dentro de una transaccion como la de confirmarEntrega (pedido bloqueado y pasado a entregado). */
async function confirmarConCobro(pedidoId, cobro, opciones = {}) {
  return conTransaccion(async (cx) => {
    const p = await Pedido.bloquear(pedidoId, cx);
    await Pedido.actualizarEstado(pedidoId, 'despachado', 'entregado', cx);
    return S.registrarCobroEntrega(cx, { pedido: p, repartidorId: repId, cobro, ...opciones });
  });
}
const estadoDe = async (id) => (await query('SELECT estado FROM pedidos WHERE id = ?', [id]))[0].estado;

describe('Modulo 6 (B5): servicio de cobros', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    const u = await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]);
    assert.ok(u[0], 'No existe el usuario administrador de pruebas');
    adminId = u[0].id;
    repId = (await query("INSERT INTO usuarios (nombre, correo, contrasena_hash, rol) VALUES (?, ?, 'x', 'repartidor')",
      [unico('Repartidor'), `${MARCA.toLowerCase()}r@prueba.local`])).insertId;
  });

  after(async () => {
    try {
      const marca = `${MARCA}%`;
      const ped = '(SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?))';
      await query(`DELETE FROM pagos WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM pedido_estados WHERE pedido_id IN ${ped}`, [marca]);
      await query('DELETE FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?)', [marca]);
      await query('DELETE FROM clientes WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM usuarios WHERE id = ?', [repId]);
    } finally {
      await pool.end();
    }
  });

  test('P6-03 abono de 40 sobre 100: pago PAG-, pedido pagado 40 / saldo 60, saldo de la tienda baja (RF-40, RF-41, CA-07)', async () => {
    const t = await tienda({ limite: 150 });
    const p = await pedido(t);
    const r = await abonar(p, 40, { observacion: 'efectivo en tienda' });
    assert.deepEqual(Object.keys(r), ['pago', 'pedido', 'tienda']);
    assert.match(r.pago.numero, /^PAG-\d{6,}$/);
    assert.equal(r.pago.tipo, 'abono');
    assert.equal(r.pago.monto, 40);
    assert.equal(r.pago.fecha_pago, hoy);
    assert.equal(r.pago.metodo, 'efectivo');
    assert.equal(r.pago.cobrado_por, adminId);
    assert.deepEqual(r.pedido, { pedido_id: p, numero: Pedido.formatearNumero(p), tipo_pago: 'credito', total: 100, pagado: 40, saldo: 60, abonable: true });
    assert.deepEqual(r.tienda, { cliente_id: t, saldo_pendiente: 60, credito_disponible: 90, credito_excedido: false });
  });

  test('P6-04 / P6-05 RF-42: 60,01 sobre saldo 60 -> 409 sin fila; 60 exacto pasa; luego 0,01 -> 409 sin saldo (TP-06)', async () => {
    const p = await pedido(await tienda());
    await abonar(p, 40);
    const err = await falla(abonar(p, 60.01), 409, 'ABONO_EXCEDE_SALDO');
    assert.equal(err.message, 'El abono supera el saldo pendiente del pedido. Saldo: $60.00.');
    assert.deepEqual(err.detalles, { pedido_id: p, saldo_pedido: 60, monto: 60.01 });
    assert.equal(await filasPago(p), 1);
    const r = await abonar(p, 60);
    assert.deepEqual([r.pedido.saldo, r.pedido.abonable], [0, false]);
    const err2 = await falla(abonar(p, 0.01), 409, 'ABONO_EXCEDE_SALDO');
    assert.equal(err2.message, 'El pedido no tiene saldo pendiente.');
    assert.equal(await filasPago(p), 2);
  });

  test('montos sumados sin error de coma flotante: 0,1 + 0,2 cubren un saldo de 0,30', async () => {
    const p = await pedido(await tienda(), { total: 0.3 });
    await abonar(p, 0.1);
    const r = await abonar(p, 0.2);
    assert.deepEqual([r.pedido.pagado, r.pedido.saldo], [0.3, 0]);
  });

  test('P6-07 D3: contado, pendiente, despachado y cancelado -> 409 PEDIDO_NO_ABONABLE con estado y tipo; 404 si no existe', async () => {
    const t = await tienda();
    const casos = [
      [{ tipo: 'contado' }, 'Los pedidos al contado se cobran al entregar.'],
      [{ estado: 'pendiente' }, 'Solo se registran abonos a pedidos a crédito ya entregados.'],
      [{ estado: 'despachado' }, 'Solo se registran abonos a pedidos a crédito ya entregados.'],
      [{ estado: 'cancelado' }, 'Solo se registran abonos a pedidos a crédito ya entregados.'],
    ];
    for (const [opc, mensaje] of casos) {
      const p = await pedido(t, opc);
      const err = await falla(abonar(p, 1), 409, 'PEDIDO_NO_ABONABLE');
      assert.equal(err.message, mensaje);
      assert.deepEqual(err.detalles, { estado: opc.estado ?? 'entregado', tipo_pago: opc.tipo ?? 'credito' });
      assert.equal(await filasPago(p), 0);
    }
    await falla(abonar(999999999, 1), 404, 'PEDIDO_NO_ENCONTRADO');
  });

  test('P6-08 fecha: no anterior al dia de la entrega en hora de Ecuador, no futura; omitida = hoy', async () => {
    const p = await pedido(await tienda());
    const err = await falla(abonar(p, 1, { fecha_pago: '2026-11-19' }), 400, 'VALIDACION');
    assert.deepEqual(err.errores, [{ campo: 'fecha_pago', mensaje: 'La fecha del pago no puede ser anterior a la entrega del pedido (20/11/2026).' }]);
    assert.equal((await abonar(p, 1, { fecha_pago: '2026-11-20' })).pago.fecha_pago, '2026-11-20'); // 22:30 del 20/11 en Ecuador
    assert.deepEqual(campos(await falla(abonar(p, 1, { fecha_pago: sumarDias(hoy, 1) }), 400, 'VALIDACION')), ['fecha_pago']);
    assert.equal((await abonar(p, 1)).pago.fecha_pago, hoy);
  });

  test('fecha minima de pedidos antiguos: historial "entregado" y, si falta, la fecha del pedido', async () => {
    const t = await tienda();
    const conHistorial = await pedido(t, { entregadoEn: null });
    await query('UPDATE pedidos SET entregado_en = NULL WHERE id = ?', [conHistorial]);
    await query("INSERT INTO pedido_estados (pedido_id, estado_anterior, estado_nuevo, usuario_id, creado_en) VALUES (?, 'despachado', 'entregado', ?, '2026-11-25 15:00:00')", [conHistorial, adminId]);
    const e1 = await falla(abonar(conHistorial, 1, { fecha_pago: '2026-11-24' }), 400, 'VALIDACION');
    assert.match(e1.errores[0].mensaje, /25\/11\/2026/);
    const sinNada = await pedido(t, { fecha: '2026-11-10' });
    await query('UPDATE pedidos SET entregado_en = NULL WHERE id = ?', [sinNada]);
    const e2 = await falla(abonar(sinNada, 1, { fecha_pago: '2026-11-09' }), 400, 'VALIDACION');
    assert.match(e2.errores[0].mensaje, /10\/11\/2026/);
    assert.equal((await abonar(sinNada, 1, { fecha_pago: '2026-11-10' })).pago.fecha_pago, '2026-11-10');
  });

  test('D7: transferencia exige comprobante; se guarda recortado', async () => {
    const p = await pedido(await tienda());
    const err = await falla(abonar(p, 5, { metodo: 'transferencia' }), 400, 'VALIDACION');
    assert.deepEqual(campos(err), ['comprobante']);
    const r = await abonar(p, 5, { metodo: 'transferencia', comprobante: '  TRX-778899 ' });
    assert.deepEqual([r.pago.metodo, r.pago.comprobante], ['transferencia', 'TRX-778899']);
  });

  test('P6-09 el servicio valida otra vez: campos no permitidos, monto invalido y cuerpo no objeto', async () => {
    const p = await pedido(await tienda());
    const e1 = await falla(S.registrarPago(adminId, { pedido_id: p, monto: 5, tipo: 'contado', cobrado_por: 1, estado: 'anulado' }), 400, 'VALIDACION');
    assert.deepEqual(campos(e1).sort(), ['cobrado_por', 'estado', 'tipo']);
    for (const monto of [0, -1, 1.005, '10', null]) {
      assert.deepEqual(campos(await falla(abonar(p, monto), 400, 'VALIDACION')), ['monto'], String(monto));
    }
    await falla(S.registrarPago(adminId, null), 400, 'VALIDACION');
    assert.equal(await filasPago(p), 0);
  });

  test('P6-10 D12: una tienda inactiva con saldo puede seguir pagando', async () => {
    const t = await tienda({ estado: 'inactivo' });
    const p = await pedido(t);
    assert.equal((await abonar(p, 10)).pedido.saldo, 90);
  });

  test('P6-11 / P6-12 anular: el saldo vuelve a subir, queda quien/cuando/motivo; ya anulado, contado y 404', async () => {
    const t = await tienda({ limite: 100 });
    const p = await pedido(t);
    const { pago } = await abonar(p, 40);
    const r = await S.anularPago(adminId, pago.id, { motivo: '  Digitado dos veces ' });
    assert.equal(r.pago.estado, 'anulado');
    assert.equal(r.pago.anulado_por, adminId);
    assert.equal(r.pago.motivo_anulacion, 'Digitado dos veces');
    assert.ok(r.pago.anulado_en instanceof Date);
    assert.deepEqual([r.pedido.pagado, r.pedido.saldo, r.pedido.abonable], [0, 100, true]);
    assert.deepEqual([r.tienda.saldo_pendiente, r.tienda.credito_disponible], [100, 0]);
    const e = await falla(S.anularPago(adminId, pago.id, { motivo: 'otra vez' }), 409, 'PAGO_YA_ANULADO');
    assert.equal(e.message, 'Este pago ya estaba anulado.');
    const contado = await pedido(t, { tipo: 'contado', total: 12 });
    const pc = await Pago.crear({ pedido_id: contado, tipo: 'contado', monto: 12, metodo: 'efectivo', fecha_pago: hoy, cobrado_por: repId });
    const e2 = await falla(S.anularPago(adminId, pc, { motivo: 'no pago' }), 409, 'PAGO_NO_ANULABLE');
    assert.equal(e2.message, 'Los cobros al contado no se anulan.');
    await falla(S.anularPago(adminId, 999999999, { motivo: 'abc' }), 404, 'PAGO_NO_ENCONTRADO');
    for (const cuerpo of [{}, { motivo: 'ab' }, { motivo: 'a'.repeat(256) }, { motivo: 'valido', extra: 1 }]) {
      await falla(S.anularPago(adminId, pago.id, cuerpo), 400, 'VALIDACION');
    }
  });

  test('anular puede dejar la tienda por encima de su limite: credito_excedido (D5)', async () => {
    const t = await tienda({ limite: 100 });
    const p = await pedido(t);
    const { pago } = await abonar(p, 50);
    await query("UPDATE clientes SET limite_credito = 60 WHERE id = ?", [t]);
    const r = await S.anularPago(adminId, pago.id, { motivo: 'cheque rebotado' });
    assert.deepEqual([r.tienda.saldo_pendiente, r.tienda.credito_disponible, r.tienda.credito_excedido], [100, 0, true]);
  });

  test('P6-20 / P6-21 contado al confirmar, modo estricto (por defecto): sin cobro 400 y rollback; total exacto crea el pago', async () => {
    const t = await tienda();
    const p = await pedido(t, { tipo: 'contado', total: 25.5, estado: 'despachado' });
    const e1 = await falla(confirmarConCobro(p, undefined), 400, 'VALIDACION');
    assert.deepEqual(e1.errores, [{ campo: 'cobro', mensaje: 'Indique el cobro de este pedido al contado: $25.50.' }]);
    assert.equal(await estadoDe(p), 'despachado'); // rollback
    const e2 = await falla(confirmarConCobro(p, { monto: 25 }), 400, 'VALIDACION');
    assert.deepEqual(e2.errores, [{ campo: 'cobro.monto', mensaje: 'En un pedido al contado se cobra el total: $25.50.' }]);
    assert.deepEqual([await estadoDe(p), await filasPago(p)], ['despachado', 0]);
    const id = await confirmarConCobro(p, { monto: 25.5, metodo: 'transferencia', comprobante: 'TRX-55' });
    const pg = await Pago.buscarPorId(id);
    assert.deepEqual([pg.tipo, pg.monto, pg.metodo, pg.comprobante, pg.cobrado_por, pg.fecha_pago, pg.observacion],
      ['contado', 25.5, 'transferencia', 'TRX-55', repId, hoy, null]);
    assert.equal(await estadoDe(p), 'entregado');
  });

  test('contado al confirmar, modo transicion (COBRO_CONTADO_OBLIGATORIO=false): sin cobro se registra el total marcado', async () => {
    const p = await pedido(await tienda(), { tipo: 'contado', total: 18, estado: 'despachado' });
    const id = await confirmarConCobro(p, undefined, { obligatorio: false });
    const pg = await Pago.buscarPorId(id);
    assert.deepEqual([pg.tipo, pg.monto, pg.metodo, pg.observacion], ['contado', 18, 'efectivo', 'Cobro registrado sin datos de la app (transición M6)']);
    // Aun en transicion, un monto distinto del total se rechaza.
    const p2 = await pedido(await tienda(), { tipo: 'contado', total: 18, estado: 'despachado' });
    await falla(confirmarConCobro(p2, { monto: 17 }, { obligatorio: false }), 400, 'VALIDACION');
  });

  test('P6-22 credito al confirmar: abono opcional de 30 / sin cobro / 100,01 -> 409 y rollback (RF-44, RF-42)', async () => {
    const t = await tienda();
    const p1 = await pedido(t, { estado: 'despachado' });
    const id = await confirmarConCobro(p1, { monto: 30 });
    assert.deepEqual([(await Pago.buscarPorId(id)).tipo, await Pago.pagadoDePedido(p1)], ['abono', 30]);
    const p2 = await pedido(t, { estado: 'despachado' });
    assert.equal(await confirmarConCobro(p2, undefined), null);
    assert.deepEqual([await estadoDe(p2), await filasPago(p2)], ['entregado', 0]);
    const p3 = await pedido(t, { estado: 'despachado' });
    const err = await falla(confirmarConCobro(p3, { monto: 100.01 }), 409, 'ABONO_EXCEDE_SALDO');
    assert.equal(err.detalles.saldo_pedido, 100);
    assert.deepEqual([await estadoDe(p3), await filasPago(p3)], ['despachado', 0]);
    const p4 = await pedido(t, { estado: 'despachado' });
    assert.deepEqual(campos(await falla(confirmarConCobro(p4, { monto: 5, metodo: 'transferencia' }), 400, 'VALIDACION')), ['cobro.comprobante']);
  });

  test('un segundo cobro de contado del mismo pedido -> 409 COBRO_YA_REGISTRADO (indice del 06b)', async () => {
    const p = await pedido(await tienda(), { tipo: 'contado', total: 9 });
    await Pago.crear({ pedido_id: p, tipo: 'contado', monto: 9, metodo: 'efectivo', fecha_pago: hoy, cobrado_por: repId });
    await falla(conTransaccion(async (cx) => S.registrarCobroEntrega(cx, {
      pedido: await Pedido.bloquear(p, cx), repartidorId: repId, cobro: { monto: 9 },
    })), 409, 'COBRO_YA_REGISTRADO');
    assert.equal(await filasPago(p), 1);
  });

  test('P6-26 dos abonos simultaneos de 40 sobre saldo 60: uno entra y el otro 409; suma 40', async () => {
    const p = await pedido(await tienda());
    await abonar(p, 40);
    const r = await Promise.allSettled([abonar(p, 40), abonar(p, 40)]);
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
    const rechazo = r.find((x) => x.status === 'rejected').reason;
    assert.equal(rechazo.codigo, 'ABONO_EXCEDE_SALDO');
    assert.equal(rechazo.detalles.saldo_pedido, 20);
    assert.equal(await Pago.pagadoDePedido(p), 80);
  });

  test('P6-27 abono y anulacion simultaneos en el mismo pedido: sin deadlock y estado coherente', async () => {
    for (let i = 0; i < 5; i++) {
      const p = await pedido(await tienda());
      const { pago } = await abonar(p, 70);
      const r = await Promise.allSettled([abonar(p, 50), S.anularPago(adminId, pago.id, { motivo: 'prueba concurrente' })]);
      for (const x of r) {
        if (x.status === 'rejected') {
          assert.notEqual(x.reason.code, 'ER_LOCK_DEADLOCK');
          assert.equal(x.reason.codigo, 'ABONO_EXCEDE_SALDO', x.reason.message);
        }
      }
      assert.equal(r[1].status, 'fulfilled'); // la anulacion siempre entra
      const pagado = await Pago.pagadoDePedido(p);
      // Si el abono fue primero, 70 + 50 > 100 -> 409 y queda 0; si la anulacion fue primero, entra el de 50.
      assert.ok([0, 50].includes(pagado), `pagado ${pagado}`);
      assert.ok(pagado <= 100);
    }
  });

  test('P6-16 / P6-17 cuentas por cobrar y cuenta de una tienda (RF-43)', async () => {
    const t = await tienda({ limite: 80 });
    const e = await pedido(t, { fecha: sumarDias(hoy, -10), entregadoEn: null });
    await query('UPDATE pedidos SET entregado_en = UTC_TIMESTAMP() WHERE id = ?', [e]);
    await pedido(t, { total: 30, estado: 'despachado', fecha: sumarDias(hoy, -2) });
    await abonar(e, 40);
    const nombre = (await query('SELECT nombre FROM clientes WHERE id = ?', [t]))[0].nombre;
    const c = await S.cuentasPorCobrar({ buscar: nombre });
    assert.equal(c.items.length, 1);
    const i = c.items[0];
    assert.deepEqual([i.saldo_pendiente, i.saldo_exigible, i.saldo_por_entregar], [90, 60, 30]);
    assert.deepEqual([i.credito_disponible, i.credito_excedido], [0, true]); // 90 > 80
    assert.equal(i.dias_antiguedad, 10);
    assert.equal(i.ultimo_pago, hoy);
    assert.deepEqual(c.resumen, { tiendas: 1, total_por_cobrar: 90, total_exigible: 60 });
    assert.deepEqual(campos(await falla(S.cuentasPorCobrar({ orden: 'x' }), 400, 'VALIDACION')), ['orden']);

    const cuenta = await S.cuentaDeTienda(t);
    assert.deepEqual(Object.keys(cuenta), ['tienda', 'resumen', 'pedidos', 'pagos_recientes']);
    assert.equal(cuenta.tienda.saldo_pendiente, 90);
    assert.deepEqual(cuenta.resumen, { saldo_exigible: 60, saldo_por_entregar: 30, pedidos_con_saldo: 2 });
    assert.deepEqual(cuenta.pedidos.map((x) => x.abonable), [true, false]);
    assert.equal(cuenta.pagos_recientes.length, 1);
    await falla(S.cuentaDeTienda(999999999), 404, 'CLIENTE_NO_ENCONTRADO');
  });

  test('P6-18 / P6-19 listarPagos, obtenerPago y resumenCobroPedido', async () => {
    const t = await tienda();
    const p = await pedido(t);
    const a = (await abonar(p, 10)).pago;
    await abonar(p, 15);
    await S.anularPago(adminId, a.id, { motivo: 'prueba' });
    const l = await S.listarPagos({ pedido_id: String(p) });
    assert.deepEqual([l.total, l.pagina, l.limite, l.resumen.total_valido], [2, 1, 20, 15]);
    assert.deepEqual(campos(await falla(S.listarPagos({ limite: '500' }), 400, 'VALIDACION')), ['limite']);
    assert.equal((await S.obtenerPago(a.id)).estado, 'anulado');
    await falla(S.obtenerPago(999999999), 404, 'PAGO_NO_ENCONTRADO');
    const fila = await Pedido.buscarPorId(p);
    assert.deepEqual(await S.resumenCobroPedido(fila), { tipo_pago: 'credito', total: 100, pagado: 15, saldo: 85, abonable: true });
  });
});
