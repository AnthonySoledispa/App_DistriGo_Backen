-- Revierte el 08 (Modulo 7, D7-7 B): quita la columna clientes.plazo_credito_dias. No toca ningun otro dato.
-- Se NIEGA a quitarla si alguna tienda tiene un plazo puesto (> 0), porque se perderia: en ese caso solo muestra un
-- aviso y no cambia nada. Ponga primero el plazo en 0 desde el panel o restaure el respaldo clientes_antes_08.sql.
-- Si la columna no existe, tampoco hace nada. Se puede repetir.
-- Ejecutar con root (no con distrigo_app):
--   Get-Content -Raw .\database\08_revertir.sql | & C:\xampp\mysql\bin\mysql.exe -u root
USE distrigo;

-- 1) Existe la columna? (information_schema: no falla si no existe)
SET @existe := (SELECT COUNT(*) FROM information_schema.columns
                 WHERE table_schema = 'distrigo' AND table_name = 'clientes' AND column_name = 'plazo_credito_dias');

-- 2) Cuantas tiendas tienen un plazo puesto (solo si existe; SQL dinamico para no fallar cuando no existe)
SET @con_plazo := 0;
SET @contar := IF(@existe = 1, 'SELECT COUNT(*) INTO @con_plazo FROM clientes WHERE plazo_credito_dias > 0', 'DO 0');
PREPARE contar FROM @contar;
EXECUTE contar;
DEALLOCATE PREPARE contar;

-- 3) Quitar la columna solo si existe y ninguna tienda tiene plazo; si no, no hacer nada
SET @accion := IF(@existe = 1 AND @con_plazo = 0, 'ALTER TABLE clientes DROP COLUMN plazo_credito_dias', 'DO 0');
PREPARE accion FROM @accion;
EXECUTE accion;
DEALLOCATE PREPARE accion;

-- 4) Resultado claro
SELECT CASE
         WHEN @existe = 0 THEN 'Nada que revertir: la columna plazo_credito_dias no existe.'
         WHEN @con_plazo = 0 THEN 'Listo: se quito la columna plazo_credito_dias (ninguna tienda tenia plazo).'
         ELSE CONCAT('NO SE QUITO: ', @con_plazo,
                     ' tienda(s) tienen plazo de credito. Revise antes de revertir.')
       END AS resultado_08_revertir;
