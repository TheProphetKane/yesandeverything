// print-stage.js - the print-sheet builders: the print page preview's markup,
// and the hidden print stage that printLabel and exportPng read, built on
// demand.
//
// render() stays the only writer of the on-screen preview. It hands this
// module the arguments for a build and the card builder it owns
// (printCardHtml), so the card markup has one source and this module never
// imports render.js back.
//
// Imports arrive through the same versioned dynamic import render.js uses
// (PROJECT_SPEC 3.1): a static import resolves at a bare URL with no ?v= and
// the edge cache can serve it stale after a deploy.
const V = '?v=' + (typeof window !== 'undefined' && window.__APOTHECARY_BUILD
  ? window.__APOTHECARY_BUILD : '0');
const { escapeHtml: esc } = await import('./escape-html.js' + V);
const { pickPlainLayout, inches } = await import('./sheet-layout.js' + V);

// The same guard render.js keeps: under node (the renderer tests) fonts are
// moot, so they read as ready.
let fontsReady = false;
if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => { fontsReady = true; });
} else {
  fontsReady = true;
}

// The pages of a sheet layout as markup, one string per page: a box at the
// paper's size with the cards inside it at their layout rectangles. The print
// stage and the print preview both build from here; the preview adds the
// stock's cut lines and loads the screen-size texture.
function sheetPagesHtml(sheet, { state, fullCtx, tmpl, phys, frontZones, backZones, theme, printCardHtml }, { pageClass, variant, cuts }) {
  const { paper } = sheet;
  return sheet.pages.map(pg => {
    const cutHtml = cuts
      ? pg.slots.map(c => `<div class="print-preview-cut" style="left:${inches(c.x)}; top:${inches(c.y)}; width:${inches(c.w)}; height:${inches(c.h)};"></div>`).join('')
      : '';
    const cards = pg.cells.map(cell => printCardHtml({
      state, fullCtx, designSize: tmpl.designSize, phys, side: cell.side,
      zones: cell.side === 'back' ? backZones : frontZones, theme, rect: cell.rect, variant,
    })).join('');
    return `<div class="${pageClass}" style="width:${paper.cssW}; height:${paper.cssH};">${cutHtml}${cards}</div>`;
  });
}

export function printPreviewHtml(sheet, args) {
  const pages = sheetPagesHtml(sheet, args, { pageClass: 'print-preview-page', variant: 'screen', cuts: !!sheet.stock });
  const figures = pages.map((html, i) => `<figure class="print-preview-figure">
      <figcaption class="print-preview-caption">Page ${i + 1} of ${pages.length}, ${esc(sheet.paper.label)}</figcaption>
      ${html}
    </figure>`).join('');
  return `<div class="print-preview-scroll" role="region" aria-label="Print page at actual size" tabindex="0">${figures}</div>`;
}

// --- Print-stage build on demand ---------------------
// Builds the print-stage's HTML + layout class and runs its fit pass. Kept
// apart from render() so it runs only when flushPrintStage finds the stage out
// of date.
function commitPrintStage({ mounts, state, fullCtx, tmpl, phys, frontZones, backZones, showBack, cardCount, theme, ctx, sheet, printCardHtml }) {
  if (!mounts.printStage) return;
  if (sheet && sheet.mode !== 'plain') {
    // A sheet: one fixed-size page box per printed page, each card placed
    // absolutely at the rectangle the layout gives it.
    mounts.printStage.innerHTML = sheetPagesHtml(sheet, { state, fullCtx, tmpl, phys, frontZones, backZones, theme, printCardHtml },
      { pageClass: 'print-sheet', variant: 'print', cuts: false }).join('');
    mounts.printStage.className = sheet.layoutClass;
  } else {
    const printCards = [
      printCardHtml({ state, fullCtx, designSize: tmpl.designSize, phys, side: 'front',
                      zones: frontZones, theme }),
      ...(showBack ? [printCardHtml({ state, fullCtx, designSize: tmpl.designSize, phys,
                      side: 'back', zones: backZones, theme })] : []),
    ].join('');
    mounts.printStage.innerHTML = printCards;
    mounts.printStage.className = sheet ? sheet.layoutClass : pickPlainLayout(phys, cardCount);
  }
  if (fontsReady) {
    fitPrintStage(mounts, ctx.autofitText);
  } else {
    document.fonts.ready.then(() => {
      fontsReady = true;
      fitPrintStage(mounts, ctx.autofitText);
    });
  }
}

// The arguments of the latest render while the stage is out of date, or null
// once the stage matches it.
let pendingPrintStageArgs = null;

// An unknown template empties the stage, and a stage marked out of date by
// an earlier render would otherwise be rebuilt from that render's state at
// the next print.
export function discardPendingPrintStage() {
  pendingPrintStageArgs = null;
}

export function markPrintStageDirty(args) {
  pendingPrintStageArgs = args;
  warmPrintTexture(args.state, args.ctx);
}

// The stage is now built at print time, and its texture is the full-size
// source that nothing on screen loads. A print dialog opened straight after
// the build could lay out the page before that image arrives, so the source
// is fetched into the browser cache as soon as the texture is chosen. This
// touches no document node. Every other image on the stage is the same file
// the preview already shows.
let warmedTextureUrl = null;
let warmedTextureImg = null;
function warmPrintTexture(state, ctx) {
  if (typeof Image !== 'function') return;
  const slot = (ctx.parchmentTextures || []).find(t => t.id === state.parchmentTexture);
  if (!slot || !slot.file) return;
  const url = `data/textures/${slot.file}`;
  if (url === warmedTextureUrl) return;
  warmedTextureUrl = url;
  warmedTextureImg = new Image();
  warmedTextureImg.src = url;
}

// Builds the print stage from the latest render, when it is out of date, and
// does nothing otherwise. printLabel (src/util/print.js) and exportPng
// (src/util/export-png.js) call this, via main.js's wrapping, before they
// act, as do Ctrl/Cmd+P and the beforeprint event, so the stage they read is
// always the one matching the current state.
export function flushPrintStage() {
  if (pendingPrintStageArgs) {
    const args = pendingPrintStageArgs;
    pendingPrintStageArgs = null;
    commitPrintStage(args);
  }
}

// Fits a list of autofit nodes. A sheet holds up to a hundred copies of the
// same front and back, and fitting each one from scratch made every
// keystroke with the print preview open take over a second. Card interiors
// whose markup is the same before the fit come to the same fit, so only the
// first of each is fitted and the others take its fitted markup, its class
// and its fit flag. A node inside a card in the list is fitted by that card.
export function fitNodes(nodes, fit) {
  const list = Array.from(nodes || []);
  const isCard = el => !!(el && el.dataset && el.dataset.autofit === 'card');
  const cards = new Set(list.filter(isCard));
  // Read before any copy replaces a card's children.
  const loose = list.filter(el => {
    if (cards.has(el)) return false;
    const host = el && typeof el.closest === 'function' ? el.closest('[data-autofit="card"]') : null;
    return !(host && cards.has(host));
  });
  const fitted = new Map();
  for (const el of cards) {
    const key = el.className + '\n' + el.innerHTML;
    const done = fitted.get(key);
    if (!done) {
      fit(el);
      fitted.set(key, el);
      continue;
    }
    el.className = done.className;
    el.innerHTML = done.innerHTML;
    if (done.dataset.fit != null) el.dataset.fit = done.dataset.fit;
    else delete el.dataset.fit;
  }
  loose.forEach(el => fit(el));
}

// v1.1.1 print fidelity: fit the print-stage's own autofit nodes directly.
// The stage is display:none on screen, where scrollWidth reads 0, so it is
// made measurable offscreen for the fit pass and restored after - the same
// trick exportPng uses to rasterize it. Fitting in place (rather than
// mirroring the preview's fitted size, the v1.0.4 approach) keeps the printed
// name fitted even when its preview section is collapsed and needs no
// node-pairing between the two trees.
function fitPrintStage(mounts, autofitFn) {
  const stage = mounts.printStage;
  if (!stage) return;
  const fits = stage.querySelectorAll('[data-autofit]');
  if (!fits.length) return;
  const prev = stage.getAttribute('style') || '';
  stage.style.cssText = `${prev};display:flex !important;position:fixed !important;left:-10000px !important;top:0 !important;z-index:-1;`;
  try {
    fitNodes(fits, autofitFn);
  } finally {
    if (prev) stage.setAttribute('style', prev);
    else stage.removeAttribute('style');
  }
}
