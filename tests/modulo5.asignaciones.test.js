'use strict';
// Pruebas del Modulo 5, B4: asignaciones ruta-repartidor-fecha (/asignaciones).
// Servidor propio (puerto 3112). Datos con marca T<EJECUCION>, borrados al final por SQL.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');

const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });
const { pool } = require('../src/config/db');
const { hoyNegocio, sumarDias, diaSemana } = require('../src/utils/fechas');

const PUERTO = 3112;
const BASE = `http://127.0.0.1:${PUERTO}/api`;
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const procesos = [];
let bd; let inicio; let contador = 0;
let tokenAdmin; let tokenRepartidor; let adminId; let repartidorId; let repartidor2Id;
const unico = (e) => `${MARCA} ${e} ${++contador}`;
const fecha = (n) => sumarDias(hoyNegocio(), n);
const DIAS = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];

async function api(metodo, ruta, cuerpo, token = tokenAdmin) {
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
  const r = await fetch(`${BASE}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ correo, contrasena, cliente }),
  });
  assert.equal(r.status, 200);
  return (await r.json()).data;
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
const crearRuta = async (extra = {}) => exito(await api('POST', '/rutas', { nombre: unico('Ruta'), ...extra }), 201);
const asignar = (rutaId, f, repId = repartidorId) => api('POST', '/asignaciones', { ruta_id: rutaId, repartidor_id: repId, fecha: f });
const conteoAsig = async () => Number((await bd.query('SELECT COUNT(*) AS n FROM asignaciones_ruta'))[0][0].n);

/** Cliente y pedido despachado de prueba, insertados por SQL (el despacho llega en B6). */
async function pedidoDespachado(asignacionId) {
  const [c] = await bd.query('INSERT INTO clientes (nombre, contacto, telefono, direccion) VALUES (?, ?, ?, ?)',
    [unico('Tienda'), 'Contacto', '0991234567', 'Calle Falsa 123']);
  const [p] = await bd.query(
    "INSERT INTO pedidos (cliente_id, tipo_pago, estado, total, fecha_pedido, creado_por, asignacion_id, despachado_en) VALUES (?, 'contado', 'despachado', 12.50, ?, ?, ?, NOW())",
    [c.insertId, hoyNegocio(), adminId, asignacionId]);
  return { pedidoId: p.insertId, clienteNombre: (await bd.query('SELECT nombre FROM clientes WHERE id = ?', [c.insertId]))[0][0].nombre };
}

describe('Modulo 5 B4: asignaciones', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO && process.env.TEST_REPARTIDOR_CORREO, 'Faltan TEST_ADMIN_* / TEST_REPARTIDOR_* en .env');
    inicio = Date.now();
    bd = await mysql.createConnection({
      host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
      user: process.env.DB_USUARIO, password: process.env.DB_CONTRASENA, database: process.env.DB_NOMBRE || 'distrigo',
      timezone: 'Z', decimalNumbers: true, dateStrings: ['DATE'],
    });
    await iniciarServidor();
    const a = await login(process.env.TEST_ADMIN_CORREO, process.env.TEST_ADMIN_CONTRASENA, 'web');
    tokenAdmin = a.token; adminId = a.usuario.id;
    const rep = await login(process.env.TEST_REPARTIDOR_CORREO, process.env.TEST_REPARTIDOR_CONTRASENA, 'movil');
    tokenRepartidor = rep.token; repartidorId = rep.usuario.id;
    const u = exito(await api('POST', '/usuarios', {
      nombre: `${MARCA} Repartidor2`, correo: `${MARCA.toLowerCase()}.rep2@prueba.test`, contrasena: 'Prueba1234', rol: 'repartidor',
    }), 201);
    repartidor2Id = u.id;
  });

  after(async () => {
    try {
      // M6: pagos antes que los pedidos (FK RESTRICT de pagos.pedido_id).
      await bd.query('DELETE FROM pagos WHERE pedido_id IN (SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?))', [`${MARCA}%`]);
      await bd.query('DELETE FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?)', [`${MARCA}%`]);
      await bd.query('DELETE FROM asignaciones_ruta WHERE ruta_id IN (SELECT id FROM rutas WHERE nombre LIKE ?)', [`${MARCA}%`]);
      await bd.query('DELETE FROM clientes WHERE nombre LIKE ?', [`${MARCA}%`]);
      await bd.query('DELETE FROM rutas WHERE nombre LIKE ?', [`${MARCA}%`]);
      if (repartidor2Id) {
        await bd.query('DELETE FROM sesiones WHERE usuario_id = ?', [repartidor2Id]);
        await bd.query('DELETE FROM asignaciones_ruta WHERE repartidor_id = ?', [repartidor2Id]);
        await bd.query('DELETE FROM usuarios WHERE id = ?', [repartidor2Id]);
      }
      await bd.query('DELETE FROM sesiones WHERE usuario_id IN (?, ?) AND creada_en >= FROM_UNIXTIME(?)',
        [adminId, repartidorId, Math.floor(inicio / 1000) - 5]);
    } finally {
      await bd.end(); await pool.end();
      for (const p of procesos) p.kill();
    }
  });

  test('P5-01 repartidor en las 5 rutas de /asignaciones -> 403 sin filas; sin token -> 401', async () => {
    const ruta = await crearRuta();
    const antes = await conteoAsig();
    const intentos = [
      ['GET', '/asignaciones'], ['GET', '/asignaciones/1'],
      ['POST', '/asignaciones', { ruta_id: ruta.id, repartidor_id: repartidorId, fecha: fecha(1) }],
      ['PATCH', '/asignaciones/1', { repartidor_id: repartidorId }], ['DELETE', '/asignaciones/1'],
    ];
    for (const [m, r, c] of intentos) {
      fallo(await api(m, r, c, tokenRepartidor), 403);
      const sin = await api(m, r, c, null);
      fallo(sin, 401, 'TOKEN_AUSENTE');
    }
    assert.equal(await conteoAsig(), antes);
  });

  test('P5-06 crear devuelve 201 con el recurso completo y coincide_dia_visita true/false/null', async () => {
    const f = fecha(2);
    const dia = diaSemana(f);
    const otro = DIAS.find((d) => d !== dia);
    const rSi = await crearRuta({ dias_visita: [dia] });
    const rNo = await crearRuta({ dias_visita: [otro] });
    const rNull = await crearRuta();
    const a = exito(await asignar(rSi.id, f), 201);
    assert.deepEqual(Object.keys(a).sort(), [
      'actualizado_en', 'coincide_dia_visita', 'creado_en', 'creado_por_nombre', 'dias_visita', 'fecha', 'id', 'pedidos_despachados',
      'pedidos_entregados', 'repartidor_estado', 'repartidor_id', 'repartidor_nombre', 'ruta_estado', 'ruta_id', 'ruta_nombre', 'total_pedidos',
    ]);
    assert.equal(a.coincide_dia_visita, true);
    assert.equal(a.fecha, f);
    assert.equal(a.ruta_nombre, rSi.nombre);
    assert.equal(a.ruta_estado, 'activo');
    assert.deepEqual(a.dias_visita, [dia]);
    assert.equal(a.repartidor_id, repartidorId);
    assert.equal(a.repartidor_estado, 'activo');
    assert.equal(a.total_pedidos, 0);
    assert.equal(a.pedidos_despachados, 0);
    assert.equal(a.pedidos_entregados, 0);
    assert.ok(a.creado_por_nombre);
    const [fila] = (await bd.query('SELECT creado_por FROM asignaciones_ruta WHERE id = ?', [a.id]))[0];
    assert.equal(fila.creado_por, adminId);
    assert.equal(exito(await asignar(rNo.id, f), 201).coincide_dia_visita, false);
    assert.equal(exito(await asignar(rNull.id, f), 201).coincide_dia_visita, null);
  });

  test('P5-07 duplicada -> 409; dos POST simultaneos -> un 201 y un 409', async () => {
    const r = await crearRuta();
    exito(await asignar(r.id, fecha(3)), 201);
    fallo(await asignar(r.id, fecha(3), repartidor2Id), 409, 'ASIGNACION_DUPLICADA');
    exito(await asignar(r.id, fecha(4)), 201);
    const r2 = await crearRuta();
    const res = await Promise.allSettled([asignar(r2.id, fecha(5)), asignar(r2.id, fecha(5), repartidor2Id)]);
    const estados = res.map((x) => x.value.estado).sort();
    assert.deepEqual(estados, [201, 409]);
    const perdedor = res.map((x) => x.value).find((x) => x.estado === 409);
    assert.equal(perdedor.json.codigo, 'ASIGNACION_DUPLICADA');
    assert.equal(Number((await bd.query('SELECT COUNT(*) AS n FROM asignaciones_ruta WHERE ruta_id = ? AND fecha = ?', [r2.id, fecha(5)]))[0][0].n), 1);
  });

  test('P5-08 validaciones: fechas, repartidor y ruta', async () => {
    const r = await crearRuta();
    const antes = await conteoAsig();
    fallo(await asignar(r.id, fecha(-1)), 400, 'VALIDACION');
    fallo(await asignar(r.id, fecha(31)), 400, 'VALIDACION');
    fallo(await api('POST', '/asignaciones', { ruta_id: r.id, repartidor_id: repartidorId }), 400, 'VALIDACION');
    fallo(await api('POST', '/asignaciones', { ruta_id: r.id, repartidor_id: repartidorId, fecha: fecha(1), extra: 1 }), 400, 'VALIDACION');
    fallo(await asignar(r.id, fecha(1), adminId), 409, 'USUARIO_NO_REPARTIDOR');
    fallo(await asignar(r.id, fecha(1), 999999999), 404, 'REPARTIDOR_NO_ENCONTRADO');
    fallo(await asignar(999999999, fecha(1)), 404, 'RUTA_NO_ENCONTRADA');
    exito(await api('PATCH', `/usuarios/${repartidor2Id}/estado`, { estado: 'inactivo' }), 200);
    fallo(await asignar(r.id, fecha(1), repartidor2Id), 409, 'REPARTIDOR_INACTIVO');
    exito(await api('PATCH', `/usuarios/${repartidor2Id}/estado`, { estado: 'activo' }), 200);
    const inactiva = await crearRuta();
    exito(await api('PATCH', `/rutas/${inactiva.id}/estado`, { estado: 'inactivo' }), 200);
    fallo(await asignar(inactiva.id, fecha(1)), 409, 'RUTA_INACTIVA');
    assert.equal(await conteoAsig(), antes);
  });

  test('P5-09 PATCH cambia el repartidor; GET /:id lista los pedidos', async () => {
    const r = await crearRuta();
    const a = exito(await asignar(r.id, fecha(6)), 201);
    const { pedidoId, clienteNombre } = await pedidoDespachado(a.id);
    const p = exito(await api('PATCH', `/asignaciones/${a.id}`, { repartidor_id: repartidor2Id }), 200);
    assert.equal(p.repartidor_id, repartidor2Id);
    assert.equal(p.total_pedidos, 1);
    assert.equal(p.pedidos_despachados, 1);
    const d = exito(await api('GET', `/asignaciones/${a.id}`), 200);
    assert.equal(d.repartidor_id, repartidor2Id);
    assert.equal(d.pedidos.length, 1);
    assert.deepEqual(d.pedidos[0], {
      id: pedidoId, numero: `PED-${String(pedidoId).padStart(6, '0')}`, cliente_nombre: clienteNombre, direccion: 'Calle Falsa 123',
      estado: 'despachado', tipo_pago: 'contado', total: 12.5, entregado_en: null, entregado_por_nombre: null,
    });
    fallo(await api('PATCH', `/asignaciones/${a.id}`, { repartidor_id: adminId }), 409, 'USUARIO_NO_REPARTIDOR');
    fallo(await api('PATCH', `/asignaciones/${a.id}`, { repartidor_id: 999999999 }), 404, 'REPARTIDOR_NO_ENCONTRADO');
    fallo(await api('PATCH', `/asignaciones/${a.id}`, {}), 400, 'VALIDACION');
    fallo(await api('PATCH', '/asignaciones/999999999', { repartidor_id: repartidorId }), 404, 'ASIGNACION_NO_ENCONTRADA');
    fallo(await api('GET', '/asignaciones/999999999'), 404, 'ASIGNACION_NO_ENCONTRADA');
    fallo(await api('GET', '/asignaciones/abc'), 400, 'VALIDACION');
  });

  test('P5-09c GET /:id: pedido entregado por R1 en una asignacion reasignada a R2 lista entregado_por_nombre = R1', async () => {
    const r = await crearRuta();
    const a = exito(await asignar(r.id, fecha(6)), 201);
    const { pedidoId } = await pedidoDespachado(a.id);
    const pendiente = await pedidoDespachado(a.id);
    await bd.query("UPDATE pedidos SET estado = 'entregado', entregado_en = NOW(), entregado_por = ? WHERE id = ?", [repartidorId, pedidoId]);
    exito(await api('PATCH', `/asignaciones/${a.id}`, { repartidor_id: repartidor2Id }), 200);
    const d = exito(await api('GET', `/asignaciones/${a.id}`), 200);
    assert.equal(d.repartidor_id, repartidor2Id);
    const nombreR1 = (await bd.query('SELECT nombre FROM usuarios WHERE id = ?', [repartidorId]))[0][0].nombre;
    const entregado = d.pedidos.find((x) => x.id === pedidoId);
    assert.equal(entregado.estado, 'entregado');
    assert.equal(entregado.entregado_por_nombre, nombreR1);
    assert.equal(d.pedidos.find((x) => x.id === pendiente.pedidoId).entregado_por_nombre, null);
  });

  test('P5-09b PATCH en un dia pasado: solo con entregas pendientes (reasigna atrasadas); hoy y hoy+30 -> 200', async () => {
    // Las asignaciones de ayer solo pueden existir creadas por SQL (la API no permite fechas pasadas).
    // Cada caso usa su propia ruta: hay una sola asignacion por ruta y fecha.
    const asignacionAyer = async () => {
      const r = await crearRuta();
      const [ins] = await bd.query('INSERT INTO asignaciones_ruta (ruta_id, repartidor_id, fecha, creado_por) VALUES (?, ?, ?, ?)',
        [r.id, repartidorId, fecha(-1), adminId]);
      return ins.insertId;
    };
    const repartidorDe = async (id) => (await bd.query('SELECT repartidor_id FROM asignaciones_ruta WHERE id = ?', [id]))[0][0].repartidor_id;
    const MENSAJE = 'No se puede cambiar el repartidor de una asignacion de un dia pasado sin entregas pendientes.';

    // Ayer sin pedidos -> 409 y el repartidor no cambia.
    const sinPedidos = await asignacionAyer();
    const r1 = await api('PATCH', `/asignaciones/${sinPedidos}`, { repartidor_id: repartidor2Id });
    fallo(r1, 409, 'ASIGNACION_PASADA');
    assert.equal(r1.json.mensaje, MENSAJE);
    assert.equal(await repartidorDe(sinPedidos), repartidorId);

    // Ayer con un pedido despachado sin entregar -> 200 y el pedido queda con el nuevo repartidor.
    const conPendiente = await asignacionAyer();
    const { pedidoId } = await pedidoDespachado(conPendiente);
    const cambiada = exito(await api('PATCH', `/asignaciones/${conPendiente}`, { repartidor_id: repartidor2Id }), 200);
    assert.equal(cambiada.repartidor_id, repartidor2Id);
    const [[delPedido]] = await bd.query(
      'SELECT a.repartidor_id FROM pedidos p JOIN asignaciones_ruta a ON a.id = p.asignacion_id WHERE p.id = ?', [pedidoId]);
    assert.equal(delPedido.repartidor_id, repartidor2Id);

    // Ayer con un pedido ya entregado y ninguno pendiente -> 409 y el repartidor no cambia.
    const soloEntregado = await asignacionAyer();
    const entregado = await pedidoDespachado(soloEntregado);
    await bd.query("UPDATE pedidos SET estado = 'entregado', entregado_en = NOW() WHERE id = ?", [entregado.pedidoId]);
    fallo(await api('PATCH', `/asignaciones/${soloEntregado}`, { repartidor_id: repartidor2Id }), 409, 'ASIGNACION_PASADA');
    assert.equal(await repartidorDe(soloEntregado), repartidorId);

    // Hoy y hoy+30 -> 200.
    const r = await crearRuta();
    for (const n of [0, 30]) {
      const a = exito(await asignar(r.id, fecha(n)), 201);
      assert.equal(exito(await api('PATCH', `/asignaciones/${a.id}`, { repartidor_id: repartidor2Id }), 200).repartidor_id, repartidor2Id);
    }
  });

  test('P5-10 DELETE con pedidos -> 409; sin pedidos -> 200 y luego 404', async () => {
    const r = await crearRuta();
    const con = exito(await asignar(r.id, fecha(7)), 201);
    await pedidoDespachado(con.id);
    fallo(await api('DELETE', `/asignaciones/${con.id}`), 409, 'ASIGNACION_EN_USO');
    exito(await api('GET', `/asignaciones/${con.id}`), 200);
    const sin = exito(await asignar(r.id, fecha(8)), 201);
    assert.deepEqual(exito(await api('DELETE', `/asignaciones/${sin.id}`), 200), { id: sin.id });
    fallo(await api('GET', `/asignaciones/${sin.id}`), 404, 'ASIGNACION_NO_ENCONTRADA');
    fallo(await api('DELETE', `/asignaciones/${sin.id}`), 404, 'ASIGNACION_NO_ENCONTRADA');
  });

  test('filtros: fecha por defecto hoy, desde/hasta, ruta_id, repartidor_id e invalidos', async () => {
    const r = await crearRuta();
    const aHoy = exito(await asignar(r.id, fecha(0)), 201);
    const aMan = exito(await asignar(r.id, fecha(1), repartidor2Id), 201);
    const aPas = exito(await asignar(r.id, fecha(9)), 201);
    const ids = (lista) => lista.map((x) => x.id);
    const hoy = exito(await api('GET', `/asignaciones?ruta_id=${r.id}`), 200);
    assert.deepEqual(ids(hoy), [aHoy.id]);
    assert.deepEqual(ids(exito(await api('GET', `/asignaciones?fecha=${fecha(1)}&ruta_id=${r.id}`), 200)), [aMan.id]);
    const rango = exito(await api('GET', `/asignaciones?desde=${fecha(0)}&hasta=${fecha(2)}&ruta_id=${r.id}`), 200);
    assert.deepEqual(ids(rango), [aHoy.id, aMan.id]);
    const porRep = exito(await api('GET', `/asignaciones?desde=${fecha(0)}&hasta=${fecha(10)}&ruta_id=${r.id}&repartidor_id=${repartidor2Id}`), 200);
    assert.deepEqual(ids(porRep), [aMan.id]);
    assert.ok(ids(exito(await api('GET', `/asignaciones?fecha=${fecha(9)}&repartidor_id=${repartidorId}`), 200)).includes(aPas.id));
    for (const q of ['fecha=ayer', 'desde=2026-01-01', `desde=${fecha(0)}&hasta=${fecha(40)}`, `fecha=${fecha(0)}&desde=${fecha(0)}&hasta=${fecha(1)}`,
      'ruta_id=abc', 'repartidor_id=0', `desde=${fecha(2)}&hasta=${fecha(1)}`]) {
      fallo(await api('GET', `/asignaciones?${q}`), 400, 'VALIDACION');
    }
  });

  test('carrera: crear asignacion de hoy y desactivar la ruta en paralelo nunca deja asignacion en ruta inactiva', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await crearRuta();
      const res = await Promise.all([
        asignar(r.id, fecha(0)),
        api('PATCH', `/rutas/${r.id}/estado`, { estado: 'inactivo' }),
      ]);
      for (const x of res) assert.ok([200, 201, 409].includes(x.estado), x.texto);
      const [filas] = await bd.query(
        'SELECT r.estado AS ruta_estado, (SELECT COUNT(*) FROM asignaciones_ruta a WHERE a.ruta_id = r.id AND a.fecha >= ?) AS n FROM rutas r WHERE r.id = ?',
        [hoyNegocio(), r.id]);
      assert.ok(!(filas[0].ruta_estado === 'inactivo' && Number(filas[0].n) > 0), `Ruta inactiva con asignacion (iteracion ${i})`);
      if (res[0].estado === 201) fallo(res[1], 409, 'RUTA_CON_ASIGNACIONES');
      else { fallo(res[0], 409, 'RUTA_INACTIVA'); assert.equal(res[1].estado, 200); }
    }
  });
});
