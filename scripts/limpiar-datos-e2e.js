'use strict';
// Borra los datos de las pruebas E2E del panel (producto, categoria o unidad cuyo nombre empieza por "E2E ")
// en una sola transaccion. Orden: pagos de pedidos E2E (M6, FK RESTRICT), movimientos_inventario de pedidos E2E,
// pedido_estados, pedido_detalle, pedidos,
// asignaciones_ruta de rutas E2E, clientes, rutas, movimientos_inventario/lotes/productos E2E, categorias, unidades_medida.
// Los pedidos borrados son los de una tienda "E2E " o los que tengan alguna linea con un producto E2E (las FK RESTRICT
// impedirian borrar esa tienda o ese producto). Los movimientos de esos pedidos se borran antes (FK referencia_id).
// LIMITACION: si un pedido E2E despachado tiene movimientos de un producto NO E2E (tienda E2E con producto real), esos
// movimientos se borran pero el stock de ese producto real NO se restaura: la limpieza esta pensada para datos E2E.
// Una asignacion de ruta E2E con pedidos REALES (cliente que no empieza por 'E2E ') ABORTA la limpieza: se lanza un error
// claro, se revierte toda la transaccion (no se borra nada) y el script sale con codigo 1. Hay que resolver esos pedidos a mano.
// NO toca la tabla usuarios. Imprime solo los conteos borrados por tabla.
// Codigo de salida: 0 si todo va bien, 1 si falla (la transaccion se revierte).
const { pool, conTransaccion } = require('../src/config/db');

const PATRON = 'E2E %';
const UNIONES = `JOIN categorias c ON c.id = p.categoria_id JOIN unidades_medida u ON u.id = p.unidad_id`;
const CONDICION = 'WHERE p.nombre LIKE ? OR c.nombre LIKE ? OR u.nombre LIKE ?';
const PARAMS_PRODUCTO = [PATRON, PATRON, PATRON];

async function limpiar() {
  return conTransaccion(async (c) => {
    const ejecutar = async (sql, params) => (await c.execute(sql, params))[0].affectedRows;
    const conteos = { pagos: 0, movimientos_de_pedidos: 0, pedido_estados: 0, pedido_detalle: 0, pedidos: 0 };
    // Pedidos E2E: de una tienda E2E o con alguna linea de un producto E2E. Se leen primero los ids para no
    // referenciar en una subconsulta la misma tabla que se borra.
    const [filas] = await c.execute(
      `SELECT pe.id FROM pedidos pe JOIN clientes cl ON cl.id = pe.cliente_id WHERE cl.nombre LIKE ?
       UNION
       SELECT d.pedido_id FROM pedido_detalle d JOIN productos p ON p.id = d.producto_id ${UNIONES} ${CONDICION}`,
      [PATRON, ...PARAMS_PRODUCTO]);
    const pedidos = filas.map((f) => f.id);
    if (pedidos.length) {
      const marcas = pedidos.map(() => '?').join(', ');
      // Pagos primero: la FK RESTRICT de pagos.pedido_id impediria borrar los pedidos (M6).
      conteos.pagos = await ejecutar(`DELETE FROM pagos WHERE pedido_id IN (${marcas})`, pedidos);
      conteos.movimientos_de_pedidos = await ejecutar(
        `DELETE FROM movimientos_inventario WHERE referencia_tipo = 'pedido' AND referencia_id IN (${marcas})`, pedidos);
      conteos.pedido_estados = await ejecutar(`DELETE FROM pedido_estados WHERE pedido_id IN (${marcas})`, pedidos);
      conteos.pedido_detalle = await ejecutar(`DELETE FROM pedido_detalle WHERE pedido_id IN (${marcas})`, pedidos);
      conteos.pedidos = await ejecutar(`DELETE FROM pedidos WHERE id IN (${marcas})`, pedidos);
    }
    // Asignaciones de rutas E2E. Los pedidos E2E ya no existen: si queda alguno (real), se aborta y la transaccion se revierte.
    const [[{ n: reales }]] = await c.execute(
      'SELECT COUNT(*) AS n FROM pedidos pe JOIN asignaciones_ruta a ON a.id = pe.asignacion_id JOIN rutas r ON r.id = a.ruta_id WHERE r.nombre LIKE ?',
      [PATRON]);
    if (Number(reales) > 0) {
      const e = new Error(`${reales} pedido(s) real(es) cuelgan de asignaciones de rutas E2E; resuelvalos antes de limpiar.`);
      e.code = 'PEDIDOS_REALES_EN_RUTA_E2E';
      throw e;
    }
    conteos.asignaciones_ruta = await ejecutar(
      'DELETE a FROM asignaciones_ruta a JOIN rutas r ON r.id = a.ruta_id WHERE r.nombre LIKE ?', [PATRON]);
    conteos.clientes = await ejecutar('DELETE FROM clientes WHERE nombre LIKE ?', [PATRON]);
    // Una tienda real asignada a una ruta E2E no debe abortar la limpieza (FK RESTRICT): queda sin ruta.
    await ejecutar('UPDATE clientes c JOIN rutas r ON r.id = c.ruta_id SET c.ruta_id = NULL WHERE r.nombre LIKE ?', [PATRON]);
    conteos.rutas = await ejecutar('DELETE FROM rutas WHERE nombre LIKE ?', [PATRON]);
    conteos.movimientos_inventario = await ejecutar(
      `DELETE m FROM movimientos_inventario m JOIN productos p ON p.id = m.producto_id ${UNIONES} ${CONDICION}`, PARAMS_PRODUCTO);
    conteos.lotes = await ejecutar(
      `DELETE l FROM lotes l JOIN productos p ON p.id = l.producto_id ${UNIONES} ${CONDICION}`, PARAMS_PRODUCTO);
    conteos.productos = await ejecutar(`DELETE p FROM productos p ${UNIONES} ${CONDICION}`, PARAMS_PRODUCTO);
    conteos.categorias = await ejecutar('DELETE FROM categorias WHERE nombre LIKE ?', [PATRON]);
    conteos.unidades_medida = await ejecutar('DELETE FROM unidades_medida WHERE nombre LIKE ?', [PATRON]);
    return conteos;
  });
}

if (require.main === module) {
  limpiar()
    .then((conteos) => {
      for (const [tabla, n] of Object.entries(conteos)) console.log(`${tabla}: ${n}`);
    })
    .then(() => pool.end())
    .then(() => process.exit(0))
    .catch(async (err) => {
      console.error('No se pudo limpiar los datos E2E:', err.code === 'PEDIDOS_REALES_EN_RUTA_E2E' ? err.message : (err.code || err.message));
      try { await pool.end(); } catch { /* ignorar */ }
      process.exit(1);
    });
}

module.exports = { limpiar };
