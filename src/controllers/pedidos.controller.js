'use strict';
const HttpError = require('../utils/HttpError');
const { cuerpoObjeto, idDeRuta } = require('../utils/peticion');
const V = require('../utils/validacionesPedidos');
const servicio = require('../services/pedidos.service');

async function listar(req, res) {
  const { filtros, errores } = V.filtrosPedidos(req.query);
  if (errores.length) throw new HttpError(400, 'VALIDACION', 'Filtros invalidos.', errores);
  res.json({ ok: true, data: await servicio.listarPedidos(filtros) });
}

async function obtener(req, res) {
  res.json({ ok: true, data: await servicio.obtenerDetalle(idDeRuta(req)) });
}

async function crear(req, res) {
  const { datos, errores } = V.validarCrearPedido(cuerpoObjeto(req));
  if (errores.length) throw new HttpError(400, 'VALIDACION', 'Datos de pedido invalidos.', errores);
  res.status(201).json({ ok: true, data: await servicio.crearPedido(req.usuario.id, datos) });
}

async function cancelar(req, res) {
  const id = idDeRuta(req);
  const { datos, errores } = V.validarCancelacion(cuerpoObjeto(req));
  if (errores.length) throw new HttpError(400, 'VALIDACION', 'Datos de cancelacion invalidos.', errores);
  res.json({ ok: true, data: await servicio.cancelarPedido(req.usuario.id, id, datos.motivo) });
}

module.exports = { listar, obtener, crear, cancelar };
