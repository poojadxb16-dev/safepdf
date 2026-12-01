// SafePDF — signature maker: draw, type or upload. Produces a transparent PNG.
// Signatures live only in memory for this tab; nothing is saved to disk or sent anywhere.
import { $, toast } from './util.js';

const FONTS = [
  { name: 'Flowing', css: '"Segoe Script", "Brush Script MT", "Snell Roundhand", "URW Chancery L", cursive' },
  { name: 'Classic', css: '"Lucida Handwriting", "Apple Chancery", "Comic Neue", cursive' },
  { name: 'Casual', css: '"Ink Free", "Bradley Hand", "Segoe Print", "Chalkboard", cursive' },
  { name: 'Formal', css: 'italic Georgia, "Times New Roman", serif' },
];

let el = {};
let onUse = () => {};
let mode = 'draw';
let pen = '#111827';
let strokes = [];          // drawn strokes: arrays of {x, y}
let fontIndex = 0;
let uploadImage = null;    // HTMLImageElement
const saved = [];          // { src, width, height } for this session

export function isOpen() { return el.dialog?.open; }

export function init(opts) {
  onUse = opts.onUse;
  el = {
    dialog: $('#sig-dialog'), form: $('#sig-form'), canvas: $('#sig-canvas'), use: $('#sig-use'),
    name: $('#sig-name'), fonts: $('#sig-fonts'), upload: $('#sig-upload'), whiten: $('#sig-whiten'),
    preview: $('#sig-upload-preview'), saved: $('#sig-saved'), savedList: $('#sig-saved-list'),
  };

  el.dialog.querySelectorAll('[data-sig]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.sig)));
  // Plain buttons, no <form>: some phone browsers reload the whole page when a form is "submitted".
  el.use.addEventListener('click', () => { if (canUse()) finish(); });
  el.dialog.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => el.dialog.close()));
  el.name.addEventListener('keydown', (e) => { if (e.key === 'Enter' && canUse()) { e.preventDefault(); finish(); } });
  el.dialog.addEventListener('click', (e) => { if (e.target === el.dialog) el.dialog.close(); }); // click outside

  // Draw
  $('#sig-clear').addEventListener('click', () => { strokes = []; redraw(); update(); });
  $('#sig-pen').addEventListener('click', (e) => {
    const b = e.target.closest('[data-color]');
    if (!b) return;
    pen = b.dataset.color;
    $('#sig-pen').querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s === b));
    redraw();
    renderFonts();
  });
  setupDrawing();

  // Type
  el.name.addEventListener('input', () => { renderFonts(); update(); });
  renderFonts();

  // Upload
  el.upload.addEventListener('change', () => { if (el.upload.files[0]) loadUpload(el.upload.files[0]); });
  el.whiten.addEventListener('change', showUploadPreview);
}

export function open() {
  if (el.dialog.open) return;
  renderSaved();
  el.dialog.showModal();
  requestAnimationFrame(() => { sizeCanvas(); redraw(); });
  update();
}

function setMode(m) {
  mode = m;
  el.dialog.querySelectorAll('[data-sig]').forEach((b) => b.classList.toggle('active', b.dataset.sig === m));
  el.dialog.querySelectorAll('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== m; });
  if (m === 'draw') requestAnimationFrame(() => { sizeCanvas(); redraw(); });
  if (m === 'type') setTimeout(() => el.name.focus(), 0);
  update();
}

function canUse() {
  if (mode === 'draw') return strokes.some((s) => s.length > 1);
  if (mode === 'type') return el.name.value.trim().length > 0;
  return !!uploadImage;
}

function update() { el.use.disabled = !canUse(); }

/* ---------- Draw ---------- */

function sizeCanvas() {
  const c = el.canvas;
  const r = c.getBoundingClientRect();
  if (!r.width) return;
  const dpr = window.devicePixelRatio || 1;
  c.width = Math.round(r.width * dpr);
  c.height = Math.round(r.height * dpr);
}

function setupDrawing() {
  const c = el.canvas;
  let current = null;
  const pos = (e) => {
    const r = c.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; // 0..1, survives resizing
  };
  c.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    c.setPointerCapture(e.pointerId);
    current = [pos(e)];
    strokes.push(current);
  });
  c.addEventListener('pointermove', (e) => {
    if (!current) return;
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of events) current.push(pos(ev));
    redraw();
  });
  const end = () => { if (current) { current = null; update(); } };
  c.addEventListener('pointerup', end);
  c.addEventListener('pointercancel', end);
}

function drawStrokes(ctx, w, h, lineWidth) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = pen;
  ctx.fillStyle = pen;
  ctx.lineWidth = lineWidth;
  for (const s of strokes) {
    if (s.length === 1) { ctx.beginPath(); ctx.arc(s[0].x * w, s[0].y * h, lineWidth / 2, 0, Math.PI * 2); ctx.fill(); continue; }
    ctx.beginPath();
    ctx.moveTo(s[0].x * w, s[0].y * h);
    // Smooth the line through midpoints.
    for (let i = 1; i < s.length - 1; i++) {
      const mx = ((s[i].x + s[i + 1].x) / 2) * w, my = ((s[i].y + s[i + 1].y) / 2) * h;
      ctx.quadraticCurveTo(s[i].x * w, s[i].y * h, mx, my);
    }
    const last = s.at(-1);
    ctx.lineTo(last.x * w, last.y * h);
    ctx.stroke();
  }
}

function redraw() {
  const c = el.canvas;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  drawStrokes(ctx, c.width, c.height, 2.6 * (window.devicePixelRatio || 1));
}

/* ---------- Type ---------- */

function renderFonts() {
  const text = el.name.value.trim() || 'Your Name';
  el.fonts.replaceChildren(...FONTS.map((f, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sig-font' + (i === fontIndex ? ' active' : '');
    b.style.font = fontShorthand(f, 30);
    b.style.color = pen;
    b.textContent = text;
    b.title = f.name;
    b.addEventListener('click', () => { fontIndex = i; renderFonts(); });
    return b;
  }));
}

function fontShorthand(f, px) {
  return f.css.startsWith('italic') ? `italic ${px}px ${f.css.slice(7)}` : `${px}px ${f.css}`;
}

/* ---------- Upload ---------- */

function loadUpload(file) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => { uploadImage = img; showUploadPreview(); update(); };
  img.onerror = () => { URL.revokeObjectURL(url); toast('That picture couldn\'t be opened.', { error: true }); };
  img.src = url;
}

function showUploadPreview() {
  if (!uploadImage) return;
  const c = uploadCanvas();
  el.preview.hidden = false;
  el.preview.replaceChildren(c);
}

function uploadCanvas() {
  const img = uploadImage;
  const scale = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * scale);
  c.height = Math.round(img.naturalHeight * scale);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0, c.width, c.height);
  if (el.whiten.checked) {
    // Make paper-white pixels transparent, fading edges smoothly.
    const data = ctx.getImageData(0, 0, c.width, c.height);
    const d = data.data;
    for (let i = 0; i < d.length; i += 4) {
      const light = Math.min(d[i], d[i + 1], d[i + 2]);
      if (light > 215) d[i + 3] = 0;
      else if (light > 160) d[i + 3] = Math.round(d[i + 3] * (215 - light) / 55);
    }
    ctx.putImageData(data, 0, 0);
  }
  return c;
}

/* ---------- Output ---------- */

function makeCanvas() {
  if (mode === 'draw') {
    const r = el.canvas.getBoundingClientRect();
    const k = 3; // render bigger than the screen for crisp printing
    const c = document.createElement('canvas');
    c.width = Math.round(r.width * k);
    c.height = Math.round(r.height * k);
    drawStrokes(c.getContext('2d'), c.width, c.height, 2.6 * k);
    return c;
  }
  if (mode === 'type') {
    const f = FONTS[fontIndex];
    const text = el.name.value.trim();
    const px = 120;
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.font = fontShorthand(f, px);
    const w = Math.ceil(ctx.measureText(text).width + px);
    c.width = w;
    c.height = Math.ceil(px * 1.8);
    ctx.font = fontShorthand(f, px);
    ctx.fillStyle = pen;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, px / 2, c.height / 2);
    return c;
  }
  return uploadCanvas();
}

/** Crop away empty transparent space around the signature. */
function trim(c) {
  const ctx = c.getContext('2d');
  const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
  let x1 = width, y1 = height, x2 = -1, y2 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < x1) x1 = x; if (x > x2) x2 = x;
        if (y < y1) y1 = y; if (y > y2) y2 = y;
      }
    }
  }
  if (x2 < 0) return null;
  const pad = 6;
  x1 = Math.max(0, x1 - pad); y1 = Math.max(0, y1 - pad);
  x2 = Math.min(width - 1, x2 + pad); y2 = Math.min(height - 1, y2 + pad);
  const out = document.createElement('canvas');
  out.width = x2 - x1 + 1;
  out.height = y2 - y1 + 1;
  out.getContext('2d').drawImage(c, x1, y1, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

function finish() {
  const c = trim(makeCanvas());
  if (!c) { toast('The signature looks empty.', { error: true }); return; }
  const sig = { src: c.toDataURL('image/png'), width: c.width, height: c.height };
  if (!saved.some((s) => s.src === sig.src)) saved.unshift(sig);
  if (saved.length > 4) saved.pop();
  el.dialog.close();
  onUse(sig);
}

function renderSaved() {
  el.saved.hidden = !saved.length;
  el.savedList.replaceChildren(...saved.map((s) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sig-saved-item';
    b.setAttribute('aria-label', 'Use this signature');
    const img = document.createElement('img');
    img.src = s.src;
    img.alt = '';
    b.append(img);
    b.addEventListener('click', () => { el.dialog.close(); onUse(s); });
    return b;
  }));
}
