'use strict';
// Pruebas del Modulo 4 (T6): historial de compras y saldo real en /clientes (P4-24, P4-25).
// Servidor propio en el puerto 3108. Requiere BD con scripts 00 a 04 y TEST_ADMIN_* en .env.
// Los datos llevan la marca T<EJECUCION> y se borran al final.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');

const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });

const { pool, query } = require('../src/config/db');
const Cliente = require('../src/models/cliente.model');
const S = require('../src/services/pedidos.service');

const PUERTO = 3108;
const BASE = `http://127.0.0.1:${PUERTO}/api`;
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const procesos = [];
let inicio;
let contador = 0;
let token;
let adminId;
let unidad;
let categoria;
let producto;

const unico = (e) => `${MARCA} ${e} ${++contador}`;

async function api(metodo, ruta) {
  const r = await fetch(BASE + ruta, { method: metodo, headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const texto = await r.text();
  let json = null;
  try { json = JSON.parse(texto); } catch { /* sin JSON */ }
  return { estado: r.status, json, texto };
}

async function exito(ruta) {
  const r = await api('GET', ruta);
  assert.equal(r.estado, 200, r.texto);
  assert.equal(r.json.ok, true);
  return r.json.data;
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
      if ((await fetch(`${BASE}/salud`)).status === 200) return;
    } catch { /* aun no arranca */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`El servidor de pruebas no arranco en el puerto ${PUERTO}`);
}

const nuevoCliente = (limite = 100) => Cliente.crear({
  nombre: unico('Tienda'), contacto: 'Ana', telefono: '0999990108', direccion: 'Calle 1',
  limiteCredito: limite, creadoPor: adminId,
});
const crear = (cliente, tipo, cantidad = 1) =>
  S.crearPedido(adminId, { cliente_id: cliente, tipo_pago: tipo, lineas: [{ producto_id: producto, cantidad }] });

describe('Modulo 4 (T6): clientes con pedidos reales', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    inicio = Date.now();
    await iniciarServidor();
    const r = await fetch(`${BASE}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ correo: process.env.TEST_ADMIN_CORREO, contrasena: process.env.TEST_ADMIN_CONTRASENA, cliente: 'web' }),
    });
    const j = await r.json();
    assert.equal(r.status, 200);
    token = j.data.token; adminId = j.data.usuario.id;
    unidad = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 0)',
      [unico('Unidad'), `u${crypto.randomBytes(3).toString('hex')}`])).insertId;
    categoria = (await query('INSERT INTO categorias (nombre) VALUES (?)', [unico('Categoria')])).insertId;
    producto = (await query(
      'INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual, estado) VALUES (?, ?, ?, 10, 1000, ?)',
      [unico('Producto'), categoria, unidad, 'activo'])).insertId;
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
      await query('DELETE FROM sesiones WHERE usuario_id = ? AND creada_en >= FROM_UNIXTIME(?)', [adminId, Math.floor(inicio / 1000) - 5]);
    } finally {
      await pool.end();
      for (const p of procesos) p.kill();
    }
  });

  test('P4-24 historial: orden, formato, saldo por tipo, cancelados, filtros y paginacion', async () => {
    const cli = await nuevoCliente(1000);
    const vacio = await exito(`/clientes/${cli}/compras`);
    assert.deepEqual(vacio, { items: [], total: 0, pagina: 1, limite: 20 });

    const p1 = await crear(cli, 'contado', 2); // 20
    const p2 = await crear(cli, 'credito', 3); // 30
    const p3 = await crear(cli, 'credito', 1); // 10, se cancela
    const p4 = await crear(cli, 'credito', 4); // 40
    await S.cancelarPedido(adminId, p3.id, 'Cliente desistio');
    await query("UPDATE pedidos SET fecha_pedido = '2030-01-10' WHERE id = ?", [p1.id]);
    await query("UPDATE pedidos SET fecha_pedido = '2030-02-10' WHERE id IN (?, ?)", [p2.id, p3.id]);
    await query("UPDATE pedidos SET fecha_pedido = '2030-03-10' WHERE id = ?", [p4.id]);

    const r = await exito(`/clientes/${cli}/compras`);
    assert.equal(r.total, 4);
    assert.equal(r.pagina, 1);
    assert.equal(r.limite, 20);
    assert.deepEqual(r.items.map((i) => i.pedido_id), [p4.id, p3.id, p2.id, p1.id]);
    assert.deepEqual(Object.keys(r.items[0]), ['pedido_id', 'numero', 'fecha', 'estado', 'tipo_pago', 'total', 'saldo']);
    assert.equal(r.items[0].numero, `PED-${String(p4.id).padStart(6, '0')}`);
    assert.match(r.items[0].fecha, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual(r.items.map((i) => [i.estado, i.tipo_pago, i.total, i.saldo]), [
      ['pendiente', 'credito', 40, 40],
      ['cancelado', 'credito', 10, 0],
      ['pendiente', 'credito', 30, 30],
      ['pendiente', 'contado', 20, 0],
    ]);

    const f = await exito(`/clientes/${cli}/compras?desde=2030-02-01&hasta=2030-02-28`);
    assert.equal(f.total, 2);
    assert.deepEqual(f.items.map((i) => i.pedido_id), [p3.id, p2.id]);
    assert.equal((await exito(`/clientes/${cli}/compras?desde=2030-03-01`)).total, 1);
    assert.equal((await exito(`/clientes/${cli}/compras?hasta=2030-01-31`)).items[0].pedido_id, p1.id);

    const pag1 = await exito(`/clientes/${cli}/compras?pagina=1&limite=3`);
    const pag2 = await exito(`/clientes/${cli}/compras?pagina=2&limite=3`);
    assert.equal(pag1.total, 4);
    assert.equal(pag1.items.length, 3);
    assert.equal(pag2.items.length, 1);
    assert.equal(pag2.pagina, 2);
    assert.equal(pag2.items[0].pedido_id, p1.id);

    const otro = await nuevoCliente();
    assert.equal((await exito(`/clientes/${otro}/compras`)).total, 0);
    assert.equal((await api('GET', '/clientes/999999999/compras')).estado, 404);
  });

  test('P4-25 /clientes y /clientes/:id muestran saldo real y la cancelacion lo libera', async () => {
    const cli = await nuevoCliente(100);
    const claves = ['id', 'nombre', 'contacto', 'telefono', 'direccion', 'ruta_id', 'ruta_nombre', 'ruta_estado',
      'limite_credito', 'plazo_credito_dias', 'saldo_pendiente', 'credito_disponible', 'credito_excedido', 'estado', 'creado_por', 'creado_en', 'actualizado_en'];
    assert.equal((await exito(`/clientes/${cli}`)).saldo_pendiente, 0);

    await crear(cli, 'contado', 5); // no cuenta
    const a = await crear(cli, 'credito', 3); // 30
    const b = await crear(cli, 'credito', 2); // 20

    const uno = await exito(`/clientes/${cli}`);
    assert.deepEqual(Object.keys(uno), claves);
    assert.equal(uno.saldo_pendiente, 50);
    assert.equal(uno.credito_disponible, 50);
    assert.equal(uno.credito_excedido, false);

    const lista = await exito(`/clientes?buscar=${encodeURIComponent(MARCA)}&limite=100`);
    const fila = (lista.items ?? lista).find((c) => c.id === cli);
    assert.ok(fila, 'La tienda debe aparecer en el listado');
    assert.deepEqual(Object.keys(fila), claves);
    assert.equal(fila.saldo_pendiente, 50);
    assert.equal(fila.credito_disponible, 50);

    await S.cancelarPedido(adminId, a.id, 'Error de captura');
    const tras = await exito(`/clientes/${cli}`);
    assert.equal(tras.saldo_pendiente, 20);
    assert.equal(tras.credito_disponible, 80);
    await S.cancelarPedido(adminId, b.id, 'Error de captura');
    assert.equal((await exito(`/clientes/${cli}`)).saldo_pendiente, 0);
  });
});
