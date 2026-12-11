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
