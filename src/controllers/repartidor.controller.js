'use strict';
const HttpError = require('../utils/HttpError');
const { cuerpoObjeto, idDeRuta } = require('../utils/peticion');
const V = require('../utils/validacionesDespachos');
const servicio = require('../services/despachos.service');
const comprobantes = require('../services/comprobantes.service');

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

// Plan R2: URL firmada para subir la foto del comprobante de SU entrega. No se guarda en cache (lleva la firma).
async function solicitarComprobante(req, res) {
  const id = idDeRuta(req);
  const data = await comprobantes.solicitarSubidaRepartidor(req.usuario.id, id, cuerpoObjeto(req));
  res.set('Cache-Control', 'no-store').status(201).json({ ok: true, data });
}

module.exports = { rutaHoy, obtenerEntrega, confirmar, solicitarComprobante };
