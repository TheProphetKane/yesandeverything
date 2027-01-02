// main.js - bootstrap. Wires data -> state -> editor + saved-labels -> preview.
//
// Cache-bust: src/boot.js reads the build stamp from its own ?v= URL, sets
// window.__APOTHECARY_BUILD, then imports this file. We propagate that stamp to
// every dynamic import so each module URL changes on every release; Cloudflare's
// edge cache can't serve a stale module graph after a deploy.

const V = "?v=" + (typeof window !== "undefined" && window.__APOTHECARY_BUILD ? window.__APOTHECARY_BUILD : "0");

const [
  stateMod,
  renderMod,
  editorMod,
  shopMod,
  savedMod,
  savedLabelsMod,
  lookupMod,
  persistMod,
  exportPngMod,
  migrateMod,
  symbolsMod,
  themesMod,
  texturesMod,
  templatesMod,
  autofitMod,
  printMod,
  truncateMod,
  suggestMod,
  resolveIllustrationMod,
  swatchesMod,
  parchmentMeansMod,
  sheetLayoutMod,
  failureNoticeMod,
] = await Promise.all([
  import("./state.js" + V),
  import("./render.js" + V),
  import("./ui/editor.js" + V),
  import("./ui/shop-name.js" + V),
  import("./ui/saved-labels-ui.js" + V),
  // v1.1.9: saved-labels.js used to be reached only via a static import inside
  // saved-labels-ui.js, so it never got a ?v= URL. Loading it here and
  // forwarding its exports via ctx closes that gap, along with migrate.js's
  // static import of state.js and state.js's static import of
  // label-templates.js.
  import("./util/saved-labels.js" + V),
  import("./util/lookup.js" + V),
  import("./util/persist.js" + V),
  import("./util/export-png.js" + V),
  import("./util/migrate.js" + V),
  import("../data/symbols.js" + V),
  import("../data/themes.js" + V),
  import("../data/textures.js" + V),
  import("../data/label-templates.js" + V),
  // v1.1.6: these three used to be reached only via static imports inside
  // render.js/editor.js, so they never got a ?v= URL and (label-templates.js's
  // resolveSize export) doubled as a second, un-versioned module instance
  // alongside this dynamic one. Loading them here and forwarding via ctx
  // closes that gap.
  import("./util/autofit.js" + V),
  import("./util/print.js" + V),
  import("./util/truncate.js" + V),
  // Extracted from editor.js's autocomplete scoring so
  // it could be unit-tested; forwarded per the same cache-bust contract as
  // the block above rather than statically imported into editor.js.
  import("./util/suggest.js" + V),
  // The botanical-illustration
  // resolution order, shared with editor.js's illustration picker via its
  // own dynamic-import graph so both call sites run the same chain.
  import("./util/resolve-illustration.js" + V),
  // The editor's preset colours, kept in data so the contrast check reads them.
  import("../data/swatches.js" + V),
  // Each parchment's mean colour, which the renderer's ink floor reads.
  import("../data/parchment-means.js" + V),
  // Paper sizes, label-stock presets, and the copy cap, for the saved-state
  // check below. render.js and editor.js load the same versioned address, so all
  // three share one instance.
  import("./util/sheet-layout.js" + V),
  // The status-line wording for a thrown error, an unhandled rejection, a
  // security policy refusal, or a label image that failed to load.
  import("./util/failure-notice.js" + V),
]);

const { createState, defaultState, defaultLayout, templatePatch, makeZone, ZONE_LAYOUT_MODES, ZONE_WIDTHS, DEFAULT_SECTION_TITLES } = stateMod;
const { render, flushPrintStage, ITEM_LABELS, ALL_ITEM_KEYS, BORDER_STYLES, BORDER_STYLE_LABELS } = renderMod;
const { mountEditor } = editorMod;
const { mountShopName } = shopMod;
const { mountSavedLabels } = savedMod;
const { listSaved, saveLabel, loadLabel, deleteLabel, duplicateLabel, renameLabel, configure: configureSavedLabels } = savedLabelsMod;
const { makeLookup } = lookupMod;
const { loadState, saveState, clearState, createAutosave, notifyStorageError, otherTabChange, sameLabel, autosaveWanted } = persistMod;
const { exportPng } = exportPngMod;
const { normalizeState } = migrateMod;
const { SYMBOL_LABELS, SYMBOL_ALIASES } = symbolsMod;
const { THEMES } = themesMod;
// Each slot carries its mean colour, so render.js can find the colour behind
// the label text without a second lookup (src/util/ink.js).
const PARCHMENT_TEXTURES = texturesMod.PARCHMENT_TEXTURES.map(
  t => ({ ...t, mean: parchmentMeansMod.PARCHMENT_MEANS[t.id] ?? null }));
const { TEMPLATES, DEFAULT_TEMPLATE_ID, resolveSize } = templatesMod;
const { autofitText } = autofitMod;
const { printLabel } = printMod;
const { truncateAtWordBoundary } = truncateMod;
const { rankSuggestions } = suggestMod;
const { resolveIllustration } = resolveIllustrationMod;
const { ACCENT_SWATCHES, ITEM_COLOR_PRESETS, ITEM_GLOW_PRESETS } = swatchesMod;
const { PAPER_SIZES, STOCK_PRESETS, COPIES_MAX } = sheetLayoutMod;
const { installFailureListeners } = failureNoticeMod;

// No error, unhandledrejection or securitypolicyviolation listener existed,
// so a failure after startup showed nothing but a console line. Each one now
// becomes a sentence broadcast as yaa:failure, which the editor writes to its
// status line. Installed before main() runs so a failure while the data loads
// is caught too; main() holds those until the editor mounts.
installFailureListeners({ win: window, doc: document }, (text) => {
  document.dispatchEvent(new CustomEvent('yaa:failure', { detail: { text } }));
});

// v1.1.9: inject persist.js's notifyStorageError into saved-labels.js instead
// of letting saved-labels.js statically import persist.js itself (same
// cache-bust reasoning as above).
configureSavedLabels({ notifyStorageError });

async function loadJson(path) {
  const res = await fetch(path + V);
  if (!res.ok) throw new Error(`Failed to load ${path}: ${res.status}`);
  return res.json();
}

async function main() {
  const [herbDB, runes, aliasMap, runeMeanings, illustrationsManifest, herbToIllustration] = await Promise.all([
    loadJson('data/herbs.json'),
    loadJson('data/runes.json'),
    loadJson('data/aliases.json'),
    loadJson('data/rune-meanings.json'),
    loadJson('data/illustrations.json'),
    loadJson('data/herb-to-illustration.json'),
  ]);
  const illustrations = illustrationsManifest.illustrations || [];
  const herbAutoMatch = herbToIllustration.autoMatch || {};
  const herbCategoryFallback = herbToIllustration.categoryFallback || {};

  const lookupHerb = makeLookup(herbDB, aliasMap);

  // Saved-state migration + backfill lives in src/util/migrate.js (v1.1.0)
  // so boot restore, saved-label recall, and test-migration.mjs all run the
  // same shipped code. normalizeState upgrades any prior schema in place.
  const migrateCtx = {
    templates: TEMPLATES,
    defaultTemplateId: DEFAULT_TEMPLATE_ID,
    parchmentTextures: PARCHMENT_TEXTURES,
    // v1.1.9: forwarded so migrate.js doesn't need a static import of
    // state.js. Keeps the v0.8.0 cache-bust contract intact.
    defaultState, defaultLayout, DEFAULT_SECTION_TITLES,
    // Known-good id sets so normalizeState can reject a symbol
    // or illustration value that didn't come from the app's own pickers
    // before it ever reaches render.js's unescaped src="..." attributes.
    symbolIds: new Set([...Object.keys(SYMBOL_LABELS), ...Object.keys(SYMBOL_ALIASES), 'none']),
    illustrationKeywords: new Set(illustrations.map(i => i.keyword)),
    // The zone layout modes the renderer styles, so a tampered
    // layoutMode never reaches zoneHtml's class attribute.
    zoneLayoutModes: ZONE_LAYOUT_MODES,
    // The known paper and stock ids, and the copy cap, so a tampered or
    // retired page setting falls back to one copy on US Letter.
    paperSizes: PAPER_SIZES, stockPresets: STOCK_PRESETS, copiesMax: COPIES_MAX,
  };
  // The flush was exported in v1.1.14 and
  // never called. These two wrappers are its only call sites; the editor gets
  // them under the same names it always had.
  const printLabelFresh = () => { flushPrintStage(); printLabel(); };
  const exportPngFresh = (filename, opts) => { flushPrintStage(); return exportPng(filename, opts); };

  // The editor's status line starts listening for yaa:storage-error inside
  // mountEditor, below. loadState runs first, so a boot-time read failure,
  // the one that matters most, used to fire into nothing and the person never
  // saw the warning. Hold what fires before the editor mounts and replay it
  // after.
  // yaa:failure from the listeners installed above gets the same hold.
  const earlyStorageErrors = [];
  const holdStorageError = (e) => earlyStorageErrors.push(e.detail);
  document.addEventListener('yaa:storage-error', holdStorageError);
  const earlyFailures = [];
  const holdFailure = (e) => earlyFailures.push(e.detail);
  document.addEventListener('yaa:failure', holdFailure);

  const persisted = loadState();
  const initial = normalizeState(persisted ?? defaultState(TEMPLATES, DEFAULT_TEMPLATE_ID, herbDB), migrateCtx);

  const state = createState(initial);

  mountShopName(document.querySelector('[data-shop-name]'), state);

  const savedMount = document.querySelector('[data-saved-labels]');
  // v1.1.0: recalled snapshots run through the same normalizeState as boot,
  // so a label saved before v0.9 (no state.layout) no longer loads blank.
  // v1.1.9: the saved-labels CRUD functions are forwarded here too, so
  // saved-labels-ui.js doesn't need a static import of saved-labels.js
  // (cache-bust contract).
  if (savedMount) mountSavedLabels(savedMount, state, {
    listSaved, saveLabel, loadLabel, deleteLabel, duplicateLabel, renameLabel,
    normalize: (snap) => normalizeState(snap, migrateCtx),
    mergeLayoutPresets: migrateMod.mergeLayoutPresets,
    // The editor's status line offers the replaced label back (editor.js).
    onLoaded: (before, name) => document.dispatchEvent(
      new CustomEvent('yaa:label-loaded', { detail: { before, name } })),
  });

  mountEditor(document.querySelector('[data-editor]'), {
    state, lookupHerb, runes, herbDB, aliasMap, runeMeanings,
    symbolLabels: SYMBOL_LABELS,
    templates: TEMPLATES,
    defaultTemplateId: DEFAULT_TEMPLATE_ID,
    parchmentTextures: PARCHMENT_TEXTURES,
    // v0.11.1: forwarded so editor.js doesn't need static imports of upstream
    // modules. Keeps the v0.8.0 cache-bust contract intact.
    ITEM_LABELS, ALL_ITEM_KEYS, BORDER_STYLES, BORDER_STYLE_LABELS,
    makeZone, ZONE_LAYOUT_MODES, ZONE_WIDTHS, defaultLayout, templatePatch, DEFAULT_SECTION_TITLES,
    isWellFormedLayout: migrateMod.isWellFormedLayout,
    // v0.14: illustration library + auto-match table for the picker UI.
    illustrations, herbAutoMatch, herbCategoryFallback,
    // v1.1.0: PNG export handler, forwarded per the cache-bust contract.
    // Both act on the
    // print-stage, which is built only on a flush, so each flushes first and
    // reads the stage the current state built.
    exportPng: exportPngFresh,
    // v1.1.6: forwarded per the cache-bust contract. Do not add these back as
    // static imports in editor.js.
    printLabel: printLabelFresh, truncateAtWordBoundary,
    // Forwarded per the same contract. Do not add this
    // back as a static import in editor.js.
    rankSuggestions,
    ACCENT_SWATCHES, ITEM_COLOR_PRESETS, ITEM_GLOW_PRESETS,
    // Reset clears the label's fields. The layout presets are the person's,
    // so they stay (migrate.js mergeLayoutPresets). It hands back a copy of
    // the label as it stood, which the editor's Undo gives to onUndoReset.
    onReset: () => {
      const before = structuredClone(state.get());
      const presets = migrateMod.mergeLayoutPresets(before.layoutPresets, []);
      clearState();
      state.set({ ...defaultState(TEMPLATES, DEFAULT_TEMPLATE_ID, herbDB), layoutPresets: presets });
      return before;
    },
    // Puts the label a Reset or a Load replaced back. Presets saved since the reset stay,
    // and the autosave writes the restored label back to storage.
    onUndoReset: (before) => {
      if (!before || typeof before !== 'object') return;
      state.set({ ...before, layoutPresets: state.get().layoutPresets });
    },
    // Loads the label another tab saved last, through the same normalizeState
    // as boot. The layout presets follow the saved-label rule: the list here
    // stays and the other tab's can only add to it, so a preset saved in this
    // tab is not lost with the label it replaces. Returns a copy of the label
    // it replaced, for the status line's Undo, or null when the stored entry
    // is gone or unreadable.
    // The offers on the status line (Undo, Load that version) last until the
    // label changes. Folding a preview panel changes nothing on it.
    sameLabel,
    onLoadOtherTab: () => {
      const stored = loadState();
      if (!stored) return null;
      const before = structuredClone(state.get());
      const next = normalizeState(stored, migrateCtx);
      next.layoutPresets = migrateMod.mergeLayoutPresets(before.layoutPresets, next.layoutPresets);
      state.set(next);
      return before;
    },
  });

  // Another tab saving a different label fires a storage event here. The
  // status line says so once, and again only after this tab is edited.
  let otherTabNoticed = false;
  let noticedAgainst = state.get();
  state.subscribe((s) => {
    if (sameLabel(noticedAgainst, s)) return;
    noticedAgainst = s;
    otherTabNoticed = false;
  });
  window.addEventListener('storage', (e) => {
    if (otherTabNoticed || !otherTabChange(e, state.get())) return;
    otherTabNoticed = true;
    document.dispatchEvent(new CustomEvent('yaa:other-tab'));
  });
  document.removeEventListener('yaa:storage-error', holdStorageError);
  for (const detail of earlyStorageErrors) {
    document.dispatchEvent(new CustomEvent('yaa:storage-error', { detail }));
  }
  document.removeEventListener('yaa:failure', holdFailure);
  for (const detail of earlyFailures) {
    document.dispatchEvent(new CustomEvent('yaa:failure', { detail }));
  }

  const previewMount = document.querySelector('[data-preview]');
  const printStageMount = document.querySelector('[data-print-stage]');
  const printPreviewMount = document.querySelector('[data-print-preview]');
  // The @page rule has to follow the chosen paper, and a rule in a stylesheet
  // cannot read state. render.js writes it into this one element, appended
  // after the stylesheets so it wins over the fallback rule in label.css.
  const pageRuleMount = document.createElement('style');
  pageRuleMount.dataset.printPageRule = '';
  document.head.appendChild(pageRuleMount);
  const ctx = {
    templates: TEMPLATES,
    themes: THEMES,
    parchmentTextures: PARCHMENT_TEXTURES,
    symbolAliases: SYMBOL_ALIASES,
    // v0.14: illustration library + per-herb auto-match.
    illustrations,
    herbAutoMatch,
    herbCategoryFallback,
    // v0.14.2: hook for render.js to update preview-collapse state.
    setPreviewCollapse(next) {
      state.set({ previewCollapse: next });
    },
    // v1.1.6: forwarded per the cache-bust contract. Do not add these back as
    // static imports in render.js.
    autofitText, resolveSize,
    // Shared botanical-illustration
    // resolution order, same instance the illustration picker uses.
    resolveIllustration,
  };
  function paint(s) {
    render(s, { preview: previewMount, printStage: printStageMount, printPreview: printPreviewMount, pageRule: pageRuleMount }, ctx);
  }
  state.subscribe(paint);
  paint(state.get());

  // v0.16.3: re-paint only when the viewport WIDTH changes. The preview scale
  // depends on width alone (previewScaleFor in render.js). Mobile browsers fire
  // resize on every scroll as the URL bar shows and hides, which changes only
  // the height; repainting the whole preview on each of those events fought the
  // scroll gesture and made the page feel unscrollable. Skip height-only
  // resizes; still debounce real width changes so a desktop drag doesn't thrash.
  let resizeTimer = null;
  let lastViewportW = typeof window !== 'undefined' ? window.innerWidth : 0;
  window.addEventListener('resize', () => {
    if (window.innerWidth === lastViewportW) return;
    lastViewportW = window.innerWidth;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => paint(state.get()), 80);
  });
  window.addEventListener('orientationchange', () => {
    // Sync the width snapshot so the resize event that accompanies an
    // orientation flip doesn't schedule a second, redundant repaint.
    lastViewportW = window.innerWidth;
    paint(state.get());
  });

  // v0.16: save indicator flashes when the autosave writes. The CSS class
  // drives the visual; the textContent drives the screen-reader announcement
  // through the aria-live node. Both run here, on actual saves only - not on
  // every state change - so pure UI repaints (preview collapse, etc.) don't
  // spam timers or announcements.
  const saveIndicator = document.querySelector('[data-save-indicator]');
  const saveIndicatorText = saveIndicator?.querySelector('.app-status-text');
  // A failed write turns the header to "Not saved" and it stays that way, so
  // the warning outlives the status line message that a later one replaces.
  // The next write that reaches storage flashes it back to "Saved".
  let saveIndicatorTimer = null;
  function showSaveResult(kept) {
    if (!saveIndicator) return;
    clearTimeout(saveIndicatorTimer);
    const setText = (t) => {
      if (saveIndicatorText && saveIndicatorText.textContent !== t) saveIndicatorText.textContent = t;
    };
    if (!kept) {
      saveIndicator.classList.remove('is-saving');
      saveIndicator.classList.add('is-failed');
      setText('Not saved');
      return;
    }
    saveIndicator.classList.remove('is-failed');
    saveIndicator.classList.add('is-saving');
    setText('Saving');
    saveIndicatorTimer = setTimeout(() => {
      saveIndicator.classList.remove('is-saving');
      setText('Saved');
    }, 1100);
  }
  const autosave = createAutosave((s) => {
    const kept = saveState(s);
    showSaveResult(kept);
    return kept;
  });
  // Only a change that owes storage a write queues one (persist.js
  // autosaveWanted), so folding a panel in a tab holding an older label
  // leaves the newer label another tab saved in place.
  // The stored label is read back through normalizeState, as at startup.
  const readBack = (stored) => normalizeState(stored, migrateCtx);
  let autosavedFrom = state.get();
  state.subscribe((s) => {
    const prev = autosavedFrom;
    autosavedFrom = s;
    if (autosaveWanted(prev, s, readBack)) autosave.queue(s);
  });

  document.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest('.btn-primary, .btn-secondary, .btn-ghost');
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    btn.style.setProperty('--ripple-x', `${((e.clientX - rect.left) / rect.width) * 100}%`);
    btn.style.setProperty('--ripple-y', `${((e.clientY - rect.top) / rect.height) * 100}%`);
  });

  // v0.16: global keyboard shortcuts.
  //   ?               -> open the shortcut help dialog
  //   Esc             -> close any open popover or open dialog
  //   Ctrl/Cmd + P    -> print. The browser opens the dialog itself; the
  //                      capture-phase listener below builds the out of date
  //                      print stage first, so the dialog reads the
  //                      stage the current state built.
  //   Ctrl/Cmd + K    -> focus the herb search input
  //   Ctrl/Cmd + S    -> force an immediate persist + flash save indicator
  //   Alt + 1..4      -> toggle Content / Style / Layout / Output sections
  const helpDialog = document.querySelector('[data-shortcut-help]');
  document.querySelector('[data-shortcut-toggle]')?.addEventListener('click', () => {
    if (helpDialog?.open) helpDialog.close();
    else helpDialog?.showModal();
  });
  document.querySelector('[data-shortcut-close]')?.addEventListener('click', () => {
    helpDialog?.close();
  });
  // Light dismiss: a click on the backdrop (the dialog element itself, outside
  // its content box) closes the dialog, matching Esc and the close button.
  helpDialog?.addEventListener('click', (e) => {
    if (e.target === helpDialog) helpDialog.close();
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && typeof e.key === 'string' && e.key.toLowerCase() === 'p') {
      flushPrintStage();
    }
  }, true);
  // A print started from the browser menu, or any other path
  // that skips both the Print button and Ctrl/Cmd+P, still fires
  // beforeprint before the page is laid out for paper. Flushing there means
  // every print reads the stage the current state built. A flush with
  // nothing queued does nothing, so a print that already flushed is fine.
  window.addEventListener('beforeprint', () => flushPrintStage());

  document.addEventListener('keydown', (e) => {
    const inField = e.target instanceof HTMLElement &&
      (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable);

    // ESC: cascading dismiss. Popovers first; then open dialog.
    if (e.key === 'Escape') {
      const popovers = document.querySelectorAll('.layout-color-popover, .layout-item-picker, .layout-move-popover');
      if (popovers.length) {
        popovers.forEach(p => p.remove());
        e.preventDefault();
        return;
      }
      if (helpDialog?.open) {
        helpDialog.close();
        e.preventDefault();
        return;
      }
    }

    if (e.key === '?' && !inField) {
      if (helpDialog?.open) helpDialog.close();
      else helpDialog?.showModal();
      e.preventDefault();
      return;
    }

    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === 'k' || e.key === 'K')) {
      const herb = document.getElementById('herbName');
      // A closed section hides its fields from focus, so open Content first.
      const sec = herb && herb.closest('.ed-section');
      if (sec && !sec.classList.contains('ed-section--open')) sec.querySelector('.ed-section-head')?.click();
      if (herb) { herb.focus(); herb.select(); }
      e.preventDefault();
      return;
    }
    if (mod && (e.key === 's' || e.key === 'S')) {
      autosave.queue(state.get());
      autosave.flush();
      e.preventDefault();
      return;
    }

    if (e.altKey && /^[1-4]$/.test(e.key)) {
      const idx = parseInt(e.key, 10) - 1;
      const sections = document.querySelectorAll('.ed-section');
      const sec = sections[idx];
      if (sec) {
        const open = sec.classList.toggle('ed-section--open');
        const head = sec.querySelector('.ed-section-head');
        head?.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      e.preventDefault();
    }
  });

  // v0.16: auto-grow textareas as the user types. Most apps have it; we
  // didn't until now.
  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLTextAreaElement)) return;
    if (!el.classList.contains('field-input') && !el.classList.contains('custom-item-body')) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 360) + 'px';
  });

  // v0.16: outside-click dismisses any open color popover or item picker
  // even if their internal dismisser hasn't wired yet (defensive).
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;
    if (t.closest('.layout-color-popover, [data-color-pick], [data-glow-pick]')) return;
    document.querySelectorAll('.layout-color-popover').forEach(p => p.remove());
  }, true);

  // v0.16: window-visibility persist guard. When the user backgrounds the
  // tab on mobile, write a waiting edit at once so iOS Safari's aggressive page
  // freezing doesn't drop it. With no edit waiting it writes nothing: another
  // tab may have saved a newer label since, and only an edit here replaces it.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') autosave.flush();
  });

}

main().catch(err => {
  console.error('Apothecary label creator failed to start:', err);
  // Build the failure screen with textContent, never innerHTML: error text can
  // echo request URLs and other unescaped input.
  const wrap = document.createElement('div');
  // The literal was #C4580A, which is what
  // --warn holds in styles/base.css. Two copies of one colour drift the day the
  // token moves, and this screen is the one nobody looks at until it matters.
  wrap.style.cssText = 'padding:20px; font-family:monospace; color:var(--warn);';
  const headline = document.createElement('p');
  headline.style.cssText = 'margin:0 0 12px; font-weight:700;';
  headline.textContent = 'The label designer failed to start. Reload the page to retry; details below.';
  const detail = document.createElement('pre');
  detail.style.cssText = 'margin:0; white-space:pre-wrap;';
  detail.textContent = err && (err.stack || err.message) || String(err);
  wrap.append(headline, detail);
  document.body.replaceChildren(wrap);
});
