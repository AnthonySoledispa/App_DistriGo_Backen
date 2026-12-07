'use strict';
// Modelo de comprobantes_archivo (plan R2, script 06c). Solo SQL con `?`, sin SELECT *. `conexion` es opcional.
// Las reglas (dueno, vencimiento, contenido real en R2) las aplica comprobantes.service.
const { ejecutar } = require('../config/db');

// Un pendiente vale 1 hora para vincularlo a un pago; la limpieza borra los de mas de 24 horas.
const HORAS_VIGENCIA = 1;

const COLUMNAS = 'id, llave, pedido_id, subido_por, tipo_mime, tamano_bytes, pago_id, creado_en';

/** Registra el archivo pendiente (pago_id NULL). Devuelve el id. */
async function crear({ llave, pedido_id: pedidoId, subido_por: subidoPor, tipo_mime: tipoMime, tamano_bytes: tamanoBytes }, conexion) {
  const r = await ejecutar(conexion,
    'INSERT INTO comprobantes_archivo (llave, pedido_id, subido_por, tipo_mime, tamano_bytes) VALUES (?, ?, ?, ?, ?)',
    [llave, pedidoId, subidoPor, tipoMime, tamanoBytes]);
  return r.insertId;
}

/** Fila por llave con `vencido` (pendiente de mas de HORAS_VIGENCIA, medido en la BD) o null. */
async function buscarPorLlave(llave, conexion) {
  const f = await ejecutar(conexion,
    `SELECT ${COLUMNAS}, (creado_en < NOW() - INTERVAL ${HORAS_VIGENCIA} HOUR) AS vencido
     FROM comprobantes_archivo WHERE llave = ? LIMIT 1`, [llave]);
  if (!f[0]) return null;
  return { ...f[0], vencido: Boolean(Number(f[0].vencido)) };
}

/** Archivo vinculado a un pago o null. */
async function buscarPorPago(pagoId, conexion) {
  const f = await ejecutar(conexion, `SELECT ${COLUMNAS} FROM comprobantes_archivo WHERE pago_id = ? LIMIT 1`, [pagoId]);
  return f[0] ?? null;
}

/** Vincula un pendiente al pago (condicional). Devuelve filas afectadas: 0 = ya estaba usado. */
async function vincular(id, pagoId, conexion) {
  const r = await ejecutar(conexion, 'UPDATE comprobantes_archivo SET pago_id = ? WHERE id = ? AND pago_id IS NULL', [pagoId, id]);
  return r.affectedRows;
}

/** Borra un registro solo si sigue pendiente. Devuelve filas afectadas. */
async function borrarPendiente(id, conexion) {
  const r = await ejecutar(conexion, 'DELETE FROM comprobantes_archivo WHERE id = ? AND pago_id IS NULL', [id]);
  return r.affectedRows;
}

/**
 * Pendientes de mas de `horas` horas (para la limpieza de huerfanos).
 * pedidoIds: solo para las pruebas (acotar a sus propios pedidos y no tocar datos reales).
 */
async function pendientesAntiguos(horas, { pedidoIds } = {}, conexion) {
  const filtro = pedidoIds ? ` AND pedido_id IN (${pedidoIds.map(() => '?').join(', ') || 'NULL'})` : '';
  return ejecutar(conexion,
    `SELECT ${COLUMNAS} FROM comprobantes_archivo
     WHERE pago_id IS NULL AND creado_en < NOW() - INTERVAL ? HOUR${filtro} ORDER BY id`, [horas, ...(pedidoIds ?? [])]);
}

module.exports = { HORAS_VIGENCIA, crear, buscarPorLlave, buscarPorPago, vincular, borrarPendiente, pendientesAntiguos };
