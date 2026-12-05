'use strict';
// Servicio de pedidos (Modulo 4). No toca stock_actual ni crea movimientos (RF-13): el stock se descuenta al despachar (Modulo 5).
// Orden de bloqueos: pedido (cambiarEstado) o productos en id ascendente -> cliente. El Modulo 5 sigue pedido -> productos -> cliente.
// Modulo 6 (cobros): registrar o anular un pago bloquea pedido -> pago y NUNCA el cliente ni productos. crearPedido no
// bloquea pedidos existentes ni pagos (el saldo se lee sin bloqueo, despues de bloquear al cliente), asi que entre
// crearPedido y un abono no hay ninguna fila que uno tenga y el otro espere: no puede haber bloqueo cruzado.
const { conTransaccion } = require('../config/db');
const HttpError = require('../utils/HttpError');
const { hoyNegocio } = require('../utils/fechas');
const { MAX_TOTAL, subtotalLinea, totalPedido } = require('../utils/montos');
const { errorPorUnidad } = require('../utils/validacionesInventario');
const Pedido = require('../models/pedido.model');
const PedidoEstado = require('../models/pedidoEstado.model');
const Producto = require('../models/producto.model');
const { obtenerStockVendible } = require('./inventario.service');
const { obtenerEstadoCredito, validarCreditoParaPedido } = require('./clientes.service');
const cobros = require('./cobros.service');
const Pago = require('../models/pago.model');

const TRANSICIONES = {
  pendiente: ['despachado', 'cancelado'],
  despachado: ['entregado'],
  entregado: [],
  cancelado: [],
};

// Cantidades en milesimas enteras para comparar sin errores de coma flotante.
const milesimas = (n) => Math.round(n * 1000);

function transicionNoPermitida(actual, solicitado) {
  return new HttpError(409, 'TRANSICION_NO_PERMITIDA',
    `No se puede pasar el pedido de ${actual} a ${solicitado}.`, undefined,
    { estado_actual: actual, estado_solicitado: solicitado });
}

/**
 * Cambia el estado de un pedido dentro de la transaccion del llamador: bloquea el pedido, valida la transicion,
 * actualiza de forma condicional y registra el historial con el estado anterior. Lo usara el Modulo 5.
 */
async function cambiarEstado(conexion, pedidoId, nuevo, { usuarioId, motivo } = {}) {
  const pedido = await Pedido.bloquear(pedidoId, conexion);
  if (!pedido) throw new HttpError(404, 'PEDIDO_NO_ENCONTRADO', 'Pedido no encontrado.');
  const anterior = pedido.estado;
  if (!(TRANSICIONES[anterior] || []).includes(nuevo)) throw transicionNoPermitida(anterior, nuevo);
  if ((await Pedido.actualizarEstado(pedidoId, anterior, nuevo, conexion)) === 0) throw transicionNoPermitida(anterior, nuevo);
  await PedidoEstado.registrar({ pedidoId, anterior, nuevo, usuarioId, motivo: motivo ?? null }, conexion);
  return { id: pedidoId, estado_anterior: anterior, estado_nuevo: nuevo };
}

/** Detalle completo: cabecera, lineas e historial. 404 PEDIDO_NO_ENCONTRADO. */
async function obtenerDetalle(id, conexion) {
  const c = await Pedido.buscarPorId(id, conexion);
  if (!c) throw new HttpError(404, 'PEDIDO_NO_ENCONTRADO', 'Pedido no encontrado.');
  const lineas = await Pedido.lineasDe(id, conexion);
  const historial = await PedidoEstado.listarPorPedido(id, conexion);
  // M6 (RF-40, RF-41): pagado, saldo, si admite abonos y todos los pagos del pedido (tambien los anulados).
  const resumen = await cobros.resumenCobroPedido(c, conexion);
  const pagos = await Pago.porPedido(id, conexion);
  return {
    id: c.id, numero: c.numero, cliente_id: c.cliente_id, cliente_nombre: c.cliente_nombre, cliente_estado: c.cliente_estado,
    tipo_pago: c.tipo_pago, estado: c.estado, total: c.total, observacion: c.observacion, fecha_pedido: c.fecha_pedido,
    cancelable: c.cancelable, creado_por: c.creado_por, creado_por_nombre: c.creado_por_nombre,
    creado_en: c.creado_en, actualizado_en: c.actualizado_en, lineas, historial,
    despachable: c.estado === 'pendiente',
    cobro: { total: resumen.total, pagado: resumen.pagado, saldo: resumen.saldo, abonable: resumen.abonable, pagos },
    ruta_tienda: c.ruta_tienda_id === null ? null : { id: c.ruta_tienda_id, nombre: c.ruta_tienda_nombre },
    despacho: c.asignacion_id === null ? null : {
      asignacion_id: c.asignacion_id, ruta_id: c.asignacion_ruta_id, ruta_nombre: c.asignacion_ruta_nombre,
      repartidor_id: c.repartidor_id, repartidor_nombre: c.repartidor_nombre, fecha_entrega: c.fecha_entrega,
      despachado_en: c.despachado_en, entregado_en: c.entregado_en, nota_numero: Pedido.notaNumero(c.id),
    },
  };
}

/** Lista paginada: { items, total, pagina, limite }. */
async function listarPedidos(filtros = {}) {
  const pagina = filtros.pagina ?? 1;
  const limite = filtros.limite ?? 20;
  const { items, total } = await Pedido.listar({ ...filtros, pagina, limite });
  return { items, total, pagina, limite };
}

/** RB-06: solo un pedido pendiente puede cancelarse. El motivo es obligatorio (D9). Devuelve el detalle. */
async function cancelarPedido(usuarioId, id, motivo) {
  const texto = typeof motivo === 'string' ? motivo.trim() : '';
  if (texto === '') {
    const m = 'Indique el motivo de la cancelación.';
    throw new HttpError(400, 'VALIDACION', m, [{ campo: 'motivo', mensaje: m }]);
  }
  await conTransaccion(async (conexion) => {
    try {
      await cambiarEstado(conexion, id, 'cancelado', { usuarioId, motivo: texto });
    } catch (err) {
      if (err instanceof HttpError && err.codigo === 'TRANSICION_NO_PERMITIDA') {
        throw new HttpError(409, 'PEDIDO_NO_CANCELABLE', 'Solo un pedido pendiente puede cancelarse.', undefined,
          { estado: err.detalles.estado_actual });
      }
      throw err;
    }
  });
  return obtenerDetalle(id);
}

function errorCliente(estado) {
  if (estado === null) return new HttpError(404, 'CLIENTE_NO_ENCONTRADO', 'Tienda no encontrada.');
  return new HttpError(409, 'CLIENTE_INACTIVO', 'La tienda esta inactiva y no puede recibir pedidos.');
}

/** RF-25 a RF-28: crea un pedido pendiente validando stock disponible y credito dentro de una transaccion. */
async function crearPedido(usuarioId, datos) {
  const lineas = datos.lineas.map((l, indice) => ({ ...l, indice }));
  const id = await conTransaccion(async (conexion) => {
    // 1. Cliente sin bloquear.
    const cliente = await obtenerEstadoCredito(conexion, datos.cliente_id);
    if (!cliente) throw errorCliente(null);
    if (cliente.estado !== 'activo') throw errorCliente(cliente.estado);

    // 2. Productos bloqueados en orden ascendente de id.
    const fichas = new Map();
    for (const l of [...lineas].sort((a, b) => a.producto_id - b.producto_id)) {
      let stock;
      try {
        stock = await obtenerStockVendible(conexion, l.producto_id, { bloquear: true });
      } catch (err) {
        if (err instanceof HttpError && err.codigo === 'PRODUCTO_NO_ENCONTRADO') {
          throw new HttpError(404, 'PRODUCTO_NO_ENCONTRADO', 'Producto no encontrado.', undefined, { producto_id: l.producto_id });
        }
        throw err;
      }
      const p = await Producto.buscarPorId(l.producto_id, conexion);
      if (p.estado !== 'activo') {
        throw new HttpError(409, 'PRODUCTO_INACTIVO', `El producto ${p.nombre} está inactivo y no puede pedirse.`, undefined,
          { producto_id: l.producto_id });
      }
      const e = errorPorUnidad(l.cantidad, { nombre: p.unidad_nombre, permite_decimales: p.permite_decimales });
      if (e) throw new HttpError(400, 'VALIDACION', e, [{ campo: `lineas[${l.indice}].cantidad`, mensaje: e }]);
      fichas.set(l.producto_id, { producto: p, stock });
    }

    // 3. Stock disponible: todas las lineas insuficientes en un solo 409.
    const faltantes = [];
    for (const l of lineas) {
      const { producto, stock } = fichas.get(l.producto_id);
      if (milesimas(l.cantidad) > milesimas(stock.stock_disponible)) {
        faltantes.push({
          producto_id: l.producto_id, producto_nombre: producto.nombre, solicitado: l.cantidad,
          disponible: stock.stock_disponible, unidad_abreviatura: stock.unidad_abreviatura,
        });
      }
    }
    if (faltantes.length) {
      const primera = faltantes[0];
      throw new HttpError(409, 'STOCK_INSUFICIENTE',
        `Stock insuficiente. Disponible: ${primera.disponible} ${primera.unidad_abreviatura}.`, undefined,
        { producto_id: primera.producto_id, disponible: primera.disponible, lineas: faltantes });
    }

    // 4. Subtotales y total con el precio leido bajo bloqueo.
    const calculadas = lineas.map((l) => {
      const precio = fichas.get(l.producto_id).producto.precio_venta;
      return { ...l, precio, subtotal: subtotalLinea(l.cantidad, precio) };
    });
    const total = totalPedido(calculadas.map((l) => l.subtotal));
    // Una cantidad minima de un producto barato puede redondear a 0,00 (CHECK total > 0 en la BD).
    if (total <= 0) {
      const m = 'El total del pedido debe ser mayor que cero.';
      throw new HttpError(400, 'VALIDACION', m, [{ campo: 'lineas', mensaje: m }]);
    }
    if (total > MAX_TOTAL) {
      const m = 'El total del pedido supera el máximo permitido.';
      throw new HttpError(400, 'VALIDACION', m, [{ campo: 'lineas', mensaje: m }]);
    }

    // 5. Credito (bloquea al cliente) o, en contado, bloqueo del cliente y nueva comprobacion de estado.
    if (datos.tipo_pago === 'credito') {
      await validarCreditoParaPedido(conexion, datos.cliente_id, total);
    } else {
      const c = await obtenerEstadoCredito(conexion, datos.cliente_id, { bloquear: true });
      if (!c || c.estado !== 'activo') throw errorCliente(c ? c.estado : null);
    }

    // 6. Pedido, lineas (orden original) e historial.
    const pedidoId = await Pedido.crear({
      cliente_id: datos.cliente_id, tipo_pago: datos.tipo_pago, total, observacion: datos.observacion ?? null,
      fecha_pedido: hoyNegocio(), creado_por: usuarioId,
    }, conexion);
    for (const l of calculadas) {
      await Pedido.insertarLinea({
        pedido_id: pedidoId, producto_id: l.producto_id, cantidad: l.cantidad, precio_unitario: l.precio, subtotal: l.subtotal,
      }, conexion);
    }
    await PedidoEstado.registrar({ pedidoId, anterior: null, nuevo: 'pendiente', usuarioId, motivo: null }, conexion);
    return pedidoId;
  });
  // 7. Detalle tras el commit.
  return obtenerDetalle(id);
}

module.exports = { TRANSICIONES, cambiarEstado, cancelarPedido, obtenerDetalle, listarPedidos, crearPedido };
