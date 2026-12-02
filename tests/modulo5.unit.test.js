'use strict';
// Pruebas unitarias puras del Modulo 5 (fechas, config y validaciones de despachos). Sin servidor ni BD.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { diaSemana, hoyNegocio, sumarDias } = require('../src/utils/fechas');
const V = require('../src/utils/validacionesDespachos');
const { validarCamposRuta } = require('../src/utils/validacionesClientes');

const campos = (r) => r.errores.map((e) => e.campo);
const hoy = hoyNegocio();
const mas = (n) => sumarDias(hoy, n);

describe('diaSemana', () => {
  test('dias conocidos', () => {
    assert.equal(diaSemana('2026-12-01'), 'martes');
    assert.equal(diaSemana('2026-11-29'), 'domingo');
    assert.equal(diaSemana('2026-11-30'), 'lunes');
    assert.equal(diaSemana('2027-01-01'), 'viernes'); // cambio de anio
    assert.equal(diaSemana('2026-12-31'), 'jueves');
    assert.equal(diaSemana('2024-02-29'), 'jueves'); // bisiesto
  });
  test('invalidas -> null', () => {
    for (const v of ['2026-02-30', '2026-13-01', 'abc', '', null, undefined, 20260101, '2026-1-1']) {
      assert.equal(diaSemana(v), null);
    }
  });
});

describe('env negocioNombre', () => {
  // Se evalua en un proceso hijo con variables controladas (no depende del .env real).
  const leer = (valor) => execFileSync(process.execPath, ['-e', 'console.log(require("./src/config/env").negocioNombre)'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, JWT_SECRET: 'x'.repeat(40), NEGOCIO_NOMBRE: valor },
    encoding: 'utf8',
  }).trim();
  test('vacio o espacios -> DistriGO; con valor -> recortado', () => {
    assert.equal(leer(''), 'DistriGO');
    assert.equal(leer('   '), 'DistriGO');
    assert.equal(leer('  Mi Tienda  '), 'Mi Tienda');
  });
});

describe('validarDiasVisita', () => {
  test('validos y orden de semana', () => {
    assert.deepEqual(V.validarDiasVisita(['viernes', 'lunes', 'domingo']), { valor: ['lunes', 'viernes', 'domingo'] });
    assert.deepEqual(V.validarDiasVisita([...V.DIAS_SEMANA].reverse()).valor, V.DIAS_SEMANA);
    assert.deepEqual(V.validarDiasVisita(['martes']), { valor: ['martes'] });
  });
  test('[] y null -> null', () => {
    assert.deepEqual(V.validarDiasVisita([]), { valor: null });
    assert.deepEqual(V.validarDiasVisita(null), { valor: null });
  });
  test('invalidos', () => {
    for (const v of ['lunes', {}, 5, ['lunes', 'lunes'], ['Lunes'], ['miércoles'], ['x'], [1], [...V.DIAS_SEMANA, 'lunes']]) {
      assert.ok(V.validarDiasVisita(v).error, JSON.stringify(v));
    }
  });
});

describe('validarAsignacion', () => {
  const base = (extra = {}) => ({ ruta_id: 1, repartidor_id: 2, fecha: hoy, ...extra });
  test('valida: hoy y hoy+30', () => {
    assert.deepEqual(V.validarAsignacion(base()).errores, []);
    assert.deepEqual(V.validarAsignacion(base({ fecha: mas(30) })).datos, { ruta_id: 1, repartidor_id: 2, fecha: mas(30) });
  });
  test('fecha ayer, hoy+31 e irreal', () => {
    assert.deepEqual(campos(V.validarAsignacion(base({ fecha: mas(-1) }))), ['fecha']);
    assert.deepEqual(campos(V.validarAsignacion(base({ fecha: mas(31) }))), ['fecha']);
    assert.deepEqual(campos(V.validarAsignacion(base({ fecha: '2026-02-30' }))), ['fecha']);
  });
  test('faltantes, extra y tipos', () => {
    assert.deepEqual(campos(V.validarAsignacion({})).sort(), ['fecha', 'repartidor_id', 'ruta_id']);
    assert.deepEqual(campos(V.validarAsignacion(base({ extra: 1 }))), ['extra']);
    assert.deepEqual(campos(V.validarAsignacion(base({ ruta_id: 0 }))), ['ruta_id']);
    assert.deepEqual(campos(V.validarAsignacion(base({ repartidor_id: 'a' }))), ['repartidor_id']);
    assert.deepEqual(campos(V.validarAsignacion([])), ['cuerpo']);
  });
});

describe('validarCambioRepartidor', () => {
  test('casos', () => {
    assert.deepEqual(V.validarCambioRepartidor({ repartidor_id: 3 }).datos, { repartidor_id: 3 });
    assert.deepEqual(campos(V.validarCambioRepartidor({})), ['repartidor_id']);
    assert.deepEqual(campos(V.validarCambioRepartidor({ repartidor_id: 3, fecha: hoy })), ['fecha']);
    assert.deepEqual(campos(V.validarCambioRepartidor({ repartidor_id: -1 })), ['repartidor_id']);
  });
});

describe('filtrosAsignaciones', () => {
  test('por defecto fecha = hoy', () => {
    assert.deepEqual(V.filtrosAsignaciones({}), { filtros: { fecha: hoy }, errores: [] });
  });
  test('fecha, ruta y repartidor', () => {
    const r = V.filtrosAsignaciones({ fecha: '2026-12-05', ruta_id: '2', repartidor_id: '3' });
    assert.deepEqual(r.filtros, { fecha: '2026-12-05', ruta_id: 2, repartidor_id: 3 });
    assert.deepEqual(r.errores, []);
  });
  test('rango de 31 dias valido, de 32 invalido, invertido invalido', () => {
    const ok = V.filtrosAsignaciones({ desde: '2026-12-01', hasta: '2026-12-31' });
    assert.deepEqual(ok.errores, []);
    assert.equal(ok.filtros.fecha, undefined);
    assert.deepEqual(campos(V.filtrosAsignaciones({ desde: '2026-12-01', hasta: '2027-01-01' })), ['hasta']);
    assert.deepEqual(campos(V.filtrosAsignaciones({ desde: '2026-12-05', hasta: '2026-12-01' })), ['desde']);
  });
  test('combinaciones y valores invalidos', () => {
    assert.deepEqual(campos(V.filtrosAsignaciones({ fecha: '2026-12-01', desde: '2026-12-01', hasta: '2026-12-02' })), ['fecha']);
    assert.deepEqual(campos(V.filtrosAsignaciones({ desde: '2026-12-01' })), ['hasta']);
    assert.deepEqual(campos(V.filtrosAsignaciones({ fecha: 'x' })), ['fecha']);
    assert.deepEqual(campos(V.filtrosAsignaciones({ ruta_id: '0' })), ['ruta_id']);
  });
});

describe('validarDespacho', () => {
  test('vacio y opcionales', () => {
    assert.deepEqual(V.validarDespacho({}), { datos: {}, errores: [] });
    assert.deepEqual(V.validarDespacho(undefined).errores, []);
    assert.deepEqual(V.validarDespacho({ ruta_id: 4, fecha_entrega: mas(30) }).datos, { ruta_id: 4, fecha_entrega: mas(30) });
    assert.deepEqual(V.validarDespacho({ fecha_entrega: hoy }).errores, []);
  });
  test('invalidos', () => {
    assert.deepEqual(campos(V.validarDespacho({ fecha_entrega: mas(-1) })), ['fecha_entrega']);
    assert.deepEqual(campos(V.validarDespacho({ fecha_entrega: mas(31) })), ['fecha_entrega']);
    assert.deepEqual(campos(V.validarDespacho({ ruta_id: 0 })), ['ruta_id']);
    assert.deepEqual(campos(V.validarDespacho({ ruta_id: null })), ['ruta_id']);
    assert.deepEqual(campos(V.validarDespacho({ otro: 1 })), ['otro']);
    assert.equal(V.validarDespacho({ otro: 1 }).errores[0].mensaje, 'Campo no permitido.');
    assert.deepEqual(campos(V.validarDespacho([])), ['cuerpo']);
  });
});

describe('validarConfirmacion', () => {
  test('validos', () => {
    assert.deepEqual(V.validarConfirmacion({}).datos, { observacion: null });
    assert.deepEqual(V.validarConfirmacion({ observacion: '  ok  ' }).datos, { observacion: 'ok' });
    assert.deepEqual(V.validarConfirmacion({ observacion: '   ' }).datos, { observacion: null });
    assert.deepEqual(V.validarConfirmacion({ observacion: 'a'.repeat(255) }).errores, []);
  });
  test('invalidos', () => {
    assert.deepEqual(campos(V.validarConfirmacion({ observacion: 'a'.repeat(256) })), ['observacion']);
    assert.deepEqual(campos(V.validarConfirmacion({ observacion: 5 })), ['observacion']);
    assert.deepEqual(campos(V.validarConfirmacion({ x: 1 })), ['x']);
  });
});

describe('validarCamposRuta con dias_visita', () => {
  test('acepta dias_visita y conserva lo anterior', () => {
    const r = validarCamposRuta({ nombre: 'Ruta Norte', dias_visita: ['miercoles', 'lunes'] }, { parcial: false });
    assert.deepEqual(r.errores, []);
    assert.deepEqual(r.datos, { nombre: 'Ruta Norte', dias_visita: ['lunes', 'miercoles'] });
    assert.equal(validarCamposRuta({ nombre: 'Ruta Norte', dias_visita: [] }, { parcial: false }).datos.dias_visita, null);
    assert.deepEqual(validarCamposRuta({ dias_visita: ['martes'] }, { parcial: true }).errores, []);
  });
  test('sigue rechazando lo de antes', () => {
    assert.deepEqual(campos(validarCamposRuta({}, { parcial: false })), ['nombre']);
    assert.deepEqual(campos(validarCamposRuta({ nombre: 'a' }, { parcial: false })), ['nombre']);
    assert.deepEqual(campos(validarCamposRuta({ nombre: 'Ruta', foo: 1 }, { parcial: false })), ['foo']);
    assert.deepEqual(campos(validarCamposRuta({}, { parcial: true })), ['cuerpo']);
    assert.deepEqual(campos(validarCamposRuta({ nombre: 'Ruta', dias_visita: ['x'] }, { parcial: false })), ['dias_visita']);
  });
});
