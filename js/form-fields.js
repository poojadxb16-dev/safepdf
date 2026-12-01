// SafePDF — fillable PDF forms.
// pdf.js tells us where each form field sits; we place real inputs on top of the page,
// and on download pdf-lib writes the answers into the PDF's own form fields.
import {
  PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList, PDFName, PDFBool,
} from '../vendor/pdf-lib.esm.min.js';
import { dateFormatFor, makeDateButton } from './date-fields.js';

// name → { kind: 'text'|'checkbox'|'radio'|'choice', value, changed, els: [] }
const fields = new Map();
let onChange = () => {};

export function reset(cb) {
  fields.clear();
  onChange = cb || (() => {});
}

export const count = () => fields.size;
export const hasChanges = () => [...fields.values()].some((f) => f.changed);

const pct = (v, total) => `${(v / total) * 100}%`;

/** Build the inputs for one page. `p` is the editor's page record (pdfPage, vp, w, h, formEl). */
export async function buildLayer(p) {
  const annots = await p.pdfPage.getAnnotations({ intent: 'display' });
  const widgets = annots.filter((a) => a.subtype === 'Widget' && a.fieldName && !a.hidden &&
    ['Tx', 'Btn', 'Ch'].includes(a.fieldType) && !a.pushButton);
  for (const w of widgets) {
    const [x1, y1, x2, y2] = p.vp.convertToViewportRectangle(w.rect);
    const box = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
    const el = makeInput(w, box);
    if (!el) continue;
    el.classList.add('form-field');
    el.style.left = pct(box.x, p.w);
    el.style.top = pct(box.y, p.h);
    el.style.width = pct(box.w, p.w);
    el.style.height = pct(box.h, p.h);
    if (w.alternativeText) el.title = w.alternativeText;
    p.formEl.append(el);

    // Date fields get a calendar button (typing still works).
    const fmt = await dateFormatFor(w, p);
    if (fmt) {
      el.classList.add('has-date');
      el.placeholder = fmt.toUpperCase();
      const btn = makeDateButton(el, fmt, (v) => setValue(w.fieldName, v, el));
      btn.style.left = pct(box.x + box.w, p.w);
      btn.style.top = pct(box.y + box.h / 2, p.h);
      p.formEl.append(btn);
    }
  }
}

function register(name, kind, initial) {
  if (!fields.has(name)) fields.set(name, { kind, value: initial, changed: false, els: [] });
  return fields.get(name);
}

function setValue(name, value, source) {
  const f = fields.get(name);
  f.value = value;
  f.changed = true;
  // Fields with the same name share one value (e.g. a name repeated on every page).
  for (const el of f.els) if (el !== source) el._sync(value);
  onChange();
}

function fontSizeFor(w, box) {
  const size = w.defaultAppearanceData?.fontSize;
  if (size) return size;
  return Math.max(6, Math.min(12, box.h * 0.62)); // "auto" size: fit the box height
}

function makeInput(w, box) {
  const name = w.fieldName;
  const readOnly = !!w.readOnly;

  // ----- Text -----
  if (w.fieldType === 'Tx') {
    const f = register(name, 'text', w.fieldValue ?? '');
    const el = document.createElement(w.multiLine ? 'textarea' : 'input');
    if (!w.multiLine) el.type = w.password ? 'password' : 'text';
    if (w.maxLen) el.maxLength = w.maxLen;
    el.value = f.value;
    el.disabled = readOnly;
    el.setAttribute('aria-label', w.alternativeText || name);
    el.style.fontSize = `calc(var(--scale-factor) * ${fontSizeFor(w, box)}px)`;
    if (w.textAlignment === 1) el.style.textAlign = 'center';
    if (w.textAlignment === 2) el.style.textAlign = 'right';
    if (w.comb && w.maxLen) {
      el.classList.add('comb');
      el.style.letterSpacing = `calc(var(--scale-factor) * ${Math.max(0, box.w / w.maxLen - fontSizeFor(w, box) * 0.6)}px)`;
    }
    el.addEventListener('input', () => setValue(name, el.value, el));
    el._sync = (v) => { el.value = v; };
    f.els.push(el);
    return el;
  }

  // ----- Checkbox -----
  if (w.fieldType === 'Btn' && w.checkBox) {
    const on = w.fieldValue && w.fieldValue !== 'Off' && w.fieldValue === (w.exportValue ?? w.fieldValue);
    const f = register(name, 'checkbox', !!on);
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'ff-check';
    el.setAttribute('role', 'checkbox');
    el.setAttribute('aria-label', w.alternativeText || name);
    el.disabled = readOnly;
    const show = (v) => { el.setAttribute('aria-checked', String(!!v)); el.classList.toggle('on', !!v); };
    show(f.value);
    el.addEventListener('click', () => { const v = !fields.get(name).value; show(v); setValue(name, v, el); });
    el._sync = show;
    f.els.push(el);
    return el;
  }

  // ----- Radio buttons -----
  if (w.fieldType === 'Btn' && w.radioButton) {
    const f = register(name, 'radio', w.fieldValue && w.fieldValue !== 'Off' ? w.fieldValue : null);
    (f.widgetValues ||= []).push(w.buttonValue); // in document order, to match pdf-lib's option list
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'ff-radio';
    el.setAttribute('role', 'radio');
    el.setAttribute('aria-label', `${w.alternativeText || name}: ${w.buttonValue}`);
    el.disabled = readOnly;
    const show = (v) => { const on = v === w.buttonValue; el.setAttribute('aria-checked', String(on)); el.classList.toggle('on', on); };
    show(f.value);
    el.addEventListener('click', () => { show(w.buttonValue); setValue(name, w.buttonValue, el); });
    el._sync = show;
    f.els.push(el);
    return el;
  }

  // ----- Dropdown / list -----
  if (w.fieldType === 'Ch') {
    const initial = Array.isArray(w.fieldValue) ? w.fieldValue : (w.fieldValue ? [w.fieldValue] : []);
    const f = register(name, 'choice', w.multiSelect ? initial : (initial[0] ?? ''));
    const el = document.createElement('select');
    el.disabled = readOnly;
    el.setAttribute('aria-label', w.alternativeText || name);
    if (!w.combo) el.size = Math.max(2, Math.min(w.options.length, 6));
    if (w.multiSelect) el.multiple = true;
    if (w.combo && !initial.length) el.append(new Option('', ''));
    for (const o of w.options) el.append(new Option(o.displayValue, o.exportValue));
    el.style.fontSize = `calc(var(--scale-factor) * ${fontSizeFor(w, box)}px)`;
    const show = (v) => { for (const o of el.options) o.selected = Array.isArray(v) ? v.includes(o.value) : o.value === v; };
    show(f.value);
    el.addEventListener('change', () => {
      const v = el.multiple ? [...el.selectedOptions].map((o) => o.value) : el.value;
      setValue(name, v, el);
    });
    el._sync = show;
    f.els.push(el);
    return el;
  }
  return null;
}

/** Write the answers into the PDF's form. Returns a note if something couldn't be done. */
export function applyToPdf(pdf, { flatten = false } = {}) {
  if (!fields.size) return null;
  let form;
  try { form = pdf.getForm(); } catch { return null; }
  try { form.deleteXFA?.(); } catch { /* not an XFA form */ }

  for (const [name, f] of fields) {
    if (!f.changed && !flatten) continue;
    let field;
    try { field = form.getField(name); } catch { continue; }
    try {
      if (field instanceof PDFTextField) field.setText(f.value ? String(f.value) : undefined);
      else if (field instanceof PDFCheckBox) (f.value ? field.check() : field.uncheck());
      else if (field instanceof PDFRadioGroup) {
        if (!f.value) field.clear();
        else {
          // pdf.js reports the button's internal state name (often "0", "1"…); pdf-lib wants the option label.
          const opts = field.getOptions();
          let v = f.value;
          if (!opts.includes(v)) {
            const i = (f.widgetValues || []).indexOf(v);
            if (i >= 0 && opts[i] !== undefined) v = opts[i];
            else if (/^\d+$/.test(v) && opts[+v] !== undefined) v = opts[+v];
          }
          field.select(v);
        }
      }
      else if (field instanceof PDFDropdown) {
        const v = Array.isArray(f.value) ? f.value : [f.value].filter(Boolean);
        if (v.length) field.select(v); else field.clear();
      } else if (field instanceof PDFOptionList) {
        const v = Array.isArray(f.value) ? f.value : [f.value].filter(Boolean);
        if (v.length) field.select(v); else field.clear();
      }
    } catch (err) {
      console.warn('Could not set field', name, err);
    }
  }

  if (flatten) {
    try {
      form.flatten();
      return null;
    } catch (err) {
      console.warn('Flatten failed', err);
      // Usually caused by characters the standard PDF font can't draw. Keep the form fillable instead.
      form.acroForm.dict.set(PDFName.of('NeedAppearances'), PDFBool.True);
      return 'notLocked';
    }
  }
  return null;
}

/** If drawing field appearances fails (e.g. Chinese text), ask PDF apps to draw them instead. */
export function needAppearances(pdf) {
  try { pdf.getForm().acroForm.dict.set(PDFName.of('NeedAppearances'), PDFBool.True); } catch { /* no form */ }
}
