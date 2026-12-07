-- Modulo 7 (D7-7 B): plazo de pago del credito por tienda. Despues del 07. MariaDB 10.4. Idempotente.
-- Antes de ejecutarlo, respalde la tabla clientes (fuera del repositorio):
--   & C:\xampp\mysql\bin\mysqldump.exe -u root --result-file=..\respaldos\clientes_antes_08.sql distrigo clientes
--   (--result-file en vez de ">" porque en PowerShell 5.1 ">" lo guarda en UTF-16 y luego no se puede restaurar)
-- Ejecutar con un usuario administrador de MySQL (root):
--   Get-Content -Raw .\database\08_plazo_credito.sql | & C:\xampp\mysql\bin\mysql.exe -u root
-- OJO: ALTER TABLE hace COMMIT implicito; no se deshace con ROLLBACK. Para revertir:
--   database/08_revertir.sql (quita solo esta columna; no toca ningun otro dato de clientes).
-- distrigo_app ya tiene permisos sobre distrigo.*: no hace falta darle mas.
USE distrigo;

-- Dias que tiene la tienda para pagar un pedido a credito, contados desde el dia de la entrega.
-- 0 = sin plazo (como hasta ahora: no hay fecha limite ni "vencido"). Maximo 90 dias.
-- Fecha limite de un pedido a credito = dia de entrega (hora de Ecuador) + plazo_credito_dias.
-- No bloquea pedidos nuevos: eso lo sigue controlando limite_credito.
-- Las tiendas que ya existen quedan con 0 (sin plazo); el administrador lo pone en el panel.
ALTER TABLE clientes
  ADD COLUMN IF NOT EXISTS plazo_credito_dias SMALLINT UNSIGNED NOT NULL DEFAULT 0
    CHECK (plazo_credito_dias <= 90)
    AFTER limite_credito;
-- Nota: si la columna ya existia, ADD COLUMN IF NOT EXISTS no la modifica (solo da un aviso).

-- Control (no cambia datos; se deshace con ROLLBACK por si acaso).
START TRANSACTION;
SELECT column_name, column_type, is_nullable, column_default
  FROM information_schema.columns
 WHERE table_schema = 'distrigo' AND table_name = 'clientes' AND column_name = 'plazo_credito_dias';
SELECT COUNT(*) AS tiendas, SUM(plazo_credito_dias = 0) AS tiendas_sin_plazo FROM clientes;
ROLLBACK;
