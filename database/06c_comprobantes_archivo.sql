-- Plan R2 (fase R2-2): archivo del comprobante guardado en Cloudflare R2. Despues del 06b. MariaDB 10.4. Idempotente.
-- Ejecutar con un usuario administrador de MySQL (root):
--   Get-Content -Raw .\database\06c_comprobantes_archivo.sql | & C:\xampp\mysql\bin\mysql.exe -u root
-- OJO: CREATE TABLE hace COMMIT implicito; no se deshace con ROLLBACK. Para revertir, mientras la tabla siga vacia:
--   database/06c_revertir.sql (DROP TABLE de esta tabla nueva; no toca pagos ni ninguna otra tabla).
-- No modifica la tabla pagos: el archivo se une al pago desde esta tabla (pago_id).
USE distrigo;

-- Un registro por archivo subido. Nace 'pendiente' (pago_id NULL) cuando el backend firma la URL de subida y queda
-- adjunto (pago_id) en la misma transaccion que registra el pago. Los pendientes de mas de 24 h los borra
-- `npm run limpiar:comprobantes` (de R2 y de aqui). Si el pago se anula, el archivo se conserva (auditoria, RNF-03).
CREATE TABLE IF NOT EXISTS comprobantes_archivo (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  llave VARCHAR(120) NOT NULL,                 -- comprobantes/AAAA/MM/<uuid v4>.jpg|png|pdf (nombre en el bucket)
  pedido_id INT UNSIGNED NOT NULL,             -- pedido para el que se pidio la subida
  subido_por INT UNSIGNED NOT NULL,            -- repartidor o administrador que lo subio
  tipo_mime ENUM('image/jpeg','image/png','application/pdf') NOT NULL,
  tamano_bytes INT UNSIGNED NOT NULL,          -- el firmado en la URL (R2 rechaza otro tamano)
  pago_id INT UNSIGNED NULL,                   -- NULL = pendiente (un archivo por pago)
  creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_comprobantes_llave (llave),
  UNIQUE KEY uq_comprobantes_pago (pago_id),
  KEY idx_comprobantes_pendientes (pago_id, creado_en),
  KEY idx_comprobantes_pedido (pedido_id),
  KEY idx_comprobantes_subido_por (subido_por),
  CONSTRAINT fk_comprobantes_pedido FOREIGN KEY (pedido_id) REFERENCES pedidos (id) ON DELETE RESTRICT,
  CONSTRAINT fk_comprobantes_subido_por FOREIGN KEY (subido_por) REFERENCES usuarios (id) ON DELETE RESTRICT,
  CONSTRAINT fk_comprobantes_pago FOREIGN KEY (pago_id) REFERENCES pagos (id) ON DELETE RESTRICT,
  CONSTRAINT chk_comprobantes_tamano CHECK (tamano_bytes BETWEEN 1 AND 10485760),
  CONSTRAINT chk_comprobantes_llave CHECK (
    llave REGEXP '^comprobantes/[0-9]{4}/(0[1-9]|1[0-2])/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](jpg|png|pdf)$'),
  CONSTRAINT chk_comprobantes_extension CHECK (
    (tipo_mime = 'image/jpeg' AND llave LIKE '%.jpg') OR
    (tipo_mime = 'image/png' AND llave LIKE '%.png') OR
    (tipo_mime = 'application/pdf' AND llave LIKE '%.pdf'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- Nota: si la tabla ya existia, CREATE TABLE IF NOT EXISTS no la modifica.

-- Control (no cambia datos): la tabla existe y esta vacia al aplicarla por primera vez.
SELECT COUNT(*) AS comprobantes_archivo_filas FROM comprobantes_archivo;
