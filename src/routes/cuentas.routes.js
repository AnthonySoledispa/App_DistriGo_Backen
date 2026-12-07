'use strict';
const { Router } = require('express');
const ctrl = require('../controllers/cuentas.controller');
const { verificarToken } = require('../middlewares/auth.middleware');
const { permitirRoles } = require('../middlewares/rol.middleware');

// Solo administrador (RNF-01, CA-02).
const router = Router();
router.use(verificarToken, permitirRoles('administrador'));

router.get('/', ctrl.listar);
router.get('/:id', ctrl.obtener);

module.exports = router;
