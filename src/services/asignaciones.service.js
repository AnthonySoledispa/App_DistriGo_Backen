'use strict';
const HttpError = require('../utils/HttpError');
const { esDuplicado } = require('../utils/peticion');
const { conTransaccion } = require('../config/db');
const { hoyNegocio } = require('../utils/fechas');
const Asignacion = require('../models/asignacion.model');
const Ruta = require('../models/ruta.model');
const notificaciones = require('./notificaciones.service'); // plan Firebase: avisos DESPUES del commit

const duplicada = () => new HttpError(409, 'ASIGNACION_DUPLICADA', 'La ruta ya tiene un repartidor asignado en esa fecha.');
const noEncontrada = () => new HttpError(404, 'ASIGNACION_NO_ENCONTRADA', 'Asignacion no encontrada.');
const enUso = () => new HttpError(409, 'ASIGNACION_EN_USO', 'No se puede eliminar: la asignacion tiene pedidos despachados.');

/** El usuario debe existir, ser repartidor y estar activo. */
async function validarRepartidor(repartidorId, conexion) {
  const u = await Asignacion.buscarUsuario(repartidorId, conexion);
  if (!u) throw new HttpError(404, 'REPARTIDOR_NO_ENCONTRADO', 'Repartidor no encontrado.');
  if (u.rol !== 'repartidor') throw new HttpError(409, 'USUARIO_NO_REPARTIDOR', 'El usuario indicado no es un repartidor.');
  if (u.estado !== 'activo') throw new HttpError(409, 'REPARTIDOR_INACTIVO', 'El repartidor esta inactivo.');
  return u;
}

async function crearAsignacion(usuarioId, { ruta_id: rutaId, repartidor_id: repartidorId, fecha }) {
  let id;
  try {
    id = await conTransaccion(async (conexion) => {
      // Bloquea la ruta y relee su estado: la desactivacion concurrente espera al commit (y entonces ve la asignacion).
      if (!(await Ruta.bloquearPorId(rutaId, conexion))) throw new HttpError(404, 'RUTA_NO_ENCONTRADA', 'Ruta no encontrada.');
      const ruta = await Ruta.buscarPorId(rutaId, conexion);
      if (ruta.estado !== 'activo') throw new HttpError(409, 'RUTA_INACTIVA', 'La ruta esta inactiva.');
      await validarRepartidor(repartidorId, conexion);
      if (await Asignacion.buscarPorRutaFecha(rutaId, fecha, conexion, { bloquear: true })) throw duplicada();
      return Asignacion.crear({ rutaId, repartidorId, fecha, creadoPor: usuarioId }, conexion);
    });
  } catch (err) {
    if (esDuplicado(err)) throw duplicada();
    throw err;
  }
  const a = await Asignacion.buscarPorId(id);
  notificaciones.avisarDespues([{ usuarioId: a.repartidor_id, mensaje: notificaciones.mensajeRutaAsignada(
    { rutaNombre: a.ruta_nombre, fecha: a.fecha, pendientes: Number(a.pedidos_despachados) }) }], a.fecha);
  return a;
}

async function cambiarRepartidor(id, { repartidor_id: repartidorId }) {
  const anteriorId = await conTransaccion(async (conexion) => {
    const actual = await Asignacion.bloquearPorId(id, conexion);
    if (!actual) throw noEncontrada();
    // Hoy en adelante ("hoy" en la zona del negocio): siempre. Un dia pasado solo si quedan pedidos
    // despachados sin entregar, para reasignar entregas atrasadas (p. ej. repartidor desactivado, D13);
    // esos pedidos pasan al nuevo repartidor porque apuntan a la asignacion.
    // El conteo de pendientes se lee SIN bloquear los pedidos (asi no hay ciclo con confirmarEntrega). Es inocuo: si una
    // entrega se confirma a la vez, queda registrada a nombre de quien entrego (pedidos.entregado_por) y el cambio de
    // repartidor no se la quita; como mucho una asignacion pasada se reasigna sin pendientes reales, sin dejar datos inconsistentes.
    if (actual.fecha < hoyNegocio() && (await Asignacion.contarPendientesEntrega(id, conexion)) === 0) {
      throw new HttpError(409, 'ASIGNACION_PASADA',
        'No se puede cambiar el repartidor de una asignacion de un dia pasado sin entregas pendientes.');
    }
    await validarRepartidor(repartidorId, conexion);
    await Asignacion.cambiarRepartidor(id, repartidorId, conexion);
    return actual.repartidor_id;
  });
  const a = await Asignacion.buscarPorId(id);
  // Sin aviso si el repartidor no cambio. Un dia pasado (entregas atrasadas) tampoco avisa (D-F1, lo filtra avisarDespues).
  if (anteriorId !== a.repartidor_id) {
    const datos = { rutaNombre: a.ruta_nombre, fecha: a.fecha, pendientes: Number(a.pedidos_despachados) };
    notificaciones.avisarDespues([
      { usuarioId: a.repartidor_id, mensaje: notificaciones.mensajeRutaAsignada(datos) },
      { usuarioId: anteriorId, mensaje: notificaciones.mensajeRutaReasignada(datos) },
    ], a.fecha);
  }
  return a;
}

async function eliminarAsignacion(id) {
  let borrada;
  try {
    borrada = await conTransaccion(async (conexion) => {
      if (!(await Asignacion.bloquearPorId(id, conexion))) throw noEncontrada();
      if ((await Asignacion.contarPedidos(id, conexion)) > 0) throw enUso();
      const a = await Asignacion.buscarPorId(id, conexion); // para el aviso (ruta y repartidor), antes de borrarla
      await Asignacion.eliminar(id, conexion);
      return a;
    });
  } catch (err) {
    if (err && err.code === 'ER_ROW_IS_REFERENCED_2') throw enUso();
    throw err;
  }
  notificaciones.avisarDespues([{ usuarioId: borrada.repartidor_id,
    mensaje: notificaciones.mensajeRutaRetirada({ rutaNombre: borrada.ruta_nombre, fecha: borrada.fecha }) }], borrada.fecha);
  return { id };
}

const listarAsignaciones = (filtros) => Asignacion.listar(filtros);

async function obtenerAsignacion(id) {
  const a = await Asignacion.buscarPorId(id);
  if (!a) throw noEncontrada();
  a.pedidos = await Asignacion.pedidosDe(id);
  return a;
}

module.exports = { crearAsignacion, cambiarRepartidor, eliminarAsignacion, listarAsignaciones, obtenerAsignacion };
