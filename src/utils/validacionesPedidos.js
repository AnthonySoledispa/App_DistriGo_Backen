'use strict';
// Validadores puros del Modulo 4 (pedidos, sin acceso a BD). Devuelven { datos, errores } / { filtros, errores }
// con errores { campo, mensaje }, igual que los modulos 2 y 3.
const I = require('./validacionesInventario');
const { validarCampos } = I;

const TIPOS_PAGO = ['contado', 'credito'];
const ESTADOS_PEDIDO = ['pendiente', 'despachado', 'entregado', 'cancelado'];
const MAX_LINEAS = 50;
const MOTIVO_MIN = 3;
const MOTIVO_MAX = 255;
const CAMPOS_LINEA = ['producto_id', 'cantidad'];
const esObjeto = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Valida las lineas. Devuelve { valor } o { errores } (campos con formato lineas[i].campo). */
function validarLineas(lineas) {
  if (!Array.isArray(lineas)) return { errores: [{ campo: 'lineas', mensaje: 'Las lineas deben ser una lista.' }] };
  if (lineas.length < 1 || lineas.length > MAX_LINEAS) {
    return { errores: [{ campo: 'lineas', mensaje: `El pedido debe tener entre 1 y ${MAX_LINEAS} lineas.` }] };
  }
  const errores = [];
  const valor = [];
  const vistos = new Set();
  lineas.forEach((linea, i) => {
    if (!esObjeto(linea)) {
      errores.push({ campo: `lineas[${i}]`, mensaje: 'La linea debe ser un objeto.' });
      return;
    }
    let ok = true;
    for (const campo of Object.keys(linea)) {
      if (!CAMPOS_LINEA.includes(campo)) {
        errores.push({ campo: `lineas[${i}].${campo}`, mensaje: 'Campo no permitido.' });
        ok = false;
      }
    }
    const prod = linea.producto_id === undefined
      ? { error: 'Es obligatorio.' } : I.validarIdFK(linea.producto_id, 'El producto');
    if (prod.error) { errores.push({ campo: `lineas[${i}].producto_id`, mensaje: prod.error }); ok = false; }
    const cant = linea.cantidad === undefined
      ? { error: 'Es obligatorio.' } : I.validarCantidad(linea.cantidad);
    if (cant.error) { errores.push({ campo: `lineas[${i}].cantidad`, mensaje: cant.error }); ok = false; }
    if (!prod.error) {
      if (vistos.has(prod.valor)) {
        errores.push({ campo: `lineas[${i}].producto_id`, mensaje: 'Producto repetido en el pedido' });
        ok = false;
      }
      vistos.add(prod.valor);
    }
    if (ok) valor.push({ producto_id: prod.valor, cantidad: cant.valor });
  });
  return errores.length ? { errores } : { valor };
}

/** Crear pedido: cliente_id, tipo_pago, lineas y observacion opcional. */
function validarCrearPedido(cuerpo) {
  if (!esObjeto(cuerpo)) return { datos: {}, errores: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto JSON.' }] };
  // lineas se valida aparte para informar los campos como lineas[i].campo
  const { lineas, ...resto } = cuerpo;
  const { datos, errores } = validarCampos(resto, {
    cliente_id: (v) => I.validarIdFK(v, 'El cliente'),
    tipo_pago: (v) => I.validarEnumerado(v, TIPOS_PAGO, 'El tipo de pago'),
    observacion: (v) => I.textoOpcional(v, { max: 255, etiqueta: 'La observacion' }),
  }, { requeridos: ['cliente_id', 'tipo_pago'] });
  if (lineas === undefined) errores.push({ campo: 'lineas', mensaje: 'Es obligatorio.' });
  else {
    const l = validarLineas(lineas);
    if (l.errores) errores.push(...l.errores); else datos.lineas = l.valor;
  }
  if (datos.observacion === undefined) datos.observacion = null;
  return { datos, errores };
}

/** Cancelacion: solo `motivo`, obligatorio, de 3 a 255 caracteres tras recortar (D9). */
function validarCancelacion(cuerpo) {
  if (!esObjeto(cuerpo)) return { datos: {}, errores: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto JSON.' }] };
  const errores = [];
  for (const campo of Object.keys(cuerpo)) {
    if (campo !== 'motivo') errores.push({ campo, mensaje: 'Campo no permitido.' });
  }
  const v = cuerpo.motivo;
  const t = typeof v === 'string' ? v.trim() : '';
  if (v !== undefined && v !== null && typeof v !== 'string') {
    errores.push({ campo: 'motivo', mensaje: 'El motivo debe ser texto.' });
  } else if (t === '') {
    errores.push({ campo: 'motivo', mensaje: 'Indique el motivo de la cancelación.' });
  } else if (t.length < MOTIVO_MIN) {
    errores.push({ campo: 'motivo', mensaje: `El motivo debe tener al menos ${MOTIVO_MIN} caracteres.` });
  } else if (t.length > MOTIVO_MAX) {
    errores.push({ campo: 'motivo', mensaje: `El motivo no puede superar ${MOTIVO_MAX} caracteres.` });
  }
  return { datos: errores.length ? {} : { motivo: t }, errores };
}

/** Filtros del listado (query string). pagina por defecto 1, limite por defecto 20. */
function filtrosPedidos(q) {
  const errores = []; const f = {};
  if (q.estado !== undefined) {
    const r = I.validarEnumerado(q.estado, ESTADOS_PEDIDO, 'estado');
    if (r.error) errores.push({ campo: 'estado', mensaje: r.error }); else f.estado = r.valor;
  }
  if (q.tipo_pago !== undefined) {
    const r = I.validarEnumerado(q.tipo_pago, TIPOS_PAGO, 'tipo_pago');
    if (r.error) errores.push({ campo: 'tipo_pago', mensaje: r.error }); else f.tipo_pago = r.valor;
  }
  I.filtroId(q.cliente_id, 'cliente_id', errores, f);
  I.filtroFecha(q.desde, 'desde', errores, f);
  I.filtroFecha(q.hasta, 'hasta', errores, f);
  if (f.desde && f.hasta && f.desde > f.hasta) errores.push({ campo: 'desde', mensaje: 'desde no puede ser posterior a hasta.' });
  I.filtroEntero(q.pagina, 'pagina', { min: 1, max: 1000000 }, errores, f);
  I.filtroEntero(q.limite, 'limite', { min: 1, max: 100 }, errores, f);
  if (f.pagina === undefined) f.pagina = 1;
  if (f.limite === undefined) f.limite = 20;
  return { filtros: f, errores };
}

module.exports = { TIPOS_PAGO, ESTADOS_PEDIDO, MAX_LINEAS, validarCrearPedido, validarCancelacion, filtrosPedidos };
