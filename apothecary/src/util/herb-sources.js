// herb-sources.js - the citations a herb record carries, for the Sources
// disclosure under the editor's herb field (PROJECT_SPEC.md section 4.1).
//
// A few records carry an optional `sources` object naming the work
// each of three fields was written from. The label never prints them; the
// editor shows them so a reader can check where the text came from. No DOM
// here, so the match and the markup are under test in test-lookup.mjs.

// The three cited fields, in the order the disclosure lists them.
export const SOURCE_FIELDS = [
  ['props', 'Properties'],
  ['historicUses', 'Historic uses'],
  ['compounds', 'Compounds'],
];

// The record the herb field names exactly, by key or alias, or null. The
// fuzzy lookup the autofill uses would hand "ros" the rosemary record, and a
// half-typed name must not borrow another herb's citations.
export function exactHerb(herbDB, aliasMap, raw) {
  if (!raw || !herbDB) return null;
  // Dots go before the trim, the same order lookup.js uses, so "rosemary ."
  // finds the record Auto-Fill fills.
  let q = String(raw).toLowerCase().replace(/\./g, '').trim();
  if (aliasMap && Object.prototype.hasOwnProperty.call(aliasMap, q)) q = aliasMap[q];
  return Object.prototype.hasOwnProperty.call(herbDB, q) ? { key: q, record: herbDB[q] } : null;
}

// The disclosure's inner markup for one record, or '' when it carries no
// citations. Every string goes through esc, the app's one HTML escaper.
export function sourcesMarkup(match, esc) {
  const src = match && match.record && match.record.sources;
  if (!src || typeof src !== 'object') return '';
  const rows = SOURCE_FIELDS
    .filter(([k]) => typeof src[k] === 'string' && src[k].trim())
    .map(([k, label]) => `<dt>${esc(label)}</dt><dd>${esc(src[k])}</dd>`);
  if (!rows.length) return '';
  return `<summary>Sources for ${esc(match.key)}</summary><dl class="herb-sources-list">${rows.join('')}</dl>`;
}
