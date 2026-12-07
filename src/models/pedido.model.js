'use strict';
const { ejecutar } = require('../config/db');

// Pagado valido por pedido (M6). El saldo de un pedido a credito vigente es total - pagado, nunca negativo: si por un
// dato inconsistente un pedido tuviera mas pagos que su total, ese exceso NO reduce la deuda de otros pedidos.
// Que la suma de pagos validos no supere el total lo garantiza cobros.service con el pedido bloqueado.
const PAGADO_POR_PEDIDO = "SELECT pedido_id, SUM(monto) AS pagado FROM pagos WHERE estado = 'valido' GROUP BY pedido_id";
const SALDO_PEDIDO = 'GREATEST(p.total - COALESCE(pg.pagado, 0), 0)';

// Repartidor efectivo (D3): quien entrego (entregado_por) si el pedido ya esta entregado; si no, el de la asignacion.
// Asi reasignar la ruta despues solo cambia las entregas PENDIENTES. Sin entregado_por (dato antiguo) cae a la asignacion.
const REPARTIDOR_EFECTIVO = "(CASE WHEN p.estado = 'entregado' AND p.entregado_por IS NOT NULL THEN p.entregado_por ELSE a.repartidor_id END)";

// fecha_pedido (DATE) llega como 'YYYY-MM-DD' (dateStrings del pool); creado_en/actualizado_en (DATETIME) llegan como Date UTC.
const SELECT_DETALLE = `SELECT p.id, p.cliente_id, c.nombre AS cliente_nombre, c.estado AS cliente_estado,
    p.tipo_pago, p.estado, p.total, p.observacion, p.fecha_pedido, p.creado_por,
    us.nombre AS creado_por_nombre, p.creado_en, p.actualizado_en,
    p.asignacion_id, p.despachado_en, p.entregado_en,
    a.ruta_id AS asignacion_ruta_id, ra.nombre AS asignacion_ruta_nombre,
    ${REPARTIDOR_EFECTIVO} AS repartidor_id, rep.nombre AS repartidor_nombre, a.fecha AS fecha_entrega,
    c.ruta_id AS ruta_tienda_id, rt.nombre AS ruta_tienda_nombre
  FROM pedidos p
  JOIN clientes c ON c.id = p.cliente_id
  LEFT JOIN usuarios us ON us.id = p.creado_por
  LEFT JOIN asignaciones_ruta a ON a.id = p.asignacion_id
  LEFT JOIN rutas ra ON ra.id = a.ruta_id
  LEFT JOIN usuarios rep ON rep.id = ${REPARTIDOR_EFECTIVO}
  LEFT JOIN rutas rt ON rt.id = c.ruta_id`;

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

/** 'NE-000123' (nota de entrega) a partir del id del pedido. */
function notaNumero(id) {
  return `NE-${String(id).padStart(6, '0')}`;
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

/**
 * Bloquea SOLO la fila del pedido (FOR UPDATE; requiere transaccion) y despues lee su asignacion sin bloquearla.
 * Eleccion: un FOR UPDATE con JOIN tambien bloquearia la fila de la asignacion con un orden implicito; el servicio de
 * despachos (B6) bloquea la asignacion de forma explicita y en su propio paso (pedido -> asignacion).
 * Devuelve { id, estado, cliente_id, asignacion_id, repartidor_id (efectivo), fecha_entrega } o null.
 */
async function bloquearConAsignacion(id, conexion) {
  const f = await ejecutar(conexion,
    'SELECT id, estado, cliente_id, asignacion_id, entregado_por FROM pedidos WHERE id = ? LIMIT 1 FOR UPDATE', [id]);
  if (!f[0]) return null;
  let repartidorId = null; let fechaEntrega = null;
  if (f[0].asignacion_id !== null) {
    const a = await ejecutar(conexion, 'SELECT repartidor_id, fecha FROM asignaciones_ruta WHERE id = ? LIMIT 1', [f[0].asignacion_id]);
    if (a[0]) { repartidorId = a[0].repartidor_id; fechaEntrega = a[0].fecha; }
  }
  // Repartidor efectivo (D3): si ya esta entregado, quien entrego.
  if (f[0].estado === 'entregado' && f[0].entregado_por !== null) repartidorId = f[0].entregado_por;
  const { entregado_por: _omitido, ...resto } = f[0];
  return { ...resto, repartidor_id: repartidorId, fecha_entrega: fechaEntrega };
}

/** Registra el despacho de un pedido pendiente (NOW() en UTC: la sesion fija time_zone '+00:00'). Devuelve filas afectadas. */
async function registrarDespacho(id, asignacionId, conexion) {
  const r = await ejecutar(conexion,
    "UPDATE pedidos SET asignacion_id = ?, despachado_en = NOW() WHERE id = ? AND estado = 'pendiente'", [asignacionId, id]);
  return r.affectedRows;
}

/** Registra la entrega de un pedido despachado y quien la hizo (entregado_por). Devuelve filas afectadas. */
async function registrarEntrega(id, repartidorId, conexion) {
  const r = await ejecutar(conexion,
    "UPDATE pedidos SET entregado_en = NOW(), entregado_por = ? WHERE id = ? AND estado = 'despachado'", [repartidorId, id]);
  return r.affectedRows;
}

/**
 * Entregas visibles al repartidor (D6): despachadas de asignaciones suyas de `hoy` o anteriores (atrasada) y entregadas
 * HOY por el (entregado_por; D3: reasignar la ruta no se las quita). `hoy` es 'YYYY-MM-DD' en la zona del negocio. Nunca pendientes, cancelados ni futuros.
 */
async function entregasDeRepartidor(repartidorId, hoy, conexion) {
  const f = await ejecutar(conexion,
    `SELECT p.id AS pedido_id, c.nombre AS cliente_nombre, c.contacto, c.telefono, c.direccion,
        ra.nombre AS ruta_nombre, a.fecha AS fecha_entrega, (a.fecha < ?) AS atrasada,
        p.estado, p.tipo_pago, p.total,
        (SELECT COUNT(*) FROM pedido_detalle d WHERE d.pedido_id = p.id) AS total_lineas, p.entregado_en
     FROM pedidos p
     JOIN asignaciones_ruta a ON a.id = p.asignacion_id
     JOIN rutas ra ON ra.id = a.ruta_id
     JOIN clientes c ON c.id = p.cliente_id
     WHERE (p.estado = 'despachado' AND a.repartidor_id = ? AND a.fecha <= ?)
        OR (p.estado = 'entregado' AND a.fecha = ? AND (p.entregado_por = ? OR (p.entregado_por IS NULL AND a.repartidor_id = ?)))
     ORDER BY (p.estado = 'despachado') DESC, a.fecha ASC, ra.nombre ASC, c.nombre ASC, p.id ASC`,
    [hoy, repartidorId, hoy, hoy, repartidorId, repartidorId]);
  return f.map((x) => ({
    pedido_id: x.pedido_id, numero: formatearNumero(x.pedido_id), nota_numero: notaNumero(x.pedido_id),
    cliente_nombre: x.cliente_nombre, contacto: x.contacto, telefono: x.telefono, direccion: x.direccion,
    ruta_nombre: x.ruta_nombre, fecha_entrega: x.fecha_entrega, atrasada: Boolean(Number(x.atrasada)),
    estado: x.estado, tipo_pago: x.tipo_pago, total: Number(x.total), total_lineas: Number(x.total_lineas),
    entregado_en: x.entregado_en,
  }));
}

/**
 * Nota de entrega de un pedido con los datos de contacto de la tienda (sin saldo ni credito) o null.
 * Incluye repartidor_id (efectivo, D3), repartidor_nombre y fecha_entrega para que el servicio verifique la propiedad. Sin bloqueo.
 */
async function buscarEntrega(id, conexion) {
  const f = await ejecutar(conexion,
    `SELECT p.id AS pedido_id, p.estado, p.tipo_pago, p.total, p.despachado_en, p.entregado_en,
        ${REPARTIDOR_EFECTIVO} AS repartidor_id, rep.nombre AS repartidor_nombre, a.fecha AS fecha_entrega, ra.nombre AS ruta_nombre,
        c.nombre AS cliente_nombre, c.contacto, c.telefono, c.direccion, c.plazo_credito_dias
     FROM pedidos p
     JOIN asignaciones_ruta a ON a.id = p.asignacion_id
     JOIN rutas ra ON ra.id = a.ruta_id
     JOIN clientes c ON c.id = p.cliente_id
     LEFT JOIN usuarios rep ON rep.id = ${REPARTIDOR_EFECTIVO}
     WHERE p.id = ? LIMIT 1`, [id]);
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

/** Historial de compras de un cliente. saldo = total - pagos validos si es credito y no esta cancelado; si no, 0 (M6). */
async function listarPorCliente(clienteId, { desde, hasta, pagina = 1, limite = 20 } = {}, conexion) {
  const cond = ['p.cliente_id = ?']; const params = [clienteId];
  if (desde) { cond.push('p.fecha_pedido >= ?'); params.push(desde); }
  if (hasta) { cond.push('p.fecha_pedido <= ?'); params.push(hasta); }
  const donde = `WHERE ${cond.join(' AND ')}`;
  const desplazamiento = (pagina - 1) * limite;
  const total = await ejecutar(conexion, `SELECT COUNT(*) AS total FROM pedidos p ${donde}`, params);
  const filas = await ejecutar(conexion,
    `SELECT p.id AS pedido_id, p.creado_en AS fecha, p.estado, p.tipo_pago, p.total,
        CASE WHEN p.tipo_pago = 'credito' AND p.estado <> 'cancelado' THEN ${SALDO_PEDIDO} ELSE 0 END AS saldo
     FROM pedidos p LEFT JOIN (${PAGADO_POR_PEDIDO}) pg ON pg.pedido_id = p.id ${donde}
     ORDER BY p.creado_en DESC, p.id DESC LIMIT ${Number(limite)} OFFSET ${Number(desplazamiento)}`, params);
  const items = filas.map((f) => ({
    pedido_id: f.pedido_id, numero: formatearNumero(f.pedido_id), fecha: f.fecha, estado: f.estado,
    tipo_pago: f.tipo_pago, total: Number(f.total), saldo: Number(f.saldo),
  }));
  return { items, total: Number(total[0].total) };
}

/**
 * Map(cliente_id -> saldo de credito) en una sola consulta; los clientes sin credito vigente no aparecen.
 * Saldo (RF-41, M6) = suma de pedidos a credito no cancelados (pendiente, despachado y entregado) - sus pagos validos.
 * Incluye los pedidos aun no entregados: RB-02 compara el limite contra toda la deuda comprometida.
 */
async function saldosCredito(clienteIds, conexion) {
  const mapa = new Map();
  if (!clienteIds || !clienteIds.length) return mapa;
  const marcas = clienteIds.map(() => '?').join(', ');
  const filas = await ejecutar(conexion,
    `SELECT p.cliente_id, SUM(${SALDO_PEDIDO}) AS saldo
     FROM pedidos p LEFT JOIN (${PAGADO_POR_PEDIDO}) pg ON pg.pedido_id = p.id
     WHERE p.cliente_id IN (${marcas}) AND p.tipo_pago = 'credito' AND p.estado IN ('pendiente','despachado','entregado')
     GROUP BY p.cliente_id`, clienteIds);
  for (const f of filas) mapa.set(f.cliente_id, Number(f.saldo));
  return mapa;
}

module.exports = {
  formatearNumero, notaNumero, bloquearConAsignacion, registrarDespacho, registrarEntrega, entregasDeRepartidor, buscarEntrega, crear, insertarLinea, buscarPorId, bloquear, actualizarEstado, listar, lineasDe,
  listarPorCliente, saldosCredito,
};
