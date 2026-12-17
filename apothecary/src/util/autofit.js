// autofit.js - shrink a single-line text element to fit its parent width.
//
// Caller is responsible for gating the first call on document.fonts.ready,
// otherwise scrollWidth is read before the display font is loaded and the
// result will be wrong.
//
// The candidate sizes run from maxFs down to minFs in steps of `step`, the
// last one clamped to minFs. Text width grows with font size, so the sizes
// that fit form one run at the small end, and a binary search over the
// candidate index finds the largest fitting size in about five reflows
// instead of up to twenty. When nothing fits, the element ends at minFs.
//
// An element marked data-autofit="shrink" never grows: its stylesheet size
// is the maximum, so a short shop name keeps its 10px and a long one shrinks.

export function autofitText(el, { maxFs = 17, minFs = 7, step = 0.5 } = {}) {
  if (!el || !el.parentElement) return;
  if (el.dataset && el.dataset.autofit === 'lines') { fitLines(el); return; }
  if (el.dataset && el.dataset.autofit === 'card') { fitCard(el); return; }
  if (el.dataset && el.dataset.autofit === 'shrink' && typeof getComputedStyle === 'function') {
    el.style.fontSize = '';
    const own = parseFloat(getComputedStyle(el).fontSize);
    if (own > 0) { maxFs = own; minFs = Math.min(minFs, own); }
  }
  const sizeAt = i => Math.max(minFs, maxFs - i * step);
  const fits = i => {
    el.style.fontSize = sizeAt(i) + 'px';
    return el.scrollWidth <= el.parentElement.offsetWidth;
  };
  const last = step > 0 && maxFs > minFs ? Math.ceil((maxFs - minFs) / step) : 0;
  if (fits(0)) return;
  // Invariant: index lo does not fit; index hi fits, or hi is the last
  // candidate and is used whether it fits or not.
  let lo = 0, hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (fits(mid)) hi = mid; else lo = mid;
  }
  el.style.fontSize = sizeAt(hi) + 'px';
}

// An element marked data-autofit="lines" holds at most data-lines lines at
// its stylesheet size. The stylesheet's line clamp alone hides the text past
// the last line by clipping the box, so the tall letters of the next line
// still showed along the bottom edge. Instead the text itself is cut after
// the last word that fits, with one ellipsis, so the preview, the print and
// the export all hold the same whole lines and nothing past them. The font
// size is left alone, so the printed text stays at its designed size. The
// full text is kept in data-full so a second fit pass starts from it.
const ELLIPSIS = '\u2026';
function fitLines(el) {
  const full = el.dataset.full != null ? el.dataset.full : el.textContent;
  const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
  const lines = parseInt(el.dataset.lines, 10) || parseInt(cs && cs.webkitLineClamp, 10) || 2;
  let lh = cs ? parseFloat(cs.lineHeight) : NaN;
  if (!(lh > 0)) lh = (cs ? parseFloat(cs.fontSize) : 0) * 1.2;
  if (!(lh > 0)) return;
  // scrollHeight is a whole number of pixels, so allow the rounding up of
  // the last line box.
  const limit = Math.ceil(lines * lh) + 0.5;
  const set = t => { if (el.textContent !== t) el.textContent = t; };
  set(full);
  if (el.scrollHeight <= limit) { delete el.dataset.full; return; }
  el.dataset.full = full;
  const words = full.split(/\s+/).filter(Boolean);
  const cut = n => words.slice(0, n).join(' ').replace(/[\s.,;:!?\u2014\u2013-]+$/, '') + ELLIPSIS;
  // Fewer words never take more lines, so the counts that fit form one run
  // at the low end. lo fits (or is the one-word floor), hi does not.
  let lo = 1, hi = words.length;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    set(cut(mid));
    if (el.scrollHeight <= limit) lo = mid; else hi = mid;
  }
  set(cut(lo));
  // A word wider than the column wraps inside itself, so the whole-word cut
  // can stop a line or more short of it. A word that fills one line by itself
  // has no room left for the ellipsis, so it counts the same way. Then the cut
  // runs on into that word, starting from the whole-word cut that is known to fit.
  let into = '';
  if (el.scrollHeight <= limit && lo < words.length) {
    set(words[lo] + ELLIPSIS);
    if (el.scrollHeight > Math.ceil(lh) + 0.5) into = words.slice(0, lo + 1).join(' ');
    set(cut(lo));
  }
  // Japanese or Chinese text, or words joined by commas and hyphens, has no
  // space to cut at, so the one-word floor can still run past the last line.
  // Then the same search runs over whole characters.
  if (el.scrollHeight > limit || into) {
    const chars = Array.from(into || full);
    const cutc = n => chars.slice(0, n).join('').replace(/[\s.,;:!?\u3001\u3002\uff0c\u2014\u2013-]+$/, '') + ELLIPSIS;
    let a = into ? Array.from(words.slice(0, lo).join(' ')).length : 1, b = chars.length;
    while (b - a > 1) {
      const mid = (a + b) >> 1;
      set(cutc(mid));
      if (el.scrollHeight <= limit) a = mid; else b = mid;
    }
    set(cutc(a));
  }
}

// An element marked data-autofit="card" is a label's interior, a fixed-size
// box that clips whatever runs past its edge. The back of a jar label holds
// about a thousand characters, and at Small and Mini (where the back text
// switches to the wider upright Cinzel) it ran off the card on every herb,
// taking the cautions with it. At Medium twenty herbs lost their last line.
//
// The fit never changes a font size, so the cautions keep the size the
// stylesheet gives them. When the content runs past the bottom of the box:
//   1. the spacing gives way first: the label-interior--snug class closes
//      the gaps between zones and tightens the line spacing;
//   2. then the descriptive text gives way, longest first, one line at a
//      time: the full description, the traditional uses and the pairings,
//      whichever renderer marked data-give. A field beside a taller one,
//      in a row zone or in a row of a two- or three-column grid, is
//      skipped, since cutting it frees no height, until nothing else is
//      left to cut. Then it goes whole, but only where that frees height:
//      in a row the taller column takes the row's full width, while a grid
//      column keeps its width whatever is beside it. The cuts start over
//      without it, so the room it frees goes back to the description. A
//      cut ends on an ellipsis, as the front description's does, and a
//      field cut to nothing is hidden with its section title, its zone,
//      and the divider after it.
// The cautions, compounds and anything the person wrote in a custom
// section are never cut. If the card still runs over with every descriptive
// field gone, data-fit="over" says so and the editor names it.
//
// The front runs the same fit, measured another way. Its zones sit side by
// side, each stretched to the card's height with its items centred, so a
// zone box never runs past the card: its items run out of it, past its top
// and its bottom alike. On the front each zone is measured by the top and
// bottom of its items, and only a field in a zone that runs over is cut.
//
// The preview, the print stage and the print preview all carry the same
// interior at the same design size, so they come to the same fit, and the
// PNG export captures the print stage.
const SNUG = 'label-interior--snug';
// Measured from the bounding boxes, in the interior's own units. offsetTop
// and offsetHeight round to whole pixels, and with justify-content:
// space-between the last zone sits exactly on the bottom edge, so a rounding
// up read as an overflow on a card with room to spare. The preview's scale
// transform is divided back out.
const isFront = (el) => el.classList.contains('label-interior--front');
const scaleOf = (el) => {
  const box = el.getBoundingClientRect();
  return el.offsetHeight > 0 ? box.height / el.offsetHeight : 1;
};
// How far a front zone's items reach past the zone, top and bottom together.
// An item that clips its own overflow, as the two-line description does, has
// no minimum height in the flex column, so a full zone squeezes it rather
// than pushing it out, and its text is cut through the middle of a line.
// The height it lost counts as overflow too, once it reaches half a line.
// Less than that is the descender room under the last line: on the default
// front the description's box comes out 1 or 2 pixels short of its two
// lines on a third of the herbs, with both lines still readable.
function zoneOverflow(zone, k) {
  if (!shown(zone)) return 0;
  const zr = zone.getBoundingClientRect();
  if (!(zr.height > 0)) return 0;
  let top = Infinity, bottom = -Infinity, squeezed = 0;
  for (const c of zone.children) {
    const r = c.getBoundingClientRect();
    if (r.height > 0) { top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom); }
    const lost = shown(c) ? c.scrollHeight - c.clientHeight : 0;
    if (lost > 0 && lost >= lineHeightOf(c) / 2) squeezed += lost;
  }
  return bottom > top ? (bottom - top - zr.height) / k + squeezed : 0;
}
function overflowOf(el) {
  const box = el.getBoundingClientRect();
  const k = scaleOf(el);
  if (!(k > 0)) return 0;
  if (isFront(el)) {
    let worst = 0;
    for (const z of el.children) worst = Math.max(worst, zoneOverflow(z, k));
    return worst;
  }
  let bottom = box.top;
  for (const c of el.children) {
    const r = c.getBoundingClientRect();
    if (r.height > 0) bottom = Math.max(bottom, r.bottom);
  }
  const pad = typeof getComputedStyle === 'function' ? parseFloat(getComputedStyle(el).paddingBottom) || 0 : 0;
  return (bottom - box.top) / k - (el.offsetHeight - pad);
}
function lineHeightOf(el) {
  const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
  let lh = cs ? parseFloat(cs.lineHeight) : NaN;
  if (!(lh > 0)) lh = (cs ? parseFloat(cs.fontSize) : 0) * 1.2;
  return lh > 0 ? lh : 0;
}
const textOf = (g) => (g.classList.contains('back-section') ? g.querySelector('.back-section-body') : g);
function hideForFit(node) {
  if (!node || node.dataset.fitHidden != null) return;
  node.dataset.fitHidden = node.style.display || '';
  node.style.display = 'none';
}
const isDividerZone = (z) => z.children.length > 0
  && Array.from(z.children).every(c => c.classList.contains('back-divider'));
const shown = (n) => n && n.style.display !== 'none';
const SIDE_BY_SIDE = ['label-zone--row', 'label-zone--columns-2', 'label-zone--columns-3'];
const sideBySide = (z) => SIDE_BY_SIDE.some(c => z.classList.contains(c));

// A field shorter than the row it sits in sets no height, so cutting it wins
// no room. The row's bottom is the lowest bottom among the fields whose boxes
// share height with this one: in a row zone that is every field, in a grid
// only the ones on the same grid row. Comparing the fields themselves, not
// the zone, holds when the items are centred and when the zone is stretched.
function besideTaller(g, zone) {
  const r = g.getBoundingClientRect();
  let bottom = r.bottom;
  for (const c of zone.children) {
    if (c === g || !shown(c)) continue;
    const q = c.getBoundingClientRect();
    if (q.height > 0 && q.top < r.bottom && q.bottom > r.top) bottom = Math.max(bottom, q.bottom);
  }
  return r.bottom < bottom - 0.5;
}

function resetCard(el) {
  el.classList.remove(SNUG);
  delete el.dataset.fit;
  el.querySelectorAll('[data-fit-hidden]').forEach(n => {
    n.style.display = n.dataset.fitHidden;
    delete n.dataset.fitHidden;
  });
  el.querySelectorAll('[data-give]').forEach(g => {
    const t = textOf(g);
    if (t && t.dataset.full != null) { t.textContent = t.dataset.full; delete t.dataset.full; }
    if (t) delete t.dataset.lines;
  });
}

// Hides a field cut to nothing, then its zone when nothing else in it shows,
// then the divider that followed it, so two rules never meet.
function dropField(el, g) {
  hideForFit(g);
  const zone = g.closest('.label-zone');
  if (!zone || zone === el) return;
  if (Array.from(zone.children).some(shown)) return;
  hideForFit(zone);
  let next = zone.nextElementSibling;
  while (next && !shown(next)) next = next.nextElementSibling;
  if (next && isDividerZone(next)) hideForFit(next);
  else {
    let prev = zone.previousElementSibling;
    while (prev && !shown(prev)) prev = prev.previousElementSibling;
    if (prev && isDividerZone(prev)) hideForFit(prev);
  }
}

export function fitCard(el) {
  if (!el || !el.classList) return;
  resetCard(el);
  el.querySelectorAll('[data-autofit]').forEach(c => { if (c.dataset.autofit !== 'card') autofitText(c); });
  const fits = () => overflowOf(el) <= 0.25;
  if (fits()) return;
  el.classList.add(SNUG);
  el.dataset.fit = 'snug';
  if (fits()) return;
  el.dataset.fit = 'cut';
  const gone = [];
  const kept = new Set();
  const front = isFront(el);
  // Taking a field away whole is only worth it where the card gets shorter.
  const freesHeight = (g) => {
    const before = overflowOf(el);
    const d = g.style.display;
    g.style.display = 'none';
    const after = overflowOf(el);
    g.style.display = d;
    return after < before - 0.25;
  };
  for (let guard = 0; guard < 400 && !fits(); guard++) {
    // The longest descriptive field still showing, by its rendered lines.
    let best = null, bestLines = 0, bestLh = 0;
    const besides = [];
    const k = scaleOf(el);
    el.querySelectorAll('[data-give]').forEach(g => {
      if (!shown(g)) return;
      const t = textOf(g);
      if (!t) return;
      const zone = g.closest('.label-zone');
      // On the front, cutting a field frees room only in its own zone.
      if (front && (!zone || zoneOverflow(zone, k) <= 0.25)) return;
      // Beside a taller field, a shorter one sets no height, so cutting it
      // would lose words and win no room. Taking it away whole may: in a
      // row the taller column gets the row's full width. That is the last
      // thing the fit tries.
      if (zone && zone !== el && sideBySide(zone) && besideTaller(g, zone)) { besides.push(g); return; }
      const lh = lineHeightOf(t);
      const lines = lh ? Math.round(t.offsetHeight / lh) : 0;
      if (lines > bestLines) { best = g; bestLines = lines; bestLh = lh; }
    });
    if (!best) {
      let beside = null;
      for (const g of besides) {
        if (kept.has(g)) continue;
        if (freesHeight(g)) { beside = g; break; }
        kept.add(g);
      }
      if (!beside) break;
      // The wider column may now hold some of what was cut for it, so the
      // cuts start over with this field gone.
      gone.push(beside);
      resetCard(el);
      el.classList.add(SNUG);
      el.dataset.fit = 'cut';
      gone.forEach(g => dropField(el, g));
      continue;
    }
    const t = textOf(best);
    if (bestLines <= 1) { dropField(el, best); continue; }
    t.dataset.lines = String(bestLines - 1);
    fitLines(t);
    // A line that will not come off this way (one long word) drops the field.
    if (Math.round(t.offsetHeight / bestLh) >= bestLines) dropField(el, best);
  }
  if (!fits()) el.dataset.fit = 'over';
}
