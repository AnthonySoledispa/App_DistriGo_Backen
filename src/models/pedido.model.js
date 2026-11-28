'use strict';
const { ejecutar } = require('../config/db');

// fecha_pedido (DATE) llega como 'YYYY-MM-DD' (dateStrings del pool); creado_en/actualizado_en (DATETIME) llegan como Date UTC.
const SELECT_DETALLE = `SELECT p.id, p.cliente_id, c.nombre AS cliente_nombre, c.estado AS cliente_estado,
    p.tipo_pago, p.estado, p.total, p.observacion, p.fecha_pedido, p.creado_por,
    us.nombre AS creado_por_nombre, p.creado_en, p.actualizado_en
  FROM pedidos p
  JOIN clientes c ON c.id = p.cliente_id
  LEFT JOIN usuarios us ON us.id = p.creado_por`;

const SELECT_ITEM = `SELECT p.id, p.cliente_id, c.nombre AS cliente_nombre, p.fecha_pedido, p.estado,
    p.tipo_pago, p.total,
    (SELECT COUNT(*) FROM pedido_detalle d WHERE d.pedido_id = p.id) AS total_lineas,
    us.nombre AS creado_por_nombre, p.creado_en
  FROM pedidos p
  JOIN clientes c ON c.id = p.cliente_id
  LEFT JOIN usuarios us ON us.id = p.creado_por`;

/** 'PED-000123' a partir del id. */
function formatearNumero(id) {
  return `PED-${String(id).padStart(6, '0')}`;
}

function mapear(f) {
  if (!f) return null;
  const r = { ...f, numero: formatearNumero(f.id), total: Number(f.total) };
  if (f.total_lineas !== undefined) r.total_lineas = Number(f.total_lineas);
  if (f.estado !== undefined && f.actualizado_en !== undefined) r.cancelable = f.estado === 'pendiente';
  return r;
}

async function crear({ cliente_id: clienteId, tipo_pago: tipoPago, total, observacion, fecha_pedido: fechaPedido, creado_por: creadoPor }, conexion) {
  const r = await ejecutar(conexion,
    `INSERT INTO pedidos (cliente_id, tipo_pago, total, observacion, fecha_pedido, creado_por)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [clienteId, tipoPago, total, observacion ?? null, fechaPedido, creadoPor]);
  return r.insertId;
}

async function insertarLinea({ pedido_id: pedidoId, producto_id: productoId, cantidad, precio_unitario: precio, subtotal }, conexion) {
  const r = await ejecutar(conexion,
    'INSERT INTO pedido_detalle (pedido_id, producto_id, cantidad, precio_unitario, subtotal) VALUES (?, ?, ?, ?, ?)',
    [pedidoId, productoId, cantidad, precio, subtotal]);
  return r.insertId;
}

/** Cabecera del pedido (sin lineas ni historial) o null. */
async function buscarPorId(id, conexion) {
  const f = await ejecutar(conexion, `${SELECT_DETALLE} WHERE p.id = ? LIMIT 1`, [id]);
  return mapear(f[0]);
}

/** Bloquea la fila (FOR UPDATE; requiere transaccion). */
async function bloquear(id, conexion) {
  const f = await ejecutar(conexion,
    'SELECT id, estado, cliente_id, tipo_pago, total FROM pedidos WHERE id = ? LIMIT 1 FOR UPDATE', [id]);
  return f[0] ? { ...f[0], total: Number(f[0].total) } : null;
}

/** Cambio condicional de estado; devuelve las filas afectadas (0 si el estado ya no era `de`). */
async function actualizarEstado(id, de, a, conexion) {
  const r = await ejecutar(conexion, 'UPDATE pedidos SET estado = ? WHERE id = ? AND estado = ?', [a, id, de]);
  return r.affectedRows;
}

/** Lista paginada. filtros: estado, cliente_id, tipo_pago, desde, hasta (sobre fecha_pedido), pagina, limite. */
async function listar(filtros = {}, conexion) {
  const cond = []; const params = [];
  if (filtros.estado) { cond.push('p.estado = ?'); params.push(filtros.estado); }
  if (filtros.cliente_id) { cond.push('p.cliente_id = ?'); params.push(filtros.cliente_id); }
  if (filtros.tipo_pago) { cond.push('p.tipo_pago = ?'); params.push(filtros.tipo_pago); }
  if (filtros.desde) { cond.push('p.fecha_pedido >= ?'); params.push(filtros.desde); }
  if (filtros.hasta) { cond.push('p.fecha_pedido <= ?'); params.push(filtros.hasta); }
  const donde = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
  const pagina = filtros.pagina ?? 1;
  const limite = filtros.limite ?? 20;
  const desplazamiento = (pagina - 1) * limite;

  const total = await ejecutar(conexion, `SELECT COUNT(*) AS total FROM pedidos p ${donde}`, params);
  // limite y desplazamiento son enteros ya validados.
  const filas = await ejecutar(conexion,
    `${SELECT_ITEM} ${donde} ORDER BY p.fecha_pedido DESC, p.id DESC LIMIT ${Number(limite)} OFFSET ${Number(desplazamiento)}`, params);
  return { items: filas.map(mapear), total: Number(total[0].total) };
}

async function lineasDe(pedidoId, conexion) {
  const f = await ejecutar(conexion,
    `SELECT d.id, d.producto_id, pr.nombre AS producto_nombre, u.abreviatura AS unidad_abreviatura,
        d.cantidad, d.precio_unitario, d.subtotal
     FROM pedido_detalle d
     JOIN productos pr ON pr.id = d.producto_id
     JOIN unidades_medida u ON u.id = pr.unidad_id
     WHERE d.pedido_id = ? ORDER BY d.id ASC`, [pedidoId]);
  return f.map((l) => ({
    ...l, cantidad: Number(l.cantidad), precio_unitario: Number(l.precio_unitario), subtotal: Number(l.subtotal),
  }));
}

/** Historial de compras de un cliente. saldo = total si es credito y no esta cancelado; si no, 0. */
async function listarPorCliente(clienteId, { desde, hasta, pagina = 1, limite = 20 } = {}, conexion) {
  const cond = ['p.cliente_id = ?']; const params = [clienteId];
  if (desde) { cond.push('p.fecha_pedido >= ?'); params.push(desde); }
  if (hasta) { cond.push('p.fecha_pedido <= ?'); params.push(hasta); }
  const donde = `WHERE ${cond.join(' AND ')}`;
  const desplazamiento = (pagina - 1) * limite;
  const total = await ejecutar(conexion, `SELECT COUNT(*) AS total FROM pedidos p ${donde}`, params);
  const filas = await ejecutar(conexion,
    `SELECT p.id AS pedido_id, p.creado_en AS fecha, p.estado, p.tipo_pago, p.total,
        CASE WHEN p.tipo_pago = 'credito' AND p.estado <> 'cancelado' THEN p.total ELSE 0 END AS saldo
     FROM pedidos p ${donde}
     ORDER BY p.creado_en DESC, p.id DESC LIMIT ${Number(limite)} OFFSET ${Number(desplazamiento)}`, params);
  const items = filas.map((f) => ({
    pedido_id: f.pedido_id, numero: formatearNumero(f.pedido_id), fecha: f.fecha, estado: f.estado,
    tipo_pago: f.tipo_pago, total: Number(f.total), saldo: Number(f.saldo),
  }));
  return { items, total: Number(total[0].total) };
}

/** Map(cliente_id -> saldo de credito) en una sola consulta; los clientes sin credito vigente no aparecen. */
async function saldosCredito(clienteIds, conexion) {
  const mapa = new Map();
  if (!clienteIds || !clienteIds.length) return mapa;
  const marcas = clienteIds.map(() => '?').join(', ');
  const filas = await ejecutar(conexion,
    `SELECT cliente_id, SUM(total) AS saldo FROM pedidos
     WHERE cliente_id IN (${marcas}) AND tipo_pago = 'credito' AND estado IN ('pendiente','despachado','entregado')
     GROUP BY cliente_id`, clienteIds);
  for (const f of filas) mapa.set(f.cliente_id, Number(f.saldo));
  return mapa;
}

module.exports = {
  formatearNumero, crear, insertarLinea, buscarPorId, bloquear, actualizarEstado, listar, lineasDe,
  listarPorCliente, saldosCredito,
};
