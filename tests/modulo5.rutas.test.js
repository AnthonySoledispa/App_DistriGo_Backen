'use strict';
// Pruebas del Modulo 5, B3: dias de visita en rutas y desactivacion con asignaciones.
// Servidor propio (puerto 3111). Datos con marca T<EJECUCION>, borrados al final por SQL.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');

const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });
const { pool } = require('../src/config/db');
const { hoyNegocio, sumarDias } = require('../src/utils/fechas');

const PUERTO = 3111;
const BASE = `http://127.0.0.1:${PUERTO}/api`;
const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const procesos = [];
let bd; let inicio; let contador = 0;
let tokenAdmin; let adminId; let repartidorId;
const unico = (e) => `${MARCA} ${e} ${++contador}`;
const fecha = (n) => sumarDias(hoyNegocio(), n);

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
const asignar = (rutaId, f) => bd.query(
  'INSERT INTO asignaciones_ruta (ruta_id, repartidor_id, fecha, creado_por) VALUES (?, ?, ?, ?)',
  [rutaId, repartidorId, f, adminId],
);

describe('Modulo 5 B3: dias de visita y desactivar rutas', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO && process.env.TEST_REPARTIDOR_CORREO, 'Faltan TEST_ADMIN_* / TEST_REPARTIDOR_* en .env');
    inicio = Date.now();
    bd = await mysql.createConnection({
      host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
      user: process.env.DB_USUARIO, password: process.env.DB_CONTRASENA, database: process.env.DB_NOMBRE || 'distrigo',
      timezone: 'Z', decimalNumbers: true,
    });
    await iniciarServidor();
    const a = await login(process.env.TEST_ADMIN_CORREO, process.env.TEST_ADMIN_CONTRASENA, 'web');
    tokenAdmin = a.token; adminId = a.usuario.id;
    const rep = await login(process.env.TEST_REPARTIDOR_CORREO, process.env.TEST_REPARTIDOR_CONTRASENA, 'movil');
    repartidorId = rep.usuario.id;
  });

  after(async () => {
    try {
      await bd.query('DELETE FROM asignaciones_ruta WHERE ruta_id IN (SELECT id FROM rutas WHERE nombre LIKE ?)', [`${MARCA}%`]);
      await bd.query('DELETE FROM clientes WHERE nombre LIKE ?', [`${MARCA}%`]);
      await bd.query('DELETE FROM rutas WHERE nombre LIKE ?', [`${MARCA}%`]);
      await bd.query('DELETE FROM sesiones WHERE usuario_id IN (?, ?) AND creada_en >= FROM_UNIXTIME(?)',
        [adminId, repartidorId, Math.floor(inicio / 1000) - 5]);
    } finally {
      await bd.end(); await pool.end();
      for (const p of procesos) p.kill();
    }
  });

  test('P5-04 dias_visita se guarda y devuelve ordenado en POST, GET detalle, GET lista y PUT', async () => {
    const r = await crearRuta({ dias_visita: ['jueves', 'lunes'] });
    assert.deepEqual(r.dias_visita, ['lunes', 'jueves']);
    assert.deepEqual(exito(await api('GET', `/rutas/${r.id}`), 200).dias_visita, ['lunes', 'jueves']);
    const lista = exito(await api('GET', `/rutas?buscar=${encodeURIComponent(r.nombre)}`), 200);
    assert.deepEqual(lista.find((x) => x.id === r.id).dias_visita, ['lunes', 'jueves']);
    const p = exito(await api('PUT', `/rutas/${r.id}`, { dias_visita: ['domingo', 'martes', 'miercoles'] }), 200);
    assert.deepEqual(p.dias_visita, ['martes', 'miercoles', 'domingo']);
  });

  test('P5-04 sin dias -> []; PUT sin dias_visita conserva; null o [] los borra', async () => {
    const sin = await crearRuta();
    assert.deepEqual(sin.dias_visita, []);
    const r = await crearRuta({ dias_visita: ['viernes'] });
    const p = exito(await api('PUT', `/rutas/${r.id}`, { descripcion: 'Nueva' }), 200);
    assert.deepEqual(p.dias_visita, ['viernes']);
    assert.deepEqual(exito(await api('PUT', `/rutas/${r.id}`, { dias_visita: [] }), 200).dias_visita, []);
    exito(await api('PUT', `/rutas/${r.id}`, { dias_visita: ['sabado'] }), 200);
    assert.deepEqual(exito(await api('PUT', `/rutas/${r.id}`, { dias_visita: null }), 200).dias_visita, []);
  });

  test('P5-04 dias repetidos o invalidos -> 400 en dias_visita', async () => {
    const r = await crearRuta();
    for (const malo of [['lunes', 'lunes'], ['funday'], 'lunes', [1], ['Lunes']]) {
      for (const [m, u] of [['POST', '/rutas'], ['PUT', `/rutas/${r.id}`]]) {
        const x = await api(m, u, { nombre: unico('Ruta'), dias_visita: malo });
        fallo(x, 400, 'VALIDACION');
        assert.ok(x.json.errores.some((e) => e.campo === 'dias_visita'), x.texto);
      }
    }
  });

  test('P5-05 desactivar con asignacion de hoy o de manana -> 409 RUTA_CON_ASIGNACIONES', async () => {
    for (const n of [0, 1]) {
      const r = await crearRuta();
      await asignar(r.id, fecha(n));
      fallo(await api('PATCH', `/rutas/${r.id}/estado`, { estado: 'inactivo' }), 409, 'RUTA_CON_ASIGNACIONES');
      assert.equal(exito(await api('GET', `/rutas/${r.id}`), 200).estado, 'activo');
    }
  });

  test('P5-05 asignacion solo de ayer -> 200; sin asignaciones -> 200', async () => {
    const r = await crearRuta();
    await asignar(r.id, fecha(-1));
    assert.equal(exito(await api('PATCH', `/rutas/${r.id}/estado`, { estado: 'inactivo' }), 200).estado, 'inactivo');
    const s = await crearRuta();
    assert.equal(exito(await api('PATCH', `/rutas/${s.id}/estado`, { estado: 'inactivo' }), 200).estado, 'inactivo');
    assert.equal(exito(await api('PATCH', `/rutas/${s.id}/estado`, { estado: 'activo' }), 200).estado, 'activo');
  });

  test('RUTA_EN_USO sigue funcionando y tiene prioridad sobre RUTA_CON_ASIGNACIONES', async () => {
    const r = await crearRuta();
    exito(await api('POST', '/clientes', {
      nombre: unico('Tienda'), contacto: 'Maria Perez', telefono: '0999000111', direccion: 'Calle Principal 123',
      limite_credito: 10, ruta_id: r.id,
    }), 201);
    fallo(await api('PATCH', `/rutas/${r.id}/estado`, { estado: 'inactivo' }), 409, 'RUTA_EN_USO');
    await asignar(r.id, fecha(0));
    fallo(await api('PATCH', `/rutas/${r.id}/estado`, { estado: 'inactivo' }), 409, 'RUTA_EN_USO');
  });
});
