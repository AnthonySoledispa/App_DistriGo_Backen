'use strict';
const { Router } = require('express');
const { query } = require('../config/db');
const HttpError = require('../utils/HttpError');

const router = Router();

router.get('/salud', async (_req, res) => {
  try {
    await query('SELECT 1 AS ok');
  } catch {
    throw new HttpError(503, 'BD_NO_DISPONIBLE', 'Base de datos no disponible');
  }
  res.json({ ok: true, data: { api: 'ok', bd: 'ok' } });
});

router.use('/auth', require('./auth.routes'));
router.use('/usuarios', require('./usuarios.routes'));
router.use('/unidades-medida', require('./unidades.routes'));
router.use('/categorias', require('./categorias.routes'));
router.use('/productos', require('./productos.routes'));
router.use('/inventario', require('./inventario.routes'));
router.use('/rutas', require('./rutas.routes'));
router.use('/clientes', require('./clientes.routes'));
router.use('/pedidos', require('./pedidos.routes'));
router.use('/asignaciones', require('./asignaciones.routes'));
router.use('/repartidor', require('./repartidor.routes'));
router.use('/pagos', require('./pagos.routes'));
router.use('/cuentas-por-cobrar', require('./cuentas.routes'));
router.use('/reportes', require('./reportes.routes'));

module.exports = router;
