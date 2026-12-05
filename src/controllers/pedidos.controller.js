'use strict';
const HttpError = require('../utils/HttpError');
const { cuerpoObjeto, idDeRuta } = require('../utils/peticion');
const V = require('../utils/validacionesPedidos');
const servicio = require('../services/pedidos.service');
const despachos = require('../services/despachos.service');
const notas = require('../services/notaEntrega.service');
const { generarPdf } = require('../utils/pdfNotaEntrega');
const { validarDespacho } = require('../utils/validacionesDespachos');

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

async function despachar(req, res) {
  const id = idDeRuta(req);
  const { datos, errores } = validarDespacho(req.body);
  if (errores.length) throw new HttpError(400, 'VALIDACION', 'Datos de despacho invalidos.', errores);
  res.json({ ok: true, data: await despachos.despacharPedido(req.usuario.id, id, datos) });
}

async function notaEntrega(req, res) {
  const id = idDeRuta(req);
  const datos = await notas.datosNota(id);
  const pdf = await generarPdf(datos); // completo en memoria antes de responder: un error sale como JSON
  res.status(200);
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${datos.nota_numero}.pdf"`,
    'Content-Length': String(pdf.length),
    'Cache-Control': 'no-store',
  });
  res.end(pdf);
}

module.exports = { listar, obtener, crear, cancelar, despachar, notaEntrega };
