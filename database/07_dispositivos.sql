-- Plan Firebase (fase F-2): token de notificaciones (FCM) del telefono del repartidor, ligado a su sesion.
-- Despues del 06c. MariaDB 10.4. Idempotente.
-- Ejecutar con un usuario administrador de MySQL (root):
--   Get-Content -Raw .\database\07_dispositivos.sql | & C:\xampp\mysql\bin\mysql.exe -u root
-- OJO: CREATE TABLE hace COMMIT implicito; no se deshace con ROLLBACK. Para revertir, mientras la tabla siga vacia:
--   database/07_revertir.sql (DROP TABLE de esta tabla nueva; no toca usuarios, sesiones ni ninguna otra tabla).
-- distrigo_app ya tiene permisos sobre distrigo.*: no hace falta darle mas.
USE distrigo;

-- Un registro por telefono con sesion abierta. La app lo guarda con PUT /api/repartidor/dispositivo despues del login
-- y lo borra con DELETE antes del logout.
-- - Un token, un dueno (uq_dispositivos_token): si otro repartidor entra en el mismo telefono, el token pasa a su sesion.
-- - Una sesion, un token (uq_dispositivos_sesion): si FCM renueva el token, se reemplaza.
-- - Al borrarse la sesion o el usuario, el token se va con ellos (CASCADE). Una sesion cerrada o vencida deja de recibir
--   avisos aunque su fila siga aqui (el backend filtra cerrada_en IS NULL AND expira_en > ahora).
-- - El token se guarda en ascii_bin: FCM distingue mayusculas, y con utf8mb4_unicode_ci dos tokens que solo difieren en
--   mayusculas chocarian en la llave unica.
CREATE TABLE IF NOT EXISTS dispositivos (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  usuario_id INT UNSIGNED NOT NULL,            -- repartidor dueno de la sesion
  sesion_id CHAR(36) NOT NULL,                 -- sesiones.id (la del token JWT con el que se registro)
  token VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  plataforma ENUM('android') NOT NULL DEFAULT 'android',
  creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actualizado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_dispositivos_token (token),
  UNIQUE KEY uq_dispositivos_sesion (sesion_id),
  KEY idx_dispositivos_usuario (usuario_id),
  CONSTRAINT fk_dispositivos_usuario FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE,
  CONSTRAINT fk_dispositivos_sesion FOREIGN KEY (sesion_id) REFERENCES sesiones (id) ON DELETE CASCADE,
  -- Mismas reglas que validarToken() en notificaciones.service.js: 1 a 512 caracteres, solo letras, numeros y _ : . -
  CONSTRAINT chk_dispositivos_token CHECK (CHAR_LENGTH(token) BETWEEN 1 AND 512 AND token REGEXP '^[A-Za-z0-9_:.-]+$')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- Nota: si la tabla ya existia, CREATE TABLE IF NOT EXISTS no la modifica.

-- Control (no cambia datos): la tabla existe y esta vacia al aplicarla por primera vez.
SELECT COUNT(*) AS dispositivos_filas FROM dispositivos;
