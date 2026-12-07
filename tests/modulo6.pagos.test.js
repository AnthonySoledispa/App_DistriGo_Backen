'use strict';
// Pruebas del Modulo 6 (B7) por HTTP: /pagos y /cuentas-por-cobrar (administrador). RF-40 a RF-43, RB-03, RNF-01,
// RNF-03, CA-02, CA-07, TP-02, TP-06. Servidor propio en 3117. Requiere BD con scripts 00 a 06b y TEST_ADMIN_* en .env.
// Datos con marca T<EJECUCION> (repartidor temporal incluido), borrados al final (pagos primero).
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

const PUERTO = 3117;
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const CLAVE_TEMP = `Tmp${crypto.randomBytes(6).toString('hex')}!9`;
let servidor; let inicio; let contador = 0;
let adminId; let tokenAdmin; let rep; let rutaId;
const unico = (e) => `${MARCA} ${e} ${++contador}`;
const hoy = () => hoyNegocio();

const CLAVES_PAGO = ['id', 'numero', 'pedido_id', 'pedido_numero', 'cliente_id', 'cliente_nombre', 'tipo', 'monto', 'metodo',
  'comprobante', 'fecha_pago', 'observacion', 'cobrado_por', 'cobrado_por_nombre', 'cobrado_por_rol', 'estado', 'anulado_por',
  'anulado_por_nombre', 'anulado_en', 'motivo_anulacion', 'creado_en', 'tiene_archivo'].sort(); // R2-3: tiene_archivo

async function api(metodo, ruta, { token = tokenAdmin, cuerpo, crudo } = {}) {
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  let body;
  if (crudo !== undefined) { body = crudo; h['Content-Type'] = 'application/json'; }
  else if (cuerpo !== undefined) { body = JSON.stringify(cuerpo); h['Content-Type'] = 'application/json'; }
  const r = await fetch(`http://127.0.0.1:${PUERTO}/api${ruta}`, { method: metodo, headers: h, body });
  const texto = await r.text();
  let json = null;
  try { json = JSON.parse(texto); } catch { /* sin JSON */ }
  return { estado: r.status, json, texto };
}

async function iniciarServidor() {
  servidor = spawn(process.execPath, ['src/server.js'], {
    cwd: RAIZ,
    env: { ...process.env, PUERTO: String(PUERTO), HOST: '127.0.0.1', LOGIN_MAX_INTENTOS: '1000' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PUERTO}/api/salud`)).status === 200) return; } catch { /* aun no arranca */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('El servidor de pruebas no arranco');
}

async function login(correo, contrasena, cliente) {
  const r = await api('POST', '/auth/login', { token: null, cuerpo: { correo, contrasena, cliente } });
  assert.equal(r.estado, 200, r.texto);
  return r.json.data;
}

async function tienda({ limite = 1000, estado = 'activo', nombre } = {}) {
  return (await query(
    "INSERT INTO clientes (nombre, contacto, telefono, direccion, ruta_id, limite_credito, estado, creado_por) VALUES (?, 'Ana', '0991234567', 'Calle 1', ?, ?, ?, ?)",
    [nombre || unico('Tienda'), rutaId, limite, estado, adminId])).insertId;
}

/**
 * Pedido directo en BD (sin stock): estado y tipo dados. Los entregados quedan con entregado_en = ahora (dia de hoy en
 * Ecuador) salvo que se indique `entregadoHace` en dias.
 */
async function pedido(clienteId, { total = 100, tipo = 'credito', estado = 'entregado', fecha = hoy(), entregadoHace = 0 } = {}) {
  const id = (await query(
    `INSERT INTO pedidos (cliente_id, tipo_pago, total, fecha_pedido, creado_por, estado, entregado_en)
     VALUES (?, ?, ?, ?, ?, ?, IF(? = 'entregado', UTC_TIMESTAMP() - INTERVAL ? DAY, NULL))`,
    [clienteId, tipo, total, fecha, adminId, estado, estado, entregadoHace])).insertId;
  await query("INSERT INTO pedido_estados (pedido_id, estado_anterior, estado_nuevo, usuario_id) VALUES (?, NULL, 'pendiente', ?)", [id, adminId]);
  return id;
}

/** Pedido a credito DESPACHADO hoy al repartidor temporal (asignacion directa en BD, sin stock). */
let asigHoy; // una sola asignacion por ruta y dia (uq_asig_ruta_fecha)
async function despachadoAlRepartidor(clienteId, total) {
  const asig = asigHoy ??= (await query('INSERT INTO asignaciones_ruta (ruta_id, repartidor_id, fecha, creado_por) VALUES (?, ?, ?, ?)',
    [rutaId, rep.id, hoy(), adminId])).insertId;
  const id = await pedido(clienteId, { total, estado: 'despachado' });
  await query('UPDATE pedidos SET asignacion_id = ?, despachado_en = UTC_TIMESTAMP() WHERE id = ?', [asig, id]);
  return id;
}

const abonar = (cuerpo, token) => api('POST', '/pagos', { cuerpo, token });
const filasPago = async (pedidoId) => Number((await query('SELECT COUNT(*) AS n FROM pagos WHERE pedido_id = ?', [pedidoId]))[0].n);

describe('Modulo 6 (B7): /pagos y /cuentas-por-cobrar', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    inicio = Date.now();
    adminId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]))[0].id;
    rutaId = (await query('INSERT INTO rutas (nombre, estado) VALUES (?, ?)', [unico('Ruta'), 'activo'])).insertId;
    await iniciarServidor();
    tokenAdmin = (await login(process.env.TEST_ADMIN_CORREO, process.env.TEST_ADMIN_CONTRASENA, 'web')).token;
    const correo = `${MARCA.toLowerCase()}r@prueba.local`;
    const id = (await query("INSERT INTO usuarios (nombre, correo, contrasena_hash, rol) VALUES (?, ?, ?, 'repartidor')",
      [unico('Repartidor'), correo, await hashear(CLAVE_TEMP)])).insertId;
    rep = { id, token: (await login(correo, CLAVE_TEMP, 'movil')).token };
  });

  after(async () => {
    try {
      const marca = `${MARCA}%`;
      const ped = '(SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?))';
      await query(`DELETE FROM pagos WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM pedido_estados WHERE pedido_id IN ${ped}`, [marca]);
      await query('DELETE FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?)', [marca]);
      if (rep) await query('DELETE FROM asignaciones_ruta WHERE repartidor_id = ?', [rep.id]);
      await query('DELETE FROM clientes WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM rutas WHERE nombre LIKE ?', [marca]);
      if (rep) {
        await query('DELETE FROM sesiones WHERE usuario_id = ?', [rep.id]);
        await query('DELETE FROM usuarios WHERE id = ?', [rep.id]);
      }
      await query('DELETE FROM sesiones WHERE usuario_id = ? AND creada_en >= FROM_UNIXTIME(?)', [adminId, Math.floor(inicio / 1000) - 5]);
    } finally {
      await pool.end();
      if (servidor) servidor.kill();
    }
  });

  test('P6-01 / P6-02 repartidor -> 403 en todo /pagos y /cuentas-por-cobrar, sin filas; sin token -> 401', async () => {
    const p = await pedido(await tienda());
    const casos = [['GET', '/pagos'], ['GET', '/pagos/1'], ['POST', '/pagos', { pedido_id: p, monto: 10 }],
      ['PATCH', '/pagos/1/anular', { motivo: 'xxx' }], ['GET', '/cuentas-por-cobrar'], ['GET', '/cuentas-por-cobrar/1']];
    for (const [m, ruta, cuerpo] of casos) {
      const r = await api(m, ruta, { token: rep.token, cuerpo });
      assert.equal(r.estado, 403, `${m} ${ruta}`);
      assert.equal(r.json.codigo, 'ACCESO_DENEGADO');
      assert.equal((await api(m, ruta, { token: null, cuerpo })).estado, 401, `${m} ${ruta} sin token`);
    }
    assert.equal(await filasPago(p), 0);
  });

  test('P6-03 abono de 40 sobre 100: 201 PAG-, pedido pagado 40 / saldo 60, saldo de la tienda baja 40 (RF-40, RF-41)', async () => {
    const c = await tienda();
    const p = await pedido(c);
    const antes = (await api('GET', `/clientes/${c}`)).json.data.saldo_pendiente;
    const r = await abonar({ pedido_id: p, monto: 40, observacion: '  Abono parcial  ' });
    assert.equal(r.estado, 201, r.texto);
    const { pago, pedido: rp, tienda: rt } = r.json.data;
    assert.deepEqual(Object.keys(pago).sort(), CLAVES_PAGO);
    assert.match(pago.numero, /^PAG-\d{6,}$/);
    assert.deepEqual([pago.tipo, pago.monto, pago.metodo, pago.fecha_pago, pago.observacion, pago.cobrado_por, pago.estado],
      ['abono', 40, 'efectivo', hoy(), 'Abono parcial', adminId, 'valido']);
    assert.deepEqual(rp, { pedido_id: p, numero: rp.numero, tipo_pago: 'credito', total: 100, pagado: 40, saldo: 60, abonable: true });
    assert.deepEqual([rt.cliente_id, rt.saldo_pendiente, rt.credito_disponible, rt.credito_excedido], [c, 60, 940, false]);
    const despues = (await api('GET', `/clientes/${c}`)).json.data.saldo_pendiente;
    assert.deepEqual([antes, despues], [100, 60]);
  });

  test('P6-04 / P6-05 abono que excede (60,01 sobre 60) -> 409 con detalles y sin fila; exacto 60 -> saldo 0; luego 0,01 -> 409', async () => {
    const p = await pedido(await tienda());
    await abonar({ pedido_id: p, monto: 40 });
    const exceso = await abonar({ pedido_id: p, monto: 60.01 });
    assert.equal(exceso.estado, 409);
    assert.equal(exceso.json.codigo, 'ABONO_EXCEDE_SALDO');
    assert.equal(exceso.json.mensaje, 'El abono supera el saldo pendiente del pedido. Saldo: $60.00.');
    assert.deepEqual(exceso.json.detalles, { pedido_id: p, saldo_pedido: 60, monto: 60.01 });
    assert.equal(await filasPago(p), 1);
    const exacto = await abonar({ pedido_id: p, monto: 60 });
    assert.equal(exacto.estado, 201, exacto.texto);
    assert.deepEqual([exacto.json.data.pedido.saldo, exacto.json.data.pedido.abonable], [0, false]);
    const extra = await abonar({ pedido_id: p, monto: 0.01 });
    assert.deepEqual([extra.estado, extra.json.codigo, extra.json.mensaje], [409, 'ABONO_EXCEDE_SALDO', 'El pedido no tiene saldo pendiente.']);
    assert.equal(await filasPago(p), 2);
  });

  test('P6-06 / P6-09 montos y campos invalidos -> 400 en el campo, sin filas', async () => {
    const p = await pedido(await tienda());
    const casos = [
      [{ monto: 0 }, 'monto'], [{ monto: -1 }, 'monto'], [{ monto: 1.005 }, 'monto'], [{ monto: '10' }, 'monto'],
      [{ monto: null }, 'monto'], [{ monto: 10000000000 }, 'monto'], [{}, 'monto'],
      [{ monto: 1, tipo: 'contado' }, 'tipo'], [{ monto: 1, cobrado_por: 1 }, 'cobrado_por'], [{ monto: 1, estado: 'valido' }, 'estado'],
      [{ monto: 1, observacion: 'x'.repeat(256) }, 'observacion'], [{ monto: 1, metodo: 'tarjeta' }, 'metodo'],
      [{ monto: 1, metodo: 'transferencia' }, 'comprobante'],
    ];
    for (const [extra, campo] of casos) {
      const r = await abonar({ pedido_id: p, ...extra });
      assert.equal(r.estado, 400, JSON.stringify(extra));
      assert.equal(r.json.codigo, 'VALIDACION');
      assert.ok(r.json.errores.some((e) => e.campo === campo), `${JSON.stringify(extra)} -> ${JSON.stringify(r.json.errores)}`);
    }
    assert.equal((await abonar({ monto: 1 })).json.errores[0].campo, 'pedido_id');
    assert.equal((await api('POST', '/pagos', { crudo: '[1]' })).estado, 400);
    assert.equal((await api('POST', '/pagos', { crudo: '{"pedido_id":' })).json.codigo, 'JSON_INVALIDO');
    assert.equal(await filasPago(p), 0);
  });

  test('P6-07 abono a contado / credito pendiente / despachado / cancelado -> 409 PEDIDO_NO_ABONABLE; inexistente -> 404', async () => {
    const c = await tienda();
    const casos = [
      [{ tipo: 'contado' }, 'Los pedidos al contado se cobran al entregar.'],
      [{ estado: 'pendiente' }, 'Solo se registran abonos a pedidos a crédito ya entregados.'],
      [{ estado: 'despachado' }, 'Solo se registran abonos a pedidos a crédito ya entregados.'],
      [{ estado: 'cancelado' }, 'Solo se registran abonos a pedidos a crédito ya entregados.'],
    ];
    for (const [op, mensaje] of casos) {
      const p = await pedido(c, op);
      const r = await abonar({ pedido_id: p, monto: 1 });
      assert.equal(r.estado, 409, JSON.stringify(op));
      assert.deepEqual([r.json.codigo, r.json.mensaje], ['PEDIDO_NO_ABONABLE', mensaje]);
      assert.deepEqual(r.json.detalles, { estado: op.estado || 'entregado', tipo_pago: op.tipo || 'credito' });
      assert.equal(await filasPago(p), 0);
    }
    const r = await abonar({ pedido_id: 999999999, monto: 1 });
    assert.deepEqual([r.estado, r.json.codigo], [404, 'PEDIDO_NO_ENCONTRADO']);
  });

  test('P6-08 fecha_pago futura -> 400; anterior al dia de la entrega -> 400 con la fecha; omitida -> hoy; el dia de la entrega -> 201', async () => {
    const p = await pedido(await tienda(), { fecha: sumarDias(hoy(), -5), entregadoHace: 2 });
    const futura = await abonar({ pedido_id: p, monto: 1, fecha_pago: sumarDias(hoy(), 1) });
    assert.deepEqual([futura.estado, futura.json.errores[0].campo], [400, 'fecha_pago']);
    const dia = (await query("SELECT DATE(CONVERT_TZ(entregado_en, '+00:00', '-05:00')) AS d FROM pedidos WHERE id = ?", [p]))[0].d;
    const antes = await abonar({ pedido_id: p, monto: 1, fecha_pago: sumarDias(dia, -1) });
    assert.equal(antes.estado, 400);
    assert.deepEqual(antes.json.errores, [{ campo: 'fecha_pago',
      mensaje: `La fecha del pago no puede ser anterior a la entrega del pedido (${dia.slice(8, 10)}/${dia.slice(5, 7)}/${dia.slice(0, 4)}).` }]);
    assert.equal((await abonar({ pedido_id: p, monto: 1, fecha_pago: 'ayer' })).estado, 400);
    const ese = await abonar({ pedido_id: p, monto: 1, fecha_pago: dia });
    assert.equal(ese.estado, 201, ese.texto);
    assert.equal(ese.json.data.pago.fecha_pago, dia);
    assert.equal((await abonar({ pedido_id: p, monto: 1 })).json.data.pago.fecha_pago, hoy());
  });

  test('P6-10 tienda inactiva con saldo: se le registra el abono (D12); transferencia con comprobante', async () => {
    const p = await pedido(await tienda({ estado: 'inactivo' }));
    const r = await abonar({ pedido_id: p, monto: 25.5, metodo: 'transferencia', comprobante: ' TRX-2026/001 ' });
    assert.equal(r.estado, 201, r.texto);
    assert.deepEqual([r.json.data.pago.metodo, r.json.data.pago.comprobante, r.json.data.pedido.saldo], ['transferencia', 'TRX-2026/001', 74.5]);
  });

  test('P6-11 / P6-12 anular: motivo obligatorio; anulado guarda quien, cuando y motivo, y el saldo sube; repetir / contado / inexistente', async () => {
    const c = await tienda();
    const p = await pedido(c);
    const pago = (await abonar({ pedido_id: p, monto: 30 })).json.data.pago;
    for (const cuerpo of [{}, { motivo: '  ' }, { motivo: 'ab' }, { motivo: 'x'.repeat(256) }]) {
      const r = await api('PATCH', `/pagos/${pago.id}/anular`, { cuerpo });
      assert.deepEqual([r.estado, r.json.errores[0].campo], [400, 'motivo'], JSON.stringify(cuerpo));
    }
    const r = await api('PATCH', `/pagos/${pago.id}/anular`, { cuerpo: { motivo: '  Monto mal digitado ' } });
    assert.equal(r.estado, 200, r.texto);
    const a = r.json.data.pago;
    assert.deepEqual([a.estado, a.anulado_por, a.motivo_anulacion], ['anulado', adminId, 'Monto mal digitado']);
    assert.ok(a.anulado_en);
    assert.deepEqual([r.json.data.pedido.saldo, r.json.data.tienda.saldo_pendiente], [100, 100]);
    assert.equal((await query('SELECT COUNT(*) AS n FROM pagos WHERE id = ?', [pago.id]))[0].n, 1); // no se borra (RNF-03)
    const otra = await api('PATCH', `/pagos/${pago.id}/anular`, { cuerpo: { motivo: 'otra vez' } });
    assert.deepEqual([otra.estado, otra.json.codigo], [409, 'PAGO_YA_ANULADO']);
    const pc = await pedido(c, { tipo: 'contado' });
    const idContado = (await query(
      "INSERT INTO pagos (pedido_id, tipo, monto, metodo, fecha_pago, cobrado_por) VALUES (?, 'contado', 100, 'efectivo', ?, ?)",
      [pc, hoy(), adminId])).insertId;
    const contado = await api('PATCH', `/pagos/${idContado}/anular`, { cuerpo: { motivo: 'no se puede' } });
    assert.deepEqual([contado.estado, contado.json.codigo], [409, 'PAGO_NO_ANULABLE']);
    const nada = await api('PATCH', '/pagos/999999999/anular', { cuerpo: { motivo: 'no existe' } });
    assert.deepEqual([nada.estado, nada.json.codigo], [404, 'PAGO_NO_ENCONTRADO']);
    assert.equal((await api('PATCH', '/pagos/abc/anular', { cuerpo: { motivo: 'id malo' } })).estado, 400);
  });

  test('GET /pagos/:id: recurso Pago; 404 / 400; PUT y DELETE no existen (404 ENDPOINT_NO_ENCONTRADO)', async () => {
    const p = await pedido(await tienda());
    const pago = (await abonar({ pedido_id: p, monto: 5 })).json.data.pago;
    const r = await api('GET', `/pagos/${pago.id}`);
    assert.equal(r.estado, 200);
    assert.deepEqual(r.json.data, pago);
    assert.deepEqual([(await api('GET', '/pagos/999999999')).json.codigo, (await api('GET', '/pagos/0')).estado], ['PAGO_NO_ENCONTRADO', 400]);
    for (const m of ['PUT', 'DELETE']) {
      const x = await api(m, `/pagos/${pago.id}`, { cuerpo: { monto: 1 } });
      assert.deepEqual([x.estado, x.json.codigo], [404, 'ENDPOINT_NO_ENCONTRADO'], m);
    }
  });

  test('P6-18 GET /pagos: filtros, paginacion y total_valido sin anulados; filtros invalidos -> 400', async () => {
    const c = await tienda();
    const p = await pedido(c);
    const ids = [];
    for (const monto of [10, 20, 30]) ids.push((await abonar({ pedido_id: p, monto })).json.data.pago.id);
    await api('PATCH', `/pagos/${ids[1]}/anular`, { cuerpo: { motivo: 'prueba de filtros' } });
    const todos = (await api('GET', `/pagos?cliente_id=${c}`)).json.data;
    assert.deepEqual([todos.total, todos.pagina, todos.limite, todos.resumen.total_valido], [3, 1, 20, 40]);
    assert.deepEqual(todos.items.map((x) => x.id), [...ids].reverse()); // fecha_pago DESC, id DESC
    const validos = (await api('GET', `/pagos?pedido_id=${p}&estado=valido`)).json.data;
    assert.deepEqual([validos.total, validos.items.every((x) => x.estado === 'valido')], [2, true]);
    const pag = (await api('GET', `/pagos?cliente_id=${c}&limite=2&pagina=2`)).json.data;
    assert.deepEqual([pag.total, pag.items.length, pag.items[0].id], [3, 1, ids[0]]);
    const porFecha = (await api('GET', `/pagos?cliente_id=${c}&desde=${hoy()}&hasta=${hoy()}&tipo=abono&metodo=efectivo&cobrado_por=${adminId}`)).json.data;
    assert.equal(porFecha.total, 3);
    for (const q of ['limite=0', 'limite=101', 'pagina=0', 'tipo=x', 'estado=x', 'metodo=x', 'cliente_id=abc',
      'desde=2026-12-02&hasta=2026-12-01', 'desde=2025-01-01&hasta=2026-12-01', 'desde=31-12-2026']) {
      const r = await api('GET', `/pagos?${q}`);
      assert.deepEqual([r.estado, r.json.codigo], [400, 'VALIDACION'], q);
    }
  });

  test('P6-16 GET /cuentas-por-cobrar: solo con saldo por defecto, desglose exigible / por entregar, resumen, filtros y orden', async () => {
    const nombre = unico('Cuentas');
    const conSaldo = await tienda({ limite: 500, nombre: `${nombre} A` });
    const pagada = await tienda({ nombre: `${nombre} B` });
    const sinCredito = await tienda({ nombre: `${nombre} C` });
    const p1 = await pedido(conSaldo, { total: 100, fecha: sumarDias(hoy(), -10) }); // entregado: exigible
    await pedido(conSaldo, { total: 50, estado: 'despachado' }); // por entregar
    await pedido(conSaldo, { total: 30, estado: 'cancelado' }); // no cuenta
    await pedido(conSaldo, { total: 70, tipo: 'contado' }); // no cuenta
    await abonar({ pedido_id: p1, monto: 40 });
    const p2 = await pedido(pagada, { total: 20 });
    await abonar({ pedido_id: p2, monto: 20 });
    await pedido(sinCredito, { total: 10, tipo: 'contado' });

    const r = await api('GET', `/cuentas-por-cobrar?buscar=${encodeURIComponent(nombre)}`);
    assert.equal(r.estado, 200, r.texto);
    const d = r.json.data;
    assert.deepEqual(d.items.map((i) => i.cliente_id), [conSaldo]);
    const i = d.items[0];
    assert.deepEqual(Object.keys(i).sort(), ['cliente_estado', 'cliente_id', 'cliente_nombre', 'credito_disponible', 'credito_excedido',
      'dias_antiguedad', 'fecha_mas_antigua', 'limite_credito', 'pedidos_con_saldo', 'ruta_id', 'ruta_nombre', 'saldo_exigible',
      'saldo_pendiente', 'saldo_por_entregar', 'ultimo_pago'].sort());
    assert.deepEqual([i.saldo_pendiente, i.saldo_exigible, i.saldo_por_entregar, i.credito_disponible, i.credito_excedido,
      i.pedidos_con_saldo, i.fecha_mas_antigua, i.dias_antiguedad, i.ultimo_pago, i.ruta_id],
    [110, 60, 50, 390, false, 2, sumarDias(hoy(), -10), 10, hoy(), rutaId]);
    assert.deepEqual(d.resumen, { tiendas: 1, total_por_cobrar: 110, total_exigible: 60 });

    const todas = (await api('GET', `/cuentas-por-cobrar?buscar=${encodeURIComponent(nombre)}&incluir_sin_saldo=true&orden=nombre`)).json.data;
    assert.deepEqual(todas.items.map((x) => x.cliente_id), [conSaldo, pagada, sinCredito]);
    assert.deepEqual(todas.resumen, { tiendas: 1, total_por_cobrar: 110, total_exigible: 60 });
    const porRuta = (await api('GET', `/cuentas-por-cobrar?ruta_id=${rutaId}&buscar=${encodeURIComponent(nombre)}&estado=activo&orden=antiguedad`)).json.data;
    assert.deepEqual(porRuta.items.map((x) => x.cliente_id), [conSaldo]);
    for (const q of ['orden=x', 'incluir_sin_saldo=quizas', 'ruta_id=0', 'estado=borrado']) {
      const x = await api('GET', `/cuentas-por-cobrar?${q}`);
      assert.deepEqual([x.estado, x.json.codigo], [400, 'VALIDACION'], q);
    }
  });

  test('P6-17 GET /cuentas-por-cobrar/:id: tienda, pedidos con saldo (abonable), pagos recientes (max 10); 404 / 400', async () => {
    const c = await tienda({ limite: 300 });
    const p1 = await pedido(c, { total: 100 });
    const p2 = await pedido(c, { total: 40, estado: 'pendiente' });
    await pedido(c, { total: 15, tipo: 'contado' });
    for (let k = 0; k < 11; k++) await abonar({ pedido_id: p1, monto: 1 });
    const r = await api('GET', `/cuentas-por-cobrar/${c}`);
    assert.equal(r.estado, 200, r.texto);
    const d = r.json.data;
    assert.deepEqual([d.tienda.id, d.tienda.saldo_pendiente, d.tienda.credito_disponible], [c, 129, 171]);
    assert.deepEqual(d.resumen, { saldo_exigible: 89, saldo_por_entregar: 40, pedidos_con_saldo: 2 });
    const porId = Object.fromEntries(d.pedidos.map((x) => [x.pedido_id, x]));
    assert.deepEqual([porId[p1].pagado, porId[p1].saldo, porId[p1].abonable], [11, 89, true]);
    assert.deepEqual([porId[p2].saldo, porId[p2].abonable], [40, false]);
    assert.equal(d.pagos_recientes.length, 10);
    assert.deepEqual(Object.keys(d.pagos_recientes[0]).sort(), CLAVES_PAGO);
    const no = await api('GET', '/cuentas-por-cobrar/999999999');
    assert.deepEqual([no.estado, no.json.codigo], [404, 'CLIENTE_NO_ENCONTRADO']);
    assert.equal((await api('GET', '/cuentas-por-cobrar/abc')).estado, 400);
  });

  // ---- B8: reglas aplicadas por endpoint (RF-42/RB-03 con concurrencia, RNF-01, RNF-03, transacciones) ----

  test('B8 RF-42 por HTTP: 5 abonos simultaneos de 30 sobre saldo 100 -> 3 entran y 2 reciben 409; suma 90 <= total', async () => {
    const p = await pedido(await tienda());
    const rs = await Promise.all(Array.from({ length: 5 }, () => abonar({ pedido_id: p, monto: 30 })));
    assert.deepEqual(rs.map((r) => r.estado).sort(), [201, 201, 201, 409, 409]);
    assert.ok(rs.filter((r) => r.estado === 409).every((r) => r.json.codigo === 'ABONO_EXCEDE_SALDO' && r.json.detalles.saldo_pedido === 10));
    const suma = (await query("SELECT COALESCE(SUM(monto), 0) AS s FROM pagos WHERE pedido_id = ? AND estado = 'valido'", [p]))[0].s;
    assert.equal(Number(suma), 90);
  });

  test('B8 abono y anulacion simultaneos por HTTP: sin deadlock (sin 500) y saldo coherente con los pagos validos', async () => {
    const c = await tienda();
    const p = await pedido(c);
    const previo = (await abonar({ pedido_id: p, monto: 70 })).json.data.pago;
    const [anul, nuevo] = await Promise.all([
      api('PATCH', `/pagos/${previo.id}/anular`, { cuerpo: { motivo: 'carrera de prueba' } }),
      abonar({ pedido_id: p, monto: 40 }),
    ]);
    assert.equal(anul.estado, 200, anul.texto);
    assert.ok([201, 409].includes(nuevo.estado), nuevo.texto); // 409 si el abono llego antes que la anulacion (70 + 40 > 100)
    const validos = Number((await query("SELECT COALESCE(SUM(monto), 0) AS s FROM pagos WHERE pedido_id = ? AND estado = 'valido'", [p]))[0].s);
    assert.equal(validos, nuevo.estado === 201 ? 40 : 0);
    const d = (await api('GET', `/pedidos/${p}`)).json.data;
    assert.deepEqual([d.cobro.pagado, d.cobro.saldo], [validos, 100 - validos]);
    assert.equal((await api('GET', `/clientes/${c}`)).json.data.saldo_pendiente, 100 - validos);
  });

  test('B8 transacciones: abono del administrador y confirmacion con abono del repartidor a la vez -> nunca se cobra de mas', async () => {
    const p = await despachadoAlRepartidor(await tienda(), 100);
    const [conf, adm] = await Promise.all([
      api('PATCH', `/repartidor/entregas/${p}/confirmar`, { token: rep.token, cuerpo: { cobro: { monto: 60 } } }),
      abonar({ pedido_id: p, monto: 50 }),
    ]);
    assert.equal(conf.estado, 200, conf.texto);
    // El administrador llega antes (pedido aun despachado) -> PEDIDO_NO_ABONABLE; o despues -> 60 + 50 > 100 -> ABONO_EXCEDE_SALDO.
    assert.equal(adm.estado, 409, adm.texto);
    assert.ok(['PEDIDO_NO_ABONABLE', 'ABONO_EXCEDE_SALDO'].includes(adm.json.codigo));
    const pagos = await query('SELECT tipo, monto, cobrado_por FROM pagos WHERE pedido_id = ?', [p]);
    assert.deepEqual(pagos, [{ tipo: 'abono', monto: 60, cobrado_por: rep.id }]);
    const ok = await abonar({ pedido_id: p, monto: 40 }); // ahora entregado, saldo 40 exacto
    assert.equal(ok.estado, 201, ok.texto);
    assert.deepEqual([ok.json.data.pedido.saldo, ok.json.data.pago.cobrado_por], [0, adminId]);
  });

  test('B8 RNF-01: el administrador no puede confirmar ni cobrar entregas (403) y no se crea pago', async () => {
    const p = await despachadoAlRepartidor(await tienda(), 20);
    const r = await api('PATCH', `/repartidor/entregas/${p}/confirmar`, { cuerpo: { cobro: { monto: 20 } } });
    assert.deepEqual([r.estado, r.json.codigo], [403, 'ACCESO_DENEGADO']);
    assert.equal(await filasPago(p), 0);
    assert.equal((await query('SELECT estado FROM pedidos WHERE id = ?', [p]))[0].estado, 'despachado');
  });

  test('B8 RNF-03: cobrado_por y anulado_por salen del token aunque el cuerpo diga otra cosa; ninguna ruta borra pagos', async () => {
    const p = await pedido(await tienda());
    assert.equal((await abonar({ pedido_id: p, monto: 5, cobrado_por: rep.id })).estado, 400);
    const pago = (await abonar({ pedido_id: p, monto: 5 })).json.data.pago;
    const an = await api('PATCH', `/pagos/${pago.id}/anular`, { cuerpo: { motivo: 'prueba token', anulado_por: rep.id } });
    assert.deepEqual([an.estado, an.json.errores[0].campo], [400, 'anulado_por']);
    const ok = await api('PATCH', `/pagos/${pago.id}/anular`, { cuerpo: { motivo: 'prueba token' } });
    assert.deepEqual([ok.json.data.pago.cobrado_por, ok.json.data.pago.anulado_por], [adminId, adminId]);
    for (const ruta of [`/pagos/${pago.id}`, `/pagos/${pago.id}/anular`, '/pagos']) {
      assert.equal((await api('DELETE', ruta)).estado, 404, ruta);
    }
    assert.equal(await filasPago(p), 1);
  });
});
