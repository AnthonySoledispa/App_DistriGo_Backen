'use strict';
const { Router } = require('express');
const ctrl = require('../controllers/pedidos.controller');
const { verificarToken } = require('../middlewares/auth.middleware');
const { permitirRoles } = require('../middlewares/rol.middleware');

const router = Router();
router.use(verificarToken, permitirRoles('administrador'));

router.get('/', ctrl.listar);
router.get('/:id/nota-entrega', ctrl.notaEntrega);
router.get('/:id', ctrl.obtener);
router.post('/', ctrl.crear);
router.patch('/:id/cancelar', ctrl.cancelar);
router.post('/:id/despachar', ctrl.despachar);

module.exports = router;
