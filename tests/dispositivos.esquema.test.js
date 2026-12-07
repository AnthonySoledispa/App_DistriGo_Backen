'use strict';
// Plan Firebase, fase F-2: esquema de `dispositivos` (script 07). Sin servidor ni Firebase.
// Requiere el 07 ejecutado. Todo corre en UNA transaccion que se revierte al final (ROLLBACK): no queda nada en la base.
// No se ejecuta DDL.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { pool } = require('../src/config/db');

let cx; let repartidorId; let adminId;
const sql = async (s, p = []) => (await cx.query(s, p))[0];
const esCheck = (e) => e.errno === 4025 && /CONSTRAINT/i.test(e.message);

async function falla(s, p, codigo) {
  await cx.query('SAVEPOINT antes');
  await assert.rejects(sql(s, p), (e) => {
    if (codigo) assert.ok(codigo === 'CHECK' ? esCheck(e) : e.code === codigo, `${e.code} (${e.errno}): ${e.message}`);
    return true;
  });
  await cx.query('ROLLBACK TO SAVEPOINT antes');
}

async function nuevaSesion(usuarioId) {
  const id = crypto.randomUUID();
  await sql("INSERT INTO sesiones (id, usuario_id, cliente, expira_en) VALUES (?, ?, 'movil', NOW() + INTERVAL 8 HOUR)", [id, usuarioId]);
  return id;
}
const token = () => `tok_${crypto.randomBytes(24).toString('base64url')}:APA91b-x.y`;
const insertar = (usuarioId, sesionId, t) => ['INSERT INTO dispositivos (usuario_id, sesion_id, token) VALUES (?, ?, ?)', [usuarioId, sesionId, t]];

describe('F-2: esquema de dispositivos (script 07)', () => {
  before(async () => {
    assert.ok(process.env.TEST_REPARTIDOR_CORREO && process.env.TEST_ADMIN_CORREO, 'Faltan TEST_REPARTIDOR_* o TEST_ADMIN_* en .env');
    cx = await pool.getConnection();
    const existe = (await sql("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'dispositivos'"))[0].n;
    assert.equal(Number(existe), 1, 'Falta la tabla dispositivos: ejecute database/07_dispositivos.sql');
    await cx.beginTransaction();
    repartidorId = (await sql('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_REPARTIDOR_CORREO]))[0].id;
    adminId = (await sql('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]))[0].id;
  });

  after(async () => {
    try {
      if (cx) { await cx.rollback().catch(() => {}); cx.release(); }
    } finally {
      await pool.end();
    }
  });

  test('la tabla tiene llaves unicas, CHECK, FK CASCADE y token en ascii_bin', async () => {
    const ddl = (await sql('SHOW CREATE TABLE dispositivos'))[0]['Create Table'];
    for (const parte of ['UNIQUE KEY `uq_dispositivos_token`', 'UNIQUE KEY `uq_dispositivos_sesion`', 'KEY `idx_dispositivos_usuario`',
      'CONSTRAINT `chk_dispositivos_token`', "enum('android')"]) {
      assert.ok(ddl.includes(parte), `Falta ${parte}`);
    }
    assert.match(ddl, /`token` varchar\(512\) CHARACTER SET ascii COLLATE ascii_bin NOT NULL/);
    for (const fk of ['fk_dispositivos_usuario', 'fk_dispositivos_sesion']) {
      assert.match(ddl, new RegExp(`CONSTRAINT \`${fk}\` FOREIGN KEY [^\\n]*ON DELETE CASCADE`), fk);
    }
  });

  test('registro valido con plataforma android por defecto', async () => {
    const s = await nuevaSesion(repartidorId);
    const t = token();
    const id = (await sql(...insertar(repartidorId, s, t))).insertId;
    const fila = (await sql('SELECT token, plataforma, creado_en, actualizado_en FROM dispositivos WHERE id = ?', [id]))[0];
    assert.equal(fila.token, t);
    assert.equal(fila.plataforma, 'android');
    assert.ok(fila.creado_en && fila.actualizado_en);
  });

  test('un token, un dueno; una sesion, un token; mayusculas distintas son tokens distintos', async () => {
    const s1 = await nuevaSesion(repartidorId);
    const s2 = await nuevaSesion(repartidorId);
    const t = token();
    await sql(...insertar(repartidorId, s1, t));
    await falla(...insertar(repartidorId, s2, t), 'ER_DUP_ENTRY'); // mismo token en otra sesion
    await falla(...insertar(repartidorId, s1, token()), 'ER_DUP_ENTRY'); // otro token en la misma sesion
    const s3 = await nuevaSesion(repartidorId);
    const base = `Ab${crypto.randomBytes(8).toString('hex')}`;
    await sql(...insertar(repartidorId, s2, base));
    await sql(...insertar(repartidorId, s3, base.toLowerCase())); // ascii_bin: no chocan
    // Mover el token a otra sesion (como hara el PUT): ON DUPLICATE KEY sobre el token.
    const s4 = await nuevaSesion(adminId);
    await sql('INSERT INTO dispositivos (usuario_id, sesion_id, token) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE usuario_id = VALUES(usuario_id), sesion_id = VALUES(sesion_id)',
      [adminId, s4, t]);
    const fila = (await sql('SELECT usuario_id, sesion_id FROM dispositivos WHERE token = ?', [t]))[0];
    assert.deepEqual([fila.usuario_id, fila.sesion_id], [adminId, s4]);
  });

  test('CHECK y tipos: token vacio, muy largo o con caracteres raros; plataforma distinta', async () => {
    const s = await nuevaSesion(repartidorId);
    await falla(...insertar(repartidorId, s, ''), 'CHECK');
    for (const malo of ['con espacio', 'raro/barra', "comilla'", 'ñandu']) await falla(...insertar(repartidorId, s, malo)); // CHECK o charset ascii
    await falla(...insertar(repartidorId, s, 'a'.repeat(513))); // strict: demasiado largo
    await sql(...insertar(repartidorId, s, 'a'.repeat(512))); // el maximo si entra
    const s2 = await nuevaSesion(repartidorId);
    await falla("INSERT INTO dispositivos (usuario_id, sesion_id, token, plataforma) VALUES (?, ?, ?, 'ios')", [repartidorId, s2, token()]);
  });

  test('FK: sesion o usuario inexistentes se rechazan', async () => {
    const s = await nuevaSesion(repartidorId);
    await falla(...insertar(4294967295, s, token()), 'ER_NO_REFERENCED_ROW_2');
    await falla(...insertar(repartidorId, crypto.randomUUID(), token()), 'ER_NO_REFERENCED_ROW_2');
  });

  test('CASCADE: al borrar la sesion su token desaparece; cerrarla no lo borra', async () => {
    const s = await nuevaSesion(repartidorId);
    const t = token();
    await sql(...insertar(repartidorId, s, t));
    await sql("UPDATE sesiones SET cerrada_en = NOW(), motivo_cierre = 'logout' WHERE id = ?", [s]);
    assert.equal((await sql('SELECT COUNT(*) AS n FROM dispositivos WHERE token = ?', [t]))[0].n | 0, 1);
    await sql('DELETE FROM sesiones WHERE id = ?', [s]);
    assert.equal((await sql('SELECT COUNT(*) AS n FROM dispositivos WHERE token = ?', [t]))[0].n | 0, 0);
  });
});
