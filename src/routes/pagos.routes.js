'use strict';
const { Router } = require('express');
const ctrl = require('../controllers/pagos.controller');
const { verificarToken } = require('../middlewares/auth.middleware');
const { permitirRoles } = require('../middlewares/rol.middleware');

// Solo administrador (RNF-01, CA-02). No hay PUT ni DELETE: un pago se anula, nunca se edita ni se borra (RNF-03).
const router = Router();
router.use(verificarToken, permitirRoles('administrador'));

router.get('/', ctrl.listar);
router.post('/comprobante', ctrl.solicitarComprobante); // plan R2 (antes de /:id)
router.get('/:id/comprobante', ctrl.verComprobante);
router.get('/:id', ctrl.obtener);
router.post('/', ctrl.registrar);
router.patch('/:id/anular', ctrl.anular);

module.exports = router;
