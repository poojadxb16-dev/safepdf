// SafePDF — Annotate & Sign editor.
// Highlights, sticky notes, text boxes and signatures are kept as simple objects
// (in PDF points, top-left origin) and only written into the PDF on download.
import {
  $, pdfjsLib, readFile, isPdf, openPdf, toast, busy, friendlyError, showOpenError, makeDropTarget,
  keepInMemory, IS_PHONE, MAX_CANVAS_PIXELS, pixelRatio, freeCanvases,
} from './util.js';
import * as signature from './signature.js';
import * as formFields from './form-fields.js';
import { exportPdf, MARK_PATHS } from './editor-export.js';
import { makeDateButton, formatDate } from './date-fields.js';

const DATE_FMT = 'dd/mm/yyyy';
const MARK_TOOLS = ['check', 'cross'];
const SIZED_TOOLS = ['text', 'date', ...MARK_TOOLS];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const HIGHLIGHT_COLORS = ['#fde047', '#86efac', '#f9a8d4', '#93c5fd', '#fdba74'];
const TEXT_COLORS = ['#111827', '#1d4ed8', '#dc2626', '#15803d'];
const NOTE_COLORS = ['#facc15', '#fb923c', '#60a5fa', '#4ade80'];

const state = {
  doc: null, bytes: null, name: '',
  pages: [],              // { num, pdfPage, w, h, el, canvasHolder, textLayerEl, annEl, renderedScale, textLayer }
  scale: 1, fit: true,
  tool: 'select',
  anns: [],               // annotation objects
  selected: null,         // id
  undo: [],
  dirty: false,
  hlColor: HIGHLIGHT_COLORS[0],
  textColor: TEXT_COLORS[0],
  textSize: 14,
  noteColor: NOTE_COLORS[0],
  pendingTool: null,      // tool requested from the home screen (e.g. sign)
};

let el = {};
let pageObserver;
let nextId = 1;
const visible = new Set();

export function hasDocument() { return !!state.doc; }

/* ===================== Setup ===================== */

export function init() {
  el = {
    empty: $('#ed-empty'), editor: $('#editor'), pagesBox: $('#ed-pages'),
    tools: $('#ed-tools'), zoomIn: $('#ed-zoom-in'), zoomOut: $('#ed-zoom-out'), zoomLabel: $('#ed-zoom-label'),
    undo: $('#ed-undo'), hint: $('#ed-hint'), colors: $('#ed-colors'), sizeWrap: $('#ed-size-wrap'),
    size: $('#ed-size'), del: $('#ed-delete'), emptyTitle: $('#ed-empty-title'),
    lockWrap: $('#ed-lock-wrap'), lock: $('#ed-lock'),
    tip: $('#ed-tip'), filename: $('#ed-filename'), more: $('#ed-more'), moreBtn: $('#ed-more-btn'),
  };
  for (const id of ['#ed-file', '#ed-open']) {
    const input = $(id);
    input.addEventListener('change', () => { if (input.files[0]) openFile(input.files[0]); });
  }
  makeDropTarget($('#ed-drop'), (files) => {
    const pdf = files.find(isPdf);
    pdf ? openFile(pdf) : toast('Please choose a PDF file.', { error: true });
  });

  el.tools.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tool]');
    if (b) setTool(b.dataset.tool);
  });
  el.zoomIn.addEventListener('click', () => stepZoom(1));
  el.zoomOut.addEventListener('click', () => stepZoom(-1));
  el.zoomLabel.addEventListener('click', () => { state.fit = true; applyScale(fitScale()); });
  el.undo.addEventListener('click', undo);
  el.del.addEventListener('click', () => deleteAnn(state.selected));
  el.size.addEventListener('click', (e) => {
    const b = e.target.closest('[data-size]');
    if (!b) return;
    state.textSize = +b.dataset.size;
    const a = getAnn(state.selected);
    if (a?.type === 'text' || a?.type === 'mark') { snapshot(); a.size = state.textSize; renderAnns(a.page); }
    setSizeChoice(state.textSize);
  });
  $('#ed-tip-ok').addEventListener('click', () => { el.tip.hidden = true; });

  // Phones: zoom and Open sit behind the "⋯" button.
  const setMore = (open) => { el.more.classList.toggle('open', open); el.moreBtn.setAttribute('aria-expanded', String(open)); };
  el.moreBtn.addEventListener('click', () => setMore(!el.more.classList.contains('open')));
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.ed-more-wrap')) setMore(false); });
  $('#ed-open').addEventListener('change', () => setMore(false));

  // Phones: hide the bars while typing on the page, so the form isn't squeezed above the keyboard.
  document.addEventListener('focusin', updateTypingMode);
  document.addEventListener('focusout', () => setTimeout(updateTypingMode, 50)); // let focus land first
  const doneBtn = $('#ed-typing-done');
  // pointerdown + preventDefault: the tap must not move focus before we finish typing ourselves.
  const finishTyping = () => { document.activeElement?.blur?.(); updateTypingMode(); };
  doneBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); finishTyping(); });
  doneBtn.addEventListener('click', finishTyping); // keyboard users
  window.visualViewport?.addEventListener('resize', placeTypingUi);
  window.visualViewport?.addEventListener('scroll', placeTypingUi);

  // Phones: the tool bar scrolls sideways; its right edge fades until you reach the end.
  el.tools.addEventListener('scroll', updateToolsFade, { passive: true });
  window.addEventListener('resize', updateToolsFade);
  $('#ed-download').addEventListener('click', download);

  el.pagesBox.addEventListener('pointerdown', onPagePointerDown);
  document.addEventListener('pointerup', onDocPointerUp);
  document.addEventListener('keydown', onKey);
  window.addEventListener('beforeunload', (e) => {
    if (state.dirty) { e.preventDefault(); e.returnValue = ''; }
  });
  let rt;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { if (state.doc && state.fit) applyScale(fitScale()); }, 150);
  });
  el.pagesBox.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    stepZoom(e.deltaY < 0 ? 1 : -1);
  }, { passive: false });

  document.addEventListener('selectionchange', keepSelectionOnLine);

  pageObserver = new IntersectionObserver(onPagesIntersect, { root: el.pagesBox, rootMargin: IS_PHONE ? '300px 0px' : '600px 0px' });
  signature.init({ onUse: placeSignature });
}

/** Called by the router. `tool` comes from links like #/edit?tool=sign */
export function onShow(tool) {
  if (tool) {
    state.pendingTool = tool;
    el.emptyTitle.textContent = { sign: 'Sign a PDF', highlight: 'Highlight & comment', fill: 'Fill in a PDF form' }[tool] || 'Annotate & Sign';
  }
  if (state.doc) {
    document.title = `${state.name} – SafePDF`;
    if (state.fit) requestAnimationFrame(() => { if (state.fit) applyScale(fitScale()); });
    applyPendingTool();
  }
}

function applyPendingTool() {
  const t = state.pendingTool;
  state.pendingTool = null;
  if (t === 'fill') {
    setTool('select');
    if (!formFields.count()) {
      el.tip.hidden = false; // stays until "Got it", unlike a message that disappears
      setTool('text');
    } else {
      state.pages.find((p) => p.formEl.childElementCount)?.formEl.querySelector('input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])')?.focus({ preventScroll: false });
    }
  } else if (t) setTool(t);
}

export async function openFile(file, { tool } = {}) {
  if (state.dirty && !confirm('Open a different PDF? Your changes to the current one will be lost.')) return;
  busy(true, 'Opening PDF…');
  try {
    [file] = await keepInMemory([file]); // re-read from memory on download instead of holding extra copies
    const doc = await openPdf(await readFile(file), { keepCopy: false });
    await closeDocument();
    Object.assign(state, { doc, file, name: file.name || 'document.pdf', anns: [], undo: [], selected: null, dirty: false });
    formFields.reset(() => { state.dirty = true; });
    await buildPages();
    await Promise.all(state.pages.map((p) => formFields.buildLayer(p).catch((e) => console.warn(e))));
    el.lock.checked = false;
    el.tip.hidden = true;
    el.filename.textContent = state.name;
    el.filename.title = state.name;
    el.empty.hidden = true;
    el.editor.hidden = false;
    requestAnimationFrame(updateToolsFade);
    document.body.classList.add('viewer-open');
    document.title = `${state.name} – SafePDF`;
    state.fit = true;
    applyScale(Math.min(fitScale(), 1.5));
    el.pagesBox.scrollTop = 0;
    updateUndo();
    setTool('select');
    // A tool picked in the home screen pop-up (e.g. "sign") is applied only now that this PDF is open.
    if (tool) state.pendingTool = tool;
    applyPendingTool();
  } catch (err) {
    console.error(err);
    showOpenError(err, file);
  } finally {
    busy(false);
  }
}

async function closeDocument() {
  pageObserver.disconnect();
  visible.clear();
  for (const p of state.pages) { p.task?.cancel(); p.textLayer?.cancel?.(); }
  state.pages = [];
  freeCanvases(el.pagesBox);
  el.pagesBox.replaceChildren();
  if (state.doc) await state.doc.destroy();
  state.doc = null;
}

async function buildPages() {
  const n = state.doc.numPages;
  const pdfPages = await Promise.all(Array.from({ length: n }, (_, i) => state.doc.getPage(i + 1)));
  const frag = document.createDocumentFragment();
  pdfPages.forEach((pdfPage, i) => {
    const vp = pdfPage.getViewport({ scale: 1 });
    const pageEl = document.createElement('div');
    pageEl.className = 'page ed-page';
    pageEl.dataset.num = i + 1;
    const canvasHolder = document.createElement('div');
    canvasHolder.className = 'canvas-holder';
    const textLayerEl = document.createElement('div');
    textLayerEl.className = 'textLayer';
    const formEl = document.createElement('div');
    formEl.className = 'form-layer';
    const annEl = document.createElement('div');
    annEl.className = 'ann-layer';
    pageEl.append(canvasHolder, textLayerEl, formEl, annEl);
    frag.append(pageEl);
    state.pages.push({ num: i + 1, pdfPage, vp, w: vp.width, h: vp.height, el: pageEl, canvasHolder, textLayerEl, formEl, annEl, renderedScale: null, textLayer: null, task: null });
  });
  el.pagesBox.append(frag);
}

/* ===================== Zoom & rendering ===================== */

function fitScale() {
  if (!state.pages.length) return 1;
  const cs = getComputedStyle(el.pagesBox);
  const avail = el.pagesBox.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2 - 16; // leave room for a scrollbar that may appear
  if (avail <= 0) return state.scale;
  return Math.max(0.5, Math.min(3, avail / Math.max(...state.pages.map((p) => p.w))));
}

function stepZoom(dir) {
  state.fit = false;
  const s = state.scale;
  const next = dir > 0 ? ZOOM_STEPS.find((z) => z > s + 0.001) : [...ZOOM_STEPS].reverse().find((z) => z < s - 0.001);
  if (next) applyScale(next);
}

function applyScale(scale) {
  const c = el.pagesBox;
  const anchor = c.scrollHeight ? (c.scrollTop + c.clientHeight / 2) / c.scrollHeight : 0;
  state.scale = scale;
  for (const p of state.pages) {
    p.el.style.width = `${Math.floor(p.w * scale)}px`;
    p.el.style.height = `${Math.floor(p.h * scale)}px`;
    p.el.style.setProperty('--scale-factor', scale);
  }
  el.zoomLabel.textContent = `${Math.round(scale * 100)}%`;
  el.zoomIn.disabled = scale >= ZOOM_STEPS.at(-1);
  el.zoomOut.disabled = scale <= ZOOM_STEPS[0];
  c.scrollTop = anchor * c.scrollHeight - c.clientHeight / 2;
  pageObserver.disconnect();
  visible.clear();
  for (const p of state.pages) pageObserver.observe(p.el);
}

function onPagesIntersect(entries) {
  for (const entry of entries) {
    const p = state.pages[entry.target.dataset.num - 1];
    if (entry.isIntersecting) { visible.add(p); renderPage(p); } else { visible.delete(p); releasePage(p); }
  }
}

async function renderPage(p) {
  const scale = state.scale;
  if (p.renderedScale === scale || p.renderingScale === scale) return;
  p.task?.cancel();
  p.renderingScale = scale;
  let dpr = pixelRatio();
  const px = p.w * scale * dpr * p.h * scale * dpr;
  if (px > MAX_CANVAS_PIXELS) dpr *= Math.sqrt(MAX_CANVAS_PIXELS / px);
  const viewport = p.pdfPage.getViewport({ scale: scale * dpr });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  // ENABLE_FORMS: leave form fields off the picture, because real inputs are placed on top.
  const task = p.pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport, annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS });
  p.task = task;
  try {
    await task.promise;
    if (state.scale !== scale || !visible.has(p)) { canvas.width = canvas.height = 0; return; }
    freeCanvases(p.canvasHolder);
    p.canvasHolder.replaceChildren(canvas);
    p.renderedScale = scale;
    await renderTextLayer(p);
    renderAnns(p.num, { soft: true });
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') console.error(err);
  } finally {
    if (p.task === task) { p.task = null; p.renderingScale = null; }
  }
}

async function renderTextLayer(p) {
  const viewport = p.pdfPage.getViewport({ scale: state.scale });
  if (p.textLayer) { p.textLayer.update({ viewport }); return; }
  p.textLayer = new pdfjsLib.TextLayer({
    textContentSource: p.pdfPage.streamTextContent(),
    container: p.textLayerEl,
    viewport,
  });
  try { await p.textLayer.render(); } catch { /* cancelled */ }
}

function releasePage(p) {
  p.task?.cancel();
  p.task = null;
  p.renderingScale = null;
  if (p.renderedScale !== null) {
    freeCanvases(p.canvasHolder);
    p.canvasHolder.replaceChildren();
    p.renderedScale = null;
  }
}

/* ===================== Tools ===================== */

function setTool(tool) {
  if (tool === 'sign') {
    signature.open();
    return; // the tool stays as it was; a signature gets placed when the dialog closes
  }
  state.tool = tool;
  el.editor.dataset.tool = tool;
  el.tools.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  if (tool !== 'select') select(null);
  window.getSelection()?.removeAllRanges();
  updateProps();
}

function updateProps() {
  const a = getAnn(state.selected);
  const t = state.tool;
  // Phones are tapped, laptops are clicked: say the right word.
  const Tap = IS_PHONE ? 'Tap' : 'Click';
  const tapping = IS_PHONE ? 'tapping' : 'clicking';
  let hint = '';
  let colors = null, current = null, onPick = null;

  if (t === 'highlight') {
    hint = IS_PHONE
      ? 'Drag over the text you want to highlight. Switch to Select to scroll.'
      : 'Select text to highlight it, or drag a box over any area.';
    colors = HIGHLIGHT_COLORS; current = state.hlColor; onPick = (c) => { state.hlColor = c; };
  } else if (t === 'note') {
    hint = `${Tap} on the page where you want to leave a note.`;
    colors = NOTE_COLORS; current = state.noteColor; onPick = (c) => { state.noteColor = c; };
  } else if (t === 'text') {
    hint = `${Tap} anywhere on the page to start typing.`;
    colors = TEXT_COLORS; current = state.textColor; onPick = (c) => { state.textColor = c; };
  } else if (MARK_TOOLS.includes(t)) {
    hint = `${Tap} each box you want to mark with ${t === 'check' ? '✓' : '✗'}. Keep ${tapping} to mark more.`;
    colors = TEXT_COLORS; current = state.textColor; onPick = (c) => { state.textColor = c; };
  } else if (t === 'date') {
    hint = `${Tap} where the date goes. It starts as today; use the calendar button beside it to pick another day.`;
    colors = TEXT_COLORS; current = state.textColor; onPick = (c) => { state.textColor = c; };
  } else if (a) {
    hint = {
      highlight: 'Highlight selected. Pick a colour, or delete it.',
      note: `Note selected. ${Tap} it to edit.`,
      text: a.date ? 'Date selected. Use the calendar button to change it. Drag to move, drag the corner to resize.'
        : `Text selected. ${IS_PHONE ? 'Tap it again' : 'Double-click'} to edit. Drag to move, drag the corner to resize.`,
      mark: 'Mark selected. Drag to move, drag the corner to resize.',
      image: 'Signature selected. Drag to move, drag the corner to resize.',
    }[a.type];
    if (a.type === 'highlight') colors = HIGHLIGHT_COLORS;
    if (a.type === 'text' || a.type === 'mark') colors = TEXT_COLORS;
    if (a.type === 'note') colors = NOTE_COLORS;
    current = a.color;
    onPick = (c) => { snapshot(); a.color = c; renderAnns(a.page); };
  } else {
    const n = formFields.count();
    hint = n
      ? `This PDF is a form with ${n} field${n === 1 ? '' : 's'}. ${Tap} a blue box to fill it in.`
      : state.anns.length
        ? `${Tap} anything you added to move, resize or delete it.`
        : `Pick a tool ${IS_PHONE ? 'below' : 'above'} to start: Text, Tick, Cross, Date, Sign and more.`;
  }

  el.hint.textContent = hint;
  el.colors.hidden = !colors;
  if (colors) {
    el.colors.replaceChildren(...colors.map((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch' + (c === current ? ' active' : '');
      b.style.setProperty('--sw', c);
      b.setAttribute('aria-label', `Colour ${c}`);
      b.addEventListener('click', () => { onPick(c); updateProps(); });
      return b;
    }));
  }
  const sizedAnn = a?.type === 'text' || a?.type === 'mark';
  const showSize = SIZED_TOOLS.includes(t) || sizedAnn;
  el.sizeWrap.hidden = !showSize;
  if (showSize) setSizeChoice(sizedAnn ? a.size : state.textSize);
  el.del.hidden = !a;
  el.lockWrap.hidden = !formFields.count();
}

/** Light up S, M or L. A size made by dragging a corner (e.g. 21) lights up none of them. */
function setSizeChoice(size) {
  el.size.querySelectorAll('[data-size]').forEach((b) => b.classList.toggle('active', +b.dataset.size === size));
}

/* ----- Typing mode (phones) ----- */

/** Is someone typing into the page right now (a text box, note, date or form box)? */
function isTypingOnPage() {
  const a = document.activeElement;
  if (!a || !el.pagesBox.contains(a)) return false;
  if (a.isContentEditable || a.tagName === 'TEXTAREA') return true;
  // Text-like form boxes only: tick boxes, drop-downs and the hidden date pickers don't open a keyboard.
  return a.tagName === 'INPUT' && !['checkbox', 'radio', 'date', 'file', 'button'].includes(a.type);
}

function updateTypingMode() {
  const typing = isTypingOnPage();
  if (typing === document.body.classList.contains('ed-typing')) return;
  document.body.classList.toggle('ed-typing', typing);
  if (typing) requestAnimationFrame(placeTypingUi);
}

/**
 * Keep the Done button just above the keyboard (bottom of what's visible), and the box being typed
 * in on screen (hiding the bars shifts the page, and the keyboard covers the lower half).
 */
function placeTypingUi() {
  if (!document.body.classList.contains('ed-typing')) return;
  const vv = window.visualViewport;
  const top = vv ? vv.offsetTop : 0;
  const visibleH = vv ? vv.height : window.innerHeight;
  $('#ed-typing-done').style.top = `${top + visibleH - 50}px`;
  const box = document.activeElement?.getBoundingClientRect?.();
  if (!box) return;
  const above = box.top - top < 16;                  // scrolled off the top
  const below = box.bottom - top > visibleH - 60;    // under the Done button or the keyboard
  if (above || below) el.pagesBox.scrollTop += box.top - top - visibleH * 0.3;
}

/** Phones: fade the tool bar's right edge while more tools are hidden off-screen. */
function updateToolsFade() {
  const t = el.tools;
  t.classList.toggle('at-end', t.scrollLeft + t.clientWidth >= t.scrollWidth - 4);
}

/* ===================== Annotation store ===================== */

const getAnn = (id) => state.anns.find((a) => a.id === id);

function snapshot() {
  state.undo.push(JSON.stringify(state.anns));
  if (state.undo.length > 60) state.undo.shift();
  state.dirty = true;
  updateUndo();
}

function updateUndo() { el.undo.disabled = !state.undo.length; }

function undo() {
  if (!state.undo.length) return;
  state.anns = JSON.parse(state.undo.pop());
  state.selected = null;
  state.dirty = state.anns.length > 0;
  updateUndo();
  renderAllAnns();
  updateProps();
}

function addAnn(a) {
  snapshot();
  a.id = nextId++;
  state.anns.push(a);
  renderAnns(a.page);
  return a;
}

function deleteAnn(id) {
  const a = getAnn(id);
  if (!a) return;
  snapshot();
  state.anns = state.anns.filter((x) => x !== a);
  if (state.selected === id) state.selected = null;
  renderAnns(a.page);
  updateProps();
}

function select(id) {
  pruneEmpty(id);
  if (state.selected === id) return;
  const prev = getAnn(state.selected);
  state.selected = id;
  if (prev) renderAnns(prev.page);
  const a = getAnn(id);
  if (a && (!prev || prev.page !== a.page)) renderAnns(a.page);
  updateProps();
}

function renderAllAnns() { for (const p of state.pages) renderAnns(p.num); }

/* ===================== Annotation DOM ===================== */

const pct = (v, total) => `${(v / total) * 100}%`;

function renderAnns(pageNum, { soft = false } = {}) {
  const p = state.pages[pageNum - 1];
  if (!p) return;
  // A background redraw must not interrupt someone who is typing in a note or text box.
  if (soft && p.annEl.contains(document.activeElement)) return;
  const nodes = state.anns.filter((a) => a.page === pageNum).map((a) => buildAnnEl(a, p));
  p.annEl.replaceChildren(...nodes);
}

function place(node, p, x, y, w, h) {
  node.style.left = pct(x, p.w);
  node.style.top = pct(y, p.h);
  if (w != null) node.style.width = pct(w, p.w);
  if (h != null) node.style.height = pct(h, p.h);
}

function buildAnnEl(a, p) {
  const selected = a.id === state.selected;
  const wrap = document.createElement('div');
  wrap.className = `ann ann-${a.type}` + (selected ? ' selected' : '');
  wrap.dataset.id = a.id;

  if (a.type === 'highlight') {
    // One wrapper per highlight; each line of text is its own box inside it.
    const b = bounds(a.rects);
    place(wrap, p, b.x, b.y, b.w, b.h);
    for (const r of a.rects) {
      const box = document.createElement('div');
      box.className = 'hl-box';
      box.style.background = a.color;
      box.style.left = pct(r.x - b.x, b.w);
      box.style.top = pct(r.y - b.y, b.h);
      box.style.width = pct(r.w, b.w);
      box.style.height = pct(r.h, b.h);
      wrap.append(box);
    }
    enableDrag(wrap, a, p);
  } else if (a.type === 'note') {
    place(wrap, p, a.x, a.y);
    wrap.innerHTML = `<button type="button" class="note-icon" aria-label="Note"><svg viewBox="0 0 24 24"><path d="M4 3h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H8l-4 4V4a1 1 0 0 1 1-1Zm3 5v2h10V8H7Zm0 4v2h7v-2H7Z"/></svg></button>`;
    wrap.querySelector('.note-icon').style.setProperty('--note', a.color);
    if (a.text) wrap.title = a.text;
    enableDrag(wrap, a, p, { onClick: () => openNote(a, p) });
    if (a.open) wrap.append(buildNotePopup(a, a.x > p.w * 0.55));
  } else if (a.type === 'text') {
    place(wrap, p, a.x, a.y);
    const t = document.createElement('div');
    t.className = 'text-box';
    t.textContent = a.text;
    t.style.color = a.color;
    t.style.fontSize = `calc(var(--scale-factor) * ${a.size}px)`;
    t.spellcheck = true;
    wrap.append(t);
    enableDrag(wrap, a, p, { onDblClick: () => editText(a, t) });
    addResizeHandle(wrap, a, p);
    if (a.date && selected) wrap.append(dateButtonFor(a, t));
  } else if (a.type === 'mark') {
    place(wrap, p, a.x, a.y, a.size, a.size);
    wrap.style.color = a.color;
    wrap.innerHTML = `<svg viewBox="0 0 24 24" aria-label="${a.mark === 'check' ? 'Tick' : 'Cross'}"><path d="${MARK_PATHS[a.mark]}"/></svg>`;
    enableDrag(wrap, a, p);
    addResizeHandle(wrap, a, p);
  } else if (a.type === 'image') {
    place(wrap, p, a.x, a.y, a.w, a.h);
    const img = document.createElement('img');
    img.src = a.src;
    img.alt = 'Signature';
    img.draggable = false;
    wrap.append(img);
    enableDrag(wrap, a, p);
    addResizeHandle(wrap, a, p);
  }
  if (selected && a.type !== 'note') {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'ann-delete';
    del.setAttribute('aria-label', 'Delete');
    del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4Z"/></svg>';
    del.addEventListener('pointerdown', (e) => e.stopPropagation());
    del.addEventListener('click', (e) => { e.stopPropagation(); deleteAnn(a.id); });
    wrap.append(del);
  }
  return wrap;
}

function bounds(rects) {
  const x1 = Math.min(...rects.map((r) => r.x)), y1 = Math.min(...rects.map((r) => r.y));
  const x2 = Math.max(...rects.map((r) => r.x + r.w)), y2 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** Drag an annotation to move it (Select tool only). */
function enableDrag(node, a, p, { onClick, onDblClick } = {}) {
  node.addEventListener('pointerdown', (e) => {
    if (state.tool !== 'select' || e.button > 0) return;
    if (e.target.closest('.note-popup, .resize-handle, [contenteditable="true"]')) return;
    e.preventDefault();
    e.stopPropagation();
    const wasSelected = state.selected === a.id;
    select(a.id);
    const start = { x: e.clientX, y: e.clientY };
    const orig = JSON.stringify(a);
    let moved = false, snap = false;
    const target = p.annEl.querySelector(`[data-id="${a.id}"]`) || node;
    const onMove = (ev) => {
      const dx = (ev.clientX - start.x) / state.scale;
      const dy = (ev.clientY - start.y) / state.scale;
      if (!moved && Math.hypot(dx, dy) * state.scale < 4) return;
      if (!snap) { snapshot(); snap = true; } // remember the position before the first move
      moved = true;
      moveAnnTo(a, JSON.parse(orig), dx, dy, p);
      const b = annBox(a);
      target.style.left = pct(b.x, p.w);
      target.style.top = pct(b.y, p.h);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (moved) renderAnns(p.num);
      else if (onClick) onClick();
      else if (wasSelected && onDblClick && e.pointerType !== 'mouse') onDblClick(); // tap a selected text box to edit it
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
  if (onDblClick) node.addEventListener('dblclick', (e) => { if (state.tool === 'select') { e.stopPropagation(); onDblClick(); } });
}

function annBox(a) {
  if (a.type === 'highlight') return bounds(a.rects);
  if (a.type === 'mark') return { x: a.x, y: a.y, w: a.size, h: a.size };
  return { x: a.x, y: a.y, w: a.w || 0, h: a.h || 0 };
}

function moveAnnTo(a, orig, dx, dy, p) {
  const box = annBox(orig);
  // Keep it on the page.
  dx = Math.max(-box.x, Math.min(p.w - box.x - Math.max(box.w, 10), dx));
  dy = Math.max(-box.y, Math.min(p.h - box.y - Math.max(box.h, 10), dy));
  if (a.type === 'highlight') a.rects = orig.rects.map((r) => ({ ...r, x: r.x + dx, y: r.y + dy }));
  else { a.x = orig.x + dx; a.y = orig.y + dy; }
}

/** Corner handle (shown when selected): drag to make a signature, text, date or mark bigger or smaller. */
function addResizeHandle(wrap, a, p) {
  const handle = document.createElement('span');
  handle.className = 'resize-handle';
  handle.setAttribute('aria-hidden', 'true');
  wrap.append(handle);
  enableResize(handle, wrap, a, p);
}

function enableResize(handle, node, a, p) {
  handle.addEventListener('pointerdown', (e) => {
    if (state.tool !== 'select') return;
    e.preventDefault();
    e.stopPropagation();
    if (document.activeElement?.isContentEditable) document.activeElement.blur();
    select(a.id);
    snapshot();
    const start = e.clientX;
    const { w, h, size } = a;
    const target = p.annEl.querySelector(`[data-id="${a.id}"]`) || node;
    const startW = Math.max(1, target.getBoundingClientRect().width / state.scale); // in PDF points
    const onMove = (ev) => {
      const dx = (ev.clientX - start) / state.scale;
      if (a.type === 'image') {
        const nw = clamp(w + dx, 20, p.w - a.x);
        a.w = nw;
        a.h = nw * (h / w);
        target.style.width = pct(a.w, p.w);
        target.style.height = pct(a.h, p.h);
      } else if (a.type === 'mark') {
        a.size = Math.round(clamp(size + dx, 6, Math.min(p.w - a.x, p.h - a.y)));
        target.style.width = pct(a.size, p.w);
        target.style.height = pct(a.size, p.h);
      } else if (a.type === 'text') {
        // Text grows with the box: dragging the corner changes the font size.
        a.size = Math.round(clamp(size * (startW + dx) / startW, 6, 96));
        const box = target.querySelector('.text-box');
        if (box) box.style.fontSize = `calc(var(--scale-factor) * ${a.size}px)`;
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (a.size) state.textSize = a.size; // the next text or mark starts at this size
      renderAnns(p.num);
      updateProps();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
}

/* ----- Notes ----- */

function openNote(a) {
  state.anns.forEach((x) => { if (x.type === 'note' && x !== a) x.open = false; });
  a.open = true;
  renderAllAnns();
}

function buildNotePopup(a, flip) {
  const pop = document.createElement('div');
  pop.className = 'note-popup' + (flip ? ' flip' : '');
  pop.innerHTML = `<textarea rows="4" placeholder="Write your comment…" aria-label="Comment"></textarea>
    <div class="note-actions"><button type="button" class="btn ghost small danger" data-act="delete">Delete</button><button type="button" class="btn primary small" data-act="done">Done</button></div>`;
  const ta = pop.querySelector('textarea');
  ta.value = a.text || '';
  pop.addEventListener('pointerdown', (e) => e.stopPropagation());
  let edited = false;
  ta.addEventListener('input', () => {
    if (!edited && a.text) snapshot(); // first change to an existing note can be undone
    edited = true;
    a.text = ta.value;
    state.dirty = true;
  });
  const close = () => {
    a.text = ta.value.trim();
    a.open = false;
    renderAnns(a.page);
  };
  pop.querySelector('[data-act=done]').addEventListener('click', close);
  pop.querySelector('[data-act=delete]').addEventListener('click', () => deleteAnn(a.id));
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) close();
  });
  requestAnimationFrame(() => ta.focus());
  return pop;
}

/* ----- Text boxes ----- */

function editText(a, t) {
  if (t.isContentEditable) return;
  select(a.id);
  const node = state.pages[a.page - 1].annEl.querySelector(`[data-id="${a.id}"] .text-box`) || t;
  if (a.text) snapshot(); // so the edit can be undone
  node.contentEditable = 'true';
  node.focus();
  node.addEventListener('input', () => { a.text = node.innerText.replace(/\n$/, ''); state.dirty = true; });
  const range = document.createRange();
  range.selectNodeContents(node);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  node.addEventListener('blur', () => {
    a.text = node.innerText.replace(/\n$/, '');
    node.contentEditable = 'false';
    if (!a.text.trim()) { state.anns = state.anns.filter((x) => x !== a); state.selected = null; updateProps(); }
    renderAnns(a.page);
  }, { once: true });
  node.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); node.blur(); }
    e.stopPropagation();
  });
}

/* ----- Ticks, crosses and dates ----- */

/** Calendar button beside a date: picking a day replaces the text (DD/MM/YYYY). */
function dateButtonFor(a, t) {
  let snapped = false;
  const field = { value: a.text, addEventListener() {}, getAttribute: () => 'this date' };
  const btn = makeDateButton(field, DATE_FMT, (v) => {
    if (!snapped) { snapshot(); snapped = true; }
    a.text = v;
    t.textContent = v; // no full redraw: the date wheel on phones is still open
    state.dirty = true;
  });
  btn.classList.add('ann-date-btn');
  // Taps on the button must reach the date picker, not start dragging or editing the text.
  for (const type of ['pointerdown', 'dblclick']) btn.addEventListener(type, (e) => e.stopPropagation());
  return btn;
}

/* ----- Placing a signature ----- */

function placeSignature({ src, width, height }) {
  // Put it in the middle of the page that is most visible right now.
  const c = el.pagesBox;
  const mid = c.scrollTop + c.clientHeight / 2;
  const p = state.pages.find((pg) => pg.el.offsetTop + pg.el.offsetHeight > mid) || state.pages[0];
  const w = Math.min(200, p.w * 0.4);
  const h = w * (height / width);
  const visibleTop = (c.scrollTop - p.el.offsetTop) / state.scale;
  const visibleMid = visibleTop + c.clientHeight / state.scale / 2;
  const y = Math.max(10, Math.min(p.h - h - 10, visibleMid - h / 2));
  setTool('select');
  const a = addAnn({ type: 'image', page: p.num, x: (p.w - w) / 2, y, w, h, src });
  select(a.id);
  toast('Signature added. Drag it into place and use the corner to resize.');
}

/* ===================== Page interactions per tool ===================== */

function pageAt(target) {
  const pageEl = target.closest?.('.ed-page');
  return pageEl ? state.pages[pageEl.dataset.num - 1] : null;
}

function pointIn(p, e) {
  const r = p.el.getBoundingClientRect();
  return { x: (e.clientX - r.left) / state.scale, y: (e.clientY - r.top) / state.scale };
}

let dragBox = null;

function onPagePointerDown(e) {
  if (e.target.closest('[contenteditable="true"], .note-popup')) return;
  // Finish typing before anything else (removing a focused box would lose its text).
  if (document.activeElement?.isContentEditable) document.activeElement.blur();
  const p = pageAt(e.target);
  if (state.tool === 'select') {
    if (!e.target.closest('.ann')) { select(null); closeNotes(); }
    return;
  }
  if (!p || e.button > 0) return;

  if (state.tool === 'note') {
    e.preventDefault();
    const pt = pointIn(p, e);
    closeNotes();
    const a = addAnn({ type: 'note', page: p.num, x: Math.min(pt.x, p.w - 24), y: Math.min(pt.y, p.h - 24), text: '', color: state.noteColor, open: true });
    setTool('select');
    select(a.id);
    renderAnns(p.num);
    whenClickEnds(() => p.annEl.querySelector(`[data-id="${a.id}"] textarea`)?.focus());
  } else if (state.tool === 'text') {
    e.preventDefault();
    const pt = pointIn(p, e);
    const a = addAnn({ type: 'text', page: p.num, x: pt.x, y: Math.max(0, pt.y - state.textSize * 0.6), text: '', size: state.textSize, color: state.textColor });
    setTool('select');
    state.selected = a.id;
    renderAnns(p.num);
    updateProps();
    whenClickEnds(() => {
      const t = p.annEl.querySelector(`[data-id="${a.id}"] .text-box`);
      if (t) editText(a, t);
    }, { now: e.pointerType !== 'mouse' });
  } else if (MARK_TOOLS.includes(state.tool)) {
    // Stays on this tool, so a whole column of Yes/No boxes can be ticked one tap after another.
    e.preventDefault();
    const pt = pointIn(p, e);
    const s = state.textSize;
    addAnn({ type: 'mark', mark: state.tool, page: p.num, x: clamp(pt.x - s / 2, 0, p.w - s), y: clamp(pt.y - s / 2, 0, p.h - s), size: s, color: state.textColor });
  } else if (state.tool === 'date') {
    e.preventDefault();
    const pt = pointIn(p, e);
    const a = addAnn({ type: 'text', date: true, page: p.num, x: pt.x, y: Math.max(0, pt.y - state.textSize * 0.6), text: formatDate(new Date(), DATE_FMT), size: state.textSize, color: state.textColor });
    setTool('select');
    state.selected = a.id;
    renderAnns(p.num);
    updateProps();
    // Laptops: open the calendar straight away. Phones open it when the calendar button is tapped.
    if (e.pointerType === 'mouse') {
      whenClickEnds(() => {
        try { p.annEl.querySelector(`[data-id="${a.id}"] .ann-date-btn input`)?.showPicker?.(); } catch { /* not allowed here */ }
      });
    }
  } else if (state.tool === 'highlight') {
    // Mouse on text → let the browser select text (handled on pointerup).
    // Touch, or mouse on an empty area → drag a highlight box.
    const onText = e.pointerType === 'mouse' && e.target.closest('.textLayer span');
    if (onText) {
      // Stops the selection jumping to the rest of the page when the mouse passes the end of a line.
      p.textLayerEl.classList.add('selecting');
      return;
    }
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    const start = pointIn(p, e);
    const box = document.createElement('div');
    box.className = 'hl-drag';
    box.style.background = state.hlColor;
    p.annEl.append(box);
    dragBox = { p, start, box, end: start };
    const onMove = (ev) => {
      const pt = pointIn(p, ev);
      dragBox.end = { x: Math.max(0, Math.min(p.w, pt.x)), y: Math.max(0, Math.min(p.h, pt.y)) };
      const r = rectFrom(dragBox.start, dragBox.end);
      place(box, p, r.x, r.y, r.w, r.h);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      const r = rectFrom(dragBox.start, dragBox.end);
      box.remove();
      dragBox = null;
      if (r.w * state.scale > 6 && r.h * state.scale > 4) addAnn({ type: 'highlight', page: p.num, rects: [r], color: state.hlColor });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }
}

/**
 * Run `fn` once the current click has completely finished. Focusing a new box straight
 * away doesn't stick, because the browser finishes handling the click afterwards.
 * With { now: true } (finger taps) it runs the moment the finger lifts instead: phones only
 * open the keyboard if the box is focused during the tap itself, not a moment later.
 */
function whenClickEnds(fn, { now = false } = {}) {
  let done = false;
  const run = (ev) => {
    if (done) return;
    done = true;
    if (now && ev?.type === 'pointerup') fn(); else setTimeout(fn, 0);
  };
  window.addEventListener('pointerup', run, { once: true });
  setTimeout(run, 700);
}

/** Remove text boxes that were left empty. */
function pruneEmpty(keepId) {
  const empty = state.anns.filter((a) => a.type === 'text' && !a.text.trim() && a.id !== keepId &&
    !state.pages[a.page - 1].annEl.querySelector(`[data-id="${a.id}"] [contenteditable="true"]`));
  if (!empty.length) return;
  state.anns = state.anns.filter((a) => !empty.includes(a));
  new Set(empty.map((a) => a.page)).forEach((n) => renderAnns(n));
}

function rectFrom(a, b) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

function closeNotes() {
  let changed = false;
  state.anns.forEach((a) => { if (a.open) { a.open = false; changed = true; } });
  if (changed) renderAllAnns();
}

/**
 * While selecting, move the text layer's invisible "end of content" block right next to
 * the line under the mouse, so dragging past the end of a line stops at that line
 * (same technique as Mozilla's own PDF viewer).
 */
let prevRange = null;
function keepSelectionOnLine() {
  const layer = el.pagesBox.querySelector('.textLayer.selecting');
  const sel = window.getSelection();
  if (!layer || !sel.rangeCount) { prevRange = null; return; }
  const range = sel.getRangeAt(0);
  const modifyStart = prevRange && (
    range.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 ||
    range.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0);
  let anchor = modifyStart ? range.startContainer : range.endContainer;
  if (anchor.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
  const end = layer.querySelector('.endOfContent');
  if (end && anchor?.parentElement?.closest('.textLayer') === layer) {
    end.style.width = layer.style.width;
    end.style.height = layer.style.height;
    anchor.parentElement.insertBefore(end, modifyStart ? anchor : anchor.nextSibling);
  }
  prevRange = range.cloneRange();
}

function resetSelecting() {
  el.pagesBox.querySelectorAll('.textLayer.selecting').forEach((t) => {
    t.classList.remove('selecting');
    const end = t.querySelector('.endOfContent');
    if (end) { end.style.width = end.style.height = ''; t.append(end); }
  });
  prevRange = null;
}

/** After selecting text with the Highlight tool, turn the selection into a highlight. */
function onDocPointerUp() {
  if (state.tool !== 'highlight' || dragBox) { resetSelecting(); return; }
  setTimeout(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) { resetSelecting(); return; }
    const range = sel.getRangeAt(0);
    const startPage = pageAt(range.startContainer.parentElement || range.startContainer);
    if (!startPage) { resetSelecting(); return; }
    const byPage = new Map();
    for (const cr of range.getClientRects()) {
      if (cr.width < 1 || cr.height < 1) continue;
      const p = state.pages.find((pg) => {
        const r = pg.el.getBoundingClientRect();
        return cr.top + cr.height / 2 >= r.top && cr.top + cr.height / 2 <= r.bottom;
      });
      if (!p) continue;
      const r = p.el.getBoundingClientRect();
      const rect = { x: (cr.left - r.left) / state.scale, y: (cr.top - r.top) / state.scale, w: cr.width / state.scale, h: cr.height / state.scale };
      if (rect.w > p.w * 0.98 && rect.h > p.h * 0.5) continue; // skip whole-layer rects
      if (!byPage.has(p)) byPage.set(p, []);
      byPage.get(p).push(rect);
    }
    sel.removeAllRanges();
    resetSelecting();
    if (!byPage.size) return;
    snapshot();
    for (const [p, rects] of byPage) {
      const a = { id: nextId++, type: 'highlight', page: p.num, rects: mergeLines(rects), color: state.hlColor };
      state.anns.push(a);
      renderAnns(p.num);
    }
  }, 0);
}

/** Join the many little boxes of a text selection into one box per line. */
function mergeLines(rects) {
  rects.sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const r of rects) {
    const line = lines.find((l) => Math.abs((l.y + l.h / 2) - (r.y + r.h / 2)) < Math.min(l.h, r.h) * 0.5);
    if (line) {
      const x2 = Math.max(line.x + line.w, r.x + r.w), y2 = Math.max(line.y + line.h, r.y + r.h);
      line.x = Math.min(line.x, r.x); line.y = Math.min(line.y, r.y);
      line.w = x2 - line.x; line.h = y2 - line.y;
    } else lines.push({ ...r });
  }
  return lines;
}

/* ===================== Keyboard ===================== */

function onKey(e) {
  if (el.editor.hidden || el.editor.closest('.view').hidden || signature.isOpen()) return;
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); undo(); }
  else if (mod && (e.key === '+' || e.key === '=')) { e.preventDefault(); stepZoom(1); }
  else if (mod && e.key === '-') { e.preventDefault(); stepZoom(-1); }
  else if (typing) return;
  else if ((e.key === 'Delete' || e.key === 'Backspace') && state.selected) { e.preventDefault(); deleteAnn(state.selected); }
  else if (e.key === 'Escape') { closeNotes(); setTool('select'); select(null); }
}

/* ===================== Download ===================== */

async function download() {
  document.activeElement?.blur?.(); // finish any text being typed
  closeNotes();
  busy(true, 'Saving your PDF…');
  try {
    const note = await exportPdf({ bytes: new Uint8Array(await state.file.arrayBuffer()), name: state.name, pages: state.pages, anns: state.anns, lockForm: el.lock.checked });
    if (note === 'notLocked') { state.dirty = false; toast("Downloaded. The form couldn't be locked because of special characters, so it stays fillable.", { ms: 7000 }); return; }
    state.dirty = false;
    toast('Done! Your PDF has been downloaded.');
  } catch (err) {
    console.error(err);
    toast(/password|encrypt/i.test(String(err?.message)) ? 'This PDF is password-protected, so it can\'t be changed.' : 'Sorry, something went wrong while saving.', { error: true, ms: 6000 });
  } finally {
    busy(false);
  }
}
