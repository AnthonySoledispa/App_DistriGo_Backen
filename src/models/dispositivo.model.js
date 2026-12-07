'use strict';
// Plan Firebase (F-3): tokens FCM de la tabla `dispositivos` (script 07). Un token por sesion y un dueno por token.
const { query, ejecutar } = require('../config/db');

/**
 * Guarda `token` para la sesion (dentro de una transaccion). Si la sesion tenia otro token, se reemplaza; si el token
 * era de otra sesion (otro repartidor en el mismo telefono), pasa a esta.
 */
async function guardar({ usuarioId, sesionId, token, plataforma }, conexion) {
  await ejecutar(conexion, 'DELETE FROM dispositivos WHERE sesion_id = ? AND token <> ?', [sesionId, token]);
  await ejecutar(conexion,
    `INSERT INTO dispositivos (usuario_id, sesion_id, token, plataforma) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE usuario_id = VALUES(usuario_id), sesion_id = VALUES(sesion_id), plataforma = VALUES(plataforma),
                             actualizado_en = CURRENT_TIMESTAMP`,
    [usuarioId, sesionId, token, plataforma]);
}

/** Borra el token de la sesion. Devuelve cuantas filas borro (0 o 1). */
async function borrarDeSesion(sesionId) {
  return (await query('DELETE FROM dispositivos WHERE sesion_id = ?', [sesionId])).affectedRows;
}

/** Tokens del usuario con sesion abierta y no vencida, si el usuario sigue activo (D-F2: no importa la inactividad). */
async function tokensVigentes(usuarioId) {
  const filas = await query(
    `SELECT d.token
       FROM dispositivos d
       INNER JOIN sesiones s ON s.id = d.sesion_id
       INNER JOIN usuarios u ON u.id = d.usuario_id
      WHERE d.usuario_id = ? AND s.usuario_id = d.usuario_id AND s.cerrada_en IS NULL AND s.expira_en > UTC_TIMESTAMP()
        AND u.estado = 'activo'
      ORDER BY d.id`,
    [usuarioId]);
  return filas.map((f) => f.token);
}

/** Borra los tokens que FCM dijo que ya no sirven. */
async function borrarTokens(tokens) {
  if (!tokens.length) return 0;
  return (await query(`DELETE FROM dispositivos WHERE token IN (${tokens.map(() => '?').join(', ')})`, tokens)).affectedRows;
}

module.exports = { guardar, borrarDeSesion, tokensVigentes, borrarTokens };
