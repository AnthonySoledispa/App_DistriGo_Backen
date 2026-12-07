'use strict';
// Plan Firebase (F-3): la app del repartidor registra o borra el token FCM de SU sesion actual.
// El usuario y la sesion salen siempre del token JWT (req.usuario / req.sesion), nunca del cuerpo.
const HttpError = require('../utils/HttpError');
const { conTransaccion } = require('../config/db');
const { esDuplicado } = require('../utils/peticion');
const Dispositivo = require('../models/dispositivo.model');
const { validarToken } = require('./notificaciones.service');

const PLATAFORMAS = ['android'];

function validar(cuerpo) {
  const errores = [];
  const t = validarToken(cuerpo.token);
  if (t.error) errores.push({ campo: 'token', mensaje: t.error });
  const plataforma = cuerpo.plataforma ?? 'android';
  if (!PLATAFORMAS.includes(plataforma)) errores.push({ campo: 'plataforma', mensaje: 'Por ahora solo se admite android.' });
  if (errores.length) throw new HttpError(400, 'VALIDACION', 'Datos del dispositivo invalidos.', errores);
  return { token: t.valor, plataforma };
}

async function registrar(usuarioId, sesionId, cuerpo) {
  const { token, plataforma } = validar(cuerpo);
  const guardar = () => conTransaccion((cx) => Dispositivo.guardar({ usuarioId, sesionId, token, plataforma }, cx));
  try {
    await guardar();
  } catch (err) {
    // Dos registros a la vez del mismo token o la misma sesion: el segundo choca con la llave unica; se reintenta una vez.
    if (!esDuplicado(err)) throw err;
    await guardar();
  }
  return { registrado: true, plataforma };
}

async function borrar(sesionId) {
  return { borrado: (await Dispositivo.borrarDeSesion(sesionId)) > 0 };
}

module.exports = { registrar, borrar };
