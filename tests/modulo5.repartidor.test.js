'use strict';
// Pruebas del Modulo 5, B7: entregas del repartidor (/repartidor/ruta-hoy, /entregas/:id, /entregas/:id/confirmar).
// Servidor HTTP propio en el puerto 3110. Requiere BD con scripts 00 a 05 y TEST_ADMIN_* / TEST_REPARTIDOR_* en .env.
// Datos con marca T<EJECUCION>, borrados al final (incluidos los repartidores temporales y sus sesiones).
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');

const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });

const { pool, query } = require('../src/config/db');
const { hoyNegocio, sumarDias } = require('../src/utils/fechas');
const { hashear } = require('../src/utils/password');
const Pedido = require('../src/models/pedido.model');
const PedidoEstado = require('../src/models/pedidoEstado.model');
const { despacharPedido } = require('../src/services/despachos.service');
const { datosNota } = require('../src/services/notaEntrega.service');

const PUERTO = 3110;
const BASE = `http://127.0.0.1:${PUERTO}/api`;
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const CLAVE_TEMP = `Tmp${crypto.randomBytes(6).toString('hex')}!9`;
const procesos = [];
const usuariosTemp = [];
let inicio; let contador = 0;
let adminId; let repartidorId; let tokenAdmin; let tokenRepartidor; let rep2; let unidadId; let catId; let productoId;
const unico = (e) => `${MARCA} ${e} ${++contador}`;
const hoy = () => hoyNegocio();
const ayer = () => sumarDias(hoyNegocio(), -1);
const manana = () => sumarDias(hoyNegocio(), 1);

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

/** Repartidor temporal con contrasena real, ya con sesion movil. */
async function nuevoRepartidor() {
  const correo = `${MARCA.toLowerCase()}r${++contador}@prueba.local`;
  const id = (await query("INSERT INTO usuarios (nombre, correo, contrasena_hash, rol) VALUES (?, ?, ?, 'repartidor')",
    [unico('Repartidor'), correo, await hashear(CLAVE_TEMP)])).insertId;
  usuariosTemp.push(id);
  const { token } = await login(correo, CLAVE_TEMP, 'movil');
  return { id, token };
}

// ---------- datos ----------
const nuevaRuta = async (nombre) => (await query('INSERT INTO rutas (nombre, estado) VALUES (?, ?)', [nombre ?? unico('Ruta'), 'activo'])).insertId;
const nuevaAsignacion = async (rutaId, fecha, repId) => (await query(
  'INSERT INTO asignaciones_ruta (ruta_id, repartidor_id, fecha, creado_por) VALUES (?, ?, ?, ?)', [rutaId, repId, fecha, adminId])).insertId;
const nuevoCliente = async (rutaId, nombre) => (await query(
  'INSERT INTO clientes (nombre, contacto, telefono, direccion, ruta_id, estado) VALUES (?, ?, ?, ?, ?, ?)',
  [nombre ?? unico('Tienda'), 'Ana', '0991234567', 'Calle 1', rutaId, 'activo'])).insertId;
async function nuevoPedido(clienteId, { cantidad = 2, tipo = 'contado' } = {}) {
  const id = await Pedido.crear({
    cliente_id: clienteId, tipo_pago: tipo, total: 5 * cantidad, observacion: null, fecha_pedido: hoy(), creado_por: adminId,
  });
  await Pedido.insertarLinea({ pedido_id: id, producto_id: productoId, cantidad, precio_unitario: 5, subtotal: 5 * cantidad });
  await PedidoEstado.registrar({ pedidoId: id, anterior: null, nuevo: 'pendiente', usuarioId: adminId, motivo: null });
  return id;
}
/**
 * Pedido DESPACHADO real (B6) para el repartidor y fecha dados. fecha 'ayer': se despacha hoy y la asignacion se
 * retrocede por SQL (el servicio no permite despachar a fechas pasadas).
 */
async function despachado({ rep = repartidorId, fecha = hoy(), rutaNombre, clienteNombre, tipo } = {}) {
  const rutaId = await nuevaRuta(rutaNombre);
  const fechaReal = fecha < hoy() ? hoy() : fecha;
  const asignacionId = await nuevaAsignacion(rutaId, fechaReal, rep);
  const clienteId = await nuevoCliente(rutaId, clienteNombre);
  const id = await nuevoPedido(clienteId, { tipo });
  await despacharPedido(adminId, id, { ruta_id: rutaId, fecha_entrega: fechaReal });
  if (fecha < hoy()) await query('UPDATE asignaciones_ruta SET fecha = ? WHERE id = ?', [fecha, asignacionId]);
  return { id, rutaId, asignacionId, clienteId };
}
const pedidoBD = async (id) => (await query('SELECT estado, entregado_en, asignacion_id FROM pedidos WHERE id = ?', [id]))[0];
const historial = (id) => query('SELECT * FROM pedido_estados WHERE pedido_id = ? ORDER BY id', [id]);
// M6 (D2, COBRO_CONTADO_OBLIGATORIO=true por defecto): un pedido al contado se confirma enviando su cobro por el total.
// El ayudante lo agrega si la prueba no manda uno; con sinCobro: true se prueba la confirmacion SIN cobro.
async function confirmar(id, { token = tokenRepartidor, cuerpo, sinCobro = false } = {}) {
  let c = cuerpo;
  if (!sinCobro && (c === undefined || (c !== null && typeof c === 'object' && !('cobro' in c)))) {
    const p = (await query('SELECT tipo_pago, total FROM pedidos WHERE id = ?', [id]))[0];
    if (p && p.tipo_pago === 'contado') c = { ...(c || {}), cobro: { monto: Number(p.total) } };
  }
  return api('PATCH', `/repartidor/entregas/${id}/confirmar`, { token, cuerpo: c });
}
const pagosContado = async (id) => Number((await query("SELECT COUNT(*) AS n FROM pagos WHERE pedido_id = ? AND tipo = 'contado' AND estado = 'valido'", [id]))[0].n);

describe('Modulo 5 B7: entregas del repartidor', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO && process.env.TEST_REPARTIDOR_CORREO, 'Faltan TEST_ADMIN_* / TEST_REPARTIDOR_* en .env');
    inicio = Date.now();
    adminId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]))[0].id;
    repartidorId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_REPARTIDOR_CORREO]))[0].id;
    const abre = `u${crypto.randomBytes(3).toString('hex')}`;
    unidadId = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 0)', [unico('Unidad'), abre])).insertId;
    catId = (await query('INSERT INTO categorias (nombre) VALUES (?)', [unico('Cat')])).insertId;
    productoId = (await query(
      'INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual, estado) VALUES (?, ?, ?, 5, 100000, ?)',
      [unico('Producto'), catId, unidadId, 'activo'])).insertId;
    await iniciarServidor();
    tokenAdmin = (await login(process.env.TEST_ADMIN_CORREO, process.env.TEST_ADMIN_CONTRASENA, 'web')).token;
    tokenRepartidor = (await login(process.env.TEST_REPARTIDOR_CORREO, process.env.TEST_REPARTIDOR_CONTRASENA, 'movil')).token;
    rep2 = await nuevoRepartidor();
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
      for (const id of usuariosTemp) await query('DELETE FROM sesiones WHERE usuario_id = ?', [id]);
      await query('DELETE FROM sesiones WHERE usuario_id IN (?, ?) AND creada_en >= FROM_UNIXTIME(?)',
        [adminId, repartidorId, Math.floor(inicio / 1000) - 5]);
      for (const id of usuariosTemp) await query('DELETE FROM usuarios WHERE id = ?', [id]);
    } finally {
      await pool.end();
      for (const p of procesos) p.kill();
    }
  });

  test('P5-02 / P5-03: admin en /repartidor/* -> 403; sin token -> 401', async () => {
    const { id } = await despachado();
    for (const [m, r] of [['GET', '/repartidor/ruta-hoy'], ['GET', `/repartidor/entregas/${id}`], ['PATCH', `/repartidor/entregas/${id}/confirmar`]]) {
      assert.equal((await api(m, r)).estado, 403, `${m} ${r}`);
      const s = await api(m, r, { token: null });
      assert.equal(s.estado, 401, `${m} ${r}`);
      assert.equal(s.json.codigo, 'TOKEN_AUSENTE');
    }
    assert.equal((await pedidoBD(id)).estado, 'despachado');
  });

  test('P5-22 ruta-hoy: solo lo suyo de hoy (despachado y entregado) + atrasadas; orden y resumen', async () => {
    const r3 = await nuevoRepartidor();
    const otro = repartidorId;
    const atrasada = await despachado({ rep: r3.id, fecha: ayer(), rutaNombre: `${MARCA} RA`, clienteNombre: `${MARCA} TA` });
    const hoyA = await despachado({ rep: r3.id, rutaNombre: `${MARCA} RB`, clienteNombre: `${MARCA} TB` });
    const hoyB = await despachado({ rep: r3.id, rutaNombre: `${MARCA} RC`, clienteNombre: `${MARCA} TC` });
    const entregadaHoy = await despachado({ rep: r3.id, rutaNombre: `${MARCA} RD`, clienteNombre: `${MARCA} TD` });
    assert.equal((await confirmar(entregadaHoy.id, { token: r3.token })).estado, 200);
    // Ruido que NO debe aparecer.
    const pendiente = await nuevoPedido((await despachado({ rep: r3.id })).clienteId); // otro pedido pendiente de la misma tienda (sin asignacion)
    const manan = await despachado({ rep: r3.id, fecha: manana() });
    const deOtro = await despachado({ rep: otro });
    const entregadaAyer = await despachado({ rep: r3.id, fecha: ayer() });
    await query("UPDATE pedidos SET estado = 'entregado', entregado_en = NOW() WHERE id = ?", [entregadaAyer.id]);
    const cancelado = await nuevoPedido(hoyA.clienteId);
    await query("UPDATE pedidos SET estado = 'cancelado' WHERE id = ?", [cancelado]);

    const r = await api('GET', '/repartidor/ruta-hoy', { token: r3.token });
    assert.equal(r.estado, 200, r.texto);
    const d = r.json.data;
    assert.equal(d.fecha, hoyNegocio());
    const ids = d.entregas.map((e) => e.pedido_id);
    // Los despachados de "extras" (la tienda del pendiente) tambien son suyos de hoy: solo comprobamos el ruido concreto.
    for (const ruido of [pendiente, manan.id, deOtro.id, entregadaAyer.id, cancelado]) assert.ok(!ids.includes(ruido), `no debe incluir ${ruido}`);
    const nuestros = d.entregas.filter((e) => [atrasada.id, hoyA.id, hoyB.id, entregadaHoy.id].includes(e.pedido_id));
    assert.deepEqual(nuestros.map((e) => e.pedido_id), [atrasada.id, hoyA.id, hoyB.id, entregadaHoy.id], 'orden: despachadas (atrasada primero) y al final entregadas');
    assert.equal(nuestros[0].atrasada, true);
    assert.equal(nuestros[0].fecha_entrega, ayer());
    assert.equal(nuestros[1].atrasada, false);
    assert.equal(nuestros[3].estado, 'entregado');
    assert.ok(nuestros[3].entregado_en);
    assert.equal(nuestros[1].cliente_nombre, `${MARCA} TB`);
    assert.equal(nuestros[1].nota_numero, Pedido.notaNumero(hoyA.id));
    // Resumen coherente con la lista (incluye el despachado extra de hoy creado para el pendiente).
    assert.equal(d.resumen.total, d.entregas.length);
    assert.equal(d.resumen.entregadas, d.entregas.filter((e) => e.estado === 'entregado').length);
    assert.equal(d.resumen.pendientes, d.entregas.filter((e) => e.estado === 'despachado').length);
    assert.equal(d.resumen.total, 5); // atrasada + 2 de hoy + entregada hoy + despachado extra de hoy
    assert.equal(d.resumen.pendientes, 4);
    assert.equal(d.resumen.entregadas, 1);
    // Asignaciones de hoy (4: RB, RC, RD, extra); ni la de ayer ni la de manana.
    assert.equal(d.asignaciones.length, 4);
    for (const a of d.asignaciones) assert.ok(a.id && a.ruta_id && a.ruta_nombre);
    assert.ok(!d.asignaciones.some((a) => a.id === atrasada.asignacionId || a.id === manan.asignacionId));
    // Sin ruido ajeno: el otro repartidor no ve lo de r3.
    const o = await api('GET', '/repartidor/ruta-hoy');
    assert.equal(o.estado, 403);
    const op = await api('GET', '/repartidor/ruta-hoy', { token: tokenRepartidor });
    assert.ok(!op.json.data.entregas.some((e) => ids.includes(e.pedido_id) && e.pedido_id !== deOtro.id));
  });

  test('P5-23 detalle: propio con nota completa; ajeno, pendiente, cancelado, inexistente -> 404; id invalido -> 400', async () => {
    const mio = await despachado({ tipo: 'credito' });
    const r = await api('GET', `/repartidor/entregas/${mio.id}`, { token: tokenRepartidor });
    assert.equal(r.estado, 200, r.texto);
    const d = r.json.data;
    assert.equal(d.cabecera.pedido_id, mio.id);
    assert.equal(d.cabecera.numero, Pedido.formatearNumero(mio.id));
    assert.equal(d.cabecera.nota_numero, Pedido.notaNumero(mio.id));
    assert.equal(d.cabecera.estado, 'despachado');
    assert.equal(d.cabecera.tipo_pago, 'credito');
    assert.equal(d.cabecera.total, 10);
    assert.equal(d.cabecera.fecha_entrega, hoy());
    assert.ok(d.cabecera.despachado_en);
    assert.equal(d.cabecera.entregado_en, null);
    assert.equal(d.cabecera.atrasada, false);
    assert.ok(d.cabecera.ruta_nombre);
    assert.equal(d.cliente.contacto, 'Ana'); assert.equal(d.cliente.telefono, '0991234567'); assert.equal(d.cliente.direccion, 'Calle 1');
    assert.equal(d.lineas.length, 1);
    assert.deepEqual(Object.keys(d.lineas[0]).sort(),
      ['cantidad', 'precio_unitario', 'producto_nombre', 'subtotal', 'unidad_abreviatura']);
    assert.equal(d.lineas[0].cantidad, 2); assert.equal(d.lineas[0].subtotal, 10);
    assert.equal(d.confirmable, true);
    assert.ok(!/saldo|credito_|limite/i.test(JSON.stringify(Object.keys(d.cliente)) + JSON.stringify(Object.keys(d.cabecera))));

    const ajeno = await despachado({ rep: rep2.id });
    const rc = await despachado({ rep: repartidorId });
    const pend = await nuevoPedido(rc.clienteId);
    const canc = await nuevoPedido(rc.clienteId);
    await query("UPDATE pedidos SET estado = 'cancelado' WHERE id = ?", [canc]);
    for (const id of [ajeno.id, pend, canc, 2147483000]) {
      const x = await api('GET', `/repartidor/entregas/${id}`, { token: tokenRepartidor });
      assert.equal(x.estado, 404, `pedido ${id}`);
      assert.equal(x.json.codigo, 'ENTREGA_NO_ENCONTRADA');
    }
    assert.equal((await api('GET', '/repartidor/entregas/abc', { token: tokenRepartidor })).estado, 400);
    assert.equal((await api('PATCH', '/repartidor/entregas/abc/confirmar', { token: tokenRepartidor })).estado, 400);
  });

  test('P5-24 confirmar propia con observacion: entregado, entregado_en, historial con repartidor; el admin lo ve', async () => {
    const { id } = await despachado();
    const r = await confirmar(id, { cuerpo: { observacion: 'Recibio el dueno' } });
    assert.equal(r.estado, 200, r.texto);
    assert.equal(r.json.data.cabecera.estado, 'entregado');
    assert.ok(r.json.data.cabecera.entregado_en);
    assert.equal(r.json.data.confirmable, false);
    const p = await pedidoBD(id);
    assert.equal(p.estado, 'entregado'); assert.ok(p.entregado_en);
    const h = await historial(id);
    const ult = h[h.length - 1];
    assert.equal(h.length, 3);
    assert.equal(ult.estado_anterior, 'despachado'); assert.equal(ult.estado_nuevo, 'entregado');
    assert.equal(ult.usuario_id, repartidorId); assert.equal(ult.motivo, 'Recibio el dueno');
    const a = await api('GET', `/pedidos/${id}`);
    assert.equal(a.estado, 200);
    assert.equal(a.json.data.estado, 'entregado');
    assert.ok(a.json.data.despacho.entregado_en);
    assert.equal(a.json.data.historial[a.json.data.historial.length - 1].usuario_nombre.length > 0, true);
    // M6: el pedido al contado quedo con exactamente un pago de contado por el total.
    assert.equal(await pagosContado(id), 1);
    assert.equal(a.json.data.cobro.pagado, a.json.data.total);
    // M6: al contado y SIN cobro -> 400 en "cobro" y el pedido sigue despachado (antes del M6 el cuerpo vacio valia).
    const otro = await despachado();
    const sin = await confirmar(otro.id, { sinCobro: true });
    assert.equal(sin.estado, 400, sin.texto);
    assert.deepEqual(sin.json.errores.map((e) => e.campo), ['cobro']);
    assert.equal((await pedidoBD(otro.id)).estado, 'despachado');
    // Sin observacion (solo el cobro) sigue siendo valido.
    const r2 = await confirmar(otro.id);
    assert.equal(r2.estado, 200, r2.texto);
    const h2 = await historial(otro.id);
    assert.equal(h2[h2.length - 1].motivo, null);
  });

  test('P5-25 confirmar la de otro repartidor: 404 y sin cambios', async () => {
    const { id } = await despachado({ rep: rep2.id });
    const antes = JSON.stringify([await pedidoBD(id), await historial(id)]);
    const r = await confirmar(id);
    assert.equal(r.estado, 404);
    assert.equal(r.json.codigo, 'ENTREGA_NO_ENCONTRADA');
    assert.equal(JSON.stringify([await pedidoBD(id), await historial(id)]), antes);
    const rc = await despachado();
    const pend = await nuevoPedido(rc.clienteId);
    assert.equal((await confirmar(pend)).estado, 404);
    assert.equal((await pedidoBD(pend)).estado, 'pendiente');
    assert.equal((await confirmar(2147483000)).estado, 404);
  });

  test('P5-26 confirmar dos veces: secuencial 200 + 409; simultaneo 200 + 409 con una sola fila de historial', async () => {
    const a = await despachado();
    assert.equal((await confirmar(a.id)).estado, 200);
    const seg = await confirmar(a.id);
    assert.equal(seg.estado, 409);
    assert.equal(seg.json.codigo, 'ENTREGA_NO_CONFIRMABLE');
    assert.equal(seg.json.detalles.estado, 'entregado');
    assert.equal((await historial(a.id)).filter((h) => h.estado_nuevo === 'entregado').length, 1);

    const b = await despachado();
    const rs = await Promise.all([confirmar(b.id), confirmar(b.id)]);
    assert.deepEqual(rs.map((x) => x.estado).sort(), [200, 409]);
    assert.equal(rs.find((x) => x.estado === 409).json.codigo, 'ENTREGA_NO_CONFIRMABLE');
    assert.equal((await historial(b.id)).filter((h) => h.estado_nuevo === 'entregado').length, 1);
    assert.equal((await pedidoBD(b.id)).estado, 'entregado');
    // M6: una sola confirmacion = un solo pago de contado (secuencial y simultaneo).
    assert.equal(await pagosContado(a.id), 1);
    assert.equal(await pagosContado(b.id), 1);
  });

  test('P5-27 asignacion de manana despachada: no aparece en ruta-hoy y confirmar -> 409 ENTREGA_FUTURA', async () => {
    const { id } = await despachado({ fecha: manana() });
    const lista = await api('GET', '/repartidor/ruta-hoy', { token: tokenRepartidor });
    assert.ok(!lista.json.data.entregas.some((e) => e.pedido_id === id));
    const det = await api('GET', `/repartidor/entregas/${id}`, { token: tokenRepartidor });
    assert.equal(det.estado, 200);
    assert.equal(det.json.data.confirmable, false);
    const r = await confirmar(id);
    assert.equal(r.estado, 409);
    assert.equal(r.json.codigo, 'ENTREGA_FUTURA');
    const p = await pedidoBD(id);
    assert.equal(p.estado, 'despachado'); assert.equal(p.entregado_en, null);
    assert.equal((await historial(id)).length, 2);
  });

  test('P5-28 observacion de 256 caracteres y campo extra -> 400; 255 vale', async () => {
    const { id } = await despachado();
    assert.equal((await confirmar(id, { cuerpo: { observacion: 'x'.repeat(256) } })).estado, 400);
    const extra = await confirmar(id, { cuerpo: { observacion: 'ok', estado: 'entregado' } });
    assert.equal(extra.estado, 400);
    assert.equal(extra.json.codigo, 'VALIDACION');
    assert.equal((await confirmar(id, { cuerpo: { repartidor_id: rep2.id } })).estado, 400);
    assert.equal((await pedidoBD(id)).estado, 'despachado');
    const ok = await confirmar(id, { cuerpo: { observacion: 'y'.repeat(255) } });
    assert.equal(ok.estado, 200, ok.texto);
  });

  test('P5-09 cambiar repartidor con pedido despachado: el nuevo lo ve, el anterior recibe 404', async () => {
    const { id, asignacionId } = await despachado();
    assert.equal((await api('GET', `/repartidor/entregas/${id}`, { token: tokenRepartidor })).estado, 200);
    const c = await api('PATCH', `/asignaciones/${asignacionId}`, { cuerpo: { repartidor_id: rep2.id } });
    assert.equal(c.estado, 200, c.texto);
    const nuevo = await api('GET', '/repartidor/ruta-hoy', { token: rep2.token });
    assert.ok(nuevo.json.data.entregas.some((e) => e.pedido_id === id));
    assert.equal((await api('GET', `/repartidor/entregas/${id}`, { token: tokenRepartidor })).estado, 404);
    assert.equal((await api('GET', `/repartidor/entregas/${id}`, { token: rep2.token })).estado, 200);
    assert.equal((await confirmar(id)).estado, 404);
    const viejo = await api('GET', '/repartidor/ruta-hoy', { token: tokenRepartidor });
    assert.ok(!viejo.json.data.entregas.some((e) => e.pedido_id === id));
    assert.equal((await confirmar(id, { token: rep2.token })).estado, 200);
    assert.equal((await historial(id)).pop().usuario_id, rep2.id);
  });

  test('una entrega atrasada (de ayer) si se puede confirmar', async () => {
    const { id } = await despachado({ fecha: ayer() });
    const det = await api('GET', `/repartidor/entregas/${id}`, { token: tokenRepartidor });
    assert.equal(det.json.data.cabecera.atrasada, true);
    assert.equal(det.json.data.confirmable, true);
    const r = await confirmar(id, { cuerpo: { observacion: 'Con retraso' } });
    assert.equal(r.estado, 200, r.texto);
    assert.equal((await pedidoBD(id)).estado, 'entregado');
    const lista = await api('GET', '/repartidor/ruta-hoy', { token: tokenRepartidor });
    assert.ok(!lista.json.data.entregas.some((e) => e.pedido_id === id), 'entregada de ayer ya no aparece');
  });

  test('P5-32 un pedido entregado no se puede cancelar ni despachar (409)', async () => {
    const { id } = await despachado();
    assert.equal((await confirmar(id)).estado, 200);
    const c = await api('PATCH', `/pedidos/${id}/cancelar`, { cuerpo: { motivo: 'prueba' } });
    assert.equal(c.estado, 409); assert.equal(c.json.codigo, 'PEDIDO_NO_CANCELABLE');
    const d = await api('POST', `/pedidos/${id}/despachar`, { cuerpo: {} });
    assert.equal(d.estado, 409); assert.equal(d.json.codigo, 'PEDIDO_NO_DESPACHABLE');
    assert.equal((await pedidoBD(id)).estado, 'entregado');
  });

  test('D3 reasignar la asignacion solo mueve las entregas PENDIENTES: el entregado conserva a su repartidor (entregado_por)', async () => {
    const r1 = await nuevoRepartidor();
    const r2 = await nuevoRepartidor();
    const rutaId = await nuevaRuta();
    const asignacionId = await nuevaAsignacion(rutaId, hoy(), r1.id);
    const t1 = await nuevoCliente(rutaId); const t2 = await nuevoCliente(rutaId);
    const p1 = await nuevoPedido(t1); const p2 = await nuevoPedido(t2);
    await despacharPedido(adminId, p1, { ruta_id: rutaId });
    await despacharPedido(adminId, p2, { ruta_id: rutaId });
    assert.equal((await confirmar(p1, { token: r1.token })).estado, 200);
    assert.equal((await query('SELECT entregado_por FROM pedidos WHERE id = ?', [p1]))[0].entregado_por, r1.id);
    assert.equal((await query('SELECT entregado_por FROM pedidos WHERE id = ?', [p2]))[0].entregado_por, null);

    const c = await api('PATCH', `/asignaciones/${asignacionId}`, { cuerpo: { repartidor_id: r2.id } });
    assert.equal(c.estado, 200, c.texto);

    const ids = (r) => r.json.data.entregas.map((e) => e.pedido_id);
    const ruta1 = await api('GET', '/repartidor/ruta-hoy', { token: r1.token });
    assert.deepEqual(ids(ruta1), [p1]);
    assert.equal(ruta1.json.data.entregas[0].estado, 'entregado');
    assert.equal((await api('GET', `/repartidor/entregas/${p1}`, { token: r1.token })).estado, 200);
    assert.equal((await api('GET', `/repartidor/entregas/${p2}`, { token: r1.token })).estado, 404);
    const ruta2 = await api('GET', '/repartidor/ruta-hoy', { token: r2.token });
    assert.deepEqual(ids(ruta2), [p2]);
    assert.equal((await api('GET', `/repartidor/entregas/${p1}`, { token: r2.token })).estado, 404);
    assert.equal((await api('GET', `/repartidor/entregas/${p2}`, { token: r2.token })).estado, 200);
    assert.equal((await confirmar(p1, { token: r2.token })).estado, 404);

    const nombre = async (id) => (await query('SELECT nombre FROM usuarios WHERE id = ?', [id]))[0].nombre;
    const n1 = await datosNota(p1); const n2 = await datosNota(p2);
    assert.equal(n1.repartidor, await nombre(r1.id));
    assert.equal(n2.repartidor, await nombre(r2.id));
    const d1 = await api('GET', `/pedidos/${p1}`);
    assert.equal(d1.json.data.despacho.repartidor_id, r1.id);
    assert.equal(d1.json.data.despacho.repartidor_nombre, await nombre(r1.id));
    assert.equal(d1.json.data.despacho.asignacion_id, asignacionId);
    const d2 = await api('GET', `/pedidos/${p2}`);
    assert.equal(d2.json.data.despacho.repartidor_id, r2.id);
    // Tras la reasignacion, r2 confirma el pendiente y queda a su nombre.
    assert.equal((await confirmar(p2, { token: r2.token })).estado, 200);
    assert.equal((await query('SELECT entregado_por FROM pedidos WHERE id = ?', [p2]))[0].entregado_por, r2.id);
  });

  test('PATCH /asignaciones/:id con ruta_id o fecha -> 400 "Campo no permitido." y sin cambios', async () => {
    const rutaId = await nuevaRuta(); const otraRuta = await nuevaRuta();
    const asignacionId = await nuevaAsignacion(rutaId, hoy(), repartidorId);
    for (const extra of [{ ruta_id: otraRuta }, { fecha: manana() }]) {
      const campo = Object.keys(extra)[0];
      const r = await api('PATCH', `/asignaciones/${asignacionId}`, { cuerpo: { repartidor_id: rep2.id, ...extra } });
      assert.equal(r.estado, 400, r.texto);
      assert.equal(r.json.codigo, 'VALIDACION');
      assert.ok(r.json.errores.some((e) => e.campo === campo && e.mensaje === 'Campo no permitido.'), r.texto);
    }
    const a = (await query('SELECT ruta_id, repartidor_id, fecha FROM asignaciones_ruta WHERE id = ?', [asignacionId]))[0];
    assert.equal(a.ruta_id, rutaId); assert.equal(a.repartidor_id, repartidorId); assert.equal(a.fecha, hoy());
  });

  test('PATCH /asignaciones/:id a un repartidor inactivo -> 409 REPARTIDOR_INACTIVO; a un no repartidor -> 409 USUARIO_NO_REPARTIDOR', async () => {
    const inactivo = await nuevoRepartidor();
    const asignacionId = await nuevaAsignacion(await nuevaRuta(), hoy(), repartidorId);
    assert.equal((await api('PATCH', `/usuarios/${inactivo.id}/estado`, { cuerpo: { estado: 'inactivo' } })).estado, 200);
    try {
      const r = await api('PATCH', `/asignaciones/${asignacionId}`, { cuerpo: { repartidor_id: inactivo.id } });
      assert.equal(r.estado, 409, r.texto); assert.equal(r.json.codigo, 'REPARTIDOR_INACTIVO');
    } finally {
      await api('PATCH', `/usuarios/${inactivo.id}/estado`, { cuerpo: { estado: 'activo' } });
    }
    const n = await api('PATCH', `/asignaciones/${asignacionId}`, { cuerpo: { repartidor_id: adminId } });
    assert.equal(n.estado, 409, n.texto); assert.equal(n.json.codigo, 'USUARIO_NO_REPARTIDOR');
    assert.equal((await query('SELECT repartidor_id FROM asignaciones_ruta WHERE id = ?', [asignacionId]))[0].repartidor_id, repartidorId);
  });

  test('D13 por HTTP: repartidor desactivado; no se despacha a su asignacion de hoy y se reasignan sus atrasadas', async () => {
    const rD = await nuevoRepartidor();
    const nuevo = await nuevoRepartidor();
    // Antes de desactivarlo: una entrega despachada de AYER sin entregar y una asignacion de ayer sin pedidos (por SQL).
    const atrasada = await despachado({ rep: rD.id, fecha: ayer() });
    const ayerVacia = await nuevaAsignacion(await nuevaRuta(), ayer(), rD.id);
    // Asignacion de hoy con un pedido aun pendiente.
    const rutaHoy = await nuevaRuta();
    await nuevaAsignacion(rutaHoy, hoy(), rD.id);
    const pendiente = await nuevoPedido(await nuevoCliente(rutaHoy));

    assert.equal((await api('PATCH', `/usuarios/${rD.id}/estado`, { cuerpo: { estado: 'inactivo' } })).estado, 200);
    try {
      const d = await api('POST', `/pedidos/${pendiente}/despachar`, { cuerpo: { ruta_id: rutaHoy } });
      assert.equal(d.estado, 409, d.texto); assert.equal(d.json.codigo, 'REPARTIDOR_INACTIVO');
      assert.equal((await pedidoBD(pendiente)).estado, 'pendiente');

      const sin = await api('PATCH', `/asignaciones/${ayerVacia}`, { cuerpo: { repartidor_id: nuevo.id } });
      assert.equal(sin.estado, 409, sin.texto); assert.equal(sin.json.codigo, 'ASIGNACION_PASADA');

      const ok = await api('PATCH', `/asignaciones/${atrasada.asignacionId}`, { cuerpo: { repartidor_id: nuevo.id } });
      assert.equal(ok.estado, 200, ok.texto);
      const lista = await api('GET', '/repartidor/ruta-hoy', { token: nuevo.token });
      const e = lista.json.data.entregas.find((x) => x.pedido_id === atrasada.id);
      assert.ok(e, 'la entrega atrasada aparece en la ruta de hoy del nuevo repartidor');
      assert.equal(e.atrasada, true); assert.equal(e.estado, 'despachado');
    } finally {
      await api('PATCH', `/usuarios/${rD.id}/estado`, { cuerpo: { estado: 'activo' } }); // el temporal se borra en after()
    }
  });

  test('reloj fijo 03:30 UTC del 3 de dic (22:30 del 2 en Ecuador): hoy es 2026-12-02; ENTREGA_FUTURA para el 3', async () => {
    const r = await nuevoRepartidor();
    const crear = async (fecha) => {
      const rutaId = await nuevaRuta();
      const asig = await nuevaAsignacion(rutaId, fecha, r.id);
      const id = await nuevoPedido(await nuevoCliente(rutaId));
      await query("UPDATE pedidos SET estado = 'despachado', asignacion_id = ?, despachado_en = NOW() WHERE id = ?", [asig, id]);
      await query("INSERT INTO pedido_estados (pedido_id, estado_anterior, estado_nuevo, usuario_id) VALUES (?, 'pendiente', 'despachado', ?)", [id, adminId]);
      return id;
    };
    const dosDic = await crear('2026-12-02'); const tresDic = await crear('2026-12-03');
    // Proceso hijo con Date sustituido (mismo enfoque que modulo5.unit.test.js) que llama a los servicios reales con la BD.
    const CODIGO = `
      const F = Date.parse('2026-12-03T03:30:00Z'); const R = Date;
      global.Date = class extends R { constructor(...a) { super(...(a.length ? a : [F])); } static now() { return F; } };
      const { rutaDeHoy, entregaDeRepartidor, confirmarEntrega } = require('./src/services/despachos.service');
      const { query } = require('./src/config/db');
      const cobro = async (id) => ({ monto: Number((await query('SELECT total FROM pedidos WHERE id = ?', [id]))[0].total) }); // M6: contado
      const [rep, ok, fut] = process.argv.slice(1).map(Number);
      (async () => {
        const salida = {};
        const antes = await rutaDeHoy(rep);
        salida.fecha = antes.fecha; salida.ids = antes.entregas.map((e) => e.pedido_id);
        salida.confirmableFut = (await entregaDeRepartidor(rep, fut)).confirmable;
        try { await confirmarEntrega(rep, fut, null, await cobro(fut)); salida.fut = 'CONFIRMADA'; } catch (e) { salida.fut = e.codigo || e.message; }
        const c = await confirmarEntrega(rep, ok, null, await cobro(ok));
        salida.ok = c.cabecera.estado;
        const despues = await rutaDeHoy(rep);
        salida.idsDespues = despues.entregas.map((e) => e.pedido_id);
        console.log(JSON.stringify(salida));
        await require('./src/config/db').pool.end();
      })().catch((e) => { console.error(e); process.exit(1); });`;
    const salida = JSON.parse(execFileSync(process.execPath, ['-e', CODIGO, String(r.id), String(dosDic), String(tresDic)], {
      cwd: RAIZ, env: { ...process.env, ZONA_HORARIA_NEGOCIO: 'America/Guayaquil' }, encoding: 'utf8',
    }).trim().split('\n').pop());
    assert.equal(salida.fecha, '2026-12-02');
    assert.deepEqual(salida.ids, [dosDic]);
    assert.equal(salida.confirmableFut, false);
    assert.equal(salida.fut, 'ENTREGA_FUTURA');
    assert.equal(salida.ok, 'entregado');
    assert.deepEqual(salida.idsDespues, [dosDic]);
    assert.equal((await pedidoBD(dosDic)).estado, 'entregado');
    assert.equal((await pedidoBD(tresDic)).estado, 'despachado');
  });
});
