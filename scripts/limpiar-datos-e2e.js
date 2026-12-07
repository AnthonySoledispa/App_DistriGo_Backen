'use strict';
// Borra los datos de las pruebas E2E del panel (producto, categoria o unidad cuyo nombre empieza por "E2E ")
// en una sola transaccion. Orden: comprobantes_archivo de pedidos E2E (plan R2, FK RESTRICT a pagos y pedidos; solo
// el registro: el objeto en R2, si lo hubiera, lo borra `npm run limpiar:comprobantes` o queda en el bucket de pruebas),
// pagos de pedidos E2E (M6, FK RESTRICT), movimientos_inventario de pedidos E2E,
// pedido_estados, pedido_detalle, pedidos,
// asignaciones_ruta de rutas E2E, clientes, rutas, movimientos_inventario/lotes/productos E2E, categorias, unidades_medida.
// Los pedidos borrados son los de una tienda "E2E " o los que tengan alguna linea con un producto E2E (las FK RESTRICT
// impedirian borrar esa tienda o ese producto). Los movimientos de esos pedidos se borran antes (FK referencia_id).
// LIMITACION: si un pedido E2E despachado tiene movimientos de un producto NO E2E (tienda E2E con producto real), esos
// movimientos se borran pero el stock de ese producto real NO se restaura: la limpieza esta pensada para datos E2E.
// Una asignacion de ruta E2E con pedidos REALES (cliente que no empieza por 'E2E ') ABORTA la limpieza: se lanza un error
// claro, se revierte toda la transaccion (no se borra nada) y el script sale con codigo 1. Hay que resolver esos pedidos a mano.
// limpiar() NO toca la tabla usuarios. Los usuarios los borra limpiarUsuarios(), en otra transaccion y despues:
// solo correos 'e2e.%@prueba.local' (los que crean las pruebas del panel), nunca TEST_ADMIN_CORREO ni
// TEST_REPARTIDOR_CORREO, y solo si no tienen historial: ninguna fila en NINGUNA tabla que apunte a usuarios, sea la FK
// RESTRICT (pedidos, pagos, movimientos...) o SET NULL (quien creo una tienda, quien entrego un pedido...: borrar al
// usuario vaciaria ese dato). Las columnas se leen de information_schema, asi cubre FK futuras. Las sesiones (CASCADE)
// no cuentan. Un usuario con historial se salta y se cuenta en usuarios_con_historial.
// Uso: node scripts/limpiar-datos-e2e.js [--simular]. Con --simular hace todo y al final REVIERTE (no cambia nada):
// sirve para ver los conteos antes de borrar. Imprime solo los conteos por tabla.
// Codigo de salida: 0 si todo va bien, 1 si falla (la transaccion se revierte).
const { pool, conTransaccion } = require('../src/config/db');

const PATRON = 'E2E %';
const PATRON_CORREO = 'e2e.%@prueba.local';
const FK_REFERENCIADA = 1451; // ER_ROW_IS_REFERENCED_2: el usuario tiene historial (red de seguridad)

/** Columnas que apuntan a usuarios.id salvo las ON DELETE CASCADE (sesiones): [{ t, c }]. */
async function referenciasAUsuarios(c) {
  const [filas] = await c.query(
    `SELECT k.TABLE_NAME AS t, k.COLUMN_NAME AS c
       FROM information_schema.KEY_COLUMN_USAGE k
       JOIN information_schema.REFERENTIAL_CONSTRAINTS r
         ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
      WHERE k.REFERENCED_TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_NAME = 'usuarios'
        AND k.REFERENCED_COLUMN_NAME = 'id' AND r.DELETE_RULE <> 'CASCADE'`);
  return filas;
}

/** Error interno para revertir la transaccion en modo simulacion devolviendo los conteos. */
class Simulacion extends Error {
  constructor(conteos) { super('simulacion'); this.conteos = conteos; }
}

/** Ejecuta fn en una transaccion; con simular, la revierte al final y devuelve igual los conteos. */
async function enTransaccion(fn, simular) {
  try {
    return await conTransaccion(async (c) => {
      const conteos = await fn(c);
      if (simular) throw new Simulacion(conteos);
      return conteos;
    });
  } catch (e) {
    if (e instanceof Simulacion) return e.conteos;
    throw e;
  }
}
const UNIONES = `JOIN categorias c ON c.id = p.categoria_id JOIN unidades_medida u ON u.id = p.unidad_id`;
const CONDICION = 'WHERE p.nombre LIKE ? OR c.nombre LIKE ? OR u.nombre LIKE ?';
const PARAMS_PRODUCTO = [PATRON, PATRON, PATRON];

async function limpiar({ simular = false } = {}) {
  return enTransaccion(async (c) => {
    const ejecutar = async (sql, params) => (await c.execute(sql, params))[0].affectedRows;
    const conteos = { comprobantes_archivo: 0, pagos: 0, movimientos_de_pedidos: 0, pedido_estados: 0, pedido_detalle: 0, pedidos: 0 };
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
      // Archivos de comprobante primero (FK RESTRICT a pagos y pedidos, plan R2), despues los pagos (FK RESTRICT, M6).
      conteos.comprobantes_archivo = await ejecutar(`DELETE FROM comprobantes_archivo WHERE pedido_id IN (${marcas})`, pedidos);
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
  }, simular);
}

/**
 * Borra los usuarios creados por las pruebas E2E del panel (correo 'e2e.%@prueba.local') que no tengan historial.
 * Nunca borra las cuentas TEST_ADMIN_CORREO / TEST_REPARTIDOR_CORREO del .env. Va despues de limpiar(): los datos
 * E2E que apuntaban a esos usuarios ya no existen. patron: solo para las pruebas (acotar a sus propios usuarios).
 * Devuelve { usuarios, usuarios_con_historial }.
 */
async function limpiarUsuarios({ simular = false, patron = PATRON_CORREO } = {}) {
  const protegidos = [process.env.TEST_ADMIN_CORREO, process.env.TEST_REPARTIDOR_CORREO]
    .filter(Boolean).map((x) => x.trim().toLowerCase());
  return enTransaccion(async (c) => {
    const conteos = { usuarios: 0, usuarios_con_historial: 0 };
    // Nombres de tabla y columna salen de information_schema (no del usuario); igual se escapan con backticks.
    const historial = (await referenciasAUsuarios(c))
      .map(({ t, c: col }) => `EXISTS (SELECT 1 FROM \`${t}\` x WHERE x.\`${col}\` = u.id)`)
      .join(' OR ') || 'FALSE';
    const [filas] = await c.execute(
      `SELECT u.id, u.correo, (${historial}) AS con_historial FROM usuarios u WHERE u.correo LIKE ? ORDER BY u.id`, [patron]);
    for (const f of filas) {
      if (protegidos.includes(String(f.correo).toLowerCase())) continue;
      if (Number(f.con_historial)) {
        conteos.usuarios_con_historial += 1;
        continue;
      }
      try {
        // Un error de FK solo revierte esta sentencia; la transaccion sigue con los demas.
        conteos.usuarios += (await c.execute('DELETE FROM usuarios WHERE id = ?', [f.id]))[0].affectedRows;
      } catch (e) {
        if (e.errno !== FK_REFERENCIADA) throw e;
        conteos.usuarios_con_historial += 1;
      }
    }
    return conteos;
  }, simular);
}

if (require.main === module) {
  const simular = process.argv.includes('--simular');
  limpiar({ simular })
    .then(async (conteos) => ({ ...conteos, ...(await limpiarUsuarios({ simular })) }))
    .then((conteos) => {
      for (const [tabla, n] of Object.entries(conteos)) console.log(`${tabla}: ${n}`);
      if (simular) console.log('(simulacion: se revirtio todo, no se cambio nada)');
    })
    .then(() => pool.end())
    .then(() => process.exit(0))
    .catch(async (err) => {
      console.error('No se pudo limpiar los datos E2E:', err.code === 'PEDIDOS_REALES_EN_RUTA_E2E' ? err.message : (err.code || err.message));
      try { await pool.end(); } catch { /* ignorar */ }
      process.exit(1);
    });
}

module.exports = { limpiar, limpiarUsuarios };
