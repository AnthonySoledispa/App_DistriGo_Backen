'use strict';
// Modulo 6 (B7): cuentas por cobrar del administrador (RF-41, RF-43). Filtros validados en cobros.service.
const { idDeRuta } = require('../utils/peticion');
const cobros = require('../services/cobros.service');

async function listar(req, res) {
  res.json({ ok: true, data: await cobros.cuentasPorCobrar(req.query) });
}

async function obtener(req, res) {
  res.json({ ok: true, data: await cobros.cuentaDeTienda(idDeRuta(req)) });
}

module.exports = { listar, obtener };
