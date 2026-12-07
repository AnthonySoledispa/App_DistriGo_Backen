'use strict';
// Validadores puros del Modulo 6 (ventas y cobros, sin acceso a BD). Devuelven { datos, errores } /
// { filtros, errores } con errores { campo, mensaje }, igual que los modulos 2 a 5.
// Lo que depende de la BD (saldo del pedido, fecha del pedido, estado) lo valida cobros.service.
const I = require('./validacionesInventario');
const { validarCampos } = I;
const { MAX_TOTAL } = require('./montos');
const { validarFechaISO, hoyNegocio, diasEntre } = require('./fechas');
const { aCentavos } = require('./credito');
const { validarLlave } = require('./validacionesComprobanteArchivo');

const METODOS = ['efectivo', 'transferencia'];
const TIPOS = ['contado', 'abono'];
const ESTADOS_PAGO = ['valido', 'anulado'];
const ORDENES_CUENTAS = ['saldo', 'antiguedad', 'nombre'];
const MOTIVO_MIN = 3;
const MOTIVO_MAX = 255;
const MAX_RANGO_DIAS = 366;
const COMPROBANTE_MIN = 3;
const COMPROBANTE_MAX = 60;
const REGEX_COMPROBANTE = /^[A-Za-z0-9 _.\/#-]+$/;
const MSJ_COMPROBANTE_FALTA = 'Indique el número de comprobante de la transferencia.';

const esObjeto = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const errorCuerpo = () => ({ datos: {}, errores: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto JSON.' }] });
// Se compara en centavos enteros: 1.005 * 100 = 100.49999... no es entero y se rechaza.
const dosDecimales = (n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

/** Monto en USD: number JSON finito, > 0, con 2 decimales como maximo y <= MAX_TOTAL (D6). */
function validarMonto(valor) {
  if (typeof valor !== 'number' || !Number.isFinite(valor)) return { error: 'El monto debe ser un número.' };
  if (valor <= 0) return { error: 'El monto debe ser mayor que 0.' };
  if (!dosDecimales(valor)) return { error: 'El monto admite como máximo 2 decimales.' };
  if (valor > MAX_TOTAL) return { error: `El monto no puede superar ${MAX_TOTAL}.` };
  return { valor: Math.round(valor * 100) / 100 };
}

/** Fecha del pago: real y no futura. El limite inferior (fecha del pedido) lo pone el servicio (D8). */
function validarFechaPago(valor) {
  const r = validarFechaISO(valor);
  if (r.error) return r;
  if (valor > hoyNegocio()) return { error: 'La fecha del pago no puede ser futura.' };
  return r;
}

const validarMetodo = (v) => I.validarEnumerado(v, METODOS, 'El método de pago');
const validarObservacion = (v) => I.textoOpcional(v, { max: 255, etiqueta: 'La observación' });

/** Comprobante (D7): texto opcional recortado; vacio o null -> null; de 3 a 60 caracteres; letras, numeros, espacio y - _ / . # */
function validarComprobante(valor) {
  if (valor === null || valor === undefined) return { valor: null };
  if (typeof valor !== 'string') return { error: 'El comprobante debe ser texto.' };
  const t = valor.trim();
  if (t === '') return { valor: null };
  if (t.length < COMPROBANTE_MIN || t.length > COMPROBANTE_MAX) {
    return { error: `El comprobante debe tener entre ${COMPROBANTE_MIN} y ${COMPROBANTE_MAX} caracteres.` };
  }
  if (!REGEX_COMPROBANTE.test(t)) return { error: 'El comprobante solo admite letras, números, espacios y - _ / . #' };
  return { valor: t };
}

/** Archivo del comprobante (plan R2, D-R1: opcional): solo con transferencia. Agrega el error en `campo`. */
function exigirArchivoConTransferencia(datos, errores, campo) {
  if (datos.archivo && datos.metodo !== 'transferencia' && !errores.some((e) => e.campo === campo)) {
    errores.push({ campo, mensaje: 'El archivo del comprobante solo se adjunta a pagos por transferencia.' });
  }
}

/** Con transferencia el comprobante es obligatorio; con efectivo es opcional. Agrega el error en `campo`. */
function exigirComprobante(datos, errores, campo) {
  const yaFallo = errores.some((e) => e.campo === campo);
  if (datos.metodo === 'transferencia' && !datos.comprobante && !yaFallo) {
    errores.push({ campo, mensaje: MSJ_COMPROBANTE_FALTA });
  }
}

/**
 * Abono del administrador (POST /pagos): pedido_id y monto obligatorios; fecha_pago, metodo y observacion
 * opcionales. tipo, cobrado_por y estado no se aceptan: los decide el servidor (D9, RNF-03).
 */
function validarRegistroPago(cuerpo) {
  if (!esObjeto(cuerpo)) return errorCuerpo();
  const r = validarCampos(cuerpo, {
    pedido_id: (v) => I.validarIdFK(v, 'El pedido'),
    monto: validarMonto,
    fecha_pago: validarFechaPago,
    metodo: validarMetodo,
    comprobante: validarComprobante,
    observacion: validarObservacion,
    archivo: validarLlave,
  }, { requeridos: ['pedido_id', 'monto'] });
  exigirComprobante(r.datos, r.errores, 'comprobante');
  exigirArchivoConTransferencia(r.datos, r.errores, 'archivo');
  if (r.datos.archivo === null) delete r.datos.archivo; // vacio = sin archivo
  if (r.errores.length === 0) {
    if (r.datos.fecha_pago === undefined) r.datos.fecha_pago = hoyNegocio();
    if (r.datos.metodo === undefined) r.datos.metodo = 'efectivo';
    if (r.datos.comprobante === undefined) r.datos.comprobante = null;
    if (r.datos.observacion === undefined) r.datos.observacion = null;
  }
  return r;
}

/** Anulacion: solo `motivo`, obligatorio, de 3 a 255 caracteres tras recortar (D5). Igual que la cancelacion del M4. */
function validarAnulacion(cuerpo) {
  if (!esObjeto(cuerpo)) return errorCuerpo();
  const errores = [];
  for (const campo of Object.keys(cuerpo)) {
    if (campo !== 'motivo') errores.push({ campo, mensaje: 'Campo no permitido.' });
  }
  const v = cuerpo.motivo;
  const t = typeof v === 'string' ? v.trim() : '';
  if (v !== undefined && v !== null && typeof v !== 'string') {
    errores.push({ campo: 'motivo', mensaje: 'El motivo debe ser texto.' });
  } else if (t === '') {
    errores.push({ campo: 'motivo', mensaje: 'Indique el motivo de la anulación.' });
  } else if (t.length < MOTIVO_MIN) {
    errores.push({ campo: 'motivo', mensaje: `El motivo debe tener al menos ${MOTIVO_MIN} caracteres.` });
  } else if (t.length > MOTIVO_MAX) {
    errores.push({ campo: 'motivo', mensaje: `El motivo no puede superar ${MOTIVO_MAX} caracteres.` });
  }
  return { datos: errores.length ? {} : { motivo: t }, errores };
}

/**
 * Cobro que envia el repartidor al confirmar la entrega: objeto con `monto`, `metodo?` y `comprobante?`
 * (obligatorio con transferencia). Los errores se nombran cobro.monto, cobro.metodo y cobro.comprobante.
 * Devuelve { valor } o { errores }.
 */
function validarCobroEntrega(cobro) {
  if (!esObjeto(cobro)) return { errores: [{ campo: 'cobro', mensaje: 'El cobro debe ser un objeto con monto y metodo.' }] };
  const r = validarCampos(cobro, {
    monto: validarMonto, metodo: validarMetodo, comprobante: validarComprobante, archivo: validarLlave,
  }, { requeridos: ['monto'] });
  exigirComprobante(r.datos, r.errores, 'comprobante');
  exigirArchivoConTransferencia({ ...r.datos, metodo: r.datos.metodo ?? 'efectivo' }, r.errores, 'archivo');
  if (r.errores.length) return { errores: r.errores.map((e) => ({ campo: `cobro.${e.campo}`, mensaje: e.mensaje })) };
  const valor = { monto: r.datos.monto, metodo: r.datos.metodo ?? 'efectivo', comprobante: r.datos.comprobante ?? null };
  if (r.datos.archivo) valor.archivo = r.datos.archivo; // plan R2: solo si se envio
  return { valor };
}

const dinero = (n) => `$${(aCentavos(n) / 100).toFixed(2)}`;

/**
 * Regla del cobro de un pedido AL CONTADO al confirmar la entrega (D2). Pura.
 * - Con cobro: el monto debe ser exactamente el total (en centavos) -> error en cobro.monto.
 * - Sin cobro: error en cobro (siempre; la transicion COBRO_CONTADO_OBLIGATORIO se retiro en F8).
 * Devuelve { valor: { monto, metodo, comprobante, observacion } } o { error: { campo, mensaje } }.
 */
function resolverCobroContado(total, cobro) {
  if (cobro) {
    if (aCentavos(cobro.monto) !== aCentavos(total)) {
      return { error: { campo: 'cobro.monto', mensaje: `En un pedido al contado se cobra el total: ${dinero(total)}.` } };
    }
    return { valor: { monto: aCentavos(total) / 100, metodo: cobro.metodo, comprobante: cobro.comprobante ?? null, observacion: null } };
  }
  return { error: { campo: 'cobro', mensaje: `Indique el cobro de este pedido al contado: ${dinero(total)}.` } };
}

function filtroEnum(valor, campo, lista, errores, destino) {
  if (valor === undefined) return;
  const r = I.validarEnumerado(valor, lista, campo);
  if (r.error) errores.push({ campo, mensaje: r.error }); else destino[campo] = r.valor;
}

/** Filtros de GET /pagos: rango de fechas (<= 366 dias), tienda, pedido, cobrador, tipo, metodo, estado y paginacion. */
function filtrosPagos(q) {
  const errores = []; const f = {};
  I.filtroFecha(q.desde, 'desde', errores, f);
  I.filtroFecha(q.hasta, 'hasta', errores, f);
  if (f.desde && f.hasta) {
    if (f.desde > f.hasta) errores.push({ campo: 'desde', mensaje: 'desde no puede ser posterior a hasta.' });
    else if (diasEntre(f.desde, f.hasta) + 1 > MAX_RANGO_DIAS) {
      errores.push({ campo: 'hasta', mensaje: `El rango no puede superar ${MAX_RANGO_DIAS} dias.` });
    }
  }
  I.filtroId(q.cliente_id, 'cliente_id', errores, f);
  I.filtroId(q.pedido_id, 'pedido_id', errores, f);
  I.filtroId(q.cobrado_por, 'cobrado_por', errores, f);
  filtroEnum(q.tipo, 'tipo', TIPOS, errores, f);
  filtroEnum(q.metodo, 'metodo', METODOS, errores, f);
  filtroEnum(q.estado, 'estado', ESTADOS_PAGO, errores, f);
  I.filtroEntero(q.pagina, 'pagina', { min: 1, max: 1000000 }, errores, f);
  I.filtroEntero(q.limite, 'limite', { min: 1, max: 100 }, errores, f);
  if (f.pagina === undefined) f.pagina = 1;
  if (f.limite === undefined) f.limite = 20;
  return { filtros: f, errores };
}

/** Filtros de GET /cuentas-por-cobrar: buscar, ruta, estado de la tienda, incluir_sin_saldo (false) y orden (saldo). */
function filtrosCuentas(q) {
  const errores = []; const f = {};
  I.filtroBuscar(q.buscar, errores, f);
  I.filtroId(q.ruta_id, 'ruta_id', errores, f);
  I.filtroEstado(q.estado, errores, f);
  I.filtroBooleano(q.incluir_sin_saldo, 'incluir_sin_saldo', errores, f);
  filtroEnum(q.orden, 'orden', ORDENES_CUENTAS, errores, f);
  if (f.incluir_sin_saldo === undefined) f.incluir_sin_saldo = false;
  if (f.orden === undefined) f.orden = 'saldo';
  return { filtros: f, errores };
}

module.exports = {
  METODOS, TIPOS, ESTADOS_PAGO, ORDENES_CUENTAS,
  validarMonto, validarFechaPago, validarComprobante, validarRegistroPago, validarAnulacion, validarCobroEntrega,
  resolverCobroContado,
  filtrosPagos, filtrosCuentas,
};
