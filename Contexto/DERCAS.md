# DERCAS: sistema de gestión de inventario, pedidos y distribución de productos para tiendas, con panel web y aplicación móvil

> Especificaciones, requerimientos y criterios de aceptación de software.
> Versión en Markdown del documento `DERCAS_Sistema_Distribucion.docx`, para leerlo en VS Code, GitHub y asistentes de IA.

- **Autor:** Anthony Jossue Soledispa Soledispa
- **Facilitador:** Ing. Alfonso Tomas Loor
- **Institución:** Escuela Superior Politécnica Agropecuaria de Manabí Manuel Félix López (ESPAM MFL)
- **Carrera y materia:** Computación, sexto semestre. Trabajo formativo de Desarrollo de Aplicaciones para Dispositivos Móviles
- **Lugar y fecha:** Calceta, noviembre 2026

# Control del documento

| **Versión** | **Fecha**  | **Descripción del cambio**                                                                                                      | **Responsable**   |
|-------------|------------|---------------------------------------------------------------------------------------------------------------------------------|-------------------|
| 1.0         | 05/11/2026 | Versión inicial DERCAS del sistema de gestión de inventario, pedidos y distribución con agentes de IA.                          | Anthony Soledispa |
| 1.1         | 22/11/2026 | Se incorpora el panel web de administración (AdminWeb): el administrador usa el panel web y el repartidor la app móvil Flutter. | Anthony Soledispa |
| 1.2         | 04/12/2026 | Se retira del alcance el Módulo 8 (agentes de IA). Quedan retirados RF-51 a RF-61, RNF-09, RB-07 a RB-10, CA-09 a CA-12 y TP-07 a TP-10; los demás identificadores no cambian. | Anthony Soledispa |

## Contenido

1. Introducción
2. Descripción del problema y propuesta de solución
3. Objetivos y alcance
4. Participantes y actores
5. Descripción general de la solución
6. Módulos y tareas de desarrollo
7. Requerimientos funcionales
8. Requerimientos no funcionales
9. Reglas de negocio y restricciones
10. Flujo general del proceso
11. Tecnologías y herramientas
12. Criterios de aceptación
13. Datos, integraciones y seguridad
14. Pruebas y validación
15. Riesgos y mitigaciones
16. Plan de trabajo por fases
17. Entregables
18. Aprobación del documento
19. Glosario y referencias

# 1. Introducción

DERCAS significa Documento de Especificaciones, Requerimientos y Criterios de Aceptación de Software. Este documento define qué debe hacer el sistema, quién lo utilizará, cuáles son sus restricciones y cómo se comprobará que la solución cumple lo acordado.

Aquí se aplica la metodología DERCAS al proyecto **sistema de gestión de inventario, pedidos y distribución de productos para tiendas**. El sistema sirve para cualquier tipo de producto de consumo (helados, bebidas, snacks, abarrotes, etc.). El caso de ejemplo para las pruebas y demostraciones es un distribuidor de helados.

**Aclaración importante:** el proyecto tiene tres partes, cada una en su propio repositorio: **Backend** (API REST en Node.js con MySQL), **Frontend** (aplicación móvil en Flutter para el repartidor) y **AdminWeb** (panel web para el administrador).

Es una propuesta inicial. El presupuesto y los detalles finales del alcance deben confirmarse antes de iniciar el desarrollo.

# 2. Descripción del problema y propuesta de solución

## 2.1. Situación actual / problema

Los distribuidores que abastecen a tiendas de barrio suelen llevar pedidos, entregas y cobros en cuadernos, WhatsApp o Excel. Esto provoca errores en los pedidos, pérdida de control del stock, productos vencidos sin detectar y cuentas por cobrar olvidadas.

## 2.2. Situación deseable

Contar con un sistema que centralice la información: cuánto producto hay en bodega, qué pidió cada tienda, qué se entregó, cuánto se cobró y cuánto se debe, con reportes que ayuden al administrador a decidir qué reponer, a quién cobrar y cómo ordenar las entregas.

## 2.3. Propuesta de solución

Desarrollar un sistema con tres partes: un **panel web (AdminWeb)** para el administrador, una **aplicación móvil en Flutter** para el repartidor y un **backend** propio con arquitectura cliente-servidor de tres capas (presentación, lógica de negocio y datos).

Para que el sistema sirva a cualquier producto, se aplican tres decisiones de diseño:

- Las **categorías** de productos y las **unidades de medida** son configurables (unidad, caja, litro, paquete).
- El **control de lotes y caducidad es opcional** y se activa solo en las categorías que lo necesitan.
- No hay campos fijos de un solo negocio: el nombre del negocio y los datos del distribuidor son configurables.

# 3. Objetivos y alcance

## 3.1. Objetivo general

Desarrollar un sistema (panel web, aplicación móvil y backend) que permita gestionar el inventario, los pedidos, las rutas de reparto y los cobros de un distribuidor de productos a tiendas, con reportes que apoyen la toma de decisiones.

## 3.2. Objetivos específicos

- Controlar el inventario de productos con alertas de stock bajo y de caducidad.
- Registrar tiendas clientes con ruta y límite de crédito, y tomar pedidos validando stock y crédito.
- Organizar las rutas de reparto por día y permitir al repartidor confirmar entregas y registrar cobros.
- Llevar el control de cobros: contado, crédito, abonos y saldos pendientes.
- Generar reportes de ventas, stock y cuentas por cobrar.

## 3.3. Alcance incluido

- Inicio de sesión con roles: el administrador en el panel web y el repartidor en la app móvil.
- Panel web de administración (AdminWeb) para el administrador.
- Aplicación móvil en Flutter para el repartidor (ruta del día, entregas y cobros).
- Registro y control de inventario de productos.
- Registro de tiendas clientes con dirección, ruta y límite de crédito.
- Toma de pedidos y generación de notas de entrega.
- Control de cobros: contado, crédito, abonos y saldos pendientes.
- Organización de rutas de reparto por día.
- Reportes de ventas, stock y cuentas por cobrar.

## 3.4. Fuera del alcance inicial

- Aplicación móvil para el administrador (el administrador usa el panel web).
- Facturación electrónica oficial conectada al SRI.
- Pagos en línea con tarjeta.
- GPS y seguimiento en tiempo real.
- Gestión de producción o compras a la fábrica.
- Agentes de IA o integración con modelos de lenguaje (retirado en la versión 1.2).

# 4. Participantes y actores

| **Actor**                                  | **Descripción**                                                                    | **Responsabilidades**                                                                                                                             |
|--------------------------------------------|------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------|
| **Administrador**                          | Dueño o encargado del negocio de distribución. Usa el panel web (AdminWeb).        | Configura el sistema, gestiona usuarios, productos, tiendas, pedidos, rutas, cobros y reportes.                                                   |
| **Repartidor**                             | Persona que entrega los pedidos en las tiendas. Usa la aplicación móvil (Flutter). | Consulta su ruta del día, confirma entregas y registra cobros.                                                                                    |
| **Tienda cliente**                         | Negocio que compra al distribuidor. Actor externo: no usa el sistema.              | Hace pedidos al administrador y paga al contado, a crédito o con abonos.                                                                          |

# 5. Descripción general de la solución

## 5.1. Arquitectura cliente-servidor de tres capas

| **Capa**                               | **Función**                                                                                                       | **Tecnología**                         |
|----------------------------------------|-------------------------------------------------------------------------------------------------------------------|----------------------------------------|
| **Presentación: panel web (AdminWeb)** | Interfaz web del administrador, usada desde el navegador de una computadora.                                      | HTML, CSS y JavaScript (por confirmar) |
| **Presentación: app móvil**            | Aplicación del repartidor, usada desde el celular.                                                                | Flutter (Dart)                         |
| **Lógica de negocio (backend)**        | API REST con patrón MVC. Valida stock y crédito, calcula totales y maneja seguridad y roles.                       | Node.js con Express                    |
| **Datos**                              | Base de datos relacional con las tablas del sistema.                                                              | MySQL                                  |

## 5.2. Esquema general

**Administrador → Login → Panel web (AdminWeb) → API REST (backend) → Base de datos MySQL**

**Repartidor → Login → App móvil (Flutter) → API REST (backend) → Base de datos MySQL**

Ni el panel web ni la app móvil hablan directamente con la base de datos: todo pasa por el backend. Así se protegen las claves y se aplican los permisos.

# 6. Módulos y tareas de desarrollo

El sistema se divide en siete módulos. Para cada uno se indican las tareas de desarrollo. Las pantallas del administrador se construyen en el panel web (AdminWeb) y las del repartidor en la app móvil (Flutter). Ambas se conectan con la misma API del backend.

### Módulo 1. Autenticación y usuarios

**Funcionalidades:** Inicio de sesión, roles y permisos, gestión de usuarios.

**Tareas:**

- Crear el proyecto del panel web (AdminWeb) y configurar su conexión con la API del backend.
- Crear el proyecto Flutter de la app móvil y configurar su conexión con la API del backend.
- Crear la tabla usuarios (id, nombre, correo, contraseña cifrada, rol, estado).
- Programar los endpoints de login y de gestión de usuarios.
- Cifrar contraseñas y generar token de sesión (JWT).
- Crear el middleware que verifica el token y el rol en cada petición.
- Diseñar la pantalla de login y la pantalla de gestión de usuarios.

### Módulo 2. Productos e inventario

**Funcionalidades:** Registrar productos y precios, entradas de mercadería, salidas por despacho, alerta de stock bajo, control de lotes y caducidad.

**Tareas:**

- Crear las tablas categorías, productos, movimientos de inventario y lotes.
- Programar el CRUD de categorías y productos.
- Programar las entradas de mercadería y los ajustes con motivo.
- Programar las alertas de stock mínimo y de caducidad próxima.
- Diseñar las pantallas de productos, entradas, movimientos y alertas.

### Módulo 3. Clientes (tiendas)

**Funcionalidades:** Registrar tiendas, dirección, contacto, ruta asignada, límite de crédito, historial de compras.

**Tareas:**

- Crear la tabla clientes.
- Programar el CRUD de tiendas con búsqueda por nombre o ruta.
- Calcular el saldo pendiente y el crédito disponible de cada tienda.
- Diseñar la lista de tiendas y la ficha de cada tienda con su historial.

### Módulo 4. Pedidos

**Funcionalidades:** Crear pedido por tienda, validar stock, estados del pedido.

**Tareas:**

- Crear las tablas pedidos, detalle de pedido e historial de estados.
- Programar la creación de pedidos con validación de stock y de crédito en una sola transacción.
- Programar los cambios de estado y su historial.
- Diseñar las pantallas de crear pedido y de lista de pedidos con filtros.

### Módulo 5. Despachos y rutas

**Funcionalidades:** Asignar tiendas a rutas por día, lista de entrega para el repartidor, confirmar entrega, nota de entrega.

**Tareas:**

- Crear las tablas rutas, tiendas por ruta y asignaciones de repartidor.
- Programar el despacho (asigna ruta, descuenta stock, cambia estado).
- Programar la lista de entregas del repartidor y la confirmación de entrega.
- Generar la nota de entrega en PDF.
- Construir en Flutter la pantalla Mi ruta de hoy.

### Módulo 6. Ventas y cobros

**Funcionalidades:** Generar nota de entrega, registrar pagos, manejar crédito, saldos por cobrar y abonos.

**Tareas:**

- Crear la tabla pagos.
- Programar el registro de pagos al contado, a crédito y abonos.
- Actualizar el saldo de la tienda con cada pago.
- Diseñar las pantallas de registro de cobro y de cuentas por cobrar.

### Módulo 7. Reportes

**Funcionalidades:** Ventas por tienda, producto o ruta, stock actual, cuentas por cobrar, productos más vendidos.

**Tareas:**

- Escribir las consultas SQL de cada reporte.
- Programar los endpoints de reportes con filtro por fechas.
- Crear el panel de inicio del administrador.
- Exportar reportes a PDF.
- Diseñar la pantalla de solicitud, resultado y aprobación.

# 7. Requerimientos funcionales

Cada requerimiento describe algo que el sistema debe hacer y se puede comprobar con una prueba. Prioridad: Alta (indispensable), Media (importante), Baja (deseable).

### Módulo 1. Autenticación y usuarios

| **ID** | **Requerimiento**                                                                                                                                                                                                                                                                         | **Prioridad** |
|--------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------------|
| RF-01  | El sistema deberá permitir iniciar sesión con correo y contraseña.                                                                                                                                                                                                                        | Alta          |
| RF-02  | Si las credenciales son incorrectas, el sistema deberá mostrar un mensaje de error sin indicar cuál dato falló.                                                                                                                                                                           | Alta          |
| RF-03  | El sistema deberá guardar las contraseñas cifradas, nunca en texto plano.                                                                                                                                                                                                                 | Alta          |
| RF-04  | Cada usuario deberá tener un rol: administrador o repartidor.                                                                                                                                                                                                                             | Alta          |
| RF-05  | El administrador deberá iniciar sesión en el panel web y llegar al panel principal. El repartidor deberá iniciar sesión en la app móvil y llegar a su pantalla Mi ruta de hoy. El panel web solo admitirá usuarios con rol administrador y la app móvil solo usuarios con rol repartidor. | Alta          |
| RF-06  | El backend deberá bloquear toda función que no corresponda al rol del usuario, aunque intente llamar a la función directamente.                                                                                                                                                           | Alta          |
| RF-07  | Solo el administrador podrá crear, editar, activar y desactivar usuarios. No habrá registro público.                                                                                                                                                                                      | Alta          |
| RF-08  | El sistema deberá permitir cerrar sesión y deberá cerrarla automáticamente tras un tiempo de inactividad configurable.                                                                                                                                                                    | Media         |

### Módulo 2. Productos e inventario

| **ID** | **Requerimiento**                                                                                                     | **Prioridad** |
|--------|-----------------------------------------------------------------------------------------------------------------------|---------------|
| RF-09  | El administrador podrá registrar un producto con nombre, categoría, unidad de medida, precio de venta y stock mínimo. | Alta          |
| RF-10  | El administrador podrá crear y editar categorías y unidades de medida.                                                | Alta          |
| RF-11  | El administrador podrá editar y desactivar productos. Un producto con movimientos no podrá eliminarse.                | Alta          |
| RF-12  | El administrador podrá registrar entradas de mercadería (producto, cantidad, fecha), lo que aumenta el stock.         | Alta          |
| RF-13  | El sistema deberá descontar el stock automáticamente cuando un pedido se despacha.                                    | Alta          |
| RF-14  | El sistema deberá mostrar el stock actual de cada producto.                                                           | Alta          |
| RF-15  | El sistema deberá mostrar una alerta cuando el stock de un producto sea igual o menor a su stock mínimo.              | Alta          |
| RF-16  | El sistema deberá permitir activar, por categoría, el control de lotes y fecha de caducidad.                          | Media         |
| RF-17  | El sistema deberá alertar sobre los lotes que caducan dentro de un número de días configurable.                       | Media         |
| RF-18  | El administrador podrá registrar ajustes de inventario con un motivo (daño, pérdida, merma).                          | Media         |
| RF-19  | El sistema deberá guardar y mostrar el historial de movimientos de inventario de cada producto.                       | Media         |

### Módulo 3. Clientes (tiendas)

| **ID** | **Requerimiento**                                                                                                         | **Prioridad** |
|--------|---------------------------------------------------------------------------------------------------------------------------|---------------|
| RF-20  | El administrador podrá registrar una tienda con nombre, contacto, teléfono, dirección, ruta asignada y límite de crédito. | Alta          |
| RF-21  | El administrador podrá editar y desactivar tiendas.                                                                       | Alta          |
| RF-22  | El sistema deberá permitir buscar tiendas por nombre o por ruta.                                                          | Media         |
| RF-23  | El sistema deberá mostrar, por cada tienda, su saldo pendiente y su crédito disponible.                                   | Alta          |
| RF-24  | El sistema deberá mostrar el historial de compras de cada tienda.                                                         | Media         |

### Módulo 4. Pedidos

| **ID** | **Requerimiento**                                                                                                          | **Prioridad** |
|--------|----------------------------------------------------------------------------------------------------------------------------|---------------|
| RF-25  | El administrador podrá crear un pedido eligiendo una tienda y los productos con sus cantidades.                            | Alta          |
| RF-26  | El sistema deberá validar el stock disponible y no aceptar el pedido si es insuficiente, indicando la cantidad disponible. | Alta          |
| RF-27  | Si el pedido es a crédito, el sistema deberá validar que no supere el límite de crédito de la tienda.                      | Alta          |
| RF-28  | El sistema deberá calcular automáticamente el subtotal de cada línea y el total del pedido.                                | Alta          |
| RF-29  | Un pedido tendrá los estados pendiente, despachado y entregado. Solo un pedido pendiente podrá cancelarse.                 | Alta          |
| RF-30  | El sistema deberá registrar cada cambio de estado con fecha, hora y usuario que lo hizo.                                   | Media         |
| RF-31  | El sistema deberá permitir filtrar los pedidos por estado, fecha y tienda.                                                 | Media         |

### Módulo 5. Despachos y rutas

| **ID** | **Requerimiento**                                                                                                                                                          | **Prioridad** |
|--------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------------|
| RF-32  | El administrador podrá crear rutas con un nombre y un día de visita.                                                                                                       | Alta          |
| RF-33  | El administrador podrá asignar tiendas a una ruta.                                                                                                                         | Alta          |
| RF-34  | El administrador podrá asignar un repartidor a una ruta para un día.                                                                                                       | Alta          |
| RF-35  | El administrador podrá despachar un pedido pendiente: se asigna la ruta, se descuenta el stock y el estado pasa a despachado.                                              | Alta          |
| RF-36  | El repartidor solo deberá ver la lista de entregas que le corresponden en el día.                                                                                          | Alta          |
| RF-37  | El repartidor podrá confirmar una entrega y el pedido pasará a entregado.                                                                                                  | Alta          |
| RF-38  | El sistema deberá generar una nota de entrega con número, fecha, tienda, detalle de productos y total, descargable en PDF desde el panel web y visible desde la app móvil. | Alta          |

### Módulo 6. Ventas y cobros

| **ID** | **Requerimiento**                                                                          | **Prioridad** |
|--------|--------------------------------------------------------------------------------------------|---------------|
| RF-39  | El sistema deberá permitir indicar si un pedido se paga al contado o a crédito.            | Alta          |
| RF-40  | El sistema deberá permitir registrar un pago o abono con monto, fecha y usuario que cobró. | Alta          |
| RF-41  | El sistema deberá actualizar el saldo pendiente de la tienda después de cada pago.         | Alta          |
| RF-42  | El sistema no deberá aceptar un abono mayor al saldo pendiente.                            | Alta          |
| RF-43  | El administrador podrá consultar las cuentas por cobrar de cada tienda.                    | Alta          |
| RF-44  | El repartidor podrá registrar el cobro al momento de confirmar la entrega.                 | Media         |

### Módulo 7. Reportes

| **ID** | **Requerimiento**                                                                                                                    | **Prioridad** |
|--------|--------------------------------------------------------------------------------------------------------------------------------------|---------------|
| RF-45  | El sistema deberá generar reportes de ventas por tienda, por producto y por ruta, en un rango de fechas.                             | Alta          |
| RF-46  | El sistema deberá generar el reporte de stock actual.                                                                                | Alta          |
| RF-47  | El sistema deberá generar el reporte de cuentas por cobrar.                                                                          | Alta          |
| RF-48  | El sistema deberá mostrar los productos más vendidos.                                                                                | Media         |
| RF-49  | El panel web deberá permitir exportar los reportes a PDF.                                                                            | Media         |
| RF-50  | El panel de inicio del administrador deberá mostrar ventas del día, pedidos pendientes, productos con stock bajo y total por cobrar. | Media         |

*Los RF-51 a RF-61 pertenecían al Módulo 8 (agentes de IA), retirado en la versión 1.2.*

# 8. Requerimientos no funcionales

| **ID**                    | **Requerimiento**                                                                                                                                                                 | **Criterio verificable propuesto**                                                               |
|---------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|--------------------------------------------------------------------------------------------------|
| **RNF-01 Seguridad**      | El acceso a cada función deberá estar restringido según el rol.                                                                                                                   | Un repartidor que intente abrir una función de administrador recibe un error de acceso denegado. |
| **RNF-02 Privacidad**     | Cada usuario verá solo la información que necesita para su trabajo.                                                                                                               | El repartidor no ve contraseñas, claves ni el saldo o crédito de las tiendas.                    |
| **RNF-03 Trazabilidad**   | Pedidos y pagos tendrán identificador e historial.                                                                                                                                | Se puede consultar quién hizo cada cambio y cuándo.                                              |
| **RNF-04 Mantenibilidad** | Código organizado por capas (modelo, vista, controlador).                                                                                                                         | Se puede cambiar una capa sin reescribir las demás.                                              |
| **RNF-05 Usabilidad**     | La app móvil tendrá pantallas pensadas para el celular y botones de tamaño cómodo. El panel web se adaptará a pantallas de computadora. Ambos mostrarán mensajes claros de error. | El repartidor completa una entrega en pocos toques.                                              |
| **RNF-06 Compatibilidad** | La app móvil funcionará en teléfonos Android actuales y el panel web en navegadores actuales.                                                                                     | Pruebas correctas en el emulador de Android, en un teléfono real y en Chrome, Edge y Firefox.    |
| **RNF-07 Robustez**       | Se manejarán fallos de la base de datos y de la conexión.                                                                                                                         | Un fallo se registra y el sistema informa que la tarea no se completó.                           |
| **RNF-08 Rendimiento**    | Las pantallas principales responderán con rapidez. Umbral propuesto: menos de 3 segundos con datos de prueba.                                                                     | Medición con Postman y con las aplicaciones durante las pruebas.                                 |

*RNF-09 (costo de IA) fue retirado en la versión 1.2.*

# 9. Reglas de negocio y restricciones

- **RB-01:** no se puede despachar un pedido si no hay stock suficiente. El stock nunca puede quedar negativo.
- **RB-02:** un pedido a crédito no puede superar el crédito disponible de la tienda.
- **RB-03:** un abono no puede ser mayor que el saldo pendiente.
- **RB-04:** solo el administrador puede crear usuarios, productos, tiendas y rutas.
- **RB-05:** un producto con movimientos de inventario no se elimina, solo se desactiva.
- **RB-06:** solo un pedido en estado pendiente puede cancelarse.
- **RB-11:** el sistema no guarda contraseñas ni claves de API en texto plano.
- **RB-12:** cuando faltan datos esenciales, el sistema pide aclaración o declara sus supuestos.

*RB-07 a RB-10 (reglas de los agentes de IA) fueron retiradas en la versión 1.2.*

# 10. Flujo general del proceso

## 10.1. Cómo comienza: configuración inicial

1. El administrador inicia sesión en el panel web (el primer usuario administrador se crea al instalar el sistema).
2. Crea los usuarios repartidores.
3. Configura las categorías de productos y las unidades de medida.
4. Registra los productos con su precio y el stock inicial.
5. Registra las tiendas con dirección, contacto, ruta y límite de crédito.
6. Crea las rutas de reparto y los días de visita.

## 10.2. Operación diaria

**Login → Pedido → Validación de stock y crédito → Despacho → Ruta del repartidor → Entrega → Cobro → Reportes**

1. **Inicio de sesión:** el administrador entra al panel web y el repartidor a la app móvil, cada uno a su pantalla principal.
2. **Pedido:** el administrador crea el pedido de una tienda en el panel web. Estado: pendiente.
3. **Validación:** el sistema revisa stock y límite de crédito. Si algo falla, muestra el motivo y no deja continuar.
4. **Despacho:** el pedido se asigna a una ruta y a un repartidor, se descuenta el stock y se genera la nota de entrega. Estado: despachado.
5. **Ruta del día:** el repartidor ve en su celular las entregas que le tocan.
6. **Entrega:** el repartidor confirma la entrega en la app móvil. Estado: entregado.
7. **Cobro:** se registra el pago al contado o se deja a crédito. Los abonos reducen el saldo.
8. **Reportes:** el administrador consulta ventas, stock y cuentas por cobrar en el panel web.

# 11. Tecnologías y herramientas

| **Uso**                   | **Tecnología**                                                             | **Motivo**                                                             |
|---------------------------|----------------------------------------------------------------------------|------------------------------------------------------------------------|
| **Panel web (AdminWeb)**  | HTML, CSS y JavaScript (por confirmar)                                     | Interfaz web del administrador, desde el navegador de una computadora. |
| **App móvil**             | Flutter (lenguaje Dart)                                                    | Interfaz móvil del repartidor.                                         |
| **Conexión con la API**   | Paquete http o dio de Flutter                                              | Enviar y recibir datos del backend.                                    |
| **Sesión en el teléfono** | Paquete flutter_secure_storage                                             | Guardar el token de sesión de forma segura.                            |
| **Backend**               | Node.js con Express (patrón MVC)                                           | API REST sencilla que las dos interfaces consumen.                     |
| **Seguridad**             | bcrypt (contraseñas) y JWT (sesión)                                        | Cifrado de contraseñas y control de roles.                             |
| **Base de datos**         | MySQL                                                                      | Base de datos relacional para pedidos, stock y pagos.                  |
| **Reportes en PDF**       | Generación de PDF en el backend o paquetes de PDF de Flutter (por definir) | Notas de entrega y reportes.                                           |
| **Control de versiones**  | Git y GitHub                                                               | Historial y respaldo del código, con un repositorio por parte.         |
| **Diseño y modelado**     | Figma, draw.io y MySQL Workbench                                           | Prototipos, diagramas y modelo de datos.                               |
| **Pruebas de API**        | Postman                                                                    | Probar los endpoints.                                                  |
| **Editor**                | Visual Studio Code o Android Studio                                        | Desarrollo y emulador de Android.                                      |

*La app móvil se probará en un emulador de Android y en un teléfono real; el panel web, en Chrome, Edge y Firefox.*

# 12. Criterios de aceptación

| **ID**    | **Criterio de aceptación**                                                                                         | **Método de comprobación**                  |
|-----------|--------------------------------------------------------------------------------------------------------------------|---------------------------------------------|
| **CA-01** | Un usuario con credenciales correctas entra y ve su pantalla según su rol. Con credenciales incorrectas no entra.  | Prueba funcional del login.                 |
| **CA-02** | Un repartidor no puede acceder a funciones de administrador.                                                       | Prueba de permisos.                         |
| **CA-03** | Un pedido con stock insuficiente se rechaza e indica el stock disponible.                                          | Prueba funcional.                           |
| **CA-04** | Un pedido a crédito que supera el límite se rechaza.                                                               | Prueba funcional.                           |
| **CA-05** | Al despachar un pedido, el stock baja la cantidad exacta del pedido.                                               | Comparar stock antes y después.             |
| **CA-06** | Al confirmar una entrega, el estado cambia a entregado y queda registro.                                           | Revisar el historial de estados.            |
| **CA-07** | Un abono reduce el saldo y un abono mayor al saldo se rechaza.                                                     | Prueba funcional.                           |
| **CA-08** | Los reportes muestran datos que coinciden con los registrados.                                                     | Comparar con datos de prueba conocidos.     |

*CA-09 a CA-12 (agentes de IA) fueron retirados en la versión 1.2.*

# 13. Datos, integraciones y seguridad

## 13.1. Datos principales

Tablas previstas en la base de datos: **usuarios, categorías, productos, movimientos de inventario, lotes, clientes, rutas, asignaciones de ruta, pedidos, detalle de pedido, historial de estados y pagos**.

## 13.2. Integraciones

El sistema no depende de servicios externos: el panel web y la app móvil solo se comunican con el backend propio. Las claves y credenciales (base de datos, firma de tokens) se guardan en variables de entorno y nunca en el código ni en el repositorio.

## 13.3. Seguridad y protección de datos

- Contraseñas cifradas y sesión con token, guardado de forma segura en el teléfono.
- Las claves solo viven en el backend; nunca en la app móvil ni en el panel web.
- Permisos verificados en el backend para cada petición.
- Cada rol ve solo los datos que necesita.
- Datos de prueba anónimos.

# 14. Pruebas y validación

| **Prueba** | **Escenario**                                             | **Resultado esperado**                      |
|------------|-----------------------------------------------------------|---------------------------------------------|
| **TP-01**  | Login con credenciales correctas e incorrectas.           | Entra solo con credenciales correctas.      |
| **TP-02**  | Un repartidor intenta abrir una función de administrador. | Acceso denegado.                            |
| **TP-03**  | Pedido con cantidad mayor al stock.                       | Se rechaza e indica el stock disponible.    |
| **TP-04**  | Pedido a crédito que supera el límite.                    | Se rechaza.                                 |
| **TP-05**  | Despacho y entrega de un pedido.                          | Stock descontado y estados actualizados.    |
| **TP-06**  | Abono mayor al saldo.                                     | Se rechaza.                                 |

*TP-07 a TP-10 (agentes de IA) fueron retiradas en la versión 1.2.*

El prototipo se acepta cuando las pruebas de prioridad alta se completan satisfactoriamente y el facilitador revisa los resultados.

# 15. Riesgos y mitigaciones

| **Riesgo**                                             | **Mitigación propuesta**                                                                                               |
|--------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------|
| **Filtración de datos o claves**                       | Variables de entorno, mínimo de datos por rol y permisos verificados en el backend.                                    |
| **Stock incorrecto por errores de captura**            | Validaciones, historial de movimientos y ajustes con motivo.                                                           |
| **Alcance demasiado grande para el tiempo**            | Avanzar módulo por módulo y priorizar los requerimientos de prioridad alta.                                            |
| **Mantener tres proyectos (backend, panel web y app)** | Toda la lógica y las validaciones viven en el backend. El panel web y la app solo muestran datos y envían solicitudes. |
| **Curva de aprendizaje de Flutter y Dart**             | Empezar por login y una lista simple, reutilizar componentes y avanzar módulo por módulo.                              |

# 16. Plan de trabajo por fases

| **Fase** | **Actividad**                                                                                                             | **Entregable**                                   |
|----------|---------------------------------------------------------------------------------------------------------------------------|--------------------------------------------------|
| 1        | Cerrar este documento DERCAS y el AGENTES.md.                                                                             | DERCAS y AGENTES.md aprobados                    |
| 2        | Diseñar el modelo de datos y los diagramas de flujo.                                                                      | Modelo en MySQL Workbench y diagramas en draw.io |
| 3        | Prototipar las pantallas principales del panel web y de la app.                                                           | Prototipo en Figma                               |
| 4        | Crear la base de datos y el backend con login, roles, productos y clientes.                                               | API con módulos 1, 2 y 3                         |
| 5        | Desarrollar pedidos, despachos, rutas y cobros.                                                                           | Módulos 4, 5 y 6                                 |
| 6        | Construir el panel web del administrador (productos, tiendas, pedidos, rutas, cobros y reportes) y conectarlo con la API. | AdminWeb funcional y módulo 7                    |
| 7        | Construir la app Flutter del repartidor (login, ruta del día, entrega y cobro) y conectarla con la API.                   | App Flutter funcional                            |
| 8        | Probar con Postman y hacer pruebas de aceptación.                                                                         | Registro de pruebas                              |
| 9        | Documentar y presentar.                                                                                                   | Manual breve e informe final                     |

# 17. Entregables

- Documento DERCAS aprobado.
- Archivo AGENTES.md.
- Diseño de arquitectura, modelo de datos y diagramas de flujo.
- Prototipo de pantallas en Figma.
- Backend (API REST) con los módulos definidos.
- Panel web del administrador (AdminWeb).
- Aplicación móvil del repartidor (Flutter).
- Tres repositorios en GitHub: Backend, Frontend (app móvil) y AdminWeb.
- Registro de pruebas y resultados.
- Manual breve de usuario y configuración.
- Informe de limitaciones, riesgos y mejoras futuras.

# 18. Aprobación del documento

La aprobación de este documento confirma que los requerimientos y criterios de aceptación descritos son la base acordada para el desarrollo inicial. Cualquier cambio de alcance deberá registrarse y revisarse.

| **Responsable**                 | **Nombre**                         | **Firma** | **Fecha** |
|---------------------------------|------------------------------------|-----------|-----------|
| **Autor / responsable técnico** | Anthony Jossue Soledispa Soledispa |           |           |
| **Revisor / docente**           | Ing. Alfonso Tomas Loor            |           |           |

# 19. Glosario y referencias

| **Término**                | **Definición**                                                                                                 |
|----------------------------|----------------------------------------------------------------------------------------------------------------|
| **DERCAS**                 | Documento de Especificaciones, Requerimientos y Criterios de Aceptación de Software.                           |
| **Flutter**                | Herramienta de Google para crear aplicaciones móviles con el lenguaje Dart.                                    |
| **AdminWeb**               | Panel web de administración que el administrador usa desde el navegador.                                       |
| **API REST**               | Conjunto de direcciones del backend por las que el panel web y la app móvil piden o guardan datos.             |
| **MVC**                    | Patrón que separa el Modelo (datos), la Vista (interfaz) y el Controlador (lógica).                            |
| **JWT**                    | Token que identifica al usuario después de iniciar sesión.                                                     |
| **Stock**                  | Cantidad de producto disponible en bodega.                                                                     |
| **Criterio de aceptación** | Condición verificable que debe cumplirse para aceptar una función.                                             |

**Referencias:**

- Flutter. (s. f.). Flutter documentation. https://docs.flutter.dev
- Express. (s. f.). Express: framework web para Node.js. https://expressjs.com
- MySQL. (s. f.). MySQL documentation. https://dev.mysql.com/doc/
