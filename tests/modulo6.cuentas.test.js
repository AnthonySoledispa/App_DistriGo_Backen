'use strict';
// Pruebas del Modulo 6 (B10) por HTTP: saldo real en las tiendas y regresion del M4 (P6-13 a P6-15), concurrencia de un
// abono con crear y despachar pedidos de la misma tienda (P6-29) y rendimiento (P6-33). Servidor propio en 3118.
// Requiere BD con scripts 00 a 06b y TEST_ADMIN_* en .env. Datos con marca T<EJECUCION>, borrados al final (pagos primero).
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

const PUERTO = 3118;
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const CLAVE_TEMP = `Tmp${crypto.randomBytes(6).toString('hex')}!9`;
let servidor; let inicio; let contador = 0;
let adminId; let tokenAdmin; let repId; let unidadId; let catId; let productoId;
const unico = (e) => `${MARCA} ${e} ${++contador}`;
const hoy = () => hoyNegocio();

const CLAVES_TIENDA = ['id', 'nombre', 'contacto', 'telefono', 'direccion', 'ruta_id', 'ruta_nombre', 'ruta_estado',
  'limite_credito', 'saldo_pendiente', 'credito_disponible', 'credito_excedido', 'estado', 'creado_por', 'creado_en', 'actualizado_en'];
const CLAVES_COMPRA = ['pedido_id', 'numero', 'fecha', 'estado', 'tipo_pago', 'total', 'saldo'];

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
  servidor = spawn(process.execPath, ['src/server.js'], {
    cwd: RAIZ,
    env: { ...process.env, PUERTO: String(PUERTO), HOST: '127.0.0.1', LOGIN_MAX_INTENTOS: '1000', COBRO_CONTADO_OBLIGATORIO: 'true' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PUERTO}/api/salud`)).status === 200) return; } catch { /* aun no arranca */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('El servidor de pruebas no arranco');
}

/** Tienda con ruta propia y una asignacion de hoy al repartidor temporal (para poder despachar). */
async function tienda(limite) {
  const rutaId = (await query('INSERT INTO rutas (nombre, estado) VALUES (?, ?)', [unico('Ruta'), 'activo'])).insertId;
  await query('INSERT INTO asignaciones_ruta (ruta_id, repartidor_id, fecha, creado_por) VALUES (?, ?, ?, ?)', [rutaId, repId, hoy(), adminId]);
  return (await query(
    "INSERT INTO clientes (nombre, contacto, telefono, direccion, ruta_id, limite_credito, estado, creado_por) VALUES (?, 'Ana', '0991234567', 'Calle 1', ?, ?, 'activo', ?)",
    [unico('Tienda'), rutaId, limite, adminId])).insertId;
}

/** POST /pedidos: producto a 5 la unidad, `cantidad` unidades. */
const crearPedido = (cliente, tipo, cantidad) =>
  api('POST', '/pedidos', { cuerpo: { cliente_id: cliente, tipo_pago: tipo, lineas: [{ producto_id: productoId, cantidad }] } });

/** Crea, despacha y deja ENTREGADO (directo en BD, como lo dejaria el repartidor) un pedido; devuelve su id. */
async function entregado(cliente, tipo, cantidad) {
  const r = await crearPedido(cliente, tipo, cantidad);
  assert.equal(r.estado, 201, r.texto);
  const d = await api('POST', `/pedidos/${r.json.data.id}/despachar`, { cuerpo: {} });
  assert.equal(d.estado, 200, d.texto);
  await query("UPDATE pedidos SET estado = 'entregado', entregado_en = UTC_TIMESTAMP(), entregado_por = ? WHERE id = ?", [repId, r.json.data.id]);
  return r.json.data.id;
}

const abonar = (pedidoId, monto) => api('POST', '/pagos', { cuerpo: { pedido_id: pedidoId, monto } });
const tiendaApi = async (id) => (await api('GET', `/clientes/${id}`)).json.data;

describe('Modulo 6 (B10): saldo real, regresion de tiendas, concurrencia y rendimiento', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    inicio = Date.now();
    adminId = (await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]))[0].id;
    repId = (await query("INSERT INTO usuarios (nombre, correo, contrasena_hash, rol) VALUES (?, ?, ?, 'repartidor')",
      [unico('Repartidor'), `${MARCA.toLowerCase()}r@prueba.local`, await hashear(CLAVE_TEMP)])).insertId;
    unidadId = (await query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 0)',
      [unico('Unidad'), `u${crypto.randomBytes(3).toString('hex')}`])).insertId;
    catId = (await query('INSERT INTO categorias (nombre) VALUES (?)', [unico('Cat')])).insertId;
    productoId = (await query('INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual, estado) VALUES (?, ?, ?, 5, 100000, ?)',
      [unico('Producto'), catId, unidadId, 'activo'])).insertId;
    await iniciarServidor();
    const r = await api('POST', '/auth/login', { token: null, cuerpo: { correo: process.env.TEST_ADMIN_CORREO, contrasena: process.env.TEST_ADMIN_CONTRASENA, cliente: 'web' } });
    assert.equal(r.estado, 200, r.texto);
    tokenAdmin = r.json.data.token;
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
      if (repId) await query('DELETE FROM usuarios WHERE id = ?', [repId]);
      await query('DELETE FROM sesiones WHERE usuario_id = ? AND creada_en >= FROM_UNIXTIME(?)', [adminId, Math.floor(inicio / 1000) - 5]);
    } finally {
      await pool.end();
      if (servidor) servidor.kill();
    }
  });

  test('P6-13 RB-02 / CA-04: limite 100, pedido de 100 entregado, abono de 50 -> nuevo pedido de 50 entra; el de 1 mas -> 409', async () => {
    const c = await tienda(100);
    const p = await entregado(c, 'credito', 20); // 100
    const lleno = await crearPedido(c, 'credito', 1);
    assert.deepEqual([lleno.estado, lleno.json.codigo], [409, 'CREDITO_INSUFICIENTE']);
    assert.equal((await abonar(p, 50)).estado, 201);
    assert.deepEqual([(await tiendaApi(c)).saldo_pendiente, (await tiendaApi(c)).credito_disponible], [50, 50]);
    const nuevo = await crearPedido(c, 'credito', 10); // 50: credito liberado por el abono
    assert.equal(nuevo.estado, 201, nuevo.texto);
    const otro = await crearPedido(c, 'credito', 1); // pendiente de 50 + 50 de saldo = limite: ya no cabe
    assert.deepEqual([otro.estado, otro.json.codigo], [409, 'CREDITO_INSUFICIENTE']);
    assert.equal((await crearPedido(c, 'contado', 1)).estado, 201); // el contado no usa credito
  });

  test('P6-14 /clientes/:id/compras: saldo por pedido = total - pagos validos (los anulados no restan); claves exactas', async () => {
    const c = await tienda(1000);
    const a = await entregado(c, 'credito', 8); // 40
    const b = await entregado(c, 'contado', 2); // 10 (sin pago en esta prueba: contado nunca es deuda)
    await abonar(a, 15);
    const anul = (await abonar(a, 5)).json.data.pago.id;
    await api('PATCH', `/pagos/${anul}/anular`, { cuerpo: { motivo: 'prueba de compras' } });
    const r = (await api('GET', `/clientes/${c}/compras`)).json.data;
    assert.deepEqual(Object.keys(r.items[0]), CLAVES_COMPRA);
    const porId = Object.fromEntries(r.items.map((i) => [i.pedido_id, i]));
    assert.deepEqual([porId[a].total, porId[a].saldo], [40, 25]);
    assert.deepEqual([porId[b].total, porId[b].saldo], [10, 0]);
  });

  test('P6-15 /clientes y /clientes/:id: mismas claves del M4, valores con los pagos restados', async () => {
    const c = await tienda(200);
    const p = await entregado(c, 'credito', 12); // 60
    await abonar(p, 20.25);
    const uno = await tiendaApi(c);
    assert.deepEqual(Object.keys(uno), CLAVES_TIENDA);
    assert.deepEqual([uno.saldo_pendiente, uno.credito_disponible, uno.credito_excedido], [39.75, 160.25, false]);
    const nombre = (await query('SELECT nombre FROM clientes WHERE id = ?', [c]))[0].nombre;
    const lista = (await api('GET', `/clientes?buscar=${encodeURIComponent(nombre)}&limite=100`)).json.data;
    const fila = (lista.items ?? lista).find((x) => x.id === c);
    assert.deepEqual(Object.keys(fila), CLAVES_TIENDA);
    assert.equal(fila.saldo_pendiente, 39.75);
  });

  test('P6-29 abono simultaneo a crear un pedido a credito y a despachar otro de la misma tienda: sin deadlock y RB-02 respetado', async () => {
    for (let vuelta = 0; vuelta < 3; vuelta++) {
      const c = await tienda(150);
      const deuda = await entregado(c, 'credito', 20); // 100 entregado
      const pendiente = (await crearPedido(c, 'credito', 4)).json.data.id; // 20 pendiente, se despacha en la carrera
      // Saldo 120 de 150. En la carrera: abono de 30 (libera) y pedido nuevo de 50 (cabe solo si el abono entra antes).
      const [ab, nuevo, desp] = await Promise.all([
        abonar(deuda, 30),
        crearPedido(c, 'credito', 10),
        api('POST', `/pedidos/${pendiente}/despachar`, { cuerpo: {} }),
      ]);
      for (const r of [ab, nuevo, desp]) assert.notEqual(r.estado, 500, r.texto);
      assert.equal(ab.estado, 201, ab.texto);
      assert.equal(desp.estado, 200, desp.texto);
      assert.ok([201, 409].includes(nuevo.estado), nuevo.texto);
      if (nuevo.estado === 409) assert.equal(nuevo.json.codigo, 'CREDITO_INSUFICIENTE');
      const t = await tiendaApi(c);
      assert.equal(t.saldo_pendiente, nuevo.estado === 201 ? 140 : 90);
      assert.ok(t.saldo_pendiente <= 150, 'RB-02: nunca por encima del limite');
    }
  });

  test('P6-33 RNF-08: /cuentas-por-cobrar, /cuentas-por-cobrar/:id y /pagos responden en menos de 3 s', async () => {
    const c = await tienda(5000);
    const p = await entregado(c, 'credito', 200); // 1000
    for (let k = 0; k < 25; k++) await abonar(p, 1);
    for (const ruta of ['/cuentas-por-cobrar', '/cuentas-por-cobrar?incluir_sin_saldo=true&orden=antiguedad', `/cuentas-por-cobrar/${c}`,
      '/pagos', `/pagos?cliente_id=${c}&limite=100`]) {
      const t0 = Date.now();
      const r = await api('GET', ruta);
      const ms = Date.now() - t0;
      assert.equal(r.estado, 200, `${ruta}: ${r.texto}`);
      assert.ok(ms < 3000, `${ruta} tardo ${ms} ms`);
    }
  });
});
