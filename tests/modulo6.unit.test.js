'use strict';
// Pruebas unitarias puras del Modulo 6 (validaciones de cobros). Sin servidor ni BD.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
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
    assert.deepEqual(r.datos, { pedido_id: 5, monto: 40, fecha_pago: hoy, metodo: 'efectivo', comprobante: null, observacion: null });
  });
  test('con todos los campos opcionales', () => {
    const ayer = sumarDias(hoy, -1);
    const r = C.validarRegistroPago({ pedido_id: '7', monto: 10.5, fecha_pago: ayer, metodo: 'transferencia', comprobante: ' TRX-998877 ', observacion: '  dep. 123  ' });
    assert.deepEqual(r.errores, []);
    assert.deepEqual(r.datos, { pedido_id: 7, monto: 10.5, fecha_pago: ayer, metodo: 'transferencia', comprobante: 'TRX-998877', observacion: 'dep. 123' });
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

describe('comprobante (D7)', () => {
  test('formato: recorta, vacio -> null, de 3 a 60, solo letras, numeros, espacio y - _ / . #', () => {
    assert.deepEqual(C.validarComprobante('  TRX/12-3 #a.b_c  '), { valor: 'TRX/12-3 #a.b_c' });
    assert.deepEqual(C.validarComprobante('abc'), { valor: 'abc' });
    assert.deepEqual(C.validarComprobante('a'.repeat(60)), { valor: 'a'.repeat(60) });
    for (const v of [null, undefined, '', '   ']) assert.deepEqual(C.validarComprobante(v), { valor: null }, String(v));
    assert.match(C.validarComprobante('ab').error, /entre 3 y 60/);
    assert.match(C.validarComprobante('a'.repeat(61)).error, /entre 3 y 60/);
    for (const v of ['TRX;123', 'abc\\d', '<b>x</b>', 'ñandú12']) assert.match(C.validarComprobante(v).error, /solo admite/, v);
    assert.equal(C.validarComprobante(123).error, 'El comprobante debe ser texto.');
  });
  test('abono del administrador: obligatorio con transferencia, opcional con efectivo', () => {
    const sin = C.validarRegistroPago({ pedido_id: 1, monto: 1, metodo: 'transferencia' });
    assert.deepEqual(sin.errores, [{ campo: 'comprobante', mensaje: 'Indique el número de comprobante de la transferencia.' }]);
    assert.deepEqual(campos(C.validarRegistroPago({ pedido_id: 1, monto: 1, metodo: 'transferencia', comprobante: '  ' })), ['comprobante']);
    assert.deepEqual(C.validarRegistroPago({ pedido_id: 1, monto: 1, comprobante: 'REC-001' }).datos.comprobante, 'REC-001');
    assert.deepEqual(C.validarRegistroPago({ pedido_id: 1, monto: 1, metodo: 'efectivo' }).errores, []);
    // Un comprobante mal escrito da un solo error (formato), no dos.
    assert.deepEqual(C.validarRegistroPago({ pedido_id: 1, monto: 1, metodo: 'transferencia', comprobante: 'x;' }).errores.length, 1);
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
    assert.deepEqual(validarConfirmacion({ cobro: { monto: 30 } }).datos, { observacion: null, cobro: { monto: 30, metodo: 'efectivo', comprobante: null } });
    const r = validarConfirmacion({ observacion: 'ok', cobro: { monto: 25.5, metodo: 'transferencia', comprobante: 'TRX 77' } });
    assert.deepEqual(r.errores, []);
    assert.deepEqual(r.datos, { observacion: 'ok', cobro: { monto: 25.5, metodo: 'transferencia', comprobante: 'TRX 77' } });
  });
  test('transferencia sin comprobante -> cobro.comprobante', () => {
    const r = validarConfirmacion({ cobro: { monto: 25.5, metodo: 'transferencia' } });
    assert.deepEqual(r.errores, [{ campo: 'cobro.comprobante', mensaje: 'Indique el número de comprobante de la transferencia.' }]);
    assert.deepEqual(campos(validarConfirmacion({ cobro: { monto: 5, comprobante: 'x' } })), ['cobro.comprobante']);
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

describe('resolverCobroContado (D2): los dos modos de COBRO_CONTADO_OBLIGATORIO', () => {
  const estricto = { obligatorio: true };
  const transicion = { obligatorio: false };
  test('con cobro por el total exacto: se acepta en los dos modos', () => {
    for (const modo of [estricto, transicion]) {
      assert.deepEqual(C.resolverCobroContado(25.5, { monto: 25.5, metodo: 'efectivo', comprobante: null }, modo),
        { valor: { monto: 25.5, metodo: 'efectivo', comprobante: null, observacion: null } });
      assert.deepEqual(C.resolverCobroContado(0.3, { monto: 0.1 + 0.2, metodo: 'transferencia', comprobante: 'TRX-1' }, modo).valor,
        { monto: 0.3, metodo: 'transferencia', comprobante: 'TRX-1', observacion: null });
    }
  });
  test('con cobro distinto del total: error en cobro.monto en los dos modos', () => {
    for (const modo of [estricto, transicion]) {
      for (const monto of [25.49, 25.51, 10]) {
        assert.deepEqual(C.resolverCobroContado(25.5, { monto, metodo: 'efectivo', comprobante: null }, modo),
          { error: { campo: 'cobro.monto', mensaje: 'En un pedido al contado se cobra el total: $25.50.' } });
      }
    }
  });
  test('sin cobro, modo estricto (por defecto): error en cobro', () => {
    assert.deepEqual(C.resolverCobroContado(25.5, undefined, estricto),
      { error: { campo: 'cobro', mensaje: 'Indique el cobro de este pedido al contado: $25.50.' } });
  });
  test('sin cobro, modo transicion: se cobra el total en efectivo y queda marcado', () => {
    assert.deepEqual(C.resolverCobroContado(25.5, undefined, transicion),
      { valor: { monto: 25.5, metodo: 'efectivo', comprobante: null, observacion: C.OBS_TRANSICION } });
    assert.equal(C.OBS_TRANSICION, 'Cobro registrado sin datos de la app (transición M6)');
  });
});

describe('config COBRO_CONTADO_OBLIGATORIO', () => {
  // Proceso aparte con la variable fijada explicitamente (dotenv no pisa variables que ya existen).
  // Se imprime como texto (String) para que console.log no lo coloree cuando la terminal fuerza colores (FORCE_COLOR).
  const leer = (valor) => execFileSync(process.execPath, ['-e', 'process.stdout.write(String(require("./src/config/env").cobroContadoObligatorio))'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, JWT_SECRET: 'x'.repeat(40), COBRO_CONTADO_OBLIGATORIO: valor },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  test('vacio o espacios -> true (estricto por defecto)', () => {
    assert.equal(leer(''), 'true');
    assert.equal(leer('   '), 'true');
  });
  test('true / false sin importar mayusculas', () => {
    assert.equal(leer('true'), 'true');
    assert.equal(leer('TRUE'), 'true');
    assert.equal(leer('false'), 'false');
    assert.equal(leer(' False '), 'false');
  });
  test('otro valor -> el servidor no arranca', () => {
    assert.throws(() => leer('si'), /COBRO_CONTADO_OBLIGATORIO invalida/);
    assert.throws(() => leer('0'), /COBRO_CONTADO_OBLIGATORIO invalida/);
  });
});
