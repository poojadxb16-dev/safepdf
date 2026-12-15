# SafePDF

**Free, privacy-first PDF tools that run entirely in your browser.**
Created by **Pooja Romley**.

> 🔒 **Your files never leave your device.**

**Try it:** [poojadxb16-dev.github.io/safepdf](https://poojadxb16-dev.github.io/safepdf/)

## What it does

- **View PDFs:** zoom, page thumbnails and page navigation
- **Merge** several PDFs into one, in the order you choose
- **Split & Extract:** split a PDF into several files, or pull out just the pages you need
- **Photos to PDF:** turn JPG, PNG and WebP images into a single PDF
- **Highlight & Comment:** highlight text and add sticky-note comments
- **Add text** anywhere on a page
- **Fill Forms:** fill in the fields of PDF forms, or type, tick (✓), cross (✗) and add dates anywhere on "flat" forms that have no fields
- **Sign:** draw, type or upload your signature
- **Download** the finished PDF from every tool

Drag and drop works everywhere: drop one PDF to view it, several to merge them, or photos to turn them into a PDF.
It works on desktop and mobile, with no sign-up and no cost.

Want something to practise on? Open [`samples/test-form.pdf`](samples/test-form.pdf). It has form fields, text to highlight, a box for typing and a signature line.

### Tool notes

- **Fill Forms:** open a PDF form and its fields appear as blue boxes: text boxes, tick boxes, round option buttons and drop-down lists. Your answers are saved into the PDF's own form, so it can still be edited later in other apps. Tick **Lock answers on download** to make the answers part of the page so they can't be changed. Date fields get a calendar button. (Very old "XFA" forms made with Adobe LiveCycle aren't supported by browsers.)
- **Flat forms (no fillable fields):** many PDFs are just printed forms. SafePDF tells you when a form has no fields and switches to the Text tool so you can click or tap anywhere to type. Also handy:
  - **Tick** and **Cross:** tap a box to put ✓ or ✗ in it. The tool stays on, so you can mark a whole list of Yes/No boxes one tap after another.
  - **Date:** tap where the date goes. It starts as today's date (DD/MM/YYYY); use the calendar button beside it to pick another day.
  - Switch to **Select** to move, resize (drag the round corner handle) or delete anything you added. The **Size** buttons (S, M, L) and colours work for text, dates, ticks and crosses; drag the corner for any other size.
- **Annotate & Sign:** pick a tool, then:
  - **Highlight:** select text with the mouse, or drag a box over any area (works on scanned pages too). On phones, drag over the text.
  - **Note:** click where the comment belongs and type. Notes are saved as real PDF comments, so Adobe Reader, Preview and browsers show them as sticky notes.
  - **Text:** click anywhere and type; change size (S, M, L) and colour in the instruction strip, or drag the corner handle to make the text bigger or smaller.
  - **Sign:** draw with a mouse or finger, type your name in a handwriting style, or upload a photo of your signature (the white background is removed). Drag it into place and resize from the corner.
  - Everything can be moved, recoloured, deleted and undone (Ctrl+Z) before you download. Highlights, text, dates, ticks, crosses and signatures are drawn into the page so they look the same everywhere.
  - Signatures are kept in memory only until you close the tab. A drawn or typed signature is a picture of your signature, not a certificate-based digital signature.
- **Split & Extract:** tap pages to pick them (Shift-click selects a run of pages on desktop), or type ranges such as `1-3, 7, 10-`. Split mode can make one file per page, one file every N pages, or files from custom ranges. Several files download together as one `.zip`.
- **Photos to PDF:** choose the page size (fit to photo, A4 or US Letter), orientation and margin. JPG and PNG photos are added without losing quality. Phone photos are turned the right way up automatically, and you can rotate any photo yourself. HEIC (iPhone) photos aren't supported by browsers yet.

## The privacy promise

SafePDF is a static website. There is **no server-side code**, no database and no account system.

- **No uploads.** Your PDFs are read and edited by your own browser using JavaScript. They are never sent anywhere.
- **No storage.** Nothing is saved. Close the tab and your files are gone from memory.
- **No tracking.** No analytics, no ads, no cookies, no third-party scripts.
- **Works offline.** Once you've opened a PDF, you can disconnect from the internet and keep working.

### How the promise is enforced (not just promised)

- All libraries are bundled in the `vendor/` folder. The page loads nothing from other websites.
- The page sets a strict [Content-Security-Policy](https://developer.mozilla.org/docs/Web/HTTP/CSP) (see the `<meta>` tag in `index.html`):
  - `connect-src blob: data:` — the browser **blocks every network request** a script tries to make (`fetch`, `XMLHttpRequest`, WebSockets, beacons).
  - `form-action 'none'` — forms can't be submitted anywhere.
  - `script-src 'self'` — only SafePDF's own scripts can run.
- "Download" creates the file locally with a `blob:` URL; it never goes through a server.

Anyone can check this: open your browser's developer tools → **Network** tab, use SafePDF, and you'll see no requests carrying your files.

## Publish it on GitHub Pages

There's no build step: it's plain HTML, CSS and JavaScript, so GitHub can host it as it is.

**Option A: in the browser (no tools needed)**

1. Sign in to GitHub and create a new **public** repository called `safepdf` (leave "Add a README" unticked).
2. On the empty repository page, click **uploading an existing file**.
3. Drag in **everything inside this folder**: `index.html`, `icon.svg`, `README.md`, `LICENSE`, `.nojekyll`, `.gitignore` and the `css`, `js`, `vendor` and `samples` folders. Then click **Commit changes**.
   - Files starting with a dot (`.nojekyll`, `.gitignore`) are hidden on some computers. If you can't see them, that's OK: the site still works without them.
4. Go to **Settings → Pages**. Under **Build and deployment**, choose **Deploy from a branch**, pick `main` and `/ (root)`, then **Save**.
5. After a minute or two your site is live at `https://<your-username>.github.io/safepdf/`. Put that link at the top of this README.

**Option B: with Git**

```bash
git init
git add .
git commit -m "SafePDF"
git branch -M main
git remote add origin https://github.com/<your-username>/safepdf.git
git push -u origin main
```

Then turn on Pages as in step 4 above.

To update the site later, upload or push the changed files. GitHub republishes automatically.

## Run it on your computer

Browsers don't allow JavaScript modules from `file://`, so use any small local web server from this folder:

```bash
python -m http.server 8000
```

Then open <http://localhost:8000>.

## Project structure

```
index.html           The whole app (home screen + tool screens)
css/style.css        Styles (responsive, mobile-friendly)
js/app.js            Navigation between screens and drag & drop
js/viewer.js         PDF viewer
js/merge.js          Merge tool
js/split.js          Split & Extract tool
js/photos.js         Photos to PDF tool
js/zip.js            Bundles split files into one .zip download
js/editor.js         Annotate, Fill & Sign editor
js/editor-export.js  Saves highlights, notes, text, signatures and form answers into the PDF
js/form-fields.js    Fillable PDF form fields
js/date-fields.js    Calendar buttons and date formats (DD/MM/YYYY etc.)
js/signature.js      Signature maker (draw / type / upload)
js/util.js           Shared helpers (open, download, messages)
vendor/              Open-source libraries, bundled locally
samples/             A test form to try the tools on
icon.svg             Logo / favicon
```

## Built with

- [pdf.js](https://mozilla.github.io/pdf.js/) (Mozilla, Apache-2.0): displays PDFs
- [pdf-lib](https://pdf-lib.js.org/) (MIT): creates and edits PDFs

Licence files for both are in `vendor/`.

## License

MIT © Pooja Romley. See [LICENSE](LICENSE).
