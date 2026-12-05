'use strict';
// Pruebas unitarias puras del Modulo 6 (validaciones de cobros). Sin servidor ni BD.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { hoyNegocio, sumarDias } = require('../src/utils/fechas');
const C = require('../src/utils/validacionesCobros');
const { validarConfirmacion } = require('../src/utils/validacionesDespachos');

const campos = (r) => r.errores.map((e) => e.campo);
const mensaje = (r) => r.errores[0]?.mensaje;
const hoy = hoyNegocio();

describe('validarMonto (D6)', () => {
  test('acepta montos validos y los deja con 2 decimales', () => {
    assert.deepEqual(C.validarMonto(40), { valor: 40 });
    assert.deepEqual(C.validarMonto(12.5), { valor: 12.5 });
    assert.deepEqual(C.validarMonto(0.01), { valor: 0.01 });
    assert.deepEqual(C.validarMonto(60.01), { valor: 60.01 });
    assert.deepEqual(C.validarMonto(0.1 + 0.2), { valor: 0.3 }); // 0.30000000000000004
    assert.deepEqual(C.validarMonto(9999999999.99), { valor: 9999999999.99 });
  });
  test('rechaza 0, negativos, mas de 2 decimales, texto, null y > MAX (P6-06)', () => {
    assert.equal(C.validarMonto(0).error, 'El monto debe ser mayor que 0.');
    assert.equal(C.validarMonto(-1).error, 'El monto debe ser mayor que 0.');
    assert.equal(C.validarMonto(1.005).error, 'El monto admite como máximo 2 decimales.');
    assert.equal(C.validarMonto(10.001).error, 'El monto admite como máximo 2 decimales.');
    for (const v of ['10', null, undefined, NaN, Infinity, true, {}]) {
      assert.equal(C.validarMonto(v).error, 'El monto debe ser un número.', String(v));
    }
    assert.match(C.validarMonto(10000000000).error, /no puede superar/);
  });
});

describe('validarRegistroPago', () => {
  test('minimo: pedido_id y monto; completa fecha hoy, efectivo y observacion null', () => {
    const r = C.validarRegistroPago({ pedido_id: 5, monto: 40 });
    assert.deepEqual(r.errores, []);
    assert.deepEqual(r.datos, { pedido_id: 5, monto: 40, fecha_pago: hoy, metodo: 'efectivo', observacion: null });
  });
  test('con todos los campos opcionales', () => {
    const ayer = sumarDias(hoy, -1);
    const r = C.validarRegistroPago({ pedido_id: '7', monto: 10.5, fecha_pago: ayer, metodo: 'transferencia', observacion: '  dep. 123  ' });
    assert.deepEqual(r.errores, []);
    assert.deepEqual(r.datos, { pedido_id: 7, monto: 10.5, fecha_pago: ayer, metodo: 'transferencia', observacion: 'dep. 123' });
  });
  test('obligatorios y cuerpo invalido', () => {
    assert.deepEqual(campos(C.validarRegistroPago({})), ['pedido_id', 'monto']);
    assert.deepEqual(campos(C.validarRegistroPago(null)), ['cuerpo']);
    assert.deepEqual(campos(C.validarRegistroPago([])), ['cuerpo']);
  });
  test('fecha futura o invalida (P6-08) y metodo desconocido', () => {
    assert.deepEqual(campos(C.validarRegistroPago({ pedido_id: 1, monto: 1, fecha_pago: sumarDias(hoy, 1) })), ['fecha_pago']);
    assert.deepEqual(campos(C.validarRegistroPago({ pedido_id: 1, monto: 1, fecha_pago: '2026-02-30' })), ['fecha_pago']);
    assert.deepEqual(campos(C.validarRegistroPago({ pedido_id: 1, monto: 1, metodo: 'tarjeta' })), ['metodo']);
  });
  test('campos no permitidos y observacion de 256 (P6-09)', () => {
    const r = C.validarRegistroPago({ pedido_id: 1, monto: 1, tipo: 'contado', cobrado_por: 2, estado: 'anulado' });
    assert.deepEqual(campos(r).sort(), ['cobrado_por', 'estado', 'tipo']);
    assert.ok(r.errores.every((e) => e.mensaje === 'Campo no permitido.'));
    assert.deepEqual(campos(C.validarRegistroPago({ pedido_id: 1, monto: 1, observacion: 'a'.repeat(256) })), ['observacion']);
    assert.deepEqual(C.validarRegistroPago({ pedido_id: 1, monto: 1, observacion: 'a'.repeat(255) }).errores, []);
  });
});

describe('validarAnulacion (D5)', () => {
  test('motivo valido, recortado', () => {
    assert.deepEqual(C.validarAnulacion({ motivo: '  error de digitacion ' }), { datos: { motivo: 'error de digitacion' }, errores: [] });
    assert.deepEqual(C.validarAnulacion({ motivo: 'abc' }).errores, []);
    assert.deepEqual(C.validarAnulacion({ motivo: 'a'.repeat(255) }).errores, []);
  });
  test('sin motivo, corto, largo, no texto y campos extra (P6-12)', () => {
    assert.equal(mensaje(C.validarAnulacion({})), 'Indique el motivo de la anulación.');
    assert.equal(mensaje(C.validarAnulacion({ motivo: '   ' })), 'Indique el motivo de la anulación.');
    assert.match(mensaje(C.validarAnulacion({ motivo: 'ab' })), /al menos 3/);
    assert.match(mensaje(C.validarAnulacion({ motivo: 'a'.repeat(256) })), /no puede superar 255/);
    assert.equal(mensaje(C.validarAnulacion({ motivo: 5 })), 'El motivo debe ser texto.');
    assert.deepEqual(campos(C.validarAnulacion({ motivo: 'valido', estado: 'x' })), ['estado']);
    assert.deepEqual(campos(C.validarAnulacion('x')), ['cuerpo']);
  });
});

describe('validarConfirmacion con cobro (RF-44)', () => {
  test('sin cobro queda igual que en el M5', () => {
    assert.deepEqual(validarConfirmacion({}).datos, { observacion: null });
    assert.deepEqual(validarConfirmacion(undefined).datos, { observacion: null });
  });
  test('cobro valido; metodo por defecto efectivo', () => {
    assert.deepEqual(validarConfirmacion({ cobro: { monto: 30 } }).datos, { observacion: null, cobro: { monto: 30, metodo: 'efectivo' } });
    const r = validarConfirmacion({ observacion: 'ok', cobro: { monto: 25.5, metodo: 'transferencia' } });
    assert.deepEqual(r.errores, []);
    assert.deepEqual(r.datos, { observacion: 'ok', cobro: { monto: 25.5, metodo: 'transferencia' } });
  });
  test('errores nombrados cobro.*', () => {
    assert.deepEqual(campos(validarConfirmacion({ cobro: {} })), ['cobro.monto']);
    assert.deepEqual(campos(validarConfirmacion({ cobro: { monto: 0 } })), ['cobro.monto']);
    assert.deepEqual(campos(validarConfirmacion({ cobro: { monto: 1.005 } })), ['cobro.monto']);
    assert.deepEqual(campos(validarConfirmacion({ cobro: { monto: 5, metodo: 'tarjeta' } })), ['cobro.metodo']);
    assert.deepEqual(campos(validarConfirmacion({ cobro: { monto: 5, saldo: 1 } })), ['cobro.saldo']);
    for (const v of [null, 5, 'x', [1]]) assert.deepEqual(campos(validarConfirmacion({ cobro: v })), ['cobro'], String(v));
  });
});

describe('filtrosPagos', () => {
  test('por defecto pagina 1 y limite 20', () => {
    assert.deepEqual(C.filtrosPagos({}), { filtros: { pagina: 1, limite: 20 }, errores: [] });
  });
  test('todos los filtros validos', () => {
    const q = { desde: '2026-11-01', hasta: '2026-11-30', cliente_id: '3', pedido_id: '4', cobrado_por: '5', tipo: 'abono', metodo: 'efectivo', estado: 'valido', pagina: '2', limite: '50' };
    const r = C.filtrosPagos(q);
    assert.deepEqual(r.errores, []);
    assert.deepEqual(r.filtros, { desde: '2026-11-01', hasta: '2026-11-30', cliente_id: 3, pedido_id: 4, cobrado_por: 5, tipo: 'abono', metodo: 'efectivo', estado: 'valido', pagina: 2, limite: 50 });
  });
  test('invalidos', () => {
    assert.deepEqual(campos(C.filtrosPagos({ desde: '2026-12-02', hasta: '2026-12-01' })), ['desde']);
    assert.deepEqual(campos(C.filtrosPagos({ desde: '2025-01-01', hasta: '2026-12-01' })), ['hasta']);
    assert.deepEqual(C.filtrosPagos({ desde: '2025-01-01', hasta: '2026-01-01' }).errores, []); // 366 dias justos
    assert.deepEqual(campos(C.filtrosPagos({ tipo: 'x', metodo: 'tarjeta', estado: 'borrado' })), ['tipo', 'metodo', 'estado']);
    assert.deepEqual(campos(C.filtrosPagos({ limite: '101', pagina: '0', cliente_id: 'a' })), ['cliente_id', 'pagina', 'limite']);
  });
});

describe('filtrosCuentas', () => {
  test('por defecto sin tiendas en cero y orden por saldo', () => {
    assert.deepEqual(C.filtrosCuentas({}), { filtros: { incluir_sin_saldo: false, orden: 'saldo' }, errores: [] });
  });
  test('filtros validos', () => {
    const r = C.filtrosCuentas({ buscar: ' tienda ', ruta_id: '2', estado: 'activo', incluir_sin_saldo: 'true', orden: 'antiguedad' });
    assert.deepEqual(r.errores, []);
    assert.deepEqual(r.filtros, { buscar: 'tienda', ruta_id: 2, estado: 'activo', incluir_sin_saldo: true, orden: 'antiguedad' });
  });
  test('invalidos', () => {
    assert.deepEqual(campos(C.filtrosCuentas({ ruta_id: '0', estado: 'x', incluir_sin_saldo: 'si', orden: 'fecha' })), ['ruta_id', 'estado', 'incluir_sin_saldo', 'orden']);
  });
});
