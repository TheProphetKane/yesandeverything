// state.js - tiny observable store + layout schema.
//
// Single source of truth for the editor. The render layer reads from get();
// the editor writes via set(); both subscribe for updates.
//
// v0.9: layout authority moved from template descriptors into state.layout.
//   { front: [zone, ...], back: [zone, ...], hidden: ['item-key', ...] }
// Each zone:
//   { id, layoutMode: 'stack'|'row'|'columns-2'|'columns-3', width: 25..100,
//     items: ['item-key', ...] }
// The renderer iterates state.layout[side] zones in order. Items in `hidden`
// render nowhere; that's the new "hide this field" mechanism.
//
// The previous `state.placement` (per-item front/back checkbox grid) and the
// `state.notesSplit` flag are retired. main.js migrates old saved state forward
// by reading those plus the template's seed zones to build state.layout.

// Deliberately no static import of data/label-templates.js. main.js loads
// that module dynamically with a cache-busted URL; a static import here would
// pull in a second, un-versioned instance that can serve stale data after a
// deploy (cache-bust contract, PROJECT_SPEC 3.1).
// Every function below that needs the template registry takes it as a param
// instead, sourced from a caller who already holds the versioned copy.

export function createState(initial) {
  let state = structuredClone(initial);
  const listeners = new Set();

  function get() { return state; }

  function set(patch) {
    state = { ...state, ...patch };
    notify();
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function notify() {
    for (const fn of listeners) {
      try {
        fn(state);
      } catch (err) {
        // A throwing subscriber (usually the render/paint listener) used to
        // freeze the preview with nothing on screen and nothing but a
        // console line, which the user never sees.
        // Mirror src/util/persist.js's yaa:storage-error broadcast so the
        // editor status line can say something instead of going silent.
        console.error('state listener failed:', err);
        if (typeof document !== 'undefined') {
          document.dispatchEvent(new CustomEvent('yaa:render-error', {
            detail: { error: err && err.name ? err.name : 'RenderError', message: err && err.message ? err.message : String(err) },
          }));
        }
      }
    }
  }

  return { get, set, subscribe };
}

// --- Layout shape helpers ---------------------------------------------------

export const ZONE_LAYOUT_MODES = ['stack', 'row', 'columns-2', 'columns-3'];
export const ZONE_WIDTHS       = [25, 33, 50, 66, 75, 100];

let zoneIdCounter = 0;
export function makeZoneId(prefix = 'zone') {
  zoneIdCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${zoneIdCounter}`;
}

export function makeZone({ id, layoutMode = 'stack', width = 100, align = 'center', items = [] } = {}) {
  return {
    id: id ?? makeZoneId(),
    layoutMode,
    width,
    align,
    items: [...items],
  };
}

// Default factory: derives state.layout from the template descriptor's
// zones/backZones seeds (v1.0.4). Previously this function hardcoded a copy of
// the apothecary zones and the descriptor arrays were a dead fallback that had
// to be kept mirrored by hand; deriving makes the descriptor the single source,
// so a second template is a registry-only add.
export function defaultLayout(templateId, templates, defaultTemplateId) {
  const id = templateId && templates[templateId] ? templateId : defaultTemplateId;
  const tmpl = templates[id] ?? templates[defaultTemplateId];
  const seedZones = (seeds) => (seeds ?? []).map(z => makeZone({
    id: z.id, layoutMode: z.layoutMode, width: z.width, align: z.align, items: z.items,
  }));
  const layout = {
    front: seedZones(tmpl.zones),
    back:  seedZones(tmpl.backZones),
    hidden: [],
  };
  // The section fields the seed leaves unplaced start hidden so the Layout
  // Designer's picker can offer them (same trio reconcileNotesHidden governs).
  const present = new Set();
  for (const side of ['front', 'back']) {
    layout[side].forEach(z => z.items.forEach(i => present.add(typeof i === 'string' ? i : i.key)));
  }
  for (const c of [...(tmpl.hiddenSeed ?? []), 'compounds', 'cautions', 'notes']) {
    if (!present.has(c) && !layout.hidden.includes(c)) layout.hidden.push(c);
  }
  return layout;
}

// v1.0.4: template switch as a state patch. Re-seeds layout + size from the
// target descriptor; returns null for an unknown id so callers can fall back.
// The template picker in editor.js applies it through state.set; covered by
// test-migration.mjs TEST 7. Not used during normalizeState on purpose: re-seeding
// layout there would clobber a pre-v0.9 migration signal.
export function templatePatch(templateId, templates) {
  const tmpl = templates[templateId];
  if (!tmpl) return null;
  return { templateId, sizeId: tmpl.defaultSize, layout: defaultLayout(templateId, templates, templateId) };
}

// --- Section title defaults (v0.11) ----------------------------------------
// Per-section-card item, the canonical title text. Empty string = no title
// rendered. state.sectionTitles overrides these so users can rename or hide
// any section title without touching the renderer.

export const DEFAULT_SECTION_TITLES = {
  historic:        'Traditional Uses',
  notes:           'Notes',
  compounds:       'Compounds',
  cautions:        'Cautions',
  pairings:        'Pairings',
  'back-desc-full': '', // intentionally empty - the full description renders
                        // as a flowing paragraph by default. Users who want a
                        // section card around it can set a title here.
};

// --- Default state ---------------------------------------------------------

// The default label is the chamomile record
// and nothing else. The literal below is a copy of data/herbs.json's entry,
// kept so defaultState() works with no data loaded (tests, the migration
// harness); main.js passes the live herb table and the record wins. A test
// in test-data-integrity.mjs holds the copy to the record field for field,
// so it cannot drift again the way the v1.2.0 register sweep showed it had.
export const DEFAULT_HERB_ID = 'chamomile';

// The label fields a herb record supplies, in the shape state carries them.
// Mirrors the autofill mapping in src/ui/editor.js, minus the caps, which
// the record already respects.
export function herbFields(rec) {
  return {
    latin: rec.latin,
    props: rec.props,
    description: rec.desc,
    accent: rec.accent,
    symbol: rec.symbol,
    botanical: rec.botanical,
    runes: (rec.runes || []).map(r => ({ c: r.c, m: r.m })),
    descFull: rec.descFull ?? rec.desc,
    historicUses: rec.historicUses ?? '',
    compounds: rec.compounds ?? '',
    cautions: rec.cautions ?? '',
    pairings: rec.pairings ?? '',
  };
}

export const DEFAULT_HERB_LITERALS = {
  latin: 'Matricaria chamomilla',
  props: 'Healing · Sleep · Peace · Solar Magic',
  description: 'Sun-blessed and gentle. Heals the body, quiets the restless mind. The Celts drank it at dawn to greet the light.',
  accent: '#775819',
  symbol: 'solar-wheel',
  botanical: 'flower',
  runes: [
    { c: 'ᛚ', m: 'Healing Flow' },
    { c: 'ᛁ', m: 'Stillness & Peace' },
    { c: 'ᛜ', m: 'Inner Peace' },
  ],
  descFull: "Beloved of the sun and the hearth, chamomile heals the body and stills the restless mind. Ancient Celts honored it as a solar herb, drunk at dawn to greet the light. Sacred to Brigid; gathered on Imbolc for the year's hearth-fires.",
  historicUses: 'Druidic dawn-rite tea. Strewn on Beltane fires. Pressed into salves for sun-burned skin and into pillows for restless children.',
  compounds: 'Apigenin, bisabolol, chamazulene; flavonoids. Long held to quiet the nerves. Anti-inflammatory. Antispasmodic. Caffeine-free.',
  cautions: 'Ragweed (Asteraceae) allergy cross-reaction possible. Traditionally avoided in pregnancy, and not taken alongside other calming or blood-thinning remedies.',
  pairings: 'Honey · Lavender · Lemon balm · Vanilla',
};

export function defaultState(templates, defaultTemplateId, herbs = null) {
  const rec = herbs && herbs[DEFAULT_HERB_ID];
  const herb = rec ? herbFields(rec) : DEFAULT_HERB_LITERALS;
  return {
    __schemaVersion: 1,
    templateId: 'apothecary-3x1.5',
    sizeId: 'medium',
    shopName: "Lynn's Apothecary",
    herbName: 'Chamomile',
    icon: 'chamomile',
    ...structuredClone(herb),

    // Back-label fields ride in from the record above (descFull, historicUses,
    // compounds, cautions, pairings); the back itself starts closed.
    backEnabled: false,

    // v0.9: zone layout owned by state, not template.
    layout: defaultLayout(undefined, templates, defaultTemplateId),

    // v0.11: per-section title overrides + user-defined custom items +
    // border ornament style + saved layout presets.
    sectionTitles: { ...DEFAULT_SECTION_TITLES },
    customItems:   [],   // [{ id: 'custom-xxx', title, body }]
    layoutPresets: [],   // [{ id, name, layout, sectionTitles }]
    borderStyle:   'celtic',  // 'simple' | 'beveled' | 'celtic' | 'ornate'

    // v0.14: illustration override. null = auto-match herb name to a library
    // keyword (data/herb-to-illustration.json), else hide the slot. String =
    // explicit keyword from data/illustrations.json. Art resolves from
    // data/illustrations/<keyword>.png; there is no legacy fallback.
    illustration:  null,

    // v0.14.2: per-side preview collapse. Drives the wrapper around each
    // preview card in render.js. UI preference, persists across reloads.
    // The print page preview, drawn at print scale under the label preview,
    // starts collapsed, since it can hold a full sheet of copies.
    previewCollapse: { front: false, back: false, sheet: true },

    // Sheet printing. printCopies is how many copies one print lays out
    // (src/util/sheet-layout.js caps it). printPage holds the page settings
    // per label kind, { [templateId]: { paper, stock } }, so the jar label
    // and the tea label can each keep their own stock. A kind with no entry
    // prints on US Letter with no stock, the same page every label used
    // before these fields existed.
    printCopies: 1,
    printPage: {},

    parchmentTexture: 'parchment-01',
    // shopColor paints the dark editor header only. The printed shop name
    // takes the theme's own ink, or a per-instance colour set on the shop
    // chip in the layout designer (this gold read 1.17 to 1 against the parchment).
    shopColor: '#E8C172',
    __shopColorSplit: true,
  };
}
