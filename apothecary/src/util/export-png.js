// export-png.js - render the print-stage to a PNG via html2canvas.
//
// html2canvas is lazy-loaded from cdnjs on the first export click (it's ~194KB
// that most sessions never need) and attaches to window.html2canvas. The SRI
// hash pins the exact 1.4.1 build (verified against the cdnjs API). The
// print-stage goes briefly visible offscreen so html2canvas can measure and
// rasterize it, then the inline style is restored.
//
// The catch, and the reason PRINT_STAGE_RULES below exists: everything that
// gives the print-stage its layout lives inside @media print in
// styles/label.css, and an offscreen rasterize is not print media, so none of
// it applies. Before the fix this stage went out as a bare display:flex in an
// 8.5in box: no gap, no flex-direction, no alignment. A back-enabled large or
// extra-large label routes to layout-stacked (sheet-layout.js pickPlainLayout), so
// its two cards laid out in a ROW instead of a column, and default flex-shrink
// squeezed them until .label-card's overflow:hidden clipped the artwork. The
// exported image did not match the page that came out of the printer.
//
// So the print rules get restated here and applied by hand. Keep this block in
// step with the @media print section of styles/label.css; that stylesheet is
// still the source, this is the copy the rasterizer can see.

const H2C_URL = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
const H2C_SRI = 'sha512-BNaRQnYJYiPSqHHDb58B0yaPfCu+Wgds8Gp/gU33kqBtgNS4tSPHuGibyoeqMV/TJlSKda6FXzoEyYGjTe+vXA==';

// A script tag that never fires onload or
// onerror (a stalled connection, a captive portal) left the promise pending
// for ever, so the export button did nothing and said nothing. The timer
// turns that into the same failure the error path already reports.
export const H2C_LOAD_TIMEOUT_MS = 20000;

const LOAD_TIMED_OUT = 'html2canvas load timed out';
const LOAD_FAILED = 'html2canvas failed to load';
const LOAD_NOT_RENDERER = 'html2canvas loaded but did not start';

// The renderer download used to fail with one generic alert whatever went
// wrong. Each way it can fail now gets its own sentence naming the file and
// the host it comes from.
export function explainLoaderFailure(err) {
  const msg = String((err && err.message) || err || '');
  const host = new URL(H2C_URL).host;
  if (msg === LOAD_TIMED_OUT) {
    return `PNG export could not fetch its renderer (html2canvas) from ${host} within ${H2C_LOAD_TIMEOUT_MS / 1000} seconds. Check the connection and try again, or use Print and save as PDF.`;
  }
  if (msg === LOAD_NOT_RENDERER) {
    return `PNG export fetched its renderer (html2canvas) from ${host}, but the file did not start, so something on the network replaced it. Try again on another connection, or use Print and save as PDF.`;
  }
  return `PNG export could not download its renderer (html2canvas) from ${host}. The connection may be down, or a blocker or firewall may have stopped it. Try again, or use Print and save as PDF.`;
}

let h2cLoading = null;
export function loadHtml2Canvas() {
  if (window.html2canvas) return Promise.resolve();
  if (h2cLoading) return h2cLoading;
  h2cLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = H2C_URL;
    s.integrity = H2C_SRI;
    s.crossOrigin = 'anonymous';
    const giveUp = (why) => {
      // Clear the memo so a later click retries after a transient failure.
      clearTimeout(timer);
      h2cLoading = null;
      s.remove();
      reject(new Error(why));
    };
    const timer = setTimeout(() => giveUp(LOAD_TIMED_OUT), H2C_LOAD_TIMEOUT_MS);
    s.onload = () => {
      clearTimeout(timer);
      // A file that loads but does not define html2canvas (a proxy's error
      // page, a captive portal) used to pass here and fail later as a
      // TypeError with no useful wording.
      if (typeof window.html2canvas !== 'function') { giveUp(LOAD_NOT_RENDERER); return; }
      resolve();
    };
    s.onerror = () => giveUp(LOAD_FAILED);
    document.head.appendChild(s);
  });
  return h2cLoading;
}

// Per-layout box, lifted from the five #print-stage.layout-* rules in
// styles/label.css. layout-separate drops the page padding and the gap because
// each card carries its own 0.25in margin instead. layout-sheet drops them
// because each .print-sheet page places its own cards, so an exported sheet
// comes out as its pages one above the other.
// Exported so test-export-print-parity.mjs can assert this stays in step
// with the @media print rules in styles/label.css without duplicating the
// values a third time.
export const LAYOUT_RULES = {
  'layout-single':       { flexDirection: 'row',    padding: '0.25in', gap: '0.15in' },
  'layout-side-by-side': { flexDirection: 'row',    padding: '0.25in', gap: '0.15in' },
  'layout-stacked':      { flexDirection: 'column', padding: '0.25in', gap: '0.15in' },
  'layout-separate':     { flexDirection: 'column', padding: '0',      gap: '0' },
  'layout-sheet':        { flexDirection: 'column', padding: '0',      gap: '0' },
};

const LAYOUT_CLASSES = Object.keys(LAYOUT_RULES);

function stageLayoutClass(stage) {
  return LAYOUT_CLASSES.find(c => stage.classList.contains(c)) || 'layout-single';
}

// The descendant half of the @media print block. print-color-adjust is in
// there for parity with the stylesheet; html2canvas paints backgrounds either
// way, so it costs nothing and keeps the two blocks readable side by side.
// Exported for test-export-print-parity.mjs, which holds the card rules here
// to the @media print block the same way it holds LAYOUT_RULES.
export const PRINT_STAGE_RULES = `
  #print-stage .label-card {
    transform: none !important;
    border-radius: 0 !important;
    overflow: hidden;
    flex-shrink: 0;
  }
  #print-stage.layout-separate .label-card {
    margin: 0.25in;
  }
  #print-stage * {
    print-color-adjust: exact;
    -webkit-print-color-adjust: exact;
  }
`;

// The one line a person sees when an export fails. It used to be
// "See console for details", which told nobody without a developer console
// what went wrong or what to try. The full error still goes to the console.
// The common causes get their own wording; anything else names the browser's
// own message, cut short, and points at the console for the rest.
export const EXPORT_REASON_MAX = 120;

export function explainExportFailure(err) {
  const name = (err && err.name) || '';
  const raw = String((err && err.message) || err || '').replace(/\s+/g, ' ').trim();
  if (name === 'SecurityError' || /tainted|cross-origin/i.test(raw)) {
    return 'PNG export failed because the browser blocked reading the label image, which happens when the page is opened as a local file. Open the app from its web address and try again.';
  }
  if (name === 'RangeError' || /too large|out of memory|canvas size/i.test(raw)) {
    return 'PNG export failed because the label image was too large for this browser to draw. Try a smaller label size, or use Print and save as PDF.';
  }
  const reason = raw.length > EXPORT_REASON_MAX
    ? raw.slice(0, EXPORT_REASON_MAX - 3).trimEnd() + '...'
    : (raw || 'an unknown error');
  return 'PNG export failed: ' + reason + '. Reload the page and try again; the full error is in the browser console.';
}

export async function exportPng(filename = 'apothecary-label.png') {
  if (typeof window === 'undefined') return;
  try {
    await loadHtml2Canvas();
  } catch (err) {
    console.error('PNG export renderer failed to load:', err);
    alert(explainLoaderFailure(err));
    return;
  }
  const stage = document.getElementById('print-stage');
  if (!stage) {
    alert('PNG export failed because the page has no print area to draw from. Reload the page and try again.');
    return;
  }

  // Snapshot inline style for restore afterwards.
  const prev = stage.getAttribute('style') || '';

  const layout = LAYOUT_RULES[stageLayoutClass(stage)] || LAYOUT_RULES['layout-single'];

  // Stage visible but offscreen, carrying the @media print box and whichever
  // flex-direction pickPlainLayout's class calls for.
  //
  // height is the one deliberate departure from the stylesheet, which pins
  // 11in. A PNG is a single image, so layout-separate (one card per printed
  // page) has nowhere to put page two; 11in would crop everything past the
  // first page out of the file. height:auto keeps the whole render in frame
  // and the horizontal box, which is what was actually broken, still matches.
  stage.style.cssText = `${prev};
    display: flex !important;
    position: fixed !important;
    left: -10000px !important;
    top: 0 !important;
    width: 8.5in;
    height: auto;
    padding: ${layout.padding};
    gap: ${layout.gap};
    flex-direction: ${layout.flexDirection};
    align-items: flex-start;
    justify-content: flex-start;
    background: white;
    z-index: -1;
  `;

  // The card rules are descendant selectors, so an inline style on the stage
  // cannot reach them. A temporary stylesheet can, and comes out again in the
  // finally below.
  const sheet = document.createElement('style');
  sheet.textContent = PRINT_STAGE_RULES;
  document.head.appendChild(sheet);

  try {
    const canvas = await window.html2canvas(stage, {
      backgroundColor: '#ffffff',
      scale: 2,
      useCORS: true,
      logging: false,
    });
    const link = document.createElement('a');
    link.download = filename.replace(/[^a-zA-Z0-9._-]/g, '_').toLowerCase();
    if (!link.download.endsWith('.png')) link.download += '.png';
    const href = canvas.toDataURL('image/png');
    // A canvas past the browser's size limit returns an empty data URL rather
    // than throwing, which used to download an empty file without a word.
    if (!href || href === 'data:,') throw new RangeError('canvas too large to encode');
    link.href = href;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } catch (err) {
    console.error('PNG export failed:', err);
    alert(explainExportFailure(err));
  } finally {
    sheet.remove();
    stage.setAttribute('style', prev);
  }
}
