'use strict';
const HttpError = require('../utils/HttpError');
const { cuerpoObjeto, idDeRuta } = require('../utils/peticion');
const V = require('../utils/validacionesDespachos');
const servicio = require('../services/despachos.service');

// El repartidor siempre sale del token (req.usuario.id): nunca del cuerpo ni de la URL.
async function rutaHoy(req, res) {
  res.json({ ok: true, data: await servicio.rutaDeHoy(req.usuario.id) });
}

async function obtenerEntrega(req, res) {
  res.json({ ok: true, data: await servicio.entregaDeRepartidor(req.usuario.id, idDeRuta(req)) });
}

async function confirmar(req, res) {
  const id = idDeRuta(req);
  const { datos, errores } = V.validarConfirmacion(cuerpoObjeto(req));
  if (errores.length) throw new HttpError(400, 'VALIDACION', 'Datos de confirmacion invalidos.', errores);
  res.json({ ok: true, data: await servicio.confirmarEntrega(req.usuario.id, id, datos.observacion, datos.cobro) });
}

module.exports = { rutaHoy, obtenerEntrega, confirmar };
