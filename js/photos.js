// SafePDF — Photos to PDF. Images are placed onto PDF pages with pdf-lib, in memory.
import { PDFDocument } from '../vendor/pdf-lib.esm.min.js';
import { $, readFile, downloadBytes, toast, busy, makeDropTarget, plural } from './util.js';

const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] };
const FIT_LONG_SIDE = 842; // "Fit to photo": page's long side ≈ A4 height, so pages print sensibly

const items = []; // { id, name, file, bytes, url, w, h, rotation, kind, orientation, error }
let nextId = 1;
let el = {};
let dragItem = null;

const ICONS = {
  left: '<svg viewBox="0 0 24 24"><path d="M15.4 7.4 14 6l-6 6 6 6 1.4-1.4L10.8 12l4.6-4.6Z"/></svg>',
  right: '<svg viewBox="0 0 24 24"><path d="M8.6 16.6 10 18l6-6-6-6-1.4 1.4 4.6 4.6-4.6 4.6Z"/></svg>',
  rotate: '<svg viewBox="0 0 24 24"><path d="M12 5V1L7 6l5 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8Z"/></svg>',
  remove: '<svg viewBox="0 0 24 24"><path d="M6 7h12l-1 14H7L6 7Zm3-4h6l1 2h4v2H4V5h4l1-2Z"/></svg>',
};

export function isImage(file) {
  return /^image\/(jpeg|png|webp|gif|bmp)$/.test(file.type) || /\.(jpe?g|png|webp|gif|bmp)$/i.test(file.name);
}

export function init() {
  el = {
    drop: $('#photos-drop'),
    work: $('#photos-work'),
    grid: $('#photos-grid'),
    summary: $('#photos-summary'),
    go: $('#photos-go'),
    size: $('#ph-size'),
    orient: $('#ph-orient'),
    margin: $('#ph-margin'),
  };
  const input = $('#photos-file');
  input.addEventListener('change', () => { addFiles([...input.files]); input.value = ''; });
  makeDropTarget(el.drop, addFiles);
  $('#photos-clear').addEventListener('click', () => {
    items.forEach((it) => URL.revokeObjectURL(it.url));
    items.length = 0;
    render();
  });
  el.size.addEventListener('change', syncOptions);
  el.go.addEventListener('click', createPdf);
  syncOptions();
}

function syncOptions() {
  // Orientation only matters for fixed page sizes.
  el.orient.disabled = el.size.value === 'fit';
  el.orient.closest('.field').classList.toggle('disabled', el.orient.disabled);
}

export async function addFiles(files) {
  const imgs = files.filter(isImage);
  if (imgs.length < files.length) {
    const heic = files.some((f) => /\.hei[cf]$/i.test(f.name));
    toast(heic
      ? 'HEIC photos aren\'t supported by browsers yet. On iPhone, choose "Most Compatible" in Camera settings, or share as JPG.'
      : 'Only JPG, PNG, WebP, GIF and BMP images can be added — other files were skipped.', { error: true, ms: 6000 });
  }
  for (const file of imgs) {
    const item = { id: nextId++, name: file.name, file, bytes: null, url: URL.createObjectURL(file), w: 0, h: 0, rotation: 0, kind: null, orientation: 1, error: null };
    items.push(item);
    render();
    try {
      item.bytes = await readFile(file);
      item.kind = sniff(item.bytes);
      if (item.kind === 'jpg') item.orientation = jpegOrientation(item.bytes);
      // Decoding also checks the image isn't broken. Browsers apply the EXIF rotation here.
      const bmp = await createImageBitmap(file);
      item.w = bmp.width;
      item.h = bmp.height;
      bmp.close();
    } catch (err) {
      console.error(err);
      item.error = 'This image couldn\'t be read.';
    }
    render();
  }
}

/** Detect the real file type from its first bytes (file names can lie). */
function sniff(b) {
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  return 'other';
}

/** Read the EXIF orientation of a JPEG (1 = upright). Phone photos often use 6 or 8. */
function jpegOrientation(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let off = 2;
  while (off + 4 < v.byteLength) {
    const marker = v.getUint16(off);
    if ((marker & 0xff00) !== 0xff00) break;
    const len = v.getUint16(off + 2);
    if (marker === 0xffe1 && v.getUint32(off + 4) === 0x45786966) { // "Exif"
      const tiff = off + 10;
      const little = v.getUint16(tiff) === 0x4949;
      const ifd = tiff + v.getUint32(tiff + 4, little);
      const entries = v.getUint16(ifd, little);
      for (let i = 0; i < entries; i++) {
        const e = ifd + 2 + i * 12;
        if (e + 10 > v.byteLength) break;
        if (v.getUint16(e, little) === 0x0112) return v.getUint16(e + 8, little);
      }
      return 1;
    }
    if (marker === 0xffda) break; // start of image data, no EXIF found
    off += 2 + len;
  }
  return 1;
}

function move(item, delta) {
  const i = items.indexOf(item);
  const j = i + delta;
  if (j < 0 || j >= items.length) return;
  [items[i], items[j]] = [items[j], items[i]];
  render();
}

function render() {
  el.grid.replaceChildren(...items.map(buildTile));
  el.work.hidden = items.length === 0;
  const ok = items.filter((it) => it.w);
  const loading = items.some((it) => !it.w && !it.error);
  el.summary.textContent = loading ? 'Reading photos…' : `${plural(ok.length, 'photo')} → ${plural(ok.length, 'page')}`;
  el.go.disabled = loading || !ok.length;
}

function buildTile(item, i) {
  const li = document.createElement('li');
  li.className = 'photo-tile' + (item.error ? ' error' : '');
  li.draggable = true;

  const frame = document.createElement('div');
  frame.className = 'photo-frame';
  const img = document.createElement('img');
  img.src = item.url;
  img.alt = item.name;
  img.draggable = false;
  img.style.transform = `rotate(${item.rotation}deg)${item.rotation % 180 ? ' scale(.75)' : ''}`;
  frame.append(img);
  if (item.error) {
    const msg = document.createElement('div');
    msg.className = 'photo-error';
    msg.textContent = item.error;
    frame.append(msg);
  }
  const num = document.createElement('span');
  num.className = 'photo-num';
  num.textContent = i + 1;
  frame.append(num);

  const name = document.createElement('div');
  name.className = 'photo-name';
  name.textContent = item.name;
  name.title = item.name;

  const ctrl = document.createElement('div');
  ctrl.className = 'photo-ctrl';
  ctrl.append(
    iconButton(ICONS.left, 'Move earlier', () => move(item, -1), i === 0),
    iconButton(ICONS.rotate, 'Rotate', () => { item.rotation = (item.rotation + 90) % 360; render(); }, !!item.error),
    iconButton(ICONS.remove, 'Remove', () => { URL.revokeObjectURL(item.url); items.splice(items.indexOf(item), 1); render(); }),
    iconButton(ICONS.right, 'Move later', () => move(item, +1), i === items.length - 1),
  );
  li.append(frame, name, ctrl);

  li.addEventListener('dragstart', (e) => {
    dragItem = item;
    li.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(item.id));
  });
  li.addEventListener('dragend', () => { dragItem = null; li.classList.remove('dragging'); clearMarks(); });
  li.addEventListener('dragover', (e) => {
    if (!dragItem || dragItem === item) return;
    e.preventDefault();
    const r = li.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2;
    clearMarks();
    li.classList.add(after ? 'drop-after' : 'drop-before');
  });
  li.addEventListener('drop', (e) => {
    if (!dragItem || dragItem === item) return;
    e.preventDefault();
    const after = li.classList.contains('drop-after');
    items.splice(items.indexOf(dragItem), 1);
    items.splice(items.indexOf(item) + (after ? 1 : 0), 0, dragItem);
    dragItem = null;
    render();
  });
  return li;
}

function clearMarks() {
  el.grid.querySelectorAll('.drop-before, .drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
}

function iconButton(svg, label, onClick, disabled = false) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'icon-btn';
  b.innerHTML = svg;
  b.title = label;
  b.setAttribute('aria-label', label);
  b.disabled = disabled;
  b.addEventListener('click', onClick);
  return b;
}

/**
 * Get bytes pdf-lib can embed. JPEG and PNG are embedded as-is (no quality loss).
 * Other formats, rotated photos, and JPEGs with EXIF rotation are redrawn upright first.
 */
async function embeddable(item) {
  const needsRedraw = item.kind === 'other' || item.rotation !== 0 || (item.kind === 'jpg' && item.orientation > 1);
  if (!needsRedraw) return { kind: item.kind, bytes: item.bytes, w: item.w, h: item.h };

  const bmp = await createImageBitmap(item.file); // EXIF rotation already applied by the browser
  const swap = item.rotation % 180 !== 0;
  const w = swap ? bmp.height : bmp.width;
  const h = swap ? bmp.width : bmp.height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const keepPng = item.kind === 'png';
  if (!keepPng) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); } // JPEG has no transparency
  ctx.translate(w / 2, h / 2);
  ctx.rotate((item.rotation * Math.PI) / 180);
  ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  bmp.close();
  const type = keepPng ? 'image/png' : 'image/jpeg';
  const blob = await new Promise((res) => canvas.toBlob(res, type, 0.92));
  canvas.width = canvas.height = 0;
  return { kind: keepPng ? 'png' : 'jpg', bytes: new Uint8Array(await blob.arrayBuffer()), w, h };
}

async function createPdf() {
  const ok = items.filter((it) => it.w);
  if (!ok.length) return;
  busy(true, 'Creating PDF…');
  try {
    const pdf = await PDFDocument.create();
    const size = el.size.value;
    const orient = el.orient.value;
    const margin = parseFloat(el.margin.value) || 0;

    for (let i = 0; i < ok.length; i++) {
      busy(true, `Adding photo ${i + 1} of ${ok.length}…`);
      const src = await embeddable(ok[i]);
      const image = src.kind === 'png' ? await pdf.embedPng(src.bytes) : await pdf.embedJpg(src.bytes);
      const landscape = src.w > src.h;

      let pw, ph;
      if (size === 'fit') {
        const s = FIT_LONG_SIDE / Math.max(src.w, src.h);
        pw = src.w * s + margin * 2;
        ph = src.h * s + margin * 2;
      } else {
        const [a, b] = PAGE_SIZES[size];
        const wantLandscape = orient === 'landscape' || (orient === 'auto' && landscape);
        [pw, ph] = wantLandscape ? [b, a] : [a, b];
      }
      const page = pdf.addPage([pw, ph]);
      const boxW = pw - margin * 2;
      const boxH = ph - margin * 2;
      const s = Math.min(boxW / src.w, boxH / src.h);
      const w = src.w * s;
      const h = src.h * s;
      page.drawImage(image, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
    }
    pdf.setTitle('Photos');
    pdf.setProducer('SafePDF');
    pdf.setCreator('SafePDF');
    const bytes = await pdf.save();
    downloadBytes(bytes, ok.length === 1 ? ok[0].name.replace(/\.[^.]+$/, '') + '.pdf' : 'photos.pdf');
    toast(`Done! Your PDF (${plural(ok.length, 'page')}) has been downloaded.`);
  } catch (err) {
    console.error(err);
    toast('Sorry, something went wrong while creating the PDF.', { error: true, ms: 6000 });
  } finally {
    busy(false);
  }
}
