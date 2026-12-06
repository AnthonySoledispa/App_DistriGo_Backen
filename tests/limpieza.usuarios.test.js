'use strict';
// Limpieza de los usuarios que crean las pruebas E2E del panel (scripts/limpiar-datos-e2e.js, limpiarUsuarios).
// Cada caso se acota a SUS propios usuarios con el parametro `patron` (e2e.<marca>...@prueba.local): no toca otros
// usuarios de la base. Lo que quede (el usuario con historial y su tienda) se borra al final. Sin servidor.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { pool, query } = require('../src/config/db');
const { limpiarUsuarios } = require('../scripts/limpiar-datos-e2e');

const MARCA = `t${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const PATRON = `e2e.${MARCA}%@prueba.local`;
const creados = [];
let clienteId;

async function usuario(sufijo) {
  const id = (await query(
    "INSERT INTO usuarios (nombre, correo, contrasena_hash, rol, estado) VALUES (?, ?, 'x', 'repartidor', 'inactivo')",
    [`E2E Limpieza ${sufijo}`, `e2e.${MARCA}${sufijo}@prueba.local`])).insertId;
  creados.push(id);
  return id;
}
const existe = async (id) => (await query('SELECT COUNT(*) AS n FROM usuarios WHERE id = ?', [id]))[0].n === 1;

describe('Limpieza E2E: usuarios de prueba', () => {
  let libre; let conHistorial;

  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    libre = await usuario('libre');
    await query(
      "INSERT INTO sesiones (id, usuario_id, cliente, expira_en) VALUES (?, ?, 'web', DATE_ADD(NOW(), INTERVAL 1 HOUR))",
      [crypto.randomUUID(), libre]);
    conHistorial = await usuario('historial');
    // Historial: una tienda creada por ese usuario. clientes.creado_por es ON DELETE SET NULL: la base dejaria borrar al
    // usuario y vaciaria ese dato; la limpieza debe saltarlo igual. Nombre sin "E2E " a proposito.
    clienteId = (await query(
      "INSERT INTO clientes (nombre, contacto, telefono, direccion, limite_credito, creado_por) VALUES (?, 'Ana', '0999990107', 'Calle 1', 0, ?)",
      [`${MARCA} Tienda`, conHistorial])).insertId;
  });

  after(async () => {
    try {
      if (clienteId) await query('DELETE FROM clientes WHERE id = ?', [clienteId]);
      if (creados.length) await query(`DELETE FROM usuarios WHERE id IN (${creados.map(() => '?').join(', ')})`, creados);
    } finally {
      await pool.end();
    }
  });

  test('con --simular cuenta lo que borraria y no cambia nada', async () => {
    assert.deepEqual(await limpiarUsuarios({ simular: true, patron: PATRON }), { usuarios: 1, usuarios_con_historial: 1 });
    assert.ok(await existe(libre));
    assert.ok(await existe(conHistorial));
  });

  test('nunca borra las cuentas TEST_ADMIN / TEST_REPARTIDOR del .env', async () => {
    for (const correo of [process.env.TEST_ADMIN_CORREO, process.env.TEST_REPARTIDOR_CORREO].filter(Boolean)) {
      assert.deepEqual(await limpiarUsuarios({ simular: true, patron: correo }), { usuarios: 0, usuarios_con_historial: 0 });
    }
  });

  test('borra el usuario sin historial (y sus sesiones) y salta el que tiene historial', async () => {
    assert.deepEqual(await limpiarUsuarios({ patron: PATRON }), { usuarios: 1, usuarios_con_historial: 1 });
    assert.equal(await existe(libre), false);
    assert.equal((await query('SELECT COUNT(*) AS n FROM sesiones WHERE usuario_id = ?', [libre]))[0].n, 0);
    assert.ok(await existe(conHistorial));
    // Repetirla no cambia nada.
    assert.deepEqual(await limpiarUsuarios({ patron: PATRON }), { usuarios: 0, usuarios_con_historial: 1 });
  });
});
