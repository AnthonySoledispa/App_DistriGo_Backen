# DistriGO - Backend

API REST (Node.js + Express + MySQL). Ver `AGENTES.md` para el contexto del proyecto.

## Comandos

- `npm start`: arranca la API (usa `.env`, ver `.env.example`).
- `npm test`: pruebas de los modulos 1 a 4 (secuenciales; cada suite HTTP levanta su propio servidor). Ver "Pruebas del Modulo 4".
- `npm run crear-admin`: crea el primer administrador.
- `npm run limpiar:e2e`: borra los datos de pruebas E2E del panel (ver abajo).

## Base de datos

Scripts en `database/`, ejecutados con root: `00_usuario_bd.sql`, `01_schema_modulo1.sql`, `02_schema_modulo2.sql`, `03_schema_modulo3.sql`,
`04_schema_modulo4.sql` (idempotentes). Ejemplo: `Get-Content -Raw .\database\04_schema_modulo4.sql | & C:\xampp\mysql\bin\mysql.exe -u root`.

## Modulo 4: pedidos

Endpoints `/api/pedidos` (solo administrador): `GET /pedidos?estado=&cliente_id=&tipo_pago=&desde=&hasta=&pagina=&limite=`,
`GET /pedidos/:id`, `POST /pedidos` (`{cliente_id, tipo_pago, lineas:[{producto_id, cantidad}], observacion?}`) y
`PATCH /pedidos/:id/cancelar` (`{motivo}`, obligatorio, 3 a 255 caracteres). No hay PUT ni DELETE: un pedido no se edita, se cancela.
El precio y el total los calcula el servidor. Al crear se valida el stock disponible (vendible menos lo comprometido en pedidos
pendientes; 409 `STOCK_INSUFICIENTE` con el disponible) y, si es a credito, el credito disponible (409 `CREDITO_INSUFICIENTE`).
Crear o cancelar no descuenta stock: eso ocurre al despachar (Modulo 5).

## Pruebas del Modulo 4

| Archivo | Que prueba | Puerto |
|---|---|---|
| `tests/modulo4.unit.test.js` | Montos y validadores (P4-04, P4-19, P4-22, P4-30) | sin servidor |
| `tests/modulo4.productos.test.js` | Stock comprometido/disponible, producto con pedidos (P4-27) | 3107 |
| `tests/modulo4.modelos.test.js` | Modelos `pedido` y `pedidoEstado` | sin servidor |
| `tests/modulo4.servicio.test.js` | Servicio: stock (CA-03), credito (CA-04), cancelacion, concurrencia (P4-03 a P4-28) | sin servidor |
| `tests/modulo4.clientes.test.js` | Saldo e historial reales de la tienda (P4-24, P4-25) | 3108 |
| `tests/modulo4.test.js` | Endpoints HTTP, permisos, filtros y limpieza E2E (P4-01 a P4-32) | 3106 |

P4-33 (regresion de los modulos 1 a 3) es `npm test` completo. Todos los datos de prueba llevan una marca y se borran al terminar.

## Limpieza de datos E2E (`npm run limpiar:e2e`)

Script `scripts/limpiar-datos-e2e.js`. En una sola transaccion borra, en este orden, `pedido_estados`, `pedido_detalle` y `pedidos`
de los pedidos de una tienda `E2E ` o que tengan alguna linea con un producto E2E, despues `clientes` y `rutas` cuyo nombre empiece por `E2E `, `movimientos_inventario`, `lotes`,
`productos`, `categorias` y `unidades_medida` cuyo producto, categoria o unidad tenga un nombre que empiece por `E2E `.
No toca `usuarios`. Imprime solo los conteos borrados por tabla y sale con codigo 0 si todo va bien o 1 si falla
(la transaccion se revierte). Usa la conexion de `.env`. Pensado para el `globalTeardown` de Playwright del panel;
tambien puede importarse: `require('./scripts/limpiar-datos-e2e').limpiar()`.
