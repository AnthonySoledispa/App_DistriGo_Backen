'use strict';
const { Router } = require('express');
const ctrl = require('../controllers/repartidor.controller');
const { verificarToken } = require('../middlewares/auth.middleware');
const { permitirRoles } = require('../middlewares/rol.middleware');

const router = Router();
router.use(verificarToken, permitirRoles('repartidor'));

router.get('/ruta-hoy', ctrl.rutaHoy);
router.get('/entregas/:id', ctrl.obtenerEntrega);
router.patch('/entregas/:id/confirmar', ctrl.confirmar);
router.post('/entregas/:id/comprobante', ctrl.solicitarComprobante); // plan R2
router.put('/dispositivo', ctrl.registrarDispositivo); // plan Firebase
router.delete('/dispositivo', ctrl.borrarDispositivo); // plan Firebase

module.exports = router;
