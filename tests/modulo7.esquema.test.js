'use strict';
// Pruebas del Modulo 7 (D7-7 B): esquema de clientes.plazo_credito_dias (script 08). Sin servidor.
// Todo corre en UNA transaccion que se revierte al final (ROLLBACK): no queda nada en la base y no se ejecuta DDL.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { pool } = require('../src/config/db');

const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
let cx; let contador = 0;
const sql = async (s, p = []) => (await cx.query(s, p))[0];

// MariaDB rechaza un CHECK con errno 4025 (ER_CONSTRAINT_FAILED); mysql2 lo nombra con el codigo de MySQL 8 que
// comparte ese numero, por eso se compara el errno y no el nombre.
const esCheck = (e) => e.errno === 4025 && /CONSTRAINT/i.test(e.message);
const tienda = (plazo) => (plazo === undefined
  ? sql("INSERT INTO clientes (nombre, contacto, telefono, direccion) VALUES (?, 'Ana', '0999990108', 'Calle 1')", [`${MARCA} ${++contador}`])
  : sql("INSERT INTO clientes (nombre, contacto, telefono, direccion, plazo_credito_dias) VALUES (?, 'Ana', '0999990108', 'Calle 1', ?)", [`${MARCA} ${++contador}`, plazo]));

describe('Modulo 7 (D7-7 B): esquema de clientes.plazo_credito_dias (script 08)', () => {
  before(async () => {
    cx = await pool.getConnection();
    await cx.beginTransaction();
  });

  after(async () => {
    try {
      if (cx) { await cx.rollback(); cx.release(); }
    } finally {
      await pool.end();
    }
  });

  test('la columna existe: SMALLINT UNSIGNED, NOT NULL, por defecto 0, despues de limite_credito', async () => {
    const f = (await sql(
      `SELECT column_type, is_nullable, column_default, ordinal_position FROM information_schema.columns
       WHERE table_schema = DATABASE() AND table_name = 'clientes' AND column_name = 'plazo_credito_dias'`))[0];
    assert.ok(f, 'Falta clientes.plazo_credito_dias: ejecute database/08_plazo_credito.sql');
    assert.match(f.column_type ?? f.COLUMN_TYPE, /^smallint\(\d+\) unsigned$/i);
    assert.equal(f.is_nullable ?? f.IS_NULLABLE, 'NO');
    assert.equal(String(f.column_default ?? f.COLUMN_DEFAULT), '0');
    const limite = (await sql(
      `SELECT ordinal_position AS pos FROM information_schema.columns
       WHERE table_schema = DATABASE() AND table_name = 'clientes' AND column_name = 'limite_credito'`))[0];
    assert.equal(Number(f.ordinal_position ?? f.ORDINAL_POSITION), Number(limite.pos ?? limite.POS) + 1);
  });

  test('una tienda nueva queda con plazo 0 (sin plazo) y el valor guardado se lee igual', async () => {
    const id = (await tienda()).insertId;
    assert.equal(Number((await sql('SELECT plazo_credito_dias AS p FROM clientes WHERE id = ?', [id]))[0].p), 0);
    const id2 = (await tienda(45)).insertId;
    assert.equal(Number((await sql('SELECT plazo_credito_dias AS p FROM clientes WHERE id = ?', [id2]))[0].p), 45);
  });

  test('CHECK: 0 y 90 se aceptan; 91 y los negativos se rechazan', async () => {
    await tienda(0); await tienda(90);
    await assert.rejects(tienda(91), esCheck);
    await assert.rejects(tienda(255), esCheck);
    await assert.rejects(tienda(-1), (e) => e.code === 'ER_WARN_DATA_OUT_OF_RANGE' || e.errno === 1264 || esCheck(e));
    const id = (await tienda(10)).insertId;
    await assert.rejects(sql('UPDATE clientes SET plazo_credito_dias = 91 WHERE id = ?', [id]), esCheck);
  });

  test('NOT NULL: no admite NULL', async () => {
    await assert.rejects(tienda(null), (e) => e.errno === 1048 || e.code === 'ER_BAD_NULL_ERROR');
  });
});
