'use strict';
// Modulo 6 (B7): pagos del administrador (RF-40, RF-42, RNF-03). Las validaciones las hace cobros.service
// (validacionesCobros) y responde 400 VALIDACION con el detalle por campo; cobrado_por y anulado_por salen del token.
const { cuerpoObjeto, idDeRuta } = require('../utils/peticion');
const cobros = require('../services/cobros.service');

async function listar(req, res) {
  res.json({ ok: true, data: await cobros.listarPagos(req.query) });
}

async function obtener(req, res) {
  res.json({ ok: true, data: await cobros.obtenerPago(idDeRuta(req)) });
}

async function registrar(req, res) {
  res.status(201).json({ ok: true, data: await cobros.registrarPago(req.usuario.id, cuerpoObjeto(req)) });
}

async function anular(req, res) {
  const id = idDeRuta(req);
  res.json({ ok: true, data: await cobros.anularPago(req.usuario.id, id, cuerpoObjeto(req)) });
}

module.exports = { listar, obtener, registrar, anular };
