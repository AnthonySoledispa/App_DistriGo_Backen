'use strict';
// Modulo 7: reportes del administrador (RF-45 a RF-50). Los filtros se validan en reportes.service (400 VALIDACION).
const servicio = require('../services/reportes.service');

const json = (fn) => async (req, res) => {
  res.json({ ok: true, data: await fn(req.query) });
};

// RF-49: el PDF se genera completo en memoria antes de responder; un error de filtros sale como JSON 400.
const pdf = (tipo) => async (req, res) => {
  const { buffer, nombre } = await servicio.pdf(tipo, req.query, req.usuario);
  res.status(200);
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${nombre}"`,
    'Content-Length': String(buffer.length),
    'Cache-Control': 'no-store',
  });
  res.end(buffer);
};

module.exports = {
  inicio: async (_req, res) => { res.json({ ok: true, data: await servicio.inicio() }); },
  ventas: json(servicio.ventas),
  masVendidos: json(servicio.masVendidos),
  stock: json(servicio.stock),
  cuentasPorCobrar: json(servicio.cuentasPorCobrar),
  pdfVentas: pdf('ventas'),
  pdfMasVendidos: pdf('mas-vendidos'),
  pdfStock: pdf('stock'),
  pdfCuentasPorCobrar: pdf('cuentas-por-cobrar'),
};
