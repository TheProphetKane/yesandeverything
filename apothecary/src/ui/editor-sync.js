// editor-sync.js - puts the stored label back into the editor's fields.
// Split out of editor.js. mountEditorSync takes the field elements and the
// helpers they need, and returns syncFromState with the two counters and
// swatch helpers the field listeners in editor.js also call. editor.js runs
// syncFromState once and subscribes it to the state, as before.
//
// Only reads the state and writes the form fields; it never writes the state
// and never touches the preview, which render() owns. sheetGeom, exactHerb,
// sourcesMarkup and esc travel in through deps rather than a static import
// (see editor.js's top-of-file note on why cross-module references travel
// through ctx/deps).
//
// test-editor-sheet.mjs lifts syncSheetControls and syncHerbSources out of
// this file's text and runs them against stand-in elements, so the names
// they read (copiesInput, printBtn, herbSources and the rest) stay as they are.

export function counterUpdate(input, counter, max) {
  const len = input.value.length;
  counter.textContent = `${len} / ${max}`;
  counter.classList.toggle('warn', len > max * 0.75);
}

export function mountEditorSync(els, state, deps) {
  const {
    herbInput, latinInput, propsInput, descInput, symbolSel, parchPicker, borderPicker,
    templateSel, sizeSel, colorPicker, swatchBox, runeChar, runeMean,
    backToggle, backFieldsBox, descFullInput, historicInput, compoundsInput, cautionsInput, pairingsInput,
    descCounter, descFullCounter, historicCounter, compoundsCounter, cautionsCounter, pairingsCounter,
    copiesInput, printBtn, stockSel, paperSel, sheetSummary, herbSources,
  } = els;
  const { templates, tmpl, fillSizes, sheetGeom, exactHerb, sourcesMarkup, herbDB, aliasMap, esc } = deps;

  function syncFromState() {
    const s = state.get();
    herbInput.value  = s.herbName;
    latinInput.value = s.latin;
    propsInput.value = s.props;
    descInput.value  = s.description;
    symbolSel.value  = s.symbol;
    const currentParch = s.parchmentTexture ?? 'gradient';
    parchPicker.querySelectorAll('.parchment-tile').forEach(tile => {
      tile.classList.toggle('is-selected', tile.dataset.parchmentId === currentParch);
      tile.setAttribute('aria-checked', tile.dataset.parchmentId === currentParch ? 'true' : 'false');
    });
    borderPicker.querySelectorAll('.border-tile').forEach(tile => {
      tile.classList.toggle('is-selected', tile.dataset.borderStyle === (s.borderStyle ?? 'celtic'));
      tile.setAttribute('aria-checked', tile.dataset.borderStyle === (s.borderStyle ?? 'celtic') ? 'true' : 'false');
    });
    templateSel.value = s.templateId;
    fillSizes(s.templateId);
    sizeSel.value    = s.sizeId;
    syncSheetControls(s);
    syncHerbSources(s);
    colorPicker.value = s.accent;
    // normalizeState pads runes to exactly 3, but guard anyway: a malformed
    // snapshot reaching here must not throw and take the whole sync down.
    const runes = Array.isArray(s.runes) ? s.runes : [];
    for (let i = 0; i < 3; i++) {
      runeChar[i].value = runes[i]?.c ?? '';
      runeMean[i].value = runes[i]?.m ?? '';
    }
    backToggle.checked = !!s.backEnabled;
    backFieldsBox.hidden = !s.backEnabled;
    descFullInput.value  = s.descFull ?? '';
    historicInput.value  = s.historicUses ?? '';
    compoundsInput.value = s.compounds ?? '';
    cautionsInput.value  = s.cautions  ?? '';
    pairingsInput.value  = s.pairings ?? '';
    updateAllCounters();
    updateSwatchSelection();
  }

  // The Sources disclosure lists the citations of the herb the field names
  // exactly, and hides for a herb with none. Rebuilt only when the named
  // record changes, so typing elsewhere keeps it open or closed as left.
  let sourcesFor;
  function syncHerbSources(s) {
    const match = exactHerb(herbDB, aliasMap, s.herbName);
    const key = match ? match.key : null;
    if (key === sourcesFor) return;
    sourcesFor = key;
    const markup = sourcesMarkup(match, esc);
    herbSources.innerHTML = markup;
    herbSources.open = false;
    herbSources.hidden = !markup;
  }

  // The page settings shown are the current label kind's own. A stock
  // fixes the paper, so the paper list is locked while one is picked, and
  // the summary line says what the print will hold.
  function syncSheetControls(s) {
    const page = sheetGeom.pageForTemplate(s.printPage, s.templateId);
    const copies = sheetGeom.clampCopies(s.printCopies ?? 1);
    if (document.activeElement !== copiesInput) copiesInput.value = String(copies);
    // A sheet of copies prints from the same button, so its wording follows
    // the count. The Ctrl/Cmd+P line in index.html covers both.
    const printText = sheetGeom.printButtonLabel(copies);
    if (printBtn.textContent !== printText) printBtn.textContent = printText;
    stockSel.value = page.stockId ?? '';
    paperSel.value = page.paperId;
    paperSel.disabled = !!page.stockId;
    const t = templates[s.templateId] ?? tmpl;
    const size = t.sizes.find(z => z.id === s.sizeId) ?? t.sizes.find(z => z.id === t.defaultSize) ?? t.sizes[0];
    const cardCount = s.backEnabled && (s.layout?.back?.length ?? 0) > 0 ? 2 : 1;
    const layout = sheetGeom.sheetLayout({ label: size, cardCount, paperId: page.paperId, stockId: page.stockId, copies });
    sheetSummary.textContent = sheetGeom.describeLayout(layout);
  }

  function updateAllCounters() {
    counterUpdate(descInput, descCounter, tmpl.descMaxChars);
    counterUpdate(descFullInput, descFullCounter, tmpl.descFullMaxChars);
    counterUpdate(historicInput, historicCounter, tmpl.historicMaxChars);
    counterUpdate(compoundsInput, compoundsCounter, tmpl.compoundsMaxChars);
    counterUpdate(cautionsInput,  cautionsCounter,  tmpl.cautionsMaxChars);
    counterUpdate(pairingsInput, pairingsCounter, tmpl.pairingsMaxChars);
  }
  function updateSwatchSelection() {
    const cur = state.get().accent;
    swatchBox.querySelectorAll('.swatch').forEach(sw => {
      sw.classList.toggle('selected', sw.dataset.color === cur);
    });
  }

  return { syncFromState, updateSwatchSelection };
}
