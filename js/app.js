// SafePDF — app shell: simple hash router + global drag & drop.
import { $, isPdf, toast, makeDropTarget, keepInMemory } from './util.js';
import * as viewer from './viewer.js';
import * as merge from './merge.js';
import * as split from './split.js';
import * as photos from './photos.js';
import * as editor from './editor.js';

const views = [...document.querySelectorAll('.view')];

// iPhones and iPads zoom the whole page in when you tap into a box with small text, and PDF
// text is small on a phone screen, so you lose sight of what you're typing. "maximum-scale=1"
// stops that auto-zoom; iPhones still allow pinch-zoom, so nothing else changes. Only on
// Apple devices: Android doesn't auto-zoom, and there this setting would block pinch-zoom.
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (IS_IOS) {
  const vp = document.querySelector('meta[name="viewport"]');
  if (vp && !/maximum-scale/.test(vp.content)) vp.content += ', maximum-scale=1';
}

function route() {
  const [path, query = ''] = (location.hash.replace(/^#\/?/, '') || 'home').split('?');
  const name = path || 'home';
  const params = new URLSearchParams(query);
  const known = views.some((v) => v.dataset.view === name);
  const active = known ? name : 'home';
  for (const v of views) v.hidden = v.dataset.view !== active;
  document.body.classList.toggle('viewer-open',
    (active === 'view' && viewer.hasDocument()) || (active === 'edit' && editor.hasDocument()));
  if (active !== 'view' && active !== 'edit') {
    window.scrollTo(0, 0);
    document.title = 'SafePDF – free, private PDF tools';
  }
  if (active === 'view') viewer.onShow();
  if (active === 'edit') editor.onShow(params.get('tool'));
}
window.addEventListener('hashchange', route);

function go(name) {
  if (location.hash !== `#/${name}`) location.hash = `#/${name}`;
  else route();
}

/** Decide what to do with files dropped or picked on the home screen. */
async function handleFiles(picked) {
  // Copy the files into memory straight away. Some phone browsers stop letting the page read
  // a picked file a little later, and here the file is only used after the pop-up is answered.
  let files;
  try {
    files = await keepInMemory(picked);
  } catch (err) {
    console.error(err);
    toast("Sorry, that file couldn't be read. Please try choosing it again.", { error: true, ms: 6000 });
    return;
  }
  const pdfs = files.filter(isPdf);
  const images = files.filter(photos.isImage);
  if (!pdfs.length && images.length) {
    go('photos');
    photos.addFiles(images);
    return;
  }
  if (!pdfs.length) {
    toast('Please choose a PDF file or photos.', { error: true });
    return;
  }
  if (pdfs.length === 1) {
    askWhatToDo(pdfs[0]);
  } else {
    go('merge');
    merge.addFiles(pdfs);
  }
}

/* "What would you like to do with this PDF?" — shown after one PDF is uploaded on the home screen. */
const chooser = $('#choose-dialog');
let chosenFile = null;

function askWhatToDo(file) {
  chosenFile = file;
  $('#choose-file').textContent = file.name;
  chooser.showModal();
}

chooser.addEventListener('click', (e) => {
  if (e.target === chooser) { chooser.close(); return; } // tap outside closes it
  const btn = e.target.closest('[data-go]');
  if (!btn || !chosenFile) return;
  const file = chosenFile;
  chosenFile = null;
  chooser.close();
  const action = btn.dataset.go;
  if (action === 'view') { go('view'); viewer.openFile(file); }
  else if (action === 'split') { go('split'); split.openFile(file); }
  else if (action === 'merge') { go('merge'); merge.addFiles([file]); }
  else { go('edit'); editor.openFile(file, { tool: action }); } // fill, sign, highlight
});
chooser.addEventListener('close', () => { chosenFile = null; });
chooser.querySelector('[data-close]').addEventListener('click', () => chooser.close());

// Safety net: SafePDF never submits forms. Some phone browsers turn a "submit" into a full page
// reload, which would throw away the file the person just picked.
document.addEventListener('submit', (e) => e.preventDefault(), true);

// Home dropzone + file picker
const homeInput = $('#home-file');
homeInput.addEventListener('change', () => { handleFiles([...homeInput.files]); });
makeDropTarget($('#home-drop'), handleFiles);

// Reset a file picker just before it opens (not right after a pick), so picking the same file
// twice still works without making the just-picked file unreadable on some phones.
document.addEventListener('click', (e) => {
  if (e.target instanceof HTMLInputElement && e.target.type === 'file') e.target.value = '';
}, true);

// Whole-window drag & drop: shows an overlay, routes files based on the current screen.
const overlay = $('#drop-overlay');
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  dragDepth++;
  overlay.hidden = false;
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) overlay.hidden = true;
});
window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
window.addEventListener('drop', (e) => {
  dragDepth = 0;
  overlay.hidden = true;
  if (e.defaultPrevented) return; // a specific drop zone already handled it
  e.preventDefault();
  const files = [...(e.dataTransfer?.files || [])];
  if (!files.length) return;
  const current = views.find((v) => !v.hidden)?.dataset.view;
  const pdf = files.find(isPdf);
  if (current === 'merge') merge.addFiles(files);
  else if (current === 'photos') photos.addFiles(files);
  else if (current === 'view' || current === 'split' || current === 'edit') {
    if (!pdf) toast('Please choose a PDF file.', { error: true });
    else ({ view: viewer, split, edit: editor })[current].openFile(pdf);
  } else handleFiles(files);
});

viewer.init({ onOpened: () => document.body.classList.add('viewer-open') });
merge.init();
split.init();
photos.init();
editor.init();
route();
