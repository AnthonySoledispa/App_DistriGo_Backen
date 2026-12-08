'use strict';
// Servicio de la nota de entrega (Modulo 5, B8, RF-38). Una sola fuente de datos para el PDF; sin saldo ni credito de la tienda.
// Los DATETIME de la BD estan en UTC: se muestran en la zona del negocio (dd/mm/aaaa y dd/mm/aaaa HH:MM).
const env = require('../config/env');
const HttpError = require('../utils/HttpError');
const Pedido = require('../models/pedido.model');
const { fechaNegocio: fechaNegocioISO, sumarDias } = require('../utils/fechas');

const ETIQUETA_PAGO = { contado: 'Contado', credito: 'Crédito' };
const ETIQUETA_ESTADO = { despachado: 'Despachado', entregado: 'Entregado' };

function partesEnZona(valor) {
  const f = valor instanceof Date ? valor : new Date(valor);
  if (Number.isNaN(f.getTime())) return null;
  const partes = new Intl.DateTimeFormat('en-GB', {
    timeZone: env.zonaHorariaNegocio, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(f);
  const g = (t) => partes.find((p) => p.type === t).value;
  return { d: g('day'), m: g('month'), a: g('year'), h: g('hour'), mi: g('minute') };
}

/** 'dd/mm/aaaa HH:MM' en la zona del negocio (null si no hay valor). Acepta Date o texto ISO con zona. */
function fechaHoraNegocio(valor) {
  if (valor === null || valor === undefined) return null;
  const p = partesEnZona(valor);
  return p ? `${p.d}/${p.m}/${p.a} ${p.h}:${p.mi}` : null;
}

/** 'dd/mm/aaaa' en la zona del negocio. */
function fechaNegocio(valor) {
  const t = fechaHoraNegocio(valor);
  return t ? t.slice(0, 10) : null;
}

/** 'YYYY-MM-DD' (columna DATE, sin zona) a 'dd/mm/aaaa'. */
function fechaDesdeISO(iso) {
  return typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : null;
}

/**
 * D7-7 B: 'dd/mm/aaaa' del ultimo dia para pagar, o null. Solo pedidos a credito con plazo > 0. Se cuenta desde el dia
 * de la entrega (hora de Ecuador); si aun no se entrega, desde el dia previsto de entrega de la asignacion.
 */
function pagarHasta(e) {
  const plazo = Number(e.plazo_credito_dias);
  if (e.tipo_pago !== 'credito' || !Number.isInteger(plazo) || plazo <= 0) return null;
  const base = e.entregado_en ? fechaNegocioISO(e.entregado_en instanceof Date ? e.entregado_en : new Date(e.entregado_en)) : e.fecha_entrega;
  return typeof base === 'string' && /^\d{4}-\d{2}-\d{2}/.test(base) ? fechaDesdeISO(sumarDias(base.slice(0, 10), plazo)) : null;
}

/** Arma los datos de la nota a partir de la entrega y sus lineas (funcion pura, sin BD). */
function armarDatos(e, lineas, negocio = env.negocioNombre) {
  const limite = pagarHasta(e);
  return {
    negocio,
    nota_numero: Pedido.notaNumero(e.pedido_id),
    fecha_despacho: fechaNegocio(e.despachado_en),
    despachado_en: fechaHoraNegocio(e.despachado_en),
    entregado_en: fechaHoraNegocio(e.entregado_en),
    fecha_entrega: fechaDesdeISO(e.fecha_entrega),
    ...(limite ? { pagar_hasta: limite } : {}),
    pedido: {
      id: e.pedido_id, numero: Pedido.formatearNumero(e.pedido_id),
      tipo_pago: ETIQUETA_PAGO[e.tipo_pago] ?? e.tipo_pago, estado: ETIQUETA_ESTADO[e.estado] ?? e.estado,
    },
    tienda: { nombre: e.cliente_nombre, contacto: e.contacto ?? null, telefono: e.telefono ?? null, direccion: e.direccion ?? null },
    ruta: e.ruta_nombre,
    repartidor: e.repartidor_nombre ?? null, // el efectivo (D3): quien entrego si ya esta entregado
    lineas: lineas.map((l) => ({
      producto: l.producto_nombre, cantidad: l.cantidad, unidad: l.unidad_abreviatura,
      precio_unitario: l.precio_unitario, subtotal: l.subtotal,
    })),
    total: e.total,
  };
}

async function datosNota(pedidoId) {
  const cab = await Pedido.buscarPorId(pedidoId);
  if (!cab) throw new HttpError(404, 'PEDIDO_NO_ENCONTRADO', 'Pedido no encontrado.');
  const e = cab.asignacion_id === null ? null : await Pedido.buscarEntrega(pedidoId);
  if (!e || (e.estado !== 'despachado' && e.estado !== 'entregado')) {
    throw new HttpError(409, 'NOTA_NO_DISPONIBLE', 'La nota de entrega solo existe para pedidos despachados o entregados.',
      undefined, { estado: cab.estado });
  }
  const lineas = await Pedido.lineasDe(pedidoId);
  return armarDatos(e, lineas);
}

module.exports = { datosNota, armarDatos, fechaHoraNegocio, fechaNegocio };
