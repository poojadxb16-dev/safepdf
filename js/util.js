// Small shared helpers. Nothing here talks to the network.
import * as pdfjsLib from '../vendor/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;

// The PDF engine runs in a background worker. It's started on the first PDF (not when the page
// loads): starting it early uses a lot of memory, and iPhones then shut the page down while
// their file picker is open. One worker is shared by every tool after that.
let sharedWorker = null;
const getWorker = () => (sharedWorker ??= new pdfjsLib.PDFWorker({ name: 'safepdf' }));

export { pdfjsLib };

export const $ = (sel, root = document) => root.querySelector(sel);

/** Read a File (from disk / drag-drop) into memory as bytes. */
export function readFile(file) {
  return file.arrayBuffer().then((buf) => new Uint8Array(buf));
}

export function isPdf(file) {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
}

/**
 * Phones (especially iPhones) give a web page far less memory than laptops and silently
 * reload the page when it uses too much. So on touch devices we draw pages a little less
 * sharp and keep fewer copies of the PDF around.
 */
export const IS_PHONE = matchMedia('(pointer: coarse)').matches;
export const MAX_CANVAS_PIXELS = IS_PHONE ? 4_000_000 : 16_000_000;
export const pixelRatio = () => Math.min(window.devicePixelRatio || 1, IS_PHONE ? 2 : 3);

/**
 * Open PDF bytes with pdf.js. By default we pass a *copy*, because pdf.js hands the buffer
 * to its worker, which leaves the original empty. Pass { keepCopy: false } to save memory
 * when the caller can re-read the file later.
 */
export function openPdf(bytes, { keepCopy = true } = {}) {
  return pdfjsLib.getDocument({
    data: keepCopy ? bytes.slice() : bytes,
    worker: getWorker(),
    isEvalSupported: false,
    enableXfa: false,
  }).promise;
}

/** Save bytes as a file on the user's device. Purely local (blob URL). */
export function downloadBytes(bytes, filename, type = 'application/pdf') {
  const blob = new Blob([bytes], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

let toastTimer;
export function toast(message, { error = false, ms = 3500 } = {}) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('error', error);
  el.hidden = false;
  el.onclick = () => { el.hidden = true; }; // tap to close
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

export function busy(on, text = 'Working…') {
  $('#busy-text').textContent = text;
  $('#busy').hidden = !on;
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Turn pdf.js / pdf-lib errors into something a non-technical person understands. */
/**
 * Tell the person a file couldn't be opened. Stays on screen (tap to close) and includes the
 * technical reason in small print, which helps when reporting a problem.
 */
export function showOpenError(err, file) {
  console.error(err);
  const reason = `${err?.name || 'Error'}: ${err?.message || err}`.slice(0, 160);
  toast(`${friendlyError(err, `"${file?.name || 'This file'}"`)}  (Details: ${reason})`, { error: true, ms: 60_000 });
}

export function friendlyError(err, name = 'This file') {
  const msg = String(err?.name || '') + ' ' + String(err?.message || err);
  if (/password|encrypt/i.test(msg)) return `${name} is password-protected. Please remove the password first.`;
  if (/Invalid PDF|PDF header|No PDF|FormatError|parse/i.test(msg)) return `${name} doesn't look like a valid PDF.`;
  return `Sorry, ${name} couldn't be opened.`;
}

/**
 * Make an element a drag-and-drop target for files.
 * onFiles receives an array of File objects.
 */
export function makeDropTarget(el, onFiles) {
  el.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.add('over');
  });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault(); // tells the window-level handler this drop is taken care of
    el.classList.remove('over');
    onFiles([...e.dataTransfer.files]);
  });
}

/**
 * Parse page ranges typed by a person, e.g. "1-3, 7, 10-".
 * Returns an array of groups (one per comma-separated part), each an array of
 * 1-based page numbers. Invalid parts are reported in `errors`.
 */
export function parseRanges(text, max) {
  const groups = [];
  const errors = [];
  for (const raw of String(text).split(/[,;]+/)) {
    const part = raw.trim().replace(/[–—]/g, '-');
    if (!part) continue;
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    let a, b;
    if (/^\d+$/.test(part)) a = b = parseInt(part, 10);
    else if (m && (m[1] || m[2])) {
      a = m[1] ? parseInt(m[1], 10) : 1;
      b = m[2] ? parseInt(m[2], 10) : max;
    } else { errors.push(part); continue; }
    if (a > b) [a, b] = [b, a];
    if (a < 1 || b > max) { errors.push(part); continue; }
    const g = [];
    for (let i = a; i <= b; i++) g.push(i);
    groups.push(g);
  }
  return { groups, errors };
}

/** Turn a sorted list of page numbers back into compact text: [1,2,3,7] → "1-3, 7". */
export function formatRanges(pages) {
  const out = [];
  for (let i = 0; i < pages.length; i++) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    out.push(i === j ? `${pages[i]}` : `${pages[i]}-${pages[j]}`);
    i = j;
  }
  return out.join(', ');
}

/** File name without the .pdf extension, for naming outputs. */
export function baseName(name) {
  return (name || 'document').replace(/\.[^.]+$/, '') || 'document';
}

/** Copy picked files into memory, so they stay readable however long the page waits to use them. */
const inMemory = new WeakSet();
export function keepInMemory(files) {
  return Promise.all(files.map(async (f) => {
    if (inMemory.has(f)) return f; // already copied, don't use memory twice
    const copy = new File([await f.arrayBuffer()], f.name, { type: f.type, lastModified: f.lastModified });
    inMemory.add(copy);
    return copy;
  }));
}

/** Empty page images before throwing them away. iPhones otherwise hold on to their memory for a while. */
export function freeCanvases(root) {
  root?.querySelectorAll?.('canvas').forEach((c) => { c.width = c.height = 0; });
}
