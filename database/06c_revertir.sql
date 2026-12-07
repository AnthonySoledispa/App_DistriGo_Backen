-- Revierte el 06c (plan R2): borra la tabla nueva comprobantes_archivo. No toca pagos ni ninguna otra tabla.
-- Se NIEGA a borrarla si tiene filas (esos registros unen pagos con archivos guardados en R2): en ese caso solo
-- muestra un aviso y no cambia nada. Si la tabla no existe, tampoco hace nada. Se puede repetir.
-- Ejecutar con root (no con distrigo_app, que no tiene permiso de DROP):
--   Get-Content -Raw .\database\06c_revertir.sql | & C:\xampp\mysql\bin\mysql.exe -u root
USE distrigo;

-- 1) Existe la tabla? (information_schema: no falla si no existe)
SET @existe := (SELECT COUNT(*) FROM information_schema.tables
                 WHERE table_schema = 'distrigo' AND table_name = 'comprobantes_archivo');

-- 2) Cuantas filas tiene (solo si existe; SQL dinamico para no fallar cuando no existe)
SET @filas := 0;
SET @contar := IF(@existe = 1, 'SELECT COUNT(*) INTO @filas FROM comprobantes_archivo', 'DO 0');
PREPARE contar FROM @contar;
EXECUTE contar;
DEALLOCATE PREPARE contar;

-- 3) Borrar solo si existe y esta vacia; si no, no hacer nada
SET @accion := IF(@existe = 1 AND @filas = 0, 'DROP TABLE comprobantes_archivo', 'DO 0');
PREPARE accion FROM @accion;
EXECUTE accion;
DEALLOCATE PREPARE accion;

-- 4) Resultado claro
SELECT CASE
         WHEN @existe = 0 THEN 'Nada que revertir: la tabla comprobantes_archivo no existe.'
         WHEN @filas = 0 THEN 'Listo: se borro la tabla comprobantes_archivo (estaba vacia).'
         ELSE CONCAT('NO SE BORRO: comprobantes_archivo tiene ', @filas,
                     ' fila(s) que unen pagos con archivos en R2. Revise antes de revertir.')
       END AS resultado_06c_revertir;
