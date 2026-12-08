'use strict';
// Genera el PDF de la nota de entrega (Modulo 5, B8) con pdfkit y la fuente estandar Helvetica (codificacion WinAnsi).
const PDFDocument = require('pdfkit');

const MARGEN = 50;
const ANCHO = 595.28 - 2 * MARGEN; // A4
const PIE_RESERVA = 130; // espacio que debe quedar tras el total para las firmas
const COL = { prod: MARGEN, cant: MARGEN + 245, precio: MARGEN + 345, sub: MARGEN + 425 };
const ANCHO_COL = { prod: 235, cant: 90, precio: 70, sub: ANCHO - 425 };

// Caracteres de Windows-1252 fuera de Latin-1 que Helvetica (WinAnsi) si representa.
const EXTRA_WINANSI = new Set(Array.from('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'));

/** Deja solo caracteres que Helvetica puede escribir; los demas pierden el acento o pasan a '?'. */
function seguro(valor) {
  const texto = valor === null || valor === undefined ? '' : String(valor);
  let r = '';
  for (const ch of texto.normalize('NFC')) {
    const c = ch.codePointAt(0);
    if (c === 9 || c === 10 || c === 13) r += ' ';
    else if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || EXTRA_WINANSI.has(ch)) r += ch;
    else {
      const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
      r += /^[\x20-\x7e\xa0-\xff]$/.test(base) ? base : '?';
    }
  }
  return r;
}

function agrupar(entero) { return entero.replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }

/** $1.234,50 */
function dinero(n) {
  const [e, d] = Math.abs(Number(n)).toFixed(2).split('.');
  return `${Number(n) < 0 ? '-' : ''}$${agrupar(e)},${d}`;
}

/** Cantidad con coma decimal (hasta 3 decimales, sin ceros sobrantes). */
function cantidad(n) {
  const [e, d] = Number(n).toFixed(3).split('.');
  const dec = d.replace(/0+$/, '');
  return agrupar(e) + (dec ? `,${dec}` : '');
}

/**
 * @param {object} datos resultado de datosNota
 * @param {{compress?: boolean}} [opciones] compress:false solo para pruebas (texto legible en el PDF)
 * @returns {Promise<Buffer>}
 */
function generarPdf(datos, { compress = true } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4', margin: MARGEN, compress,
      info: { Title: seguro(datos.nota_numero), Author: seguro(datos.negocio), Subject: 'Nota de entrega', Creator: seguro(datos.negocio) },
    });
    const trozos = [];
    doc.on('data', (t) => trozos.push(t));
    doc.on('end', () => resolve(Buffer.concat(trozos)));
    doc.on('error', reject);

    try {
      const T = (t, x, y, o = {}) => doc.text(seguro(t), x, y, o);

      // Encabezado
      doc.font('Helvetica-Bold').fontSize(18);
      T(datos.negocio, MARGEN, MARGEN, { width: ANCHO });
      doc.font('Helvetica-Bold').fontSize(14);
      T(`NOTA DE ENTREGA ${datos.nota_numero}`, MARGEN, doc.y + 4, { width: ANCHO });
      doc.moveDown(0.5);
      doc.font('Helvetica').fontSize(10);
      T(`Fecha de despacho: ${datos.fecha_despacho ?? '-'}`, MARGEN, doc.y);
      T(`Pedido: ${datos.pedido.numero}`, MARGEN, doc.y);
      T(`Forma de pago: ${datos.pedido.tipo_pago}`, MARGEN, doc.y);
      doc.moveDown(0.8);

      const bloque = (titulo, filas) => {
        doc.font('Helvetica-Bold').fontSize(11);
        T(titulo, MARGEN, doc.y);
        doc.moveTo(MARGEN, doc.y + 1).lineTo(MARGEN + ANCHO, doc.y + 1).lineWidth(0.5).stroke('#888888');
        doc.moveDown(0.3);
        for (const [k, v] of filas) {
          doc.font('Helvetica-Bold').fontSize(10);
          const y = doc.y;
          T(`${k}:`, MARGEN, y, { width: 90, lineBreak: false });
          doc.font('Helvetica');
          T(v || '-', MARGEN + 95, y, { width: ANCHO - 95 });
        }
        doc.moveDown(0.8);
      };
      bloque('TIENDA', [
        ['Nombre', datos.tienda.nombre], ['Contacto', datos.tienda.contacto],
        ['Teléfono', datos.tienda.telefono], ['Dirección', datos.tienda.direccion],
      ]);
      bloque('ENTREGA', [
        ['Ruta', datos.ruta], ['Repartidor', datos.repartidor], ['Fecha de entrega', datos.fecha_entrega],
        ...(datos.pagar_hasta ? [['Pagar hasta', datos.pagar_hasta]] : []),
      ]);

      // Tabla de lineas; la cabecera se repite en cada pagina.
      const cabeceraTabla = () => {
        const y = doc.y;
        doc.rect(MARGEN, y - 2, ANCHO, 16).fill('#e6e6e6');
        doc.fillColor('#000000').font('Helvetica-Bold').fontSize(10);
        T('Producto', COL.prod + 3, y + 1, { width: ANCHO_COL.prod, lineBreak: false });
        T('Cantidad', COL.cant, y + 1, { width: ANCHO_COL.cant, align: 'right', lineBreak: false });
        T('Precio unit.', COL.precio, y + 1, { width: ANCHO_COL.precio, align: 'right', lineBreak: false });
        T('Subtotal', COL.sub, y + 1, { width: ANCHO_COL.sub - 3, align: 'right', lineBreak: false });
        doc.y = y + 18;
        doc.x = MARGEN;
      };
      const limiteY = () => doc.page.height - MARGEN;
      cabeceraTabla();
      doc.font('Helvetica').fontSize(10);
      for (const l of datos.lineas) {
        const nombre = seguro(l.producto);
        const alto = Math.max(doc.heightOfString(nombre, { width: ANCHO_COL.prod }), 12) + 4;
        if (doc.y + alto > limiteY()) {
          doc.addPage();
          cabeceraTabla();
          doc.font('Helvetica').fontSize(10);
        }
        const y = doc.y;
        doc.fillColor('#000000');
        T(nombre, COL.prod + 3, y, { width: ANCHO_COL.prod });
        T(`${cantidad(l.cantidad)} ${l.unidad ?? ''}`.trim(), COL.cant, y, { width: ANCHO_COL.cant, align: 'right', lineBreak: false });
        T(dinero(l.precio_unitario), COL.precio, y, { width: ANCHO_COL.precio, align: 'right', lineBreak: false });
        T(dinero(l.subtotal), COL.sub, y, { width: ANCHO_COL.sub - 3, align: 'right', lineBreak: false });
        doc.moveTo(MARGEN, y + alto - 2).lineTo(MARGEN + ANCHO, y + alto - 2).lineWidth(0.25).stroke('#cccccc');
        doc.y = y + alto;
        doc.x = MARGEN;
      }

      // Total y firmas: si no caben, pasan completos a una pagina nueva.
      if (doc.y + PIE_RESERVA > limiteY()) doc.addPage();
      doc.moveDown(0.6);
      doc.fillColor('#000000').font('Helvetica-Bold').fontSize(14);
      T(`TOTAL: ${dinero(datos.total)}`, MARGEN, doc.y, { width: ANCHO, align: 'right' });
      if (datos.entregado_en) {
        doc.moveDown(0.4);
        doc.font('Helvetica').fontSize(10);
        T(`Entregado el ${datos.entregado_en}`, MARGEN, doc.y, { width: ANCHO });
      }
      const yFirma = Math.min(doc.y + 55, limiteY() - 30);
      const ancho = (ANCHO - 40) / 2;
      doc.lineWidth(0.8);
      doc.moveTo(MARGEN, yFirma).lineTo(MARGEN + ancho, yFirma).stroke('#000000');
      doc.moveTo(MARGEN + ancho + 40, yFirma).lineTo(MARGEN + ANCHO, yFirma).stroke('#000000');
      doc.font('Helvetica').fontSize(10);
      T('Entregado por', MARGEN, yFirma + 4, { width: ancho, align: 'center', lineBreak: false });
      T('Recibido por (nombre y firma)', MARGEN + ancho + 40, yFirma + 4, { width: ancho, align: 'center', lineBreak: false });
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

module.exports = { generarPdf, seguro, dinero, cantidad };
