// migrate.js - saved-state migration + backfill, extracted from main.js
// (v1.0.4) so every load path shares one implementation:
//   - boot (main.js: localStorage restore)
//   - saved-label recall (saved-labels-ui.js: entries saved by older versions)
//   - test-migration.mjs (imports the shipped code instead of a fork)
//
// normalizeState(initial, ctx) takes a raw persisted snapshot from ANY prior
// schema version and returns it upgraded in place to the current shape.
// ctx carries the data registries so this module needs no imports outside
// src/ (cache-bust contract): { templates, defaultTemplateId, parchmentTextures }.

// Deliberately no static import of ../state.js. main.js loads state.js
// dynamically with a cache-busted URL and this module runs the same way; a
// static import here would pull a second, un-versioned instance that can
// serve stale code after a deploy (cache-bust contract, PROJECT_SPEC 3.1).
// defaultState/defaultLayout/DEFAULT_SECTION_TITLES arrive via the ctx param
// instead, forwarded from main.js's own versioned import of state.js.

// render.js interpolates state.accent,
// state.shopColor, and every per-item color/glow straight into style="..."
// attribute strings with no escaping (the text fields alongside them go
// through esc(), colors never did). A crafted value like `red" onmouseover="`
// breaks out of the attribute and injects arbitrary markup. Every field that
// ends up there gets forced through this pattern before it ever reaches
// render.js; anything that fails it resets to a safe default rather than
// rendering. Colors in this app are always browser-native <input type=color>
// or a fixed swatch, both always 3- or 6-digit hex, so the pattern costs
// nothing on legitimate state and only rejects a tampered or hand-edited one.
// Escaping alone would not do: `red;position:fixed` holds nothing to escape
// and still adds a declaration.
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const isHexColor = (v) => typeof v === 'string' && HEX_COLOR_RE.test(v);

// The state fields the editor fills from a text input or a herb record.
export const LABEL_TEXT_FIELDS = [
  'shopName', 'herbName', 'latin', 'props', 'description',
  'descFull', 'historicUses', 'compounds', 'cautions', 'pairings',
];

// An item entry can be { key, color?, glow? }. A colour or glow that is not
// bare hex is removed, so the item draws in its default colour or with no
// glow. The null the designer's Clear button writes goes the same way.
function repairItemColors(items) {
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    if (it.color !== undefined && !isHexColor(it.color)) delete it.color;
    if (it.glow !== undefined && !isHexColor(it.glow)) delete it.glow;
  }
}

// normalizeState used to check layout.front and nothing else, so
// a back side that was not an array, a zone with no items array, or an item
// that was neither a key nor a { key } object reached render.js and the
// layout designer, which both assume the shape. zoneHtml also interpolates a
// zone's layoutMode, align and width into a class name and a style attribute
// unescaped, the same exposure the colour check below closes.
const ZONE_ALIGNS = ['left', 'center', 'right'];

function isItemEntry(it) {
  if (typeof it === 'string') return it.length > 0;
  return !!it && typeof it === 'object' && !Array.isArray(it)
    && typeof it.key === 'string' && it.key.length > 0;
}

// Both sides are arrays of zone objects, each with a string id and an items
// array. A layout that fails this falls back to the template's default; a
// bad item or a bad zone field inside a sound layout is repaired in place.
export function isWellFormedLayout(layout) {
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) return false;
  for (const side of ['front', 'back']) {
    if (!Array.isArray(layout[side])) return false;
    for (const z of layout[side]) {
      if (!z || typeof z !== 'object' || Array.isArray(z)) return false;
      if (typeof z.id !== 'string' || !z.id) return false;
      if (!Array.isArray(z.items)) return false;
    }
  }
  return true;
}

// Repair the zone fields and item entries of a well-formed layout in place:
// an align outside the designer's three becomes 'center', a layoutMode
// outside ctx.zoneLayoutModes becomes 'stack', a width that is not a number
// from 1 to 100 becomes 100, an item that is neither a key nor a { key }
// object is dropped, and an item colour or glow that is not bare hex is
// removed. The hidden rail gets the same colour check: a chip keeps its
// colour while it is hidden and takes it along when it is moved back onto
// the label. Used on the live layout and on every saved preset's layout.
function repairLayout(layout, ctx) {
  const zoneModes = Array.isArray(ctx.zoneLayoutModes) ? ctx.zoneLayoutModes : null;
  for (const side of ['front', 'back']) {
    for (const z of (layout?.[side] ?? [])) {
      if (!ZONE_ALIGNS.includes(z.align)) z.align = 'center';
      if (zoneModes && !zoneModes.includes(z.layoutMode)) z.layoutMode = 'stack';
      if (!(typeof z.width === 'number' && z.width >= 1 && z.width <= 100)) z.width = 100;
      z.items = (z.items ?? []).filter(isItemEntry);
      repairItemColors(z.items);
    }
  }
  repairItemColors(layout?.hidden ?? []);
}

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// A custom item is { id, title, body } with a non-empty string id. A title
// or body that is present must be a string; an absent one becomes ''. A
// repeated id keeps the first entry, since render.js finds by id and would
// only ever draw that one.
export function normalizeCustomItems(items) {
  const seen = new Set();
  const out = [];
  for (const c of items) {
    if (!isPlainObject(c) || typeof c.id !== 'string' || !c.id || seen.has(c.id)) continue;
    if (c.title !== undefined && typeof c.title !== 'string') continue;
    if (c.body !== undefined && typeof c.body !== 'string') continue;
    seen.add(c.id);
    out.push({ ...c, title: c.title ?? '', body: c.body ?? '' });
  }
  return out;
}

// A user preset is { id, name, layout, sectionTitles? } with a non-empty
// string id and name and a layout that passes isWellFormedLayout. A present
// sectionTitles must be a plain object. The kept layout is repaired the same
// way as the live one, so a recalled preset cannot carry a tampered zone.
export function normalizeLayoutPresets(presets, ctx) {
  const out = [];
  for (const p of presets) {
    if (!isPlainObject(p) || typeof p.id !== 'string' || !p.id) continue;
    if (typeof p.name !== 'string' || !p.name) continue;
    if (!isWellFormedLayout(p.layout)) continue;
    if (p.sectionTitles !== undefined && !isPlainObject(p.sectionTitles)) continue;
    // A preset stamped with a template that no longer exists (or with a
    // non-string stamp) would never be offered again, since the picker lists
    // only presets that fit the current template. It moves to the default
    // template, the same fallback the label itself takes.
    if (p.templateId !== undefined && (typeof p.templateId !== 'string' || !ctx.templates?.[p.templateId])) {
      p.templateId = ctx.defaultTemplateId;
    }
    p.layout.hidden = (Array.isArray(p.layout.hidden) ? p.layout.hidden : []).filter(isItemEntry);
    repairLayout(p.layout, ctx);
    out.push(p);
  }
  return out;
}

// Layout presets belong to the person, not to one label. A saved label
// snapshots the whole state, presets included, so loading one used to put the
// preset list back as it stood on the day of that save, and Reset put back
// none at all. Both now keep the current list, and a preset only the snapshot
// holds (one deleted or lost since) is added after it, matched by id, so an
// old label can give a preset back but never take one away. The price is that
// a preset deleted on purpose returns with an older label; deleting it again
// is one click, while a lost preset could not be rebuilt.
export function mergeLayoutPresets(current, incoming) {
  const kept = Array.isArray(current) ? current : [];
  const ids = new Set(kept.map(p => p && p.id));
  const extra = (Array.isArray(incoming) ? incoming : []).filter(p => p && !ids.has(p.id));
  return [...kept, ...extra];
}

// The copy count is a whole number from 1 to the cap sheet-layout.js sets,
// which arrives as ctx.copiesMax. Anything else prints one copy, and a count
// over the cap prints the cap.
export function normalizePrintCopies(n, ctx = {}) {
  const max = Number.isInteger(ctx.copiesMax) && ctx.copiesMax >= 1 ? ctx.copiesMax : 1;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) return 1;
  return Math.min(n, max);
}

// The per-template page map keeps only entries for templates that exist,
// each { paper, stock } with a known paper id and a known stock id or null.
// A stock sets its own paper. The id lists arrive as ctx.paperSizes and
// ctx.stockPresets, forwarded from sheet-layout.js; with neither wired, every
// entry falls back to US Letter with no stock rather than trusting a value
// no picker wrote.
export function normalizePrintPage(map, ctx = {}) {
  const papers = isPlainObject(ctx.paperSizes) ? ctx.paperSizes : {};
  const stocks = isPlainObject(ctx.stockPresets) ? ctx.stockPresets : {};
  const out = {};
  if (!isPlainObject(map)) return out;
  for (const [templateId, entry] of Object.entries(map)) {
    if (!ctx.templates?.[templateId] || !isPlainObject(entry)) continue;
    const stock = typeof entry.stock === 'string' && Object.hasOwn(stocks, entry.stock) ? entry.stock : null;
    let paper = typeof entry.paper === 'string' && Object.hasOwn(papers, entry.paper) ? entry.paper : 'letter';
    if (stock && typeof stocks[stock].paper === 'string') paper = stocks[stock].paper;
    out[templateId] = { paper, stock };
  }
  return out;
}

// Build a v0.9 layout from a pre-v0.9 saved state. Reads state.placement
// (per-item front/back booleans) and state.notesSplit (combined vs three-col
// back-bottom-row) to reconstruct what the user had, then maps onto the new
// zone shape. Anything not in placement defaults to its canonical home.
export function migrateLayoutFrom(old, defaults, ctx) {
  const baseline = ctx.defaultLayout(undefined, ctx.templates, ctx.defaultTemplateId);
  const placement = old.placement;

  // No old placement to honor -> just hand back the baseline.
  if (!placement || typeof placement !== 'object') {
    // Honor notesSplit if it was the only customization.
    if (old.notesSplit === true) splitNotesZone(baseline);
    reconcileNotesHidden(baseline);
    return baseline;
  }

  // Map old placement keys to the items they correspond to. compounds,
  // cautions, and notes are intentionally excluded; in v0.8 those three lived
  // inside the back-bottom-row composite and their placement toggles were
  // broken (the bug v0.9 fixes). They're now governed by notesSplit alone,
  // handled separately below.
  const KEY_TO_ITEM = {
    shop: 'shop',
    description: 'description',
    descFull: 'back-desc-full',
    props: 'props',
    symbol: 'symbol',
    botanical: 'botanical',
    rune1: 'rune-1',
    rune2: 'rune-2',
    rune3: 'rune-3',
    historicUses: 'historic',
    pairings: 'pairings',
  };

  // For each item, decide where it goes based on placement[key].front/back.
  // both -> appears on both sides. neither -> hidden.
  const wantFront = new Set();
  const wantBack  = new Set();
  for (const [pKey, itemKey] of Object.entries(KEY_TO_ITEM)) {
    const p = placement[pKey];
    if (!p) {
      // No record - leave it wherever the baseline put it. We figure that out
      // below by inspecting the baseline.
      continue;
    }
    if (p.front) wantFront.add(itemKey);
    if (p.back)  wantBack.add(itemKey);
  }

  // Apply wantFront/wantBack to the baseline: remove items the user hid, add
  // items the user moved to a side that doesn't have them.
  const allItemsInZones = (zones) => {
    const set = new Set();
    zones.forEach(z => z.items.forEach(i => set.add(i)));
    return set;
  };

  // Walk PRESENT items in each side; if user marked them hidden on that side,
  // strip them. If user marked them present on the opposite side, add them.
  for (const side of ['front', 'back']) {
    const want = side === 'front' ? wantFront : wantBack;
    const zones = baseline[side];
    for (const z of zones) {
      z.items = z.items.filter(item => {
        // If this item is in our key map, honor placement. Otherwise (dividers,
        // back-name, back-latin), keep as-is - those had no placement toggle.
        const tracked = Object.values(KEY_TO_ITEM).includes(item);
        if (!tracked) return true;
        // For tracked items, honor want set IF user actually had a record.
        // Items not in placement at all are kept where baseline put them.
        const pKey = Object.entries(KEY_TO_ITEM).find(([, v]) => v === item)?.[0];
        if (!pKey || !placement[pKey]) return true;
        return want.has(item);
      });
    }
    // Add items the user explicitly wanted on this side that aren't here yet.
    const present = allItemsInZones(zones);
    for (const item of want) {
      if (present.has(item)) continue;
      // Append to a sensible zone: front -> center, back -> last zone.
      const target = side === 'front'
        ? (zones.find(z => z.id === 'front-center') ?? zones[0])
        : zones[zones.length - 1];
      if (target) target.items.push(item);
    }
  }

  // notesSplit migration: replace combined "notes" with explicit "compounds"
  // + "cautions" in the back-bottom zone, set to 3-column layout.
  if (old.notesSplit === true) splitNotesZone(baseline);

  // Build hidden list: any tracked item the user explicitly turned off on
  // BOTH sides.
  const hidden = [];
  for (const [pKey, itemKey] of Object.entries(KEY_TO_ITEM)) {
    const p = placement[pKey];
    if (!p) continue;
    if (!p.front && !p.back) hidden.push(itemKey);
  }
  // Reconcile compounds/cautions/notes against zone presence: whichever isn't
  // placed lives in hidden so the picker can offer it.
  const finalPresent = new Set([
    ...allItemsInZones(baseline.front),
    ...allItemsInZones(baseline.back),
  ]);
  for (const candidate of ['compounds', 'cautions', 'notes']) {
    if (!finalPresent.has(candidate) && !hidden.includes(candidate)) {
      hidden.push(candidate);
    }
  }
  baseline.hidden = hidden;
  return baseline;
}

// Same reconciliation for the early-return path (no placement object).
export function reconcileNotesHidden(layout) {
  const present = new Set();
  layout.front.forEach(z => z.items.forEach(i => present.add(i)));
  layout.back.forEach(z => z.items.forEach(i => present.add(i)));
  const hidden = new Set(layout.hidden || []);
  for (const c of ['compounds', 'cautions', 'notes']) {
    if (present.has(c)) hidden.delete(c);
    else hidden.add(c);
  }
  layout.hidden = Array.from(hidden);
}

export function splitNotesZone(layout) {
  // Find the back-bottom zone (or any zone containing 'notes') and replace
  // 'notes' with ['compounds', 'cautions'] in-place.
  for (const z of layout.back) {
    const idx = z.items.indexOf('notes');
    if (idx >= 0) {
      z.items.splice(idx, 1, 'compounds', 'cautions');
      z.layoutMode = 'columns-3';
    }
  }
}

// Upgrade a persisted snapshot (boot restore or saved-label recall) to the
// current schema in place and return it. Mirrors the historical migration
// order main.js accreted from v0.8 through v1.0; keep additions appended and
// dated so the sequence stays readable as a history.
export function normalizeState(initial, ctx) {
  const { templates, defaultTemplateId, parchmentTextures = [] } = ctx;
  const defaults = ctx.defaultState(templates, defaultTemplateId);

  // Template + size validation. An unknown or missing templateId (retired
  // template) falls back to the default. Only the id is corrected here; the
  // layout logic below decides whether to keep a v0.9+ layout (state-owned,
  // renders fine regardless of template identity) or migrate an older shape.
  // Deliberately NOT templatePatch: that re-seeds layout, which would clobber
  // a pre-v0.9 placement/notesSplit signal before migrateLayoutFrom reads it.
  if (!initial.templateId || !templates[initial.templateId]) {
    initial.templateId = defaultTemplateId;
  }
  const tmpl = templates[initial.templateId];
  if (!initial.sizeId || !tmpl.sizes.find(s => s.id === initial.sizeId)) {
    initial.sizeId = tmpl.defaultSize;
  }

  for (const k of ['backEnabled', 'descFull', 'historicUses', 'compounds', 'cautions', 'pairings']) {
    if (typeof initial[k] === 'undefined') initial[k] = defaults[k];
  }
  if (typeof initial.nutrition === 'string' && !initial.compounds) {
    initial.compounds = initial.nutrition;
  }
  if (typeof initial.icon === 'undefined') initial.icon = defaults.icon;

  // The label's text fields reach the page as text, so a stored object drew
  // "[object Object]" on the label. Every input here writes a string; any
  // other value can only come from a hand-edited or damaged entry, and it
  // loads as an empty field.
  for (const k of LABEL_TEXT_FIELDS) {
    if (typeof initial[k] !== 'string') initial[k] = '';
  }

  // Accent and shopColor render straight into a style attribute
  // (render.js herb-name/latin/props/description/rune/shop/divider items) with
  // no escaping. Reject anything that isn't a bare hex color.
  if (!isHexColor(initial.accent)) {
    initial.accent = defaults.accent;
  }
  if (!isHexColor(initial.shopColor)) {
    initial.shopColor = defaults.shopColor;
  }

  // state.symbol resolves through ctx.symbolAliases and lands in
  // an unescaped src="data/symbols/<id>.png" attribute (render.js). 'none'
  // is the valid "no symbol" sentinel; anything else must be a known id or
  // alias. ctx.symbolIds is optional so a caller that hasn't wired the new
  // field yet (an older test harness) degrades to skipping the check rather
  // than throwing.
  if (ctx.symbolIds && initial.symbol !== 'none' && !ctx.symbolIds.has(initial.symbol)) {
    initial.symbol = defaults.symbol;
  }

  // v0.9 migration: state.layout owns zone composition. Old saved state may
  // carry state.placement (per-item front/back grid) and state.notesSplit
  // instead. Build state.layout from those signals + the canonical default,
  // then drop the retired fields.
  if (!initial.layout || !Array.isArray(initial.layout.front)) {
    initial.layout = migrateLayoutFrom(initial, defaults, ctx);
  } else if (!isWellFormedLayout(initial.layout)) {
    // A v0.9+ layout whose back side or a zone is malformed
    // cannot be repaired item by item, so it takes the default layout.
    initial.layout = ctx.defaultLayout(initial.templateId, templates, defaultTemplateId);
  } else {
    // Already on v0.9 shape - just ensure hidden array exists.
    if (!Array.isArray(initial.layout.hidden)) initial.layout.hidden = [];
  }
  // An entry that is neither a key nor a { key } object is
  // dropped from the hidden rail; the zone loop below does the same in zones.
  initial.layout.hidden = initial.layout.hidden.filter(isItemEntry);
  delete initial.placement;
  delete initial.notesSplit;

  // v0.11 backfill: section titles, custom items, layout presets, border style.
  if (!initial.sectionTitles || typeof initial.sectionTitles !== 'object') {
    initial.sectionTitles = { ...ctx.DEFAULT_SECTION_TITLES };
  } else {
    // Add any new default keys that didn't exist when this state was saved.
    // A title that is not a string takes the default title, the same as a
    // missing one.
    for (const k of Object.keys(ctx.DEFAULT_SECTION_TITLES)) {
      if (typeof initial.sectionTitles[k] !== 'string') initial.sectionTitles[k] = ctx.DEFAULT_SECTION_TITLES[k];
    }
  }
  if (!Array.isArray(initial.customItems))   initial.customItems = [];
  if (!Array.isArray(initial.layoutPresets)) initial.layoutPresets = [];
  // Each element is checked as well as the array. render.js looks a custom
  // item up by id and draws its title and body; a user preset's layout goes
  // straight into state.set on recall. A malformed element is dropped, and a
  // sound preset's zones get the same repair as the live layout below.
  initial.customItems = normalizeCustomItems(initial.customItems);
  initial.layoutPresets = normalizeLayoutPresets(initial.layoutPresets, ctx);
  if (typeof initial.borderStyle !== 'string') initial.borderStyle = 'celtic';
  // v0.14: illustration override field. Default null = auto-match.
  // A non-null value lands in an unescaped
  // src="data/illustrations/<keyword>.png" attribute (render.js), so it must
  // be a known library keyword. ctx.illustrationKeywords is optional for the
  // same reason ctx.symbolIds is above.
  if (initial.illustration === undefined) initial.illustration = null;
  if (initial.illustration !== null && ctx.illustrationKeywords) {
    if (typeof initial.illustration !== 'string' || !ctx.illustrationKeywords.has(initial.illustration)) {
      initial.illustration = null;
    }
  }
  // v0.14.2: preview-collapse persistence. Both open on first load.
  if (!initial.previewCollapse || typeof initial.previewCollapse !== 'object') {
    initial.previewCollapse = { front: false, back: false };
  }
  if (typeof initial.previewCollapse.front !== 'boolean') initial.previewCollapse.front = false;
  if (typeof initial.previewCollapse.back  !== 'boolean') initial.previewCollapse.back  = false;
  // The print page preview starts collapsed, including for a save older
  // than the preview.
  if (typeof initial.previewCollapse.sheet !== 'boolean') initial.previewCollapse.sheet = true;

  // Sheet printing (2026-12-04). A save older than these fields prints as it
  // did: one copy, US Letter, no stock.
  initial.printCopies = normalizePrintCopies(initial.printCopies, ctx);
  initial.printPage = normalizePrintPage(initial.printPage, ctx);

  // v0.11: backfill zone.align (default 'center') on any pre-existing layout.
  // An item entry can be an object { key, color?, glow? }
  // (render.js normalizeItem); color and glow land in the same unescaped
  // style attributes as accent/shopColor above, so the same pattern applies.
  // A field that fails it is dropped rather than defaulted: render.js's
  // instanceColor/instanceGlow already fall back to state.accent / no glow
  // when the field is absent, which is the correct per-item default.
  // The same rule for the zone fields zoneHtml interpolates.
  // An align outside the designer's three becomes 'center'; a layoutMode
  // outside ctx.zoneLayoutModes becomes 'stack'; a width that is not a
  // number from 1 to 100 becomes 100. Each replacement is what render.js
  // already drew for a missing field. ctx.zoneLayoutModes is optional for
  // the same reason ctx.symbolIds is above.
  repairLayout(initial.layout, ctx);

  // v0.8.3: validate parchmentTexture against the manifest. Old saved states
  // may reference 'gradient' (retired) or a slot id that no longer exists
  // after re-sorting; reset those to the default (parchment-01 / lightest).
  const validIds = new Set(parchmentTextures.map(t => t.id));
  if (!validIds.has(initial.parchmentTexture)) {
    initial.parchmentTexture = parchmentTextures[0]?.id ?? 'parchment-01';
  }

  // v1.0.4: enforce the runes-length-3 invariant the renderer and editor
  // assume. Pad short/absent arrays from the defaults, truncate long ones.
  if (!Array.isArray(initial.runes)) initial.runes = [];
  initial.runes = initial.runes.slice(0, 3).map(r => ({
    c: r && typeof r.c === 'string' ? r.c : '',
    m: r && typeof r.m === 'string' ? r.m : '',
    ...(r && typeof r.n === 'string' ? { n: r.n } : {}),
  }));
  while (initial.runes.length < 3) initial.runes.push({ ...defaults.runes[initial.runes.length] });

  // shopColor stopped
  // reaching the printed label. A saved label whose owner had picked a header
  // colour other than the old default was showing that colour on the label
  // too, so the one-time migration carries it onto the front shop chip as a
  // per-instance colour, which is the field render.js now reads. Runs once:
  // the flag rides in the saved state afterwards.
  if (initial.__shopColorSplit !== true) {
    const OLD_HEADER_DEFAULT = '#E8C172';
    const picked = isHexColor(initial.shopColor)
      && initial.shopColor.toLowerCase() !== OLD_HEADER_DEFAULT.toLowerCase();
    if (picked) {
      for (const side of ['front', 'back']) {
        for (const z of (initial.layout?.[side] ?? [])) {
          z.items = (z.items ?? []).map(it => {
            const key = typeof it === 'string' ? it : it?.key;
            if (key !== 'shop') return it;
            const obj = typeof it === 'string' ? { key: it } : { ...it };
            if (!obj.color) obj.color = initial.shopColor;
            return obj;
          });
        }
      }
    }
    initial.__shopColorSplit = true;
  }

  return initial;
}
