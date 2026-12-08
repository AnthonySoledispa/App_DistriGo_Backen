'use strict';
// Modelo de pagos del Modulo 6 (contado y abonos). Solo SQL con `?`, sin SELECT *. `conexion` es opcional:
// dentro de una transaccion se pasa la conexion; fuera, se usa el pool.
// Las reglas de negocio (saldo, abonable, anulable, fechas) las aplica cobros.service con el pedido bloqueado.
const { ejecutar } = require('../config/db');
const { patronLike } = require('../utils/sql');
const { formatearNumero: numeroPedido } = require('./pedido.model');

// fecha_pago (DATE) llega como 'YYYY-MM-DD' (dateStrings); anulado_en y creado_en (DATETIME) como Date UTC.
// monto llega como number (decimalNumbers del pool).
const SELECT_PAGO = `SELECT pg.id, pg.pedido_id, p.cliente_id, c.nombre AS cliente_nombre,
    pg.tipo, pg.monto, pg.metodo, pg.comprobante, pg.fecha_pago, pg.observacion,
    pg.cobrado_por, uc.nombre AS cobrado_por_nombre, uc.rol AS cobrado_por_rol,
    pg.estado, pg.anulado_por, ua.nombre AS anulado_por_nombre, pg.anulado_en, pg.motivo_anulacion, pg.creado_en,
    EXISTS (SELECT 1 FROM comprobantes_archivo ca WHERE ca.pago_id = pg.id) AS tiene_archivo
  FROM pagos pg
  JOIN pedidos p ON p.id = pg.pedido_id
  JOIN clientes c ON c.id = p.cliente_id
  JOIN usuarios uc ON uc.id = pg.cobrado_por
  LEFT JOIN usuarios ua ON ua.id = pg.anulado_por`;

// Pagado valido por pedido, para restar del total (saldo = total - pagado).
const PAGADO_POR_PEDIDO = `SELECT pedido_id, SUM(monto) AS pagado FROM pagos WHERE estado = 'valido' GROUP BY pedido_id`;

// Pedidos que generan deuda: a credito y no cancelados (misma condicion que el saldo del M4).
const CREDITO_VIGENTE = "p.tipo_pago = 'credito' AND p.estado IN ('pendiente','despachado','entregado')";

/** 'PAG-000123' a partir del id (D13). */
function numero(id) {
  return `PAG-${String(id).padStart(6, '0')}`;
}

const centavos = (n) => Math.round(Number(n) * 100);
const dinero = (n) => centavos(n) / 100;

function mapear(f) {
  if (!f) return null;
  return {
    id: f.id, numero: numero(f.id), pedido_id: f.pedido_id, pedido_numero: numeroPedido(f.pedido_id),
    cliente_id: f.cliente_id, cliente_nombre: f.cliente_nombre,
    tipo: f.tipo, monto: dinero(f.monto), metodo: f.metodo, comprobante: f.comprobante,
    fecha_pago: f.fecha_pago, observacion: f.observacion,
    cobrado_por: f.cobrado_por, cobrado_por_nombre: f.cobrado_por_nombre, cobrado_por_rol: f.cobrado_por_rol,
    estado: f.estado, anulado_por: f.anulado_por, anulado_por_nombre: f.anulado_por_nombre,
    anulado_en: f.anulado_en, motivo_anulacion: f.motivo_anulacion, creado_en: f.creado_en,
    tiene_archivo: Boolean(Number(f.tiene_archivo)), // plan R2: nunca la URL, solo si existe
  };
}

/** Inserta un pago valido. Devuelve el id. */
async function crear({
  pedido_id: pedidoId, tipo, monto, metodo, comprobante, fecha_pago: fechaPago, observacion, cobrado_por: cobradoPor,
}, conexion) {
  const r = await ejecutar(conexion,
    `INSERT INTO pagos (pedido_id, tipo, monto, metodo, comprobante, fecha_pago, observacion, cobrado_por)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [pedidoId, tipo, monto, metodo ?? 'efectivo', comprobante ?? null, fechaPago, observacion ?? null, cobradoPor]);
  return r.insertId;
}

/** Recurso Pago completo o null. */
async function buscarPorId(id, conexion) {
  const f = await ejecutar(conexion, `${SELECT_PAGO} WHERE pg.id = ? LIMIT 1`, [id]);
  return mapear(f[0]);
}

/** Bloquea la fila del pago (FOR UPDATE; requiere transaccion). Orden: el pedido se bloquea ANTES. */
async function bloquear(id, conexion) {
  const f = await ejecutar(conexion,
    'SELECT id, pedido_id, tipo, estado FROM pagos WHERE id = ? LIMIT 1 FOR UPDATE', [id]);
  return f[0] || null;
}

/** Suma de los pagos validos del pedido, en dolares con 2 decimales (0 si no tiene). */
async function pagadoDePedido(pedidoId, conexion) {
  const f = await ejecutar(conexion,
    "SELECT COALESCE(SUM(monto), 0) AS pagado FROM pagos WHERE pedido_id = ? AND estado = 'valido'", [pedidoId]);
  return dinero(f[0].pagado);
}

/** Todos los pagos del pedido (validos y anulados), del mas reciente al mas antiguo. */
async function porPedido(pedidoId, conexion) {
  const f = await ejecutar(conexion, `${SELECT_PAGO} WHERE pg.pedido_id = ? ORDER BY pg.fecha_pago DESC, pg.id DESC`, [pedidoId]);
  return f.map(mapear);
}

/** Anulacion logica (D5, RNF-03). Solo cambia pagos validos. Devuelve las filas afectadas (0 si ya estaba anulado). */
async function anular(id, usuarioId, motivo, conexion) {
  const r = await ejecutar(conexion,
    `UPDATE pagos SET estado = 'anulado', anulado_por = ?, anulado_en = NOW(), motivo_anulacion = ?
     WHERE id = ? AND estado = 'valido'`, [usuarioId, motivo, id]);
  return r.affectedRows;
}

function condicionesListado(filtros) {
  const cond = []; const params = [];
  if (filtros.desde) { cond.push('pg.fecha_pago >= ?'); params.push(filtros.desde); }
  if (filtros.hasta) { cond.push('pg.fecha_pago <= ?'); params.push(filtros.hasta); }
  if (filtros.cliente_id) { cond.push('p.cliente_id = ?'); params.push(filtros.cliente_id); }
  if (filtros.pedido_id) { cond.push('pg.pedido_id = ?'); params.push(filtros.pedido_id); }
  if (filtros.cobrado_por) { cond.push('pg.cobrado_por = ?'); params.push(filtros.cobrado_por); }
  if (filtros.tipo) { cond.push('pg.tipo = ?'); params.push(filtros.tipo); }
  if (filtros.metodo) { cond.push('pg.metodo = ?'); params.push(filtros.metodo); }
  if (filtros.estado) { cond.push('pg.estado = ?'); params.push(filtros.estado); }
  return { donde: cond.length ? `WHERE ${cond.join(' AND ')}` : '', params };
}

/**
 * Lista paginada (RNF-03). filtros: desde, hasta (fecha_pago), cliente_id, pedido_id, cobrado_por, tipo, metodo,
 * estado, pagina, limite. total_valido suma solo los pagos validos del conjunto filtrado.
 */
async function listar(filtros = {}, conexion) {
  const { donde, params } = condicionesListado(filtros);
  const pagina = filtros.pagina ?? 1;
  const limite = filtros.limite ?? 20;
  const desplazamiento = (pagina - 1) * limite;
  const t = await ejecutar(conexion,
    `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN pg.estado = 'valido' THEN pg.monto END), 0) AS total_valido
     FROM pagos pg JOIN pedidos p ON p.id = pg.pedido_id ${donde}`, params);
  // limite y desplazamiento son enteros ya validados.
  const f = await ejecutar(conexion,
    `${SELECT_PAGO} ${donde} ORDER BY pg.fecha_pago DESC, pg.id DESC LIMIT ${Number(limite)} OFFSET ${Number(desplazamiento)}`, params);
  return { items: f.map(mapear), total: Number(t[0].total), total_valido: dinero(t[0].total_valido) };
}

/** Lo cobrado hoy por un usuario (D14): suma de SUS pagos validos con fecha_pago = hoy ('YYYY-MM-DD' del negocio). */
async function cobradoHoyPor(usuarioId, hoy, conexion) {
  const f = await ejecutar(conexion,
    "SELECT COALESCE(SUM(monto), 0) AS cobrado FROM pagos WHERE cobrado_por = ? AND fecha_pago = ? AND estado = 'valido'",
    [usuarioId, hoy]);
  return dinero(f[0].cobrado);
}

// MariaDB no admite el alias de un agregado dentro de una expresion del ORDER BY (fecha_mas_antigua IS NULL):
// se repite la expresion completa. Las tiendas sin fecha (sin saldo) van al final.
const FECHA_MAS_ANTIGUA = 'MIN(CASE WHEN s.saldo > 0 THEN s.fecha_pedido END)';
const ORDEN_CUENTAS = {
  saldo: 'saldo_pendiente DESC, c.nombre ASC, c.id ASC',
  antiguedad: `${FECHA_MAS_ANTIGUA} IS NULL, ${FECHA_MAS_ANTIGUA} ASC, c.nombre ASC, c.id ASC`,
  nombre: 'c.nombre ASC, c.id ASC',
};

/**
 * Cuentas por cobrar (RF-43) en una sola consulta agregada: cada tienda con su saldo (credito vigente - pagos validos),
 * desglosado en exigible (entregados) y por entregar (pendientes y despachados).
 * filtros: buscar, ruta_id, estado (de la tienda), incluir_sin_saldo (false: solo saldo > 0), orden (saldo|antiguedad|nombre).
 * El credito disponible y los dias de antiguedad los calcula el servicio (calcularCredito y hoyNegocio).
 */
async function cuentas(filtros = {}, conexion) {
  const cond = []; const params = [];
  if (filtros.buscar) { cond.push('c.nombre LIKE ?'); params.push(patronLike(filtros.buscar)); }
  if (filtros.ruta_id) { cond.push('c.ruta_id = ?'); params.push(filtros.ruta_id); }
  if (filtros.estado) { cond.push('c.estado = ?'); params.push(filtros.estado); }
  const donde = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
  const tener = filtros.incluir_sin_saldo ? '' : 'HAVING saldo_pendiente > 0';
  const orden = ORDEN_CUENTAS[filtros.orden] || ORDEN_CUENTAS.saldo;
  const f = await ejecutar(conexion,
    `SELECT c.id AS cliente_id, c.nombre AS cliente_nombre, c.estado AS cliente_estado,
        c.ruta_id, r.nombre AS ruta_nombre, c.limite_credito,
        COALESCE(SUM(s.saldo), 0) AS saldo_pendiente,
        COALESCE(SUM(CASE WHEN s.estado = 'entregado' THEN s.saldo END), 0) AS saldo_exigible,
        COALESCE(SUM(CASE WHEN s.estado IN ('pendiente','despachado') THEN s.saldo END), 0) AS saldo_por_entregar,
        COUNT(CASE WHEN s.saldo > 0 THEN 1 END) AS pedidos_con_saldo,
        MIN(CASE WHEN s.saldo > 0 THEN s.fecha_pedido END) AS fecha_mas_antigua,
        (SELECT MAX(pu.fecha_pago) FROM pagos pu JOIN pedidos pp ON pp.id = pu.pedido_id
          WHERE pp.cliente_id = c.id AND pu.estado = 'valido') AS ultimo_pago
     FROM clientes c
     LEFT JOIN rutas r ON r.id = c.ruta_id
     LEFT JOIN (
       SELECT p.cliente_id, p.estado, p.fecha_pedido, GREATEST(p.total - COALESCE(pg.pagado, 0), 0) AS saldo
       FROM pedidos p LEFT JOIN (${PAGADO_POR_PEDIDO}) pg ON pg.pedido_id = p.id
       WHERE ${CREDITO_VIGENTE}
     ) s ON s.cliente_id = c.id
     ${donde}
     GROUP BY c.id, c.nombre, c.estado, c.ruta_id, r.nombre, c.limite_credito
     ${tener}
     ORDER BY ${orden}`, params);
  return f.map((x) => ({
    cliente_id: x.cliente_id, cliente_nombre: x.cliente_nombre, cliente_estado: x.cliente_estado,
    ruta_id: x.ruta_id, ruta_nombre: x.ruta_nombre, limite_credito: dinero(x.limite_credito),
    saldo_pendiente: dinero(x.saldo_pendiente), saldo_exigible: dinero(x.saldo_exigible),
    saldo_por_entregar: dinero(x.saldo_por_entregar), pedidos_con_saldo: Number(x.pedidos_con_saldo),
    fecha_mas_antigua: x.fecha_mas_antigua, ultimo_pago: x.ultimo_pago,
  }));
}

/**
 * Pedidos a credito vigentes de una tienda con saldo > 0, del mas antiguo al mas reciente.
 * abonable = entregado y con saldo (D3): los pendientes y despachados aun no son deuda exigible.
 */
async function pedidosConSaldo(clienteId, conexion) {
  const f = await ejecutar(conexion,
    `SELECT p.id, p.fecha_pedido, p.estado, p.total, COALESCE(pg.pagado, 0) AS pagado, p.entregado_en
     FROM pedidos p LEFT JOIN (${PAGADO_POR_PEDIDO}) pg ON pg.pedido_id = p.id
     WHERE p.cliente_id = ? AND ${CREDITO_VIGENTE} AND p.total - COALESCE(pg.pagado, 0) > 0
     ORDER BY p.fecha_pedido ASC, p.id ASC`, [clienteId]);
  return f.map((x) => {
    const saldo = (centavos(x.total) - centavos(x.pagado)) / 100;
    return {
      pedido_id: x.id, numero: numeroPedido(x.id), fecha_pedido: x.fecha_pedido, estado: x.estado,
      total: dinero(x.total), pagado: dinero(x.pagado), saldo, entregado_en: x.entregado_en,
      abonable: x.estado === 'entregado' && saldo > 0,
    };
  });
}

/**
 * Datos para la fecha minima de un abono (regla del 05/12, B5): entregado_en (Date UTC o null), la fecha del
 * historial 'entregado' mas reciente (Date UTC o null) y fecha_pedido ('YYYY-MM-DD'). El servicio los pasa a la zona
 * del negocio y elige el primero que exista. null si el pedido no existe.
 */
async function referenciaEntrega(pedidoId, conexion) {
  const f = await ejecutar(conexion,
    `SELECT p.entregado_en, p.fecha_pedido,
        (SELECT MAX(e.creado_en) FROM pedido_estados e WHERE e.pedido_id = p.id AND e.estado_nuevo = 'entregado') AS entregado_historial
     FROM pedidos p WHERE p.id = ? LIMIT 1`, [pedidoId]);
  return f[0] || null;
}

module.exports = {
  numero, crear, buscarPorId, bloquear, pagadoDePedido, porPedido, anular, listar, cobradoHoyPor,
  cuentas, pedidosConSaldo, referenciaEntrega, PAGADO_POR_PEDIDO,
};
