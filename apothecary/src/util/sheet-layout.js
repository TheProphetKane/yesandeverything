// sheet-layout.js - where every label sits on the printed page.
//
// One pure module that never touches the page: paper sizes, label-stock presets, and sheetLayout(),
// which turns a label size, a card count (front only, or front and back), a
// paper, a stock and a copy count into the page size, the cell rectangles and
// the scale of each label. render.js builds the print stage from that result
// and draws the print preview from the same result, so the two cannot place a
// label differently. pageRuleCss() writes the @page rule for the chosen paper,
// since a fixed @page in a stylesheet cannot follow state.
//
// Every length is in inches. A4 is stored as its exact millimetre size divided
// by 25.4, and its @page rule names the millimetres so the browser gets the
// paper it expects.
//
// Three modes:
//   plain  one copy, no stock. The four flex layouts the print stylesheet has
//          always had (layout-single, -side-by-side, -stacked, -separate),
//          chosen by pickPlainLayout. The cells reported here are where those
//          flex rules put each card, so the preview can draw them.
//   grid   more than one copy, no stock. As many labels as fit across and
//          down inside the page margin, at the chosen size, with the same gap
//          the plain layouts use.
//   stock  a label-stock preset. The stock's own cells, and each label scaled
//          to fit inside its cell with the aspect kept, centred, held a small
//          safety inset away from the cut line.
//
// In the grid and stock modes a copy is one card, or a front card followed by
// its back card in the next cell, and copies past the first page carry on to
// a second page.

// The page margin and the gap between cards, the same values the
// #print-stage rule in styles/label.css uses for the plain layouts.
export const PAGE_PAD = 0.25;
export const CARD_GAP = 0.15;

// The most copies one print will lay out. Each copy is a full label tree in
// the print stage, so the cap keeps a typo from building thousands of them.
export const COPIES_MAX = 100;

// How far a label scaled onto stock stays inside its cell on every side, so a
// printer that feeds a hair off square still lands the art inside the cut.
export const STOCK_SAFE_INSET = 0.0625;

export const PAPER_SIZES = {
  letter: { id: 'letter', label: 'US Letter (8.5 x 11 in)', wIn: 8.5, hIn: 11, cssW: '8.5in', cssH: '11in' },
  a4:     { id: 'a4', label: 'A4 (210 x 297 mm)', wIn: 210 / 25.4, hIn: 297 / 25.4, cssW: '210mm', cssH: '297mm' },
};
export const DEFAULT_PAPER_ID = 'letter';

// The three Avery sheets, all on US Letter. Each cell's top-left corner is
// (leftIn + col * colPitchIn, topIn + row * rowPitchIn) and the cell is
// labelWIn by labelHIn.
export const STOCK_PRESETS = {
  'avery-5160': {
    id: 'avery-5160', label: 'Avery 5160 (30 labels, 2.625 x 1 in)', paper: 'letter',
    cols: 3, rows: 10, labelWIn: 2.625, labelHIn: 1,
    topIn: 0.5, leftIn: 0.1875, colPitchIn: 2.75, rowPitchIn: 1,
  },
  'avery-5163': {
    id: 'avery-5163', label: 'Avery 5163 (10 labels, 4 x 2 in)', paper: 'letter',
    cols: 2, rows: 5, labelWIn: 4, labelHIn: 2,
    topIn: 0.5, leftIn: 0.15625, colPitchIn: 4.1875, rowPitchIn: 2,
  },
  'avery-8164': {
    id: 'avery-8164', label: 'Avery 8164 (6 labels, 4 x 3.3333 in)', paper: 'letter',
    cols: 2, rows: 3, labelWIn: 4, labelHIn: 3.3333,
    topIn: 0.5, leftIn: 0.15625, colPitchIn: 4.1875, rowPitchIn: 3.3333,
  },
};

// Floating point slack for the fit checks, far below anything a printer resolves.
const EPS = 1e-9;

export function clampCopies(n) {
  const v = Math.floor(Number(n));
  if (!Number.isFinite(v) || v < 1) return 1;
  return Math.min(v, COPIES_MAX);
}

// The line under the Copies field when clampCopies had to change what was
// typed, or '' when the count stood as entered. A count outside the range used
// to be clamped with no word, so 500 quietly printed 100.
export function copiesNotice(raw) {
  const text = String(raw ?? '').trim();
  const n = Number(text);
  const kept = clampCopies(text);
  if (text !== '' && Number.isFinite(n) && n === kept) return '';
  if (Number.isFinite(n) && n > COPIES_MAX) {
    return `A sheet print holds at most ${COPIES_MAX} copies, so the count was set to ${COPIES_MAX}.`;
  }
  if (Number.isFinite(n) && n >= 1) {
    return `Copies come in whole numbers, so ${text} was set to ${kept}.`;
  }
  return `Copies run from 1 to ${COPIES_MAX}, so the count was set to 1.`;
}

// The print button's wording: one copy prints a label, more print a sheet.
export function printButtonLabel(copies) {
  return clampCopies(copies) > 1 ? 'Print Sheet' : 'Print Label';
}

// The page settings saved for one label kind, with every unknown id sent to
// the default: US Letter, no stock. Only a registry's own keys count, so a
// name every object inherits, such as toString, is unknown here too. A stock carries its own paper, so a stock
// always wins over a paper saved beside it.
export function pageForTemplate(printPage, templateId) {
  const entry = printPage && typeof printPage === 'object' ? printPage[templateId] : null;
  const stockId = entry && typeof entry.stock === 'string' && Object.hasOwn(STOCK_PRESETS, entry.stock) ? entry.stock : null;
  let paperId = entry && typeof entry.paper === 'string' && Object.hasOwn(PAPER_SIZES, entry.paper) ? entry.paper : DEFAULT_PAPER_ID;
  if (stockId) paperId = STOCK_PRESETS[stockId].paper;
  return { paperId, stockId };
}

// The plain-paper layout class for one copy. Moved here from render.js; the
// print stage and the renderer tests import it from this module.
export function pickPlainLayout({ wIn, hIn }, cardCount, paper = PAPER_SIZES.letter, gap = CARD_GAP, pad = PAGE_PAD) {
  if (cardCount <= 1) return 'layout-single';
  const usableW = paper.wIn - 2 * pad;
  const usableH = paper.hIn - 2 * pad;
  if (cardCount * wIn + (cardCount - 1) * gap <= usableW) return 'layout-side-by-side';
  if (cardCount * hIn + (cardCount - 1) * gap <= usableH) return 'layout-stacked';
  return 'layout-separate';
}

// How many labels of one size fit across and down inside the page margin. n
// cards with n - 1 gaps fit when n * size + (n - 1) * gap <= usable, so the
// largest n is floor((usable + gap) / (size + gap)). A label bigger than the
// usable area gets one cell, scaled down to fit it.
export function plainGrid({ wIn, hIn }, paper, gap = CARD_GAP, pad = PAGE_PAD) {
  const usableW = paper.wIn - 2 * pad;
  const usableH = paper.hIn - 2 * pad;
  const cols = Math.floor((usableW + gap) / (wIn + gap) + EPS);
  const rows = Math.floor((usableH + gap) / (hIn + gap) + EPS);
  if (cols >= 1 && rows >= 1) return { cols, rows, scale: 1 };
  return { cols: 1, rows: 1, scale: Math.min(usableW / wIn, usableH / hIn) };
}

// The largest copy of a label that fits inside a cell with its aspect kept,
// centred in the cell and held `inset` away from every edge.
export function fitInCell(cell, { wIn, hIn }, inset = 0) {
  const availW = cell.w - 2 * inset;
  const availH = cell.h - 2 * inset;
  const scale = Math.min(availW / wIn, availH / hIn);
  const w = wIn * scale;
  const h = hIn * scale;
  return { scale, rect: { x: cell.x + (cell.w - w) / 2, y: cell.y + (cell.h - h) / 2, w, h } };
}

// The cells a stock offers on one sheet, in reading order.
export function stockCells(stock) {
  const out = [];
  for (let r = 0; r < stock.rows; r++) {
    for (let c = 0; c < stock.cols; c++) {
      out.push({ x: stock.leftIn + c * stock.colPitchIn, y: stock.topIn + r * stock.rowPitchIn, w: stock.labelWIn, h: stock.labelHIn });
    }
  }
  return out;
}

const SIDES = ['front', 'back'];

// Where the plain flex layouts put each card. layout-single, -side-by-side
// and -stacked pad the page by PAGE_PAD and gap the cards by CARD_GAP;
// layout-separate gives each card its own page with a PAGE_PAD margin.
function plainPages(label, cardCount, cls) {
  const card = (i, x, y) => {
    const rect = { x, y, w: label.wIn, h: label.hIn };
    return { side: SIDES[i], copy: 0, scale: 1, cell: rect, rect };
  };
  const n = Math.max(1, cardCount);
  if (cls === 'layout-separate') {
    return Array.from({ length: n }, (_, i) => ({ slots: [], cells: [card(i, PAGE_PAD, PAGE_PAD)] }));
  }
  const cells = [];
  for (let i = 0; i < n; i++) {
    if (cls === 'layout-stacked') cells.push(card(i, PAGE_PAD, PAGE_PAD + i * (label.hIn + CARD_GAP)));
    else cells.push(card(i, PAGE_PAD + i * (label.wIn + CARD_GAP), PAGE_PAD));
  }
  return [{ slots: [], cells }];
}

// Fill the slots of each page with copies, each copy taking cardCount slots.
function fillPages(slotsPerPage, copies, cardCount, place) {
  const pages = [];
  const total = copies * cardCount;
  for (let i = 0; i < total; i++) {
    const p = Math.floor(i / slotsPerPage.length);
    if (!pages[p]) pages[p] = { slots: slotsPerPage, cells: [] };
    const slot = slotsPerPage[i % slotsPerPage.length];
    pages[p].cells.push({ side: SIDES[i % cardCount], copy: Math.floor(i / cardCount), ...place(slot) });
  }
  return pages;
}

// The whole print layout. label is the chosen physical size { wIn, hIn };
// cardCount is 1 for a front alone or 2 for a front and a back.
export function sheetLayout({ label, cardCount = 1, paperId = DEFAULT_PAPER_ID, stockId = null, copies = 1 }) {
  const stock = typeof stockId === 'string' && Object.hasOwn(STOCK_PRESETS, stockId) ? STOCK_PRESETS[stockId] : null;
  const pickId = stock ? stock.paper : paperId;
  const paper = typeof pickId === 'string' && Object.hasOwn(PAPER_SIZES, pickId) ? PAPER_SIZES[pickId] : PAPER_SIZES[DEFAULT_PAPER_ID];
  const n = clampCopies(copies);
  const cards = cardCount >= 2 ? 2 : 1;
  const base = { paper, stock, copies: n, cardCount: cards };

  if (stock) {
    const slots = stockCells(stock);
    const pages = fillPages(slots, n, cards, (cell) => {
      const fit = fitInCell(cell, label, STOCK_SAFE_INSET);
      return { cell, rect: fit.rect, scale: fit.scale };
    });
    return { ...base, mode: 'stock', layoutClass: 'layout-sheet', cols: stock.cols, rows: stock.rows, perPage: slots.length, pages };
  }

  if (n > 1) {
    const g = plainGrid(label, paper);
    const w = label.wIn * g.scale;
    const h = label.hIn * g.scale;
    const slots = [];
    for (let r = 0; r < g.rows; r++) {
      for (let c = 0; c < g.cols; c++) {
        slots.push({ x: PAGE_PAD + c * (w + CARD_GAP), y: PAGE_PAD + r * (h + CARD_GAP), w, h });
      }
    }
    const pages = fillPages(slots, n, cards, (cell) => ({ cell, rect: cell, scale: g.scale }));
    return { ...base, mode: 'grid', layoutClass: 'layout-sheet', cols: g.cols, rows: g.rows, perPage: slots.length, pages };
  }

  const layoutClass = pickPlainLayout(label, cards, paper);
  const pages = plainPages(label, cards, layoutClass);
  return { ...base, mode: 'plain', layoutClass, cols: null, rows: null, perPage: null, pages };
}

// The page rule for a layout: the paper size with no browser margin, and the
// print stage sized to match. Written into one managed <style> element by
// render.js, since an @page rule cannot live in a style attribute.
export function pageRuleCss(layout) {
  const paper = (layout && layout.paper) || PAPER_SIZES[DEFAULT_PAPER_ID];
  return `@page { size: ${paper.cssW} ${paper.cssH}; margin: 0; }\n`
    + `@media print { #print-stage { width: ${paper.cssW}; height: ${paper.cssH}; } }\n`;
}

// An inch length for an inline style, rounded to a ten-thousandth of an inch.
export function inches(n) {
  return `${Number(n.toFixed(4))}in`;
}

// A one-line account of a layout for the editor's Output section.
export function describeLayout(layout) {
  const paper = layout.paper.label;
  const pages = layout.pages.length;
  const pageWord = pages === 1 ? '1 page' : `${pages} pages`;
  const copyWord = layout.copies === 1 ? '1 copy' : `${layout.copies} copies`;
  const backNote = layout.cardCount === 2 ? ', each front followed by its back' : '';
  if (layout.mode === 'stock') {
    return `${layout.stock.label}: ${copyWord} on ${pageWord}${backNote}, each scaled to fit its cell.`;
  }
  if (layout.mode === 'grid') {
    return `${paper}: ${layout.cols} across and ${layout.rows} down, ${copyWord} on ${pageWord}${backNote}.`;
  }
  return `${paper}: ${copyWord} on ${pageWord}.`;
}
