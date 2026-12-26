// saved-labels-ui.js - sidebar UI for the saved-labels panel.
//
// Renders a small panel with a "Save Current" row and a list of saved labels.
// Each list item has Load / Duplicate / Rename / Delete actions.

// Deliberately no static import of ../util/saved-labels.js. main.js loads
// that module dynamically with a cache-busted URL; a static import here would
// pull in a second, un-versioned instance that can serve stale code after a
// deploy (cache-bust contract, PROJECT_SPEC 3.1).
// The CRUD functions arrive via the ctx param instead.

// One HTML-escaper for the app. Dynamic import
// with the build query for the same reason the CRUD functions arrive via ctx:
// a static import resolves at a bare URL the edge cache can serve stale.
const ESC_V = '?v=' + (typeof window !== 'undefined' && window.__APOTHECARY_BUILD
  ? window.__APOTHECARY_BUILD : '0');
const { escapeHtml: esc } = await import('../util/escape-html.js' + ESC_V);
// Rename and delete ask through the editor's in-page dialogs, not the
// browser's prompt() and confirm().
const { askConfirm, askText } = await import('./dialog.js' + ESC_V);

function fmt(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// ctx.normalize is main.js's normalizeState bound to the data registries;
// recalled snapshots may predate the current schema (e.g. pre-v0.9, no
// state.layout) and must migrate exactly like a boot restore.
export function mountSavedLabels(root, state, ctx) {
  const {
    listSaved, saveLabel, loadLabel, deleteLabel, duplicateLabel, renameLabel,
    normalize = (s) => s,
    mergeLayoutPresets = (cur) => cur,
    onLoaded = () => {},
  } = ctx;
  root.innerHTML = `
    <div class="saved-panel">
      <div class="saved-header">
        <span class="saved-title">Saved Labels</span>
      </div>
      <div class="saved-save-row">
        <input id="saved-name" class="field-input" type="text" placeholder="Name this label..." maxlength="60" />
        <button id="btn-save-current" class="btn-primary">Save</button>
      </div>
      <ul id="saved-list" class="saved-list"></ul>
    </div>
  `;

  const nameInput = root.querySelector('#saved-name');
  const saveBtn   = root.querySelector('#btn-save-current');
  const listEl    = root.querySelector('#saved-list');

  function refresh() {
    const entries = listSaved();
    if (entries.length === 0) {
      listEl.innerHTML = `<li class="saved-empty">No saved labels yet. Save the current label above.</li>`;
      return;
    }
    // The id lands in an attribute, so it is escaped like the
    // name. read() already keeps only entries with a string id; this holds
    // even if an id arrives with a quote in it.
    listEl.innerHTML = entries.map(e => `
      <li class="saved-item" data-id="${esc(e.id)}">
        <div class="saved-item-main">
          <span class="saved-item-name">${esc(e.name)}</span>
          <span class="saved-item-date">${fmt(e.updatedAt)}</span>
        </div>
        <div class="saved-item-actions">
          <button type="button" data-act="load"      data-id="${esc(e.id)}" title="Load"      aria-label="Load ${esc(e.name)}">↥</button>
          <button type="button" data-act="duplicate" data-id="${esc(e.id)}" title="Duplicate" aria-label="Duplicate ${esc(e.name)}">⎘</button>
          <button type="button" data-act="rename"    data-id="${esc(e.id)}" title="Rename"    aria-label="Rename ${esc(e.name)}">✎</button>
          <button type="button" data-act="delete"    data-id="${esc(e.id)}" title="Delete"    aria-label="Delete ${esc(e.name)}">✕</button>
        </div>
      </li>
    `).join('');
  }

  saveBtn.addEventListener('click', () => {
    const name = nameInput.value.trim() || `Label ${new Date().toLocaleDateString()}`;
    // saveLabel returns null when storage refused the write; the warning is
    // already on screen, so keep the typed name for another try.
    if (saveLabel(name, state.get())) nameInput.value = '';
    refresh();
  });

  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveBtn.click(); }
  });

  // refresh() replaces the list's markup, which drops keyboard focus to the
  // page body. These put it back on a control that still exists.
  const actionBtn = (entryId, act) => Array.from(listEl.querySelectorAll(`button[data-act="${act}"]`))
    .find(b => b.dataset.id === entryId);
  const focusAfterRemoval = (index) => {
    const loads = listEl.querySelectorAll('button[data-act="load"]');
    const next = loads[Math.min(index, loads.length - 1)];
    (next || nameInput).focus();
  };

  listEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const id = btn.dataset.id;
    const act = btn.dataset.act;
    const index = Array.from(listEl.querySelectorAll('button[data-act="load"]')).findIndex(b => b.dataset.id === id);
    if (act === 'load') {
      const entry = loadLabel(id);
      // Clone before normalizing: normalize mutates, and the stored entry
      // should keep its original bytes until the user explicitly re-saves.
      // The layout presets are the person's, not the label's, so the current
      // list stays and the snapshot can only add to it.
      // The label it replaces goes to onLoaded, so the status line can offer
      // it back with an Undo.
      if (entry) {
        const before = structuredClone(state.get());
        const next = normalize(structuredClone(entry.state));
        next.layoutPresets = mergeLayoutPresets(state.get().layoutPresets, next.layoutPresets);
        state.set(next);
        onLoaded(before, entry.name);
      }
    } else if (act === 'duplicate') {
      const copy = duplicateLabel(id);
      refresh();
      (actionBtn(copy && copy.id, 'load') || actionBtn(id, 'duplicate') || nameInput).focus();
    } else if (act === 'rename') {
      const entry = loadLabel(id);
      const newName = await askText('Rename label:', { value: entry?.name ?? '', confirmLabel: 'Rename' });
      if (newName) { renameLabel(id, newName); refresh(); }
      (actionBtn(id, 'rename') || nameInput).focus();
    } else if (act === 'delete') {
      const entry = loadLabel(id);
      if (await askConfirm(`Delete "${entry?.name}"?`, { confirmLabel: 'Delete', danger: true })) { deleteLabel(id); refresh(); focusAfterRemoval(index); }
    }
  });

  refresh();
  return { refresh };
}
