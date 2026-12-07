'use strict';
// Pruebas del Modulo 6 (B10): esquema de `pagos` (P6-30) y relleno idempotente del script 06 (P6-31). Sin servidor.
// Todo corre en UNA transaccion que se revierte al final (ROLLBACK): no queda nada en la base. No se ejecuta DDL
// (ALTER/CREATE confirman solos): de los scripts 06 y 06b solo se ejecutan el INSERT de relleno y la consulta de control.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { pool } = require('../src/config/db');

const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
let cx; let adminId; let clienteId;
const sql = async (s, p = []) => (await cx.query(s, p))[0];

// MariaDB rechaza un CHECK con errno 4025 (ER_CONSTRAINT_FAILED); mysql2 lo nombra con el codigo de MySQL 8 que
// comparte ese numero, por eso se compara el errno y no el nombre.
const CHECK_FALLIDO = 4025;
const esCheck = (e) => e.errno === CHECK_FALLIDO && /CONSTRAINT/i.test(e.message);

/** Espera que la sentencia falle: con el errno de CHECK o con el codigo indicado (FK: ER_ROW_IS_REFERENCED_2...). */
async function falla(s, p, codigo) {
  await assert.rejects(sql(s, p), (e) => {
    assert.ok(codigo === 'CHECK' ? esCheck(e) : e.code === codigo, `${e.code} (${e.errno}): ${e.message}`);
    return true;
  });
}

async function pedido({ tipo = 'credito', estado = 'entregado', entregado_en = '2026-11-21 03:30:00', entregado_por = null } = {}) {
  return (await sql(
    `INSERT INTO pedidos (cliente_id, tipo_pago, total, fecha_pedido, creado_por, estado, entregado_en, entregado_por)
     VALUES (?, ?, 80, '2026-11-20', ?, ?, ?, ?)`, [clienteId, tipo, adminId, estado, entregado_en, entregado_por])).insertId;
}

const pago = (pedidoId, extra = {}) => {
  const f = { pedido_id: pedidoId, tipo: 'abono', monto: 10, metodo: 'efectivo', comprobante: null, fecha_pago: '2026-12-01',
    cobrado_por: adminId, estado: 'valido', anulado_por: null, anulado_en: null, motivo_anulacion: null, ...extra };
  return sql(`INSERT INTO pagos (${Object.keys(f).join(', ')}) VALUES (${Object.keys(f).map(() => '?').join(', ')})`, Object.values(f));
};

/** Una sentencia del script: desde `inicio` hasta el primer ';' de fin de linea. */
function sentencia(archivo, inicio) {
  const texto = fs.readFileSync(path.join(__dirname, '..', 'database', archivo), 'utf8');
  const i = texto.indexOf(inicio);
  assert.ok(i >= 0, `No se encontro "${inicio}" en ${archivo}`);
  return texto.slice(i, texto.indexOf(';', i));
}

describe('Modulo 6 (B10): esquema de pagos y script 06', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    cx = await pool.getConnection();
    await cx.beginTransaction();
    adminId = (await sql('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]))[0].id;
    clienteId = (await sql(
      "INSERT INTO clientes (nombre, contacto, telefono, direccion, limite_credito, creado_por) VALUES (?, 'Ana', '0999990107', 'Calle 1', 500, ?)",
      [`${MARCA} Tienda`, adminId])).insertId;
  });

  after(async () => {
    try {
      if (cx) { await cx.rollback(); cx.release(); }
    } finally {
      await pool.end();
    }
  });

  test('la tabla tiene los CHECK, el indice unico de contado y las FK RESTRICT (scripts 06 y 06b ejecutados)', async () => {
    const ddl = (await sql('SHOW CREATE TABLE pagos'))[0]['Create Table'];
    for (const parte of ['`comprobante` varchar(60)', '`contado_valido_pedido`', 'UNIQUE KEY `uq_pagos_contado_valido`',
      'CONSTRAINT `chk_pagos_monto`', 'CONSTRAINT `chk_pagos_anulacion`', 'CONSTRAINT `chk_pagos_comprobante`']) {
      assert.ok(ddl.includes(parte), `Falta ${parte}`);
    }
    for (const fk of ['fk_pagos_pedido', 'fk_pagos_cobrado_por', 'fk_pagos_anulado_por']) {
      assert.match(ddl, new RegExp(`CONSTRAINT \`${fk}\` FOREIGN KEY .*`), fk);
      assert.doesNotMatch(ddl, new RegExp(`CONSTRAINT \`${fk}\` FOREIGN KEY [^\\n]*ON DELETE CASCADE`), fk);
    }
  });

  test('P6-30 CHECK: monto > 0, anulacion completa o vacia, comprobante con transferencia y de 3 o mas caracteres', async () => {
    const p = await pedido();
    await falla('INSERT INTO pagos (pedido_id, tipo, monto, fecha_pago, cobrado_por) VALUES (?, \'abono\', 0, \'2026-12-01\', ?)', [p, adminId], 'CHECK');
    await falla('INSERT INTO pagos (pedido_id, tipo, monto, fecha_pago, cobrado_por) VALUES (?, \'abono\', -5, \'2026-12-01\', ?)', [p, adminId], 'CHECK');
    for (const extra of [
      { estado: 'anulado' }, // sin quien, cuando ni motivo
      { estado: 'anulado', anulado_por: null, anulado_en: '2026-12-02 10:00:00', motivo_anulacion: 'x' },
      { estado: 'valido', motivo_anulacion: 'no deberia' },
      { metodo: 'transferencia' }, // sin comprobante
      { comprobante: 'ab' }, { comprobante: '   ' },
    ]) {
      await assert.rejects(pago(p, extra), esCheck, JSON.stringify(extra));
    }
    await pago(p, { metodo: 'transferencia', comprobante: 'TRX-001' });
    await pago(p, { estado: 'anulado', anulado_por: adminId, anulado_en: '2026-12-02 10:00:00', motivo_anulacion: 'prueba' });
  });

  test('P6-30 FK RESTRICT: no se borra un pedido ni un usuario con pagos; no se inserta un pago de un pedido o usuario inexistente', async () => {
    const p = await pedido();
    await pago(p);
    await falla('DELETE FROM pedidos WHERE id = ?', [p], 'ER_ROW_IS_REFERENCED_2');
    const u = (await sql("INSERT INTO usuarios (nombre, correo, contrasena_hash, rol) VALUES (?, ?, 'x', 'repartidor')",
      [`${MARCA} Cobrador`, `${MARCA.toLowerCase()}@prueba.local`])).insertId;
    await pago(p, { cobrado_por: u });
    await falla('DELETE FROM usuarios WHERE id = ?', [u], 'ER_ROW_IS_REFERENCED_2');
    await assert.rejects(pago(2147483000), (e) => e.code === 'ER_NO_REFERENCED_ROW_2');
    await assert.rejects(pago(p, { cobrado_por: 2147483000 }), (e) => e.code === 'ER_NO_REFERENCED_ROW_2');
  });

  test('06b: un solo pago de contado VALIDO por pedido (un abono o un contado anulado no cuentan)', async () => {
    const p = await pedido({ tipo: 'contado' });
    await pago(p, { tipo: 'contado', monto: 80 });
    await assert.rejects(pago(p, { tipo: 'contado', monto: 80 }), (e) => e.code === 'ER_DUP_ENTRY');
    await pago(p, { tipo: 'contado', monto: 80, estado: 'anulado', anulado_por: adminId, anulado_en: '2026-12-02 10:00:00', motivo_anulacion: 'x' });
  });

  test('P6-31 relleno del script 06: crea el pago de contado de un entregado sin pago y, repetido, no duplica nada', async () => {
    const relleno = sentencia('06_schema_modulo6.sql', 'INSERT INTO pagos');
    // Entregado al contado sin pago: entregado_en 21/11 03:30 UTC = 20/11 en Ecuador. Uno sin entregado_por usa el historial.
    const a = await pedido({ tipo: 'contado', entregado_por: adminId });
    const b = await pedido({ tipo: 'contado', entregado_en: null });
    await sql("UPDATE pedidos SET actualizado_en = '2026-11-22 15:00:00' WHERE id = ?", [b]);
    await sql("INSERT INTO pedido_estados (pedido_id, estado_anterior, estado_nuevo, usuario_id) VALUES (?, 'despachado', 'entregado', ?)", [b, adminId]);
    const noAplica = [await pedido({ tipo: 'contado', estado: 'despachado', entregado_en: null }), await pedido({ tipo: 'credito' })];

    const primera = await sql(relleno);
    assert.ok(primera.affectedRows >= 2, `filas: ${primera.affectedRows}`);
    const filas = await sql(
      `SELECT pedido_id, tipo, monto, metodo, DATE_FORMAT(fecha_pago, '%Y-%m-%d') AS fecha_pago, observacion, cobrado_por, estado
         FROM pagos WHERE pedido_id IN (?, ?) ORDER BY pedido_id`, [a, b]);
    assert.deepEqual(filas.map((f) => ({ ...f, monto: Number(f.monto) })), [
      { pedido_id: a, tipo: 'contado', monto: 80, metodo: 'efectivo', fecha_pago: '2026-11-20', observacion: 'Registrado al migrar (M6)', cobrado_por: adminId, estado: 'valido' },
      { pedido_id: b, tipo: 'contado', monto: 80, metodo: 'efectivo', fecha_pago: '2026-11-22', observacion: 'Registrado al migrar (M6)', cobrado_por: adminId, estado: 'valido' },
    ]);
    assert.equal((await sql('SELECT COUNT(*) AS n FROM pagos WHERE pedido_id IN (?)', [noAplica]))[0].n, 0);

    const segunda = await sql(relleno);
    assert.equal(segunda.affectedRows, 0);
    assert.equal((await sql('SELECT COUNT(*) AS n FROM pagos WHERE pedido_id IN (?, ?)', [a, b]))[0].n, 2);
  });

  test('consulta de control del 06b: ninguna entrega al contado sin su pago valido', async () => {
    const control = sentencia('06b_ajustes_modulo6.sql', 'SELECT p.id AS pedido_sin_pago_contado');
    assert.match(control, /contado/);
    assert.deepEqual(await sql(control), []);
  });
});
