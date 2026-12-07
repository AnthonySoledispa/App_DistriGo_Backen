'use strict';
// Modelo de reportes del Modulo 7: solo lecturas, SQL con `?` y sin SELECT *. Los filtros llegan ya validados.
// D7-1: una venta es un pedido ENTREGADO, en el dia de su entrega (entregado_en, UTC) en la hora de Ecuador. El rango se
// pasa como limites UTC (inicio incluido, fin excluido) para no aplicar funciones a la columna.
// D7-2: la ruta de una venta es la de su asignacion (la que la despacho); sin asignacion (datos antiguos) = "Sin ruta".
const { ejecutar } = require('../config/db');
const { patronLike } = require('../utils/sql');
const { PAGADO_POR_PEDIDO } = require('./pago.model');

const centavos = (n) => Math.round(Number(n) * 100);
const dinero = (n) => centavos(n) / 100;
const cantidad = (n) => Math.round(Number(n) * 1000) / 1000;

/**
 * Condicion comun de las ventas (alias p = pedidos, a = asignaciones_ruta). Devuelve { donde, params }.
 * f: { inicio, fin (limites UTC), ruta_id?, cliente_id? }. La ruta es la de la asignacion (D7-2).
 */
function condicionVentas(f) {
  const cond = ["p.estado = 'entregado'", 'p.entregado_en >= ?', 'p.entregado_en < ?'];
  const params = [f.inicio, f.fin];
  if (f.ruta_id) { cond.push('a.ruta_id = ?'); params.push(f.ruta_id); }
  if (f.cliente_id) { cond.push('p.cliente_id = ?'); params.push(f.cliente_id); }
  return { donde: cond.join(' AND '), params };
}

const DESDE_PEDIDOS = 'FROM pedidos p LEFT JOIN asignaciones_ruta a ON a.id = p.asignacion_id';
const TOTALES_PEDIDO = `COUNT(*) AS pedidos, SUM(p.total) AS total,
    COALESCE(SUM(CASE WHEN p.tipo_pago = 'contado' THEN p.total END), 0) AS total_contado,
    COALESCE(SUM(CASE WHEN p.tipo_pago = 'credito' THEN p.total END), 0) AS total_credito`;

function mapearTotales(x) {
  return {
    pedidos: Number(x.pedidos), total: dinero(x.total), total_contado: dinero(x.total_contado), total_credito: dinero(x.total_credito),
  };
}

/** Ventas por tienda: tienda, ruta actual, pedidos, total, contado y credito. Orden: total desc. */
async function ventasPorTienda(f, conexion) {
  const { donde, params } = condicionVentas(f);
  const filas = await ejecutar(conexion,
    `SELECT c.id AS cliente_id, c.nombre AS cliente_nombre, c.ruta_id, r.nombre AS ruta_nombre, ${TOTALES_PEDIDO}
     ${DESDE_PEDIDOS}
     JOIN clientes c ON c.id = p.cliente_id
     LEFT JOIN rutas r ON r.id = c.ruta_id
     WHERE ${donde}
     GROUP BY c.id, c.nombre, c.ruta_id, r.nombre
     ORDER BY SUM(p.total) DESC, c.nombre ASC, c.id ASC`, params);
  return filas.map((x) => ({
    cliente_id: x.cliente_id, cliente_nombre: x.cliente_nombre, ruta_id: x.ruta_id, ruta_nombre: x.ruta_nombre, ...mapearTotales(x),
  }));
}

/** Ventas por ruta de la asignacion (D7-2): ruta, tiendas atendidas, pedidos y totales. ruta_id NULL = "Sin ruta". */
async function ventasPorRuta(f, conexion) {
  const { donde, params } = condicionVentas(f);
  const filas = await ejecutar(conexion,
    `SELECT a.ruta_id, r.nombre AS ruta_nombre, COUNT(DISTINCT p.cliente_id) AS tiendas, ${TOTALES_PEDIDO}
     ${DESDE_PEDIDOS}
     LEFT JOIN rutas r ON r.id = a.ruta_id
     WHERE ${donde}
     GROUP BY a.ruta_id, r.nombre
     ORDER BY SUM(p.total) DESC, r.nombre ASC, a.ruta_id ASC`, params);
  return filas.map((x) => ({
    ruta_id: x.ruta_id, ruta_nombre: x.ruta_nombre ?? 'Sin ruta', tiendas: Number(x.tiendas), ...mapearTotales(x),
  }));
}

/** SELECT comun de producto: cantidad y monto de las lineas (precio congelado de pedido_detalle). */
function sqlProductos(f, orden, limite) {
  const { donde, params } = condicionVentas(f);
  const cond = [donde]; const p = [...params];
  if (f.categoria_id) { cond.push('pr.categoria_id = ?'); p.push(f.categoria_id); }
  const sql = `SELECT pr.id AS producto_id, pr.nombre AS producto_nombre, pr.categoria_id, cat.nombre AS categoria_nombre,
       u.abreviatura AS unidad_abreviatura, u.permite_decimales,
       SUM(d.cantidad) AS cantidad, SUM(d.subtotal) AS monto, COUNT(DISTINCT p.id) AS pedidos
     ${DESDE_PEDIDOS}
     JOIN pedido_detalle d ON d.pedido_id = p.id
     JOIN productos pr ON pr.id = d.producto_id
     JOIN categorias cat ON cat.id = pr.categoria_id
     JOIN unidades_medida u ON u.id = pr.unidad_id
     WHERE ${cond.join(' AND ')}
     GROUP BY pr.id, pr.nombre, pr.categoria_id, cat.nombre, u.abreviatura, u.permite_decimales
     ORDER BY ${orden}${limite ? ' LIMIT ?' : ''}`;
  if (limite) p.push(limite);
  return { sql, params: p };
}

function mapearProducto(x) {
  return {
    producto_id: x.producto_id, producto_nombre: x.producto_nombre, categoria_id: x.categoria_id,
    categoria_nombre: x.categoria_nombre, unidad_abreviatura: x.unidad_abreviatura,
    cantidad: cantidad(x.cantidad), monto: dinero(x.monto), pedidos: Number(x.pedidos),
  };
}

/** Ventas por producto: cantidad (suma de lineas), monto (suma de subtotales) y pedidos. Orden: monto desc. */
async function ventasPorProducto(f, conexion) {
  const { sql, params } = sqlProductos(f, 'SUM(d.subtotal) DESC, pr.nombre ASC, pr.id ASC');
  return (await ejecutar(conexion, sql, params)).map(mapearProducto);
}

/** Mas vendidos (D7-6): igual que por producto, ordenado por monto (o cantidad) y con tope `limite`. */
async function masVendidos(f, conexion) {
  const orden = f.criterio === 'cantidad'
    ? 'SUM(d.cantidad) DESC, SUM(d.subtotal) DESC, pr.nombre ASC, pr.id ASC'
    : 'SUM(d.subtotal) DESC, SUM(d.cantidad) DESC, pr.nombre ASC, pr.id ASC';
  const { sql, params } = sqlProductos(f, orden, f.limite);
  return (await ejecutar(conexion, sql, params)).map(mapearProducto);
}

/** Fecha de caducidad ('AAAA-MM-DD') del lote con stock mas proximo a vencer (sin vencer) por producto: Map<id, fecha>. */
async function proximosLotes(productoIds, hoy, conexion) {
  const mapa = new Map();
  if (!productoIds.length) return mapa;
  const filas = await ejecutar(conexion,
    `SELECT producto_id, MIN(fecha_caducidad) AS proximo FROM lotes
     WHERE cantidad_disponible > 0 AND fecha_caducidad >= ? AND producto_id IN (${productoIds.map(() => '?').join(', ')})
     GROUP BY producto_id`, [hoy, ...productoIds]);
  for (const x of filas) mapa.set(x.producto_id, x.proximo);
  return mapa;
}

/** Resumen del dia para el panel de inicio: ventas entregadas en [inicio, fin) y pedidos pendientes / despachados. */
async function resumenInicio({ inicio, fin }, conexion) {
  const v = await ejecutar(conexion,
    `SELECT COUNT(*) AS pedidos, COALESCE(SUM(total), 0) AS total FROM pedidos
     WHERE estado = 'entregado' AND entregado_en >= ? AND entregado_en < ?`, [inicio, fin]);
  const e = await ejecutar(conexion,
    `SELECT COALESCE(SUM(estado = 'pendiente'), 0) AS pendientes, COALESCE(SUM(estado = 'despachado'), 0) AS despachados
     FROM pedidos WHERE estado IN ('pendiente', 'despachado')`);
  return {
    ventas_hoy: { pedidos: Number(v[0].pedidos), total: dinero(v[0].total) },
    pedidos_pendientes: Number(e[0].pendientes), pedidos_despachados: Number(e[0].despachados),
  };
}

/**
 * Pedidos a credito ENTREGADOS con saldo > 0 (deuda exigible) con su plazo, para calcular el vencimiento (D7-7 B).
 * Misma formula de saldo que cobros (total - pagos validos, nunca negativo). filtros: ruta_id (de la tienda), cliente_id, buscar.
 * Devuelve las referencias de fecha tal como estan (el servicio elige el dia de entrega, igual que cobros.diaEntrega).
 */
/** Plazo de credito de cada tienda (D7-7 B): Map cliente_id -> plazo_credito_dias. Es de la tienda, no del pedido. */
async function plazosDeTiendas(ids, conexion) {
  if (!ids.length) return new Map();
  const marcas = ids.map(() => '?').join(', ');
  const filas = await ejecutar(conexion, `SELECT id, plazo_credito_dias FROM clientes WHERE id IN (${marcas})`, ids);
  return new Map(filas.map((x) => [x.id, Number(x.plazo_credito_dias)]));
}

async function pedidosExigibles(filtros = {}, conexion) {
  const cond = ["p.tipo_pago = 'credito'", "p.estado = 'entregado'", 'p.total - COALESCE(pg.pagado, 0) > 0']; const params = [];
  if (filtros.ruta_id) { cond.push('c.ruta_id = ?'); params.push(filtros.ruta_id); }
  if (filtros.cliente_id) { cond.push('p.cliente_id = ?'); params.push(filtros.cliente_id); }
  if (filtros.buscar) { cond.push('c.nombre LIKE ?'); params.push(patronLike(filtros.buscar)); }
  const filas = await ejecutar(conexion,
    `SELECT p.id AS pedido_id, p.cliente_id, c.plazo_credito_dias, p.fecha_pedido, p.entregado_en,
        (SELECT MAX(e.creado_en) FROM pedido_estados e WHERE e.pedido_id = p.id AND e.estado_nuevo = 'entregado') AS entregado_historial,
        GREATEST(p.total - COALESCE(pg.pagado, 0), 0) AS saldo
     FROM pedidos p
     JOIN clientes c ON c.id = p.cliente_id
     LEFT JOIN (${PAGADO_POR_PEDIDO}) pg ON pg.pedido_id = p.id
     WHERE ${cond.join(' AND ')}
     ORDER BY p.cliente_id ASC, p.id ASC`, params);
  return filas.map((x) => ({
    pedido_id: x.pedido_id, cliente_id: x.cliente_id, plazo_credito_dias: Number(x.plazo_credito_dias),
    fecha_pedido: x.fecha_pedido, entregado_en: x.entregado_en, entregado_historial: x.entregado_historial, saldo: dinero(x.saldo),
  }));
}

module.exports = {
  plazosDeTiendas, ventasPorTienda, ventasPorRuta, ventasPorProducto, masVendidos, proximosLotes, resumenInicio, pedidosExigibles,
};
