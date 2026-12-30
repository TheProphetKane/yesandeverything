// persist.js - save and restore state to localStorage.
//
// Versioned key so future schema migrations are explicit.
// The autosave waits out a burst so we don't write on every keystroke.

const STORAGE_KEY = 'yesandapothecary.v1.state';
// An autosave entry that will not parse is copied here before
// the editor starts fresh, because the next debounced save writes over the
// main key. One copy, the latest unreadable one; the status line offers it
// as a download.
export const STATE_BACKUP_KEY = STORAGE_KEY + '.corrupt-backup';

// Broadcast a storage failure so the editor can show a status line. Detail
// carries which store failed, the error name (QuotaExceededError,
// SecurityError when storage is disabled, etc), and which operation failed:
// 'read' (a corrupted or unparseable entry, data is lost) vs 'write' (best
// effort, quota exceeded) get different on-screen wording. backupKey names
// the key that holds a copy of an unreadable entry, and is set only when that
// copy was written, so the status line can offer it as a download.
export function notifyStorageError(key, err, op = 'write', backupKey = null) {
  if (typeof document === 'undefined') return;
  const detail = { key, op, error: err && err.name ? err.name : 'StorageError' };
  if (backupKey) detail.backupKey = backupKey;
  document.dispatchEvent(new CustomEvent('yaa:storage-error', { detail }));
}

// Copies an unreadable entry aside. Returns false when the copy could not be
// written either (a full quota is the likely reason), so the caller still
// warns and nothing worse happens than before the backup existed.
function backupUnreadable(raw) {
  try {
    localStorage.setItem(STATE_BACKUP_KEY, raw);
    return true;
  } catch {
    return false;
  }
}

export function loadState() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    // Valid JSON that is not a state object (a bare number, null, an array)
    // is as unreadable as broken JSON, and the next save overwrites it too.
    const kept = backupUnreadable(raw);
    notifyStorageError('state', null, 'read', kept ? STATE_BACKUP_KEY : null);
    return null;
  } catch (err) {
    // A corrupted or unparseable entry silently discarded the user's
    // autosaved label with no on-screen warning before this call. Surface it;
    // the app still boots clean, with the raw string copied aside first.
    const kept = raw ? backupUnreadable(raw) : false;
    notifyStorageError('state', err, 'read', kept ? STATE_BACKUP_KEY : null);
    return null;
  }
}

// Warn once per failure streak; the debounced autosave fires constantly and
// must not spam the status line while the quota stays exceeded. A successful
// save resets the flag so a later failure warns again.
let autosaveWarned = false;

// Returns whether the label reached storage.
export function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    autosaveWarned = false;
    return true;
  } catch (err) {
    // Persistence is best-effort, but silent loss used to masquerade as saved.
    if (!autosaveWarned) {
      autosaveWarned = true;
      notifyStorageError('state', err);
    }
    return false;
  }
}

// The autosave. queue() owes storage the newest state and writes it once the
// burst of edits has been quiet for `ms`. flush() writes at once, for a tab
// that is being hidden or closed, and only when this tab still owes a write.
// Two tabs share one key, so a flush that always wrote put a tab's old label
// back over the one just typed in the other tab, with no edit made here. A
// failed write stays owed, so the next flush tries it again.
export function createAutosave(save, ms = 200) {
  let timer = null;
  let owed = null;
  function flush() {
    clearTimeout(timer);
    timer = null;
    if (owed && save(owed.state)) owed = null;
  }
  return {
    queue(state) {
      owed = { state };
      clearTimeout(timer);
      timer = setTimeout(flush, ms);
    },
    flush,
  };
}

// The label as the notice below means it: everything stored except which
// preview panels are folded, since folding one changes nothing on the label.
function labelJson({ previewCollapse, ...label }) {
  return JSON.stringify(label);
}

// True when two states hold the same label, folded panels aside.
export function sameLabel(a, b) {
  return labelJson(a || {}) === labelJson(b || {});
}

// Whether a state change owes storage a write. A change to the label does. So
// does any change while nothing readable is stored, since then the label lives
// only in this tab: Reset clears the entry and sets a label that may match the
// one it replaced (the default, with the presets kept), and without a write the
// presets are gone on the next load. A change that left both the label and the
// folded panels alone (a shop name confirmed unchanged) writes nothing while a
// label is stored. Folding a panel alone writes only when the stored label is
// this tab's own: in a tab holding an older label, a write would put that
// label back over the newer one another tab saved, with nothing on it edited
// here. The stored label goes through normalize first, the way startup reads
// it, so a label saved before a newer field existed still counts as this tab's.
export function autosaveWanted(prev, next, normalize = s => s) {
  if (!sameLabel(prev, next)) return true;
  let stored = null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    stored = raw ? JSON.parse(raw) : null;
  } catch {
    stored = null;
  }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return true;
  const fold = s => JSON.stringify((s && s.previewCollapse) ?? null);
  if (fold(prev) === fold(next)) return false;
  let seen = stored;
  try { seen = normalize(stored); } catch { seen = stored; }
  return sameLabel(seen, next);
}

// True when a storage event says another tab wrote a label to the autosave
// key that differs from the one open here. Two open tabs each autosave over
// the same key, so the last one typed in wins; the editor uses this to say so
// and to offer the other tab's version. A cleared key (newValue null) or an
// entry that is not a label is not offered, since there is nothing to load.
export function otherTabChange(event, current) {
  if (!event || event.key !== STORAGE_KEY) return false;
  if (typeof event.newValue !== 'string') return false;
  let theirs;
  try { theirs = JSON.parse(event.newValue); } catch { return false; }
  if (!theirs || typeof theirs !== 'object' || Array.isArray(theirs)) return false;
  return labelJson(theirs) !== labelJson(current);
}

export function clearState() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (err) {
    // Reset-to-default used to swallow this, so a failed clear looked like a
    // successful one and the old label came back on the next load. Route it
    // through the same channel as loadState and saveState so the status line
    // says something.
    notifyStorageError('state', err, 'clear');
  }
}
