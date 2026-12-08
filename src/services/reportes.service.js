'use strict';
// Servicio de reportes del Modulo 7 (RF-45 a RF-50, CA-08). Solo lecturas. Todos los totales se suman en centavos
// enteros (sin acumular errores de coma flotante) y salen en dolares con 2 decimales. Los PDF (RF-49) se arman con
// los mismos datos que el JSON: una sola fuente para ambos.
//  - Ventas (D7-1): pedidos entregados, en el dia de entrega en la hora de Ecuador.
//  - Cuentas por cobrar: se reutiliza cobros.cuentasPorCobrar (una sola formula de saldo) y se le agrega el vencimiento (D7-7 B).
const HttpError = require('../utils/HttpError');
const { aCentavos } = require('../utils/credito');
const { subtotalLinea } = require('../utils/montos');
const { hoyNegocio, fechaNegocio, sumarDias, diasEntre } = require('../utils/fechas');
const V = require('../utils/validacionesReportes');
const Reporte = require('../models/reporte.model');
const Producto = require('../models/producto.model');
const Ruta = require('../models/ruta.model');
const Cliente = require('../models/cliente.model');
const Categoria = require('../models/categoria.model');
const Pedido = require('../models/pedido.model');
const cobros = require('./cobros.service');
const { fechaHoraNegocio } = require('./notaEntrega.service');
const { generarPdf } = require('../utils/pdfReporte');
const env = require('../config/env');

const TRAMOS = ['sin_plazo', 'al_dia', 'de_1_a_15', 'de_16_a_30', 'mas_de_30'];
const ETIQUETA_TRAMO = {
  sin_plazo: 'Sin plazo', al_dia: 'Al día', de_1_a_15: 'Vencido 1 a 15 días',
  de_16_a_30: 'Vencido 16 a 30 días', mas_de_30: 'Vencido más de 30 días',
};
const CRITICOS_INICIO = 5;

const aDolares = (centavos) => centavos / 100;
const sumaCentavos = (lista, campo) => lista.reduce((t, x) => t + aCentavos(x[campo]), 0);
const fechaLegible = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

function errorValidacion(errores) {
  return new HttpError(400, 'VALIDACION', 'Filtros invalidos.', errores);
}

/** Valida con `fn(q)` y devuelve los filtros, o lanza 400 VALIDACION con los errores por campo. */
function validar(fn, q) {
  const { filtros, errores } = fn(q ?? {});
  if (errores.length) throw errorValidacion(errores);
  return filtros;
}

// ---------- Funciones puras (se prueban sin BD) ----------

/** Estado del stock vendible (RF-46): agotado si 0, bajo si <= minimo, normal en otro caso. */
function estadoStock(stock, minimo) {
  if (Number(stock) <= 0) return 'agotado';
  if (Number(stock) <= Number(minimo)) return 'bajo';
  return 'normal';
}

/** Dia 'AAAA-MM-DD' de la entrega en la zona del negocio: entregado_en, si falta el historial 'entregado', y al final fecha_pedido. */
function diaDeEntrega(ref) {
  if (ref.entregado_en) return fechaNegocio(ref.entregado_en);
  if (ref.entregado_historial) return fechaNegocio(ref.entregado_historial);
  return ref.fecha_pedido;
}

/**
 * Vencimiento de un pedido a credito entregado (D7-7 B). Sin plazo (0): sin fecha limite. Con plazo: fecha limite =
 * dia de entrega + plazo; dias_vencido = dias pasados desde esa fecha (0 si aun no vence o vence hoy).
 * tramo: sin_plazo | al_dia | de_1_a_15 | de_16_a_30 | mas_de_30.
 */
function clasificarVencimiento(diaEntrega, plazo, hoy) {
  if (!plazo || plazo <= 0) return { fecha_limite: null, dias_vencido: 0, tramo: 'sin_plazo' };
  const fechaLimite = sumarDias(diaEntrega, plazo);
  const dias = Math.max(diasEntre(fechaLimite, hoy), 0);
  let tramo = 'al_dia';
  if (dias > 30) tramo = 'mas_de_30';
  else if (dias > 15) tramo = 'de_16_a_30';
  else if (dias > 0) tramo = 'de_1_a_15';
  return { fecha_limite: fechaLimite, dias_vencido: dias, tramo };
}

const tramosVacios = () => Object.fromEntries(TRAMOS.map((t) => [t, 0]));

/** Totales de ventas en centavos: { pedidos, total, total_contado, total_credito } desde las filas del modelo. */
function totalesVentas(items) {
  return {
    pedidos: items.reduce((t, x) => t + x.pedidos, 0),
    total: aDolares(sumaCentavos(items, 'total')),
    total_contado: aDolares(sumaCentavos(items, 'total_contado')),
    total_credito: aDolares(sumaCentavos(items, 'total_credito')),
  };
}

// ---------- Reportes ----------

/** RF-45: ventas por tienda, producto o ruta en el rango. -> { filtros, items, totales }. */
async function ventas(q) {
  const filtros = validar(V.filtrosVentas, q);
  const limites = V.limitesUtc(filtros.desde, filtros.hasta);
  const f = { ...filtros, ...limites };
  let items; let totales;
  if (filtros.agrupar === 'tienda') {
    items = await Reporte.ventasPorTienda(f);
    totales = totalesVentas(items);
  } else if (filtros.agrupar === 'ruta') {
    items = await Reporte.ventasPorRuta(f);
    totales = totalesVentas(items);
  } else {
    items = await Reporte.ventasPorProducto(f);
    // Los pedidos no se suman por producto (un pedido tiene varias lineas) y las cantidades mezclan unidades.
    totales = { productos: items.length, monto: aDolares(sumaCentavos(items, 'monto')) };
  }
  return { filtros, items, totales };
}

/** RF-48: productos mas vendidos (D7-6: por monto; opcion por cantidad). -> { filtros, items, totales }. */
async function masVendidos(q) {
  const filtros = validar(V.filtrosMasVendidos, q);
  const items = await Reporte.masVendidos({ ...filtros, ...V.limitesUtc(filtros.desde, filtros.hasta) });
  return { filtros, items, totales: { productos: items.length, monto: aDolares(sumaCentavos(items, 'monto')) } };
}

/** RF-46: stock actual con estado, valor a precio de venta y lote mas proximo a vencer. -> { filtros, items, totales }. */
async function stock(q) {
  const filtros = validar(V.filtrosStock, q);
  const hoy = hoyNegocio();
  const productos = await Producto.listar({
    ...(filtros.estado !== 'todos' ? { estado: filtros.estado } : {}),
    ...(filtros.categoria_id ? { categoria_id: filtros.categoria_id } : {}),
    ...(filtros.buscar ? { buscar: filtros.buscar } : {}),
    ...(filtros.solo_bajo ? { stock_bajo: true } : {}),
  }, null, { orden: 'holgura' });
  const lotes = await Reporte.proximosLotes(productos.filter((p) => p.controla_lotes).map((p) => p.id), hoy);
  const items = productos.map((p) => {
    const proximo = p.controla_lotes ? (lotes.get(p.id) ?? null) : null;
    return {
      producto_id: p.id, producto_nombre: p.nombre, sku: p.sku, categoria_id: p.categoria_id, categoria_nombre: p.categoria_nombre,
      unidad_abreviatura: p.unidad_abreviatura, estado: p.estado, precio_venta: p.precio_venta,
      stock_actual: p.stock_actual, stock_vendible: p.stock_vendible, stock_vencido: p.stock_vencido, stock_minimo: p.stock_minimo,
      estado_stock: estadoStock(p.stock_vendible, p.stock_minimo),
      valor_inventario: aDolares(aCentavos(subtotalLinea(p.stock_vendible, p.precio_venta))),
      controla_lotes: p.controla_lotes,
      proximo_vencimiento: proximo,
      dias_para_vencer: proximo ? diasEntre(hoy, proximo) : null,
    };
  });
  return {
    filtros, items,
    totales: {
      productos: items.length,
      agotados: items.filter((i) => i.estado_stock === 'agotado').length,
      bajos: items.filter((i) => i.estado_stock === 'bajo').length,
      valor_inventario: aDolares(sumaCentavos(items, 'valor_inventario')),
    },
  };
}

/**
 * RF-47 + D7-7 B: cuentas por cobrar (las de cobros.cuentasPorCobrar) con el vencimiento de la deuda exigible.
 * Por tienda: saldo_vencido, dias_vencido_max, pedidos (con fecha_limite y dias_vencido) y antiguedad por tramo.
 * -> { filtros, items, resumen: { tiendas, total_por_cobrar, total_exigible, total_vencido }, antiguedad }.
 */
async function cuentasPorCobrar(q) {
  const filtros = validar(V.filtrosCuentasReporte, q);
  const hoy = hoyNegocio();
  // cobros.cuentasPorCobrar no filtra por tienda: se filtra aqui y el resumen se recalcula con la misma regla.
  const { cliente_id: clienteId, ...filtrosCobros } = filtros;
  const base = await cobros.cuentasPorCobrar({ ...filtrosCobros, orden: 'saldo' });
  if (clienteId) {
    base.items = base.items.filter((c) => c.cliente_id === clienteId);
    const sumarCent = (clave) => aDolares(base.items.reduce((s, i) => s + aCentavos(i[clave]), 0));
    base.resumen = {
      tiendas: base.items.filter((i) => aCentavos(i.saldo_pendiente) > 0).length,
      total_por_cobrar: sumarCent('saldo_pendiente'), total_exigible: sumarCent('saldo_exigible'),
    };
  }
  const exigibles = await Reporte.pedidosExigibles(filtros);
  const plazos = await Reporte.plazosDeTiendas(base.items.map((c) => c.cliente_id));
  const porTienda = new Map();
  for (const e of exigibles) {
    const v = clasificarVencimiento(diaDeEntrega(e), e.plazo_credito_dias, hoy);
    const lista = porTienda.get(e.cliente_id) ?? [];
    lista.push({
      pedido_id: e.pedido_id, numero: Pedido.formatearNumero(e.pedido_id), fecha_entrega: diaDeEntrega(e),
      plazo_credito_dias: e.plazo_credito_dias, saldo: e.saldo, ...v,
    });
    porTienda.set(e.cliente_id, lista);
  }
  const globalCent = tramosVacios();
  const items = base.items.map((c) => {
    const pedidos = porTienda.get(c.cliente_id) ?? [];
    const tramos = tramosVacios();
    for (const p of pedidos) { tramos[p.tramo] += aCentavos(p.saldo); globalCent[p.tramo] += aCentavos(p.saldo); }
    const vencidoCent = tramos.de_1_a_15 + tramos.de_16_a_30 + tramos.mas_de_30;
    return {
      ...c,
      plazo_credito_dias: plazos.get(c.cliente_id) ?? 0,
      saldo_vencido: aDolares(vencidoCent),
      dias_vencido_max: pedidos.reduce((m, p) => Math.max(m, p.dias_vencido), 0),
      antiguedad: Object.fromEntries(TRAMOS.map((t) => [t, aDolares(tramos[t])])),
      pedidos,
    };
  });
  const vencidoGlobal = globalCent.de_1_a_15 + globalCent.de_16_a_30 + globalCent.mas_de_30;
  return {
    filtros, items,
    resumen: { ...base.resumen, total_vencido: aDolares(vencidoGlobal) },
    antiguedad: Object.fromEntries(TRAMOS.map((t) => [t, aDolares(globalCent[t])])),
  };
}

/** RF-50: las 4 tarjetas del panel de inicio. */
async function inicio() {
  const hoy = hoyNegocio();
  const dia = await Reporte.resumenInicio(V.limitesUtc(hoy, hoy));
  const bajos = await Producto.listar({ estado: 'activo', stock_bajo: true }, null, { orden: 'holgura' });
  const cxc = await cuentasPorCobrar({});
  return {
    fecha: hoy,
    ventas_hoy: dia.ventas_hoy,
    pedidos: { pendientes: dia.pedidos_pendientes, despachados: dia.pedidos_despachados },
    stock_bajo: {
      cantidad: bajos.length,
      criticos: bajos.slice(0, CRITICOS_INICIO).map((p) => ({
        producto_id: p.id, producto_nombre: p.nombre, stock_vendible: p.stock_vendible, stock_minimo: p.stock_minimo,
        unidad_abreviatura: p.unidad_abreviatura, estado_stock: estadoStock(p.stock_vendible, p.stock_minimo),
      })),
    },
    por_cobrar: {
      total: cxc.resumen.total_por_cobrar, exigible: cxc.resumen.total_exigible,
      vencido: cxc.resumen.total_vencido, tiendas: cxc.resumen.tiendas,
    },
  };
}

// ---------- PDF (RF-49, D7-4) ----------

const periodo = (f) => `Periodo: ${fechaLegible(f.desde)} al ${fechaLegible(f.hasta)}`;

/** Lineas de filtros activos con el nombre de la ruta, tienda o categoria (no solo el id). */
async function lineasFiltros(f) {
  const lineas = [];
  if (f.ruta_id) lineas.push(`Ruta: ${(await Ruta.buscarPorId(f.ruta_id))?.nombre ?? `#${f.ruta_id}`}`);
  if (f.cliente_id) lineas.push(`Tienda: ${(await Cliente.buscarPorId(f.cliente_id))?.nombre ?? `#${f.cliente_id}`}`);
  if (f.categoria_id) lineas.push(`Categoría: ${(await Categoria.buscarPorId(f.categoria_id))?.nombre ?? `#${f.categoria_id}`}`);
  if (f.buscar) lineas.push(`Búsqueda: ${f.buscar}`);
  return lineas;
}

const COLUMNAS_VENTAS = {
  tienda: [
    { titulo: 'Tienda', clave: 'cliente_nombre', peso: 4 }, { titulo: 'Ruta', clave: 'ruta_nombre', peso: 2.5 },
    { titulo: 'Pedidos', clave: 'pedidos', peso: 1.2, formato: 'entero' }, { titulo: 'Contado', clave: 'total_contado', peso: 2, formato: 'dinero' },
    { titulo: 'Crédito', clave: 'total_credito', peso: 2, formato: 'dinero' }, { titulo: 'Total', clave: 'total', peso: 2, formato: 'dinero' },
  ],
  ruta: [
    { titulo: 'Ruta', clave: 'ruta_nombre', peso: 4 }, { titulo: 'Tiendas', clave: 'tiendas', peso: 1.2, formato: 'entero' },
    { titulo: 'Pedidos', clave: 'pedidos', peso: 1.2, formato: 'entero' }, { titulo: 'Contado', clave: 'total_contado', peso: 2, formato: 'dinero' },
    { titulo: 'Crédito', clave: 'total_credito', peso: 2, formato: 'dinero' }, { titulo: 'Total', clave: 'total', peso: 2, formato: 'dinero' },
  ],
  producto: [
    { titulo: 'Producto', clave: 'producto_nombre', peso: 5 }, { titulo: 'Categoría', clave: 'categoria_nombre', peso: 3 },
    { titulo: 'Unidad', clave: 'unidad_abreviatura', peso: 1.2 }, { titulo: 'Cantidad', clave: 'cantidad', peso: 2, formato: 'cantidad' },
    { titulo: 'Pedidos', clave: 'pedidos', peso: 1.3, formato: 'entero' }, { titulo: 'Monto', clave: 'monto', peso: 2, formato: 'dinero' },
  ],
};

const ETIQUETA_ESTADO_STOCK = { agotado: 'Agotado', bajo: 'Bajo', normal: 'Normal' };

/** Especificacion del PDF (sin renderizar) a partir del reporte; tambien la usan las pruebas. */
async function especificacionPdf(tipo, q) {
  if (tipo === 'ventas') {
    const r = await ventas(q);
    const etiqueta = { tienda: 'por tienda', ruta: 'por ruta', producto: 'por producto' }[r.filtros.agrupar];
    const totales = r.filtros.agrupar === 'producto'
      ? { producto_nombre: 'TOTAL', monto: r.totales.monto }
      : { [r.filtros.agrupar === 'tienda' ? 'cliente_nombre' : 'ruta_nombre']: 'TOTAL', pedidos: r.totales.pedidos, total_contado: r.totales.total_contado, total_credito: r.totales.total_credito, total: r.totales.total };
    return {
      titulo: `Reporte de ventas ${etiqueta}`, nombre: `reporte-ventas-${r.filtros.agrupar}-${r.filtros.desde}_${r.filtros.hasta}`,
      filtros: [periodo(r.filtros), 'Ventas = pedidos entregados en el periodo (día de entrega).', ...(await lineasFiltros(r.filtros))],
      columnas: COLUMNAS_VENTAS[r.filtros.agrupar], filas: r.items, totales,
      orientacion: r.filtros.agrupar === 'producto' ? 'landscape' : 'portrait',
    };
  }
  if (tipo === 'mas-vendidos') {
    const r = await masVendidos(q);
    return {
      titulo: `Productos más vendidos (top ${r.filtros.limite})`, nombre: `reporte-mas-vendidos-${r.filtros.desde}_${r.filtros.hasta}`,
      filtros: [periodo(r.filtros), `Ordenado por ${r.filtros.criterio === 'monto' ? 'monto vendido' : 'cantidad vendida'}.`],
      columnas: [{ titulo: '#', clave: 'puesto', peso: 0.8, formato: 'entero' }, ...COLUMNAS_VENTAS.producto],
      filas: r.items.map((x, i) => ({ puesto: i + 1, ...x })), totales: { producto_nombre: 'TOTAL', monto: r.totales.monto },
      orientacion: 'landscape',
    };
  }
  if (tipo === 'stock') {
    const r = await stock(q);
    return {
      titulo: 'Reporte de stock', nombre: `reporte-stock-${hoyNegocio()}`,
      filtros: [`Productos: ${r.filtros.estado === 'todos' ? 'todos' : `${r.filtros.estado}s`}${r.filtros.solo_bajo ? ', solo con stock bajo' : ''}`, ...(await lineasFiltros(r.filtros))],
      columnas: [
        { titulo: 'Producto', clave: 'producto_nombre', peso: 4 }, { titulo: 'Categoría', clave: 'categoria_nombre', peso: 2.5 },
        { titulo: 'Unid.', clave: 'unidad_abreviatura', peso: 1 }, { titulo: 'Stock', clave: 'stock_vendible', peso: 1.5, formato: 'cantidad' },
        { titulo: 'Mínimo', clave: 'stock_minimo', peso: 1.5, formato: 'cantidad' }, { titulo: 'Estado', clave: 'etiqueta_estado', peso: 1.5 },
        { titulo: 'Valor', clave: 'valor_inventario', peso: 2, formato: 'dinero' }, { titulo: 'Vence', clave: 'vence', peso: 2 },
      ],
      filas: r.items.map((x) => ({
        ...x, etiqueta_estado: ETIQUETA_ESTADO_STOCK[x.estado_stock],
        vence: x.proximo_vencimiento ? fechaLegible(x.proximo_vencimiento) : '-',
      })),
      totales: { producto_nombre: `TOTAL (${r.totales.productos} productos, ${r.totales.agotados} agotados, ${r.totales.bajos} bajos)`, valor_inventario: r.totales.valor_inventario },
      orientacion: 'landscape',
    };
  }
  if (tipo === 'cuentas-por-cobrar') {
    const r = await cuentasPorCobrar(q);
    return {
      titulo: 'Cuentas por cobrar', nombre: `reporte-cuentas-por-cobrar-${hoyNegocio()}`,
      filtros: [
        `Antigüedad de la deuda entregada: ${TRAMOS.map((t) => `${ETIQUETA_TRAMO[t]} ${dineroPlano(r.antiguedad[t])}`).join(' | ')}`,
        ...(await lineasFiltros(r.filtros)),
      ],
      columnas: [
        { titulo: 'Tienda', clave: 'cliente_nombre', peso: 4 }, { titulo: 'Ruta', clave: 'ruta_nombre', peso: 2.5 },
        { titulo: 'Pedidos', clave: 'pedidos_con_saldo', peso: 1.2, formato: 'entero' },
        { titulo: 'Por entregar', clave: 'saldo_por_entregar', peso: 2, formato: 'dinero' },
        { titulo: 'Exigible', clave: 'saldo_exigible', peso: 2, formato: 'dinero' },
        { titulo: 'Vencido', clave: 'saldo_vencido', peso: 2, formato: 'dinero' },
        { titulo: 'Días venc.', clave: 'dias_vencido_max', peso: 1.3, formato: 'entero' },
        { titulo: 'Saldo', clave: 'saldo_pendiente', peso: 2, formato: 'dinero' },
      ],
      filas: r.items,
      totales: { cliente_nombre: `TOTAL (${r.resumen.tiendas} tiendas)`, saldo_exigible: r.resumen.total_exigible, saldo_vencido: r.resumen.total_vencido, saldo_pendiente: r.resumen.total_por_cobrar },
      orientacion: 'landscape',
    };
  }
  throw new HttpError(404, 'REPORTE_NO_ENCONTRADO', 'Reporte no encontrado.');
}

function dineroPlano(n) { return `$${Number(n).toFixed(2)}`; }

/** RF-49: PDF del reporte `tipo` con los mismos filtros que el JSON. -> { buffer, nombre } (nombre con .pdf). */
async function pdf(tipo, q, usuario) {
  const espec = await especificacionPdf(tipo, q);
  const buffer = await generarPdf({
    ...espec, negocio: env.negocioNombre, generadoPor: usuario?.nombre ?? '-', generadoEn: fechaHoraNegocio(new Date()),
  });
  return { buffer, nombre: `${espec.nombre}.pdf` };
}

module.exports = {
  TRAMOS, estadoStock, diaDeEntrega, clasificarVencimiento, totalesVentas,
  ventas, masVendidos, stock, cuentasPorCobrar, inicio, especificacionPdf, pdf,
};
