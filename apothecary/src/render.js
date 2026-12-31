// render.js - schema-driven label renderer with front, optional back, a
// separate print-stage tree, and v0.9 state-driven layout.
//
// v0.9 architecture: zones are owned by state.layout (per-side), not by
// template descriptors. Templates only provide initial seeds. Each item is a
// primitive renderer; composites (e.g. the old back-bottom-row) are gone.
// Items not placed in any zone live in state.layout.hidden and render nowhere.
//
// Zone layoutMode controls inner arrangement:
//   stack       - vertical column (default for back)
//   row         - horizontal row,    items share width evenly
//   columns-2   - 2-column grid
//   columns-3   - 3-column grid
//
// Zone width (front zones only) is one of 25/33/50/66/75/100; ignored on back.

// v1.1.6: autofitText and resolveSize travel through ctx, not static imports.
// main.js owns the versioned dynamic-import graph (v0.8.0 cache-bust contract);
// a static import here would fetch an un-versioned URL Cloudflare's edge cache
// could serve stale after a deploy, and would double-instantiate the module
// against main.js's own versioned copy (label-templates.js was affected both
// ways at once). See ctx.autofitText / ctx.resolveSize, forwarded from main.js.

// The HTML-escaper lives in one place now;
// eight byte-identical copies of it used to be spread across this file,
// editor.js and saved-labels-ui.js. It arrives through a versioned dynamic
// import, not a static one, for the same reason autofitText and resolveSize
// travel through ctx: a static import resolves at a bare URL with no ?v= and
// the edge cache can serve it stale after a deploy (PROJECT_SPEC 3.1).
const ESC_V = '?v=' + (typeof window !== 'undefined' && window.__APOTHECARY_BUILD
  ? window.__APOTHECARY_BUILD : '0');
const { escapeHtml: esc } = await import('./util/escape-html.js' + ESC_V);
// The sheet geometry arrives the same way. The print stage and the print
// preview both draw from one sheetLayout() result built in render(), so the
// preview cannot place a label anywhere the print does not.
const {
  sheetLayout, pageForTemplate, pageRuleCss, inches,
} = await import('./util/sheet-layout.js' + ESC_V);
// The ink floor: a text colour that reads under 4.5 to 1 on the chosen
// parchment is darkened in its own hue until it clears the bar.
const { readableInk, labelBackground } = await import('./util/ink.js' + ESC_V);
// The print-sheet builders (the print page preview and the hidden print
// stage) live in their own module. render() passes it printCardHtml, so the
// module never imports this file back. flushPrintStage is re-exported here,
// where main.js and the tests import it.
const {
  printPreviewHtml, markPrintStageDirty, discardPendingPrintStage, flushPrintStage, fitNodes,
} = await import('./util/print-stage.js' + ESC_V);
export { flushPrintStage };

function wavyDivider(color) {
  return `<svg width="60" height="6" viewBox="0 0 60 6" xmlns="http://www.w3.org/2000/svg">
    <path d="M0 3 Q 7.5 0, 15 3 T 30 3 T 45 3 T 60 3" stroke="${color}" stroke-width="0.8" fill="none"/>
  </svg>`;
}

function backDividerSvg(color) {
  return `<svg class="back-divider" width="240" height="2" viewBox="0 0 240 2" xmlns="http://www.w3.org/2000/svg">
    <line x1="0" y1="1" x2="240" y2="1" stroke="${color}" stroke-width="0.5" opacity="0.6"/>
  </svg>`;
}

function runeItem(rune, color, glow) {
  if (!rune) return '';
  const shadowStyle = glow ? `;text-shadow:${textGlow(glow)}` : '';
  return `<div class="rune-item">
    <span class="rune-char" style="color:${color}${shadowStyle}">${esc(rune.c)}</span>
    <span class="rune-name" style="color:${color}${shadowStyle}">${esc(rune.m)}</span>
  </div>`;
}

// grainOn false keeps the grain filter defined but off. An opaque texture
// covers the gradient completely, yet Chrome and Edge still turned the
// filtered rect into a picture of each card, about 0.5 MB apiece, so a full
// Avery 5160 sheet printed at 10.5 MB. handleImageError switches the grain
// back on if that texture fails to load and the gradient shows after all.
//
// The ids carry the variant. A reference takes the first element in the page
// with its id, and print hides the preview that holds the first one, so a
// print card whose ids matched the preview's painted no gradient at all.
function parchmentSvg(theme, grainOn = true, variant = 'print') {
  const gradId = `parchGrad-${variant}`;
  const grainId = `paperGrain-${variant}`;
  const grain = theme.paperGrain
    ? (grainOn ? `filter="url(#${grainId})"` : `data-grain="url(#${grainId})"`)
    : '';
  return `<svg class="parchment-bg" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="none">
    <defs>
      <radialGradient id="${gradId}" cx="50%" cy="50%" r="70%">
        <stop offset="0%" stop-color="${theme.paperGradStart}"/>
        <stop offset="100%" stop-color="${theme.paperGradEnd}"/>
      </radialGradient>
      ${theme.paperGrain ? `<filter id="${grainId}">
        <feTurbulence type="fractalNoise" baseFrequency="0.65" numOctaves="4" stitchTiles="stitch"/>
        <feColorMatrix type="saturate" values="0"/>
        <feBlend in="SourceGraphic" mode="multiply"/>
      </filter>` : ''}
    </defs>
    <rect width="100%" height="100%" fill="url(#${gradId})" ${grain}/>
  </svg>`;
}

// v0.8.2: parchment background is a raster texture (data/textures/parchment-NN.*)
// layered over the SVG gradient fallback. Each slot's manifest entry may carry
// an opacity (slots 9-16 in the dark half use 0.80 -> 0.50 to keep text legible).
// A missing file is removed by handleImageError, which reveals the gradient.
//
// render() runs on every state.set, and
// previewCardHtml/printCardHtml both call this unconditionally, so it used to
// rebuild the gradient SVG and texture <img> tag from scratch on every
// keystroke even though the output only depends on the parchment texture and
// the theme's gradient/grain fields. Memoized on those, kept inside render.js
// (module-scoped, not shared state) so the pure-renderer rule still holds:
// same inputs always produce the same output, computed once and reused.
//
// Two variants. 'print' (the print stage, which PNG export also captures)
// loads the full-resolution source in data/textures/. 'screen' (the live
// preview) loads the 1200px copy in data/textures/screen/, about 3 MB for all
// sixteen slots against 16.6 MB for the sources; scripts/make-texture-thumbs.py
// writes it. If the screen copy fails to load, the image falls back to the
// source once before the gradient shows through. One cache entry per variant.
const _parchmentBgCache = new Map(); // variant -> { key, html }
export function parchmentBg(state, theme, ctx, variant = 'print') {
  const id = state.parchmentTexture;
  const key = `${id}|${theme.paperGradStart}|${theme.paperGradEnd}|${theme.paperGrain}`;
  const cached = _parchmentBgCache.get(variant);
  if (cached && cached.key === key) return cached.html;

  const textures = ctx.parchmentTextures || [];
  const slot = textures.find(t => t.id === id);
  let html;
  if (!slot || !slot.file) {
    html = parchmentSvg(theme, true, variant);
  } else {
    const op = (typeof slot.opacity === 'number') ? slot.opacity : 1;
    // Slots 12 to 16 are translucent and show the grain through them.
    const svg = parchmentSvg(theme, op < 1, variant);
    // v0.15: per-slot scale override for textures that sit too narrow inside
    // the label and leak white on the edges. scale > 1 overruns the box;
    // overflow on the parent clips it cleanly. Default 1.
    const scale = (typeof slot.scale === 'number') ? slot.scale : 1;
    const styleParts = [];
    if (op < 1) styleParts.push(`opacity:${op}`);
    if (scale !== 1) styleParts.push(`transform:scale(${scale})`);
    const styleAttr = styleParts.length ? ` style="${styleParts.join(';')}"` : '';
    const full = `data/textures/${slot.file}`;
    const img = variant === 'screen'
      ? `<img class="parchment-bg parchment-bg--texture" src="data/textures/screen/${slot.file}" data-full="${full}" alt=""${styleAttr} data-fallback="full"/>`
      : `<img class="parchment-bg parchment-bg--texture" src="${full}" alt=""${styleAttr} data-fallback="remove"/>`;
    html = svg + img;
  }
  _parchmentBgCache.set(variant, { key, html });
  return html;
}

// v0.11: border style variants. The 'celtic' style is the canonical v0.8
// look (double-rect plus four corner circles). Three new variants:
//   - simple:  single hairline only, no corner ornaments
//   - beveled: double rect, no corner circles, slightly tighter inner
//   - ornate:  double rect + corner circles + corner knots (small + shapes)
function borderSvg(color, theme, designSize, style = 'celtic') {
  const w = designSize.wIn * 96;
  const h = designSize.hIn * 96;
  const oOuter = theme.borderOpacityOuter;
  const oInner = theme.borderOpacityInner;

  const cornerCircles = `
    <circle cx="6" cy="6" r="2" fill="none" stroke="${color}" stroke-width="0.6" opacity="0.6"/>
    <circle cx="${w - 6}" cy="6" r="2" fill="none" stroke="${color}" stroke-width="0.6" opacity="0.6"/>
    <circle cx="6" cy="${h - 6}" r="2" fill="none" stroke="${color}" stroke-width="0.6" opacity="0.6"/>
    <circle cx="${w - 6}" cy="${h - 6}" r="2" fill="none" stroke="${color}" stroke-width="0.6" opacity="0.6"/>
  `;

  const cornerKnots = `
    <path d="M 4 12 Q 8 8, 12 4 M 4 8 Q 8 8, 8 4" stroke="${color}" stroke-width="0.5" fill="none" opacity="0.5"/>
    <path d="M ${w - 4} 12 Q ${w - 8} 8, ${w - 12} 4 M ${w - 4} 8 Q ${w - 8} 8, ${w - 8} 4" stroke="${color}" stroke-width="0.5" fill="none" opacity="0.5"/>
    <path d="M 4 ${h - 12} Q 8 ${h - 8}, 12 ${h - 4} M 4 ${h - 8} Q 8 ${h - 8}, 8 ${h - 4}" stroke="${color}" stroke-width="0.5" fill="none" opacity="0.5"/>
    <path d="M ${w - 4} ${h - 12} Q ${w - 8} ${h - 8}, ${w - 12} ${h - 4} M ${w - 4} ${h - 8} Q ${w - 8} ${h - 8}, ${w - 8} ${h - 4}" stroke="${color}" stroke-width="0.5" fill="none" opacity="0.5"/>
  `;

  let body = '';
  if (style === 'simple') {
    body = `<rect x="3" y="3" width="${w - 6}" height="${h - 6}" rx="4" fill="none" stroke="${color}" stroke-width="0.8" opacity="${oOuter}"/>`;
  } else if (style === 'beveled') {
    body = `
      <rect x="3" y="3" width="${w - 6}" height="${h - 6}" rx="2" fill="none" stroke="${color}" stroke-width="1" opacity="${oOuter}"/>
      <rect x="7" y="7" width="${w - 14}" height="${h - 14}" rx="1" fill="none" stroke="${color}" stroke-width="0.4" opacity="${oInner}"/>
    `;
  } else if (style === 'ornate') {
    body = `
      <rect x="3" y="3" width="${w - 6}" height="${h - 6}" rx="4" fill="none" stroke="${color}" stroke-width="1" opacity="${oOuter}"/>
      <rect x="6" y="6" width="${w - 12}" height="${h - 12}" rx="3" fill="none" stroke="${color}" stroke-width="0.5" opacity="${oInner}"/>
      ${cornerCircles}
      ${cornerKnots}
    `;
  } else {
    // 'celtic' (default v0.8 look)
    body = `
      <rect x="3" y="3" width="${w - 6}" height="${h - 6}" rx="4" fill="none" stroke="${color}" stroke-width="1" opacity="${oOuter}"/>
      <rect x="6" y="6" width="${w - 12}" height="${h - 12}" rx="3" fill="none" stroke="${color}" stroke-width="0.5" opacity="${oInner}"/>
      ${cornerCircles}
    `;
  }

  return `<svg class="border-overlay" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="none" viewBox="0 0 ${w} ${h}">${body}</svg>`;
}

export const BORDER_STYLES = ['simple', 'beveled', 'celtic', 'ornate'];
export const BORDER_STYLE_LABELS = {
  simple:  'Simple',
  beveled: 'Beveled',
  celtic:  'Celtic (default)',
  ornate:  'Ornate',
};

function ingredientSlug(name) {
  return String(name ?? '').toLowerCase().replace(/'/g, '').replace(/\s+/g, '-');
}

// Section card factory for back-style labeled text blocks.
// v0.11: title is optional - when empty, just the body renders (no title row).
// v0.15: instance carries optional per-instance color + glow.
// give marks a descriptive section the card fit may cut when the card runs
// out of room (src/util/autofit.js fitCard). Cautions never carry it.
function sectionCard(title, body, titleColor, bodyColor, glow, give = false) {
  const titleHtml = title
    ? `<div class="back-section-title" style="color:${titleColor}${glow ? `;text-shadow:${textGlow(glow)}` : ''}">${esc(title)}</div>`
    : '';
  const bodyStyle = `color:${bodyColor}${glow ? `;text-shadow:${textGlow(glow)}` : ''}`;
  return `<div class="back-section${title ? '' : ' back-section--no-title'}"${give ? ' data-give' : ''}>
    ${titleHtml}
    <div class="back-section-body" style="${bodyStyle}">${esc(body)}</div>
  </div>`;
}

// v0.15: glow recipes. textGlow paints text-shadow halos; imageGlow paints
// a drop-shadow filter chain. Both take the user-chosen glow color.
function textGlow(color) {
  return `0 0 6px ${color}, 0 0 14px ${color}`;
}
function imageGlow(color) {
  return `drop-shadow(0 0 4px ${color}) drop-shadow(0 0 10px ${color})`;
}

// Resolve color/glow from an item instance, falling back to state.accent for
// color and undefined for glow (which means no glow rendered).
function instanceColor(state, instance) {
  return (instance && instance.color) || state.accent;
}
// A text colour as drawn: darkened to the ink floor against the colour behind
// the label (ctx.inkBg, set once per render). Dividers and the border keep the
// colour as chosen, since they are not text.
function ink(ctx, color) {
  return ctx && ctx.inkBg ? readableInk(color, ctx.inkBg) : color;
}
function textColor(state, instance, ctx) {
  return ink(ctx, instanceColor(state, instance));
}
function instanceGlow(instance) {
  return (instance && instance.glow) || null;
}

// Resolve a section title from state, falling back to the canonical default.
function titleFor(state, key) {
  const overrides = state.sectionTitles ?? {};
  return overrides[key] !== undefined ? overrides[key] : '';
}

// Each ITEM_RENDERERS entry is a primitive item that can be placed in any zone
// on any side. Returns an HTML string or '' to render nothing.
//
// v0.9: 'back-bottom-row' composite removed. 'notes', 'compounds', 'cautions',
// 'pairings' now exist as independent primitives. 'historic' renames
// 'back-historic-section' (alias kept for migration).
// v0.15: every renderer takes (state, ctx, instance) where instance is the
// normalized item config { key, color?, glow? }. instance may be null when
// the item came from a legacy string entry. Colors fall back to state.accent;
// glow is null by default.
export const ITEM_RENDERERS = {
  // --- Front primitives (compact styling) ---
  symbol: (s, ctx, inst) => {
    if (!s.symbol || s.symbol === 'none') return '';
    const resolved = ctx.symbolAliases?.[s.symbol] ?? s.symbol;
    const customColor = inst && inst.color;       // explicit user pick, or null
    const glow  = instanceGlow(inst);
    const url = `data/symbols/${resolved}.png`;
    // v0.15.2: symbol always renders the <img> as the guaranteed-visible
    // silhouette (black, the original look). When the user EXPLICITLY picks
    // a color (inst.color set), an additional masked tint overlay paints on
    // top to recolor. Without an explicit color the tint is omitted so we
    // never replace a working black silhouette with a possibly-broken mask.
    // The mask's address sits in the style attribute itself, so the browser
    // resolves it against the page. Passed through a custom property it was
    // resolved against styles/label.css, where var() is read, and fetched
    // styles/data/symbols/, which does not exist, so the pick showed nothing.
    const filterStyle = glow ? ` style="filter:${imageGlow(glow)}"` : '';
    const tint = customColor
      ? `<div class="lbl-symbol-tint" style="-webkit-mask-image:url('${url}');mask-image:url('${url}');background-color:${customColor}"></div>`
      : '';
    return `<div class="lbl-symbol"${filterStyle}>
      <img class="lbl-symbol-img" src="${url}" alt="" data-fallback="hide-parent"/>
      ${tint}
    </div>`;
  },
  botanical: (s, ctx, inst) => {
    // Resolution order for the botanical slot lives in the shared
    // resolveIllustration (src/util/resolve-illustration.js), forwarded via
    // ctx so this renderer and the illustration picker (editor.js) run the
    // same chain:
    //   1. state.illustration override -> data/illustrations/<keyword>.png
    //   2. herb-name auto-match via ctx.herbAutoMatch -> same dir
    //   3. v0.18 generic category fallback via ctx.herbCategoryFallback
    //      keyed on state.botanical -> a generic library image for the category
    //   4. hide the slot
    const { keyword } = ctx.resolveIllustration(s, ctx);
    if (!keyword) return '';
    const glow = instanceGlow(inst);
    const style = glow ? ` style="filter:${imageGlow(glow)}"` : '';
    return `<div class="lbl-botanical"${style}><img class="lbl-botanical-img" src="data/illustrations/${keyword}.png" alt="" width="44" height="50" data-fallback="hide-parent"/></div>`;
  },
  shop: (s, ctx, inst) => {
    // The header's shopColor no longer reaches the label: it is tuned for
    // a dark editor and gave 1.17 to 1 on parchment (measured 2026-09-23).
    // The label takes the theme's ink unless the shop chip in the layout
    // designer carries its own colour.
    const color = ink(ctx, (inst && inst.color) || ctx.theme.shopColor);
    const glow  = instanceGlow(inst);
    const shadow = glow ? textGlow(glow) : ctx.theme.shopShadow;
    return `<div class="lbl-shop" data-autofit="shrink" style="color:${color}; text-shadow:${shadow}">${esc(s.shopName)}</div>`;
  },
  'divider-top': (s, ctx, inst) => wavyDivider(instanceColor(s, inst)),
  'divider-bot': (s, ctx, inst) => wavyDivider(instanceColor(s, inst)),
  'herb-name':   (s, ctx, inst) => {
    const color = textColor(s, inst, ctx);
    const glow  = instanceGlow(inst);
    return `<div class="lbl-herb" data-autofit style="color:${color}${glow ? `;text-shadow:${textGlow(glow)}` : ''}">${esc(s.herbName)}</div>`;
  },
  latin: (s, ctx, inst) => {
    const color = ink(ctx, (inst && inst.color) || ctx.theme.latinColor);
    const glow  = instanceGlow(inst);
    return `<div class="lbl-latin" style="color:${color}${glow ? `;text-shadow:${textGlow(glow)}` : ''}">${esc(s.latin)}</div>`;
  },
  props: (s, ctx, inst) => {
    const color = textColor(s, inst, ctx);
    const glow  = instanceGlow(inst);
    return `<div class="lbl-props" style="color:${color}${glow ? `;text-shadow:${textGlow(glow)}` : ''}">${esc(s.props)}</div>`;
  },
  description: (s, ctx, inst) => {
    const color = ink(ctx, (inst && inst.color) || ctx.theme.descColor);
    const glow  = instanceGlow(inst);
    return `<div class="lbl-desc" data-autofit="lines" data-lines="2" style="color:${color}${glow ? `;text-shadow:${textGlow(glow)}` : ''}">${esc(s.description)}</div>`;
  },
  'rune-1': (s, ctx, inst) => runeItem(s.runes[0], textColor(s, inst, ctx), instanceGlow(inst)),
  'rune-2': (s, ctx, inst) => runeItem(s.runes[1], textColor(s, inst, ctx), instanceGlow(inst)),
  'rune-3': (s, ctx, inst) => runeItem(s.runes[2], textColor(s, inst, ctx), instanceGlow(inst)),

  // --- Back primitives (full-card styling with title + body) ---
  'back-name': (s, ctx, inst) => {
    const color = textColor(s, inst, ctx);
    const glow  = instanceGlow(inst);
    return `<div class="back-name" style="color:${color}${glow ? `;text-shadow:${textGlow(glow)}` : ''}">${esc(s.herbName)}</div>`;
  },
  'back-latin': (s, ctx, inst) => {
    const color = ink(ctx, (inst && inst.color) || ctx.theme.latinColor);
    const glow  = instanceGlow(inst);
    return `<div class="back-latin" style="color:${color}${glow ? `;text-shadow:${textGlow(glow)}` : ''}">${esc(s.latin)}</div>`;
  },
  'back-divider': (s, ctx, inst) => backDividerSvg(instanceColor(s, inst)),
  'back-desc-full': (s, ctx, inst) => {
    const t = titleFor(s, 'back-desc-full');
    const color = ink(ctx, (inst && inst.color) || ctx.theme.descColor);
    const glow  = instanceGlow(inst);
    if (t) return sectionCard(t, s.descFull, textColor(s, inst, ctx), color, glow, true);
    return `<div class="back-desc-full" data-give style="color:${color}${glow ? `;text-shadow:${textGlow(glow)}` : ''}">${esc(s.descFull)}</div>`;
  },
  historic:  (s, ctx, inst) => sectionCard(titleFor(s, 'historic'),  s.historicUses, textColor(s, inst, ctx), ink(ctx, ctx.theme.descColor), instanceGlow(inst), true),
  notes:     (s, ctx, inst) => sectionCard(titleFor(s, 'notes'),     [s.compounds, s.cautions].filter(Boolean).join(' '), textColor(s, inst, ctx), ink(ctx, ctx.theme.descColor), instanceGlow(inst)),
  compounds: (s, ctx, inst) => sectionCard(titleFor(s, 'compounds'), s.compounds, textColor(s, inst, ctx), ink(ctx, ctx.theme.descColor), instanceGlow(inst)),
  cautions:  (s, ctx, inst) => sectionCard(titleFor(s, 'cautions'),  s.cautions,  textColor(s, inst, ctx), ink(ctx, ctx.theme.descColor), instanceGlow(inst)),
  pairings:  (s, ctx, inst) => sectionCard(titleFor(s, 'pairings'),  s.pairings,  textColor(s, inst, ctx), ink(ctx, ctx.theme.descColor), instanceGlow(inst), true),
};

// Migration aliases: old item keys still in saved state map to new ones at
// render time. Keeps v0.8 saved layouts (if any) working through one release.
const ITEM_ALIAS = {
  'back-historic-section': 'historic',
  // 'back-bottom-row' is intentionally not aliased; it expanded into multiple
  // items, so the migration in main.js handles the split explicitly.
};

function resolveItemKey(key) {
  return ITEM_ALIAS[key] ?? key;
}

// v0.11: render a custom user-defined item by looking it up in state.customItems.
// v0.15: per-instance color + glow honored.
function renderCustomItem(key, state, ctx, inst) {
  const items = state.customItems ?? [];
  const item = items.find(i => i.id === key);
  if (!item) return '';
  return sectionCard(
    item.title || '',
    item.body  || '',
    textColor(state, inst, ctx),
    ink(ctx, ctx.theme.descColor),
    instanceGlow(inst)
  );
}

// Display labels for the Layout Designer picker. Keep in sync with
// ITEM_RENDERERS keys. Exported so editor.js can render the chip labels and
// the "Add Item" picker without re-listing them.
export const ITEM_LABELS = {
  symbol:           'Celtic Symbol',
  botanical:        'Botanical Icon',
  shop:             'Shop Name',
  'divider-top':    'Wavy Divider (top)',
  'divider-bot':    'Wavy Divider (bottom)',
  'herb-name':      'Herb Name',
  latin:            'Latin Name',
  props:            'Properties',
  description:      'Short Description',
  'rune-1':         'Rune 1',
  'rune-2':         'Rune 2',
  'rune-3':         'Rune 3',
  'back-name':      'Herb Name (back)',
  'back-latin':     'Latin Name (back)',
  'back-divider':   'Thin Divider',
  'back-desc-full': 'Full Description',
  historic:         'Traditional Uses',
  notes:            'Notes (combined)',
  compounds:        'Compounds',
  cautions:         'Cautions',
  pairings:         'Pairings',
};

export const ALL_ITEM_KEYS = Object.keys(ITEM_RENDERERS);

// Guard on document existing so the module stays importable under node
// (test-render.mjs); in that environment fonts are moot, mark ready.
let fontsReady = false;
if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => { fontsReady = true; });
} else {
  fontsReady = true;
}

const MAX_PREVIEW_PX = 800;
const PREVIEW_SCALE_CAP = 3.0;

// v0.16.1: the preview width was capped at 800px which is fine on desktop
// but on mobile (370px viewports) the rendered preview overflowed off-screen
// and there was nothing to scroll it back. Now we clamp to the actual usable
// viewport width minus a small inset for the preview-card padding so the
// label always fits on screen at the largest scale that still fits.
// Exported so the renderer tests can pin the scale against viewport widths.
// v1.6.2: the label is sized from the preview column it sits in, passed as
// columnW (the card's content width in CSS pixels). Between 1101 and 1440
// pixels the column is narrower than the window, so sizing from the window
// drew the label wider than its column and the card scrolled sideways.
// Without a measured column (tests, a card not laid out yet) it falls back
// to the window width less the card padding. The label is never drawn
// narrower than MIN_PREVIEW_PX; only a window under about 270 pixels wide
// reaches that floor, and the card scrolls there instead.
const MIN_PREVIEW_PX = 220;
export function previewScaleFor(physWIn, columnW) {
  const labelPx = physWIn * 96;
  let availableW;
  if (Number.isFinite(columnW) && columnW > 0) {
    availableW = columnW;
  } else {
    // Reserve 56px for card padding (24px each side) plus a little room.
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1024;
    availableW = viewportW - 56;
  }
  const cap = Math.min(MAX_PREVIEW_PX, Math.max(MIN_PREVIEW_PX, availableW));
  return Math.min(PREVIEW_SCALE_CAP, cap / labelPx);
}

// The content width of the preview card that holds the mount, or undefined
// when there is no laid-out card to measure.
function previewColumnWidth(mount) {
  const card = mount && typeof mount.closest === 'function' ? mount.closest('.preview-card') : null;
  if (!card || typeof getComputedStyle !== 'function') return undefined;
  const cs = getComputedStyle(card);
  const w = card.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
  return w > 0 ? Math.floor(w) : undefined;
}

// v0.15: an item entry is either a bare string (legacy) or an object
// { key, color?, glow? }. Normalize before dispatching so renderers always
// see the instance shape.
function normalizeItem(it) {
  if (typeof it === 'string') return { key: it };
  return it || { key: '' };
}

// Exported so the renderer tests can drive one zone's dispatch: custom items,
// the old item-key alias, legacy string entries and unknown keys.
export function zoneHtml(zone, state, fullCtx) {
  const items = (zone.items || []).map(raw => {
    const inst = normalizeItem(raw);
    const key  = inst.key;
    if (!key) return '';
    // v0.11: custom items dispatch through the state lookup.
    if (key.startsWith('custom-')) return renderCustomItem(key, state, fullCtx, inst);
    const resolved = resolveItemKey(key);
    const fn = ITEM_RENDERERS[resolved];
    return fn ? fn(state, fullCtx, inst) : '';
  }).join('');
  const mode  = zone.layoutMode || 'stack';
  const width = zone.width ? `${zone.width}%` : '100%';
  const align = zone.align || 'center';
  return `<div class="label-zone label-zone--${mode} label-zone--align-${align}" data-zone-id="${esc(zone.id)}" style="width:${width}">${items}</div>`;
}

function zonesHtml(zones, state, fullCtx) {
  return (zones || []).map(z => zoneHtml(z, state, fullCtx)).join('');
}

// v0.14.2 + v0.15.1: collapsible wrapper around each preview card. When
// collapsed, the body is OMITTED from the HTML entirely (not just hidden via
// CSS) so the fixed-dimension label-frame inside doesn't fight the layout.
// Cleaner than CSS height tricks, simpler reflow, no flash during transition.
// Cost: re-paint on every expand, but render() already runs on every state
// change so the marginal work is small.
function previewSection(side, label, open, cardHtml) {
  const openCls = open ? ' preview-section--open' : '';
  const aria = open ? 'true' : 'false';
  const body = open
    ? `<div class="preview-section-body">${cardHtml}</div>`
    : '';
  return `
    <div class="preview-section${openCls}" data-preview-side="${side}">
      <button class="preview-section-head" type="button" data-preview-toggle="${side}" aria-expanded="${aria}">
        <span class="preview-section-title">${esc(label)}</span>
        <span class="preview-section-chevron" aria-hidden="true">›</span>
      </button>
      ${body}
    </div>
  `;
}

function previewCardHtml({ state, fullCtx, designSize, phys, side, zones, theme, previewScale }) {
  const { wIn: designW, hIn: designH } = designSize;
  const physicalScale = phys.wIn / designW;
  const frameW = `calc(${phys.wIn}in * ${previewScale})`;
  const frameH = `calc(${phys.hIn}in * ${previewScale})`;
  return `
    <div class="label-frame" style="width:${frameW}; height:${frameH};">
      <div class="label-card label-card--${side}" style="
        width:${phys.wIn}in;
        height:${phys.hIn}in;
        transform: scale(${previewScale});
      ">
        <div class="label-design label-design--${side} label-design--${state.sizeId}" style="
          width:${designW}in;
          height:${designH}in;
          transform: scale(${physicalScale});
        ">
          ${parchmentBg(state, theme, fullCtx, 'screen')}
          ${borderSvg(state.accent, theme, designSize, state.borderStyle)}
          ${interiorHtml({ state, fullCtx, designW, designH, side, zones, theme })}
        </div>
      </div>
    </div>
  `;
}

// The only disclaimer in
// the app lives in index.html, a direct <body> child that @media print hides
// along with every other body child in favor of #print-stage (styles/label.css).
// So a printed label carrying real drug-interaction text (data/herbs.json
// cautions, e.g. chamomile's "May potentiate warfarin and CNS depressants")
// shipped with no qualifier anywhere on the page. This mirrors the wording
// already on screen at index.html's footer-disclaimer, shortened to fit the
// smallest type the label already uses.
const PRINT_QUALIFIER_TEXT = 'Folklore and general reference, not medical advice. Consult a professional before ingesting anything.';
const INTERACTION_ITEM_KEYS = new Set(['compounds', 'cautions', 'notes']); // notes merges compounds + cautions text

function zonesCarryKeys(zones, keys) {
  return (zones || []).some(z => (z.items || []).some(raw => {
    const key = normalizeItem(raw).key;
    return key && keys.has(resolveItemKey(key));
  }));
}
function zonesCarryInteractionInfo(zones) {
  return zonesCarryKeys(zones, INTERACTION_ITEM_KEYS);
}
// What the fit notice may say about the back. The cautions print on the back
// only when one of its zones holds the cautions item or the notes item, which
// carries the cautions after the compounds, so the notice says they print
// whole only then: moved to the front, they are not on the back at all. The
// not-medical-advice strip sits under the back's interior whenever the back
// carries interaction text, and a back that runs over runs into it first.
const CAUTION_ITEM_KEYS = new Set(['cautions', 'notes']);
export function backFitFacts(zones, state) {
  return {
    cautions: !!(state && String(state.cautions ?? '').trim()) && zonesCarryKeys(zones, CAUTION_ITEM_KEYS),
    strip: zonesCarryInteractionInfo(zones),
  };
}

// The qualifier has its own strip along the bottom, inside the border, in
// the theme's darkest ink (shopColor). Against each parchment's mean colour,
// averaged over every pixel of its screen copy and laid at the slot's
// opacity over the gradient's darker stop, that ink reads 7.08 to 1 at
// worst (parchment-04) and 14.48 to 1 at best (parchment-06), with 9.32 on
// parchment-14. The line used to lie over the last two lines of the
// cautions in the page's cream (it set no colour of its own and inherited
// the editor's), and the preview never drew it. Now the interior stops
// short of the strip, so the card fit (src/util/autofit.js fitCard) keeps
// every line above it where the text can give way, and the preview shows
// the strip so it fits the same way the print does. Two lines of 6px type
// at a line height of 1.1 take 13.2px.
export const QUALIFIER_STRIP_PX = 14;
function interiorHtml({ state, fullCtx, designW, designH, side, zones, theme }) {
  const strip = zonesCarryInteractionInfo(zones);
  const height = strip ? `calc(${designH}in - ${QUALIFIER_STRIP_PX}px)` : `${designH}in`;
  const qualifier = strip
    ? `<div class="print-qualifier" style="color:${theme.shopColor}; height:${QUALIFIER_STRIP_PX}px">${esc(PRINT_QUALIFIER_TEXT)}</div>`
    : '';
  return `<div class="label-interior label-interior--${side}" data-autofit="card" style="width:${designW}in; height:${height};">
          ${zonesHtml(zones, state, fullCtx)}
        </div>
        ${qualifier}`;
}

// rect, when given, places the card absolutely on a sheet page at that
// rectangle (inches), which a scaled copy on label stock needs; without it
// the card keeps the flex flow and the chosen size, as the plain layouts
// always have. variant picks the texture copy, 'screen' for the print preview.
function printCardHtml({ state, fullCtx, designSize, phys, side, zones, theme, rect = null, variant = 'print' }) {
  const { wIn: designW, hIn: designH } = designSize;
  const cardW = rect ? rect.w : phys.wIn;
  const cardH = rect ? rect.h : phys.hIn;
  const physicalScale = cardW / designW;
  const size = rect
    ? `position:absolute; left:${inches(rect.x)}; top:${inches(rect.y)}; width:${inches(cardW)}; height:${inches(cardH)};`
    : `
      width:${phys.wIn}in;
      height:${phys.hIn}in;
    `;
  return `
    <div class="label-card label-card--${side}" style="${size}">
      <div class="label-design label-design--${side} label-design--${state.sizeId}" style="
        width:${designW}in;
        height:${designH}in;
        transform: scale(${physicalScale});
      ">
        ${parchmentBg(state, theme, fullCtx, variant)}
        ${borderSvg(state.accent, theme, designSize, state.borderStyle)}
        ${interiorHtml({ state, fullCtx, designW, designH, side, zones, theme })}
      </div>
    </div>
  `;
}

function zonesForSide(state, tmpl, side) {
  // state.layout is authoritative; template zones only matter as the initial
  // seed (main.js handles that). If state.layout somehow is missing, fall back
  // to template defaults so the page still paints.
  if (state.layout && Array.isArray(state.layout[side])) return state.layout[side];
  if (side === 'front') return tmpl.zones ?? [];
  if (side === 'back')  return tmpl.backZones ?? [];
  return [];
}

// A label image that fails to load falls back without an inline handler, so
// the page's content security policy can refuse inline script. Each <img>
// names its fallback in data-fallback: 'full' swaps the screen texture for its
// source once and then removes it, 'remove' drops the image so the gradient
// shows, 'hide-parent' hides the symbol or botanical slot. One capturing
// error listener per mount reads it, since error events do not bubble.
export function handleImageError(ev) {
  const img = ev && ev.target;
  if (!img || img.tagName !== 'IMG' || !img.dataset) return;
  const mode = img.dataset.fallback;
  if (mode === 'full' && img.dataset.full) {
    const full = img.dataset.full;
    img.dataset.full = '';
    img.dataset.fallback = 'remove';
    img.src = full;
  } else if (mode === 'full' || mode === 'remove') {
    reportImageFailure(img);
    restoreGrain(img);
    img.remove();
  } else if (mode === 'hide-parent' && img.parentElement) {
    reportImageFailure(img);
    img.parentElement.style.display = 'none';
  }
}

// A texture that will not load leaves the gradient showing, so the grain an
// opaque texture kept switched off comes back on.
function restoreGrain(img) {
  const parent = img.parentElement;
  const rect = parent && typeof parent.querySelector === 'function'
    ? parent.querySelector('svg.parchment-bg rect[data-grain]')
    : null;
  if (rect) rect.setAttribute('filter', rect.getAttribute('data-grain'));
}

// Once the fallback has run the image is gone for good, so the status line
// names it (main.js turns yaa:image-error into the sentence). A swap to the
// full-size source is a retry rather than a failure and stays quiet.
function reportImageFailure(img) {
  const doc = img.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return;
  doc.dispatchEvent(new CustomEvent('yaa:image-error', {
    detail: { src: img.getAttribute ? img.getAttribute('src') : img.src, kind: imageKindOf(img) },
  }));
}
function imageKindOf(img) {
  const c = String(img.className || '');
  if (c.includes('parchment-bg')) return 'texture';
  if (c.includes('lbl-symbol-img')) return 'symbol';
  if (c.includes('lbl-botanical-img')) return 'botanical';
  return 'image';
}
const _fallbackMounts = new WeakSet();
function wireImageFallback(el) {
  if (!el || typeof el.addEventListener !== 'function' || _fallbackMounts.has(el)) return;
  el.addEventListener('error', handleImageError, true);
  _fallbackMounts.add(el);
}

export function render(state, mounts, ctx) {
  wireImageFallback(mounts.preview);
  wireImageFallback(mounts.printStage);
  wireImageFallback(mounts.printPreview);
  const tmpl = ctx.templates[state.templateId];
  if (!tmpl) {
    mounts.preview.innerHTML = `<div style="color:var(--warn)">Unknown template: ${esc(state.templateId)}</div>`;
    if (mounts.printStage) {
      mounts.printStage.innerHTML = '';
      discardPendingPrintStage();
    }
    if (mounts.printPreview) mounts.printPreview.innerHTML = '';
    return;
  }
  const theme = ctx.themes[tmpl.theme];
  const slot = (ctx.parchmentTextures || []).find(t => t.id === state.parchmentTexture);
  const fullCtx = { ...ctx, theme, inkBg: theme ? labelBackground(slot, theme.paperGradEnd) : null };

  const phys = ctx.resolveSize(tmpl, state.sizeId);
  const previewScale = previewScaleFor(phys.wIn, previewColumnWidth(mounts.preview));

  const frontZones = zonesForSide(state, tmpl, 'front');
  const backZones  = zonesForSide(state, tmpl, 'back');

  const showBack = !!state.backEnabled && backZones.length > 0;
  const cardCount = showBack ? 2 : 1;

  // One layout for the print stage and the print preview alike: the page,
  // and where each card sits on it. With one copy, US Letter and no stock it
  // is the plain flex layout every print used before sheets existed.
  const page = pageForTemplate(state.printPage, state.templateId);
  const sheet = sheetLayout({
    label: phys, cardCount, paperId: page.paperId, stockId: page.stockId, copies: state.printCopies ?? 1,
  });
  // The @page rule follows the chosen paper. It is written here, on every
  // render, rather than with the print stage, so it is in place before
  // any print starts. Only a changed rule touches the element.
  if (mounts.pageRule) {
    const css = pageRuleCss(sheet);
    if (mounts.pageRule.textContent !== css) mounts.pageRule.textContent = css;
  }

  // v0.14.2 + v0.15.1: wrap each preview card in a collapsible section. When
  // collapsed, the card HTML isn't even generated - cheaper and avoids fighting
  // the fixed-dimension label-frame layout.
  const collapse = state.previewCollapse ?? { front: false, back: false };
  const frontOpen = !collapse.front;
  const backOpen  = !collapse.back;
  const frontCard = frontOpen
    ? previewCardHtml({ state, fullCtx, designSize: tmpl.designSize, phys, side: 'front',
                        zones: frontZones, theme, previewScale })
    : '';
  const backCard = (showBack && backOpen)
    ? previewCardHtml({ state, fullCtx, designSize: tmpl.designSize, phys,
                        side: 'back', zones: backZones, theme, previewScale })
    : '';
  const previewCards = [
    previewSection('front', 'Front', frontOpen, frontCard),
    ...(showBack ? [previewSection('back', 'Back', backOpen, backCard)] : []),
    '<p class="desc-hint fit-notice" data-fit-notice role="status" hidden></p>',
  ].join('');

  // Preview wrapper sizes itself off the design width when at least one
  // section is open. When both are collapsed (or only back is shown and
  // collapsed) it still needs enough width to host the headers.
  mounts.preview.style.width = `calc(${phys.wIn}in * ${previewScale})`;
  mounts.preview.style.minWidth = '240px';
  mounts.preview.style.height = 'auto';
  mounts.preview.innerHTML = previewCards;

  // Wire collapse toggles. Each click flips state.previewCollapse[side] and
  // triggers a re-render via the existing state.subscribe wiring.
  // The print page preview: the page at print scale, in the inches the print uses, with
  // every card where the sheet layout puts it. Collapsed, it builds nothing.
  if (mounts.printPreview) {
    const sheetOpen = !isCollapsed(collapse, 'sheet');
    const body = sheetOpen
      ? printPreviewHtml(sheet, { state, fullCtx, tmpl, phys, frontZones, backZones, theme, printCardHtml })
      : '';
    mounts.printPreview.innerHTML = previewSection('sheet', 'Print Page at Actual Size', sheetOpen, body);
  }

  const toggles = [mounts.preview, mounts.printPreview].filter(Boolean)
    .flatMap(m => Array.from(m.querySelectorAll('[data-preview-toggle]')));
  toggles.forEach(btn => {
    btn.addEventListener('click', () => {
      const side = btn.dataset.previewToggle;
      const cur = state.previewCollapse ?? { front: false, back: false };
      const next = { ...cur, [side]: !isCollapsed(cur, side) };
      // ctx.setPreviewCollapse is provided by main.js as a hook into the state
      // setter so render.js doesn't need to know the createState API directly.
      if (typeof ctx.setPreviewCollapse === 'function') {
        ctx.setPreviewCollapse(next);
      }
    });
  });

  // The print-stage rebuild and its fit pass (fitPrintStage forces the stage
  // visible for layout measurement) can build up to a hundred cards, and
  // fitNodes fits one of each side and copies it to the rest. The stage is
  // invisible on screen until the user prints
  // or exports, so a state change only marks it out of date and keeps the
  // latest arguments. flushPrintStage, which runs before printLabel,
  // exportPng and the browser's beforeprint event, builds it then, and only
  // when it is out of date.
  if (mounts.printStage) {
    markPrintStageDirty({ mounts, state, fullCtx, tmpl, phys, frontZones, backZones, showBack, cardCount, theme, ctx, sheet, printCardHtml });
  }

  const backFacts = backFitFacts(backZones, state);
  const fits = [mounts.preview, mounts.printPreview].filter(Boolean)
    .flatMap(m => Array.from(m.querySelectorAll('[data-autofit]')));
  if (fontsReady) {
    fitNodes(fits, ctx.autofitText);
    noteCardFit(mounts.preview, state.sizeId, backFacts);
  } else {
    // Every render before the fonts land queues its own .then holding that
    // render's NodeList. A later render replaces the preview's innerHTML, so
    // skip nodes that are no longer in the document by the time fonts arrive;
    // the render that owns the live nodes autofits them itself.
    document.fonts.ready.then(() => {
      fontsReady = true;
      fitNodes(fits.filter(el => el.isConnected), ctx.autofitText);
      noteCardFit(mounts.preview, state.sizeId, backFacts);
    });
  }
}

// One plain sentence under the preview when the card fit had to cut text
// (src/util/autofit.js fitCard), since the cut copy is what prints. The
// preview, the print and the export come to the same fit.
//
// The advice depends on the size. Every size of a template lays the label
// out in the same design space and scales it, so Medium, Large and Extra
// Large reach the same fit on every herb, and so do Mini and Small. What
// changes is the type: Mini and Small set the label in the wider upright
// Cinzel (styles/label.css), so there Medium holds more. From Medium up a
// larger size only prints the same text bigger, and the way to show more is
// a shorter field or one field fewer on the back.
const SMALL_TYPE_SIZES = new Set(['mini', 'small']);
// The front's zones are centred, so text that will not fit there runs into
// the border at the top and the bottom both, or squeezes the two-line
// description until it is clipped, and the notice names the front.
// back comes from backFitFacts. With nothing known the notice claims the
// least: no word on the cautions, and a back that runs over runs off the card.
export function fitNotice(fit, sizeId, side = 'back', back = {}) {
  const small = SMALL_TYPE_SIZES.has(sizeId);
  const face = side === 'front' ? 'front' : 'back';
  const fewer = `shorten a field or move one off the ${face}`;
  if (fit === 'cut') {
    return `The ${face} is too full for this size, so its descriptive text is cut, longest first. `
      + (face === 'back' && back.cautions ? 'The cautions print whole. ' : '')
      + (small ? 'Medium holds more.' : `To show more, ${fewer}.`);
  }
  if (fit === 'over') {
    const what = face === 'back'
      ? 'The back is too full for this size even with the descriptive text cut, so its last lines run '
        + (back.strip ? 'into the not-medical-advice line or off the card. ' : 'off the card. ')
      : 'The front is too full for this size, so some of its text is clipped or runs into the border. ';
    return what + (small ? `Choose Medium, or ${fewer}.` : `${fewer[0].toUpperCase()}${fewer.slice(1)}.`);
  }
  return '';
}
export function noteCardFit(preview, sizeId, back = {}) {
  if (!preview || typeof preview.querySelector !== 'function') return;
  const note = preview.querySelector('[data-fit-notice]');
  if (!note) return;
  const lines = ['front', 'back'].map(side => {
    const fits = Array.from(preview.querySelectorAll(`.label-interior--${side}[data-fit]`)).map(el => el.dataset.fit);
    const worst = fits.includes('over') ? 'over' : fits.includes('cut') ? 'cut' : null;
    return worst ? fitNotice(worst, sizeId, side, back) : '';
  }).filter(Boolean);
  note.textContent = lines.join(' ');
  note.hidden = !lines.length;
}

// A side reads as collapsed when its flag is true. The print page preview
// has no flag in a state saved before it existed, and starts collapsed.
function isCollapsed(collapse, side) {
  const v = collapse ? collapse[side] : undefined;
  return side === 'sheet' ? v !== false : v === true;
}
