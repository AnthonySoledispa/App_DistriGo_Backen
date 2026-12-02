'use strict';
// Servicio de despachos (Modulo 5, B6): despacha un pedido pendiente en una sola transaccion (RF-35, RF-13, RB-01, CA-05).
//
// Orden de bloqueos: pedido -> asignacion -> productos (id ascendente) -> cliente.
//  - La RUTA NO se bloquea: solo se lee (sin FOR UPDATE). crearAsignacion toma ruta -> asignacion y la desactivacion de ruta
//    toma ruta -> conteo de asignaciones; si despachar tomara asignacion y luego ruta, o ruta despues de pedido, se podria
//    formar un ciclo con ellas. Al no bloquear la ruta, despachar nunca espera por una ruta: no hay arista hacia ella.
//    La carrera "desactivar la ruta mientras se despacha" no es posible con fecha >= hoy: desactivar cuenta asignaciones
//    de hoy en adelante y, como la asignacion existe, responde 409 RUTA_CON_ASIGNACIONES.
//  - La asignacion se bloquea (FOR UPDATE) despues del pedido; cambiarRepartidor/eliminar de asignaciones solo bloquean la
//    asignacion (y cuentan pedidos sin bloqueo), asi que no hay ciclo. Si no existe, en READ COMMITTED no hay bloqueo de hueco.
//  - Productos en id ascendente (igual que crearPedido) y cliente al final (igual que crearPedido). cancelarPedido y
//    cambiarEstado solo bloquean el pedido, por lo que ante un despacho simultaneo uno espera al otro y el segundo ve el estado final.
// Motivo del historial (D17): "Ruta {nombre} · repartidor {nombre} · entrega dd/mm/aaaa".
const { conTransaccion } = require('../config/db');
const HttpError = require('../utils/HttpError');
const { hoyNegocio } = require('../utils/fechas');
const Pedido = require('../models/pedido.model');
const Ruta = require('../models/ruta.model');
const Asignacion = require('../models/asignacion.model');
const pedidos = require('./pedidos.service'); // referencia al modulo (no desestructurar): permite sustituirlo en pruebas
const inventario = require('./inventario.service');
const { obtenerEstadoCredito } = require('./clientes.service');

const milesimas = (n) => Math.round(n * 1000);
const r3 = (n) => Math.round(n * 1000) / 1000;
const fechaLegible = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

function noDespachable(estado) {
  return new HttpError(409, 'PEDIDO_NO_DESPACHABLE', 'Solo un pedido pendiente puede despacharse.', undefined, { estado });
}

async function despacharPedido(usuarioId, pedidoId, { ruta_id: rutaIdCuerpo, fecha_entrega: fechaCuerpo } = {}) {
  await conTransaccion(async (conexion) => {
    // 1. Pedido (bloqueado).
    const pedido = await Pedido.bloquear(pedidoId, conexion);
    if (!pedido) throw new HttpError(404, 'PEDIDO_NO_ENCONTRADO', 'Pedido no encontrado.');
    if (pedido.estado !== 'pendiente') throw noDespachable(pedido.estado);
    const cabecera = await Pedido.buscarPorId(pedidoId, conexion);

    // 2. Ruta (sin bloquear) y fecha.
    const rutaId = rutaIdCuerpo ?? cabecera.ruta_tienda_id;
    if (rutaId === null || rutaId === undefined) {
      const m = 'La tienda no tiene ruta: indique una.';
      throw new HttpError(400, 'VALIDACION', m, [{ campo: 'ruta_id', mensaje: m }]);
    }
    const ruta = await Ruta.buscarPorId(rutaId, conexion);
    if (!ruta) throw new HttpError(404, 'RUTA_NO_ENCONTRADA', 'Ruta no encontrada.');
    if (ruta.estado !== 'activo') throw new HttpError(409, 'RUTA_INACTIVA', 'La ruta esta inactiva.', undefined, { ruta_id: rutaId });
    const fecha = fechaCuerpo ?? hoyNegocio();

    // 3. Asignacion (bloqueada) y repartidor.
    const asignacion = await Asignacion.buscarPorRutaFecha(rutaId, fecha, conexion, { bloquear: true });
    if (!asignacion) {
      throw new HttpError(409, 'RUTA_SIN_REPARTIDOR',
        'La ruta no tiene repartidor asignado en esa fecha: cree la asignacion primero.', undefined, { ruta_id: rutaId, fecha });
    }
    const repartidor = await Asignacion.buscarUsuario(asignacion.repartidor_id, conexion);
    if (!repartidor || repartidor.rol !== 'repartidor' || repartidor.estado !== 'activo') {
      throw new HttpError(409, 'REPARTIDOR_INACTIVO', 'El repartidor asignado esta inactivo o ya no es repartidor.', undefined,
        { repartidor_id: asignacion.repartidor_id });
    }

    // 4. Productos en id ascendente (bloqueados) y validacion de TODO el stock antes de escribir.
    const lineas = await Pedido.lineasDe(pedidoId, conexion);
    const porProducto = new Map();
    for (const l of lineas) {
      const g = porProducto.get(l.producto_id) ?? { cantidad: 0, nombre: l.producto_nombre };
      g.cantidad = r3(g.cantidad + l.cantidad);
      porProducto.set(l.producto_id, g);
    }
    const ids = [...porProducto.keys()].sort((a, b) => a - b);
    const faltantes = [];
    for (const id of ids) {
      const stock = await inventario.obtenerStockVendible(conexion, id, { bloquear: true });
      const g = porProducto.get(id);
      // Contra el stock VENDIBLE: la cantidad de este pedido ya esta comprometida, por eso no se usa el disponible.
      if (milesimas(g.cantidad) > milesimas(stock.stock_vendible)) {
        faltantes.push({
          producto_id: id, producto_nombre: g.nombre, solicitado: g.cantidad,
          disponible: stock.stock_vendible, unidad_abreviatura: stock.unidad_abreviatura,
        });
      }
    }
    if (faltantes.length) {
      const p = faltantes[0];
      throw new HttpError(409, 'STOCK_INSUFICIENTE', `Stock insuficiente. Disponible: ${p.disponible} ${p.unidad_abreviatura}.`,
        undefined, { producto_id: p.producto_id, disponible: p.disponible, lineas: faltantes });
    }

    // 5. Cliente (bloqueado).
    const cliente = await obtenerEstadoCredito(conexion, pedido.cliente_id, { bloquear: true });
    if (!cliente) throw new HttpError(404, 'CLIENTE_NO_ENCONTRADO', 'Tienda no encontrada.');
    if (cliente.estado !== 'activo') {
      throw new HttpError(409, 'CLIENTE_INACTIVO', 'La tienda esta inactiva y no puede recibir despachos.');
    }

    // 6. Salidas de inventario por producto (id asc; los productos ya estan bloqueados por este mismo orden).
    for (const id of ids) {
      await inventario.registrarSalida(conexion, {
        productoId: id, cantidad: porProducto.get(id).cantidad, usuarioId, referencia: { tipo: 'pedido', id: pedidoId },
      });
    }

    // 7. Despacho y estado con historial.
    if ((await Pedido.registrarDespacho(pedidoId, asignacion.id, conexion)) === 0) throw noDespachable('desconocido');
    const motivo = `Ruta ${ruta.nombre} · repartidor ${repartidor.nombre} · entrega ${fechaLegible(fecha)}`.slice(0, 255);
    await pedidos.cambiarEstado(conexion, pedidoId, 'despachado', { usuarioId, motivo });
  });
  return pedidos.obtenerDetalle(pedidoId);
}

module.exports = { despacharPedido };
