-- Revierte el 06c (plan R2): borra la tabla nueva comprobantes_archivo. No toca pagos ni ninguna otra tabla.
-- Usar SOLO mientras este vacia (antes de la fase R2-3). Comprobar primero, debe devolver 0:
--   SELECT COUNT(*) FROM distrigo.comprobantes_archivo;
-- Si devuelve filas, NO ejecutar: esos registros unen pagos con archivos guardados en R2.
-- Ejecutar con root:
--   Get-Content -Raw .\database\06c_revertir.sql | & C:\xampp\mysql\bin\mysql.exe -u root
USE distrigo;
DROP TABLE IF EXISTS comprobantes_archivo;
