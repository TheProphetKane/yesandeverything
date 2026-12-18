// herb-autocomplete.js - the suggestion list under the herb name field.
// Split out of editor.js. Builds the search index from the herb database and
// the alias map, ranks it through rankSuggestions (src/util/suggest.js), and
// drives the dropdown from the keyboard and the mouse.
//
// editor.js keeps the field's own listener that stores herbName and registers
// it before this module mounts, so the name is stored first and the preview
// art is picked second, in the order they ran when both lived in one
// listener. If this module fails to mount, the field still writes its name.
//
// Every write goes through state.set. rankSuggestions, lookupHerb and esc
// travel in through deps rather than a static import (see editor.js's
// top-of-file note on why cross-module references travel through ctx/deps).

export function mountHerbAutocomplete({ autocompleteRoot, suggestList, herbInput }, state, { herbDB, aliasMap, lookupHerb, rankSuggestions, esc }) {
  const titleCase = (s) => s.replace(/(^|\s)\w/g, c => c.toUpperCase());

  const searchIndex = [];
  for (const k of Object.keys(herbDB)) {
    searchIndex.push({ display: titleCase(k), canonical: k, latin: herbDB[k].latin ?? '', alias: false });
  }
  if (aliasMap) {
    for (const k of Object.keys(aliasMap)) {
      const canon = aliasMap[k];
      if (herbDB[canon]) {
        searchIndex.push({ display: titleCase(k), canonical: canon, latin: herbDB[canon].latin ?? '', alias: true });
      }
    }
  }
  searchIndex.sort((a, b) => a.display.localeCompare(b.display));

  let suggestionIdx = -1;
  let activeSuggestions = [];

  // Scoring lives in src/util/suggest.js so it can run
  // without a DOM and carry its own test coverage; this wrapper just gives
  // it the editor's live search index.
  function filterSuggestions(q) {
    return rankSuggestions(q, searchIndex);
  }

  function renderSuggestions(items) {
    activeSuggestions = items;
    suggestionIdx = -1;
    if (items.length === 0) { suggestList.hidden = true; return; }
    suggestList.innerHTML = items.map((it, i) => {
      const latin = it.latin ? `<span class="herb-suggest__latin">${esc(it.latin)}</span>` : '';
      const aliasTag = it.alias ? '<span class="herb-suggest__alias">alias</span>' : '';
      return `<li class="herb-suggest" role="option" data-idx="${i}" data-canonical="${esc(it.canonical)}">
        <span class="herb-suggest__name">${esc(it.display)}</span>${latin}${aliasTag}
      </li>`;
    }).join('');
    suggestList.hidden = false;
  }

  function highlightSuggestion(idx) {
    suggestionIdx = idx;
    suggestList.querySelectorAll('.herb-suggest').forEach((el, i) => {
      el.classList.toggle('is-active', i === idx);
      if (i === idx) el.scrollIntoView({ block: 'nearest' });
    });
  }

  function selectSuggestion(idx) {
    const item = activeSuggestions[idx];
    if (!item) return;
    herbInput.value = item.display;
    state.set({ herbName: item.display });
    const h = lookupHerb(item.canonical);
    if (h) state.set({ botanical: h.botanical, icon: h.icon ?? null });
    suggestList.hidden = true;
    herbInput.focus();
  }

  herbInput.addEventListener('input', () => {
    // The live preview used to run its own lookupHerb pass (longest-key-first
    // prefix/contains match) independently of the dropdown's rankSuggestions
    // scoring, so the art shown while typing could name a different herb than
    // the suggestion ranked first.
    // Drive the preview off the same ranked list the dropdown renders, so
    // they can't disagree; the lookup still runs through lookupHerb (same as
    // selectSuggestion) to get the full herb record, not just the name match.
    const suggestions = filterSuggestions(herbInput.value);
    renderSuggestions(suggestions);
    const top = suggestions[0];
    const h = top ? lookupHerb(top.canonical) : null;
    if (h) state.set({ botanical: h.botanical, icon: h.icon ?? null });
  });
  herbInput.addEventListener('focus', () => {
    renderSuggestions(filterSuggestions(herbInput.value));
  });
  herbInput.addEventListener('keydown', (e) => {
    if (suggestList.hidden) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        renderSuggestions(filterSuggestions(herbInput.value));
        if (activeSuggestions.length) highlightSuggestion(0);
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      highlightSuggestion(Math.min(activeSuggestions.length - 1, suggestionIdx + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      highlightSuggestion(Math.max(0, suggestionIdx - 1));
    } else if (e.key === 'Enter' && suggestionIdx >= 0) {
      e.preventDefault();
      selectSuggestion(suggestionIdx);
    } else if (e.key === 'Escape') {
      suggestList.hidden = true;
    }
  });
  suggestList.addEventListener('mousedown', (e) => {
    const li = e.target.closest('.herb-suggest');
    if (!li) return;
    e.preventDefault();
    selectSuggestion(parseInt(li.dataset.idx, 10));
  });
  suggestList.addEventListener('mouseover', (e) => {
    const li = e.target.closest('.herb-suggest');
    if (!li) return;
    highlightSuggestion(parseInt(li.dataset.idx, 10));
  });
  document.addEventListener('mousedown', (e) => {
    if (!autocompleteRoot.contains(e.target)) suggestList.hidden = true;
  });
}
