// failure-notice.js - the status-line wording for a failure the page would
// otherwise swallow.
//
// Before this module the app had no listener for a thrown error, an unhandled
// promise rejection, or a content security policy refusal, and a label image
// that failed to load vanished without a word. main.js installs the listeners
// below at startup and broadcasts each sentence as yaa:failure; the editor
// writes it to the status line with writeStatus. No DOM lookups here, so the
// wording is under test (test-failure-notice.mjs).

export const REASON_MAX = 120;

function shorten(text) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  return flat.length > REASON_MAX ? flat.slice(0, REASON_MAX - 3).trimEnd() + '...' : flat;
}

function reasonOf(value) {
  if (value && typeof value === 'object' && 'message' in value) return shorten(value.message);
  return shorten(value);
}

// The last path segment of an image address, without its query string.
export function imageName(src) {
  const path = String(src || '').split(/[?#]/)[0];
  const last = path.split('/').filter(Boolean).pop() || '';
  try { return decodeURIComponent(last); } catch { return last; }
}

// What each kind of label image is called on screen, and what the label shows
// in its place once the fallback has run.
const IMAGE_KINDS = {
  texture:   { noun: 'the parchment texture', after: 'so the label shows its plain paper colour instead' },
  symbol:    { noun: 'the symbol image',      after: 'so the label shows without it' },
  botanical: { noun: 'the botanical illustration', after: 'so the label shows without it' },
};

// detail is { src, kind }, kind one of the keys above, set by render.js from
// the image's class.
export function imageFailureText(detail) {
  const d = detail || {};
  const kind = IMAGE_KINDS[d.kind] || { noun: 'the image', after: 'so the label shows without it' };
  const name = imageName(d.src);
  return `Could not load ${kind.noun}${name ? ' ' + name : ''}, ${kind.after}. Check the connection and reload to try again.`;
}

export function errorText(ev) {
  const msg = ev && ev.message;
  if (msg === 'Script error.' || msg === 'Script error') {
    return 'A script from another site failed, so part of the page may not work. Your label is still saved; reload the page to try again.';
  }
  const reason = reasonOf((ev && ev.error) || msg) || 'an unknown error';
  return `Something on the page failed: ${reason}. Your label is still saved; reload the page if the editor stops responding.`;
}

export function rejectionText(ev) {
  const reason = reasonOf(ev && ev.reason) || 'an unknown error';
  return `A background task failed: ${reason}. Your label is still saved; reload the page if something stops working.`;
}

function blockedThing(uri) {
  const u = String(uri || '');
  if (u === 'inline') return 'an inline script or style';
  if (u === 'eval') return 'a script built from text';
  if (/^https?:/i.test(u)) {
    try { return 'a file from ' + new URL(u).host; } catch { return 'a file from another site'; }
  }
  if (u) return 'a ' + shorten(u).replace(/:$/, '') + ' address';
  return 'something the page asked for';
}

export function policyText(ev) {
  return `The browser blocked ${blockedThing(ev && ev.blockedURI)} under the page's security policy, so part of the page may not work. Reload the page to try again.`;
}

// win receives error, unhandledrejection and securitypolicyviolation; doc
// receives yaa:image-error from render.js. notify(text) is called once per
// failure. Returns a function that removes every listener again.
export function installFailureListeners({ win, doc }, notify) {
  const pairs = [];
  const on = (target, type, fn) => {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, fn);
    pairs.push([target, type, fn]);
  };
  on(win, 'error', (ev) => {
    // A resource that fails to load fires error at its own element, which
    // reaches the window only on the capture path this listener does not use.
    // Guarded anyway so an image never reads as a script failure.
    if (ev && ev.target && ev.target !== win && ev.target.tagName) return;
    notify(errorText(ev));
  });
  on(win, 'unhandledrejection', (ev) => notify(rejectionText(ev)));
  on(win, 'securitypolicyviolation', (ev) => notify(policyText(ev)));
  on(doc, 'yaa:image-error', (ev) => notify(imageFailureText(ev && ev.detail)));
  return () => { for (const [t, type, fn] of pairs) t.removeEventListener(type, fn); };
}

// The one way a failure reaches the status line, shared by the editor and
// the test that reads it back.
export function writeStatus(el, text) {
  if (!el) return;
  el.textContent = text;
  el.className = 'status-msg warn';
}
