-- Modulo 6, ajustes sobre la tabla pagos (despues del 06). Compatible con MariaDB 10.4. Idempotente (se puede repetir).
-- Ejecutar con un usuario administrador de MySQL (root):
--   Get-Content -Raw .\database\06b_ajustes_modulo6.sql | & C:\xampp\mysql\bin\mysql.exe -u root
-- OJO: ALTER TABLE hace COMMIT implicito en MySQL/MariaDB; este script no se puede deshacer con ROLLBACK.
-- Se probo sobre una copia TEMPORARY de pagos (ver la propuesta), no sobre la tabla real.
USE distrigo;
SET time_zone = '+00:00';

-- Antes de aplicar, comprobar que no hay dos pagos validos al contado del mismo pedido (debe devolver 0 filas):
--   SELECT pedido_id, COUNT(*) FROM pagos WHERE tipo = 'contado' AND estado = 'valido' GROUP BY pedido_id HAVING COUNT(*) > 1;
-- Si devolviera filas, el ALTER del indice unico falla y no cambia nada.

-- 1) Comprobante de la transferencia (D7): numero o referencia del deposito. Obligatorio si metodo = 'transferencia';
--    con efectivo es opcional (recibo fisico, si lo hay). Nunca cadena vacia: vacio se guarda como NULL.
ALTER TABLE pagos
  ADD COLUMN IF NOT EXISTS comprobante VARCHAR(60) NULL AFTER metodo;

ALTER TABLE pagos
  ADD CONSTRAINT IF NOT EXISTS chk_pagos_comprobante CHECK (
    (comprobante IS NULL OR CHAR_LENGTH(TRIM(comprobante)) >= 3) AND
    (metodo <> 'transferencia' OR comprobante IS NOT NULL));

-- 2) Un solo pago valido al contado por pedido. MariaDB no tiene indices parciales: la columna generada vale
--    pedido_id solo para los pagos de contado validos y NULL en el resto; el indice UNIQUE admite muchos NULL.
--    PERSISTENT (= STORED) para que el indice no dependa de recalcular la columna virtual.
ALTER TABLE pagos
  ADD COLUMN IF NOT EXISTS contado_valido_pedido INT UNSIGNED
    AS (CASE WHEN tipo = 'contado' AND estado = 'valido' THEN pedido_id ELSE NULL END) PERSISTENT;

ALTER TABLE pagos
  ADD UNIQUE INDEX IF NOT EXISTS uq_pagos_contado_valido (contado_valido_pedido);

-- 3) Control de la transicion (no cambia datos): entregas al contado SIN pago valido. Debe devolver 0 filas.
SELECT p.id AS pedido_sin_pago_contado, p.total, p.entregado_en
  FROM pedidos p
 WHERE p.tipo_pago = 'contado' AND p.estado = 'entregado'
   AND NOT EXISTS (SELECT 1 FROM pagos pg WHERE pg.pedido_id = p.id AND pg.tipo = 'contado' AND pg.estado = 'valido');
