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
const { conTransaccion, query } = require('../config/db');
const HttpError = require('../utils/HttpError');
const { hoyNegocio } = require('../utils/fechas');
const Pedido = require('../models/pedido.model');
const Ruta = require('../models/ruta.model');
const Asignacion = require('../models/asignacion.model');
const pedidos = require('./pedidos.service'); // referencia al modulo (no desestructurar): permite sustituirlo en pruebas
const inventario = require('./inventario.service');
const { obtenerEstadoCredito } = require('./clientes.service');
const cobros = require('./cobros.service');
const comprobantes = require('./comprobantes.service');
const Pago = require('../models/pago.model');
const notificaciones = require('./notificaciones.service'); // plan Firebase: avisos DESPUES del commit

const METODOS_PAGO = ['efectivo', 'transferencia'];

const milesimas = (n) => Math.round(n * 1000);
const r3 = (n) => Math.round(n * 1000) / 1000;
const fechaLegible = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

function noDespachable(estado) {
  return new HttpError(409, 'PEDIDO_NO_DESPACHABLE', 'Solo un pedido pendiente puede despacharse.', undefined, { estado });
}

async function despacharPedido(usuarioId, pedidoId, { ruta_id: rutaIdCuerpo, fecha_entrega: fechaCuerpo } = {}) {
  const aviso = await conTransaccion(async (conexion) => {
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
    // El usuario repartidor se lee SIN bloquear. Si se desactiva justo ahora, el despacho queda a su nombre y encaja en D13
    // (el admin reasigna despues la asignacion y las entregas pendientes pasan al nuevo repartidor).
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
    return { repartidorId: asignacion.repartidor_id, tiendaNombre: cabecera.cliente_nombre, rutaNombre: ruta.nombre, fecha };
  });
  const detalle = await pedidos.obtenerDetalle(pedidoId);
  // Plan Firebase: aviso al repartidor despues del commit; nunca cambia la respuesta ni la hace fallar.
  notificaciones.avisarDespues([{ usuarioId: aviso.repartidorId,
    mensaje: notificaciones.mensajeDespacho({ pedidoId, pedidoNumero: detalle?.numero, ...aviso }) }], aviso.fecha);
  return detalle;
}

// ---------------------------------------------------------------------------------------------------------------
// Entregas del repartidor (B7, RF-36, RF-37, CA-06). "Hoy" siempre es hoyNegocio() (America/Guayaquil).
//
// Orden de bloqueos de confirmarEntrega: SOLO el pedido (bloquearConAsignacion + cambiarEstado, que vuelve a bloquear
// la misma fila ya propia). La asignacion se lee SIN bloqueo.
//  - Despacho toma pedido -> asignacion -> productos -> cliente; confirmar toma solo pedido: es un prefijo de ese orden
//    (nunca pide algo "anterior" teniendo algo "posterior"), asi que no puede cerrar un ciclo con el.
//  - cambiarRepartidor/eliminar toman solo la asignacion y no piden el pedido (lo cuentan sin bloqueo): no hay arista
//    entre ellos y confirmar, luego tampoco ciclo.
//  - Si cambian el repartidor mientras el anterior confirma: o confirmar lee antes del commit del cambio (la entrega es
//    del anterior, que aun era el asignado) o despues (lee el nuevo repartidor y el anterior recibe 404
//    ENTREGA_NO_ENCONTRADA). En ningun caso hay estado inconsistente. Al confirmar se guarda pedidos.entregado_por y desde
//    entonces el repartidor efectivo de ese pedido es quien entrego: una reasignacion posterior no se lo quita (D3) y
//    confirmarEntrega devuelve la entrega sin 404.
// Dos confirmaciones simultaneas: la segunda espera el bloqueo del pedido, ve 'entregado' y responde 409.
// M6: el cobro (RF-44) se registra en la MISMA transaccion, con el pedido ya bloqueado: si falla, se revierte todo y el
// pedido sigue despachado. El repartidor solo ve lo de ESE pedido (D4): nunca saldo, limite ni credito de la tienda.
// ---------------------------------------------------------------------------------------------------------------
const entregaNoEncontrada = () => new HttpError(404, 'ENTREGA_NO_ENCONTRADA', 'Entrega no encontrada.');

async function rutaDeHoy(repartidorId) {
  const hoy = hoyNegocio();
  const asignaciones = await query(
    `SELECT a.id, a.ruta_id, r.nombre AS ruta_nombre
     FROM asignaciones_ruta a JOIN rutas r ON r.id = a.ruta_id
     WHERE a.repartidor_id = ? AND a.fecha = ? ORDER BY r.nombre ASC, a.id ASC`, [repartidorId, hoy]);
  const entregas = await Pedido.entregasDeRepartidor(repartidorId, hoy);
  const entregadas = entregas.filter((e) => e.estado === 'entregado').length;
  return {
    fecha: hoy,
    asignaciones,
    entregas,
    resumen: {
      total: entregas.length, pendientes: entregas.filter((e) => e.estado === 'despachado').length, entregadas,
      cobrado_hoy: await Pago.cobradoHoyPor(repartidorId, hoy), // D14: solo SUS pagos validos de hoy
    },
  };
}

async function entregaDeRepartidor(repartidorId, pedidoId) {
  const e = await Pedido.buscarEntrega(pedidoId);
  if (!e || e.repartidor_id !== repartidorId) throw entregaNoEncontrada();
  const lineas = await Pedido.lineasDe(pedidoId);
  const hoy = hoyNegocio();
  return {
    cabecera: {
      pedido_id: e.pedido_id, numero: Pedido.formatearNumero(e.pedido_id), nota_numero: Pedido.notaNumero(e.pedido_id),
      estado: e.estado, tipo_pago: e.tipo_pago, total: e.total, fecha_entrega: e.fecha_entrega,
      despachado_en: e.despachado_en, entregado_en: e.entregado_en, ruta_nombre: e.ruta_nombre,
      atrasada: e.fecha_entrega < hoy,
    },
    cliente: { nombre: e.cliente_nombre, contacto: e.contacto, telefono: e.telefono, direccion: e.direccion },
    lineas: lineas.map((l) => ({
      producto_nombre: l.producto_nombre, unidad_abreviatura: l.unidad_abreviatura, cantidad: l.cantidad,
      precio_unitario: l.precio_unitario, subtotal: l.subtotal,
    })),
    confirmable: e.estado === 'despachado' && e.fecha_entrega <= hoy,
    cobro: await cobroDeEntrega(e, e.estado === 'despachado' && e.fecha_entrega <= hoy),
  };
}

/**
 * Cobro de UNA entrega para el repartidor (RF-44, D4): solo montos de este pedido y sus pagos validos.
 * por_cobrar: el total si aun esta despachado; si ya se entrego, lo que falta en credito y 0 en contado.
 */
async function cobroDeEntrega(e, confirmable) {
  const pagos = (await Pago.porPedido(e.pedido_id)).filter((p) => p.estado === 'valido');
  const cobrado = pagos.reduce((t, p) => t + Math.round(p.monto * 100), 0) / 100;
  let porCobrar = e.total;
  if (e.estado === 'entregado') porCobrar = e.tipo_pago === 'credito' ? Math.max(Math.round((e.total - cobrado) * 100), 0) / 100 : 0;
  return {
    tipo_pago: e.tipo_pago, total: e.total, cobrado, por_cobrar: porCobrar, cobrable: confirmable, metodos: METODOS_PAGO,
    pagos: pagos.map((p) => ({ numero: p.numero, tipo: p.tipo, monto: p.monto, metodo: p.metodo, fecha_pago: p.fecha_pago })),
  };
}

function noConfirmable(estado) {
  return new HttpError(409, 'ENTREGA_NO_CONFIRMABLE', 'Solo una entrega despachada puede confirmarse.', undefined, { estado });
}

/** cobro: { monto, metodo, comprobante } ya validado o undefined (RF-44). */
async function confirmarEntrega(repartidorId, pedidoId, observacion, cobro) {
  // Plan R2: si viene el archivo del comprobante (cobro.archivo, ya validado en forma), se verifica en R2 ANTES de la
  // transaccion (dueno, pedido, vigencia, tamano real y firma). Si R2 no responde: 503 y la entrega no se confirma.
  const archivoId = cobro && cobro.archivo
    ? await comprobantes.verificarParaVincular(repartidorId, pedidoId, cobro.archivo, 'cobro.archivo')
    : null;
  await conTransaccion(async (conexion) => {
    const p = await Pedido.bloquearConAsignacion(pedidoId, conexion);
    if (!p || p.asignacion_id === null || p.repartidor_id !== repartidorId) throw entregaNoEncontrada();
    if (p.estado !== 'despachado') throw noConfirmable(p.estado);
    if (p.fecha_entrega > hoyNegocio()) {
      throw new HttpError(409, 'ENTREGA_FUTURA', 'La entrega es de una fecha futura y aun no puede confirmarse.', undefined,
        { fecha_entrega: p.fecha_entrega });
    }
    if ((await Pedido.registrarEntrega(pedidoId, repartidorId, conexion)) === 0) throw noConfirmable('desconocido');
    await pedidos.cambiarEstado(conexion, pedidoId, 'entregado', { usuarioId: repartidorId, motivo: observacion ?? null });
    // Cobro con el pedido ya bloqueado y entregado; si lanza, conTransaccion revierte la entrega.
    const pedido = await Pedido.bloquear(pedidoId, conexion);
    await cobros.registrarCobroEntrega(conexion, { pedido, repartidorId, cobro, archivoId });
  });
  return entregaDeRepartidor(repartidorId, pedidoId);
}

module.exports = { despacharPedido, rutaDeHoy, entregaDeRepartidor, confirmarEntrega };
