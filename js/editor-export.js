// SafePDF — writes editor annotations into the PDF with pdf-lib (in memory).
//  • Highlights, text and signatures are drawn onto the page, so they look the same in every PDF app.
//  • Notes become real PDF comments (sticky notes) that other apps can show, edit or reply to.
import {
  PDFDocument, StandardFonts, rgb, degrees, BlendMode, PDFHexString, PDFString,
  pushGraphicsState, popGraphicsState, setFillingRgbColor, setStrokingRgbColor, setLineWidth,
  fillAndStroke, moveTo, lineTo, stroke, LineCapStyle,
} from '../vendor/pdf-lib.esm.min.js';
import { downloadBytes, baseName } from './util.js';
import * as formFields from './form-fields.js';

const hexToRgb = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
};
const color = (hex) => rgb(...hexToRgb(hex));

// Tick and cross, drawn in a 24×24 box with round line ends (the editor shows the same paths).
export const MARK_PATHS = {
  check: 'M4 12.5 L9.5 18 L20 6',
  cross: 'M6 6 L18 18 M18 6 L6 18',
};
const MARK_STROKE = 3; // line width, in the same 24×24 units

const LINE_HEIGHT = 1.2;
const BASELINE = 0.945; // where the first baseline sits inside a 1.2 line box (Helvetica/Arial)
const TEXT_PAD = 2;     // matches .text-box padding in the editor (in points)

export async function exportPdf({ bytes, name, pages, anns, lockForm = false }) {
  const pdf = await PDFDocument.load(bytes);
  // Form answers first, so locking (flattening) happens before anything is drawn on top.
  const formNote = formFields.applyToPdf(pdf, { flatten: lockForm });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const imageCache = new Map();
  let noteAppearance = null;

  for (const a of anns) {
    const info = pages[a.page - 1];
    const page = pdf.getPage(a.page - 1);
    const vp = info.vp; // pdf.js viewport at scale 1: converts screen positions to PDF positions
    const rot = ((info.pdfPage.rotate % 360) + 360) % 360;
    const toPdf = (x, y) => vp.convertToPdfPoint(x, y);
    const rectToPdf = (r) => {
      const [x1, y1] = toPdf(r.x, r.y);
      const [x2, y2] = toPdf(r.x + r.w, r.y + r.h);
      return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
    };

    if (a.type === 'highlight') {
      for (const r of a.rects) {
        page.drawRectangle({ ...rectToPdf(r), color: color(a.color), opacity: 0.55, blendMode: BlendMode.Multiply });
      }
    } else if (a.type === 'text') {
      const lines = a.text.split('\n');
      if (canEncode(font, a.text)) {
        lines.forEach((line, i) => {
          if (!line) return;
          const [x, y] = toPdf(a.x + TEXT_PAD, a.y + TEXT_PAD + a.size * (i * LINE_HEIGHT + BASELINE));
          page.drawText(line, { x, y, size: a.size, font, color: color(a.color), rotate: degrees(rot) });
        });
      } else {
        // Characters the built-in PDF font can't show (e.g. emoji, Chinese): draw the text as a picture.
        const img = await pdf.embedPng(textToPng(a));
        const w = img.width / 4, h = img.height / 4;
        const [x, y] = toPdf(a.x, a.y + h);
        page.drawImage(img, { x, y, width: w, height: h, rotate: degrees(rot) });
      }
    } else if (a.type === 'mark') {
      const [x, y] = toPdf(a.x, a.y); // top-left corner as seen on screen
      page.drawSvgPath(MARK_PATHS[a.mark], {
        x, y, scale: a.size / 24, rotate: degrees(rot),
        borderColor: color(a.color), borderWidth: MARK_STROKE, borderLineCap: LineCapStyle.Round,
      });
    } else if (a.type === 'image') {
      let img = imageCache.get(a.src);
      if (!img) { img = await pdf.embedPng(dataUrlToBytes(a.src)); imageCache.set(a.src, img); }
      const [x, y] = toPdf(a.x, a.y + a.h); // bottom-left corner as seen on screen
      page.drawImage(img, { x, y, width: a.w, height: a.h, rotate: degrees(rot) });
    } else if (a.type === 'note') {
      noteAppearance ??= makeNoteAppearance(pdf);
      const [x, y] = toPdf(a.x, a.y + 22);
      const [r, g, b] = hexToRgb(a.color);
      const dict = pdf.context.obj({
        Type: 'Annot',
        Subtype: 'Text',
        Rect: [x, y, x + 22, y + 22],
        Contents: PDFHexString.fromText(a.text || ''),
        T: PDFHexString.fromText('SafePDF'),
        M: PDFString.fromDate(new Date()),
        Name: 'Comment',
        C: [r, g, b],
        F: 4 | 8 | 16, // print, don't zoom, don't rotate
        Open: false,
        AP: { N: noteAppearance(r, g, b) },
      });
      page.node.addAnnot(pdf.context.register(dict));
    }
  }

  pdf.setProducer('SafePDF');
  pdf.setModificationDate(new Date());
  let out;
  try {
    out = await pdf.save();
  } catch (err) {
    // Usually a form answer with characters the standard PDF font can't draw (e.g. Chinese):
    // save without drawing field appearances and let the PDF app draw them.
    console.warn('Saving with field appearances failed, retrying', err);
    formFields.needAppearances(pdf);
    out = await pdf.save({ updateFieldAppearances: false });
  }
  const suffix = anns.some((a) => a.type === 'image') ? 'signed' : (formFields.hasChanges() && !anns.length ? 'filled' : 'edited');
  downloadBytes(out, `${baseName(name)}-${suffix}.pdf`);
  return formNote;
}

function canEncode(font, text) {
  try { font.encodeText(text.replace(/\n/g, '')); return true; } catch { return false; }
}

function dataUrlToBytes(url) {
  const bin = atob(url.split(',')[1]);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function textToPng(a) {
  const k = 4; // 4× resolution
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const fontCss = `${a.size * k}px Helvetica, Arial, sans-serif`;
  ctx.font = fontCss;
  const lines = a.text.split('\n');
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + TEXT_PAD * 2 * k;
  c.width = Math.ceil(w);
  c.height = Math.ceil((lines.length * a.size * LINE_HEIGHT + TEXT_PAD * 2) * k);
  ctx.font = fontCss;
  ctx.fillStyle = a.color;
  ctx.textBaseline = 'alphabetic';
  lines.forEach((l, i) => ctx.fillText(l, TEXT_PAD * k, (TEXT_PAD + a.size * (i * LINE_HEIGHT + BASELINE)) * k));
  return dataUrlToBytes(c.toDataURL('image/png'));
}

/** A small speech-bubble icon so the note looks the same in every PDF app. Cached per colour. */
function makeNoteAppearance(pdf) {
  const cache = new Map();
  return (r, g, b) => {
    const key = `${r},${g},${b}`;
    if (cache.has(key)) return cache.get(key);
    const ops = [
      pushGraphicsState(),
      setFillingRgbColor(r, g, b),
      setStrokingRgbColor(r * 0.6, g * 0.6, b * 0.6),
      setLineWidth(1),
      // bubble with a little tail
      moveTo(1, 21), lineTo(21, 21), lineTo(21, 6), lineTo(9, 6), lineTo(4, 1), lineTo(5, 6), lineTo(1, 6), lineTo(1, 21),
      fillAndStroke(),
      setStrokingRgbColor(r * 0.45, g * 0.45, b * 0.45),
      setLineWidth(1.4),
      moveTo(5, 16.5), lineTo(17, 16.5), stroke(),
      moveTo(5, 12.5), lineTo(17, 12.5), stroke(),
      moveTo(5, 8.5), lineTo(12, 8.5), stroke(),
      popGraphicsState(),
    ];
    const ref = pdf.context.register(pdf.context.formXObject(ops, { BBox: pdf.context.obj([0, 0, 22, 22]) }));
    cache.set(key, ref);
    return ref;
  };
}
