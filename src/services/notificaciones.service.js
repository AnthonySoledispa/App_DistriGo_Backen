'use strict';
// Plan Firebase (fase F-1): avisos push al repartidor con Firebase Cloud Messaging.
// - Se llama DESPUES del commit (fase F-3): nunca lanza hacia afuera; un fallo de envio solo se registra en el log.
// - Nunca lleva montos, saldo, limite ni credito de la tienda (D4): solo numero de pedido, tienda, ruta y fecha.
// - Solo fechas de hoy en adelante (D-F1). Los avisos del mismo dia comparten etiqueta: Android muestra el ultimo (D-F3).
// - Modo 'registro' (NOTIFICACIONES_REGISTRO, solo pruebas): escribe una linea JSON por aviso en vez de enviarlo.
//   En ese modo, un token que empieza con 'token-invalido' se reporta como rechazado y uno con 'falla-envio' hace fallar
//   el envio completo, para probar la limpieza y que el error no se propague.
// - El log nunca muestra tokens completos: solo sus ultimos 6 caracteres.
const fs = require('node:fs');
const env = require('../config/env');
const { hoyNegocio } = require('../utils/fechas');

const TOKEN_MAX = 512;
const TOKEN_REGEX = /^[A-Za-z0-9_:.\-]+$/;
// Codigos de FCM que significan "este token ya no sirve": el dispositivo se borra.
const CODIGOS_TOKEN_MUERTO = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);
const TIPOS = Object.freeze({ despacho: 'pedido_despachado', asignada: 'ruta_asignada', retirada: 'ruta_retirada' });

const fechaCorta = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const cuando = (fecha, hoy) => (fecha === hoy ? 'hoy' : `el ${fechaCorta(fecha)}`);
const cola = (token) => `…${String(token).slice(-6)}`;

/** Token recibido de la app. Devuelve { valor } o { error }. */
function validarToken(token) {
  if (typeof token !== 'string' || token.trim() === '') return { error: 'Indique el token del dispositivo.' };
  const t = token.trim();
  if (t.length > TOKEN_MAX) return { error: `El token no puede superar ${TOKEN_MAX} caracteres.` };
  if (!TOKEN_REGEX.test(t)) return { error: 'El token del dispositivo no es valido.' };
  return { valor: t };
}

// ---- Mensajes (funciones puras; `hoy` inyectable para las pruebas) ----

function mensajeDespacho({ pedidoId, pedidoNumero, tiendaNombre, rutaNombre, fecha }, hoy = hoyNegocio()) {
  return {
    titulo: fecha === hoy ? 'Nuevo pedido para hoy' : `Nuevo pedido para el ${fechaCorta(fecha)}`,
    cuerpo: [pedidoNumero, tiendaNombre, rutaNombre && `Ruta ${rutaNombre}`].filter(Boolean).join(' · '),
    datos: { tipo: TIPOS.despacho, fecha, ...(pedidoId ? { pedido_id: pedidoId } : {}) },
    etiqueta: `ruta-${fecha}`,
  };
}

function mensajeRutaAsignada({ rutaNombre, fecha, pendientes = 0 }, hoy = hoyNegocio()) {
  const extra = pendientes > 0 ? ` · ${pendientes} ${pendientes === 1 ? 'entrega pendiente' : 'entregas pendientes'}` : '';
  return {
    titulo: 'Ruta asignada',
    cuerpo: `Ruta ${rutaNombre} para ${cuando(fecha, hoy)}${extra}`,
    datos: { tipo: TIPOS.asignada, fecha },
    etiqueta: `ruta-${fecha}`,
  };
}

function mensajeRutaReasignada({ rutaNombre, fecha }, hoy = hoyNegocio()) {
  const de = fecha === hoy ? 'de hoy' : `del ${fechaCorta(fecha)}`;
  return { titulo: 'Ruta reasignada', cuerpo: `La ruta ${rutaNombre} ${de} pasó a otro repartidor.`, datos: { tipo: TIPOS.retirada, fecha }, etiqueta: `ruta-${fecha}` };
}

function mensajeRutaRetirada({ rutaNombre, fecha }, hoy = hoyNegocio()) {
  const de = fecha === hoy ? 'de hoy' : `del ${fechaCorta(fecha)}`;
  return { titulo: 'Ruta retirada', cuerpo: `Se quitó la ruta ${rutaNombre} ${de}.`, datos: { tipo: TIPOS.retirada, fecha }, etiqueta: `ruta-${fecha}` };
}

/** Solo hoy en adelante (D-F1). */
const esVigente = (fecha, hoy = hoyNegocio()) => typeof fecha === 'string' && fecha >= hoy;

// ---- Envio ----

let mensajeria = null;
function obtenerMensajeria() {
  if (!mensajeria) {
    const { initializeApp, cert, getApps } = require('firebase-admin/app');
    const { getMessaging } = require('firebase-admin/messaging');
    const app = getApps().find((a) => a.name === 'distrigo')
      // cert() recibe una COPIA: firebase-admin le agrega campos (project_id) y env.firebase.credenciales esta congelado.
      ?? initializeApp({ credential: cert({ ...env.firebase.credenciales }), projectId: env.firebase.credenciales.projectId }, 'distrigo');
    mensajeria = getMessaging(app);
  }
  return mensajeria;
}

function aMulticast(tokens, m) {
  return {
    tokens,
    notification: { title: m.titulo, body: m.cuerpo },
    data: Object.fromEntries(Object.entries(m.datos).map(([k, v]) => [k, String(v)])),
    android: { priority: 'high', notification: { tag: m.etiqueta } },
  };
}

function enviarRegistro(tokens, m) {
  if (tokens.some((t) => t.startsWith('falla-envio'))) throw Object.assign(new Error('falla simulada'), { code: 'registro/falla-simulada' });
  fs.appendFileSync(env.firebase.archivo, `${JSON.stringify({ en: new Date().toISOString(), tokens, ...m })}\n`, 'utf8');
  return tokens.map((t) => (t.startsWith('token-invalido')
    ? { success: false, error: { code: 'messaging/registration-token-not-registered' } }
    : { success: true }));
}

/**
 * Envia `mensaje` a `tokens`. Nunca lanza. Devuelve { enviados, rechazados: [tokens muertos para borrar], error? }.
 * Sin Firebase configurado o sin tokens: { enviados: 0, rechazados: [] }.
 */
async function enviarATokens(tokens, mensaje) {
  const lista = [...new Set((tokens || []).filter((t) => typeof t === 'string' && t))];
  if (!env.firebase.configurado || lista.length === 0) return { enviados: 0, rechazados: [] };
  try {
    const respuestas = env.firebase.modo === 'registro'
      ? enviarRegistro(lista, mensaje)
      : (await obtenerMensajeria().sendEachForMulticast(aMulticast(lista, mensaje))).responses;
    const rechazados = [];
    let enviados = 0;
    respuestas.forEach((r, i) => {
      if (r.success) { enviados += 1; return; }
      const codigo = r.error?.code || 'desconocido';
      if (CODIGOS_TOKEN_MUERTO.has(codigo)) rechazados.push(lista[i]);
      else console.warn(`[notificaciones] FCM rechazo ${cola(lista[i])}: ${codigo}`);
    });
    return { enviados, rechazados };
  } catch (e) {
    console.warn(`[notificaciones] no se pudo enviar "${mensaje?.titulo}" a ${lista.length} dispositivo(s): ${e?.code || e?.message || e}`);
    return { enviados: 0, rechazados: [], error: e?.code || 'ERROR_ENVIO' };
  }
}

const configurado = () => env.firebase.configurado;

/**
 * Envia `mensaje` a las sesiones vigentes del usuario y borra los tokens que FCM rechaza. Nunca lanza.
 * Devuelve { enviados, rechazados, error? } (sin Firebase configurado no consulta la BD).
 */
async function avisarUsuario(usuarioId, mensaje) {
  if (!configurado()) return { enviados: 0, rechazados: [] };
  try {
    // Carga perezosa: las pruebas unitarias de este archivo no abren la BD.
    const Dispositivo = require('../models/dispositivo.model');
    const r = await enviarATokens(await Dispositivo.tokensVigentes(usuarioId), mensaje);
    if (r.rechazados.length) await Dispositivo.borrarTokens(r.rechazados);
    return r;
  } catch (e) {
    console.warn(`[notificaciones] no se pudo avisar al usuario ${usuarioId}: ${e?.code || e?.message || e}`);
    return { enviados: 0, rechazados: [], error: e?.code || 'ERROR_AVISO' };
  }
}

/**
 * Para los servicios, DESPUES del commit: programa los avisos sin esperarlos, asi la respuesta HTTP no depende de FCM.
 * `avisos` = [{ usuarioId, mensaje }]. Solo fechas de hoy en adelante (D-F1); si Firebase esta apagado no hace nada.
 */
function avisarDespues(avisos, fecha) {
  if (!configurado() || !esVigente(fecha)) return;
  const lista = avisos.filter((a) => a && a.usuarioId && a.mensaje);
  if (!lista.length) return;
  setImmediate(() => {
    Promise.all(lista.map((a) => avisarUsuario(a.usuarioId, a.mensaje))).catch(() => {});
  });
}

module.exports = {
  TOKEN_MAX, TIPOS, configurado, validarToken, esVigente,
  mensajeDespacho, mensajeRutaAsignada, mensajeRutaReasignada, mensajeRutaRetirada,
  enviarATokens, avisarUsuario, avisarDespues,
  aMulticast, // exportado para las pruebas (forma del mensaje que va a FCM)
};
