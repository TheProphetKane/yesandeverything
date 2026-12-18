// layout-presets.js - factory presets + user-saved layout presets. User can
// save the current layout + section titles as a named preset, recall any
// preset, and delete user presets (factory presets are read-only).
//
// Split out of editor.js: esc
// travels through the deps object mountEditor builds, not a static import
// (see editor.js's top-of-file note on why cross-module references travel
// through ctx/deps in this app).

export function mountPresets({ select, saveBtn, actions }, state, deps) {
  const { esc, FACTORY_PRESETS, DEFAULT_SECTION_TITLES, isWellFormedLayout, askConfirm, askText } = deps;
  let lastPresets = null;
  let lastTemplate = null;
  // A preset carries the template its zones were cut for. Only the presets
  // for the label's current template are offered; one with no templateId
  // (the standard preset, or a user preset saved before templates were
  // stamped) fits any.
  function allPresets() {
    const tid = state.get().templateId;
    const fits = p => !p.templateId || p.templateId === tid;
    return [
      ...FACTORY_PRESETS.filter(fits).map(p => ({ ...p, kind: 'factory' })),
      ...(state.get().layoutPresets ?? []).filter(fits).map(p => ({ ...p, kind: 'user' })),
    ];
  }

  function paint() {
    lastPresets = state.get().layoutPresets;
    lastTemplate = state.get().templateId;
    const presets = allPresets();
    // Rebuilding the options drops the select back to its placeholder, which
    // used to lose the preset just loaded or saved and with it the Delete
    // button for a saved one. The choice is put back while it is still listed.
    const chosen = select.value;
    select.innerHTML = '<option value="">Load a preset...</option>' +
      presets.map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.kind === 'user' ? ' (saved)' : ''}</option>`).join('');
    if (chosen && presets.some(p => p.id === chosen)) select.value = chosen;

    // Show delete button only if the currently-selected preset is a user one.
    const cur = select.value;
    const curPreset = presets.find(p => p.id === cur);
    if (curPreset && curPreset.kind === 'user') {
      actions.hidden = false;
      actions.innerHTML = `<button type="button" class="btn-ghost preset-delete-btn" data-delete-preset>Delete "${esc(curPreset.name)}"</button>`;
      actions.querySelector('[data-delete-preset]').addEventListener('click', async () => {
        if (!(await askConfirm(`Delete preset "${curPreset.name}"?`, { confirmLabel: 'Delete', danger: true }))) return;
        const next = (state.get().layoutPresets ?? []).filter(p => p.id !== cur);
        state.set({ layoutPresets: next });
        select.value = '';
        paint();
      });
    } else {
      actions.hidden = true;
      actions.innerHTML = '';
    }
  }

  select.addEventListener('change', () => {
    const presets = allPresets();
    const p = presets.find(x => x.id === select.value);
    if (!p) return;
    let layout;
    try {
      layout = typeof p.layout === 'function' ? p.layout() : structuredClone(p.layout);
    } catch (err) {
      layout = null;
    }
    // A saved preset can be hand-edited in storage. Its layout goes straight
    // into state.set, so a malformed one is refused here and the select goes
    // back to its placeholder instead of breaking the renderer.
    if (typeof isWellFormedLayout === 'function' && !isWellFormedLayout(layout)) {
      console.warn('Layout preset "' + p.id + '" is malformed and was not loaded.');
      select.value = '';
      paint();
      return;
    }
    // A preset snapshots layout + sectionTitles only, not the custom-section
    // bodies. If a custom-XXXX section was deleted since the preset was saved,
    // its key still lingers in the snapshot and would reference a section that
    // no longer exists. Filter those dangling custom keys out on recall so a
    // stale preset can't break the layout. (Nick: filter dangling keys on load,
    // not snapshot-and-restore.)
    const liveCustom = new Set((state.get().customItems ?? []).map(c => c.id));
    const keep = inst => {
      const key = (typeof inst === 'string') ? inst : (inst && inst.key) || '';
      return !key.startsWith('custom-') || liveCustom.has(key);
    };
    for (const side of ['front', 'back']) {
      for (const z of (layout[side] || [])) {
        z.items = (z.items || []).filter(keep);
      }
    }
    layout.hidden = (layout.hidden || []).filter(keep);
    const sectionTitles = { ...DEFAULT_SECTION_TITLES, ...(p.sectionTitles ?? {}) };
    state.set({ layout, sectionTitles });
    paint();
  });

  saveBtn.addEventListener('click', async () => {
    const name = await askText('Name this preset:', { confirmLabel: 'Save preset' });
    if (!name) return;
    const id = 'user-' + Math.random().toString(36).slice(2, 9);
    const layout = structuredClone(state.get().layout);
    const sectionTitles = { ...(state.get().sectionTitles ?? {}) };
    const templateId = state.get().templateId;
    const next = [...(state.get().layoutPresets ?? []), { id, name, templateId, layout, sectionTitles }];
    state.set({ layoutPresets: next });
    select.value = id;
    paint();
  });

  // The select lists presets for the current template, so only a change to
  // the presets or to the template repaints it.
  paint();
  state.subscribe(s => {
    if (s.layoutPresets === lastPresets && s.templateId === lastTemplate) return;
    paint();
  });
}
