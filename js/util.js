// Small shared helpers. Nothing here talks to the network.
import * as pdfjsLib from '../vendor/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;

// Start the PDF engine as soon as the page loads (not on the first PDF), so every file
// it needs is already in memory — SafePDF then keeps working even if you go offline.
const sharedWorker = new pdfjsLib.PDFWorker({ name: 'safepdf' });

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
 * Open PDF bytes with pdf.js. We pass a *copy* because pdf.js hands the
 * buffer to its worker, which would otherwise leave our original empty.
 */
export function openPdf(bytes) {
  return pdfjsLib.getDocument({
    data: bytes.slice(),
    worker: sharedWorker,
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
