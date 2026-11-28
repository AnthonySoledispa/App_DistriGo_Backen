'use strict';
// Aritmetica monetaria exacta del Modulo 4 (sin coma flotante en el calculo). Funciones puras.

const MAX_TOTAL = 9999999999.99;

/**
 * Convierte un numero a entero escalado (BigInt) con `decimales` digitos.
 * toFixed trabaja sobre el valor decimal exacto y redondea a la escala pedida, asi se elimina el ruido
 * de coma flotante (p. ej. 1.335 -> 1335000 con 6 decimales).
 */
function aEscala(numero, decimales) {
  if (typeof numero !== 'number' || !Number.isFinite(numero)) throw new TypeError('Valor numerico invalido.');
  return BigInt(numero.toFixed(decimales).replace('.', ''));
}

/** Centavos (BigInt) a number con 2 decimales. */
function centavosANumero(centavos) {
  return Number(centavos) / 100;
}

/** Subtotal de una linea en centavos (BigInt): cantidad en milesimas x precio, redondeo mitad hacia arriba. */
function subtotalCentavos(cantidad, precio) {
  const milesimas = aEscala(cantidad, 3);
  const micros = aEscala(precio, 6); // admite precios con mas de 2 decimales; el resultado se redondea a centavos
  const producto = milesimas * micros; // escala 1e9
  const divisor = 10000000n; // 1e9 -> 1e2
  const mitad = divisor / 2n;
  // Mitad hacia arriba: floor((producto + mitad) / divisor), tambien correcto para negativos.
  let c = (producto + mitad) / divisor;
  if (producto + mitad < 0n && (producto + mitad) % divisor !== 0n) c -= 1n;
  return c;
}

/** Subtotal de una linea como number con 2 decimales. */
function subtotalLinea(cantidad, precio) {
  return centavosANumero(subtotalCentavos(cantidad, precio));
}

/** Total del pedido: suma exacta en centavos de los subtotales (numbers con 2 decimales). */
function totalPedido(subtotales) {
  let total = 0n;
  for (const s of subtotales) total += aEscala(s, 2);
  return centavosANumero(total);
}

module.exports = { MAX_TOTAL, subtotalLinea, totalPedido };
