'use strict';
// Prueba del Modulo 6 (B9, P6-32): la limpieza E2E (scripts/limpiar-datos-e2e.js) borra los pagos antes que los pedidos
// (FK RESTRICT) y no toca los pagos de pedidos reales. Sin servidor HTTP.
// Datos "E2E T<EJECUCION> ..." (los borra limpiar()) y datos reales con marca T<EJECUCION>, borrados al final.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { pool, query } = require('../src/config/db');
const Pago = require('../src/models/pago.model');
const { limpiar } = require('../scripts/limpiar-datos-e2e');

const MARCA = `T${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
let adminId;

async function tienda(nombre) {
  return (await query(
    "INSERT INTO clientes (nombre, contacto, telefono, direccion, limite_credito, creado_por) VALUES (?, 'Ana', '0999990107', 'Calle 1', 500, ?)",
    [nombre, adminId])).insertId;
}

async function pedidoConPagos(clienteId) {
  const p = (await query(
    `INSERT INTO pedidos (cliente_id, tipo_pago, total, fecha_pedido, creado_por, estado, entregado_en)
     VALUES (?, 'credito', 100, '2026-11-20', ?, 'entregado', '2026-11-21 03:30:00')`, [clienteId, adminId])).insertId;
  await query("INSERT INTO pedido_estados (pedido_id, estado_anterior, estado_nuevo, usuario_id) VALUES (?, NULL, 'pendiente', ?)", [p, adminId]);
  const datos = { pedido_id: p, tipo: 'abono', metodo: 'efectivo', fecha_pago: '2026-12-01', cobrado_por: adminId };
  await Pago.crear({ ...datos, monto: 30 });
  const anulado = await Pago.crear({ ...datos, monto: 5 });
  await Pago.anular(anulado, adminId, 'prueba');
  return p;
}

describe('Modulo 6 (B9): limpieza E2E con pagos', () => {
  before(async () => {
    assert.ok(process.env.TEST_ADMIN_CORREO, 'Faltan TEST_ADMIN_* en .env');
    const u = await query('SELECT id FROM usuarios WHERE correo = ? LIMIT 1', [process.env.TEST_ADMIN_CORREO]);
    assert.ok(u[0], 'No existe el usuario administrador de pruebas');
    adminId = u[0].id;
  });

  after(async () => {
    try {
      const marca = `${MARCA}%`;
      const ped = '(SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?))';
      await query(`DELETE FROM pagos WHERE pedido_id IN ${ped}`, [marca]);
      await query(`DELETE FROM pedido_estados WHERE pedido_id IN ${ped}`, [marca]);
      await query('DELETE FROM pedidos WHERE cliente_id IN (SELECT id FROM clientes WHERE nombre LIKE ?)', [marca]);
      await query('DELETE FROM clientes WHERE nombre LIKE ?', [marca]);
    } finally {
      await pool.end();
    }
  });

  test('P6-32 limpiar() con pagos (validos y anulados): sin errores de FK, borra lo E2E y respeta lo real', async () => {
    const pedidoE2E = await pedidoConPagos(await tienda(`E2E ${MARCA} Tienda`));
    const pedidoReal = await pedidoConPagos(await tienda(`${MARCA} Tienda real`));

    const conteos = await limpiar();
    assert.ok(conteos.pagos >= 2, JSON.stringify(conteos));
    assert.ok(conteos.pedidos >= 1, JSON.stringify(conteos));

    const n = async (sql, p) => Number((await query(sql, p))[0].n);
    assert.equal(await n('SELECT COUNT(*) AS n FROM pagos WHERE pedido_id = ?', [pedidoE2E]), 0);
    assert.equal(await n('SELECT COUNT(*) AS n FROM pedidos WHERE id = ?', [pedidoE2E]), 0);
    // Lo real queda intacto: sus 2 pagos (1 valido y 1 anulado) y su saldo.
    assert.equal(await n('SELECT COUNT(*) AS n FROM pagos WHERE pedido_id = ?', [pedidoReal]), 2);
    assert.equal(await Pago.pagadoDePedido(pedidoReal), 30);
  });
});
