'use strict';
// Pruebas de integracion del Modulo 4 (T3): stock comprometido/disponible y proteccion por pedidos.
// Levanta su propio servidor (puerto 3107); requiere BD con scripts 00 a 04 y TEST_ADMIN_* en .env.
// Todos los datos llevan la marca T<EJECUCION> y se borran al final por SQL directo.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');

const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });

const inventario = require('../src/services/inventario.service');
const { conTransaccion, pool } = require('../src/config/db');

const PUERTO = 3107;
const BASE = `http://127.0.0.1:${PUERTO}/api`;
const EJECUCION = `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const MARCA = `T${EJECUCION}`;
const procesos = [];
let bd;
let inicio;
let contador = 0;
let tokenAdmin;
let adminId;
let categoria;
let unidad;
let cliente;

const unico = (etiqueta) => `${MARCA} ${etiqueta} ${++contador}`;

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
    cwd: RAIZ,
    env: { ...process.env, PUERTO: String(PUERTO), HOST: '127.0.0.1', LOGIN_MAX_INTENTOS: '1000' },
    stdio: 'ignore',
  });
  procesos.push(hijo);
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/salud`);
      if (r.status === 200) return;
    } catch { /* aun no arranca */ }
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
  return r.json;
}

async function crearProductoConStock(stock) {
  return exito(await api('POST', '/productos', {
    cuerpo: {
      nombre: unico('Producto'), categoria_id: categoria.id, unidad_id: unidad.id,
      precio_venta: 2.5, stock_minimo: 0, ...(stock > 0 ? { stock_inicial: stock } : {}),
    },
  }), 201);
}

/** Inserta por SQL un pedido (estado dado) con una linea del producto. Devuelve el id del pedido. */
async function insertarPedido(productoId, cantidad, estado = 'pendiente') {
  const total = Math.round(cantidad * 2.5 * 100) / 100;
  const [r] = await bd.query(
    `INSERT INTO pedidos (cliente_id, tipo_pago, estado, total, fecha_pedido, creado_por)
     VALUES (?, 'contado', ?, ?, CURDATE(), ?)`, [cliente.id, estado, total, adminId]);
  await bd.query(
    'INSERT INTO pedido_detalle (pedido_id, producto_id, cantidad, precio_unitario, subtotal) VALUES (?, ?, ?, 2.5, ?)',
    [r.insertId, productoId, cantidad, total]);
  return r.insertId;
}

const verProducto = async (id) => exito(await api('GET', `/productos/${id}`), 200);

describe('Modulo 4 (T3): productos con stock comprometido y disponible', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    inicio = Date.now();
    bd = await mysql.createConnection({
      host: process.env.DB_HOST || '127.0.0.1',
      port: Number(process.env.DB_PORT || 3306),
      user: process.env.DB_USUARIO,
      password: process.env.DB_CONTRASENA,
      database: process.env.DB_NOMBRE || 'distrigo',
      timezone: 'Z',
      decimalNumbers: true,
    });
    await bd.query("SET time_zone='+00:00'");
    await iniciarServidor();
    const l = await api('POST', '/auth/login', {
      token: null, cuerpo: { correo: process.env.TEST_ADMIN_CORREO, contrasena: process.env.TEST_ADMIN_CONTRASENA, cliente: 'web' },
    });
    assert.equal(l.estado, 200, l.texto);
    tokenAdmin = l.json.data.token; adminId = l.json.data.usuario.id;
    unidad = exito(await api('POST', '/unidades-medida', {
      cuerpo: { nombre: unico('Unidad'), abreviatura: `u${crypto.randomBytes(3).toString('hex')}`, permite_decimales: false },
    }), 201);
    categoria = exito(await api('POST', '/categorias', { cuerpo: { nombre: unico('Categoria'), controla_lotes: false } }), 201);
    cliente = exito(await api('POST', '/clientes', {
      cuerpo: { nombre: unico('Tienda'), contacto: 'Ana Gomez', telefono: '0999990107', direccion: 'Calle 1', limite_credito: 100 },
    }), 201);
  });

  after(async () => {
    try {
      const marca = `${MARCA}%`;
      const ped = '(SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?))';
      // M6: pagos antes que los pedidos (FK RESTRICT de pagos.pedido_id).
      await bd.query(`DELETE FROM pagos WHERE pedido_id IN ${ped}`, [marca]);
      await bd.query(`DELETE FROM pedido_estados WHERE pedido_id IN ${ped}`, [marca]);
      await bd.query(`DELETE FROM pedido_detalle WHERE pedido_id IN ${ped}`, [marca]);
      await bd.query('DELETE FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?)', [marca]);
      await bd.query('DELETE FROM clientes WHERE nombre LIKE ?', [marca]);
      await bd.query('DELETE FROM movimientos_inventario WHERE producto_id IN (SELECT id FROM productos WHERE nombre LIKE ?)', [marca]);
      await bd.query('DELETE FROM productos WHERE nombre LIKE ?', [marca]);
      await bd.query('DELETE FROM categorias WHERE nombre LIKE ?', [marca]);
      await bd.query('DELETE FROM unidades_medida WHERE nombre LIKE ?', [marca]);
      await bd.query('DELETE FROM sesiones WHERE usuario_id = ? AND creada_en >= FROM_UNIXTIME(?)', [adminId, Math.floor(inicio / 1000) - 5]);
    } finally {
      await bd.end();
      await pool.end();
      for (const p of procesos) p.kill();
    }
  });

  test('P4-T3-01 sin pedidos: comprometido 0 y disponible igual al vendible', async () => {
    const p = await crearProductoConStock(10);
    const v = await verProducto(p.id);
    assert.equal(v.stock_vendible, 10);
    assert.equal(v.stock_comprometido, 0);
    assert.equal(v.stock_disponible, 10);
  });

  test('P4-T3-02 pedido pendiente de 6 sobre stock 10: comprometido 6, disponible 4 (detalle y listado)', async () => {
    const p = await crearProductoConStock(10);
    await insertarPedido(p.id, 6);
    const v = await verProducto(p.id);
    assert.equal(v.stock_comprometido, 6);
    assert.equal(v.stock_disponible, 4);
    assert.equal(v.stock_vendible, 10);
    assert.equal(v.stock_bajo, false); // D2: stock_bajo sigue sobre el vendible
    const lista = exito(await api('GET', `/productos?buscar=${encodeURIComponent(p.nombre)}`), 200);
    const f = lista.find((x) => x.id === p.id);
    assert.ok(f, 'El producto debe aparecer en el listado');
    assert.equal(f.stock_comprometido, 6);
    assert.equal(f.stock_disponible, 4);
  });

  test('P4-T3-03 cancelado o despachado deja de comprometer', async () => {
    const p = await crearProductoConStock(10);
    const pedido = await insertarPedido(p.id, 6);
    assert.equal((await verProducto(p.id)).stock_comprometido, 6);
    await bd.query("UPDATE pedidos SET estado = 'cancelado' WHERE id = ?", [pedido]);
    let v = await verProducto(p.id);
    assert.equal(v.stock_comprometido, 0);
    assert.equal(v.stock_disponible, 10);
    await bd.query("UPDATE pedidos SET estado = 'despachado' WHERE id = ?", [pedido]);
    v = await verProducto(p.id);
    assert.equal(v.stock_comprometido, 0);
    assert.equal(v.stock_disponible, 10);
  });

  test('P4-T3-04 comprometido mayor que vendible deja disponible en 0 (no negativo)', async () => {
    const p = await crearProductoConStock(10);
    await insertarPedido(p.id, 7);
    await insertarPedido(p.id, 5);
    const v = await verProducto(p.id);
    assert.equal(v.stock_comprometido, 12);
    assert.equal(v.stock_disponible, 0);
    const lista = exito(await api('GET', `/productos?buscar=${encodeURIComponent(p.nombre)}`), 200);
    assert.equal(lista.find((x) => x.id === p.id).stock_disponible, 0);
  });

  test('P4-T3-05 (P4-27) producto solo en pedido_detalle: DELETE 409 PRODUCTO_CON_MOVIMIENTOS y tiene_movimientos', async () => {
    const p = await crearProductoConStock(0);
    assert.equal((await verProducto(p.id)).tiene_movimientos, false);
    await insertarPedido(p.id, 1, 'cancelado');
    assert.equal((await verProducto(p.id)).tiene_movimientos, true);
    const r = fallo(await api('DELETE', `/productos/${p.id}`), 409, 'PRODUCTO_CON_MOVIMIENTOS');
    assert.match(JSON.stringify(r), /pedidos/);
    assert.equal((await verProducto(p.id)).id, p.id);
  });

  test('P4-T3-06 obtenerStockVendible devuelve comprometido y disponible (con y sin bloqueo)', async () => {
    const p = await crearProductoConStock(10);
    await insertarPedido(p.id, 6);
    const sin = await conTransaccion((c) => inventario.obtenerStockVendible(c, p.id));
    assert.equal(sin.stock_vendible, 10);
    assert.equal(sin.stock_comprometido, 6);
    assert.equal(sin.stock_disponible, 4);
    const con = await conTransaccion((c) => inventario.obtenerStockVendible(c, p.id, { bloquear: true }));
    assert.equal(con.stock_comprometido, 6);
    assert.equal(con.stock_disponible, 4);
  });
});
