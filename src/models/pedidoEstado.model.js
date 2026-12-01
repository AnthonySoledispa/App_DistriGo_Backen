'use strict';
const { ejecutar } = require('../config/db');

/** Registra un cambio de estado (anterior es null al crear el pedido). */
async function registrar({ pedidoId, anterior, nuevo, usuarioId, motivo }, conexion) {
  const r = await ejecutar(conexion,
    `INSERT INTO pedido_estados (pedido_id, estado_anterior, estado_nuevo, motivo, usuario_id)
     VALUES (?, ?, ?, ?, ?)`,
    [pedidoId, anterior ?? null, nuevo, motivo ?? null, usuarioId]);
  return r.insertId;
}

async function listarPorPedido(pedidoId, conexion) {
  return ejecutar(conexion,
    `SELECT e.id, e.estado_anterior, e.estado_nuevo, e.motivo, e.usuario_id, u.nombre AS usuario_nombre, e.creado_en
     FROM pedido_estados e
     LEFT JOIN usuarios u ON u.id = e.usuario_id
     WHERE e.pedido_id = ? ORDER BY e.creado_en ASC, e.id ASC`, [pedidoId]);
}

module.exports = { registrar, listarPorPedido };
