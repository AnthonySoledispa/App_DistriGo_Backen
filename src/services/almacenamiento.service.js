'use strict';
// Unico modulo que conoce Cloudflare R2 (plan R2). R2 habla el protocolo S3.
// - Firmar una URL es un calculo local (no llama a internet); solo existe() y borrar() llaman a R2.
// - Las URL firmadas llevan la firma: nunca se escriben en los logs.
// - Si R2 no esta configurado (env.r2.configurado = false), todo responde 503 ALMACENAMIENTO_NO_CONFIGURADO.
const { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const env = require('../config/env');
const HttpError = require('../utils/HttpError');

const SEGUNDOS_URL = 300; // 5 minutos, subida y lectura

let cliente = null;

function configurado() {
  return env.r2.configurado;
}

function exigirConfigurado() {
  if (!env.r2.configurado) {
    throw new HttpError(503, 'ALMACENAMIENTO_NO_CONFIGURADO', 'El archivo del comprobante no está disponible en este servidor.');
  }
}

function obtenerCliente() {
  exigirConfigurado();
  if (!cliente) {
    cliente = new S3Client({
      region: 'auto',
      endpoint: env.r2.endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId: env.r2.accessKeyId, secretAccessKey: env.r2.secretAccessKey },
      maxAttempts: 2,
      // Sin esto el SDK agrega a la URL firmada x-amz-checksum-crc32 calculado sobre un cuerpo VACIO (al firmar no
      // hay archivo) y el almacenamiento rechaza la subida real con 400 BadDigest. Solo checksums cuando se exigen.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }
  return cliente;
}

function noDisponible() {
  return new HttpError(503, 'ALMACENAMIENTO_NO_DISPONIBLE', 'No se pudo contactar el almacenamiento de comprobantes. Intente de nuevo.');
}

const expiraEn = () => new Date(Date.now() + SEGUNDOS_URL * 1000).toISOString();

/**
 * URL firmada para subir con PUT. Se firman Content-Type y Content-Length: R2 rechaza otro tipo u otro tamano.
 * Devuelve { url, expira_en, cabeceras } (cabeceras que el cliente debe enviar tal cual).
 */
async function urlSubida(llave, tipoMime, tamanoBytes) {
  const c = obtenerCliente();
  const orden = new PutObjectCommand({ Bucket: env.r2.bucket, Key: llave, ContentType: tipoMime, ContentLength: tamanoBytes });
  const url = await getSignedUrl(c, orden, {
    expiresIn: SEGUNDOS_URL,
    signableHeaders: new Set(['content-type', 'content-length']),
  });
  return { url, expira_en: expiraEn(), cabeceras: { 'Content-Type': tipoMime } };
}

/** URL firmada de lectura (5 min). El navegador la abre en linea (inline). */
async function urlLectura(llave) {
  const c = obtenerCliente();
  const orden = new GetObjectCommand({ Bucket: env.r2.bucket, Key: llave, ResponseContentDisposition: 'inline' });
  const url = await getSignedUrl(c, orden, { expiresIn: SEGUNDOS_URL });
  return { url, expira_en: expiraEn() };
}

/** { tamanoBytes, tipoMime } si el archivo existe; null si no; 503 si R2 no responde. */
async function existe(llave) {
  const c = obtenerCliente();
  try {
    const r = await c.send(new HeadObjectCommand({ Bucket: env.r2.bucket, Key: llave }));
    return { tamanoBytes: Number(r.ContentLength), tipoMime: r.ContentType ?? null };
  } catch (err) {
    if (err?.$metadata?.httpStatusCode === 404 || err?.name === 'NotFound' || err?.name === 'NoSuchKey') return null;
    throw noDisponible();
  }
}

/**
 * Primeros `n` bytes del archivo (GET con Range, no se descarga entero), para verificar su firma.
 * Buffer (vacio si el archivo esta vacio); null si no existe; 503 si R2 no responde.
 */
async function primerosBytes(llave, n) {
  const c = obtenerCliente();
  try {
    const r = await c.send(new GetObjectCommand({ Bucket: env.r2.bucket, Key: llave, Range: `bytes=0-${n - 1}` }));
    return Buffer.from(await r.Body.transformToByteArray()).subarray(0, n);
  } catch (err) {
    const estado = err?.$metadata?.httpStatusCode;
    if (estado === 404 || err?.name === 'NoSuchKey' || err?.name === 'NotFound') return null;
    if (estado === 416 || err?.name === 'InvalidRange') return Buffer.alloc(0); // archivo vacio
    throw noDisponible();
  }
}

/** Borra el archivo (si no existe, no es error). 503 si R2 no responde. */
async function borrar(llave) {
  const c = obtenerCliente();
  try {
    await c.send(new DeleteObjectCommand({ Bucket: env.r2.bucket, Key: llave }));
  } catch {
    throw noDisponible();
  }
}

module.exports = { SEGUNDOS_URL, configurado, exigirConfigurado, urlSubida, urlLectura, existe, primerosBytes, borrar };
