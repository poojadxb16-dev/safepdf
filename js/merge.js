// SafePDF — Merge PDFs. Files are combined in memory with pdf-lib; nothing is uploaded.
import { PDFDocument } from '../vendor/pdf-lib.esm.min.js';
import { $, readFile, isPdf, openPdf, downloadBytes, toast, busy, friendlyError, makeDropTarget, formatBytes, plural } from './util.js';

const items = []; // { id, name, size, bytes, pages, error, li }
let nextId = 1;
let el = {};
let dragItem = null;

const ICONS = {
  up: '<svg viewBox="0 0 24 24"><path d="M7.4 15.4 12 10.8l4.6 4.6L18 14l-6-6-6 6 1.4 1.4Z"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6 1.4-1.4Z"/></svg>',
  remove: '<svg viewBox="0 0 24 24"><path d="M6 7h12l-1 14H7L6 7Zm3-4h6l1 2h4v2H4V5h4l1-2Z"/></svg>',
  grip: '<svg viewBox="0 0 24 24"><path d="M9 5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm-6 5.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3ZM9 16a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z"/></svg>',
};

export function init() {
  el = {
    list: $('#merge-list'),
    actions: $('#merge-actions'),
    summary: $('#merge-summary'),
    go: $('#merge-go'),
  };
  const input = $('#merge-file');
  input.addEventListener('change', () => { addFiles([...input.files]); input.value = ''; });
  makeDropTarget($('#merge-drop'), addFiles);
  $('#merge-clear').addEventListener('click', () => { items.length = 0; render(); });
  el.go.addEventListener('click', mergeAndDownload);
}

export async function addFiles(files) {
  const pdfs = files.filter(isPdf);
  if (pdfs.length < files.length) toast('Only PDF files can be merged — other files were skipped.', { error: true });
  for (const file of pdfs) {
    const item = { id: nextId++, name: file.name, size: file.size, bytes: null, pages: null, error: null, li: null, thumb: null };
    items.push(item);
    render();
    try {
      item.bytes = await readFile(file);
      const doc = await openPdf(item.bytes);
      item.pages = doc.numPages;
      item.thumb = await renderThumb(doc);
      await doc.destroy();
    } catch (err) {
      console.error(err);
      item.error = friendlyError(err, 'This file');
    }
    render();
  }
}

async function renderThumb(doc) {
  const page = await doc.getPage(1);
  const vp1 = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min((52 * 2) / vp1.width, (68 * 2) / vp1.height) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  return canvas;
}

function move(item, delta) {
  const i = items.indexOf(item);
  const j = i + delta;
  if (j < 0 || j >= items.length) return;
  [items[i], items[j]] = [items[j], items[i]];
  render();
}

function remove(item) {
  items.splice(items.indexOf(item), 1);
  render();
}

function render() {
  el.list.replaceChildren(...items.map((item, i) => buildRow(item, i)));
  const ok = items.filter((it) => it.pages);
  const loading = items.some((it) => !it.pages && !it.error);
  const totalPages = ok.reduce((n, it) => n + it.pages, 0);
  el.actions.hidden = items.length === 0;
  el.summary.textContent = loading
    ? 'Reading files…'
    : `${plural(ok.length, 'file')} · ${plural(totalPages, 'page')} in total`;
  el.go.disabled = loading || ok.length < 2;
  el.go.title = ok.length < 2 ? 'Add at least two PDFs to merge' : '';
}

function buildRow(item, i) {
  const li = document.createElement('li');
  li.className = 'merge-item' + (item.error ? ' error' : '');
  li.draggable = true;

  const handle = document.createElement('span');
  handle.className = 'drag-handle';
  handle.innerHTML = ICONS.grip;
  handle.title = 'Drag to reorder';

  const num = document.createElement('span');
  num.className = 'merge-num';
  num.textContent = i + 1;

  const thumb = document.createElement('div');
  thumb.className = 'merge-thumb';
  if (item.thumb) thumb.append(item.thumb);

  const info = document.createElement('div');
  info.className = 'merge-info';
  const name = document.createElement('strong');
  name.textContent = item.name;
  name.title = item.name;
  const meta = document.createElement('span');
  meta.textContent = item.error || (item.pages ? `${plural(item.pages, 'page')} · ${formatBytes(item.size)}` : 'Reading…');
  info.append(name, meta);

  const ctrl = document.createElement('div');
  ctrl.className = 'merge-ctrl';
  ctrl.append(
    iconButton(ICONS.up, 'Move up', () => move(item, -1), i === 0),
    iconButton(ICONS.down, 'Move down', () => move(item, +1), i === items.length - 1),
    iconButton(ICONS.remove, 'Remove', () => remove(item)),
  );

  li.append(handle, num, thumb, info, ctrl);

  // Drag-to-reorder (desktop). Phones use the up/down arrows.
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
    const after = e.offsetY > li.offsetHeight / 2 || e.clientY > li.getBoundingClientRect().top + li.offsetHeight / 2;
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
  el.list.querySelectorAll('.drop-before, .drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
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

async function mergeAndDownload() {
  const ok = items.filter((it) => it.pages);
  if (ok.length < 2) return;
  busy(true, 'Merging PDFs…');
  try {
    const out = await PDFDocument.create();
    for (const item of ok) {
      let src;
      try {
        src = await PDFDocument.load(item.bytes);
      } catch (err) {
        throw new Error(friendlyError(err, `"${item.name}"`));
      }
      const pages = await out.copyPages(src, src.getPageIndices());
      pages.forEach((p) => out.addPage(p));
    }
    out.setTitle('Merged PDF');
    out.setProducer('SafePDF');
    out.setCreator('SafePDF');
    const bytes = await out.save();
    downloadBytes(bytes, 'merged.pdf');
    toast(`Done! Your merged PDF (${plural(out.getPageCount(), 'page')}) has been downloaded.`);
  } catch (err) {
    console.error(err);
    toast(err.message?.startsWith('"') ? err.message : 'Sorry, something went wrong while merging.', { error: true, ms: 6000 });
  } finally {
    busy(false);
  }
}
