'use strict';
// Validadores puros del Modulo 5 (despachos y rutas, sin acceso a BD). Devuelven { datos, errores } /
// { filtros, errores } con errores { campo, mensaje }, igual que los modulos 2 a 4.
const I = require('./validacionesInventario');
const { validarCampos } = I;
const { validarFechaISO, hoyNegocio, sumarDias, diasEntre } = require('./fechas');
const { validarCobroEntrega } = require('./validacionesCobros');

const DIAS_SEMANA = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
const MAX_DIAS_ADELANTE = 30;
const MAX_RANGO_DIAS = 31;
const esObjeto = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const errorCuerpo = () => ({ datos: {}, errores: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto JSON.' }] });

/** dias_visita: lista de 1 a 7 dias distintos. [] o null -> null. Devuelve los dias ordenados por semana. */
function validarDiasVisita(valor) {
  if (valor === null) return { valor: null };
  if (!Array.isArray(valor)) return { error: 'Los dias de visita deben ser una lista.' };
  if (valor.length === 0) return { valor: null };
  if (valor.length > DIAS_SEMANA.length) return { error: 'Los dias de visita no pueden ser mas de 7.' };
  for (const d of valor) {
    if (typeof d !== 'string' || !DIAS_SEMANA.includes(d)) {
      return { error: `Cada dia de visita debe ser uno de: ${DIAS_SEMANA.join(', ')}.` };
    }
  }
  if (new Set(valor).size !== valor.length) return { error: 'Los dias de visita no pueden repetirse.' };
  return { valor: DIAS_SEMANA.filter((d) => valor.includes(d)) };
}

/** Fecha real entre hoy y hoy + 30 dias (hora del negocio). */
function validarFechaProgramada(valor) {
  const r = validarFechaISO(valor);
  if (r.error) return r;
  const hoy = hoyNegocio();
  if (valor < hoy) return { error: 'La fecha no puede ser anterior a hoy.' };
  if (valor > sumarDias(hoy, MAX_DIAS_ADELANTE)) {
    return { error: `La fecha no puede ser mas de ${MAX_DIAS_ADELANTE} dias posterior a hoy.` };
  }
  return { valor };
}

/** Crear asignacion: ruta_id, repartidor_id y fecha, todos obligatorios. */
function validarAsignacion(cuerpo) {
  if (!esObjeto(cuerpo)) return errorCuerpo();
  return validarCampos(cuerpo, {
    ruta_id: (v) => I.validarIdFK(v, 'La ruta'),
    repartidor_id: (v) => I.validarIdFK(v, 'El repartidor'),
    fecha: validarFechaProgramada,
  }, { requeridos: ['ruta_id', 'repartidor_id', 'fecha'] });
}

/** Cambio de repartidor: solo repartidor_id, obligatorio. */
function validarCambioRepartidor(cuerpo) {
  if (!esObjeto(cuerpo)) return errorCuerpo();
  return validarCampos(cuerpo, {
    repartidor_id: (v) => I.validarIdFK(v, 'El repartidor'),
  }, { requeridos: ['repartidor_id'] });
}

/** Filtros del listado: fecha o desde/hasta (max 31 dias); sin ninguno, fecha = hoy. */
function filtrosAsignaciones(q) {
  const errores = []; const f = {};
  I.filtroFecha(q.fecha, 'fecha', errores, f);
  I.filtroFecha(q.desde, 'desde', errores, f);
  I.filtroFecha(q.hasta, 'hasta', errores, f);
  I.filtroId(q.ruta_id, 'ruta_id', errores, f);
  I.filtroId(q.repartidor_id, 'repartidor_id', errores, f);
  if (q.fecha !== undefined && (q.desde !== undefined || q.hasta !== undefined)) {
    errores.push({ campo: 'fecha', mensaje: 'No se pueden combinar fecha con desde/hasta.' });
  } else if ((q.desde === undefined) !== (q.hasta === undefined)) {
    errores.push({ campo: q.desde === undefined ? 'desde' : 'hasta', mensaje: 'Indique desde y hasta juntos.' });
  } else if (f.desde && f.hasta) {
    if (f.desde > f.hasta) errores.push({ campo: 'desde', mensaje: 'desde no puede ser posterior a hasta.' });
    else if (diasEntre(f.desde, f.hasta) + 1 > MAX_RANGO_DIAS) {
      errores.push({ campo: 'hasta', mensaje: `El rango no puede superar ${MAX_RANGO_DIAS} dias.` });
    }
  }
  if (f.fecha === undefined && q.desde === undefined && q.hasta === undefined) f.fecha = hoyNegocio();
  return { filtros: f, errores };
}

/** Despacho: ruta_id? y fecha_entrega? opcionales. Cuerpo vacio o {} es valido. */
function validarDespacho(cuerpo) {
  if (cuerpo === undefined || cuerpo === null) cuerpo = {};
  if (!esObjeto(cuerpo)) return errorCuerpo();
  return validarCampos(cuerpo, {
    ruta_id: (v) => I.validarIdFK(v, 'La ruta'),
    fecha_entrega: validarFechaProgramada,
  });
}

/**
 * Confirmacion de entrega: observacion? de 0 a 255 caracteres (vacia -> null) y cobro? (M6, RF-44) con
 * { monto, metodo? }. Sin cobro, datos no lleva la clave `cobro` (la app del M5 sigue igual).
 */
function validarConfirmacion(cuerpo) {
  if (cuerpo === undefined || cuerpo === null) cuerpo = {};
  if (!esObjeto(cuerpo)) return errorCuerpo();
  const { cobro, ...resto } = cuerpo;
  const r = validarCampos(resto, {
    observacion: (v) => I.textoOpcional(v, { max: 255, etiqueta: 'La observacion' }),
  });
  if (r.datos.observacion === undefined) r.datos.observacion = null;
  if (cobro !== undefined) {
    const c = validarCobroEntrega(cobro);
    if (c.errores) r.errores.push(...c.errores); else r.datos.cobro = c.valor;
  }
  return r;
}

module.exports = {
  DIAS_SEMANA, validarDiasVisita, validarAsignacion, validarCambioRepartidor,
  filtrosAsignaciones, validarDespacho, validarConfirmacion,
};
