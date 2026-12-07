'use strict';
// Archivo del comprobante (plan R2): tipo, tamano y forma de la llave en el bucket. Funciones puras, sin BD ni red.
const crypto = require('node:crypto');
const { hoyNegocio } = require('./fechas');

/** Tipos aceptados y su extension. JPG/PNG desde la app (D-R2: solo fotos); PDF tambien desde el panel. */
const TIPOS = Object.freeze({ 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' });
const REGEX_LLAVE = /^comprobantes\/\d{4}\/(0[1-9]|1[0-2])\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|pdf)$/;
const LLAVE_MAX = 120;

const mb = (bytes) => `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;

/**
 * Cuerpo de la solicitud de subida: { tipo_mime, tamano_bytes }.
 * Devuelve { valor: { tipoMime, tamanoBytes, extension } } o { errores: [{ campo, mensaje }] }.
 */
function validarSolicitudSubida(cuerpo, maxBytes) {
  const errores = [];
  const c = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? cuerpo : {};
  for (const campo of Object.keys(c)) {
    if (campo !== 'tipo_mime' && campo !== 'tamano_bytes') errores.push({ campo, mensaje: 'Campo no permitido.' });
  }
  const tipo = typeof c.tipo_mime === 'string' ? c.tipo_mime.trim().toLowerCase() : c.tipo_mime;
  if (tipo === undefined || tipo === null || tipo === '') {
    errores.push({ campo: 'tipo_mime', mensaje: 'Indique el tipo de archivo.' });
  } else if (typeof tipo !== 'string' || !Object.hasOwn(TIPOS, tipo)) {
    errores.push({ campo: 'tipo_mime', mensaje: 'El comprobante debe ser una imagen JPG o PNG, o un PDF.' });
  }
  const t = c.tamano_bytes;
  if (t === undefined || t === null || t === '') {
    errores.push({ campo: 'tamano_bytes', mensaje: 'Indique el tamaño del archivo.' });
  } else if (typeof t !== 'number' || !Number.isSafeInteger(t) || t < 1) {
    errores.push({ campo: 'tamano_bytes', mensaje: 'El tamaño del archivo debe ser un entero mayor que 0.' });
  } else if (t > maxBytes) {
    errores.push({ campo: 'tamano_bytes', mensaje: `El archivo supera el máximo de ${mb(maxBytes)}.` });
  }
  if (errores.length) return { errores };
  return { valor: { tipoMime: tipo, tamanoBytes: t, extension: TIPOS[tipo] } };
}

/** Llave nueva e imposible de adivinar: comprobantes/AAAA/MM/<uuid v4>.<ext> (mes del negocio). */
function generarLlave(extension, fecha = hoyNegocio()) {
  if (!Object.values(TIPOS).includes(extension)) throw new Error(`Extension no permitida: ${extension}`);
  const [anio, mes] = String(fecha).split('-');
  return `comprobantes/${anio}/${mes}/${crypto.randomUUID()}.${extension}`;
}

/** Llave recibida del cliente (cobro.archivo / archivo). Devuelve { valor } o { error }. Vacio o null -> { valor: null }. */
function validarLlave(valor) {
  if (valor === undefined || valor === null || valor === '') return { valor: null };
  if (typeof valor !== 'string' || valor.length > LLAVE_MAX || !REGEX_LLAVE.test(valor)) {
    return { error: 'El archivo del comprobante no es válido.' };
  }
  return { valor };
}

/** Tipo segun la extension de una llave ya validada. */
function tipoDeLlave(llave) {
  const ext = llave.slice(llave.lastIndexOf('.') + 1);
  return Object.keys(TIPOS).find((k) => TIPOS[k] === ext) ?? null;
}

/**
 * Firma (primeros bytes) del contenido real segun el tipo registrado (verificacion al vincular, R2-3):
 * JPEG FF D8 FF; PNG 89 50 4E 47 0D 0A 1A 0A; PDF 25 50 44 46 ("%PDF"). bytes: Buffer/Uint8Array o null.
 */
const FIRMAS = Object.freeze({
  'image/jpeg': [0xFF, 0xD8, 0xFF],
  'image/png': [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A],
  'application/pdf': [0x25, 0x50, 0x44, 0x46],
});
function coincideFirma(tipoMime, bytes) {
  const firma = FIRMAS[tipoMime];
  if (!firma || !bytes || bytes.length < firma.length) return false;
  return firma.every((b, i) => bytes[i] === b);
}

module.exports = { TIPOS, LLAVE_MAX, FIRMAS, validarSolicitudSubida, generarLlave, validarLlave, tipoDeLlave, coincideFirma };
