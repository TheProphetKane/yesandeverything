// ink.js - keeps label text readable on the parchment it prints on.
//
// A herb accent, an accent swatch or a layout item colour is chosen once and
// drawn on any of sixteen parchments, and the darker ones sit well below the
// colour the accent was picked against. readableInk darkens a colour in its
// own hue, every channel scaled by one factor toward black, just far enough to
// reach the 4.5 to 1 bar against the colour a label shows behind its text. A
// colour that already clears the bar comes back unchanged. The preview, the
// print stage and the exported picture all draw through render(), so all three
// show the same ink (PROJECT_SPEC.md section 4.6b).

export const INK_TARGET = 4.5;

const HEX6 = /^#([0-9a-f]{6})$/i;
const HEX3 = /^#([0-9a-f]{3})$/i;

export function hexToRgb(hex) {
  if (typeof hex !== 'string') return null;
  let m = hex.match(HEX6);
  if (m) {
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  m = hex.match(HEX3);
  if (m) return [...m[1]].map(ch => parseInt(ch + ch, 16));
  return null;
}

export function rgbToHex(rgb) {
  return '#' + rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function luminance(rgb) {
  const [R, G, B] = rgb.map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

export function contrast(rgbA, rgbB) {
  const a = luminance(rgbA), b = luminance(rgbB);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// The colour behind a label's text: the slot's mean colour laid at the slot's
// opacity over the theme's darker gradient stop, the way the texture sits on
// the gradient. With no texture, or no recorded mean, the gradient stop alone.
export function labelBackground(slot, paperGradEnd) {
  const under = hexToRgb(paperGradEnd);
  if (!under) return null;
  const mean = slot ? hexToRgb(slot.mean) : null;
  if (!mean) return rgbToHex(under);
  const op = typeof slot.opacity === 'number' ? slot.opacity : 1;
  return rgbToHex(mean.map((v, i) => v * op + under[i] * (1 - op)));
}

const cache = new Map();

// The darkest scale of the colour is black, which clears the bar on every
// shipped parchment (test-data-integrity.mjs check 12g); against a background
// too dark for that, black is the best ink there is and is what comes back.
export function readableInk(color, background, target = INK_TARGET) {
  const fg = hexToRgb(color);
  const bg = hexToRgb(background);
  if (!fg || !bg) return color;
  const key = color + '|' + background + '|' + target;
  if (cache.has(key)) return cache.get(key);
  let out = color;
  if (contrast(fg, bg) < target) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (contrast(fg.map(v => v * mid), bg) >= target) lo = mid; else hi = mid;
    }
    // Rounding to whole channel values can land a hair under the bar; step
    // down until the rounded colour itself clears it.
    let k = lo;
    let hex = rgbToHex(fg.map(v => v * k));
    while (k > 0 && contrast(hexToRgb(hex), bg) < target) {
      k = Math.max(0, k - 0.002);
      hex = rgbToHex(fg.map(v => v * k));
    }
    out = hex;
  }
  if (cache.size > 2000) cache.clear();
  cache.set(key, out);
  return out;
}
