'use strict';
require('dotenv').config({ quiet: true });

function entero(nombre, defecto, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const crudo = process.env[nombre];
  if (crudo === undefined || crudo === '') return defecto;
  const n = Number(crudo);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Variable de entorno ${nombre} invalida: debe ser un entero entre ${min} y ${max}.`);
  }
  return n;
}

// Convierte "8h", "30m", "45s", "1d" o un numero de segundos a segundos.
function aSegundos(texto) {
  const m = /^(\d+)\s*([smhd]?)$/i.exec(String(texto).trim());
  if (!m) throw new Error('JWT_EXPIRA_EN invalido. Use por ejemplo 8h, 30m o 3600.');
  const factor = { '': 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2].toLowerCase()];
  const total = Number(m[1]) * factor;
  if (total < 60) throw new Error('JWT_EXPIRA_EN debe ser de al menos 60 segundos.');
  return total;
}

const jwtSecret = process.env.JWT_SECRET || '';
if (jwtSecret.length < 32) {
  throw new Error('JWT_SECRET falta o tiene menos de 32 caracteres. Configure el archivo .env (vea .env.example).');
}

function zonaHoraria(nombre, defecto) {
  const zona = process.env[nombre] || defecto;
  try {
    new Intl.DateTimeFormat('es', { timeZone: zona });
  } catch {
    throw new Error(`Variable de entorno ${nombre} invalida: "${zona}" no es una zona horaria IANA valida.`);
  }
  return zona;
}

// Nombre del negocio (se imprime en documentos); vacio -> 'DistriGO'.
function textoConDefecto(valor, defecto) {
  const t = typeof valor === 'string' ? valor.trim() : '';
  return t === '' ? defecto : t;
}

// Cloudflare R2 (archivo del comprobante, plan R2). Las 4 variables juntas o ninguna:
// - ninguna -> la funcion queda apagada (los endpoints de archivo responden 503) y lo demas sigue igual;
// - a medias -> el servidor no arranca y dice cuales faltan (nunca imprime los valores).
// R2_ENDPOINT es opcional: por defecto https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com.
function configR2() {
  const leer = (n) => (typeof process.env[n] === 'string' ? process.env[n].trim() : '');
  const nombres = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'];
  const faltan = nombres.filter((n) => leer(n) === '');
  const maxBytes = entero('R2_COMPROBANTE_MAX_MB', 5, { min: 1, max: 10 }) * 1024 * 1024;
  if (faltan.length === nombres.length) return Object.freeze({ configurado: false, maxBytes });
  if (faltan.length > 0) {
    throw new Error(`Configuracion de R2 incompleta: falta ${faltan.join(', ')}. Complete las 4 variables R2_* o borre todas (vea .env.example).`);
  }
  const cuenta = leer('R2_ACCOUNT_ID');
  if (!/^[0-9a-f]{32}$/i.test(cuenta)) throw new Error('Variable de entorno R2_ACCOUNT_ID invalida: deben ser 32 caracteres hexadecimales.');
  const bucket = leer('R2_BUCKET');
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new Error('Variable de entorno R2_BUCKET invalida: de 3 a 63 caracteres, minusculas, numeros y guiones.');
  }
  let endpoint = leer('R2_ENDPOINT') || `https://${cuenta}.r2.cloudflarestorage.com`;
  try {
    const u = new URL(endpoint);
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error();
    endpoint = u.origin;
  } catch {
    throw new Error('Variable de entorno R2_ENDPOINT invalida: debe ser una URL http(s).');
  }
  return Object.freeze({
    configurado: true, maxBytes, bucket, endpoint,
    accessKeyId: leer('R2_ACCESS_KEY_ID'), secretAccessKey: leer('R2_SECRET_ACCESS_KEY'),
  });
}

// Firebase Cloud Messaging (avisos push al repartidor, plan Firebase). FIREBASE_CREDENCIALES = ruta al JSON de la cuenta de
// servicio, FUERA de los repositorios (p. ej. ../secretos/firebase-admin.json; relativa a la carpeta del backend).
// - vacia -> avisos apagados, sin error (todo lo demas sigue igual);
// - ruta inexistente o JSON invalido -> el servidor no arranca y dice que falta (nunca imprime el contenido).
// NOTIFICACIONES_REGISTRO (solo pruebas): en vez de enviar a Firebase, escribe una linea JSON por aviso en ese archivo
// (FCM no tiene emulador local). Si esta, tiene prioridad sobre FIREBASE_CREDENCIALES.
function configFirebase() {
  const fs = require('node:fs');
  const path = require('node:path');
  const leer = (n) => (typeof process.env[n] === 'string' ? process.env[n].trim() : '');
  const registro = leer('NOTIFICACIONES_REGISTRO');
  if (registro) return Object.freeze({ configurado: true, modo: 'registro', archivo: path.resolve(__dirname, '../..', registro) });
  const ruta = leer('FIREBASE_CREDENCIALES');
  if (!ruta) return Object.freeze({ configurado: false, modo: 'apagado' });
  const absoluta = path.resolve(__dirname, '../..', ruta);
  let datos;
  try {
    datos = JSON.parse(fs.readFileSync(absoluta, 'utf8'));
  } catch (e) {
    const motivo = e && e.code === 'ENOENT' ? 'no existe el archivo' : 'no se pudo leer como JSON';
    throw new Error(`Variable de entorno FIREBASE_CREDENCIALES invalida: ${motivo} (${absoluta}).`);
  }
  const faltan = ['project_id', 'client_email', 'private_key'].filter((k) => typeof datos?.[k] !== 'string' || datos[k].trim() === '');
  if (datos?.type !== 'service_account' || faltan.length) {
    throw new Error('FIREBASE_CREDENCIALES no es una clave de cuenta de servicio de Firebase'
      + (faltan.length ? ` (faltan ${faltan.join(', ')})` : '') + '. Descarguela en Configuracion del proyecto -> Cuentas de servicio.');
  }
  return Object.freeze({
    configurado: true, modo: 'firebase',
    credenciales: Object.freeze({ projectId: datos.project_id, clientEmail: datos.client_email, privateKey: datos.private_key }),
  });
}

module.exports = Object.freeze({
  puerto: entero('PUERTO', 3000, { min: 0, max: 65535 }),
  host: process.env.HOST || '0.0.0.0',
  entorno: process.env.NODE_ENV || 'development',
  db: Object.freeze({
    host: process.env.DB_HOST || '127.0.0.1',
    puerto: entero('DB_PORT', 3306, { max: 65535 }),
    usuario: process.env.DB_USUARIO || 'distrigo_app',
    contrasena: process.env.DB_CONTRASENA || '',
    nombre: process.env.DB_NOMBRE || 'distrigo',
    limiteConexiones: entero('DB_LIMITE_CONEXIONES', 10, { max: 200 }),
  }),
  jwt: Object.freeze({
    secreto: jwtSecret,
    expiraSegundos: aSegundos(process.env.JWT_EXPIRA_EN || '8h'),
  }),
  sesionInactividadMinutos: entero('SESION_INACTIVIDAD_MINUTOS', 30, { max: 1440 }),
  bcryptRounds: entero('BCRYPT_ROUNDS', 10, { min: 4, max: 15 }),
  login: Object.freeze({
    maxIntentos: entero('LOGIN_MAX_INTENTOS', 10, { max: 100000 }),
    ventanaMinutos: entero('LOGIN_VENTANA_MINUTOS', 15, { max: 1440 }),
  }),
  alertaCaducidadDias: entero('ALERTA_CADUCIDAD_DIAS', 15, { min: 1, max: 365 }),
  negocioNombre: textoConDefecto(process.env.NEGOCIO_NOMBRE, 'DistriGO'),
  zonaHorariaNegocio: zonaHoraria('ZONA_HORARIA_NEGOCIO', 'America/Guayaquil'),
  corsOrigenes: (process.env.CORS_ORIGENES || 'http://localhost:5173')
    .split(',').map((o) => o.trim()).filter(Boolean),
  r2: configR2(),
  firebase: configFirebase(),
});
