'use strict';
// Plan Firebase, fase F-3, por HTTP: registro del token del telefono (PUT/DELETE /api/repartidor/dispositivo) y avisos
// DESPUES del commit al despachar y al crear, cambiar o eliminar una asignacion.
// Sin Firebase: servidor propio (3130) con NOTIFICACIONES_REGISTRO, que escribe una linea JSON por aviso en un archivo
// temporal. En ese modo un token 'token-invalido…' se reporta como rechazado y uno 'falla-envio…' hace fallar el envio.
// Requiere BD con scripts 00 a 07 y TEST_ADMIN_* en .env. Datos con marca T<EJECUCION>, borrados al final.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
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

const PUERTO = 3130;
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const CLAVE_TEMP = `Tmp${crypto.randomBytes(6).toString('hex')}!9`;
const REGISTRO = path.join(os.tmpdir(), `distrigo-avisos-${MARCA}.jsonl`);
const procesos = [];
const usuariosTemp = [];
let inicio; let contador = 0;
let adminId; let tokenAdmin; let unidadId; let catId; let productoId;
const unico = (e) => `${MARCA} ${e} ${++contador}`;
const hoy = () => hoyNegocio();
const fechaCorta = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const tokenFcm = (prefijo = 'fcm') => `${prefijo}-${MARCA}-${crypto.randomBytes(12).toString('base64url')}:APA91b`;

async function api(metodo, ruta, { token = tokenAdmin, cuerpo } = {}) {
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  let body;
  if (cuerpo !== undefined) { body = JSON.stringify(cuerpo); h['Content-Type'] = 'application/json'; }
  const r = await fetch(`http://127.0.0.1:${PUERTO}/api${ruta}`, { method: metodo, headers: h, body });
  const texto = await r.text();
  let json = null;
  try { json = JSON.parse(texto); } catch { /* sin JSON */ }
  return { estado: r.status, json, texto };
}

async function iniciarServidor() {
  const hijo = spawn(process.execPath, ['src/server.js'], {
    cwd: RAIZ,
    env: { ...process.env, PUERTO: String(PUERTO), HOST: '127.0.0.1', LOGIN_MAX_INTENTOS: '1000',
      FIREBASE_CREDENCIALES: '', NOTIFICACIONES_REGISTRO: REGISTRO },
    stdio: 'ignore',
  });
  procesos.push(hijo);
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PUERTO}/api/salud`)).status === 200) return; } catch { /* aun no arranca */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`El servidor de pruebas no arranco en el puerto ${PUERTO}`);
}

async function login(correo, contrasena, cliente) {
  const r = await api('POST', '/auth/login', { token: null, cuerpo: { correo, contrasena, cliente } });
  assert.equal(r.estado, 200, r.texto);
  return r.json.data;
}

/** Repartidor nuevo con una sesion movil y su token FCM ya registrado. */
async function nuevoRepartidor({ registrar = true, prefijo } = {}) {
  const correo = `${MARCA.toLowerCase()}r${++contador}@prueba.local`;
  const id = (await query("INSERT INTO usuarios (nombre, correo, contrasena_hash, rol) VALUES (?, ?, ?, 'repartidor')",
    [unico('Repartidor'), correo, await hashear(CLAVE_TEMP)])).insertId;
  usuariosTemp.push(id);
  const { token } = await login(correo, CLAVE_TEMP, 'movil');
  const r = { id, correo, token, fcm: tokenFcm(prefijo) };
  if (registrar) {
    const put = await api('PUT', '/repartidor/dispositivo', { token, cuerpo: { token: r.fcm, plataforma: 'android' } });
    assert.equal(put.estado, 200, put.texto);
  }
  return r;
}

const nuevaRuta = async () => (await query('INSERT INTO rutas (nombre, estado) VALUES (?, ?)', [unico('Ruta'), 'activo'])).insertId;
const nombreRuta = async (id) => (await query('SELECT nombre FROM rutas WHERE id = ?', [id]))[0].nombre;
const asignar = (rutaId, repartidorId, fecha) =>
  query('INSERT INTO asignaciones_ruta (ruta_id, repartidor_id, fecha, creado_por) VALUES (?, ?, ?, ?)', [rutaId, repartidorId, fecha, adminId]);

/** Pedido PENDIENTE (total 10) de una tienda nueva de la ruta. */
async function pendiente(rutaId) {
  const tienda = unico('Tienda');
  const clienteId = (await query(
    "INSERT INTO clientes (nombre, contacto, telefono, direccion, ruta_id, limite_credito, estado) VALUES (?, 'Ana', '0991234567', 'Calle 1', ?, 1000, 'activo')",
    [tienda, rutaId])).insertId;
  const id = await Pedido.crear({ cliente_id: clienteId, tipo_pago: 'contado', total: 10, observacion: null, fecha_pedido: hoy(), creado_por: adminId });
  await Pedido.insertarLinea({ pedido_id: id, producto_id: productoId, cantidad: 2, precio_unitario: 5, subtotal: 10 });
  await PedidoEstado.registrar({ pedidoId: id, anterior: null, nuevo: 'pendiente', usuarioId: adminId, motivo: null });
  return { id, tienda };
}

// ---- Archivo de registro ----
const lineas = () => (fs.existsSync(REGISTRO) ? fs.readFileSync(REGISTRO, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const avisosPara = (fcm) => lineas().filter((l) => l.tokens.includes(fcm));
/** Espera (hasta 5 s) a que lleguen `n` avisos para el token. */
async function esperarAvisos(fcm, n = 1) {
  for (let i = 0; i < 50; i++) {
    const a = avisosPara(fcm);
    if (a.length >= n) return a;
    await new Promise((res) => setTimeout(res, 100));
  }
  assert.fail(`No llegaron ${n} aviso(s) para …${fcm.slice(-6)} (llegaron ${avisosPara(fcm).length})`);
}
/** Para comprobar que NO hubo aviso: deja pasar un momento (el envio es asincrono) y cuenta. */
async function sinAvisos(fcm) {
  await new Promise((res) => setTimeout(res, 700));
  assert.equal(avisosPara(fcm).length, 0, `No debia haber avisos para …${fcm.slice(-6)}`);
}
const filasDe = (usuarioId) => query('SELECT usuario_id, sesion_id, token, plataforma FROM dispositivos WHERE usuario_id = ? ORDER BY id', [usuarioId]);
const sesionDe = async (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).jti;

describe('F-3: dispositivo y avisos por HTTP (modo registro)', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    const existe = (await query("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'dispositivos'"))[0].n;
    assert.equal(Number(existe), 1, 'Falta la tabla dispositivos: ejecute database/07_dispositivos.sql');
    inicio = Date.now();
    adminId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]))[0].id;
    unidadId = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 0)',
      [unico('Unidad'), `u${crypto.randomBytes(3).toString('hex')}`])).insertId;
    catId = (await query('INSERT INTO categorias (nombre) VALUES (?)', [unico('Cat')])).insertId;
    productoId = (await query('INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual, estado) VALUES (?, ?, ?, 5, 100000, ?)',
      [unico('Producto'), catId, unidadId, 'activo'])).insertId;
    await iniciarServidor();
    tokenAdmin = (await login(process.env.TEST_ADMIN_CORREO, process.env.TEST_ADMIN_CONTRASENA, 'web')).token;
  });

  after(async () => {
    try {
      const marca = `${MARCA}%`;
      const ped = '(SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?))';
      const prod = '(SELECT id FROM productos WHERE nombre LIKE ?)';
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
      // dispositivos se borra en cascada con sesiones y usuarios.
      for (const id of usuariosTemp) await query('DELETE FROM sesiones WHERE usuario_id = ?', [id]);
      await query('DELETE FROM sesiones WHERE usuario_id = ? AND creada_en >= FROM_UNIXTIME(?)', [adminId, Math.floor(inicio / 1000) - 5]);
      for (const id of usuariosTemp) await query('DELETE FROM usuarios WHERE id = ?', [id]);
    } finally {
      await pool.end();
      for (const p of procesos) p.kill();
      fs.rmSync(REGISTRO, { force: true });
    }
  });

  // ---------------- Registro del token ----------------

  test('PUT guarda el token en la sesion actual sin devolverlo; repetirlo no duplica', async () => {
    const r = await nuevoRepartidor({ registrar: false });
    const put = await api('PUT', '/repartidor/dispositivo', { token: r.token, cuerpo: { token: r.fcm } });
    assert.equal(put.estado, 200, put.texto);
    assert.deepEqual(put.json.data, { registrado: true, plataforma: 'android' });
    assert.ok(!put.texto.includes(r.fcm), 'la respuesta no debe incluir el token');
    assert.equal((await api('PUT', '/repartidor/dispositivo', { token: r.token, cuerpo: { token: r.fcm, plataforma: 'android' } })).estado, 200);
    const filas = await filasDe(r.id);
    assert.equal(filas.length, 1);
    assert.deepEqual([filas[0].sesion_id, filas[0].token, filas[0].plataforma], [await sesionDe(r.token), r.fcm, 'android']);
  });

  test('token renovado reemplaza al anterior; el mismo telefono con otro repartidor pasa a su sesion', async () => {
    const a = await nuevoRepartidor();
    const nuevo = tokenFcm();
    assert.equal((await api('PUT', '/repartidor/dispositivo', { token: a.token, cuerpo: { token: nuevo } })).estado, 200);
    assert.deepEqual((await filasDe(a.id)).map((f) => f.token), [nuevo]);
    const b = await nuevoRepartidor({ registrar: false });
    assert.equal((await api('PUT', '/repartidor/dispositivo', { token: b.token, cuerpo: { token: nuevo } })).estado, 200);
    assert.equal((await filasDe(a.id)).length, 0);
    assert.deepEqual((await filasDe(b.id)).map((f) => f.token), [nuevo]);
  });

  test('dos sesiones del mismo repartidor (dos telefonos) tienen cada una su token', async () => {
    const r = await nuevoRepartidor();
    const { token: otraSesion } = await login(r.correo, CLAVE_TEMP, 'movil');
    const fcm2 = tokenFcm();
    assert.equal((await api('PUT', '/repartidor/dispositivo', { token: otraSesion, cuerpo: { token: fcm2 } })).estado, 200);
    assert.deepEqual((await filasDe(r.id)).map((f) => f.token), [r.fcm, fcm2]);
  });

  test('PUT valida token y plataforma (400) sin guardar nada', async () => {
    const r = await nuevoRepartidor({ registrar: false });
    const casos = [
      [{}, 'token'], [{ token: '' }, 'token'], [{ token: 'con espacio' }, 'token'], [{ token: 'x'.repeat(513) }, 'token'],
      [{ token: 12345 }, 'token'], [{ token: tokenFcm(), plataforma: 'ios' }, 'plataforma'],
    ];
    for (const [cuerpo, campo] of casos) {
      const res = await api('PUT', '/repartidor/dispositivo', { token: r.token, cuerpo });
      assert.equal(res.estado, 400, JSON.stringify(cuerpo));
      assert.equal(res.json.codigo, 'VALIDACION');
      assert.ok(res.json.errores.some((e) => e.campo === campo), JSON.stringify(res.json.errores));
    }
    assert.equal((await api('PUT', '/repartidor/dispositivo', { token: r.token, cuerpo: [] })).estado, 400);
    assert.equal((await filasDe(r.id)).length, 0);
  });

  test('solo el repartidor: administrador 403, sin sesion 401', async () => {
    assert.equal((await api('PUT', '/repartidor/dispositivo', { cuerpo: { token: tokenFcm() } })).estado, 403);
    assert.equal((await api('DELETE', '/repartidor/dispositivo')).estado, 403);
    assert.equal((await api('PUT', '/repartidor/dispositivo', { token: null, cuerpo: { token: tokenFcm() } })).estado, 401);
    assert.equal((await api('DELETE', '/repartidor/dispositivo', { token: null })).estado, 401);
  });

  test('DELETE borra solo el token de la sesion actual; repetirlo responde 200 con borrado false', async () => {
    const r = await nuevoRepartidor();
    const { token: otraSesion } = await login(r.correo, CLAVE_TEMP, 'movil');
    const fcm2 = tokenFcm();
    await api('PUT', '/repartidor/dispositivo', { token: otraSesion, cuerpo: { token: fcm2 } });
    const d1 = await api('DELETE', '/repartidor/dispositivo', { token: r.token });
    assert.equal(d1.estado, 200, d1.texto);
    assert.deepEqual(d1.json.data, { borrado: true });
    assert.deepEqual((await filasDe(r.id)).map((f) => f.token), [fcm2]);
    assert.deepEqual((await api('DELETE', '/repartidor/dispositivo', { token: r.token })).json.data, { borrado: false });
  });

  // ---------------- Avisos ----------------

  test('despacho de hoy: aviso al repartidor con numero, tienda y ruta, sin montos', async () => {
    const r = await nuevoRepartidor();
    const otro = await nuevoRepartidor();
    const rutaId = await nuevaRuta();
    await asignar(rutaId, r.id, hoy());
    const p = await pendiente(rutaId);
    const res = await api('POST', `/pedidos/${p.id}/despachar`, { cuerpo: { ruta_id: rutaId, fecha_entrega: hoy() } });
    assert.equal(res.estado, 200, res.texto);
    const [aviso] = await esperarAvisos(r.fcm);
    assert.equal(aviso.titulo, 'Nuevo pedido para hoy');
    assert.equal(aviso.cuerpo, `${res.json.data.numero} · ${p.tienda} · Ruta ${await nombreRuta(rutaId)}`);
    assert.deepEqual(aviso.datos, { tipo: 'pedido_despachado', fecha: hoy(), pedido_id: p.id });
    assert.equal(aviso.etiqueta, `ruta-${hoy()}`);
    assert.doesNotMatch(JSON.stringify(aviso), /total|saldo|limite|credito|\$/i);
    await sinAvisos(otro.fcm);
  });

  test('despacho para otro dia: "Nuevo pedido para el dd/mm"', async () => {
    const r = await nuevoRepartidor();
    const rutaId = await nuevaRuta();
    const manana = sumarDias(hoy(), 1);
    await asignar(rutaId, r.id, manana);
    const p = await pendiente(rutaId);
    assert.equal((await api('POST', `/pedidos/${p.id}/despachar`, { cuerpo: { ruta_id: rutaId, fecha_entrega: manana } })).estado, 200);
    const [aviso] = await esperarAvisos(r.fcm);
    assert.equal(aviso.titulo, `Nuevo pedido para el ${fechaCorta(manana)}`);
    assert.equal(aviso.etiqueta, `ruta-${manana}`);
  });

  test('crear asignacion: "Ruta asignada" al repartidor asignado', async () => {
    const r = await nuevoRepartidor();
    const rutaId = await nuevaRuta();
    const manana = sumarDias(hoy(), 1);
    const res = await api('POST', '/asignaciones', { cuerpo: { ruta_id: rutaId, repartidor_id: r.id, fecha: manana } });
    assert.equal(res.estado, 201, res.texto);
    const [aviso] = await esperarAvisos(r.fcm);
    assert.equal(aviso.titulo, 'Ruta asignada');
    assert.equal(aviso.cuerpo, `Ruta ${await nombreRuta(rutaId)} para el ${fechaCorta(manana)}`);
    assert.deepEqual(aviso.datos, { tipo: 'ruta_asignada', fecha: manana });
  });

  test('cambiar repartidor: el nuevo recibe "Ruta asignada" con pendientes y el anterior "Ruta reasignada"', async () => {
    const viejo = await nuevoRepartidor();
    const nuevo = await nuevoRepartidor();
    const rutaId = await nuevaRuta();
    const id = (await asignar(rutaId, viejo.id, hoy())).insertId;
    for (let i = 0; i < 2; i++) {
      const p = await pendiente(rutaId);
      await despacharPedido(adminId, p.id, { ruta_id: rutaId, fecha_entrega: hoy() }); // en este proceso: sin avisos
    }
    const res = await api('PATCH', `/asignaciones/${id}`, { cuerpo: { repartidor_id: nuevo.id } });
    assert.equal(res.estado, 200, res.texto);
    const ruta = await nombreRuta(rutaId);
    const [aNuevo] = await esperarAvisos(nuevo.fcm);
    assert.equal(aNuevo.titulo, 'Ruta asignada');
    assert.equal(aNuevo.cuerpo, `Ruta ${ruta} para hoy · 2 entregas pendientes`);
    const [aViejo] = await esperarAvisos(viejo.fcm);
    assert.equal(aViejo.titulo, 'Ruta reasignada');
    assert.equal(aViejo.cuerpo, `La ruta ${ruta} de hoy pasó a otro repartidor.`);
    assert.deepEqual(aViejo.datos, { tipo: 'ruta_retirada', fecha: hoy() });
    // Mismo repartidor otra vez: no avisa.
    assert.equal((await api('PATCH', `/asignaciones/${id}`, { cuerpo: { repartidor_id: nuevo.id } })).estado, 200);
    await new Promise((res2) => setTimeout(res2, 700));
    assert.equal(avisosPara(nuevo.fcm).length, 1);
  });

  test('eliminar asignacion: "Ruta retirada" al repartidor que la tenia', async () => {
    const r = await nuevoRepartidor();
    const rutaId = await nuevaRuta();
    const manana = sumarDias(hoy(), 1);
    const id = (await asignar(rutaId, r.id, manana)).insertId;
    assert.equal((await api('DELETE', `/asignaciones/${id}`)).estado, 200);
    const [aviso] = await esperarAvisos(r.fcm);
    assert.equal(aviso.titulo, 'Ruta retirada');
    assert.equal(aviso.cuerpo, `Se quitó la ruta ${await nombreRuta(rutaId)} del ${fechaCorta(manana)}.`);
  });

  test('dia pasado: reasignar entregas atrasadas no avisa a nadie', async () => {
    const viejo = await nuevoRepartidor();
    const nuevo = await nuevoRepartidor();
    const rutaId = await nuevaRuta();
    const ayer = sumarDias(hoy(), -1);
    const id = (await asignar(rutaId, viejo.id, ayer)).insertId;
    const p = await pendiente(rutaId);
    await despacharPedido(adminId, p.id, { ruta_id: rutaId, fecha_entrega: ayer });
    const res = await api('PATCH', `/asignaciones/${id}`, { cuerpo: { repartidor_id: nuevo.id } });
    assert.equal(res.estado, 200, res.texto);
    await sinAvisos(nuevo.fcm);
    assert.equal(avisosPara(viejo.fcm).length, 0);
  });

  test('sesion cerrada (logout) o vencida: no recibe avisos', async () => {
    const cerrada = await nuevoRepartidor();
    assert.equal((await api('POST', '/auth/logout', { token: cerrada.token })).estado, 200);
    const vencida = await nuevoRepartidor();
    await query('UPDATE sesiones SET expira_en = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE id = ?', [await sesionDe(vencida.token)]);
    for (const r of [cerrada, vencida]) {
      const rutaId = await nuevaRuta();
      assert.equal((await api('POST', '/asignaciones', { cuerpo: { ruta_id: rutaId, repartidor_id: r.id, fecha: hoy() } })).estado, 201);
    }
    await sinAvisos(cerrada.fcm);
    assert.equal(avisosPara(vencida.fcm).length, 0);
  });

  test('token rechazado por FCM: se borra del registro', async () => {
    const r = await nuevoRepartidor({ prefijo: 'token-invalido' });
    assert.equal((await filasDe(r.id)).length, 1);
    const rutaId = await nuevaRuta();
    assert.equal((await api('POST', '/asignaciones', { cuerpo: { ruta_id: rutaId, repartidor_id: r.id, fecha: hoy() } })).estado, 201);
    await esperarAvisos(r.fcm);
    for (let i = 0; i < 30 && (await filasDe(r.id)).length; i++) await new Promise((res) => setTimeout(res, 100));
    assert.equal((await filasDe(r.id)).length, 0);
  });

  test('si el envio falla, el despacho responde 200 igual y el token no se borra', async () => {
    const r = await nuevoRepartidor({ prefijo: 'falla-envio' });
    const rutaId = await nuevaRuta();
    await asignar(rutaId, r.id, hoy());
    const p = await pendiente(rutaId);
    const res = await api('POST', `/pedidos/${p.id}/despachar`, { cuerpo: { ruta_id: rutaId, fecha_entrega: hoy() } });
    assert.equal(res.estado, 200, res.texto);
    assert.equal(res.json.data.estado, 'despachado');
    await sinAvisos(r.fcm);
    assert.equal((await filasDe(r.id)).length, 1);
    assert.equal((await api('GET', '/salud', { token: null })).estado, 200, 'el servidor sigue vivo');
  });
});
