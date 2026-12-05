-- Modulo 6: ventas y cobros (pagos de contado y abonos a credito). Compatible con MariaDB 10.4.
-- Idempotente (se puede repetir). Ejecutar con un usuario administrador de MySQL (root):
--   Get-Content -Raw .\database\06_schema_modulo6.sql | & C:\xampp\mysql\bin\mysql.exe -u root
USE distrigo;

-- Las fechas se guardan en UTC, igual que hace el backend (config/db.js).
SET time_zone = '+00:00';

-- Un pago pertenece siempre a un pedido (D1). Nunca se borra: se anula con quien, cuando y motivo (D5, RNF-03).
-- Reglas que NO van en CHECK porque dependen de otras filas: la suma de pagos validos <= total del pedido
-- (RF-42, RB-03) y que solo se abone a pedidos a credito entregados (D3). Las garantiza cobros.service
-- con el pedido bloqueado (FOR UPDATE). No hay columna de saldo cacheado: el saldo se calcula.
CREATE TABLE IF NOT EXISTS pagos (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  pedido_id INT UNSIGNED NOT NULL,
  tipo ENUM('contado','abono') NOT NULL,
  monto DECIMAL(12,2) NOT NULL,
  metodo ENUM('efectivo','transferencia') NOT NULL DEFAULT 'efectivo',
  fecha_pago DATE NOT NULL, -- dia en la zona horaria del negocio
  observacion VARCHAR(255) NULL,
  cobrado_por INT UNSIGNED NOT NULL,
  estado ENUM('valido','anulado') NOT NULL DEFAULT 'valido',
  anulado_por INT UNSIGNED NULL,
  anulado_en DATETIME NULL,
  motivo_anulacion VARCHAR(255) NULL,
  creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actualizado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_pagos_pedido_estado (pedido_id, estado),
  KEY idx_pagos_fecha (fecha_pago, id),
  KEY idx_pagos_cobrador_fecha (cobrado_por, fecha_pago),
  KEY idx_pagos_estado_fecha (estado, fecha_pago),
  KEY idx_pagos_anulado_por (anulado_por),
  CONSTRAINT fk_pagos_pedido FOREIGN KEY (pedido_id) REFERENCES pedidos (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pagos_cobrado_por FOREIGN KEY (cobrado_por) REFERENCES usuarios (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pagos_anulado_por FOREIGN KEY (anulado_por) REFERENCES usuarios (id) ON DELETE RESTRICT,
  CONSTRAINT chk_pagos_monto CHECK (monto > 0),
  CONSTRAINT chk_pagos_anulacion CHECK (
    (estado = 'valido' AND anulado_por IS NULL AND anulado_en IS NULL AND motivo_anulacion IS NULL) OR
    (estado = 'anulado' AND anulado_por IS NOT NULL AND anulado_en IS NOT NULL AND motivo_anulacion IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- Nota: si la tabla ya existia, CREATE TABLE IF NOT EXISTS no modifica sus CHECK.

-- Relleno idempotente (D11): los pedidos al contado ya entregados reciben su pago de contado por el total.
-- fecha_pago: dia de la entrega en Ecuador. Se usa el desfase fijo -05:00 porque XAMPP no trae las tablas
-- de zonas horarias y Guayaquil no cambia de hora.
-- cobrado_por: quien entrego; si falta, el usuario del historial 'entregado'; si falta, quien creo el pedido.
INSERT INTO pagos (pedido_id, tipo, monto, metodo, fecha_pago, observacion, cobrado_por)
SELECT p.id, 'contado', p.total, 'efectivo',
       DATE(CONVERT_TZ(COALESCE(p.entregado_en, p.actualizado_en), '+00:00', '-05:00')),
       'Registrado al migrar (M6)',
       COALESCE(p.entregado_por,
                (SELECT e.usuario_id FROM pedido_estados e
                  WHERE e.pedido_id = p.id AND e.estado_nuevo = 'entregado'
                  ORDER BY e.id DESC LIMIT 1),
                p.creado_por)
  FROM pedidos p
 WHERE p.tipo_pago = 'contado'
   AND p.estado = 'entregado'
   AND NOT EXISTS (SELECT 1 FROM pagos pg WHERE pg.pedido_id = p.id AND pg.tipo = 'contado');
