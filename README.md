# DistriGO - Backend

API REST (Node.js + Express + MySQL). Ver `AGENTES.md` para el contexto del proyecto.

## Comandos

- `npm start`: arranca la API (usa `.env`, ver `.env.example`).
- `npm test`: pruebas de los modulos 1 a 5 (secuenciales; cada suite HTTP levanta su propio servidor). Ver "Pruebas del Modulo 4" y "Pruebas del Modulo 5".
- `npm run crear-admin`: crea el primer administrador.
- `npm run limpiar:e2e`: borra los datos de pruebas E2E del panel (ver abajo).

## Base de datos

Scripts en `database/`, ejecutados con root: `00_usuario_bd.sql`, `01_schema_modulo1.sql`, `02_schema_modulo2.sql`, `03_schema_modulo3.sql`,
`04_schema_modulo4.sql`, `05_schema_modulo5.sql` (idempotentes). Ejemplo: `Get-Content -Raw .\database\04_schema_modulo4.sql | & C:\xampp\mysql\bin\mysql.exe -u root`.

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

## Modulo 5: despachos y rutas

Requiere ejecutar `database/05_schema_modulo5.sql` (asignaciones de ruta, `dias_visita`, columnas de despacho en `pedidos` y FK/CHECK de
`movimientos_inventario`). Dependencia nueva: `pdfkit` 0.21.0 (nota de entrega en PDF). Variables de `.env` (ver `.env.example`):
`NEGOCIO_NOMBRE` (nombre en la nota de entrega) y `ZONA_HORARIA_NEGOCIO` (por defecto `America/Guayaquil`): "hoy" y la fecha de
entrega por defecto se calculan en esa zona, no en UTC.

| Metodo y ruta | Rol | Errores principales |
|---|---|---|
| `GET/POST /api/asignaciones`, `GET/PATCH/DELETE /api/asignaciones/:id` (ruta + repartidor + fecha) | administrador | 400 validacion, 404 ruta/repartidor, 409 duplicada, ruta inactiva, repartidor inactivo, asignacion con pedidos (DELETE). `GET /:id` lista los pedidos con `entregado_por_nombre` (quien entrego; `null` si no esta entregado) |
| `POST /api/pedidos/:id/despachar` (`{ruta_id?, fecha_entrega?}`) | administrador | 404 `PEDIDO_NO_ENCONTRADO`, 409 `PEDIDO_NO_DESPACHABLE`, `STOCK_INSUFICIENTE`, `RUTA_SIN_REPARTIDOR`, `RUTA_INACTIVA`, `CLIENTE_INACTIVO`, `REPARTIDOR_INACTIVO` |
| `GET /api/pedidos/:id/nota-entrega` (PDF `NE-000123.pdf`) | administrador | 404, 409 `NOTA_NO_DISPONIBLE` (pedido pendiente o cancelado) |
| `GET /api/repartidor/ruta-hoy` | repartidor | solo sus entregas de hoy y las atrasadas |
| `GET /api/repartidor/entregas/:id` | repartidor | 400, 404 `ENTREGA_NO_ENCONTRADA` (ajena o no despachada) |
| `PATCH /api/repartidor/entregas/:id/confirmar` (`{observacion?}`, max. 255) | repartidor | 400, 404, 409 `ENTREGA_NO_CONFIRMABLE`, 409 `ENTREGA_FUTURA` |

Despachar descuenta el stock (FEFO si la categoria controla lotes) y genera movimientos de salida con `referencia_tipo = 'pedido'`,
todo en una transaccion. Sin token 401 `TOKEN_AUSENTE`; con otro rol 403.

## Pruebas del Modulo 5

Requieren BD con los scripts 00 a 05 y `TEST_ADMIN_*` / `TEST_REPARTIDOR_*` en `.env`.

| Archivo | Que prueba | Puerto |
|---|---|---|
| `tests/modulo5.unit.test.js` | Fechas en zona del negocio, `NEGOCIO_NOMBRE`, validadores | sin servidor |
| `tests/modulo5.rutas.test.js` | Dias de visita y desactivar rutas (P5-04, P5-05) | 3111 |
| `tests/modulo5.asignaciones.test.js` | CRUD de asignaciones (P5-01, P5-06 a P5-10) | 3112 |
| `tests/modulo5.pedidos.test.js` | Modelo y detalle de pedidos con despacho | sin servidor |
| `tests/modulo5.despachos.test.js` | Despacho, stock, FEFO y concurrencia (P5-11 a P5-21) | 3113 |
| `tests/modulo5.nota.test.js` | Nota de entrega PDF (P5-29) | 3114 |
| `tests/modulo5.catalogo.test.js` | Categoria/unidad con productos solo en pedidos (P5-31), espera de bloqueo del PUT con pedido en curso (P5-31b/c/d) y FK/CHECK de movimientos (P5-30) | 3115 |
| `tests/modulo5.repartidor.test.js` | Entregas del repartidor (P5-02, P5-03, P5-09, P5-22 a P5-28, P5-32) | 3110 |
| `tests/modulo5.limpieza.test.js` | Rendimiento < 3 s (P5-33) y limpieza E2E con despachos (P5-34) | 3116 |

P5-30 (FK y CHECK de movimientos) esta en `tests/modulo5.catalogo.test.js` (transaccion con ROLLBACK); P5-35 (regresion de los modulos 1 a 4) es `npm test` completo.

## Limpieza de datos E2E (`npm run limpiar:e2e`)

Script `scripts/limpiar-datos-e2e.js`. En una sola transaccion borra, en este orden: `movimientos_inventario` cuyo `referencia_id` sea un
pedido E2E, `pedido_estados`, `pedido_detalle` y `pedidos` (los de una tienda `E2E ` o con alguna linea de un producto E2E),
`asignaciones_ruta` de rutas `E2E ` (si una de ellas tiene un pedido REAL, la limpieza se aborta con un error, se revierte todo y sale con codigo 1), `clientes` y `rutas` cuyo nombre empiece por `E2E `
(tiendas reales en una ruta E2E quedan sin ruta), y `movimientos_inventario`, `lotes`, `productos`, `categorias` y `unidades_medida`
cuyo producto, categoria o unidad tenga un nombre que empiece por `E2E `. Limitacion: los movimientos de un pedido E2E sobre un producto
NO E2E (tienda E2E con producto real) tambien se borran, pero el stock de ese producto real NO se restaura; la limpieza esta pensada
para datos E2E. Un pedido real con un producto E2E tambien se borra.
No toca `usuarios`. Imprime solo los conteos borrados por tabla y sale con codigo 0 si todo va bien o 1 si falla
(la transaccion se revierte). Usa la conexion de `.env`. Pensado para el `globalTeardown` de Playwright del panel;
tambien puede importarse: `require('./scripts/limpiar-datos-e2e').limpiar()`.
