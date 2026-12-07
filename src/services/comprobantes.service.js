'use strict';
// Archivo del comprobante (plan R2, fase R2-3): firmar la subida, verificar el contenido real antes de vincularlo a un
// pago y firmar la lectura para el administrador. Los bytes nunca pasan por el backend.
//
// Flujo: 1) el cliente pide la subida -> se registra un pendiente y se devuelve una URL PUT firmada (5 min);
// 2) sube el archivo a R2; 3) al confirmar la entrega o registrar el abono envia la llave: verificarParaVincular()
// la comprueba ANTES de la transaccion (dueno, pedido, vigencia, y en R2 el tamano real y la firma de los primeros
// bytes) y vincular() la une al pago DENTRO de la transaccion. Si el contenido no coincide, se borra de R2 y de la BD.
const env = require('../config/env');
const HttpError = require('../utils/HttpError');
const { hoyNegocio } = require('../utils/fechas');
const I = require('../utils/validacionesInventario');
const VA = require('../utils/validacionesComprobanteArchivo');
const A = require('./almacenamiento.service');
const Modelo = require('../models/comprobanteArchivo.model');
const Pedido = require('../models/pedido.model');
const Pago = require('../models/pago.model');

const LEER_BYTES = 8;

const validacion = (errores) => new HttpError(400, 'VALIDACION', 'Datos del comprobante invalidos.', errores);
const errorArchivo = (campo, mensaje) => new HttpError(400, 'VALIDACION', 'Datos de cobro invalidos.', [{ campo, mensaje }]);

const MSJ = Object.freeze({
  ajeno: 'El archivo del comprobante no corresponde a este pedido.',
  vencido: 'El archivo del comprobante venció. Vuelva a adjuntarlo.',
  noSubido: 'El archivo del comprobante no se subió. Vuelva a adjuntarlo.',
  invalido: 'El archivo del comprobante no es una imagen JPG/PNG ni un PDF válido. Vuelva a adjuntarlo.',
});

/** Registra el pendiente y firma la URL de subida. */
async function crearSubida(usuarioId, pedidoId, { tipoMime, tamanoBytes, extension }) {
  const llave = VA.generarLlave(extension);
  const firmada = await A.urlSubida(llave, tipoMime, tamanoBytes); // calculo local, sin red
  await Modelo.crear({ llave, pedido_id: pedidoId, subido_por: usuarioId, tipo_mime: tipoMime, tamano_bytes: tamanoBytes });
  return {
    llave, url_subida: firmada.url, metodo: 'PUT', cabeceras: firmada.cabeceras,
    expira_en: firmada.expira_en, tipo_mime: tipoMime, tamano_bytes: tamanoBytes,
  };
}

/** POST /repartidor/entregas/:id/comprobante: solo SU entrega, despachada y confirmable hoy. */
async function solicitarSubidaRepartidor(repartidorId, pedidoId, cuerpo) {
  A.exigirConfigurado();
  const v = VA.validarSolicitudSubida(cuerpo, env.r2.maxBytes);
  if (v.errores) throw validacion(v.errores);
  const e = await Pedido.buscarEntrega(pedidoId);
  if (!e || e.repartidor_id !== repartidorId) throw new HttpError(404, 'ENTREGA_NO_ENCONTRADA', 'Entrega no encontrada.');
  if (e.estado !== 'despachado' || e.fecha_entrega > hoyNegocio()) {
    throw new HttpError(409, 'COMPROBANTE_NO_PERMITIDO', 'Solo se adjunta un comprobante a una entrega pendiente de confirmar hoy.');
  }
  return crearSubida(repartidorId, pedidoId, v.valor);
}

/** POST /pagos/comprobante (administrador): { pedido_id, tipo_mime, tamano_bytes }; pedido a credito entregado (D3). */
async function solicitarSubidaAdmin(adminId, cuerpo) {
  A.exigirConfigurado();
  const { pedido_id: pedidoCrudo, ...resto } = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? cuerpo : {};
  const errores = [];
  const p = pedidoCrudo === undefined ? { error: 'Es obligatorio.' } : I.validarIdFK(pedidoCrudo, 'El pedido');
  if (p.error) errores.push({ campo: 'pedido_id', mensaje: p.error });
  const v = VA.validarSolicitudSubida(resto, env.r2.maxBytes);
  if (v.errores) errores.push(...v.errores);
  if (errores.length) throw validacion(errores);
  const pedido = await Pedido.buscarPorId(p.valor);
  if (!pedido) throw new HttpError(404, 'PEDIDO_NO_ENCONTRADO', 'Pedido no encontrado.');
  if (pedido.tipo_pago !== 'credito' || pedido.estado !== 'entregado') {
    throw new HttpError(409, 'PEDIDO_NO_ABONABLE', 'Solo se registran abonos a pedidos a crédito ya entregados.');
  }
  return crearSubida(adminId, pedido.id, v.valor);
}

/**
 * Antes de la transaccion: la llave debe ser de `usuarioId` y `pedidoId`, seguir pendiente y vigente, existir en R2 con
 * el tamano registrado y empezar con la firma de su tipo. Si el contenido no coincide, borra el objeto de R2 y el
 * pendiente, y responde 400 en `campo`. Devuelve el id del registro para vincular().
 */
async function verificarParaVincular(usuarioId, pedidoId, llave, campo) {
  A.exigirConfigurado();
  const f = await Modelo.buscarPorLlave(llave);
  if (!f || f.subido_por !== usuarioId || f.pedido_id !== pedidoId) throw errorArchivo(campo, MSJ.ajeno);
  if (f.pago_id !== null) throw new HttpError(409, 'COMPROBANTE_YA_USADO', 'Este archivo de comprobante ya está vinculado a otro pago.');
  if (f.vencido) throw errorArchivo(campo, MSJ.vencido);
  const objeto = await A.existe(llave);
  if (!objeto) throw errorArchivo(campo, MSJ.noSubido);
  let valido = objeto.tamanoBytes > 0 && objeto.tamanoBytes === f.tamano_bytes;
  if (valido) valido = VA.coincideFirma(f.tipo_mime, await A.primerosBytes(llave, LEER_BYTES));
  if (!valido) {
    await A.borrar(llave); // si R2 falla aqui: 503 y el pendiente queda para la limpieza
    await Modelo.borrarPendiente(f.id);
    throw errorArchivo(campo, MSJ.invalido);
  }
  return f.id;
}

/** Dentro de la transaccion del pago: une el archivo verificado al pago. 409 si otro pago lo tomo antes. */
async function vincular(cx, archivoId, pagoId) {
  if ((await Modelo.vincular(archivoId, pagoId, cx)) === 0) {
    throw new HttpError(409, 'COMPROBANTE_YA_USADO', 'Este archivo de comprobante ya está vinculado a otro pago.');
  }
}

/** GET /pagos/:id/comprobante (administrador): URL de lectura de 5 minutos. */
async function lecturaDePago(pagoId) {
  const pago = await Pago.buscarPorId(pagoId);
  if (!pago) throw new HttpError(404, 'PAGO_NO_ENCONTRADO', 'Pago no encontrado.');
  const f = await Modelo.buscarPorPago(pagoId);
  if (!f) throw new HttpError(404, 'COMPROBANTE_NO_ENCONTRADO', 'Este pago no tiene archivo de comprobante.');
  const l = await A.urlLectura(f.llave);
  return { url_lectura: l.url, tipo_mime: f.tipo_mime, expira_en: l.expira_en };
}

module.exports = { solicitarSubidaRepartidor, solicitarSubidaAdmin, verificarParaVincular, vincular, lecturaDePago };
