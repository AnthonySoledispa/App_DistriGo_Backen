'use strict';
// Plan R2, fase R2-2: esquema de `comprobantes_archivo` (script 06c). Sin servidor ni cuenta de R2.
// Requiere el 06c ejecutado. Todo corre en UNA transaccion que se revierte al final (ROLLBACK): no queda nada en la base.
// No se ejecuta DDL.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { pool } = require('../src/config/db');
const { generarLlave } = require('../src/utils/validacionesComprobanteArchivo');

const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
let cx; let adminId; let pedidoId; let pagoId;
const sql = async (s, p = []) => (await cx.query(s, p))[0];

// MariaDB rechaza un CHECK con errno 4025 (ver modulo6.esquema.test.js).
const esCheck = (e) => e.errno === 4025 && /CONSTRAINT/i.test(e.message);

async function falla(s, p, codigo) {
  await cx.query('SAVEPOINT antes');
  await assert.rejects(sql(s, p), (e) => {
    assert.ok(codigo === 'CHECK' ? esCheck(e) : e.code === codigo, `${e.code} (${e.errno}): ${e.message}`);
    return true;
  });
  await cx.query('ROLLBACK TO SAVEPOINT antes');
}

const archivo = (extra = {}) => {
  const f = { llave: generarLlave('jpg'), pedido_id: pedidoId, subido_por: adminId, tipo_mime: 'image/jpeg', tamano_bytes: 812345,
    pago_id: null, ...extra };
  return [`INSERT INTO comprobantes_archivo (${Object.keys(f).join(', ')}) VALUES (${Object.keys(f).map(() => '?').join(', ')})`,
    Object.values(f)];
};

describe('R2-2: esquema de comprobantes_archivo (script 06c)', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    cx = await pool.getConnection();
    const existe = (await sql("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'comprobantes_archivo'"))[0].n;
    assert.equal(Number(existe), 1, 'Falta la tabla comprobantes_archivo: ejecute database/06c_comprobantes_archivo.sql');
    await cx.beginTransaction();
    adminId = (await sql('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]))[0].id;
    const clienteId = (await sql(
      "INSERT INTO clientes (nombre, contacto, telefono, direccion, limite_credito, creado_por) VALUES (?, 'Ana', '0999990107', 'Calle 1', 500, ?)",
      [`${MARCA} Tienda`, adminId])).insertId;
    pedidoId = (await sql(
      `INSERT INTO pedidos (cliente_id, tipo_pago, total, fecha_pedido, creado_por, estado, entregado_en, entregado_por)
       VALUES (?, 'credito', 80, '2026-12-01', ?, 'entregado', '2026-12-02 15:00:00', ?)`, [clienteId, adminId, adminId])).insertId;
    pagoId = (await sql(
      `INSERT INTO pagos (pedido_id, tipo, monto, metodo, comprobante, fecha_pago, cobrado_por)
       VALUES (?, 'abono', 10, 'transferencia', 'TRX-R2', '2026-12-02', ?)`, [pedidoId, adminId])).insertId;
  });

  after(async () => {
    try {
      if (cx) { await cx.rollback().catch(() => {}); cx.release(); }
    } finally {
      await pool.end();
    }
  });

  test('la tabla tiene llaves unicas, CHECK y FK RESTRICT; pagos no cambia', async () => {
    const ddl = (await sql('SHOW CREATE TABLE comprobantes_archivo'))[0]['Create Table'];
    for (const parte of ['UNIQUE KEY `uq_comprobantes_llave`', 'UNIQUE KEY `uq_comprobantes_pago`', 'KEY `idx_comprobantes_pendientes`',
      'CONSTRAINT `chk_comprobantes_tamano`', 'CONSTRAINT `chk_comprobantes_llave`', 'CONSTRAINT `chk_comprobantes_extension`',
      "enum('image/jpeg','image/png','application/pdf')"]) {
      assert.ok(ddl.includes(parte), `Falta ${parte}`);
    }
    for (const fk of ['fk_comprobantes_pedido', 'fk_comprobantes_subido_por', 'fk_comprobantes_pago']) {
      assert.match(ddl, new RegExp(`CONSTRAINT \`${fk}\` FOREIGN KEY`), fk);
      assert.doesNotMatch(ddl, new RegExp(`CONSTRAINT \`${fk}\` FOREIGN KEY [^\\n]*ON DELETE (CASCADE|SET NULL)`), fk);
    }
    const columnasPagos = (await sql("SELECT column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'pagos'"))
      .map((r) => r.c);
    assert.ok(!columnasPagos.some((c) => /archivo|llave/i.test(c)), 'pagos no debe tener columnas de archivo');
  });

  test('pendiente y adjunto validos; muchos pendientes, un solo archivo por pago', async () => {
    const [s1, p1] = archivo();
    const id = (await sql(s1, p1)).insertId;
    const [s2, p2] = archivo({ llave: generarLlave('pdf'), tipo_mime: 'application/pdf', tamano_bytes: 1 });
    await sql(s2, p2);
    await sql('UPDATE comprobantes_archivo SET pago_id = ? WHERE id = ? AND pago_id IS NULL', [pagoId, id]);
    assert.equal((await sql('SELECT pago_id FROM comprobantes_archivo WHERE id = ?', [id]))[0].pago_id, pagoId);
    const [s3, p3] = archivo({ pago_id: pagoId });
    await falla(s3, p3, 'ER_DUP_ENTRY');
    // Adjuntar otra vez la misma llave no actualiza nada (asi detecta el backend COMPROBANTE_YA_USADO).
    const r = await sql('UPDATE comprobantes_archivo SET pago_id = ? WHERE id = ? AND pago_id IS NULL', [pagoId, id]);
    assert.equal(r.affectedRows, 0);
  });

  test('CHECK: tamano, forma de la llave y extension segun el tipo', async () => {
    for (const t of [0, 10485761]) { const [s, p] = archivo({ tamano_bytes: t }); await falla(s, p, 'CHECK'); }
    for (const llave of ['../x.jpg', 'comprobantes/2026/13/3f1c2b9e-8a4d-4c1e-9b2a-1d2e3f4a5b6c.jpg', 'otra/2026/12/3f1c2b9e-8a4d-4c1e-9b2a-1d2e3f4a5b6c.jpg']) {
      const [s, p] = archivo({ llave }); await falla(s, p, 'CHECK');
    }
    const [s, p] = archivo({ tipo_mime: 'image/png' }); // llave .jpg con tipo png
    await falla(s, p, 'CHECK');
  });

  test('llave repetida, tipo no permitido y FK inexistentes se rechazan', async () => {
    const llave = generarLlave('png');
    const [s1, p1] = archivo({ llave, tipo_mime: 'image/png' });
    await sql(s1, p1);
    const [s2, p2] = archivo({ llave, tipo_mime: 'image/png' });
    await falla(s2, p2, 'ER_DUP_ENTRY');
    const [s3, p3] = archivo({ tipo_mime: 'image/gif' });
    await cx.query('SAVEPOINT antes');
    await assert.rejects(sql(s3, p3)); // ENUM con sql_mode estricto: 'image/gif' se rechaza
    await cx.query('ROLLBACK TO SAVEPOINT antes');
    for (const extra of [{ pedido_id: 4294967295 }, { subido_por: 4294967295 }, { pago_id: 4294967295 }]) {
      const [s, p] = archivo(extra); await falla(s, p, 'ER_NO_REFERENCED_ROW_2');
    }
  });

  test('RESTRICT: no se puede borrar un pago con archivo; anularlo conserva el archivo', async () => {
    const [s, p] = archivo();
    const id = (await sql(s, p)).insertId;
    const otroPago = (await sql(
      `INSERT INTO pagos (pedido_id, tipo, monto, metodo, comprobante, fecha_pago, cobrado_por)
       VALUES (?, 'abono', 5, 'transferencia', 'TRX-R2B', '2026-12-02', ?)`, [pedidoId, adminId])).insertId;
    await sql('UPDATE comprobantes_archivo SET pago_id = ? WHERE id = ?', [otroPago, id]);
    await falla('DELETE FROM pagos WHERE id = ?', [otroPago], 'ER_ROW_IS_REFERENCED_2');
    await sql("UPDATE pagos SET estado = 'anulado', anulado_por = ?, anulado_en = NOW(), motivo_anulacion = 'Prueba R2' WHERE id = ?", [adminId, otroPago]);
    assert.equal((await sql('SELECT pago_id FROM comprobantes_archivo WHERE id = ?', [id]))[0].pago_id, otroPago);
  });
});
