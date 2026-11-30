// SafePDF — Split & Extract. Pages are copied with pdf-lib in memory; nothing is uploaded.
import { PDFDocument } from '../vendor/pdf-lib.esm.min.js';
import {
  $, readFile, isPdf, openPdf, downloadBytes, toast, busy, friendlyError, makeDropTarget,
  formatBytes, plural, parseRanges, formatRanges, baseName,
} from './util.js';
import { createZip } from './zip.js';

const THUMB_W = 130;

const state = {
  name: '',
  bytes: null,
  doc: null,          // pdf.js document (for thumbnails)
  count: 0,
  mode: 'extract',    // 'extract' | 'split'
  selected: new Set(),
  tiles: [],
};

let el = {};
let thumbObserver;

export function init() {
  el = {
    drop: $('#split-drop'),
    work: $('#split-work'),
    name: $('#split-name'),
    meta: $('#split-meta'),
    grid: $('#split-grid'),
    pages: $('#split-pages'),
    extractPanel: $('#split-extract-panel'),
    splitPanel: $('#split-split-panel'),
    every: $('#split-every'),
    ranges: $('#split-ranges'),
    summary: $('#split-summary'),
    go: $('#split-go'),
    goLabel: $('#split-go-label'),
  };

  for (const id of ['#split-file', '#split-change']) {
    const input = $(id);
    input.addEventListener('change', () => { if (input.files[0]) openFile(input.files[0]); input.value = ''; });
  }
  makeDropTarget(el.drop, (files) => {
    const pdf = files.find(isPdf);
    pdf ? openFile(pdf) : toast('Please choose a PDF file.', { error: true });
  });

  document.querySelectorAll('#split-work .seg button').forEach((b) =>
    b.addEventListener('click', () => setMode(b.dataset.mode)));

  el.pages.addEventListener('input', () => {
    const { groups } = parseRanges(el.pages.value, state.count);
    state.selected = new Set(groups.flat());
    refresh({ keepText: true });
  });
  $('#split-all').addEventListener('click', () => {
    state.selected = new Set(state.tiles.map((_, i) => i + 1));
    refresh();
  });
  $('#split-none').addEventListener('click', () => { state.selected.clear(); refresh(); });

  document.querySelectorAll('input[name="split-how"]').forEach((r) => r.addEventListener('change', () => refresh()));
  el.every.addEventListener('input', () => { checkRadio('every'); refresh(); });
  el.ranges.addEventListener('input', () => { checkRadio('ranges'); refresh(); });
  el.every.addEventListener('focus', () => { checkRadio('every'); refresh(); });
  el.ranges.addEventListener('focus', () => { checkRadio('ranges'); refresh(); });

  el.go.addEventListener('click', run);
  thumbObserver = new IntersectionObserver(onThumbsVisible, { rootMargin: '600px 0px' });
}

function checkRadio(value) {
  document.querySelector(`input[name="split-how"][value="${value}"]`).checked = true;
}

export async function openFile(file) {
  busy(true, 'Opening PDF…');
  try {
    const bytes = await readFile(file);
    const doc = await openPdf(bytes);
    if (state.doc) await state.doc.destroy();
    Object.assign(state, { name: file.name, bytes, doc, count: doc.numPages, selected: new Set() });
    el.name.textContent = file.name;
    el.meta.textContent = ` · ${plural(doc.numPages, 'page')} · ${formatBytes(file.size)}`;
    el.pages.value = '';
    el.drop.hidden = true;
    el.work.hidden = false;
    await buildGrid();
    refresh();
  } catch (err) {
    console.error(err);
    toast(friendlyError(err, `"${file.name}"`), { error: true, ms: 5000 });
  } finally {
    busy(false);
  }
}

async function buildGrid() {
  thumbObserver.disconnect();
  el.grid.replaceChildren();
  state.tiles = [];
  const first = await state.doc.getPage(1);
  const vp = first.getViewport({ scale: 1 });
  const ratio = vp.height / vp.width;
  const frag = document.createDocumentFragment();
  for (let n = 1; n <= state.count; n++) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'page-tile';
    tile.dataset.num = n;
    tile.setAttribute('aria-pressed', 'false');
    tile.setAttribute('aria-label', `Page ${n}`);
    tile.innerHTML = `<span class="tile-badge"></span><div class="tile-img" style="aspect-ratio:${1 / ratio}"></div><span class="tile-num">${n}</span><span class="tile-check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m9 16.2-4.2-4.2-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2Z"/></svg></span>`;
    tile.addEventListener('click', (e) => toggle(n, e.shiftKey));
    frag.append(tile);
    state.tiles.push(tile);
    thumbObserver.observe(tile);
  }
  el.grid.append(frag);
}

function onThumbsVisible(entries) {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    thumbObserver.unobserve(entry.target);
    renderThumb(entry.target); // in parallel, so visible thumbnails appear together
  }
}

async function renderThumb(tile) {
    const n = +tile.dataset.num;
    const doc = state.doc;
    try {
      const page = await doc.getPage(n);
      const vp1 = page.getViewport({ scale: 1 });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: (THUMB_W / vp1.width) * dpr });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      if (doc !== state.doc) return; // a different file was opened meanwhile
      const img = tile.querySelector('.tile-img');
      img.style.aspectRatio = `${vp1.width / vp1.height}`;
      img.replaceChildren(canvas);
    } catch (err) {
      if (doc === state.doc) console.error(err);
    }
}

let lastClicked = null;
function toggle(n, range) {
  if (state.mode !== 'extract') setMode('extract');
  if (range && lastClicked) {
    const [a, b] = [Math.min(lastClicked, n), Math.max(lastClicked, n)];
    for (let i = a; i <= b; i++) state.selected.add(i);
  } else if (state.selected.has(n)) state.selected.delete(n);
  else state.selected.add(n);
  lastClicked = n;
  refresh();
}

function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('#split-work .seg button').forEach((b) => {
    const on = b.dataset.mode === mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on);
  });
  el.extractPanel.hidden = mode !== 'extract';
  el.splitPanel.hidden = mode !== 'split';
  el.grid.classList.toggle('split-mode', mode === 'split');
  refresh();
}

/** Work out which output files the current settings will produce. */
function plannedFiles() {
  const n = state.count;
  if (state.mode === 'extract') {
    const pages = [...state.selected].sort((a, b) => a - b);
    return { files: pages.length ? [pages] : [], errors: [] };
  }
  const how = document.querySelector('input[name="split-how"]:checked').value;
  if (how === 'each') return { files: Array.from({ length: n }, (_, i) => [i + 1]), errors: [] };
  if (how === 'every') {
    const k = Math.max(1, parseInt(el.every.value, 10) || 1);
    const files = [];
    for (let i = 1; i <= n; i += k) files.push(Array.from({ length: Math.min(k, n - i + 1) }, (_, j) => i + j));
    return { files, errors: [] };
  }
  const { groups, errors } = parseRanges(el.ranges.value, n);
  return { files: groups, errors };
}

function refresh({ keepText = false } = {}) {
  if (!state.count) return;
  const { files, errors } = plannedFiles();

  // Tile states
  const fileOf = new Map();
  files.forEach((pages, i) => pages.forEach((p) => { if (!fileOf.has(p)) fileOf.set(p, i); }));
  const starts = new Set(files.map((pages) => pages[0]));
  state.tiles.forEach((tile, i) => {
    const n = i + 1;
    const sel = state.mode === 'extract' ? state.selected.has(n) : fileOf.has(n);
    tile.classList.toggle('selected', sel);
    tile.setAttribute('aria-pressed', String(state.mode === 'extract' && sel));
    const badge = tile.querySelector('.tile-badge');
    const showBadge = state.mode === 'split' && starts.has(n) && files.length > 1;
    badge.textContent = showBadge ? `File ${fileOf.get(n) + 1}` : '';
    badge.hidden = !showBadge;
    tile.classList.toggle('group-alt', state.mode === 'split' && fileOf.has(n) && fileOf.get(n) % 2 === 1);
  });

  if (state.mode === 'extract' && !keepText) el.pages.value = formatRanges([...state.selected].sort((a, b) => a - b));
  el.pages.classList.toggle('invalid', state.mode === 'extract' && parseRanges(el.pages.value, state.count).errors.length > 0);
  el.ranges.classList.toggle('invalid', errors.length > 0);

  // Summary + button
  if (state.mode === 'extract') {
    const k = files[0]?.length || 0;
    el.summary.textContent = k ? `${plural(k, 'page')} selected` : 'No pages selected yet';
    el.goLabel.textContent = k ? `Extract ${plural(k, 'page')}` : 'Extract pages';
    el.go.disabled = !k;
  } else {
    el.summary.textContent = errors.length
      ? `Check these ranges: ${errors.join(', ')} (this PDF has ${state.count} pages)`
      : files.length ? `Will create ${plural(files.length, 'file')}` : 'Type the ranges you want';
    el.goLabel.textContent = files.length > 1 ? `Split into ${files.length} files (.zip)` : 'Split';
    el.go.disabled = !files.length || errors.length > 0;
  }
}

async function run() {
  const { files } = plannedFiles();
  if (!files.length) return;
  busy(true, state.mode === 'extract' ? 'Extracting pages…' : 'Splitting PDF…');
  try {
    let src;
    try {
      src = await PDFDocument.load(state.bytes);
    } catch (err) {
      throw new Error(friendlyError(err, `"${state.name}"`));
    }
    const base = baseName(state.name);
    const outputs = [];
    for (const pages of files) {
      const out = await PDFDocument.create();
      const copied = await out.copyPages(src, pages.map((p) => p - 1));
      copied.forEach((p) => out.addPage(p));
      out.setProducer('SafePDF');
      out.setCreator('SafePDF');
      const label = pages.length === 1 ? `page-${pages[0]}` : `pages-${formatRanges(pages).replace(/, /g, '_')}`;
      outputs.push({ name: `${base}-${label}.pdf`, data: await out.save() });
    }
    if (outputs.length === 1) {
      downloadBytes(outputs[0].data, state.mode === 'extract' ? `${base}-extracted.pdf` : outputs[0].name);
      toast('Done! Your PDF has been downloaded.');
    } else {
      downloadBytes(createZip(outputs), `${base}-split.zip`, 'application/zip');
      toast(`Done! ${outputs.length} PDFs downloaded together in a .zip file.`);
    }
  } catch (err) {
    console.error(err);
    toast(err.message?.startsWith('"') ? err.message : 'Sorry, something went wrong.', { error: true, ms: 6000 });
  } finally {
    busy(false);
  }
}
