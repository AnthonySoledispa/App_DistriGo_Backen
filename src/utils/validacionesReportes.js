'use strict';
// Validadores puros del Modulo 7 (reportes, sin acceso a BD). Devuelven { filtros, errores } con errores
// { campo, mensaje }, igual que los modulos anteriores. D7-5: por defecto el mes actual hasta hoy, maximo 366 dias.
const I = require('./validacionesInventario');
const { hoyNegocio, sumarDias, diasEntre } = require('./fechas');

const MAX_RANGO_DIAS = 366;
const AGRUPACIONES = ['tienda', 'producto', 'ruta'];
const CRITERIOS = ['monto', 'cantidad'];
const ESTADOS_STOCK = ['activo', 'inactivo', 'todos'];
const LIMITE_DEFECTO = 10;
// Ecuador (America/Guayaquil) es UTC-5 todo el anio, sin horario de verano: el dia local empieza a las 05:00 UTC.
const DESFASE_UTC_HORAS = 5;

function filtroEnum(valor, campo, lista, errores, destino) {
  if (valor === undefined) return;
  const r = I.validarEnumerado(valor, lista, campo);
  if (r.error) errores.push({ campo, mensaje: r.error }); else destino[campo] = r.valor;
}

/**
 * desde/hasta ISO. Sin ninguno: del dia 1 del mes actual a hoy. Solo desde: hasta hoy. Solo hasta: desde el dia 1 de
 * ese mes. Reglas: desde <= hasta, sin fechas futuras, maximo 366 dias.
 */
function filtrosRango(q, hoy = hoyNegocio()) {
  const errores = []; const f = {};
  I.filtroFecha(q.desde, 'desde', errores, f);
  I.filtroFecha(q.hasta, 'hasta', errores, f);
  if (errores.length) return { filtros: f, errores };
  if (f.hasta === undefined) f.hasta = hoy;
  if (f.desde === undefined) f.desde = `${f.hasta.slice(0, 7)}-01`;
  if (f.hasta > hoy) errores.push({ campo: 'hasta', mensaje: 'La fecha final no puede ser futura.' });
  else if (f.desde > hoy) errores.push({ campo: 'desde', mensaje: 'La fecha inicial no puede ser futura.' });
  else if (f.desde > f.hasta) errores.push({ campo: 'desde', mensaje: 'desde no puede ser posterior a hasta.' });
  else if (diasEntre(f.desde, f.hasta) + 1 > MAX_RANGO_DIAS) {
    errores.push({ campo: 'hasta', mensaje: `El rango no puede superar ${MAX_RANGO_DIAS} dias.` });
  }
  return { filtros: f, errores };
}

/**
 * Limites en UTC del rango [desde, hasta] (dias de Ecuador) para comparar contra entregado_en sin aplicar funciones a la
 * columna: { inicio: 'AAAA-MM-DD HH:MM:SS' (incluido), fin: 'AAAA-MM-DD HH:MM:SS' (excluido) }.
 */
function limitesUtc(desde, hasta) {
  const hora = `${String(DESFASE_UTC_HORAS).padStart(2, '0')}:00:00`;
  return { inicio: `${desde} ${hora}`, fin: `${sumarDias(hasta, 1)} ${hora}` };
}

/** Ventas (RF-45): rango + agrupar (obligatorio) + ruta_id, cliente_id y categoria_id (esta ultima solo por producto). */
function filtrosVentas(q, hoy) {
  const r = filtrosRango(q, hoy);
  const { errores, filtros: f } = r;
  if (q.agrupar === undefined) errores.push({ campo: 'agrupar', mensaje: `Indique agrupar: ${AGRUPACIONES.join(', ')}.` });
  else filtroEnum(q.agrupar, 'agrupar', AGRUPACIONES, errores, f);
  I.filtroId(q.ruta_id, 'ruta_id', errores, f);
  I.filtroId(q.cliente_id, 'cliente_id', errores, f);
  I.filtroId(q.categoria_id, 'categoria_id', errores, f);
  if (f.categoria_id !== undefined && f.agrupar !== undefined && f.agrupar !== 'producto') {
    errores.push({ campo: 'categoria_id', mensaje: 'La categoria solo se puede filtrar al agrupar por producto.' });
  }
  return { filtros: f, errores };
}

/** Mas vendidos (RF-48, D7-6): rango + limite (5 a 50, por defecto 10) + criterio (monto por defecto). */
function filtrosMasVendidos(q, hoy) {
  const r = filtrosRango(q, hoy);
  const { errores, filtros: f } = r;
  I.filtroEntero(q.limite, 'limite', { min: 5, max: 50 }, errores, f);
  filtroEnum(q.criterio, 'criterio', CRITERIOS, errores, f);
  if (f.limite === undefined) f.limite = LIMITE_DEFECTO;
  if (f.criterio === undefined) f.criterio = 'monto';
  return { filtros: f, errores };
}

/** Stock (RF-46): categoria_id, estado (activo por defecto | inactivo | todos), solo_bajo y buscar. */
function filtrosStock(q) {
  const errores = []; const f = {};
  I.filtroId(q.categoria_id, 'categoria_id', errores, f);
  filtroEnum(q.estado, 'estado', ESTADOS_STOCK, errores, f);
  I.filtroBooleano(q.solo_bajo, 'solo_bajo', errores, f);
  I.filtroBuscar(q.buscar, errores, f);
  if (f.estado === undefined) f.estado = 'activo';
  if (f.solo_bajo === undefined) f.solo_bajo = false;
  return { filtros: f, errores };
}

/** Cuentas por cobrar (RF-47): ruta_id y buscar. */
function filtrosCuentasReporte(q) {
  const errores = []; const f = {};
  I.filtroId(q.ruta_id, 'ruta_id', errores, f);
  I.filtroId(q.cliente_id, 'cliente_id', errores, f);
  I.filtroBuscar(q.buscar, errores, f);
  return { filtros: f, errores };
}

module.exports = {
  MAX_RANGO_DIAS, AGRUPACIONES, CRITERIOS, ESTADOS_STOCK, LIMITE_DEFECTO,
  filtrosRango, limitesUtc, filtrosVentas, filtrosMasVendidos, filtrosStock, filtrosCuentasReporte,
};
