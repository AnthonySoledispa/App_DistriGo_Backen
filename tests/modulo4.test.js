'use strict';
// Pruebas del Modulo 4 (T7: endpoints de pedidos). node:test + fetch.
// La suite levanta su propio servidor (puerto 3106) y requiere la BD con los scripts 00 a 04,
// y TEST_ADMIN_* / TEST_REPARTIDOR_* en .env. Todos los datos llevan la marca T<EJECUCION> y se
// borran al final por SQL directo.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');

const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });

const { pool } = require('../src/config/db');
const { limpiar } = require('../scripts/limpiar-datos-e2e');

const PUERTO = 3106;
const BASE = `http://127.0.0.1:${PUERTO}/api`;
const EJECUCION = `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const MARCA = `T${EJECUCION}`;
const procesos = [];
let bd;
let inicio;
let contador = 0;
let tokenAdmin;
let tokenRepartidor;
let adminId;

const unico = (etiqueta) => `${MARCA} ${etiqueta} ${++contador}`;

async function api(metodo, ruta, { token = tokenAdmin, cuerpo, crudo } = {}) {
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  let body;
  if (crudo !== undefined) { body = crudo; h['Content-Type'] = 'application/json'; }
  else if (cuerpo !== undefined) { body = JSON.stringify(cuerpo); h['Content-Type'] = 'application/json'; }
  const r = await fetch(BASE + ruta, { method: metodo, headers: h, body });
  const texto = await r.text();
  let json = null;
  try { json = JSON.parse(texto); } catch { /* sin JSON */ }
  return { estado: r.status, json, texto };
}

const sinToken = (metodo, ruta, cuerpo) => api(metodo, ruta, { token: null, cuerpo });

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

async function login(correo, contrasena, cliente) {
  const r = await api('POST', '/auth/login', { token: null, cuerpo: { correo, contrasena, cliente } });
  assert.equal(r.estado, 200, r.texto);
  return r.json.data;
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

const errorEn = (r, campo) => {
  fallo(r, 400, 'VALIDACION');
  assert.ok(Array.isArray(r.json.errores) && r.json.errores.some((e) => e.campo === campo), `Falta error en ${campo}: ${r.texto}`);
};

let telContador = 0;
const telefonoNuevo = () => `09${String(10000000 + (++telContador)).slice(-8)}`;

const cuerpoCliente = (extra = {}) => ({
  nombre: unico('Tienda'), contacto: 'Maria Perez', telefono: telefonoNuevo(),
  direccion: 'Calle Principal 123', limite_credito: 100, ...extra,
});

async function crearRuta(etiqueta = 'Ruta', extra = {}) {
  return exito(await api('POST', '/rutas', { cuerpo: { nombre: unico(etiqueta), ...extra } }), 201);
}

async function crearCliente(extra = {}) {
  return exito(await api('POST', '/clientes', { cuerpo: cuerpoCliente(extra) }), 201);
}

async function conteo(tabla) {
  const [f] = await bd.query(`SELECT COUNT(*) AS n FROM ${tabla}`);
  return Number(f[0].n);
}
const conteos = async () => [await conteo('pedidos'), await conteo('pedido_detalle'), await conteo('pedido_estados')];

let unidadEntera;
let unidadDecimal;
let categoria;

async function nuevoProducto({ decimal = false, stock = 10, precio = 2.5 } = {}) {
  const [r] = await bd.query(
    'INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual, estado) VALUES (?, ?, ?, ?, ?, ?)',
    [unico('Producto'), categoria, decimal ? unidadDecimal : unidadEntera, precio, stock, 'activo']);
  return r.insertId;
}

const crearPedidoApi = (cliente, tipo, lineas, extra = {}) =>
  api('POST', '/pedidos', { cuerpo: { cliente_id: cliente, tipo_pago: tipo, lineas, ...extra } });

describe('Modulo 4: endpoints de pedidos', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO && process.env.TEST_REPARTIDOR_CORREO, 'Faltan TEST_ADMIN_* / TEST_REPARTIDOR_* en .env');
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
    const a = await login(process.env.TEST_ADMIN_CORREO, process.env.TEST_ADMIN_CONTRASENA, 'web');
    tokenAdmin = a.token; adminId = a.usuario.id;
    const rep = await login(process.env.TEST_REPARTIDOR_CORREO, process.env.TEST_REPARTIDOR_CONTRASENA, 'movil');
    tokenRepartidor = rep.token;
    const abre = () => `u${crypto.randomBytes(3).toString('hex')}`;
    unidadEntera = (await bd.query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 0)', [unico('UnidadE'), abre()]))[0].insertId;
    unidadDecimal = (await bd.query('INSERT INTO unidades_medida (nombre, abreviatura, permite_decimales) VALUES (?, ?, 1)', [unico('UnidadD'), abre()]))[0].insertId;
    categoria = (await bd.query('INSERT INTO categorias (nombre) VALUES (?)', [unico('Categoria')]))[0].insertId;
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
      const prod = '(SELECT id FROM productos WHERE nombre LIKE ?)';
      await bd.query(`DELETE FROM movimientos_inventario WHERE producto_id IN ${prod}`, [marca]);
      await bd.query(`DELETE FROM lotes WHERE producto_id IN ${prod}`, [marca]);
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

  const RUTAS_API = [['GET', '/pedidos'], ['GET', '/pedidos/1'], ['POST', '/pedidos'], ['PATCH', '/pedidos/1/cancelar']];
  const cuerpoDe = (m) => (m === 'GET' ? undefined : { motivo: 'prueba' });

  test('P4-01 el repartidor recibe 403 en las 4 rutas y no se crean filas', async () => {
    const antes = await conteos();
    for (const [m, ruta] of RUTAS_API) fallo(await api(m, ruta, { token: tokenRepartidor, cuerpo: cuerpoDe(m) }), 403, 'ACCESO_DENEGADO');
    assert.deepEqual(await conteos(), antes);
  });

  test('P4-02 sin token responde 401 TOKEN_AUSENTE', async () => {
    for (const [m, ruta] of RUTAS_API) fallo(await sinToken(m, ruta, cuerpoDe(m)), 401, 'TOKEN_AUSENTE');
  });

  test('P4-03 POST contado: 201 con la forma completa del detalle', async () => {
    const cli = await crearCliente();
    const a = await nuevoProducto({ stock: 20, precio: 2.5 });
    const b = await nuevoProducto({ decimal: true, stock: 20, precio: 2.99 });
    const d = exito(await crearPedidoApi(cli.id, 'contado', [{ producto_id: a, cantidad: 3 }, { producto_id: b, cantidad: 0.333 }],
      { observacion: 'Entregar temprano' }), 201);
    assert.match(d.numero, /^PED-\d{6,}$/);
    assert.equal(d.estado, 'pendiente');
    assert.equal(d.cancelable, true);
    assert.equal(d.cliente_id, cli.id);
    assert.equal(d.cliente_nombre, cli.nombre);
    assert.equal(d.tipo_pago, 'contado');
    assert.equal(d.observacion, 'Entregar temprano');
    assert.equal(typeof d.total, 'number');
    assert.equal(d.total, 8.5);
    assert.equal(d.creado_por, adminId);
    assert.match(d.fecha_pedido, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(d.lineas.length, 2);
    for (const l of d.lineas) {
      for (const k of ['cantidad', 'precio_unitario', 'subtotal']) assert.equal(typeof l[k], 'number', k);
      for (const k of ['id', 'producto_id', 'producto_nombre', 'unidad_abreviatura']) assert.ok(k in l, k);
    }
    assert.equal(d.lineas[1].subtotal, 1);
    assert.equal(d.historial.length, 1);
    assert.equal(d.historial[0].estado_anterior, null);
    assert.equal(d.historial[0].estado_nuevo, 'pendiente');
    for (const k of ['creado_en', 'actualizado_en', 'creado_por_nombre', 'cliente_estado']) assert.ok(k in d, k);
    assert.deepEqual(exito(await api('GET', `/pedidos/${d.id}`), 200), d);
  });

  test('P4-05 stock 5 y pide 6: 409 STOCK_INSUFICIENTE con disponible y sin filas (CA-03, TP-03)', async () => {
    const cli = await crearCliente();
    const p = await nuevoProducto({ stock: 5 });
    const antes = await conteos();
    const j = fallo(await crearPedidoApi(cli.id, 'contado', [{ producto_id: p, cantidad: 6 }]), 409, 'STOCK_INSUFICIENTE');
    assert.equal(j.detalles.disponible, 5);
    assert.equal(j.detalles.producto_id, p);
    assert.match(j.mensaje, /Disponible: 5/);
    assert.deepEqual(await conteos(), antes);
  });

  test('P4-09 credito: limite 50 y total 60 da 409 CREDITO_INSUFICIENTE con detalles y sin filas (CA-04, TP-04)', async () => {
    const cli = await crearCliente({ limite_credito: 50 });
    const p = await nuevoProducto({ stock: 100, precio: 20 });
    const antes = await conteos();
    const j = fallo(await crearPedidoApi(cli.id, 'credito', [{ producto_id: p, cantidad: 3 }]), 409, 'CREDITO_INSUFICIENTE');
    assert.ok(j.detalles && typeof j.detalles === 'object', 'Faltan detalles');
    assert.ok(Object.keys(j.detalles).length > 0);
    assert.deepEqual(await conteos(), antes);
  });

  test('P4-12/P4-13 cancelar con motivo: 200; repetir: 409 PEDIDO_NO_CANCELABLE', async () => {
    const cli = await crearCliente();
    const p = await nuevoProducto({ stock: 10 });
    const d = exito(await crearPedidoApi(cli.id, 'contado', [{ producto_id: p, cantidad: 2 }]), 201);
    const c = exito(await api('PATCH', `/pedidos/${d.id}/cancelar`, { cuerpo: { motivo: '  Cliente desistio  ' } }), 200);
    assert.equal(c.estado, 'cancelado');
    assert.equal(c.cancelable, false);
    assert.equal(c.historial.length, 2);
    assert.equal(c.historial[1].estado_nuevo, 'cancelado');
    assert.equal(c.historial[1].motivo, 'Cliente desistio');
    const j = fallo(await api('PATCH', `/pedidos/${d.id}/cancelar`, { cuerpo: { motivo: 'otra vez' } }), 409, 'PEDIDO_NO_CANCELABLE');
    assert.ok(j.detalles);
    fallo(await api('PATCH', '/pedidos/999999/cancelar', { cuerpo: { motivo: 'no existe' } }), 404, 'PEDIDO_NO_ENCONTRADO');
    for (const estado of ['despachado', 'entregado']) {
      const x = exito(await crearPedidoApi(cli.id, 'contado', [{ producto_id: p, cantidad: 1 }]), 201);
      await bd.query('UPDATE pedidos SET estado = ? WHERE id = ?', [estado, x.id]);
      fallo(await api('PATCH', `/pedidos/${x.id}/cancelar`, { cuerpo: { motivo: 'tarde' } }), 409, 'PEDIDO_NO_CANCELABLE');
    }
  });

  test('P4-19 validaciones de POST: 400 con el campo exacto y sin filas', async () => {
    const cli = await crearCliente();
    const p = await nuevoProducto({ stock: 10 });
    const q = await nuevoProducto({ stock: 10 });
    const ent = await nuevoProducto({ stock: 10 });
    const antes = await conteos();
    const ok = [{ producto_id: p, cantidad: 1 }];
    errorEn(await crearPedidoApi(cli.id, 'contado', []), 'lineas');
    errorEn(await api('POST', '/pedidos', { cuerpo: { cliente_id: cli.id, tipo_pago: 'contado' } }), 'lineas');
    errorEn(await crearPedidoApi(cli.id, 'contado', [{ producto_id: p, cantidad: 1 }, { producto_id: q, cantidad: 1 }, { producto_id: p, cantidad: 2 }]), 'lineas[2].producto_id');
    errorEn(await crearPedidoApi(cli.id, 'contado', [{ producto_id: p, cantidad: 1, precio_unitario: 0.01 }]), 'lineas[0].precio_unitario');
    errorEn(await crearPedidoApi(cli.id, 'contado', [{ producto_id: ent, cantidad: 1.5 }]), 'lineas[0].cantidad');
    errorEn(await crearPedidoApi(cli.id, 'contado', [{ producto_id: p, cantidad: 1 }, { producto_id: ent, cantidad: 2.5 }]), 'lineas[1].cantidad');
    errorEn(await crearPedidoApi(cli.id, 'efectivo', ok), 'tipo_pago');
    errorEn(await api('POST', '/pedidos', { cuerpo: { tipo_pago: 'contado', lineas: ok } }), 'cliente_id');
    errorEn(await crearPedidoApi(cli.id, 'contado', ok, { observacion: 'x'.repeat(256) }), 'observacion');
    assert.deepEqual(await conteos(), antes);
  });

  test('P4-19b cancelar sin motivo valido: 400 en motivo y el pedido sigue pendiente', async () => {
    const cli = await crearCliente();
    const p = await nuevoProducto({ stock: 10 });
    const d = exito(await crearPedidoApi(cli.id, 'contado', [{ producto_id: p, cantidad: 1 }]), 201);
    const url = `/pedidos/${d.id}/cancelar`;
    errorEn(await api('PATCH', url), 'motivo');
    errorEn(await api('PATCH', url, { cuerpo: {} }), 'motivo');
    errorEn(await api('PATCH', url, { cuerpo: { motivo: '  ' } }), 'motivo');
    errorEn(await api('PATCH', url, { cuerpo: { motivo: 'ab' } }), 'motivo');
    errorEn(await api('PATCH', url, { cuerpo: { motivo: 'x'.repeat(256) } }), 'motivo');
    fallo(await api('PATCH', '/pedidos/abc/cancelar', { cuerpo: { motivo: 'valido' } }), 400, 'VALIDACION');
    assert.equal(exito(await api('GET', `/pedidos/${d.id}`), 200).estado, 'pendiente');
  });

  test('JSON invalido responde 400 JSON_INVALIDO', async () => {
    fallo(await api('POST', '/pedidos', { crudo: '{"cliente_id":' }), 400, 'JSON_INVALIDO');
    fallo(await api('PATCH', '/pedidos/1/cancelar', { crudo: '{motivo' }), 400, 'JSON_INVALIDO');
  });

  test('P4-21 filtros y paginacion con datos propios', async () => {
    const cli = await crearCliente();
    const otro = await crearCliente();
    const p = await nuevoProducto({ stock: 100 });
    const ids = [];
    for (const tipo of ['contado', 'contado', 'credito']) {
      ids.push(exito(await crearPedidoApi(cli.id, tipo, [{ producto_id: p, cantidad: 1 }]), 201));
    }
    const ajeno = exito(await crearPedidoApi(otro.id, 'contado', [{ producto_id: p, cantidad: 1 }]), 201);
    exito(await api('PATCH', `/pedidos/${ids[0].id}/cancelar`, { cuerpo: { motivo: 'prueba filtro' } }), 200);
    const hoy = ids[1].fecha_pedido;
    const lista = async (qs) => exito(await api('GET', `/pedidos?cliente_id=${cli.id}${qs}`), 200);

    const todos = await lista('');
    assert.equal(todos.total, 3);
    assert.equal(todos.pagina, 1);
    assert.equal(todos.limite, 20);
    const it = todos.items[0];
    for (const k of ['id', 'numero', 'cliente_id', 'cliente_nombre', 'fecha_pedido', 'estado', 'tipo_pago', 'total', 'total_lineas', 'creado_por_nombre', 'creado_en']) {
      assert.ok(k in it, `Falta ${k}`);
    }
    assert.equal(typeof it.total, 'number');
    assert.ok(todos.items.every((x) => x.cliente_id === cli.id));
    assert.equal((await lista('&estado=cancelado')).total, 1);
    assert.equal((await lista('&estado=pendiente')).total, 2);
    assert.equal((await lista('&estado=despachado')).total, 0);
    assert.equal((await lista('&tipo_pago=credito')).total, 1);
    assert.equal((await lista('&tipo_pago=contado&estado=pendiente')).total, 1);
    assert.equal((await lista(`&desde=${hoy}&hasta=${hoy}`)).total, 3);
    assert.equal((await lista('&desde=2000-01-01&hasta=2000-12-31')).total, 0);
    assert.equal((await lista('&desde=2999-01-01')).total, 0);
    const p1 = await lista('&limite=2&pagina=1');
    const p2 = await lista('&limite=2&pagina=2');
    assert.equal(p1.items.length, 2);
    assert.equal(p2.items.length, 1);
    assert.equal(p1.total, 3);
    assert.equal(p2.pagina, 2);
    assert.equal(p2.limite, 2);
    const vistos = new Set([...p1.items, ...p2.items].map((x) => x.id));
    assert.equal(vistos.size, 3);
    assert.ok(!vistos.has(ajeno.id));
    assert.equal((await lista('&pagina=5')).items.length, 0);
  });

  test('P4-22 filtros invalidos: 400 con el campo', async () => {
    errorEn(await api('GET', '/pedidos?estado=x'), 'estado');
    errorEn(await api('GET', '/pedidos?tipo_pago=x'), 'tipo_pago');
    errorEn(await api('GET', '/pedidos?cliente_id=abc'), 'cliente_id');
    errorEn(await api('GET', '/pedidos?desde=2026-02-30'), 'desde');
    errorEn(await api('GET', '/pedidos?hasta=ayer'), 'hasta');
    errorEn(await api('GET', '/pedidos?desde=2026-05-02&hasta=2026-05-01'), 'desde');
    errorEn(await api('GET', '/pedidos?limite=101'), 'limite');
    errorEn(await api('GET', '/pedidos?pagina=0'), 'pagina');
  });

  test('P4-23 pedido inexistente 404 y id invalido 400', async () => {
    fallo(await api('GET', '/pedidos/999999'), 404, 'PEDIDO_NO_ENCONTRADO');
    fallo(await api('GET', '/pedidos/abc'), 400, 'VALIDACION');
    fallo(await api('GET', '/pedidos/0'), 400, 'VALIDACION');
  });

  test('P4-29 PUT y DELETE de /pedidos/:id responden 404 ENDPOINT_NO_ENCONTRADO', async () => {
    const cli = await crearCliente();
    const p = await nuevoProducto({ stock: 10 });
    const d = exito(await crearPedidoApi(cli.id, 'contado', [{ producto_id: p, cantidad: 1 }]), 201);
    fallo(await api('PUT', `/pedidos/${d.id}`, { cuerpo: { tipo_pago: 'credito' } }), 404, 'ENDPOINT_NO_ENCONTRADO');
    fallo(await api('DELETE', `/pedidos/${d.id}`), 404, 'ENDPOINT_NO_ENCONTRADO');
    fallo(await api('DELETE', '/pedidos'), 404, 'ENDPOINT_NO_ENCONTRADO');
    assert.equal(exito(await api('GET', `/pedidos/${d.id}`), 200).estado, 'pendiente');
  });

  test('P4-32 la limpieza E2E borra los pedidos E2E y nada mas', async () => {
    const sufijo = crypto.randomBytes(3).toString('hex');
    const normal = await nuevoProducto({ stock: 50 });
    const [rp] = await bd.query(
      'INSERT INTO productos (nombre, categoria_id, unidad_id, precio_venta, stock_actual, estado) VALUES (?, ?, ?, ?, ?, ?)',
      [`E2E Producto ${sufijo}`, categoria, unidadEntera, 1.5, 50, 'activo']);
    const productoE2E = rp.insertId;
    const tiendaE2E = exito(await api('POST', '/clientes', { cuerpo: cuerpoCliente({ nombre: `E2E Tienda ${sufijo}` }) }), 201);
    const propia = await crearCliente();
    const pedTiendaE2E = exito(await crearPedidoApi(tiendaE2E.id, 'contado', [{ producto_id: normal, cantidad: 1 }]), 201);
    const pedProductoE2E = exito(await crearPedidoApi(propia.id, 'contado', [{ producto_id: productoE2E, cantidad: 1 }]), 201);
    const pedPropio = exito(await crearPedidoApi(propia.id, 'credito', [{ producto_id: normal, cantidad: 2 }]), 201);
    exito(await api('PATCH', `/pedidos/${pedTiendaE2E.id}/cancelar`, { cuerpo: { motivo: 'Prueba de limpieza' } }), 200);

    const r = await limpiar();
    assert.ok(r.pedidos >= 2, JSON.stringify(r));
    assert.ok(r.pedido_detalle >= 2, JSON.stringify(r));
    assert.ok(r.pedido_estados >= 3, JSON.stringify(r));
    fallo(await api('GET', `/pedidos/${pedTiendaE2E.id}`), 404, 'PEDIDO_NO_ENCONTRADO');
    fallo(await api('GET', `/pedidos/${pedProductoE2E.id}`), 404, 'PEDIDO_NO_ENCONTRADO');
    fallo(await api('GET', `/clientes/${tiendaE2E.id}`), 404, 'CLIENTE_NO_ENCONTRADO');
    fallo(await api('GET', `/productos/${productoE2E}`), 404, 'PRODUCTO_NO_ENCONTRADO');
    const sigue = exito(await api('GET', `/pedidos/${pedPropio.id}`), 200);
    assert.equal(sigue.lineas.length, 1);
    assert.equal(sigue.historial.length, 1);
    exito(await api('GET', `/clientes/${propia.id}`), 200);
    exito(await api('GET', `/productos/${normal}`), 200);
  });

  test('P4-31 GET /pedidos y GET /productos responden en menos de 3 s', async () => {
    for (const ruta of ['/pedidos', '/productos']) {
      const t0 = Date.now();
      exito(await api('GET', ruta), 200);
      const ms = Date.now() - t0;
      assert.ok(ms < 3000, `${ruta} tardo ${ms} ms`);
    }
  });
});
