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
});
