'use strict';
// Servicio de clientes: unica fuente de la formula de saldo y credito (D2) y contrato de credito
// para el Modulo 4 (RB-02, CA-04). El Modulo 6 cambio SOLO la consulta del saldo (Pedido.saldosCredito):
// el contrato, las claves y calcularCredito siguen iguales.
const HttpError = require('../utils/HttpError');
const { calcularCredito, aCentavos } = require('../utils/credito');
const Cliente = require('../models/cliente.model');
const Pedido = require('../models/pedido.model');

/**
 * Saldo pendiente por cliente: Map<id, number>. Una sola consulta para todos los ids.
 * Saldo (RF-41) = credito no cancelado (pendiente, despachado y entregado) - pagos validos (M6).
 * Cada pago valido baja el saldo y sube el credito disponible; una anulacion lo vuelve a subir.
 */
async function saldosPendientes(conexion, clienteIds) {
  const mapa = new Map();
  if (!clienteIds || clienteIds.length === 0) return mapa;
  const reales = await Pedido.saldosCredito(clienteIds, conexion);
  for (const id of clienteIds) mapa.set(id, reales.get(id) ?? 0);
  return mapa;
}

/** Agrega saldo_pendiente, credito_disponible y credito_excedido a un cliente o a una lista (una sola llamada a saldosPendientes). */
async function adjuntarCredito(entrada, conexion) {
  const lista = Array.isArray(entrada) ? entrada : [entrada];
  if (lista.length === 0) return Array.isArray(entrada) ? [] : entrada;
  const saldos = await saldosPendientes(conexion, lista.map((c) => c.id));
  const resultado = lista.map((c) => {
    const { saldo_pendiente: saldo, credito_disponible: disponible, credito_excedido: excedido } =
      calcularCredito(c.limite_credito, saldos.get(c.id) ?? 0);
    const { limite_credito: limite, plazo_credito_dias: plazo, estado, creado_por: creadoPor, creado_en: creadoEn, actualizado_en: actualizadoEn, ...cabecera } = c;
    // Se reconstruye en el orden del contrato de la API.
    return {
      ...cabecera, limite_credito: limite, plazo_credito_dias: plazo, saldo_pendiente: saldo, credito_disponible: disponible, credito_excedido: excedido,
      estado, creado_por: creadoPor, creado_en: creadoEn, actualizado_en: actualizadoEn,
    };
  });
  return Array.isArray(entrada) ? resultado : resultado[0];
}

/** Estado de credito de un cliente o null si no existe. Con bloquear usa FOR UPDATE (dentro de una transaccion). */
async function obtenerEstadoCredito(conexion, clienteId, { bloquear = false } = {}) {
  const c = await Cliente.buscarParaCredito(clienteId, { bloquear }, conexion);
  if (!c) return null;
  const saldos = await saldosPendientes(conexion, [c.id]);
  return {
    cliente_id: c.id,
    estado: c.estado,
    limite_credito: c.limite_credito,
    ...calcularCredito(c.limite_credito, saldos.get(c.id) ?? 0),
  };
}

/**
 * RB-02: valida que un pedido a credito de `monto` quepa en el credito disponible. Devuelve el estado de credito.
 * El Modulo 4 debe llamarla dentro de conTransaccion y antes de insertar el pedido: con conexion bloquea
 * la fila del cliente (FOR UPDATE) y serializa pedidos simultaneos de la misma tienda.
 * El saldo usado es el TOTAL comprometido (incluye pedidos a credito pendientes y despachados) menos los pagos validos.
 * Abonos simultaneos (M6): no bloquean el cliente; el saldo se lee DESPUES de bloquearlo, con lectura consistente
 * (READ COMMITTED), asi que ve todo abono ya confirmado. Un abono que se confirma despues solo baja el saldo:
 * la decision tomada con el saldo anterior es igual o mas estricta y RB-02 nunca se viola.
 */
async function validarCreditoParaPedido(conexion, clienteId, monto) {
  if (typeof monto !== 'number' || !Number.isFinite(monto) || monto <= 0) {
    throw new HttpError(400, 'VALIDACION', 'El monto del pedido debe ser un numero mayor que 0.');
  }
  const e = await obtenerEstadoCredito(conexion, clienteId, { bloquear: Boolean(conexion) });
  if (!e) throw new HttpError(404, 'CLIENTE_NO_ENCONTRADO', 'Tienda no encontrada.');
  if (e.estado !== 'activo') throw new HttpError(409, 'CLIENTE_INACTIVO', 'La tienda esta inactiva y no puede recibir pedidos.');
  if (aCentavos(monto) > aCentavos(e.credito_disponible)) {
    throw new HttpError(409, 'CREDITO_INSUFICIENTE', 'El monto supera el credito disponible de la tienda.', undefined, {
      cliente_id: e.cliente_id,
      limite_credito: e.limite_credito,
      saldo_pendiente: e.saldo_pendiente,
      credito_disponible: e.credito_disponible,
      monto,
    });
  }
  return e;
}

/**
 * Historial de compras de una tienda (RF-24). Cada item:
 * { pedido_id, numero, fecha (creado_en), estado, tipo_pago, total, saldo }, orden creado_en DESC, id DESC.
 * Incluye cancelados (saldo 0). desde/hasta filtran por fecha_pedido.
 */
async function historialCompras(conexion, clienteId, { desde, hasta, pagina = 1, limite = 20 } = {}) {
  const r = await Pedido.listarPorCliente(clienteId, { desde, hasta, pagina, limite }, conexion);
  return { items: r.items, total: r.total, pagina, limite };
}

module.exports = { saldosPendientes, adjuntarCredito, obtenerEstadoCredito, validarCreditoParaPedido, historialCompras };
