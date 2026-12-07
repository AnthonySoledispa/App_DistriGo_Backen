'use strict';
const { ejecutar } = require('../config/db');
const { diasDesdeBD } = require('./ruta.model');
const { diaSemana } = require('../utils/fechas');

// fecha (DATE) llega como 'YYYY-MM-DD' (dateStrings del pool); creado_en/actualizado_en llegan como Date UTC.
const SELECT_ASIGNACION = `SELECT a.id, a.ruta_id, r.nombre AS ruta_nombre, r.estado AS ruta_estado, r.dias_visita,
    a.repartidor_id, u.nombre AS repartidor_nombre, u.estado AS repartidor_estado, a.fecha,
    (SELECT COUNT(*) FROM pedidos p WHERE p.asignacion_id = a.id) AS total_pedidos,
    (SELECT COUNT(*) FROM pedidos p WHERE p.asignacion_id = a.id AND p.estado = 'despachado') AS pedidos_despachados,
    (SELECT COUNT(*) FROM pedidos p WHERE p.asignacion_id = a.id AND p.estado = 'entregado') AS pedidos_entregados,
    cp.nombre AS creado_por_nombre, a.creado_en, a.actualizado_en
  FROM asignaciones_ruta a
  JOIN rutas r ON r.id = a.ruta_id
  JOIN usuarios u ON u.id = a.repartidor_id
  LEFT JOIN usuarios cp ON cp.id = a.creado_por`;

function mapear(f) {
  if (!f) return null;
  const dias = diasDesdeBD(f.dias_visita);
  return {
    ...f,
    dias_visita: dias,
    coincide_dia_visita: dias.length ? dias.includes(diaSemana(f.fecha)) : null,
    total_pedidos: Number(f.total_pedidos),
    pedidos_despachados: Number(f.pedidos_despachados),
    pedidos_entregados: Number(f.pedidos_entregados),
  };
}

async function crear({ rutaId, repartidorId, fecha, creadoPor }, conexion) {
  const r = await ejecutar(conexion,
    'INSERT INTO asignaciones_ruta (ruta_id, repartidor_id, fecha, creado_por) VALUES (?, ?, ?, ?)',
    [rutaId, repartidorId, fecha, creadoPor ?? null]);
  return r.insertId;
}

async function buscarPorId(id, conexion) {
  const f = await ejecutar(conexion, `${SELECT_ASIGNACION} WHERE a.id = ? LIMIT 1`, [id]);
  return mapear(f[0]);
}

/** Asignacion de una ruta en una fecha (o null). Con {bloquear} usa FOR UPDATE (dentro de una transaccion). */
async function buscarPorRutaFecha(rutaId, fecha, conexion, { bloquear = false } = {}) {
  const f = await ejecutar(conexion,
    `SELECT id, ruta_id, repartidor_id, fecha FROM asignaciones_ruta WHERE ruta_id = ? AND fecha = ? LIMIT 1${bloquear ? ' FOR UPDATE' : ''}`,
    [rutaId, fecha]);
  return f[0] ?? null;
}

/** Bloquea la asignacion (FOR UPDATE). Devuelve { id, fecha ('YYYY-MM-DD'), repartidor_id } o null. */
async function bloquearPorId(id, conexion) {
  const f = await ejecutar(conexion, 'SELECT id, fecha, repartidor_id FROM asignaciones_ruta WHERE id = ? FOR UPDATE', [id]);
  return f[0] ?? null;
}

async function listar({ fecha, desde, hasta, ruta_id: rutaId, repartidor_id: repartidorId } = {}, conexion) {
  const cond = []; const params = [];
  if (fecha) { cond.push('a.fecha = ?'); params.push(fecha); }
  if (desde) { cond.push('a.fecha >= ?'); params.push(desde); }
  if (hasta) { cond.push('a.fecha <= ?'); params.push(hasta); }
  if (rutaId) { cond.push('a.ruta_id = ?'); params.push(rutaId); }
  if (repartidorId) { cond.push('a.repartidor_id = ?'); params.push(repartidorId); }
  const donde = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
  const filas = await ejecutar(conexion, `${SELECT_ASIGNACION} ${donde} ORDER BY a.fecha ASC, r.nombre ASC, a.id ASC`, params);
  return filas.map(mapear);
}

async function cambiarRepartidor(id, repartidorId, conexion) {
  await ejecutar(conexion, 'UPDATE asignaciones_ruta SET repartidor_id = ? WHERE id = ?', [repartidorId, id]);
}

async function eliminar(id, conexion) {
  await ejecutar(conexion, 'DELETE FROM asignaciones_ruta WHERE id = ?', [id]);
}

async function contarPedidos(id, conexion) {
  const f = await ejecutar(conexion, 'SELECT COUNT(*) AS total FROM pedidos WHERE asignacion_id = ?', [id]);
  return Number(f[0].total);
}

/** Pedidos de la asignacion despachados y aun sin entregar. */
async function contarPendientesEntrega(id, conexion) {
  const f = await ejecutar(conexion,
    "SELECT COUNT(*) AS total FROM pedidos WHERE asignacion_id = ? AND estado = 'despachado'", [id]);
  return Number(f[0].total);
}

async function pedidosDe(id, conexion) {
  const filas = await ejecutar(conexion,
    `SELECT p.id, c.nombre AS cliente_nombre, c.direccion, p.estado, p.tipo_pago, p.total, p.entregado_en,
            ue.nombre AS entregado_por_nombre
     FROM pedidos p JOIN clientes c ON c.id = p.cliente_id
     LEFT JOIN usuarios ue ON ue.id = p.entregado_por
     WHERE p.asignacion_id = ? ORDER BY p.id ASC`, [id]);
  return filas.map((f) => ({
    id: f.id, numero: `PED-${String(f.id).padStart(6, '0')}`, cliente_nombre: f.cliente_nombre, direccion: f.direccion,
    estado: f.estado, tipo_pago: f.tipo_pago, total: Number(f.total), entregado_en: f.entregado_en ?? null,
    entregado_por_nombre: f.entregado_por_nombre ?? null,
  }));
}

/** Usuario con los datos necesarios para validar que es un repartidor activo. */
async function buscarUsuario(id, conexion) {
  const f = await ejecutar(conexion, 'SELECT id, nombre, rol, estado FROM usuarios WHERE id = ? LIMIT 1', [id]);
  return f[0] ?? null;
}

module.exports = {
  crear, buscarPorId, buscarPorRutaFecha, bloquearPorId, listar, cambiarRepartidor, eliminar, contarPedidos, contarPendientesEntrega, pedidosDe, buscarUsuario,
};
