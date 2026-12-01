// SafePDF — date picker for date fields in PDF forms.
// • Real date fields (marked as dates by the form's author, like in Adobe Acrobat) use the form's own format.
// • Text boxes whose name suggests a date ("Date", "DOB", "Date of birth"…) get the button too,
//   using a format printed next to the box (e.g. "DD/MM/YYYY") or the person's usual date order.
// Typing still works everywhere; the calendar button is just a shortcut.

// Acrobat's built-in numbered date formats, used by AFDate_Format(n).
const ACROBAT_FORMATS = ['m/d', 'm/d/yy', 'mm/dd/yy', 'mm/yy', 'd-mmm', 'd-mmm-yy', 'dd-mmm-yy', 'yy-mm-dd',
  'mmm-yy', 'mmmm-yy', 'mmm d, yyyy', 'mmmm d, yyyy', 'm/d/yy', 'm/d/yy'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The date format this field wants, or null if it isn't a date field. */
export async function dateFormatFor(w, p) {
  if (w.fieldType !== 'Tx' || w.multiLine || w.password || w.readOnly) return null;

  // 1. Real date field: the form's own format script.
  const scripts = [...(w.actions?.Format || []), ...(w.actions?.Keystroke || [])].join(' ');
  let m = scripts.match(/AFDate_(?:Format|Keystroke)Ex\s*\(\s*["']([^"']+)["']/);
  if (m) return clean(m[1], w);
  m = scripts.match(/AFDate_(?:Format|Keystroke)\s*\(\s*(\d+)/);
  if (m && ACROBAT_FORMATS[+m[1]]) return clean(ACROBAT_FORMATS[+m[1]], w);

  // 2. Likely date field, judged by its name or tooltip.
  const words = `${w.fieldName} ${w.alternativeText || ''}`
    .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_.\-[\]\d]+/g, ' ').toLowerCase();
  if (!/\b(date|dated|dob|d o b|birthday|birthdate)\b/.test(words)) return null;
  return clean((await formatPrintedNear(w, p)) || localFormat(), w);
}

/** Drop any time part, and give up if the date wouldn't fit the field's character limit. */
function clean(fmt, w) {
  const f = fmt.replace(/\s*[hH]{1,2}:.*$/, '').trim().toLowerCase();
  if (!/d/.test(f) && !/m/.test(f)) return null;
  if (w.maxLen && formatDate(new Date(2000, 11, 31), f).length > w.maxLen) return null;
  return f;
}

/** Look for a hint like "(DD/MM/YYYY)" printed on the page next to or just above the box. */
async function formatPrintedNear(w, p) {
  p._text ??= await p.pdfPage.getTextContent().catch(() => ({ items: [] }));
  const [x1, y1, x2, y2] = w.rect;
  const re = /\b(d{1,2}|m{1,2}|y{2,4})\s*([/.\-])\s*(d{1,2}|m{1,2})\s*\2\s*(y{2,4}|d{1,2})\b/i;
  for (const item of p._text.items) {
    if (!item.str) continue;
    const [x, y] = [item.transform[4], item.transform[5]];
    const sameLine = y >= y1 - 8 && y <= y2 + 8;
    const justAbove = y > y2 && y <= y2 + 24;
    if (!(sameLine || justAbove) || x < x1 - 260 || x > x2 + 260) continue;
    const m = item.str.match(re);
    if (m) return m[0].replace(/\s+/g, '');
  }
  return null;
}

/** The person's usual date order, e.g. dd/mm/yyyy in the UK and India, mm/dd/yyyy in the US. */
function localFormat() {
  try {
    const parts = new Intl.DateTimeFormat(undefined, { day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(new Date(2001, 10, 22));
    const map = { day: 'dd', month: 'mm', year: 'yyyy' };
    const order = parts.filter((x) => map[x.type]).map((x) => map[x.type]);
    const sep = parts.find((x) => x.type === 'literal')?.value.trim() || '/';
    if (order.length === 3) return order.join(sep);
  } catch { /* fall through */ }
  return 'dd/mm/yyyy';
}

const pad = (n) => String(n).padStart(2, '0');

export function formatDate(date, fmt) {
  const d = date.getDate(), mo = date.getMonth(), y = date.getFullYear();
  return fmt.replace(/yyyy|yy|mmmm|mmm|mm|m|dd|d/g, (t) => ({
    yyyy: String(y), yy: String(y).slice(-2), mmmm: MONTHS[mo], mmm: MONTHS[mo].slice(0, 3),
    mm: pad(mo + 1), m: String(mo + 1), dd: pad(d), d: String(d),
  })[t]);
}

/** Best-effort: read a typed date back (numbers only) so the picker opens on it. */
function parseDate(text, fmt) {
  const order = fmt.match(/yyyy|yy|mm|m|dd|d/g) || [];
  const nums = String(text).match(/\d+/g) || [];
  if (/mmm/.test(fmt) || nums.length !== order.length || order.length < 3) return null;
  let d, mo, y;
  order.forEach((t, i) => {
    const n = +nums[i];
    if (t[0] === 'd') d = n; else if (t[0] === 'm') mo = n - 1; else y = t === 'yy' ? 2000 + n - (n > 50 ? 100 : 0) : n;
  });
  const date = new Date(y, mo, d);
  return date.getDate() === d && date.getMonth() === mo ? date : null;
}

const CAL_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 2h2v2h6V2h2v2h3a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3V2Zm12 8H5v9h14v-9ZM7 12h3v3H7v-3Z"/></svg>';

/**
 * Add a calendar button at the right end of a text field. Picking a date types it into
 * the field in the right format; typing by hand still works.
 */
export function makeDateButton(input, fmt, onPick) {
  const btn = document.createElement('span');
  btn.className = 'ff-date-btn';
  btn.title = `Pick a date (${fmt.toUpperCase()})`;
  btn.innerHTML = CAL_ICON;
  const picker = document.createElement('input');
  picker.type = 'date';
  picker.setAttribute('aria-label', `Pick a date for ${input.getAttribute('aria-label') || 'this field'}`);
  btn.append(picker);

  // Keep the picker in step with whatever is typed, so it opens on that date.
  // (Done ahead of time: changing it at the moment of the tap upsets iPhone browsers.)
  const sync = () => {
    const current = parseDate(input.value, fmt);
    picker.value = current ? `${current.getFullYear()}-${pad(current.getMonth() + 1)}-${pad(current.getDate())}` : '';
  };
  sync();
  input.addEventListener('input', sync);

  // Phones open their date wheels by themselves when the (invisible) date box is tapped.
  // Laptop browsers need to be asked; asking on a phone too can crash the iPhone browser.
  if (!matchMedia('(pointer: coarse)').matches) {
    picker.addEventListener('click', (e) => {
      try { picker.showPicker?.(); e.preventDefault(); } catch { /* the browser opens it itself */ }
    });
  }
  picker.addEventListener('change', () => {
    if (!picker.value) return;
    const [y, m, d] = picker.value.split('-').map(Number);
    input.value = formatDate(new Date(y, m - 1, d), fmt);
    onPick(input.value);
  });
  return btn;
}
