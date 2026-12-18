// dialog.js - the editor's in-page confirm and text prompts. The browser's own
// confirm() and prompt() draw a grey system box over the dark editor and read
// as a different program; these draw a themed <dialog> instead and resolve a
// promise when it closes.
//
// askConfirm(message, opts) resolves true on the confirm button, false on
// Cancel, Escape or a click on the backdrop. askText(message, opts) resolves
// the trimmed text on the confirm button or Enter, null on the rest. Each call
// builds its own dialog, appends it to <body>, and removes it on close, so the
// print sweep in label.css (body > * hidden) never prints one, and focus goes
// back to whatever held it before the dialog opened.
//
// A browser with no showModal falls back to the native confirm() and prompt(),
// so the action still asks before it runs. showNotice falls back to alert().

function supportsDialog() {
  return typeof HTMLDialogElement === 'function'
    && typeof HTMLDialogElement.prototype.showModal === 'function';
}

function open({ message, confirmLabel, danger, field, notice }) {
  return new Promise((resolve) => {
    const returnFocus = document.activeElement;
    const dlg = document.createElement('dialog');
    dlg.className = 'app-dialog';
    const form = document.createElement('form');
    form.method = 'dialog';
    const text = document.createElement('p');
    text.className = 'app-dialog-message';
    text.id = 'app-dialog-message-' + Math.random().toString(36).slice(2, 9);
    text.textContent = message;
    dlg.setAttribute('aria-labelledby', text.id);
    form.appendChild(text);

    let input = null;
    if (field) {
      input = document.createElement('input');
      input.type = 'text';
      input.className = 'field-input app-dialog-input';
      input.value = field.value ?? '';
      input.setAttribute('aria-labelledby', text.id);
      if (field.maxLength) input.maxLength = field.maxLength;
      form.appendChild(input);
    }

    const row = document.createElement('div');
    row.className = 'app-dialog-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn-ghost';
    cancel.textContent = 'Cancel';
    cancel.dataset.dialogCancel = '';
    const ok = document.createElement('button');
    ok.type = 'submit';
    ok.value = 'ok';
    ok.className = danger ? 'btn-secondary' : 'btn-primary';
    ok.textContent = confirmLabel;
    ok.dataset.dialogConfirm = '';
    if (notice) row.append(ok); else row.append(cancel, ok);
    form.appendChild(row);
    dlg.appendChild(form);

    cancel.addEventListener('click', () => dlg.close(''));
    // A click that lands on the dialog itself, not its form, is the backdrop.
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(''); });
    dlg.addEventListener('close', () => {
      const confirmed = dlg.returnValue === 'ok';
      dlg.remove();
      if (returnFocus && typeof returnFocus.focus === 'function' && returnFocus.isConnected) {
        returnFocus.focus();
      }
      if (field) resolve(confirmed ? input.value.trim() : null);
      else resolve(confirmed);
    });

    document.body.appendChild(dlg);
    dlg.returnValue = '';
    dlg.showModal();
    if (input) { input.focus(); input.select(); } else { (danger ? cancel : ok).focus(); }
  });
}

export function askConfirm(message, { confirmLabel = 'OK', danger = false } = {}) {
  if (!supportsDialog()) return Promise.resolve(window.confirm(message));
  return open({ message, confirmLabel, danger, field: null });
}

export function askText(message, { value = '', confirmLabel = 'Save', maxLength = 0 } = {}) {
  if (!supportsDialog()) {
    const got = window.prompt(message, value);
    return Promise.resolve(got == null ? null : got.trim());
  }
  return open({ message, confirmLabel, danger: false, field: { value, maxLength } });
}

// A notice with one button, for a failure the person has to see before going
// on (a PNG export that could not finish). Resolves when it closes.
export function showNotice(message, { confirmLabel = 'OK' } = {}) {
  if (!supportsDialog()) { window.alert(message); return Promise.resolve(); }
  return open({ message, confirmLabel, danger: false, field: null, notice: true }).then(() => undefined);
}
