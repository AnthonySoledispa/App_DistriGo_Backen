'use strict';
// PDF de los reportes del Modulo 7 (RF-49, D7-4) con pdfkit y Helvetica, igual que la nota de entrega.
// Encabezado (negocio, titulo, filtros, quien y cuando), tabla con cabecera repetida en cada pagina, fila de totales
// y "Pagina i de n". A4 vertical u horizontal segun el reporte.
const PDFDocument = require('pdfkit');
const { seguro, dinero, cantidad } = require('./pdfNotaEntrega');

const MARGEN = 40;
const ALTO_CABECERA = 18;
const PIE_RESERVA = 28; // espacio inferior para "Pagina i de n"

function formatear(valor, formato) {
  if (valor === null || valor === undefined || valor === '') return '-';
  if (formato === 'dinero') return dinero(valor);
  if (formato === 'cantidad') return cantidad(valor);
  if (formato === 'entero') return String(Math.round(Number(valor)));
  return String(valor);
}

/**
 * @param {object} e { titulo, negocio, filtros: string[], columnas: [{titulo, clave, peso, formato?}], filas, totales?,
 *   orientacion: 'portrait'|'landscape', generadoPor, generadoEn }
 * @param {{compress?: boolean}} [opciones] compress:false solo para pruebas (texto legible en el PDF)
 * @returns {Promise<Buffer>}
 */
function generarPdf(e, { compress = true } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4', layout: e.orientacion === 'landscape' ? 'landscape' : 'portrait', margin: MARGEN, compress, bufferPages: true,
      info: { Title: seguro(e.titulo), Author: seguro(e.negocio), Subject: 'Reporte', Creator: seguro(e.negocio) },
    });
    const trozos = [];
    doc.on('data', (t) => trozos.push(t));
    doc.on('end', () => resolve(Buffer.concat(trozos)));
    doc.on('error', reject);

    try {
      const T = (t, x, y, o = {}) => doc.text(seguro(t), x, y, o);
      const ancho = doc.page.width - 2 * MARGEN;
      const limiteY = () => doc.page.height - MARGEN - PIE_RESERVA;
      const pesoTotal = e.columnas.reduce((s, c) => s + c.peso, 0);
      let x = MARGEN;
      const cols = e.columnas.map((c) => {
        const w = (c.peso / pesoTotal) * ancho;
        const col = { ...c, x, w };
        x += w;
        return col;
      });
      const alinear = (c) => (c.formato ? 'right' : 'left');

      // Encabezado del reporte.
      doc.font('Helvetica-Bold').fontSize(16);
      T(e.negocio, MARGEN, MARGEN, { width: ancho });
      doc.font('Helvetica-Bold').fontSize(13);
      T(e.titulo, MARGEN, doc.y + 2, { width: ancho });
      doc.font('Helvetica').fontSize(9);
      for (const linea of e.filtros) T(linea, MARGEN, doc.y + 1, { width: ancho });
      T(`Generado el ${e.generadoEn} por ${e.generadoPor}`, MARGEN, doc.y + 1, { width: ancho });
      doc.moveDown(0.8);

      const cabeceraTabla = () => {
        const y = doc.y;
        doc.rect(MARGEN, y - 2, ancho, ALTO_CABECERA).fill('#e6e6e6');
        doc.fillColor('#000000').font('Helvetica-Bold').fontSize(9);
        for (const c of cols) T(c.titulo, c.x + 2, y + 2, { width: c.w - 4, align: alinear(c), lineBreak: false });
        doc.y = y + ALTO_CABECERA + 2;
        doc.x = MARGEN;
      };
      cabeceraTabla();

      const fila = (valores, { negrita = false, linea = true } = {}) => {
        doc.font(negrita ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
        const textos = cols.map((c) => seguro(formatear(valores[c.clave], c.formato)));
        const alto = Math.max(...cols.map((c, i) => doc.heightOfString(textos[i], { width: c.w - 4 })), 11) + 4;
        if (doc.y + alto > limiteY()) {
          doc.addPage();
          cabeceraTabla();
          doc.font(negrita ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
        }
        const y = doc.y;
        doc.fillColor('#000000');
        cols.forEach((c, i) => doc.text(textos[i], c.x + 2, y, { width: c.w - 4, align: alinear(c) }));
        if (linea) doc.moveTo(MARGEN, y + alto - 2).lineTo(MARGEN + ancho, y + alto - 2).lineWidth(0.25).stroke('#cccccc');
        doc.y = y + alto;
        doc.x = MARGEN;
      };

      if (e.filas.length === 0) {
        doc.font('Helvetica').fontSize(10);
        T('No hay datos para los filtros elegidos.', MARGEN, doc.y + 4, { width: ancho });
        doc.moveDown(1);
      }
      for (const f of e.filas) fila(f);
      if (e.totales) {
        doc.moveTo(MARGEN, doc.y).lineTo(MARGEN + ancho, doc.y).lineWidth(0.8).stroke('#000000');
        doc.y += 3;
        fila(e.totales, { negrita: true, linea: false });
      }

      // "Pagina i de n": se escribe con el margen inferior en 0 para que pdfkit no abra otra pagina.
      const rango = doc.bufferedPageRange();
      for (let i = 0; i < rango.count; i++) {
        doc.switchToPage(rango.start + i);
        const margenInferior = doc.page.margins.bottom;
        doc.page.margins.bottom = 0;
        doc.font('Helvetica').fontSize(8).fillColor('#555555');
        T(`Página ${i + 1} de ${rango.count}`, MARGEN, doc.page.height - MARGEN, { width: ancho, align: 'right', lineBreak: false });
        doc.page.margins.bottom = margenInferior;
      }
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

module.exports = { generarPdf };
