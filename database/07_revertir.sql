-- Revierte el 07 (plan Firebase): borra la tabla nueva dispositivos. No toca usuarios, sesiones ni ninguna otra tabla.
-- Se NIEGA a borrarla si tiene filas (son tokens de telefonos con sesion abierta): en ese caso solo muestra un aviso y
-- no cambia nada. Para vaciarla primero, cierre sesion en la app (borra su token) o espere a que las sesiones se borren.
-- Si la tabla no existe, tampoco hace nada. Se puede repetir.
-- Ejecutar con root (no con distrigo_app, que no tiene permiso de DROP):
--   Get-Content -Raw .\database\07_revertir.sql | & C:\xampp\mysql\bin\mysql.exe -u root
USE distrigo;

-- 1) Existe la tabla? (information_schema: no falla si no existe)
SET @existe := (SELECT COUNT(*) FROM information_schema.tables
                 WHERE table_schema = 'distrigo' AND table_name = 'dispositivos');

-- 2) Cuantas filas tiene (solo si existe; SQL dinamico para no fallar cuando no existe)
SET @filas := 0;
SET @contar := IF(@existe = 1, 'SELECT COUNT(*) INTO @filas FROM dispositivos', 'DO 0');
PREPARE contar FROM @contar;
EXECUTE contar;
DEALLOCATE PREPARE contar;

-- 3) Borrar solo si existe y esta vacia; si no, no hacer nada
SET @accion := IF(@existe = 1 AND @filas = 0, 'DROP TABLE dispositivos', 'DO 0');
PREPARE accion FROM @accion;
EXECUTE accion;
DEALLOCATE PREPARE accion;

-- 4) Resultado claro
SELECT CASE
         WHEN @existe = 0 THEN 'Nada que revertir: la tabla dispositivos no existe.'
         WHEN @filas = 0 THEN 'Listo: se borro la tabla dispositivos (estaba vacia).'
         ELSE CONCAT('NO SE BORRO: dispositivos tiene ', @filas,
                     ' fila(s) (tokens de telefonos con sesion). Revise antes de revertir.')
       END AS resultado_07_revertir;
