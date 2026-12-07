'use strict';
// Servicio de cobros del Modulo 6 (B5): abonos, anulaciones, cobro al confirmar la entrega y cuentas por cobrar.
// RF-40 a RF-44, RB-03, RNF-03, CA-07, TP-06.
//
// Orden de bloqueos: pedido -> pago. NUNCA se bloquea el cliente ni productos.
//  - registrarPago: bloquea el pedido (FOR UPDATE), lee lo pagado y la fecha de entrega con el pedido ya bloqueado e
//    inserta el pago. Dos abonos del mismo pedido quedan serializados por la fila del pedido: el segundo espera, ve lo
//    pagado por el primero y, si ya no cabe, recibe 409 ABONO_EXCEDE_SALDO.
//  - anularPago: lee el pago SIN bloqueo (solo para saber su pedido), bloquea el pedido y despues el pago, y vuelve a
//    comprobar el estado con el pago ya bloqueado.
//  - registrarCobroEntrega: corre dentro de la transaccion de confirmarEntrega, que ya tiene el pedido bloqueado.
//  - crearPedido (productos -> cliente) no bloquea pedidos existentes ni pagos; el despacho (pedido -> asignacion ->
//    productos -> cliente) comparte con estas operaciones solo el prefijo "pedido". No hay ciclos (tabla en el plan, B4).
// Las validaciones de forma (monto, fecha, metodo, comprobante, motivo) se repiten aqui aunque el controlador ya las haga:
// el servicio nunca confia en datos sin validar.
const { conTransaccion } = require('../config/db');
const HttpError = require('../utils/HttpError');
const { aCentavos, calcularCredito } = require('../utils/credito');
const { fechaNegocio, hoyNegocio, diasEntre } = require('../utils/fechas');
const V = require('../utils/validacionesCobros');
const Pedido = require('../models/pedido.model');
const Pago = require('../models/pago.model');
const Cliente = require('../models/cliente.model');
const clientes = require('./clientes.service');
const comprobantes = require('./comprobantes.service'); // plan R2: archivo del comprobante

const dinero = (n) => `$${(aCentavos(n) / 100).toFixed(2)}`;
const fechaLegible = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const restar = (a, b) => (aCentavos(a) - aCentavos(b)) / 100;
const sumar = (lista, campo) => lista.reduce((t, x) => t + aCentavos(x[campo]), 0) / 100;

function errorValidacion(mensaje, errores) {
  return new HttpError(400, 'VALIDACION', mensaje, errores);
}

const pedidoNoEncontrado = () => new HttpError(404, 'PEDIDO_NO_ENCONTRADO', 'Pedido no encontrado.');
const pagoNoEncontrado = () => new HttpError(404, 'PAGO_NO_ENCONTRADO', 'Pago no encontrado.');

/** 409 ABONO_EXCEDE_SALDO (RF-42, RB-03, TP-06) con el saldo actual del pedido en detalles. */
function excedeSaldo(pedidoId, saldo, monto) {
  const mensaje = aCentavos(saldo) === 0
    ? 'El pedido no tiene saldo pendiente.'
    : `El abono supera el saldo pendiente del pedido. Saldo: ${dinero(saldo)}.`;
  return new HttpError(409, 'ABONO_EXCEDE_SALDO', mensaje, undefined, { pedido_id: pedidoId, saldo_pedido: saldo, monto });
}

/**
 * Resumen de cobro de un pedido: { tipo_pago, total, pagado, saldo, abonable }.
 * saldo = total - pagado solo en credito no cancelado (nunca negativo); abonable = credito, entregado y saldo > 0 (D3).
 */
async function resumenCobroPedido(pedido, conexion) {
  const pagado = await Pago.pagadoDePedido(pedido.id, conexion);
  const deuda = pedido.tipo_pago === 'credito' && pedido.estado !== 'cancelado';
  const saldo = deuda ? Math.max(restar(pedido.total, pagado), 0) : 0;
  return {
    tipo_pago: pedido.tipo_pago, total: pedido.total, pagado, saldo,
    abonable: pedido.tipo_pago === 'credito' && pedido.estado === 'entregado' && aCentavos(saldo) > 0,
  };
}

/** Saldo y credito de la tienda despues de un cobro (RF-41). */
async function resumenTienda(clienteId, conexion) {
  const e = await clientes.obtenerEstadoCredito(conexion, clienteId);
  return {
    cliente_id: clienteId, saldo_pendiente: e.saldo_pendiente,
    credito_disponible: e.credito_disponible, credito_excedido: e.credito_excedido,
  };
}

/**
 * Dia de la entrega en la zona del negocio (regla del 05/12): entregado_en; si falta (pedidos antiguos), la fecha del
 * historial 'entregado'; como ultimo recurso, fecha_pedido.
 */
async function diaEntrega(pedidoId, conexion) {
  const r = await Pago.referenciaEntrega(pedidoId, conexion);
  if (r.entregado_en) return fechaNegocio(r.entregado_en);
  if (r.entregado_historial) return fechaNegocio(r.entregado_historial);
  return r.fecha_pedido;
}

/** Valida que el pedido (ya bloqueado) admita abonos del administrador (D3). */
function exigirAbonable(pedido) {
  if (pedido.tipo_pago === 'credito' && pedido.estado === 'entregado') return;
  const mensaje = pedido.tipo_pago === 'contado'
    ? 'Los pedidos al contado se cobran al entregar.'
    : 'Solo se registran abonos a pedidos a crédito ya entregados.';
  throw new HttpError(409, 'PEDIDO_NO_ABONABLE', mensaje, undefined, { estado: pedido.estado, tipo_pago: pedido.tipo_pago });
}

/** Respuesta comun de registrar y anular: { pago, pedido, tienda } leida despues del commit. */
async function respuesta(pagoId, pedidoId) {
  const pago = await Pago.buscarPorId(pagoId);
  const pedido = await Pedido.buscarPorId(pedidoId); // lectura simple, sin bloqueo
  return {
    pago,
    pedido: { pedido_id: pedidoId, numero: Pedido.formatearNumero(pedidoId), ...(await resumenCobroPedido(pedido)) },
    tienda: await resumenTienda(pedido.cliente_id),
  };
}

/**
 * RF-40, RF-41, RF-42: abono del administrador a un pedido a credito entregado.
 * datos: { pedido_id, monto, fecha_pago?, metodo?, comprobante?, observacion? } (se validan otra vez aqui).
 */
async function registrarPago(usuarioId, cuerpo) {
  const { datos, errores } = V.validarRegistroPago(cuerpo);
  if (errores.length) throw errorValidacion('Datos de pago invalidos.', errores);
  // Plan R2: el archivo (opcional, solo transferencia) se verifica en R2 ANTES de abrir la transaccion.
  const archivoId = datos.archivo
    ? await comprobantes.verificarParaVincular(usuarioId, datos.pedido_id, datos.archivo, 'archivo')
    : null;

  const { pagoId } = await conTransaccion(async (cx) => {
    // 1. Pedido bloqueado.
    const pedido = await Pedido.bloquear(datos.pedido_id, cx);
    if (!pedido) throw pedidoNoEncontrado();
    // 2. Solo credito entregado.
    exigirAbonable(pedido);
    // 3. Fecha del pago: no anterior al dia de la entrega (la no futura ya la valido V).
    const minima = await diaEntrega(pedido.id, cx);
    if (datos.fecha_pago < minima) {
      throw errorValidacion('Datos de pago invalidos.', [{
        campo: 'fecha_pago', mensaje: `La fecha del pago no puede ser anterior a la entrega del pedido (${fechaLegible(minima)}).`,
      }]);
    }
    // 4. Saldo del pedido con el pedido bloqueado (comparacion en centavos).
    const saldo = Math.max(restar(pedido.total, await Pago.pagadoDePedido(pedido.id, cx)), 0);
    if (aCentavos(datos.monto) > aCentavos(saldo)) throw excedeSaldo(pedido.id, saldo, datos.monto);
    // 5. Insertar el abono (cobrado_por = usuario del token, D9).
    const id = await Pago.crear({
      pedido_id: pedido.id, tipo: 'abono', monto: datos.monto, metodo: datos.metodo, comprobante: datos.comprobante,
      fecha_pago: datos.fecha_pago, observacion: datos.observacion, cobrado_por: usuarioId,
    }, cx);
    // 6. Archivo del comprobante unido al pago en la misma transaccion (409 si otro pago lo tomo).
    if (archivoId) await comprobantes.vincular(cx, archivoId, id);
    return { pagoId: id };
  });
  // 7. Tras el commit: pago, resumen del pedido y saldo de la tienda.
  return respuesta(pagoId, datos.pedido_id);
}

/** D5, RNF-03: anulacion logica de un abono por el administrador, con motivo. Los de contado no se anulan. */
async function anularPago(usuarioId, pagoId, cuerpo) {
  const { datos, errores } = V.validarAnulacion(cuerpo);
  if (errores.length) throw errorValidacion('Datos de anulacion invalidos.', errores);

  // 1. Lectura sin bloqueo, solo para conocer el pedido.
  const previo = await Pago.buscarPorId(pagoId);
  if (!previo) throw pagoNoEncontrado();
  await conTransaccion(async (cx) => {
    // 2. Pedido y luego el pago, bloqueados.
    await Pedido.bloquear(previo.pedido_id, cx);
    const pago = await Pago.bloquear(pagoId, cx);
    if (!pago) throw pagoNoEncontrado();
    // 3. Reglas con el pago bloqueado.
    if (pago.estado === 'anulado') throw new HttpError(409, 'PAGO_YA_ANULADO', 'Este pago ya estaba anulado.');
    if (pago.tipo === 'contado') throw new HttpError(409, 'PAGO_NO_ANULABLE', 'Los cobros al contado no se anulan.');
    // 4. Anulacion condicional.
    if ((await Pago.anular(pagoId, usuarioId, datos.motivo, cx)) === 0) {
      throw new HttpError(409, 'PAGO_YA_ANULADO', 'Este pago ya estaba anulado.');
    }
  });
  // 5. El saldo de la tienda puede quedar sobre el limite: lo marca credito_excedido (D5).
  return respuesta(pagoId, previo.pedido_id);
}

/**
 * RF-44, D2, D4: cobro al confirmar una entrega. Se llama DENTRO de la transaccion de confirmarEntrega, con el pedido
 * ya bloqueado y despues de pasarlo a 'entregado'. Si falla, el llamador revierte todo (el pedido sigue despachado).
 * pedido: { id, tipo_pago, total }; cobro: { monto, metodo, comprobante } validado o undefined.
 * Un pedido al contado sin cobro siempre da 400 en `cobro` (D2).
 * archivoId (plan R2): archivo del comprobante ya verificado por comprobantes.verificarParaVincular, o null.
 * Devuelve el id del pago creado o null (credito sin abono).
 */
async function registrarCobroEntrega(cx, { pedido, repartidorId, cobro, archivoId = null }) {
  let datos;
  if (cobro !== undefined && cobro !== null) {
    const c = V.validarCobroEntrega(cobro);
    if (c.errores) throw errorValidacion('Datos de cobro invalidos.', c.errores);
    cobro = c.valor;
  } else {
    cobro = undefined;
  }
  if (pedido.tipo_pago === 'contado') {
    const r = V.resolverCobroContado(pedido.total, cobro);
    if (r.error) throw errorValidacion('Datos de cobro invalidos.', [r.error]);
    datos = { tipo: 'contado', ...r.valor };
  } else {
    if (!cobro) return null; // credito: el abono al entregar es opcional
    const saldo = Math.max(restar(pedido.total, await Pago.pagadoDePedido(pedido.id, cx)), 0);
    if (aCentavos(cobro.monto) > aCentavos(saldo)) throw excedeSaldo(pedido.id, saldo, cobro.monto);
    datos = { tipo: 'abono', monto: cobro.monto, metodo: cobro.metodo, comprobante: cobro.comprobante, observacion: null };
  }
  let pagoId;
  try {
    pagoId = await Pago.crear({ pedido_id: pedido.id, ...datos, fecha_pago: hoyNegocio(), cobrado_por: repartidorId }, cx);
  } catch (err) {
    // El indice uq_pagos_contado_valido (06b) impide un segundo cobro de contado del mismo pedido.
    if (err && err.code === 'ER_DUP_ENTRY') {
      throw new HttpError(409, 'COBRO_YA_REGISTRADO', 'Este pedido ya tiene registrado su cobro al contado.');
    }
    throw err;
  }
  if (archivoId) await comprobantes.vincular(cx, archivoId, pagoId);
  return pagoId;
}

/** GET /pagos (RNF-03): { items, total, pagina, limite, resumen: { total_valido } }. */
async function listarPagos(q = {}) {
  const { filtros, errores } = V.filtrosPagos(q);
  if (errores.length) throw errorValidacion('Filtros invalidos.', errores);
  const r = await Pago.listar(filtros);
  return { items: r.items, total: r.total, pagina: filtros.pagina, limite: filtros.limite, resumen: { total_valido: r.total_valido } };
}

/** GET /pagos/:id. */
async function obtenerPago(id) {
  const pago = await Pago.buscarPorId(id);
  if (!pago) throw pagoNoEncontrado();
  return pago;
}

/** GET /cuentas-por-cobrar (RF-43): tiendas con saldo, credito y antiguedad, mas el resumen de totales. */
async function cuentasPorCobrar(q = {}) {
  const { filtros, errores } = V.filtrosCuentas(q);
  if (errores.length) throw errorValidacion('Filtros invalidos.', errores);
  const hoy = hoyNegocio();
  const items = (await Pago.cuentas(filtros)).map((c) => {
    const credito = calcularCredito(c.limite_credito, c.saldo_pendiente);
    return {
      cliente_id: c.cliente_id, cliente_nombre: c.cliente_nombre, cliente_estado: c.cliente_estado,
      ruta_id: c.ruta_id, ruta_nombre: c.ruta_nombre, limite_credito: c.limite_credito,
      saldo_pendiente: c.saldo_pendiente, saldo_exigible: c.saldo_exigible, saldo_por_entregar: c.saldo_por_entregar,
      credito_disponible: credito.credito_disponible, credito_excedido: credito.credito_excedido,
      pedidos_con_saldo: c.pedidos_con_saldo, fecha_mas_antigua: c.fecha_mas_antigua,
      dias_antiguedad: c.fecha_mas_antigua ? Math.max(diasEntre(c.fecha_mas_antigua, hoy), 0) : null,
      ultimo_pago: c.ultimo_pago,
    };
  });
  return {
    items,
    resumen: {
      tiendas: items.filter((i) => aCentavos(i.saldo_pendiente) > 0).length,
      total_por_cobrar: sumar(items, 'saldo_pendiente'),
      total_exigible: sumar(items, 'saldo_exigible'),
    },
  };
}

/** GET /cuentas-por-cobrar/:clienteId: ficha de la tienda, pedidos con saldo y 10 pagos recientes. */
async function cuentaDeTienda(clienteId) {
  const c = await Cliente.buscarPorId(clienteId);
  if (!c) throw new HttpError(404, 'CLIENTE_NO_ENCONTRADO', 'Tienda no encontrada.');
  const tienda = await clientes.adjuntarCredito(c);
  const pedidos = await Pago.pedidosConSaldo(clienteId);
  const exigibles = pedidos.filter((p) => p.estado === 'entregado');
  const porEntregar = pedidos.filter((p) => p.estado !== 'entregado');
  const recientes = await Pago.listar({ cliente_id: clienteId, pagina: 1, limite: 10 });
  return {
    tienda,
    resumen: { saldo_exigible: sumar(exigibles, 'saldo'), saldo_por_entregar: sumar(porEntregar, 'saldo'), pedidos_con_saldo: pedidos.length },
    pedidos,
    pagos_recientes: recientes.items,
  };
}

module.exports = {
  resumenCobroPedido, registrarPago, anularPago, registrarCobroEntrega,
  listarPagos, obtenerPago, cuentasPorCobrar, cuentaDeTienda,
};
