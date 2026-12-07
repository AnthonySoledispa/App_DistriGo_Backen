'use strict';
const { Router } = require('express');
const ctrl = require('../controllers/reportes.controller');
const { verificarToken } = require('../middlewares/auth.middleware');
const { permitirRoles } = require('../middlewares/rol.middleware');

// Solo administrador (RNF-01, RNF-02): el repartidor no ve reportes.
const router = Router();
router.use(verificarToken, permitirRoles('administrador'));

router.get('/inicio', ctrl.inicio);
router.get('/ventas', ctrl.ventas);
router.get('/ventas/pdf', ctrl.pdfVentas);
router.get('/mas-vendidos', ctrl.masVendidos);
router.get('/mas-vendidos/pdf', ctrl.pdfMasVendidos);
router.get('/stock', ctrl.stock);
router.get('/stock/pdf', ctrl.pdfStock);
router.get('/cuentas-por-cobrar', ctrl.cuentasPorCobrar);
router.get('/cuentas-por-cobrar/pdf', ctrl.pdfCuentasPorCobrar);

module.exports = router;
