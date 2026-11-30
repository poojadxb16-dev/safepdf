// SafePDF — PDF viewer: zoom, thumbnails, page navigation.
// Pages render lazily (only the ones near the screen) so big PDFs stay fast.
import { $, readFile, isPdf, openPdf, downloadBytes, toast, busy, friendlyError, makeDropTarget } from './util.js';

const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const THUMB_W = 120;
const MAX_CANVAS_PIXELS = 16_000_000; // keep memory sane on phones

const state = {
  doc: null,
  bytes: null,
  name: '',
  scale: 1,
  fit: true,        // keep "fit to width" when the window resizes
  pages: [],        // { num, pdfPage, w, h, el, canvas, renderedScale, task, thumb, thumbDone }
  current: 1,
};

let el = {};
let pageObserver, thumbObserver;
const visible = new Set();
let onOpenedCb = () => {};

export function hasDocument() { return !!state.doc; }

export function init({ onOpened } = {}) {
  onOpenedCb = onOpened || onOpenedCb;
  el = {
    empty: $('#viewer-empty'),
    viewer: $('#viewer'),
    container: $('#v-pages-container'),
    thumbs: $('#v-thumbs'),
    page: $('#v-page'),
    pages: $('#v-pages'),
    prev: $('#v-prev'),
    next: $('#v-next'),
    zoomIn: $('#v-zoom-in'),
    zoomOut: $('#v-zoom-out'),
    zoomLabel: $('#v-zoom-label'),
    filename: $('#v-filename'),
    thumbsToggle: $('#v-thumbs-toggle'),
  };

  const pick = (input) => input.addEventListener('change', () => {
    if (input.files[0]) openFile(input.files[0]);
    input.value = '';
  });
  pick($('#viewer-file'));
  pick($('#v-open'));
  makeDropTarget($('#viewer-drop'), (files) => {
    const pdf = files.find(isPdf);
    pdf ? openFile(pdf) : toast('Please choose a PDF file.', { error: true });
  });

  el.prev.addEventListener('click', () => goTo(state.current - 1));
  el.next.addEventListener('click', () => goTo(state.current + 1));
  el.page.addEventListener('change', () => goTo(parseInt(el.page.value, 10) || 1));
  el.zoomIn.addEventListener('click', () => stepZoom(+1));
  el.zoomOut.addEventListener('click', () => stepZoom(-1));
  el.zoomLabel.addEventListener('click', () => { state.fit = true; applyScale(fitScale()); });
  el.thumbsToggle.addEventListener('click', () => setThumbs(el.viewer.classList.contains('no-thumbs')));
  $('#v-download').addEventListener('click', () => {
    if (state.bytes) downloadBytes(state.bytes, state.name);
  });

  el.container.addEventListener('scroll', () => requestAnimationFrame(updateCurrentPage), { passive: true });

  // Ctrl / ⌘ + mouse wheel zoom
  let wheelLock = 0;
  el.container.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const now = Date.now();
    if (now - wheelLock < 120) return;
    wheelLock = now;
    stepZoom(e.deltaY < 0 ? +1 : -1);
  }, { passive: false });

  document.addEventListener('keydown', onKey);

  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (state.doc && state.fit) applyScale(fitScale()); }, 150);
  });

  pageObserver = new IntersectionObserver(onPagesIntersect, { root: el.container, rootMargin: '800px 0px' });
  thumbObserver = new IntersectionObserver(onThumbsIntersect, { root: el.thumbs, rootMargin: '400px 0px' });

  if (window.innerWidth < 720) setThumbs(false);
}

export function onShow() {
  if (state.doc) document.title = `${state.name} – SafePDF`;
  // The container had no size while hidden; recompute fit once visible.
  requestAnimationFrame(() => { if (state.doc && state.fit) applyScale(fitScale()); });
}

export async function openFile(file) {
  busy(true, 'Opening PDF…');
  try {
    const bytes = await readFile(file);
    const doc = await openPdf(bytes);
    await closeDocument();
    state.doc = doc;
    state.bytes = bytes;
    state.name = file.name || 'document.pdf';
    await buildPages();
    el.filename.textContent = state.name;
    el.filename.title = state.name;
    document.title = `${state.name} – SafePDF`;
    el.empty.hidden = true;
    el.viewer.hidden = false;
    onOpenedCb();
    state.fit = true;
    applyScale(Math.min(fitScale(), 1.5), { keepPosition: false });
    el.container.scrollTop = 0;
    updateCurrentPage();
    el.container.focus({ preventScroll: true });
  } catch (err) {
    console.error(err);
    toast(friendlyError(err, `"${file.name}"`), { error: true, ms: 5000 });
  } finally {
    busy(false);
  }
}

async function closeDocument() {
  pageObserver?.disconnect();
  thumbObserver?.disconnect();
  visible.clear();
  for (const p of state.pages) p.task?.cancel();
  state.pages = [];
  el.container.replaceChildren();
  el.thumbs.replaceChildren();
  if (state.doc) await state.doc.destroy();
  state.doc = null;
}

async function buildPages() {
  const n = state.doc.numPages;
  el.pages.textContent = n;
  el.page.max = n;
  const pdfPages = await Promise.all(Array.from({ length: n }, (_, i) => state.doc.getPage(i + 1)));

  const pageFrag = document.createDocumentFragment();
  const thumbFrag = document.createDocumentFragment();
  pdfPages.forEach((pdfPage, i) => {
    const vp = pdfPage.getViewport({ scale: 1 });
    const num = i + 1;

    const pageEl = document.createElement('div');
    pageEl.className = 'page';
    pageEl.dataset.num = num;
    pageEl.setAttribute('aria-label', `Page ${num}`);
    const canvas = document.createElement('canvas');
    const loading = document.createElement('div');
    loading.className = 'page-loading';
    loading.textContent = `Page ${num}`;
    pageEl.append(canvas, loading);
    pageFrag.append(pageEl);

    const thumb = document.createElement('button');
    thumb.className = 'thumb';
    thumb.type = 'button';
    thumb.dataset.num = num;
    thumb.setAttribute('aria-label', `Go to page ${num}`);
    const thumbImg = document.createElement('div');
    thumbImg.className = 'thumb-img';
    thumbImg.style.width = `${THUMB_W}px`;
    thumbImg.style.height = `${Math.round((THUMB_W * vp.height) / vp.width)}px`;
    const label = document.createElement('span');
    label.textContent = num;
    thumb.append(thumbImg, label);
    thumb.addEventListener('click', () => {
      goTo(num);
      if (window.innerWidth < 720) setThumbs(false);
    });
    thumbFrag.append(thumb);

    state.pages.push({ num, pdfPage, w: vp.width, h: vp.height, el: pageEl, canvas, loading, renderedScale: null, task: null, thumb, thumbImg, thumbDone: false });
  });
  el.container.append(pageFrag);
  el.thumbs.append(thumbFrag);
  for (const p of state.pages) thumbObserver.observe(p.thumb);
}

/* ---------------- Zoom ---------------- */

function fitScale() {
  if (!state.pages.length) return 1;
  const style = getComputedStyle(el.container);
  const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  const avail = el.container.clientWidth - pad - 2 - 16; // leave room for a scrollbar that may appear
  const widest = Math.max(...state.pages.map((p) => p.w));
  if (avail <= 0) return state.scale;
  return Math.max(0.25, Math.min(4, avail / widest));
}

function stepZoom(dir) {
  state.fit = false;
  const s = state.scale;
  const next = dir > 0 ? ZOOM_STEPS.find((z) => z > s + 0.001) : [...ZOOM_STEPS].reverse().find((z) => z < s - 0.001);
  if (next) applyScale(next);
}

function applyScale(scale, { keepPosition = true } = {}) {
  if (!state.pages.length) return;
  const c = el.container;
  const anchor = keepPosition && c.scrollHeight ? (c.scrollTop + c.clientHeight / 2) / c.scrollHeight : 0;

  state.scale = scale;
  for (const p of state.pages) {
    p.el.style.width = `${Math.floor(p.w * scale)}px`;
    p.el.style.height = `${Math.floor(p.h * scale)}px`;
  }
  el.zoomLabel.textContent = `${Math.round(scale * 100)}%`;
  el.zoomIn.disabled = scale >= ZOOM_STEPS.at(-1);
  el.zoomOut.disabled = scale <= ZOOM_STEPS[0];

  if (keepPosition) c.scrollTop = anchor * c.scrollHeight - c.clientHeight / 2;

  // Re-observe so the observer reports which pages are near the screen at the new size.
  pageObserver.disconnect();
  visible.clear();
  for (const p of state.pages) pageObserver.observe(p.el);
}

/* ---------------- Rendering ---------------- */

function onPagesIntersect(entries) {
  for (const entry of entries) {
    const p = state.pages[entry.target.dataset.num - 1];
    if (!p) continue;
    if (entry.isIntersecting) {
      visible.add(p);
      renderPage(p);
    } else {
      visible.delete(p);
      releasePage(p);
    }
  }
  updateCurrentPage();
}

async function renderPage(p) {
  const scale = state.scale;
  if (p.renderedScale === scale || p.renderingScale === scale) return;
  p.task?.cancel();
  p.renderingScale = scale;

  let dpr = window.devicePixelRatio || 1;
  const px = p.w * scale * dpr * p.h * scale * dpr;
  if (px > MAX_CANVAS_PIXELS) dpr *= Math.sqrt(MAX_CANVAS_PIXELS / px);
  const viewport = p.pdfPage.getViewport({ scale: scale * dpr });

  // Draw into an off-screen canvas, then swap — avoids a blank flash while zooming.
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const task = p.pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport });
  p.task = task;
  try {
    await task.promise;
    if (state.scale !== scale || !visible.has(p)) return;
    p.canvas.replaceWith(canvas);
    p.canvas = canvas;
    p.renderedScale = scale;
    p.loading.hidden = true;
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') console.error(err);
  } finally {
    if (p.task === task) { p.task = null; p.renderingScale = null; }
  }
}

function releasePage(p) {
  // Free memory for pages far from the screen.
  p.task?.cancel();
  p.task = null;
  p.renderingScale = null;
  if (p.renderedScale !== null) {
    p.canvas.width = p.canvas.height = 0;
    p.renderedScale = null;
    p.loading.hidden = false;
  }
}

function onThumbsIntersect(entries) {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const p = state.pages[entry.target.dataset.num - 1];
    if (!p || p.thumbDone) continue;
    p.thumbDone = true;
    thumbObserver.unobserve(entry.target);
    renderThumb(p);
  }
}

async function renderThumb(p) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const viewport = p.pdfPage.getViewport({ scale: (THUMB_W / p.w) * dpr });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  try {
    await p.pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    p.thumbImg.replaceChildren(canvas);
  } catch (err) {
    p.thumbDone = false;
  }
}

/* ---------------- Navigation ---------------- */

function updateCurrentPage() {
  if (!state.pages.length) return;
  const c = el.container;
  const line = c.scrollTop + c.clientHeight * 0.35;
  let current = 1;
  // Pages are in order, so a binary search finds the page at the reading line.
  let lo = 0, hi = state.pages.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (state.pages[mid].el.offsetTop <= line) { current = mid + 1; lo = mid + 1; } else hi = mid - 1;
  }
  if (c.scrollTop + c.clientHeight >= c.scrollHeight - 2) current = state.pages.length;
  setCurrent(current);
}

function setCurrent(n) {
  if (n === state.current && el.page.value == n) return;
  state.pages[state.current - 1]?.thumb.classList.remove('current');
  state.current = n;
  el.page.value = n;
  el.prev.disabled = n <= 1;
  el.next.disabled = n >= state.pages.length;
  const t = state.pages[n - 1]?.thumb;
  if (t) {
    t.classList.add('current');
    const r = t.getBoundingClientRect(), tr = el.thumbs.getBoundingClientRect();
    if (r.top < tr.top || r.bottom > tr.bottom) t.scrollIntoView({ block: 'nearest' });
  }
}

export function goTo(n) {
  if (!state.pages.length) return;
  n = Math.max(1, Math.min(state.pages.length, n));
  const p = state.pages[n - 1];
  el.container.scrollTop = p.el.offsetTop - parseFloat(getComputedStyle(el.container).paddingTop);
  setCurrent(n);
}

function setThumbs(show) {
  el.viewer.classList.toggle('no-thumbs', !show);
  el.thumbsToggle.classList.toggle('active', show);
  requestAnimationFrame(() => { if (state.doc && state.fit) applyScale(fitScale()); });
}

function onKey(e) {
  if (el.viewer.hidden || el.viewer.closest('.view').hidden) return;
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  const mod = e.ctrlKey || e.metaKey;
  if (mod && (e.key === '+' || e.key === '=')) { e.preventDefault(); stepZoom(+1); }
  else if (mod && e.key === '-') { e.preventDefault(); stepZoom(-1); }
  else if (mod && e.key === '0') { e.preventDefault(); state.fit = true; applyScale(fitScale()); }
  else if (typing) return;
  else if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); goTo(state.current + 1); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); goTo(state.current - 1); }
  else if (e.key === 'Home') { e.preventDefault(); goTo(1); }
  else if (e.key === 'End') { e.preventDefault(); goTo(state.pages.length); }
}
