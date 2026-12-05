'use strict';
// Pruebas del Modulo 6 (B6) por HTTP: cobro al confirmar la entrega (RF-44), cobro visible al repartidor sin datos de
// credito de la tienda (D4), "cobrado hoy" (D14) y la seccion cobro del detalle de pedido del administrador (RF-40).
// Dos servidores propios: 3119 con COBRO_CONTADO_OBLIGATORIO=true (estricto) y 3120 con false (transicion temporal).
// Requiere BD con scripts 00 a 06b y TEST_ADMIN_* en .env. Repartidores temporales; datos con marca T<EJECUCION>,
// borrados al final (pagos primero).
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');

const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });

const { pool, query } = require('../src/config/db');
const { hoyNegocio } = require('../src/utils/fechas');
const { hashear } = require('../src/utils/password');
const Pedido = require('../src/models/pedido.model');
const PedidoEstado = require('../src/models/pedidoEstado.model');
const { despacharPedido } = require('../src/services/despachos.service');

const ESTRICTO = 3119;
const TRANSICION = 3120;
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const CLAVE_TEMP = `Tmp${crypto.randomBytes(6).toString('hex')}!9`;
const procesos = [];
const usuariosTemp = [];
let inicio; let contador = 0;
let adminId; let tokenAdmin; let rep; let rep2; let unidadId; let catId; let productoId;
const unico = (e) => `${MARCA} ${e} ${++contador}`;
const hoy = () => hoyNegocio();

async function api(metodo, ruta, { token = tokenAdmin, cuerpo, puerto = ESTRICTO } = {}) {
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  let body;
  if (cuerpo !== undefined) { body = JSON.stringify(cuerpo); h['Content-Type'] = 'application/json'; }
  const r = await fetch(`http://127.0.0.1:${puerto}/api${ruta}`, { method: metodo, headers: h, body });
  const texto = await r.text();
  let json = null;
  try { json = JSON.parse(texto); } catch { /* sin JSON */ }
  return { estado: r.status, json, texto };
}

async function iniciarServidor(puerto, obligatorio) {
  const hijo = spawn(process.execPath, ['src/server.js'], {
    cwd: RAIZ,
    env: { ...process.env, PUERTO: String(puerto), HOST: '127.0.0.1', LOGIN_MAX_INTENTOS: '1000', COBRO_CONTADO_OBLIGATORIO: obligatorio },
    stdio: 'ignore',
  });
  procesos.push(hijo);
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${puerto}/api/salud`)).status === 200) return; } catch { /* aun no arranca */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`El servidor de pruebas no arranco en el puerto ${puerto}`);
}

async function login(correo, contrasena, cliente) {
  const r = await api('POST', '/auth/login', { token: null, cuerpo: { correo, contrasena, cliente } });
  assert.equal(r.estado, 200, r.texto);
  return r.json.data;
}

async function nuevoRepartidor() {
  const correo = `${MARCA.toLowerCase()}r${++contador}@prueba.local`;
  const id = (await query("INSERT INTO usuarios (nombre, correo, contrasena_hash, rol) VALUES (?, ?, ?, 'repartidor')",
    [unico('Repartidor'), correo, await hashear(CLAVE_TEMP)])).insertId;
  usuariosTemp.push(id);
  const { token } = await login(correo, CLAVE_TEMP, 'movil');
  return { id, token };
}

/** Pedido DESPACHADO hoy para el repartidor `r`, con una linea de 5 x cantidad. */
async function despachado(r, { tipo = 'contado', cantidad = 2, limite = 1000 } = {}) {
  const rutaId = (await query('INSERT INTO rutas (nombre, estado) VALUES (?, ?)', [unico('Ruta'), 'activo'])).insertId;
  await query('INSERT INTO asignaciones_ruta (ruta_id, repartidor_id, fecha, creado_por) VALUES (?, ?, ?, ?)', [rutaId, r.id, hoy(), adminId]);
  const clienteId = (await query(
    "INSERT INTO clientes (nombre, contacto, telefono, direccion, ruta_id, limite_credito, estado) VALUES (?, 'Ana', '0991234567', 'Calle 1', ?, ?, 'activo')",
    [unico('Tienda'), rutaId, limite])).insertId;
  const id = await Pedido.crear({ cliente_id: clienteId, tipo_pago: tipo, total: 5 * cantidad, observacion: null, fecha_pedido: hoy(), creado_por: adminId });
  await Pedido.insertarLinea({ pedido_id: id, producto_id: productoId, cantidad, precio_unitario: 5, subtotal: 5 * cantidad });
  await PedidoEstado.registrar({ pedidoId: id, anterior: null, nuevo: 'pendiente', usuarioId: adminId, motivo: null });
  await despacharPedido(adminId, id, { ruta_id: rutaId, fecha_entrega: hoy() });
  return id;
}

const confirmar = (id, r, cuerpo, puerto) => api('PATCH', `/repartidor/entregas/${id}/confirmar`, { token: r.token, cuerpo, puerto });
const estadoDe = async (id) => (await query('SELECT estado FROM pedidos WHERE id = ?', [id]))[0].estado;
const pagosDe = (id) => query('SELECT tipo, monto, metodo, comprobante, cobrado_por, fecha_pago, observacion FROM pagos WHERE pedido_id = ? ORDER BY id', [id]);
/** Todas las claves (a cualquier profundidad) de un JSON. */
function claves(v, acc = []) {
  if (Array.isArray(v)) v.forEach((x) => claves(x, acc));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { acc.push(k); claves(x, acc); }
  return acc;
}

describe('Modulo 6 (B6): cobro en entregas y pedidos', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    inicio = Date.now();
    adminId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]))[0].id;
    unidadId = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 0)',
      [unico('Unidad'), `u${crypto.randomBytes(3).toString('hex')}`])).insertId;
    catId = (await query('INSERT INTO categorias (nombre) VALUES (?)', [unico('Cat')])).insertId;
    productoId = (await query('INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual, estado) VALUES (?, ?, ?, 5, 100000, ?)',
      [unico('Producto'), catId, unidadId, 'activo'])).insertId;
    await iniciarServidor(ESTRICTO, 'true');
    await iniciarServidor(TRANSICION, 'false');
    tokenAdmin = (await login(process.env.TEST_ADMIN_CORREO, process.env.TEST_ADMIN_CONTRASENA, 'web')).token;
    rep = await nuevoRepartidor();
    rep2 = await nuevoRepartidor();
  });

  after(async () => {
    try {
      const marca = `${MARCA}%`;
      const ped = '(SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?))';
      const prod = '(SELECT id FROM productos WHERE nombre LIKE ?)';
      await query(`DELETE FROM pagos WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM movimientos_inventario WHERE (referencia_tipo = 'pedido' AND referencia_id IN ${ped}) OR producto_id IN ${prod}`, [marca, marca]);
      await query(`DELETE FROM pedido_estados WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM pedido_detalle WHERE pedido_id IN ${ped}`, [marca]);
      await query('DELETE FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?)', [marca]);
      await query('DELETE FROM asignaciones_ruta WHERE ruta_id IN (SELECT id FROM rutas WHERE nombre LIKE ?)', [marca]);
      await query('DELETE FROM clientes WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM rutas WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM productos WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM categorias WHERE nombre LIKE ?', [marca]);
      await query('DELETE FROM unidades_medida WHERE nombre LIKE ?', [marca]);
      for (const id of usuariosTemp) await query('DELETE FROM sesiones WHERE usuario_id = ?', [id]);
      await query('DELETE FROM sesiones WHERE usuario_id = ? AND creada_en >= FROM_UNIXTIME(?)', [adminId, Math.floor(inicio / 1000) - 5]);
      for (const id of usuariosTemp) await query('DELETE FROM usuarios WHERE id = ?', [id]);
    } finally {
      await pool.end();
      for (const p of procesos) p.kill();
    }
  });

  test('P6-20 contado con cobro por el total: entregado + 1 pago de contado del repartidor, fecha de hoy', async () => {
    const id = await despachado(rep);
    const r = await confirmar(id, rep, { observacion: 'Pago en efectivo', cobro: { monto: 10 } });
    assert.equal(r.estado, 200, r.texto);
    assert.equal(r.json.data.cabecera.estado, 'entregado');
    assert.deepEqual(r.json.data.cobro, {
      tipo_pago: 'contado', total: 10, cobrado: 10, por_cobrar: 0, cobrable: false, metodos: ['efectivo', 'transferencia'],
      pagos: [{ numero: r.json.data.cobro.pagos[0].numero, tipo: 'contado', monto: 10, metodo: 'efectivo', fecha_pago: hoy() }],
    });
    const pg = await pagosDe(id);
    assert.equal(pg.length, 1);
    assert.deepEqual([pg[0].tipo, pg[0].monto, pg[0].cobrado_por, pg[0].fecha_pago], ['contado', 10, rep.id, hoy()]);
  });

  test('P6-21 contado sin cobro (estricto) o con monto distinto: 400 y el pedido sigue despachado sin pago', async () => {
    const id = await despachado(rep);
    const sin = await confirmar(id, rep, { observacion: 'sin cobro' });
    assert.equal(sin.estado, 400);
    assert.deepEqual(sin.json.errores, [{ campo: 'cobro', mensaje: 'Indique el cobro de este pedido al contado: $10.00.' }]);
    const distinto = await confirmar(id, rep, { cobro: { monto: 9.99 } });
    assert.equal(distinto.estado, 400);
    assert.deepEqual(distinto.json.errores.map((e) => e.campo), ['cobro.monto']);
    assert.deepEqual([await estadoDe(id), (await pagosDe(id)).length], ['despachado', 0]);
  });

  test('validaciones del cobro por HTTP: texto, 0, decimales, transferencia sin comprobante y campos extra -> 400', async () => {
    const id = await despachado(rep);
    const casos = [
      [{ monto: '10' }, 'cobro.monto'], [{ monto: 0 }, 'cobro.monto'], [{ monto: 10.001 }, 'cobro.monto'],
      [{ monto: 10, metodo: 'tarjeta' }, 'cobro.metodo'], [{ monto: 10, metodo: 'transferencia' }, 'cobro.comprobante'],
      [{ monto: 10, comprobante: 'x;' }, 'cobro.comprobante'], [{ monto: 10, saldo: 1 }, 'cobro.saldo'], ['10', 'cobro'],
    ];
    for (const [cobro, campo] of casos) {
      const r = await confirmar(id, rep, { cobro });
      assert.equal(r.estado, 400, JSON.stringify(cobro));
      assert.deepEqual(r.json.errores.map((e) => e.campo), [campo], JSON.stringify(cobro));
    }
    const ok = await confirmar(id, rep, { cobro: { monto: 10, metodo: 'transferencia', comprobante: ' TRX 123 ' } });
    assert.equal(ok.estado, 200, ok.texto);
    assert.deepEqual([(await pagosDe(id))[0].metodo, (await pagosDe(id))[0].comprobante], ['transferencia', 'TRX 123']);
  });

  test('transicion (COBRO_CONTADO_OBLIGATORIO=false): contado sin cobro se registra por el total, marcado', async () => {
    const id = await despachado(rep);
    const r = await confirmar(id, rep, {}, TRANSICION);
    assert.equal(r.estado, 200, r.texto);
    const pg = await pagosDe(id);
    assert.deepEqual([pg.length, pg[0].tipo, pg[0].monto, pg[0].metodo, pg[0].observacion],
      [1, 'contado', 10, 'efectivo', 'Cobro registrado sin datos de la app (transición M6)']);
    const id2 = await despachado(rep);
    assert.equal((await confirmar(id2, rep, { cobro: { monto: 1 } }, TRANSICION)).estado, 400); // aun asi, total exacto
  });

  test('P6-22 credito: abono de 3 sobre 10 / sin cobro / 10,01 -> 409 y rollback (RF-44, RF-42)', async () => {
    const a = await despachado(rep, { tipo: 'credito' });
    const r = await confirmar(a, rep, { cobro: { monto: 3 } });
    assert.equal(r.estado, 200, r.texto);
    assert.deepEqual([r.json.data.cobro.cobrado, r.json.data.cobro.por_cobrar], [3, 7]);
    assert.equal((await pagosDe(a))[0].tipo, 'abono');
    const b = await despachado(rep, { tipo: 'credito' });
    const sin = await confirmar(b, rep, {});
    assert.equal(sin.estado, 200, sin.texto);
    assert.deepEqual([sin.json.data.cobro.cobrado, sin.json.data.cobro.por_cobrar, (await pagosDe(b)).length], [0, 10, 0]);
    const c = await despachado(rep, { tipo: 'credito' });
    const exceso = await confirmar(c, rep, { cobro: { monto: 10.01 } });
    assert.equal(exceso.estado, 409);
    assert.equal(exceso.json.codigo, 'ABONO_EXCEDE_SALDO');
    assert.deepEqual([await estadoDe(c), (await pagosDe(c)).length], ['despachado', 0]);
  });

  test('P6-23 D4: el repartidor ve solo el cobro de ESE pedido; ninguna clave con saldo_pendiente, credito_ ni limite', async () => {
    const id = await despachado(rep, { tipo: 'credito' });
    const antes = await api('GET', `/repartidor/entregas/${id}`, { token: rep.token });
    assert.equal(antes.estado, 200, antes.texto);
    assert.deepEqual(antes.json.data.cobro, {
      tipo_pago: 'credito', total: 10, cobrado: 0, por_cobrar: 10, cobrable: true, metodos: ['efectivo', 'transferencia'], pagos: [],
    });
    await confirmar(id, rep, { cobro: { monto: 4 } });
    const despues = await api('GET', `/repartidor/entregas/${id}`, { token: rep.token });
    assert.deepEqual([despues.json.data.cobro.cobrado, despues.json.data.cobro.por_cobrar, despues.json.data.cobro.cobrable], [4, 6, false]);
    for (const d of [antes.json.data, despues.json.data]) {
      const prohibidas = claves(d).filter((k) => /saldo_pendiente|credito_|limite/i.test(k));
      assert.deepEqual(prohibidas, [], `claves prohibidas: ${prohibidas}`);
    }
  });

  test('P6-24 D14: ruta-hoy.resumen.cobrado_hoy suma solo los pagos validos del repartidor de hoy', async () => {
    const r = await nuevoRepartidor();
    assert.equal((await api('GET', '/repartidor/ruta-hoy', { token: r.token })).json.data.resumen.cobrado_hoy, 0);
    const a = await despachado(r);
    const b = await despachado(r, { tipo: 'credito' });
    await confirmar(a, r, { cobro: { monto: 10 } });
    await confirmar(b, r, { cobro: { monto: 2.5 } });
    const otro = await despachado(rep2); // lo cobra otro repartidor: no cuenta
    await confirmar(otro, rep2, { cobro: { monto: 10 } });
    const d = (await api('GET', '/repartidor/ruta-hoy', { token: r.token })).json.data;
    assert.equal(d.resumen.cobrado_hoy, 12.5);
    // Un abono anulado por el administrador deja de contar.
    const abono = (await query("SELECT id FROM pagos WHERE pedido_id = ? AND tipo = 'abono'", [b]))[0].id;
    await query("UPDATE pagos SET estado = 'anulado', anulado_por = ?, anulado_en = NOW(), motivo_anulacion = 'prueba' WHERE id = ?", [adminId, abono]);
    assert.equal((await api('GET', '/repartidor/ruta-hoy', { token: r.token })).json.data.resumen.cobrado_hoy, 10);
  });

  test('P6-25 confirmar la entrega de otro repartidor con cobro: 404 y sin pago', async () => {
    const id = await despachado(rep2);
    const r = await confirmar(id, rep, { cobro: { monto: 10 } });
    assert.equal(r.estado, 404);
    assert.equal(r.json.codigo, 'ENTREGA_NO_ENCONTRADA');
    assert.deepEqual([await estadoDe(id), (await pagosDe(id)).length], ['despachado', 0]);
  });

  test('P6-28 dos confirmaciones simultaneas con cobro: 200 + 409 y un solo pago', async () => {
    const id = await despachado(rep);
    const rs = await Promise.all([confirmar(id, rep, { cobro: { monto: 10 } }), confirmar(id, rep, { cobro: { monto: 10 } })]);
    assert.deepEqual(rs.map((x) => x.estado).sort(), [200, 409]);
    assert.equal((await pagosDe(id)).length, 1);
  });

  test('P6-19 /pedidos/:id (admin) trae cobro: total, pagado, saldo, abonable y pagos (tambien anulados)', async () => {
    const id = await despachado(rep, { tipo: 'credito', cantidad: 4 }); // total 20
    const pend = await api('GET', `/pedidos/${id}`);
    assert.deepEqual(pend.json.data.cobro, { total: 20, pagado: 0, saldo: 20, abonable: false, pagos: [] }); // despachado: aun no abonable
    await confirmar(id, rep, { cobro: { monto: 5 } });
    const d = (await api('GET', `/pedidos/${id}`)).json.data;
    assert.deepEqual([d.cobro.total, d.cobro.pagado, d.cobro.saldo, d.cobro.abonable], [20, 5, 15, true]);
    assert.equal(d.cobro.pagos.length, 1);
    assert.equal(d.cobro.pagos[0].cobrado_por, rep.id);
    assert.equal(d.cobro.pagos[0].cobrado_por_rol, 'repartidor');
    const contado = await despachado(rep);
    await confirmar(contado, rep, { cobro: { monto: 10 } });
    const dc = (await api('GET', `/pedidos/${contado}`)).json.data;
    assert.deepEqual([dc.cobro.pagado, dc.cobro.saldo, dc.cobro.abonable, dc.cobro.pagos[0].tipo], [10, 0, false, 'contado']);
  });
});
