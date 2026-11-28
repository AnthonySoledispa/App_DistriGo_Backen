-- Modulo 4: pedidos, detalle de pedido e historial de estados. Compatible con MariaDB 10.4 / MySQL. Idempotente (se puede repetir).
-- Ejecutar con un usuario administrador de MySQL (root):
--   Get-Content -Raw .\database\04_schema_modulo4.sql | & C:\xampp\mysql\bin\mysql.exe -u root
USE distrigo;

-- El Modulo 5 anade ruta, repartidor y fechas de despacho/entrega; no renombrar columnas.
-- No hay columna de saldo ni de numero: el saldo se calcula y "PED-000001" se deriva del id.
CREATE TABLE IF NOT EXISTS pedidos (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  cliente_id INT UNSIGNED NOT NULL,
  tipo_pago ENUM('contado','credito') NOT NULL,
  estado ENUM('pendiente','despachado','entregado','cancelado') NOT NULL DEFAULT 'pendiente',
  total DECIMAL(12,2) NOT NULL,
  observacion VARCHAR(255) NULL,
  fecha_pedido DATE NOT NULL, -- dia actual en la zona horaria del negocio (hoyNegocio())
  creado_por INT UNSIGNED NOT NULL,
  creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actualizado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_pedidos_cliente_fecha (cliente_id, fecha_pedido),
  KEY idx_pedidos_estado_fecha (estado, fecha_pedido),
  KEY idx_pedidos_fecha (fecha_pedido),
  KEY idx_pedidos_cliente_pago_estado (cliente_id, tipo_pago, estado),
  KEY idx_pedidos_creado_por (creado_por),
  CONSTRAINT chk_pedidos_total CHECK (total > 0),
  CONSTRAINT fk_pedidos_cliente FOREIGN KEY (cliente_id) REFERENCES clientes (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pedidos_creado_por FOREIGN KEY (creado_por) REFERENCES usuarios (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- precio_unitario es el precio congelado al crear el pedido (no cambia si el producto cambia de precio).
CREATE TABLE IF NOT EXISTS pedido_detalle (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  pedido_id INT UNSIGNED NOT NULL,
  producto_id INT UNSIGNED NOT NULL,
  cantidad DECIMAL(12,3) NOT NULL,
  precio_unitario DECIMAL(10,2) NOT NULL,
  subtotal DECIMAL(12,2) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pedido_detalle_producto (pedido_id, producto_id),
  KEY idx_pedido_detalle_producto (producto_id, pedido_id),
  CONSTRAINT chk_pedido_detalle_cantidad CHECK (cantidad > 0),
  CONSTRAINT chk_pedido_detalle_precio CHECK (precio_unitario > 0),
  CONSTRAINT chk_pedido_detalle_subtotal CHECK (subtotal >= 0),
  CONSTRAINT fk_pedido_detalle_pedido FOREIGN KEY (pedido_id) REFERENCES pedidos (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pedido_detalle_producto FOREIGN KEY (producto_id) REFERENCES productos (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Historial de cambios de estado (RF-30, RNF-03). estado_anterior es NULL en la creacion del pedido.
-- La FK de movimientos_inventario.referencia_id hacia pedidos se anade en el Modulo 5.
CREATE TABLE IF NOT EXISTS pedido_estados (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  pedido_id INT UNSIGNED NOT NULL,
  estado_anterior ENUM('pendiente','despachado','entregado','cancelado') NULL,
  estado_nuevo ENUM('pendiente','despachado','entregado','cancelado') NOT NULL,
  motivo VARCHAR(255) NULL,
  usuario_id INT UNSIGNED NOT NULL,
  creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_pedido_estados_pedido (pedido_id, creado_en, id),
  KEY idx_pedido_estados_usuario (usuario_id),
  CONSTRAINT fk_pedido_estados_pedido FOREIGN KEY (pedido_id) REFERENCES pedidos (id) ON DELETE RESTRICT,
  CONSTRAINT fk_pedido_estados_usuario FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
