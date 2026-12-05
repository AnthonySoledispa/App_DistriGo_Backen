'use strict';
const { Router } = require('express');
const ctrl = require('../controllers/asignaciones.controller');
const { verificarToken } = require('../middlewares/auth.middleware');
const { permitirRoles } = require('../middlewares/rol.middleware');

const router = Router();
router.use(verificarToken, permitirRoles('administrador'));

router.get('/', ctrl.listar);
router.get('/:id', ctrl.obtener);
router.post('/', ctrl.crear);
router.patch('/:id', ctrl.cambiarRepartidor);
router.delete('/:id', ctrl.eliminar);

module.exports = router;
