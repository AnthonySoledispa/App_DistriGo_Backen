# DistriGO - Backend

API REST (Node.js + Express + MySQL). Ver `AGENTES.md` para el contexto del proyecto.

## Comandos

- `npm start`: arranca la API (usa `.env`, ver `.env.example`).
- `npm test`: pruebas de los modulos 1 a 6 (secuenciales; cada suite HTTP levanta su propio servidor). Ver "Pruebas del Modulo 4", "Pruebas del Modulo 5" y "Pruebas del Modulo 6".
- `npm run crear-admin`: crea el primer administrador.
- `npm run limpiar:e2e`: borra los datos de pruebas E2E del panel (ver abajo).

## Base de datos

Scripts en `database/`, en este orden y **siempre con root** (un administrador de MySQL). Nunca con `distrigo_app`: ese usuario
solo tiene `SELECT, INSERT, UPDATE, DELETE` (lo crea el `00`) y no puede crear, cambiar ni borrar tablas.

| Orden | Script | Que hace |
|---|---|---|
| 1 | `00_usuario_bd.sql` | Base `distrigo` y usuario `distrigo_app` con permisos solo de datos |
| 2 | `01_schema_modulo1.sql` a `04_schema_modulo4.sql` | Modulos 1 a 4 |
| 3 | `05_schema_modulo5.sql` | Modulo 5 (despachos y rutas) |
| 4 | `06_schema_modulo6.sql` | Modulo 6: tabla `pagos` y relleno del contado ya entregado |
| 5 | `06b_ajustes_modulo6.sql` | `comprobante` y un solo contado valido por pedido (ALTER TABLE: con respaldo previo) |
| 6 | `06c_comprobantes_archivo.sql` | Plan R2: tabla nueva `comprobantes_archivo` (no toca `pagos`) |
| 7 | `07_dispositivos.sql` | Plan Firebase: tabla nueva `dispositivos` (token FCM por sesion; no toca `usuarios` ni `sesiones`) |

Todos son idempotentes. CREATE/ALTER TABLE confirman solos (no se deshacen con ROLLBACK). Para deshacer el 06c existe
`06c_revertir.sql` (y para el 07, `07_revertir.sql`): borra la tabla solo si esta vacia; si tiene filas, no cambia nada y muestra un aviso.
Ejemplo: `Get-Content -Raw .\database\06c_comprobantes_archivo.sql | & C:\xampp\mysql\bin\mysql.exe -u root`.

`npm test` necesita la base con todos estos scripts aplicados: sin el 06c, la suite `tests/r2.esquema.test.js` falla con
"Falta la tabla comprobantes_archivo: ejecute database/06c_comprobantes_archivo.sql", y sin el 07, `tests/dispositivos.esquema.test.js`
falla con "Falta la tabla dispositivos: ejecute database/07_dispositivos.sql" (las demas no dependen de ellos).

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

## Modulo 6: ventas y cobros

Requiere ejecutar `database/06_schema_modulo6.sql` (tabla `pagos` y relleno del pago de contado de los pedidos al contado ya
entregados) y despues `database/06b_ajustes_modulo6.sql` (columna `comprobante` y un solo pago de contado valido por pedido).
Confirmar una entrega al contado exige siempre el `cobro` por el total (sin el, 400 en `cobro`). La variable de transicion
`COBRO_CONTADO_OBLIGATORIO` se retiro en F8: si aun esta en su `.env`, borrela (el servidor la ignora).

Reglas:
- Un pago pertenece siempre a un pedido. Nunca se borra: el administrador lo anula con motivo (quien, cuando y motivo quedan guardados).
  Los pagos de contado no se anulan.
- Saldo de la tienda (RF-41) = pedidos a credito no cancelados (pendiente, despachado y entregado) menos sus pagos validos. Un abono
  libera credito al momento (RB-02).
- Abono del administrador: solo a pedidos a credito ya entregados, monto > 0 con 2 decimales como maximo y <= saldo del pedido
  (409 `ABONO_EXCEDE_SALDO`, RF-42), fecha no futura ni anterior al dia de la entrega. Transferencia exige `comprobante`.
- El repartidor ve solo el cobro de ESE pedido (total, cobrado, por cobrar), nunca el saldo, el limite ni el credito de la tienda.
- Orden de bloqueos: toda operacion que toca pagos bloquea primero el pedido; ninguna bloquea cliente ni productos (sin deadlocks con
  crear o despachar pedidos).

| Metodo y ruta | Rol | Errores principales |
|---|---|---|
| `GET /api/pagos?desde=&hasta=&cliente_id=&pedido_id=&cobrado_por=&tipo=&metodo=&estado=&pagina=&limite=` | administrador | 400. Devuelve `{items, total, pagina, limite, resumen:{total_valido}}` (sin anulados) |
| `GET /api/pagos/:id` | administrador | 400, 404 `PAGO_NO_ENCONTRADO` |
| `POST /api/pagos` (`{pedido_id, monto, fecha_pago?, metodo?, comprobante?, observacion?}`) | administrador | 400, 404 `PEDIDO_NO_ENCONTRADO`, 409 `PEDIDO_NO_ABONABLE`, 409 `ABONO_EXCEDE_SALDO`. 201 `{pago, pedido, tienda}` |
| `PATCH /api/pagos/:id/anular` (`{motivo}`, 3 a 255) | administrador | 400, 404, 409 `PAGO_YA_ANULADO`, 409 `PAGO_NO_ANULABLE` (contado) |
| `GET /api/cuentas-por-cobrar?buscar=&ruta_id=&estado=&incluir_sin_saldo=&orden=saldo\|antiguedad\|nombre` | administrador | 400. Saldo exigible (entregados) y por entregar, antiguedad y ultimo pago |
| `GET /api/cuentas-por-cobrar/:id` | administrador | 400, 404 `CLIENTE_NO_ENCONTRADO`. Tienda, pedidos con saldo y 10 pagos recientes |
| `PATCH /api/repartidor/entregas/:id/confirmar` (`{observacion?, cobro?:{monto, metodo?, comprobante?}}`) | repartidor | lo del M5 + 400 en `cobro.*`, 409 `ABONO_EXCEDE_SALDO`, 409 `COBRO_YA_REGISTRADO` |
| `GET /api/repartidor/entregas/:id` y `GET /api/repartidor/ruta-hoy` | repartidor | la entrega trae `cobro`; el resumen trae `cobrado_hoy` (sus pagos validos de hoy) |
| `GET /api/pedidos/:id` | administrador | el detalle trae `cobro: {total, pagado, saldo, abonable, pagos}` |

No hay PUT ni DELETE en `/api/pagos`: 404 `ENDPOINT_NO_ENCONTRADO`.

Flujo de cobro:
1. Contado: el repartidor confirma la entrega con `cobro.monto` = total. Entrega y pago van en la misma transaccion; si el cobro
   falla, el pedido sigue despachado y no queda pago.
2. Credito: al confirmar puede registrar un abono opcional (<= total). El resto lo abona despues el administrador en `POST /api/pagos`.
3. Un abono mal registrado se anula (`PATCH /api/pagos/:id/anular`) y se registra de nuevo.

## Pruebas del Modulo 6

Requieren BD con los scripts 00 a 06b y `TEST_ADMIN_*` en `.env` (los repartidores son temporales).

| Archivo | Que prueba | Puerto |
|---|---|---|
| `tests/modulo6.unit.test.js` | Validadores de cobros, regla de cobro de contado | sin servidor |
| `tests/modulo6.modelos.test.js` | Modelo `pago` (transaccion con ROLLBACK) | sin servidor |
| `tests/modulo6.saldo.test.js` | Saldo real, RB-02 y bloqueos pedido/abono | sin servidor |
| `tests/modulo6.servicio.test.js` | Servicio de cobros y concurrencia (P6-03 a P6-12, P6-20 a P6-22, P6-26, P6-27) | sin servidor |
| `tests/modulo6.esquema.test.js` | CHECK, FK y relleno idempotente del script 06 (P6-30, P6-31; transaccion con ROLLBACK, sin DDL) | sin servidor |
| `tests/modulo6.limpieza.test.js` | Limpieza E2E con pagos (P6-32) | sin servidor |
| `tests/modulo6.pagos.test.js` | `/pagos` y `/cuentas-por-cobrar`, permisos y reglas por endpoint (P6-01 a P6-12, P6-16 a P6-18) | 3117 |
| `tests/modulo6.cuentas.test.js` | Saldo real en tiendas y compras (P6-13 a P6-15), concurrencia con pedidos y despachos (P6-29), rendimiento < 3 s (P6-33) | 3118 |
| `tests/modulo6.repartidor.test.js` | Cobro al confirmar, `cobro` en entregas y pedidos, `cobrado_hoy` (P6-19 a P6-25, P6-28) | 3119 |

P6-34 (regresion de los modulos 1 a 5) es `npm test` completo.

## Reportes (Modulo 7)

Requiere ejecutar `database/08_plazo_credito.sql` (columna `clientes.plazo_credito_dias`, 0 a 90 dias, por defecto 0 = sin plazo;
`database/08_revertir.sql` la quita). Todo `/api/reportes` es solo de administrador (RNF-01): el repartidor recibe 403
`ACCESO_DENEGADO` y sin sesion 401. Filtros invalidos: 400 `VALIDACION` con `errores` por campo (tambien en los PDF).

| Metodo y ruta | Que devuelve |
|---|---|
| `GET /api/reportes/inicio` | RF-50, tarjetas del panel: `ventas_hoy {total, pedidos}`, `pedidos {pendientes, despachados}`, `stock_bajo {cantidad, criticos[5]}`, `por_cobrar {total, exigible, vencido, tiendas}` |
| `GET /api/reportes/ventas?agrupar=tienda\|producto\|ruta&desde=&hasta=&ruta_id=&cliente_id=&categoria_id=` | RF-45, `{filtros, items, totales}`. `agrupar` es obligatorio; `categoria_id` solo con `agrupar=producto` |
| `GET /api/reportes/mas-vendidos?desde=&hasta=&limite=5..50&criterio=monto\|cantidad` | RF-48, top 10 por monto por defecto |
| `GET /api/reportes/stock?categoria_id=&estado=activo\|inactivo\|todos&solo_bajo=&buscar=` | RF-46, estado `agotado`/`bajo`/`normal`, valor a precio de venta y lote mas proximo a vencer |
| `GET /api/reportes/cuentas-por-cobrar?ruta_id=&buscar=` | RF-47, lo de `/cuentas-por-cobrar` (misma formula de saldo) mas vencimiento y antiguedad en tramos |
| `GET /api/reportes/<ventas\|mas-vendidos\|stock\|cuentas-por-cobrar>/pdf?<mismos filtros>` | RF-49, `application/pdf` con `Content-Disposition: attachment` y `Cache-Control: no-store` |

Reglas:
- **Que cuenta como venta (D7-1):** pedidos `entregado`, en el dia de su entrega en hora de Ecuador (`entregado_en` esta en UTC;
  el dia empieza a las 05:00 UTC). Pendientes, despachados y cancelados no cuentan. Las ventas usan el precio congelado del pedido.
- **Ruta de la venta (D7-2):** la de la asignacion con la que se despacho; los pedidos sin asignacion (datos antiguos) van a "Sin ruta".
- **Montos (D7-3):** total, contado, credito y numero de pedidos. Lo cobrado va en cuentas por cobrar. Los totales se suman en centavos.
- **Rango (D7-5):** por defecto del dia 1 del mes actual a hoy; `desde <= hasta`, sin fechas futuras y maximo 366 dias.
- **Plazo de credito (D7-7 B):** `plazo_credito_dias` se envia al crear (`POST /clientes`) y editar (`PUT /clientes/:id`) una tienda y sale en su
  ficha. Fecha limite de un pedido a credito entregado = dia de entrega + plazo. En `/reportes/cuentas-por-cobrar`, cada tienda trae
  `saldo_vencido`, `dias_vencido_max`, `antiguedad` y `pedidos` (con `fecha_limite` y `dias_vencido`), y la respuesta trae `antiguedad`
  global en los tramos `sin_plazo`, `al_dia`, `de_1_a_15`, `de_16_a_30` y `mas_de_30`. La nota de entrega (PDF y datos) trae
  "Pagar hasta: dd/mm/aaaa" solo en pedidos a credito con plazo > 0. No bloquea pedidos nuevos: eso sigue siendo el limite de credito.
- **PDF:** se genera en el backend con `pdfkit` (cabecera con filtros, quien y cuando lo genero, tabla con encabezado repetido, fila de
  totales y "Pagina i de n"). Nombre: `reporte-ventas-tienda-2026-12-01_2026-12-07.pdf`.

### Pruebas del Modulo 7

Requieren BD con los scripts 00 a 08 y `TEST_ADMIN_*` en `.env`. Los datos de prueba llevan la marca `T<ejecucion>` y se borran al final.

| Archivo | Que prueba | Puerto |
|---|---|---|
| `tests/modulo7.unit.test.js` | Filtros, totales en centavos, estado del stock, vencimiento, plazo de la tienda, "Pagar hasta" y PDF multipagina | sin servidor |
| `tests/modulo7.esquema.test.js` | Columna `plazo_credito_dias`, su CHECK 0 a 90 y el valor por defecto (transaccion con ROLLBACK, sin DDL) | sin servidor |
| `tests/modulo7.reportes.test.js` | CA-08 con datos conocidos: ventas por tienda, ruta y producto, mas vendidos, stock, cuentas por cobrar, bordes de medianoche, ruta de la asignacion, precio congelado, permisos, filtros, PDF e inicio | 3140 |

## Archivo del comprobante (Cloudflare R2 o almacenamiento local S3)

Plan en `Planes/r2-comprobantes.md` (fases R2-1 a R2-6 hechas): backend, tabla `comprobantes_archivo` (script `06c`, ver
"Base de datos"), panel (abono con archivo y "Ver comprobante") y app (foto al confirmar). Dependencias: `@aws-sdk/client-s3`
y `@aws-sdk/s3-request-presigner`. Funciona con cualquier almacenamiento que hable el protocolo S3: Cloudflare R2 en
produccion o **SeaweedFS en la PC** para desarrollo (ver "Almacenamiento local sin Cloudflare").

Variables de `.env` (ver `.env.example`): `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` (las 4 juntas
o ninguna), `R2_COMPROBANTE_MAX_MB` (5 por defecto, 1 a 10) y `R2_ENDPOINT` (opcional; por defecto el de la cuenta).
- Sin ninguna, la funcion queda apagada: lo de archivo responde 503 `ALMACENAMIENTO_NO_CONFIGURADO` y lo demas sigue igual.
- A medias o con un valor invalido, el servidor no arranca y dice que variable falta (nunca imprime los valores).
- Bucket privado. El backend firma URL de 5 minutos: de subida (PUT, con `Content-Type` y `Content-Length` firmados, JPG/PNG/PDF)
  y de lectura. Los bytes no pasan por el backend. Las URL firmadas no se escriben en los logs.
- El cliente S3 usa `requestChecksumCalculation: 'WHEN_REQUIRED'`: con el valor por defecto del SDK la URL de subida llevaba
  `x-amz-checksum-crc32` de un cuerpo vacio y el almacenamiento rechazaba el archivo con 400 `BadDigest` (lo encontro la prueba
  real de R2-6; el R2 simulado de las pruebas no revisa checksums). `tests/r2.unit.test.js` lo comprueba.

### Almacenamiento local sin Cloudflare (SeaweedFS)

Cloudflare pide registrar un medio de pago para activar R2, aunque se use el plan gratuito. Para desarrollo y demos se usa
**SeaweedFS 4.54** (Apache 2.0, gratuito, sin cuenta), que habla S3 en `http://127.0.0.1:8333`. Esta en
`Proyecto_DistriGO/SeaweedFS/` (fuera de los repositorios): `bin/weed.exe` (zip oficial `windows_amd64.zip` de
github.com/seaweedfs/seaweedfs/releases, MD5 verificado), `iniciar-seaweedfs.ps1` y `datos/` (archivos y configuracion).
MinIO ya no publica binarios de su edicion gratuita (solo codigo fuente desde 2025), por eso no se usa.

1. En el `.env` del backend (valores inventados por usted; nunca en git ni en el chat):
   ```
   R2_ACCOUNT_ID=00000000000000000000000000000000
   R2_ACCESS_KEY_ID=<usuario>
   R2_SECRET_ACCESS_KEY=<contrasena de 16 o mas caracteres>
   R2_BUCKET=distrigo-comprobantes
   R2_ENDPOINT=http://127.0.0.1:8333
   ```
   `R2_ACCOUNT_ID` no se usa con SeaweedFS, pero debe tener 32 caracteres hexadecimales.
2. Arranque SeaweedFS (deje la terminal abierta; Ctrl+C lo detiene):
   `powershell -ExecutionPolicy Bypass -File ..\SeaweedFS\iniciar-seaweedfs.ps1`.
   El script lee las 3 claves del `.env` sin mostrarlas, arma `datos\s3.json`, escucha solo en 127.0.0.1 y permite CORS
   para el panel (5173) y la app web (5175).
3. Solo la primera vez, cree el bucket (con SeaweedFS corriendo), desde esta carpeta:
   ```
   node -e "const e=require('./src/config/env').r2;const {S3Client,CreateBucketCommand}=require('@aws-sdk/client-s3');new S3Client({region:'auto',endpoint:e.endpoint,forcePathStyle:true,credentials:{accessKeyId:e.accessKeyId,secretAccessKey:e.secretAccessKey}}).send(new CreateBucketCommand({Bucket:e.bucket})).then(()=>console.log('bucket creado'),x=>console.log(x.name))"
   ```
4. Reinicie el backend. Si SeaweedFS no esta corriendo, adjuntar un archivo responde 503 `ALMACENAMIENTO_NO_DISPONIBLE`
   (lo demas funciona igual). Para la app en el telefono por USB agregue `adb reverse tcp:8333 tcp:8333`.

Para pasar a Cloudflare R2 mas adelante: cree el bucket privado, un token **Object Read & Write** solo para ese bucket y la
regla CORS (`Planes/r2-comprobantes.md`, seccion 6), ponga sus valores en las 4 variables y deje `R2_ENDPOINT` vacio.

Endpoints (las URL firmadas se responden con `Cache-Control: no-store`):

| Metodo y ruta | Rol | Que hace |
|---|---|---|
| `POST /api/repartidor/entregas/:id/comprobante` | repartidor | `{tipo_mime, tamano_bytes}`. Solo SU entrega, despachada y confirmable hoy. 201 `{llave, url_subida, metodo: 'PUT', cabeceras, expira_en, tipo_mime, tamano_bytes}` |
| `POST /api/pagos/comprobante` | admin | `{pedido_id, tipo_mime, tamano_bytes}`. Pedido a credito entregado. Misma respuesta |
| `GET /api/pagos/:id/comprobante` | admin | `{url_lectura, tipo_mime, expira_en}` (5 min, inline); 404 `COMPROBANTE_NO_ENCONTRADO` si el pago no tiene archivo |

- El cliente sube el archivo con `PUT url_subida` enviando las `cabeceras` tal cual; despues envia la `llave` en
  `cobro.archivo` (confirmar entrega) o `archivo` (POST /pagos). Es opcional y solo con `metodo = 'transferencia'`
  (el numero de comprobante sigue siendo obligatorio).
- Antes de la transaccion se verifica: que la llave sea del mismo usuario y pedido, siga pendiente y tenga menos de 1 hora;
  en R2, el **tamano real** igual al registrado y los **primeros bytes** (JPEG `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`,
  PDF `%PDF`). Si el contenido no coincide, el objeto se **borra de R2** y del registro, y responde 400 en `cobro.archivo`;
  la entrega o el abono no se registran. Si R2 no responde: 503 `ALMACENAMIENTO_NO_DISPONIBLE` y nada cambia.
- Dentro de la transaccion se vincula al pago (409 `COMPROBANTE_YA_USADO` si otro pago lo tomo). Un pago anulado conserva
  su archivo. Los pagos (detalle, listado y seccion cobro del pedido) traen `tiene_archivo`, nunca la URL.
- `npm run limpiar:comprobantes` (con `--simular` solo cuenta): borra de R2 y de la BD los archivos pendientes de mas de 24 h.
  Nunca toca los vinculados. Sin R2 configurado y con huerfanos, no borra nada y sale con codigo 1.
- `npm run limpiar:e2e` borra los registros de `comprobantes_archivo` de pedidos E2E antes que sus pagos.

| Archivo | Que prueba | Puerto |
|---|---|---|
| `tests/r2.unit.test.js` | Tipo, tamano y llave del archivo; variables `R2_*`; URL firmadas; HEAD/DELETE contra un R2 simulado | sin servidor ni BD |
| `tests/r2.http.test.js` | Subida firmada, contenido real (tamano y firma) con borrado si no coincide, vinculo al confirmar y al abonar, lectura solo admin, R2 caido, huerfanos y limpieza E2E, con un R2 simulado (`R2_ENDPOINT`) | 3120 (con R2), 3121 (sin R2) |
| `tests/r2.esquema.test.js` | Tabla `comprobantes_archivo`: llaves unicas, CHECK, FK RESTRICT, un archivo por pago (ROLLBACK al final). Requiere el 06c | sin servidor |

## Notificaciones push (Firebase Cloud Messaging) — plan Firebase

Avisos al repartidor cuando se le despacha un pedido o se le asigna, reasigna o quita una ruta. Plan gratuito Spark, sin tarjeta. **Apagadas por defecto**: sin configurar, el backend funciona igual.

**Activarlas (una vez por PC):**
1. En `console.firebase.google.com`, cree un proyecto (plan Spark; sin Google Analytics) y agregue una app **Android** con el paquete
   `ec.edu.espam.distrigo_repartidor`. Descargue `google-services.json` a `App-Distribucion-Frontend/android/app/`.
2. Configuracion del proyecto → **Cuentas de servicio** → **Generar nueva clave privada**. Guarde el archivo como
   `Proyecto_DistriGO/secretos/firebase-admin.json` (fuera de los repositorios; nunca en git ni en un chat).
3. En `.env`: `FIREBASE_CREDENCIALES=../secretos/firebase-admin.json` y reinicie el backend.
4. Compile la app con ese `google-services.json` (ver el README de la app). Probado de punta a punta en un Honor con
   Android 15 (M30): app abierta, en segundo plano, cerrada y despues del logout.

Al arrancar en modo firebase, `firebase-admin` muestra el aviso "The `fromJSON` method is deprecated": viene de su libreria
interna de autenticacion de Google, no de este codigo, y no afecta el envio.

| Variable | Uso |
|---|---|
| `FIREBASE_CREDENCIALES` | Ruta al JSON de la cuenta de servicio (relativa a esta carpeta o absoluta), p. ej. `../secretos/firebase-admin.json`. Vacia = apagadas |
| `NOTIFICACIONES_REGISTRO` | Solo pruebas: en vez de enviar, escribe una linea JSON por aviso en ese archivo. Tiene prioridad sobre la anterior |

- La clave **nunca** va dentro del repositorio: `.gitignore` excluye `secretos/`, `*firebase-admin*.json` y `*-firebase-adminsdk-*.json`.
  Si la ruta no existe, no es JSON o no es una cuenta de servicio, el backend no arranca y dice cual es el problema sin mostrar la clave.
- `src/services/notificaciones.service.js` arma los mensajes (numero de pedido, tienda, ruta y fecha; **nunca montos**),
  agrupa los avisos del mismo dia con la etiqueta `ruta-<fecha>` y devuelve los tokens que FCM rechaza para borrarlos.
  Nunca lanza: un fallo de envio solo queda en el log, que muestra solo los ultimos 6 caracteres de cada token.
- Modo registro: un token que empieza con `token-invalido` se reporta como rechazado y uno con `falla-envio` simula un fallo.

| Metodo y ruta | Rol | Que hace |
|---|---|---|
| `PUT /api/repartidor/dispositivo` | repartidor | `{token, plataforma?: 'android'}`. Guarda el token FCM en la sesion actual (reemplaza el anterior de esa sesion; si el token era de otra sesion, pasa a esta). 200 `{registrado: true, plataforma}`, sin devolver el token. 400 si el token esta vacio, pasa de 512 caracteres o tiene caracteres fuera de `A-Z a-z 0-9 _ : . -` |
| `DELETE /api/repartidor/dispositivo` | repartidor | Borra el token de la sesion actual (la app lo llama antes del logout). 200 `{borrado: true/false}` |

| Evento | A quien | Aviso |
|---|---|---|
| `POST /api/pedidos/:id/despachar` | repartidor de la asignacion | "Nuevo pedido para hoy" (u "para el dd/mm") · "PED-000123 · Tienda · Ruta X" |
| `POST /api/asignaciones` | repartidor asignado | "Ruta asignada" · "Ruta X para hoy" |
| `PATCH /api/asignaciones/:id` (otro repartidor) | nuevo / anterior | "Ruta asignada" con las entregas pendientes / "Ruta reasignada" |
| `DELETE /api/asignaciones/:id` | quien la tenia | "Ruta retirada" |

- Se envian **despues del commit** y sin esperarlos: la respuesta no cambia ni falla si Firebase no responde.
- Solo para fechas de hoy en adelante (reasignar entregas atrasadas no avisa) y solo a sesiones abiertas y no vencidas
  de usuarios activos (la inactividad de 30 min no importa). Los tokens que FCM rechaza se borran.

| Archivo | Que prueba | Puerto |
|---|---|---|
| `tests/dispositivos.esquema.test.js` | Tabla `dispositivos`: un token por sesion y un dueno por token, token en `ascii_bin`, CHECK del token, FK CASCADE (ROLLBACK al final). Requiere el 07 | sin servidor |
| `tests/notificaciones.http.test.js` | PUT/DELETE del dispositivo (mover, reemplazar, validar, 403/401) y avisos al despachar, crear, cambiar y eliminar asignaciones: destinatario y texto, nada por dias pasados ni a sesiones cerradas o vencidas, borrado de tokens rechazados, despacho 200 aunque falle el envio. Requiere el 07 | 3130 (modo registro) |
| `tests/notificaciones.unit.test.js` | Variables `FIREBASE_*` (apagado, valida, errores sin filtrar la clave, prioridad del registro), token, textos sin montos, fechas vigentes, forma del mensaje a FCM, envio en modo registro y fallos que no lanzan | sin servidor ni BD |

## Limpieza de datos E2E (`npm run limpiar:e2e`)

Script `scripts/limpiar-datos-e2e.js`. En una sola transaccion borra, en este orden: `pagos` de los pedidos E2E, `movimientos_inventario` cuyo `referencia_id` sea un
pedido E2E, `pedido_estados`, `pedido_detalle` y `pedidos` (los de una tienda `E2E ` o con alguna linea de un producto E2E),
`asignaciones_ruta` de rutas `E2E ` (si una de ellas tiene un pedido REAL, la limpieza se aborta con un error, se revierte todo y sale con codigo 1), `clientes` y `rutas` cuyo nombre empiece por `E2E `
(tiendas reales en una ruta E2E quedan sin ruta), y `movimientos_inventario`, `lotes`, `productos`, `categorias` y `unidades_medida`
cuyo producto, categoria o unidad tenga un nombre que empiece por `E2E `. Limitacion: los movimientos de un pedido E2E sobre un producto
NO E2E (tienda E2E con producto real) tambien se borran, pero el stock de ese producto real NO se restaura; la limpieza esta pensada
para datos E2E. Un pedido real con un producto E2E tambien se borra.
`limpiar()` no toca `usuarios`. Despues, en otra transaccion, `limpiarUsuarios()` borra los usuarios de las pruebas del panel
(correo `e2e.%@prueba.local`) que **no tengan historial** en ninguna tabla que apunte a `usuarios`: las columnas se leen de
`information_schema`, y cuentan tanto las FK RESTRICT (pedidos, pagos, movimientos, historial de estados) como las `SET NULL`
(quien creo una tienda, quien entrego un pedido...: la base dejaria borrar y vaciaria ese dato). Las sesiones (CASCADE) se
borran solas. Nunca borra `TEST_ADMIN_CORREO` ni `TEST_REPARTIDOR_CORREO`. Los que tienen historial se saltan y se cuentan en
`usuarios_con_historial`. **`--simular`** (`npm run limpiar:e2e -- --simular`) hace todo y al final revierte: muestra los conteos
sin cambiar nada. Imprime solo los conteos por tabla y sale con codigo 0 si todo va bien o 1 si falla (la transaccion se revierte).
Usa la conexion de `.env`. Pensado para el `globalTeardown` de Playwright del panel; tambien puede importarse:
`require('./scripts/limpiar-datos-e2e').limpiar()` y `.limpiarUsuarios()`. Prueba: `tests/limpieza.usuarios.test.js` (acotada a sus
propios usuarios con el parametro `patron`).
