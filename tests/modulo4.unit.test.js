'use strict';
// Pruebas unitarias puras del Modulo 4 (montos y validaciones de pedidos). Sin servidor ni BD.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { subtotalLinea, totalPedido, MAX_TOTAL } = require('../src/utils/montos');
const { validarCrearPedido, validarCancelacion, filtrosPedidos } = require('../src/utils/validacionesPedidos');

const base = (extra = {}) => ({ cliente_id: 1, tipo_pago: 'contado', lineas: [{ producto_id: 1, cantidad: 2 }], ...extra });
const campos = (r) => r.errores.map((e) => e.campo);
const mensaje = (r, campo) => r.errores.find((e) => e.campo === campo)?.mensaje;

describe('montos (P4-04, P4-30)', () => {
  test('redondeo mitad hacia arriba a centavos', () => {
    assert.equal(subtotalLinea(3, 1.335), 4.01);
    assert.equal(subtotalLinea(0.333, 2.99), 1.00);
    assert.equal(subtotalLinea(2.5, 10.5), 26.25);
    assert.equal(subtotalLinea(1, 0.1), 0.1);
    assert.equal(subtotalLinea(3, 0.1), 0.3);
  });

  test('exacto con valores grandes', () => {
    // 999999999.999 x 99999999.99 = 99999999889999999.99... : se compara contra BigInt exacto (cantidad*1000 x precio*100 / 1000)
    const esperado = (999999999999n * 9999999999n + 500n) / 1000n;
    assert.equal(subtotalLinea(999999999.999, 99999999.99), Number(esperado) / 100);
    assert.equal(subtotalLinea(1000000, 9999.99), 9999990000);
    assert.equal(subtotalLinea(100000, 99999.99), 9999999000);
  });

  test('totalPedido suma en centavos sin deriva', () => {
    assert.equal(totalPedido([0.1, 0.2]), 0.3);
    assert.equal(totalPedido(new Array(10).fill(0.1)), 1);
    assert.equal(totalPedido([]), 0);
    assert.equal(totalPedido([9999999999.98, 0.01]), MAX_TOTAL);
    assert.equal(MAX_TOTAL, 9999999999.99);
  });
});

describe('validarCrearPedido (P4-19, P4-22)', () => {
  test('pedido valido; observacion vacia pasa a null', () => {
    const r = validarCrearPedido(base({ observacion: '   ' }));
    assert.deepEqual(r.errores, []);
    assert.deepEqual(r.datos, { cliente_id: 1, tipo_pago: 'contado', lineas: [{ producto_id: 1, cantidad: 2 }], observacion: null });
    assert.equal(validarCrearPedido(base({ observacion: ' Dejar en puerta ' })).datos.observacion, 'Dejar en puerta');
  });

  test('campos obligatorios, tipo_pago invalido y observacion larga', () => {
    assert.deepEqual(campos(validarCrearPedido({})).sort(), ['cliente_id', 'lineas', 'tipo_pago']);
    assert.deepEqual(campos(validarCrearPedido(base({ tipo_pago: 'tarjeta' }))), ['tipo_pago']);
    assert.deepEqual(campos(validarCrearPedido(base({ cliente_id: 0 }))), ['cliente_id']);
    assert.deepEqual(campos(validarCrearPedido(base({ observacion: 'x'.repeat(256) }))), ['observacion']);
    assert.deepEqual(validarCrearPedido(base({ observacion: 'x'.repeat(255) })).errores, []);
  });

  test('campos calculados o ajenos no permitidos', () => {
    for (const c of ['precio_unitario', 'subtotal', 'total', 'estado']) {
      const r = validarCrearPedido(base({ [c]: 1 }));
      assert.equal(mensaje(r, c), 'Campo no permitido.', c);
    }
    const r = validarCrearPedido(base({ lineas: [{ producto_id: 1, cantidad: 1, precio_unitario: 5 }] }));
    assert.equal(mensaje(r, 'lineas[0].precio_unitario'), 'Campo no permitido.');
    assert.equal(mensaje(validarCrearPedido(base({ lineas: [{ producto_id: 1, cantidad: 1, subtotal: 5 }] })), 'lineas[0].subtotal'), 'Campo no permitido.');
  });

  test('lineas: 1 a 50, tipo lista', () => {
    assert.deepEqual(campos(validarCrearPedido(base({ lineas: [] }))), ['lineas']);
    assert.deepEqual(campos(validarCrearPedido(base({ lineas: 'x' }))), ['lineas']);
    const n = (k) => Array.from({ length: k }, (_, i) => ({ producto_id: i + 1, cantidad: 1 }));
    assert.deepEqual(validarCrearPedido(base({ lineas: n(50) })).errores, []);
    assert.deepEqual(campos(validarCrearPedido(base({ lineas: n(51) }))), ['lineas']);
  });

  test('cantidad y producto con campo lineas[i].campo', () => {
    const r = validarCrearPedido(base({ lineas: [
      { producto_id: 1, cantidad: 1 }, { producto_id: 2, cantidad: 0 },
      { producto_id: 3, cantidad: -1 }, { producto_id: 4, cantidad: 1.2345 },
      { producto_id: 5, cantidad: '2' }, { producto_id: 'abc', cantidad: 1 }, { cantidad: 1 }, { producto_id: 7 },
    ] }));
    assert.deepEqual(campos(r), [
      'lineas[1].cantidad', 'lineas[2].cantidad', 'lineas[3].cantidad', 'lineas[4].cantidad',
      'lineas[5].producto_id', 'lineas[6].producto_id', 'lineas[7].cantidad',
    ]);
    assert.deepEqual(validarCrearPedido(base({ lineas: [{ producto_id: 1, cantidad: 0.125 }] })).errores, []);
  });

  test('producto repetido', () => {
    const r = validarCrearPedido(base({ lineas: [{ producto_id: 1, cantidad: 1 }, { producto_id: 2, cantidad: 1 }, { producto_id: '1', cantidad: 3 }] }));
    assert.deepEqual(campos(r), ['lineas[2].producto_id']);
    assert.equal(mensaje(r, 'lineas[2].producto_id'), 'Producto repetido en el pedido');
  });
});

describe('validarCancelacion (P4-19b)', () => {
  test('motivo obligatorio: ausente, null, vacio o espacios', () => {
    for (const cuerpo of [{}, { motivo: null }, { motivo: '' }, { motivo: '    ' }]) {
      const r = validarCancelacion(cuerpo);
      assert.deepEqual(campos(r), ['motivo']);
      assert.equal(mensaje(r, 'motivo'), 'Indique el motivo de la cancelación.');
    }
  });

  test('longitud 3 a 255 tras recortar', () => {
    assert.deepEqual(campos(validarCancelacion({ motivo: 'ab' })), ['motivo']);
    assert.deepEqual(campos(validarCancelacion({ motivo: '  ab  ' })), ['motivo']);
    assert.deepEqual(campos(validarCancelacion({ motivo: 'x'.repeat(256) })), ['motivo']);
    assert.deepEqual(campos(validarCancelacion({ motivo: 5 })), ['motivo']);
    assert.deepEqual(validarCancelacion({ motivo: 'abc' }).datos, { motivo: 'abc' });
    assert.deepEqual(validarCancelacion({ motivo: ` ${'x'.repeat(255)} ` }).datos, { motivo: 'x'.repeat(255) });
  });

  test('campos adicionales no permitidos', () => {
    const r = validarCancelacion({ motivo: 'Cliente lo pidio', estado: 'cancelado' });
    assert.equal(mensaje(r, 'estado'), 'Campo no permitido.');
  });
});

describe('filtrosPedidos', () => {
  test('valores por defecto', () => {
    const r = filtrosPedidos({});
    assert.deepEqual(r.errores, []);
    assert.deepEqual(r.filtros, { pagina: 1, limite: 20 });
  });

  test('filtros validos', () => {
    const r = filtrosPedidos({ estado: 'pendiente', cliente_id: '3', tipo_pago: 'credito', desde: '2026-01-01', hasta: '2026-02-28', pagina: '2', limite: '100' });
    assert.deepEqual(r.errores, []);
    assert.deepEqual(r.filtros, { estado: 'pendiente', cliente_id: 3, tipo_pago: 'credito', desde: '2026-01-01', hasta: '2026-02-28', pagina: 2, limite: 100 });
  });

  test('filtros invalidos', () => {
    const r = filtrosPedidos({ estado: 'x', tipo_pago: 'y', cliente_id: '0', desde: '2026-02-30', hasta: 'hoy', pagina: '0', limite: '101' });
    assert.deepEqual(campos(r).sort(), ['cliente_id', 'desde', 'estado', 'hasta', 'limite', 'pagina', 'tipo_pago']);
    assert.deepEqual(campos(filtrosPedidos({ desde: '2026-03-01', hasta: '2026-02-01' })), ['desde']);
    assert.deepEqual(campos(filtrosPedidos({ limite: '0' })), ['limite']);
  });
});
