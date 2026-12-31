// parchment-means.js - written by scripts/measure-parchment-means.py
//
// The mean colour of each parchment's screen copy, every pixel averaged. The
// renderer lays it at the slot's opacity over the theme's darker gradient stop
// to find the colour behind a label's text, and darkens any text colour that
// reads under 4.5 to 1 there (src/util/ink.js). test-data-integrity.mjs checks
// the theme inks against the same values. Rerun the script after a texture
// changes; do not edit the values by hand.

export const PARCHMENT_MEANS = {
  'parchment-01': '#DDCFAF', 'parchment-02': '#DFD3AD', 'parchment-03': '#D5B692', 'parchment-04': '#A99C83',
  'parchment-05': '#D5B592', 'parchment-06': '#EAE0BF', 'parchment-07': '#D5C6AB', 'parchment-08': '#E9CC91',
  'parchment-09': '#F0C96E', 'parchment-10': '#B29A71', 'parchment-11': '#CBA87F', 'parchment-12': '#C6A366',
  'parchment-13': '#BBA987', 'parchment-14': '#B79A74', 'parchment-15': '#9D6B2B', 'parchment-16': '#D0A464',
};
