-- Modulo 5: despachos y rutas (dias de visita, asignaciones ruta-repartidor-fecha, datos de despacho en pedidos,
-- integridad de movimientos_inventario). Compatible con MariaDB 10.4. Idempotente (se puede repetir).
-- Ejecutar con un usuario administrador de MySQL (root):
--   Get-Content -Raw .\database\05_schema_modulo5.sql | & C:\xampp\mysql\bin\mysql.exe -u root
USE distrigo;

-- Dias de visita de la ruta (opcional, informativo: no bloquea asignar en otro dia).
ALTER TABLE rutas
  ADD COLUMN IF NOT EXISTS dias_visita SET('lunes','martes','miercoles','jueves','viernes','sabado','domingo') NULL AFTER descripcion;

-- Una ruta tiene un solo repartidor por fecha. Cambiar de repartidor es un UPDATE de repartidor_id.
CREATE TABLE IF NOT EXISTS asignaciones_ruta (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  ruta_id INT UNSIGNED NOT NULL,
  repartidor_id INT UNSIGNED NOT NULL,
  fecha DATE NOT NULL, -- dia de entrega en la zona horaria del negocio
  creado_por INT UNSIGNED NULL,
  creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actualizado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_asig_ruta_fecha (ruta_id, fecha),
  KEY idx_asig_repartidor_fecha (repartidor_id, fecha),
  KEY idx_asig_fecha (fecha),
  KEY idx_asig_creado_por (creado_por),
  CONSTRAINT fk_asig_ruta FOREIGN KEY (ruta_id) REFERENCES rutas (id) ON DELETE RESTRICT,
  CONSTRAINT fk_asig_repartidor FOREIGN KEY (repartidor_id) REFERENCES usuarios (id) ON DELETE RESTRICT,
  CONSTRAINT fk_asig_creado_por FOREIGN KEY (creado_por) REFERENCES usuarios (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Pedidos: asignacion del despacho y fechas. No hay CHECK entre estado y asignacion_id:
-- que un pedido despachado tenga asignacion lo garantiza el servicio de despachos (en transaccion).
ALTER TABLE pedidos
  ADD COLUMN IF NOT EXISTS asignacion_id INT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS despachado_en DATETIME NULL,
  ADD COLUMN IF NOT EXISTS entregado_en DATETIME NULL,
  ADD COLUMN IF NOT EXISTS entregado_por INT UNSIGNED NULL, -- repartidor que confirmo la entrega (D3: no cambia si luego reasignan la ruta)
  ADD INDEX IF NOT EXISTS idx_pedidos_asignacion_estado (asignacion_id, estado),
  ADD CONSTRAINT fk_pedidos_asignacion FOREIGN KEY IF NOT EXISTS (asignacion_id) REFERENCES asignaciones_ruta (id) ON DELETE RESTRICT;

-- La FK va en un ALTER aparte: MariaDB 10.4 falla (errno 121) si la columna y su FK se crean en la misma sentencia.
ALTER TABLE pedidos
  ADD CONSTRAINT fk_pedidos_entregado_por FOREIGN KEY IF NOT EXISTS (entregado_por) REFERENCES usuarios (id) ON DELETE SET NULL;

-- Relleno idempotente de los pedidos ya entregados: el usuario de su fila de historial estado_nuevo = 'entregado'.
UPDATE pedidos p
  JOIN pedido_estados e ON e.pedido_id = p.id AND e.estado_nuevo = 'entregado'
  SET p.entregado_por = e.usuario_id
  WHERE p.entregado_por IS NULL AND p.estado = 'entregado';

-- Movimientos: referencia_id apunta siempre a un pedido. Una futura referencia que no sea pedido usara
-- su propia columna; no ampliar el ENUM.
-- Antes de aplicar, comprobar que no hay huerfanos (debe devolver 0 filas / 0):
--   SELECT m.id FROM movimientos_inventario m LEFT JOIN pedidos p ON p.id = m.referencia_id
--    WHERE m.referencia_id IS NOT NULL AND p.id IS NULL;
--   SELECT COUNT(*) FROM movimientos_inventario WHERE (referencia_tipo IS NULL) <> (referencia_id IS NULL);
ALTER TABLE movimientos_inventario
  ADD CONSTRAINT fk_mov_referencia_pedido FOREIGN KEY IF NOT EXISTS (referencia_id) REFERENCES pedidos (id) ON DELETE RESTRICT,
  ADD CONSTRAINT IF NOT EXISTS chk_mov_referencia CHECK ((referencia_tipo IS NULL) = (referencia_id IS NULL));
