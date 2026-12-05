'use strict';
// Pruebas del Modulo 5, B10: tiene_movimientos de categorias y unidades considera pedidos.
// Servidor propio (puerto 3115). Datos con marca T<EJECUCION>, borrados al final por SQL.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');

const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });
const { pool } = require('../src/config/db');
const { hoyNegocio } = require('../src/utils/fechas');

const PUERTO = 3115;
const BASE = `http://127.0.0.1:${PUERTO}/api`;
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const procesos = [];
let bd; let inicio; let contador = 0; let tokenAdmin; let adminId;
const unico = (e) => `${MARCA} ${e} ${++contador}`;
const abrev = () => crypto.randomBytes(3).toString('hex');

async function api(metodo, ruta, cuerpo) {
  const h = { Authorization: `Bearer ${tokenAdmin}` };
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

function exito(r, estado) {
  assert.equal(r.estado, estado, r.texto);
  assert.equal(r.json.ok, true);
  return r.json.data;
}
function fallo(r, estado, codigo) {
  assert.equal(r.estado, estado, r.texto);
  assert.equal(r.json.ok, false);
  if (codigo) assert.equal(r.json.codigo, codigo, r.texto);
}

describe('Modulo 5 B10: catalogo con pedidos', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    inicio = Date.now();
    bd = await mysql.createConnection({
      host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
      user: process.env.DB_USUARIO, password: process.env.DB_CONTRASENA, database: process.env.DB_NOMBRE || 'distrigo',
      timezone: 'Z', decimalNumbers: true,
    });
    await iniciarServidor();
    const r = await fetch(`${BASE}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ correo: process.env.TEST_ADMIN_CORREO, contrasena: process.env.TEST_ADMIN_CONTRASENA, cliente: 'web' }),
    });
    assert.equal(r.status, 200);
    const d = (await r.json()).data;
    tokenAdmin = d.token; adminId = d.usuario.id;
  });

  after(async () => {
    try {
      const m = `${MARCA}%`;
      const ped = 'SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?)';
      // M6: pagos antes que los pedidos (FK RESTRICT de pagos.pedido_id).
      await bd.query(`DELETE FROM pagos WHERE pedido_id IN (${ped})`, [m]);
      await bd.query(`DELETE FROM pedido_estados WHERE pedido_id IN (${ped})`, [m]);
      await bd.query(`DELETE FROM pedido_detalle WHERE pedido_id IN (${ped})`, [m]);
      await bd.query('DELETE FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?)', [m]);
      await bd.query('DELETE FROM clientes WHERE nombre LIKE ?', [m]);
      await bd.query('DELETE FROM productos WHERE nombre LIKE ?', [m]);
      await bd.query('DELETE FROM categorias WHERE nombre LIKE ?', [m]);
      await bd.query('DELETE FROM unidades_medida WHERE nombre LIKE ?', [m]);
      await bd.query('DELETE FROM sesiones WHERE usuario_id = ? AND creada_en >= FROM_UNIXTIME(?)', [adminId, Math.floor(inicio / 1000) - 5]);
    } finally {
      await bd.end(); await pool.end();
      for (const p of procesos) p.kill();
    }
  });

  const nuevaCat = async () => exito(await api('POST', '/categorias', { nombre: unico('Cat'), controla_lotes: false }), 201);
  const nuevaUni = async () => exito(await api('POST', '/unidades-medida', { nombre: unico('Uni'), abreviatura: abrev(), permite_decimales: true }), 201);

  test('P5-31 producto solo en pedidos bloquea cambiar lotes de su categoria y decimales de su unidad', async () => {
    const cat = await nuevaCat(); const uni = await nuevaUni();
    const catLibre = await nuevaCat(); const uniLibre = await nuevaUni();
    assert.equal(cat.tiene_movimientos, false);
    assert.equal(uni.tiene_movimientos, false);

    const [p] = await bd.query(
      'INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual) VALUES (?, ?, ?, 5, 0)',
      [unico('Producto'), cat.id, uni.id]);
    const [c] = await bd.query('INSERT INTO clientes (nombre, contacto, telefono, direccion) VALUES (?, ?, ?, ?)',
      [unico('Tienda'), 'Ana', '0991234567', 'Calle 1']);
    const [pe] = await bd.query(
      "INSERT INTO pedidos (cliente_id, tipo_pago, estado, total, fecha_pedido, creado_por) VALUES (?, 'contado', 'pendiente', 7.50, ?, ?)",
      [c.insertId, hoyNegocio(), adminId]);
    await bd.query('INSERT INTO pedido_detalle (pedido_id, producto_id, cantidad, precio_unitario, subtotal) VALUES (?, ?, 1.5, 5, 7.5)',
      [pe.insertId, p.insertId]);
    const [mov] = await bd.query('SELECT COUNT(*) AS n FROM movimientos_inventario WHERE producto_id = ?', [p.insertId]);
    assert.equal(mov[0].n, 0);

    assert.equal(exito(await api('GET', `/categorias/${cat.id}`), 200).tiene_movimientos, true);
    assert.equal(exito(await api('GET', `/unidades-medida/${uni.id}`), 200).tiene_movimientos, true);

    const rc = await api('PUT', `/categorias/${cat.id}`, { controla_lotes: true });
    fallo(rc, 409, 'CAMBIO_LOTES_NO_PERMITIDO');
    assert.match(rc.texto, /movimientos de inventario o pedidos/);
    const ru = await api('PUT', `/unidades-medida/${uni.id}`, { permite_decimales: false });
    fallo(ru, 409, 'CAMBIO_NO_PERMITIDO');
    assert.match(ru.texto, /movimientos de inventario o pedidos/);

    // sin pedidos ni movimientos se puede cambiar
    assert.equal(exito(await api('PUT', `/categorias/${catLibre.id}`, { controla_lotes: true }), 200).controla_lotes, true);
    assert.equal(exito(await api('PUT', `/unidades-medida/${uniLibre.id}`, { permite_decimales: false }), 200).permite_decimales, false);

    // desactivar sigue bloqueado por productos activos
    fallo(await api('PATCH', `/categorias/${cat.id}/estado`, { estado: 'inactivo' }), 409, 'CATEGORIA_EN_USO');
  });

  // Conexion aparte (otra sesion MySQL) para simular un pedido en curso que bloquea el producto.
  const conexionAparte = () => mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USUARIO, password: process.env.DB_CONTRASENA, database: process.env.DB_NOMBRE || 'distrigo',
    timezone: 'Z', decimalNumbers: true,
  });
  const pausa = (ms) => new Promise((res) => setTimeout(res, ms));

  /** Comprueba que la promesa sigue pendiente tras ms. */
  async function sigueEsperando(promesa, ms = 500) {
    const marca = Symbol('espera');
    const primero = await Promise.race([promesa, pausa(ms).then(() => marca)]);
    assert.equal(primero, marca, 'El PUT debia esperar el bloqueo del producto y ya respondio');
  }

  async function bloqueoConPedidoEnCurso({ recurso, ruta, cuerpo, codigo, campo, valorOriginal }) {
    const cat = recurso === 'cat' ? await nuevaCat() : null;
    const uni = recurso === 'uni' ? await nuevaUni() : null;
    const catP = cat ?? await nuevaCat(); const uniP = uni ?? await nuevaUni();
    const [p] = await bd.query(
      'INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual) VALUES (?, ?, ?, 5, 0)',
      [unico('Producto'), catP.id, uniP.id]);
    const [c] = await bd.query('INSERT INTO clientes (nombre, contacto, telefono, direccion) VALUES (?, ?, ?, ?)',
      [unico('Tienda'), 'Ana', '0991234567', 'Calle 1']);
    const id = (cat ?? uni).id;
    const aparte = await conexionAparte();
    let promesa;
    try {
      await aparte.query('SET SESSION innodb_lock_wait_timeout = 30');
      await aparte.beginTransaction();
      await aparte.query('SELECT id FROM productos WHERE id = ? FOR UPDATE', [p.insertId]);
      const [pe] = await aparte.query(
        "INSERT INTO pedidos (cliente_id, tipo_pago, estado, total, fecha_pedido, creado_por) VALUES (?, 'contado', 'pendiente', 7.50, ?, ?)",
        [c.insertId, hoyNegocio(), adminId]);
      await aparte.query('INSERT INTO pedido_detalle (pedido_id, producto_id, cantidad, precio_unitario, subtotal) VALUES (?, ?, 1, 5, 5)',
        [pe.insertId, p.insertId]);
      // sin commit: el pedido aun no es visible, el PUT debe quedar esperando el bloqueo del producto
      promesa = api('PUT', ruta(id), cuerpo);
      await sigueEsperando(promesa);
      await aparte.commit();
      const r = await Promise.race([promesa, pausa(10000).then(() => { throw new Error('El PUT no respondio tras el COMMIT'); })]);
      fallo(r, 409, codigo);
      const [filas] = await bd.query(`SELECT ${campo} AS v FROM ${recurso === 'cat' ? 'categorias' : 'unidades_medida'} WHERE id = ?`, [id]);
      assert.equal(Boolean(filas[0].v), valorOriginal, 'El recurso no debia cambiar');
    } finally {
      try { await aparte.rollback(); } catch { /* ya confirmado o caida */ }
      await aparte.end();
      if (promesa) await promesa.catch(() => {});
    }
  }

  test('P5-31b PUT de lotes espera el bloqueo de un pedido en curso y luego responde 409', { timeout: 40000 }, async () => {
    await bloqueoConPedidoEnCurso({
      recurso: 'cat', ruta: (i) => `/categorias/${i}`, cuerpo: { controla_lotes: true },
      codigo: 'CAMBIO_LOTES_NO_PERMITIDO', campo: 'controla_lotes', valorOriginal: false,
    });
  });

  test('P5-31c PUT de decimales espera el bloqueo de un pedido en curso y luego responde 409', { timeout: 40000 }, async () => {
    await bloqueoConPedidoEnCurso({
      recurso: 'uni', ruta: (i) => `/unidades-medida/${i}`, cuerpo: { permite_decimales: false },
      codigo: 'CAMBIO_NO_PERMITIDO', campo: 'permite_decimales', valorOriginal: true,
    });
  });

  test('P5-31d control: sin transaccion abierta, el cambio con productos sin pedidos responde 200 de inmediato', { timeout: 20000 }, async () => {
    const cat = await nuevaCat(); const uni = await nuevaUni();
    await bd.query('INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual) VALUES (?, ?, ?, 5, 0)',
      [unico('Producto'), cat.id, uni.id]);
    const t0 = Date.now();
    assert.equal(exito(await api('PUT', `/categorias/${cat.id}`, { controla_lotes: true }), 200).controla_lotes, true);
    assert.equal(exito(await api('PUT', `/unidades-medida/${uni.id}`, { permite_decimales: false }), 200).permite_decimales, false);
    assert.ok(Date.now() - t0 < 3000, 'Los PUT no deben esperar sin bloqueos');
    // renombrar sin cambiar el control no usa el bloqueo y sigue funcionando
    exito(await api('PUT', `/categorias/${cat.id}`, { nombre: unico('Cat') }), 200);
  });

  // P5-30: FK y CHECK de movimientos_inventario. Va en esta suite porque ya tiene conexion SQL y limpieza
  // por marca; todo ocurre dentro de una transaccion con ROLLBACK, asi que no queda ningun movimiento ni pedido.
  test('P5-30 FK y CHECK de movimientos_inventario', async () => {
    const cat = await nuevaCat(); const uni = await nuevaUni();
    const [p] = await bd.query(
      'INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual) VALUES (?, ?, ?, 5, 0)',
      [unico('Producto'), cat.id, uni.id]);
    const [c] = await bd.query('INSERT INTO clientes (nombre, contacto, telefono, direccion) VALUES (?, ?, ?, ?)',
      [unico('Tienda'), 'Ana', '0991234567', 'Calle 1']);
    const mov = (tipoRef, idRef) => bd.query(
      `INSERT INTO movimientos_inventario (producto_id, tipo, cantidad, stock_anterior, stock_resultante, motivo,
         fecha_movimiento, referencia_tipo, referencia_id, usuario_id)
       VALUES (?, 'salida', 1, 1, 0, 'despacho', ?, ?, ?, ?)`,
      [p.insertId, hoyNegocio(), tipoRef, idRef, adminId]);

    await bd.beginTransaction();
    try {
      const [[{ inexistente }]] = await bd.query('SELECT COALESCE(MAX(id), 0) + 1000000 AS inexistente FROM pedidos');
      // (a) pedido inexistente -> FK
      await assert.rejects(mov('pedido', inexistente),
        (e) => e.code === 'ER_NO_REFERENCED_ROW_2' && /fk_mov_referencia_pedido/.test(e.message));
      const [pe] = await bd.query(
        "INSERT INTO pedidos (cliente_id, tipo_pago, estado, total, fecha_pedido, creado_por) VALUES (?, 'contado', 'pendiente', 5, ?, ?)",
        [c.insertId, hoyNegocio(), adminId]);
      const esCheck = (e) => (e.errno === 4025 || e.code === 'ER_CONSTRAINT_FAILED') && /chk_mov_referencia/.test(e.message);
      // (b) tipo pedido sin id -> CHECK
      await assert.rejects(mov('pedido', null), esCheck);
      // (c) sin tipo pero con id de un pedido existente -> CHECK
      await assert.rejects(mov(null, pe.insertId), esCheck);
      // (d) control: sin referencia (p. ej. una entrada) -> OK
      await mov(null, null);
      // (e) borrar un pedido con movimientos -> FK RESTRICT
      await mov('pedido', pe.insertId);
      await assert.rejects(bd.query('DELETE FROM pedidos WHERE id = ?', [pe.insertId]),
        (e) => e.code === 'ER_ROW_IS_REFERENCED_2' && /fk_mov_referencia_pedido/.test(e.message));
    } finally {
      await bd.rollback();
    }
    const [n] = await bd.query('SELECT COUNT(*) AS n FROM movimientos_inventario WHERE producto_id = ?', [p.insertId]);
    assert.equal(n[0].n, 0);
  });
});
