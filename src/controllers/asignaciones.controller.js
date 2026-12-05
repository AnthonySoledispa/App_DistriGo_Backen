'use strict';
const HttpError = require('../utils/HttpError');
const { cuerpoObjeto, idDeRuta } = require('../utils/peticion');
const V = require('../utils/validacionesDespachos');
const servicio = require('../services/asignaciones.service');

async function listar(req, res) {
  const { filtros, errores } = V.filtrosAsignaciones(req.query);
  if (errores.length) throw new HttpError(400, 'VALIDACION', 'Filtros invalidos.', errores);
  res.json({ ok: true, data: await servicio.listarAsignaciones(filtros) });
}

async function obtener(req, res) {
  res.json({ ok: true, data: await servicio.obtenerAsignacion(idDeRuta(req)) });
}

async function crear(req, res) {
  const { datos, errores } = V.validarAsignacion(cuerpoObjeto(req));
  if (errores.length) throw new HttpError(400, 'VALIDACION', 'Datos de asignacion invalidos.', errores);
  res.status(201).json({ ok: true, data: await servicio.crearAsignacion(req.usuario.id, datos) });
}

async function cambiarRepartidor(req, res) {
  const id = idDeRuta(req);
  const { datos, errores } = V.validarCambioRepartidor(cuerpoObjeto(req));
  if (errores.length) throw new HttpError(400, 'VALIDACION', 'Datos de asignacion invalidos.', errores);
  res.json({ ok: true, data: await servicio.cambiarRepartidor(id, datos) });
}

async function eliminar(req, res) {
  res.json({ ok: true, data: await servicio.eliminarAsignacion(idDeRuta(req)) });
}

module.exports = { listar, obtener, crear, cambiarRepartidor, eliminar };
