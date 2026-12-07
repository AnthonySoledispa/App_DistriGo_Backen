'use strict';
// Pruebas unitarias puras del Modulo 7 (reportes): filtros, totales en centavos, estado del stock, vencimiento del
// credito (D7-7 B), plazo de la tienda, "Pagar hasta" de la nota y PDF multipagina. Sin servidor ni BD.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { hoyNegocio, sumarDias } = require('../src/utils/fechas');
const R = require('../src/utils/validacionesReportes');
const { validarCamposCliente, validarPlazoCredito } = require('../src/utils/validacionesClientes');
const S = require('../src/services/reportes.service');
const { armarDatos } = require('../src/services/notaEntrega.service');
const { generarPdf } = require('../src/utils/pdfReporte');
const { generarPdf: pdfNota } = require('../src/utils/pdfNotaEntrega');

const campos = (r) => r.errores.map((e) => e.campo);
const hoy = hoyNegocio();
const textoDePdf = (buf) => [...buf.toString('latin1').matchAll(/\[([^\]]*)\]\s*TJ/g)]
  .map((m) => [...m[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join('')).join('\n');

describe('filtrosRango (D7-5)', () => {
  test('sin fechas: del dia 1 del mes actual a hoy', () => {
    const r = R.filtrosRango({}, '2026-12-07');
    assert.deepEqual(r, { filtros: { desde: '2026-12-01', hasta: '2026-12-07' }, errores: [] });
  });
  test('solo desde: hasta hoy; solo hasta: desde el dia 1 de ese mes', () => {
    assert.deepEqual(R.filtrosRango({ desde: '2026-11-20' }, '2026-12-07').filtros, { desde: '2026-11-20', hasta: '2026-12-07' });
    assert.deepEqual(R.filtrosRango({ hasta: '2026-11-20' }, '2026-12-07').filtros, { desde: '2026-11-01', hasta: '2026-11-20' });
  });
  test('desde = hasta es un dia valido', () => {
    assert.deepEqual(R.filtrosRango({ desde: '2026-12-03', hasta: '2026-12-03' }, '2026-12-07').errores, []);
  });
  test('rechaza desde > hasta, futuro, formato y fechas inexistentes', () => {
    assert.deepEqual(campos(R.filtrosRango({ desde: '2026-12-05', hasta: '2026-12-01' }, '2026-12-07')), ['desde']);
    assert.deepEqual(campos(R.filtrosRango({ hasta: '2026-12-08' }, '2026-12-07')), ['hasta']);
    assert.deepEqual(campos(R.filtrosRango({ desde: '2026-12-08' }, '2026-12-07')), ['desde']);
    assert.deepEqual(campos(R.filtrosRango({ desde: '07/12/2026' })), ['desde']);
    assert.deepEqual(campos(R.filtrosRango({ desde: '2026-02-30', hasta: 'x' })), ['desde', 'hasta']);
    assert.deepEqual(campos(R.filtrosRango({ desde: ['2026-12-01', '2026-12-02'] })), ['desde']);
  });
  test('maximo 366 dias: 366 si, 367 no', () => {
    assert.deepEqual(R.filtrosRango({ desde: '2025-12-07', hasta: '2026-12-07' }, '2026-12-07').errores, []); // 366 dias
    assert.deepEqual(campos(R.filtrosRango({ desde: '2025-12-06', hasta: '2026-12-07' }, '2026-12-07')), ['hasta']); // 367
  });
});

describe('limitesUtc: dia de Ecuador (UTC-5) en UTC', () => {
  test('inicio incluido y fin excluido a las 05:00 UTC', () => {
    assert.deepEqual(R.limitesUtc('2026-12-01', '2026-12-07'), { inicio: '2026-12-01 05:00:00', fin: '2026-12-08 05:00:00' });
    assert.deepEqual(R.limitesUtc('2026-12-31', '2026-12-31'), { inicio: '2026-12-31 05:00:00', fin: '2027-01-01 05:00:00' });
  });
});

describe('filtrosVentas / filtrosMasVendidos / filtrosStock / filtrosCuentasReporte', () => {
  test('agrupar es obligatorio y solo admite tienda, producto o ruta', () => {
    assert.deepEqual(campos(R.filtrosVentas({}, hoy)), ['agrupar']);
    assert.deepEqual(campos(R.filtrosVentas({ agrupar: 'dia' }, hoy)), ['agrupar']);
    for (const a of R.AGRUPACIONES) assert.deepEqual(R.filtrosVentas({ agrupar: a }, hoy).errores, []);
  });
  test('ruta_id, cliente_id y categoria_id son enteros positivos; la categoria solo por producto', () => {
    assert.deepEqual(campos(R.filtrosVentas({ agrupar: 'tienda', ruta_id: '0', cliente_id: 'x' }, hoy)), ['ruta_id', 'cliente_id']);
    const ok = R.filtrosVentas({ agrupar: 'producto', ruta_id: '2', cliente_id: '3', categoria_id: '4' }, hoy);
    assert.deepEqual(ok.errores, []);
    assert.deepEqual([ok.filtros.ruta_id, ok.filtros.cliente_id, ok.filtros.categoria_id], [2, 3, 4]);
    assert.deepEqual(campos(R.filtrosVentas({ agrupar: 'ruta', categoria_id: '4' }, hoy)), ['categoria_id']);
  });
  test('mas vendidos: limite 5 a 50 (10 por defecto) y criterio monto|cantidad', () => {
    const d = R.filtrosMasVendidos({}, hoy);
    assert.equal(d.filtros.limite, 10); assert.equal(d.filtros.criterio, 'monto');
    assert.deepEqual(R.filtrosMasVendidos({ limite: '5' }, hoy).errores, []);
    assert.deepEqual(R.filtrosMasVendidos({ limite: '50', criterio: 'cantidad' }, hoy).errores, []);
    assert.deepEqual(campos(R.filtrosMasVendidos({ limite: '4' }, hoy)), ['limite']);
    assert.deepEqual(campos(R.filtrosMasVendidos({ limite: '51', criterio: 'peso' }, hoy)), ['limite', 'criterio']);
  });
  test('stock: estado activo por defecto, solo_bajo booleano, buscar recortado', () => {
    assert.deepEqual(R.filtrosStock({}).filtros, { estado: 'activo', solo_bajo: false });
    assert.deepEqual(R.filtrosStock({ estado: 'todos', solo_bajo: 'true', buscar: ' pan ', categoria_id: '2' }).filtros,
      { estado: 'todos', solo_bajo: true, buscar: 'pan', categoria_id: 2 });
    assert.deepEqual(campos(R.filtrosStock({ estado: 'borrado', solo_bajo: 'si', categoria_id: '-1' })), ['categoria_id', 'estado', 'solo_bajo']);
  });
  test('cuentas por cobrar: ruta_id y buscar', () => {
    assert.deepEqual(R.filtrosCuentasReporte({ ruta_id: '3', buscar: 'a' }).filtros, { ruta_id: 3, buscar: 'a' });
    assert.deepEqual(campos(R.filtrosCuentasReporte({ ruta_id: '0' })), ['ruta_id']);
  });
});

describe('estadoStock (RF-46)', () => {
  test('agotado si 0, bajo si <= minimo, normal si mayor', () => {
    assert.equal(S.estadoStock(0, 0), 'agotado');
    assert.equal(S.estadoStock(0, 5), 'agotado');
    assert.equal(S.estadoStock(5, 5), 'bajo');
    assert.equal(S.estadoStock(0.5, 1), 'bajo');
    assert.equal(S.estadoStock(5.001, 5), 'normal');
  });
});

describe('totalesVentas: suma en centavos sin error de coma flotante', () => {
  test('0.1 + 0.2 da exactamente 0.3 y las columnas cuadran', () => {
    const t = S.totalesVentas([
      { pedidos: 1, total: 0.1, total_contado: 0.1, total_credito: 0 },
      { pedidos: 2, total: 0.2, total_contado: 0, total_credito: 0.2 },
    ]);
    assert.deepEqual(t, { pedidos: 3, total: 0.3, total_contado: 0.1, total_credito: 0.2 });
    const muchos = Array.from({ length: 1000 }, () => ({ pedidos: 1, total: 0.1, total_contado: 0.1, total_credito: 0 }));
    assert.equal(S.totalesVentas(muchos).total, 100);
  });
});

describe('vencimiento del credito (D7-7 B)', () => {
  const v = (entrega, plazo) => S.clasificarVencimiento(entrega, plazo, '2026-12-07');
  test('sin plazo: sin fecha limite ni vencido', () => {
    assert.deepEqual(v('2026-01-01', 0), { fecha_limite: null, dias_vencido: 0, tramo: 'sin_plazo' });
  });
  test('fecha limite = dia de entrega + plazo; vence hoy = al dia', () => {
    assert.deepEqual(v('2026-12-02', 5), { fecha_limite: '2026-12-07', dias_vencido: 0, tramo: 'al_dia' });
    assert.deepEqual(v('2026-12-07', 5), { fecha_limite: '2026-12-12', dias_vencido: 0, tramo: 'al_dia' });
  });
  test('tramos: 1, 15, 16, 30, 31 dias de vencido', () => {
    assert.deepEqual([v('2026-12-01', 5).dias_vencido, v('2026-12-01', 5).tramo], [1, 'de_1_a_15']);
    assert.equal(v('2026-11-17', 5).tramo, 'de_1_a_15'); // limite 11-22 -> 15 dias
    assert.equal(v('2026-11-16', 5).tramo, 'de_16_a_30'); // 16
  });
  test('limites exactos 30 y 31', () => {
    assert.deepEqual([v('2026-11-02', 5).dias_vencido, v('2026-11-02', 5).tramo], [30, 'de_16_a_30']);
    assert.deepEqual([v('2026-11-01', 5).dias_vencido, v('2026-11-01', 5).tramo], [31, 'mas_de_30']);
  });
  test('diaDeEntrega: entregado_en en hora de Ecuador, luego historial, luego fecha_pedido', () => {
    assert.equal(S.diaDeEntrega({ entregado_en: new Date('2026-12-02T04:59:59Z'), fecha_pedido: '2026-11-30' }), '2026-12-01');
    assert.equal(S.diaDeEntrega({ entregado_en: new Date('2026-12-02T05:00:00Z'), fecha_pedido: '2026-11-30' }), '2026-12-02');
    assert.equal(S.diaDeEntrega({ entregado_en: null, entregado_historial: new Date('2026-12-03T15:00:00Z'), fecha_pedido: '2026-11-30' }), '2026-12-03');
    assert.equal(S.diaDeEntrega({ entregado_en: null, entregado_historial: null, fecha_pedido: '2026-11-30' }), '2026-11-30');
  });
});

describe('plazo de credito de la tienda (D7-7 B)', () => {
  test('entero de 0 a 90', () => {
    for (const ok of [0, 1, 30, 90]) assert.deepEqual(validarPlazoCredito(ok), { valor: ok });
    for (const mal of [-1, 91, 1.5, '30', null, NaN, Infinity]) assert.ok(validarPlazoCredito(mal).error, String(mal));
  });
  test('es opcional al crear y se puede cambiar al editar', () => {
    const base = { nombre: 'Tienda Uno', contacto: 'Ana', telefono: '0991234567', direccion: 'Calle 1 y 2', limite_credito: 100 };
    assert.deepEqual(validarCamposCliente(base, { parcial: false }).errores, []);
    assert.equal(validarCamposCliente({ ...base, plazo_credito_dias: 15 }, { parcial: false }).datos.plazo_credito_dias, 15);
    assert.deepEqual(campos(validarCamposCliente({ ...base, plazo_credito_dias: 91 }, { parcial: false })), ['plazo_credito_dias']);
    assert.deepEqual(validarCamposCliente({ plazo_credito_dias: 0 }, { parcial: true }).datos, { plazo_credito_dias: 0 });
  });
});

describe('nota de entrega: "Pagar hasta" (D7-7 B)', () => {
  const entrega = (extra) => ({
    pedido_id: 7, tipo_pago: 'credito', estado: 'entregado', total: 10, cliente_nombre: 'Tienda', ruta_nombre: 'R1', repartidor_nombre: 'Rep',
    despachado_en: new Date('2026-12-01T14:00:00Z'), entregado_en: new Date('2026-12-02T14:00:00Z'), fecha_entrega: '2026-12-02',
    plazo_credito_dias: 15, ...extra,
  });
  const lineas = [{ producto_nombre: 'P', cantidad: 1, unidad_abreviatura: 'u', precio_unitario: 10, subtotal: 10 }];
  test('credito con plazo: entrega + plazo (hora de Ecuador)', () => {
    assert.equal(armarDatos(entrega(), lineas).pagar_hasta, '17/12/2026');
    // 02:00 del 03/12 en UTC es 21:00 del 02/12 en Ecuador: cuenta desde el 02/12.
    assert.equal(armarDatos(entrega({ entregado_en: new Date('2026-12-03T02:00:00Z') }), lineas).pagar_hasta, '17/12/2026');
  });
  test('despachado sin entregar: desde el dia previsto de la asignacion', () => {
    assert.equal(armarDatos(entrega({ estado: 'despachado', entregado_en: null, fecha_entrega: '2026-12-10' }), lineas).pagar_hasta, '25/12/2026');
  });
  test('sin la clave: contado, plazo 0 o dato ausente', () => {
    assert.ok(!('pagar_hasta' in armarDatos(entrega({ tipo_pago: 'contado' }), lineas)));
    assert.ok(!('pagar_hasta' in armarDatos(entrega({ plazo_credito_dias: 0 }), lineas)));
    assert.ok(!('pagar_hasta' in armarDatos(entrega({ plazo_credito_dias: undefined }), lineas)));
  });
  test('el PDF imprime "Pagar hasta: dd/mm/aaaa" solo si corresponde', async () => {
    const con = textoDePdf(await pdfNota(armarDatos(entrega(), lineas), { compress: false }));
    assert.match(con, /Pagar hasta:/); assert.match(con, /17\/12\/2026/);
    const sin = textoDePdf(await pdfNota(armarDatos(entrega({ plazo_credito_dias: 0 }), lineas), { compress: false }));
    assert.doesNotMatch(sin, /Pagar hasta/);
  });
});

describe('pdfReporte (RF-49)', () => {
  const columnas = [
    { titulo: 'Tienda', clave: 'n', peso: 4 }, { titulo: 'Pedidos', clave: 'p', peso: 1, formato: 'entero' },
    { titulo: 'Total', clave: 't', peso: 2, formato: 'dinero' },
  ];
  const base = (filas, extra = {}) => ({
    titulo: 'Reporte de ventas por tienda', negocio: 'DistriGO', filtros: ['Periodo: 01/12/2026 al 07/12/2026'], columnas, filas,
    totales: { n: 'TOTAL', p: filas.length, t: 1234.5 }, orientacion: 'portrait', generadoPor: 'Admin', generadoEn: '07/12/2026 10:30', ...extra,
  });
  test('un PDF valido con encabezado, filas y totales', async () => {
    const buf = await generarPdf(base([{ n: 'Tienda Ñandú', p: 3, t: 1000 }]), { compress: false });
    assert.equal(buf.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.match(buf.subarray(-16).toString('latin1'), /%%EOF\s*$/);
    const t = textoDePdf(buf);
    for (const s of ['DistriGO', 'Reporte de ventas por tienda', 'Generado el 07/12/2026 10:30 por Admin', 'Tienda Ñandú', '$1.000,00', 'TOTAL', '$1.234,50', 'Página 1 de 1']) {
      assert.ok(t.includes(s), `Falta "${s}"`);
    }
  });
  test('varias paginas: cabecera repetida y numeracion "Pagina i de n"', async () => {
    const filas = Array.from({ length: 150 }, (_, i) => ({ n: `Tienda ${i + 1}`, p: 1, t: 10 }));
    const buf = await generarPdf(base(filas), { compress: false });
    const t = textoDePdf(buf);
    const paginas = (buf.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
    assert.ok(paginas >= 3, `paginas: ${paginas}`);
    assert.equal(t.split('\n').filter((l) => l === 'Tienda').length, paginas); // una cabecera por pagina
    assert.ok(t.includes(`Página ${paginas} de ${paginas}`));
    assert.ok(t.includes('Tienda 150') && t.includes('$1.234,50'));
  });
  test('sin filas: avisa que no hay datos; horizontal y nombres largos no rompen', async () => {
    const vacio = textoDePdf(await generarPdf(base([], { orientacion: 'landscape', totales: null }), { compress: false }));
    assert.ok(vacio.includes('No hay datos para los filtros elegidos.'));
    const largo = await generarPdf(base([{ n: 'X'.repeat(300), p: 1, t: 5 }]), { compress: true });
    assert.equal(largo.subarray(0, 5).toString('latin1'), '%PDF-');
  });
});

test('sumarDias coherente con las fechas de hoy', () => {
  assert.equal(sumarDias(hoy, 0), hoy);
});
