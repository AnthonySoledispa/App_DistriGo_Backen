'use strict';
// Plan R2: borra los archivos de comprobante HUERFANOS: subidos (o solo solicitados) pero nunca vinculados a un pago,
// con mas de 24 horas (comprobantes_archivo.pago_id NULL). Por cada uno: primero el objeto en R2, despues el registro.
// Nunca toca un archivo vinculado a un pago (ni de un pago anulado: se conserva para auditoria).
// Si R2 falla con un archivo, ese registro se deja (se reintenta en la proxima corrida) y se sigue con los demas.
// Uso: node scripts/limpiar-comprobantes-huerfanos.js [--simular]   (npm run limpiar:comprobantes -- --simular)
// Con --simular solo lista cuantos borraria; no llama a R2 ni cambia la BD. No imprime llaves ni URL.
// Si R2 no esta configurado y hay huerfanos, no borra nada y sale con codigo 1 (no puede borrar los objetos).
// Codigo de salida: 0 si todo va bien; 1 si algo falla.
const { pool } = require('../src/config/db');
const A = require('../src/services/almacenamiento.service');
const Modelo = require('../src/models/comprobanteArchivo.model');

const HORAS = 24;

/** pedidoIds: solo para las pruebas (acotar a sus propios pedidos). */
async function limpiarHuerfanos({ simular = false, pedidoIds } = {}) {
  const pendientes = await Modelo.pendientesAntiguos(HORAS, { pedidoIds });
  const conteos = { huerfanos: pendientes.length, borrados: 0, fallidos: 0 };
  if (simular || pendientes.length === 0) return conteos;
  if (!A.configurado()) {
    const e = new Error(`Hay ${pendientes.length} archivo(s) huerfano(s) pero R2 no esta configurado: no se borro nada.`);
    e.code = 'ALMACENAMIENTO_NO_CONFIGURADO';
    throw e;
  }
  for (const f of pendientes) {
    try {
      await A.borrar(f.llave);
      conteos.borrados += await Modelo.borrarPendiente(f.id);
    } catch {
      conteos.fallidos += 1;
    }
  }
  return conteos;
}

if (require.main === module) {
  const simular = process.argv.includes('--simular');
  limpiarHuerfanos({ simular })
    .then((c) => {
      console.log(`huerfanos (mas de ${HORAS} h): ${c.huerfanos}`);
      if (simular) console.log('(simulacion: no se borro nada)');
      else console.log(`borrados: ${c.borrados}\nfallidos: ${c.fallidos}`);
      return pool.end().then(() => process.exit(c.fallidos > 0 ? 1 : 0));
    })
    .catch(async (err) => {
      console.error('No se pudo limpiar los comprobantes huerfanos:', err.code === 'ALMACENAMIENTO_NO_CONFIGURADO' ? err.message : (err.code || err.message));
      try { await pool.end(); } catch { /* ignorar */ }
      process.exit(1);
    });
}

module.exports = { HORAS, limpiarHuerfanos };
