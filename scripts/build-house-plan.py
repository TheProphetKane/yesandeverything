"""Build the house pages for the new house: the plan and every page beside it.

    python scripts/build-house-plan.py          writes every page in PAGES below, all under house-plan/
    python scripts/build-house-plan.py --check  exits 1 when any page on disk differs from a fresh build

Each page's source is a markdown file in docs/ that the prose gate measures: docs/HOUSE-PLAN-MAIN.md
for the plan, docs/HOUSE-PLAN-FLOORS.md for the floors, docs/HOUSE-PLAN-BASEMENT-LAYOUTS.md for the basement,
docs/HOUSE-PLAN-DND-ROOM.md for the D&D room build, docs/HOUSE-PLAN-BIN-SHELVES.md for the bin shelves and
docs/HOUSE-PLAN-DONE.md for the closed work. Edit the source, build, ship; never edit a page by hand. Every
page opens on the same menu of every house page (NAV), so nothing needs a typed address.

A table with a Job column and a Cost column is a list of jobs: each row becomes a card keyed by the
{#short-name} that ends its Job cell (the build stops on a row without one, a pin used twice, or one past 80
characters, the Worker's limit), (the mark and the short name, the price, the date, who, what it takes, then
the cost detail), and the section closes on its totals, needed, wanted and the two together. The family does
every job, nothing is hired out (Nick, 2026-12-02), so a priced row whose Who names nobody in the family
stops the build. A cost cell opens on that row's figure and the words that qualify it; a colon or a
semicolon starts the detail. A line holding {{headline}} becomes the budget at a glance, and a line holding
{{summary}} becomes the one list of every job with its price and the total. A table opening on #, Item, Who
and Cost in the area with more columns behind them is the closing table: those four stay in the row and the
rest fold under it, opened by the row's button. Any other table becomes cards on a phone, each cell labeled
with its column.
A line holding {{floor-plans}} becomes the plan's picture gallery; a line holding a FIGURES key in braces
becomes that drawing: {{layout-office}} from scripts/draw-basement-layouts.py, {{main-floor}} and
{{upper-floor}} from scripts/draw-house-floors.py, {{dnd-room}}, {{tote-shelf}} and {{box-shelf}} from
scripts/draw-house-builds.py. Pictures open in a pop-out over the page, or full size in a new tab without
scripts.

The build needs one package from outside the standard library, markdown (python -m pip install --user
markdown). Nothing else pins it, so MARKDOWN_BUILT_WITH below records the version the pages on disk were
last built and checked with. A newer version can write the same source as different markup, and then
--check calls every page stale with no source changed: when the installed version is not the recorded one,
--check says so beside the stale pages. Read the difference, build, and move the record.
"""

import datetime
import hashlib
import html
import math
import re
import sys
from pathlib import Path

import markdown

ROOT = Path(__file__).resolve().parent.parent

# The version of the markdown package the pages on disk were last built and checked with (2026-12-25,
# under Python 3.11). Move it in the same change as a build made under another version.
MARKDOWN_BUILT_WITH = "3.10.2"

# The one menu every house page opens on, in this order. The house search and its reports retired on
# 2026-12-02, when Nick asked for a single house site; this menu is how every page is found.
NAV = [
    ("/house-plan/", "The plan"),
    ("/house-plan/floors/", "Floor plans"),
    ("/house-plan/basement/", "Basement"),
    ("/house-plan/dnd-room/", "D&D room"),
    ("/house-plan/bins/", "Bin shelves"),
    ("/house-plan/done/", "Closed work"),
]

PLAN_GALLERY = [
    {
        "thumb": "floors/main.svg",
        "page": "floors/",
        "title": "The main floor",
        "text": "Every room colored by its use and furnished as a first pass: the sectional, the toy room with "
                "the train table, the frog shelf, and tables for the breakfast and dining rooms.",
    },
    {
        "thumb": "floors/upper.svg",
        "page": "floors/#the-upper-floor",
        "title": "The upper floor",
        "text": "The king bed facing the television, the infant's crib, the toddler's bed, and the guest "
                "room's full bed.",
    },
    {
        "thumb": "basement/layout-office.svg",
        "page": "basement/",
        "title": "The basement",
        "text": "The layout Nick chose: the D&D studio beside the office with a door between them, the bins "
                "by the utilities, the finished room as the craft room, the lounge and the 25-foot putting lane.",
    },
    {
        "thumb": "dnd-room/dnd-room.svg",
        "page": "dnd-room/",
        "title": "The D&D room build",
        "text": "The first room built: closets back to back on the office wall, the connecting door at the "
                "foundation end, every material with its price and where it comes from.",
    },
    {
        "thumb": "bins/tote-shelf.svg",
        "page": "bins/",
        "title": "The bin room shelves",
        "text": "Lowe's tote shelf, sized for the Sterilite 27-gallon totes: a 4 by 4 and a 3 by 4 for 28 "
                "totes, a shelf for cardboard boxes, the cut lists, the shopping list and the cost.",
    },
]

PAGES = [
    {
        "src": ROOT / "docs" / "HOUSE-PLAN-MAIN.md",
        "out": ROOT / "house-plan" / "index.html",
        "eyebrow": "The new house: what is left to do",
        "description": "The family's plan for the new house: every job still to do, priced as the family does it.",
        "status_first": True,
    },
    {
        "src": ROOT / "docs" / "HOUSE-PLAN-FLOORS.md",
        "out": ROOT / "house-plan" / "floors" / "index.html",
        "eyebrow": "Every floor, 1 square to the foot",
        "description": "The main floor, the upper floor and the basement of the new house, every room colored by its use.",
        "status_first": False,
    },
    {
        "src": ROOT / "docs" / "HOUSE-PLAN-BASEMENT-LAYOUTS.md",
        "out": ROOT / "house-plan" / "basement" / "index.html",
        "eyebrow": "The basement layout, 1 square to the foot",
        "description": "The basement layout for the new house: the D&D studio beside the office, the bins by the utilities, the craft room, the bath and the putting lane.",
        "status_first": False,
    },
    {
        "src": ROOT / "docs" / "HOUSE-PLAN-DND-ROOM.md",
        "out": ROOT / "house-plan" / "dnd-room" / "index.html",
        "eyebrow": "The D&D room, built by the family",
        "description": "The D&D room build: the drawing, every material with its price and source, the tools and the order of work.",
        "status_first": False,
    },
    {
        "src": ROOT / "docs" / "HOUSE-PLAN-BIN-SHELVES.md",
        "out": ROOT / "house-plan" / "bins" / "index.html",
        "eyebrow": "Bin room shelves: 28 totes and a wall of boxes",
        "description": "Tote shelves and a box shelf for the basement bin room: the drawings, the cut lists, the shopping list with prices and the build steps.",
        "status_first": False,
    },
    {
        "src": ROOT / "docs" / "HOUSE-PLAN-DONE.md",
        "out": ROOT / "house-plan" / "done" / "index.html",
        "eyebrow": "Closed work and the inspection record",
        "description": "Work on the new house that is finished, closed at the sale, or paid for outside the plan, with the inspection record.",
        "status_first": False,
    },
]

# The plan carries a hash of itself in this tag, and an open plan compares it with the page the site serves now.
BUILD_META = "house-plan-build"

# The page loads this sheet as a print sheet, then switches it on, so a slow font server cannot hold back
# the first paint.
FONTS = ("https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,700;12..96,800"
         "&family=Atkinson+Hyperlegible:ital,wght@0,400;0,700;1,400&family=IBM+Plex+Mono:wght@500;700&display=swap")

# The stylesheet comes in three parts, in this order. Every page takes STYLE; the plan adds PLAN_STYLE and
# the closed work adds CLOSED_STYLE. The narrow-screen rules win by coming last, so each part keeps its own
# after its base rules. The switch button is in STYLE because both of those pages have one.
STYLE = """
:root {
  color-scheme: dark;
  --bg: #0b1622; --surface: #122233; --raise: #182c42; --ink: #e8f0f8; --muted: #9fb3c8;
  --line: #24405a; --sea: #4cc3e0; --sea-soft: #12384a; --rose: #ff6f9c; --rose-soft: #3d1a2b;
  --pass: #6fd68f; --pass-soft: #163a24; --violet: #b49cff; --violet-soft: #2a2347;
  --font-display: "Bricolage Grotesque", "Segoe UI", system-ui, sans-serif;
  --font-body: "Atkinson Hyperlegible", "Segoe UI", system-ui, sans-serif;
  --font-data: "IBM Plex Mono", ui-monospace, Consolas, monospace;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html { -webkit-text-size-adjust: 100%; scroll-padding-top: 4.5rem; }
body { margin: 0; background: var(--bg); color: var(--ink); font-family: var(--font-body); font-size: 1rem; line-height: 1.55; }
.wrap { max-width: 1180px; margin: 0 auto; padding: 1.75rem max(16px, 2.5vw) 4rem; display: grid; gap: 1.4rem; }
h1, h2, h3 { font-family: var(--font-display); margin: 0; line-height: 1.15; text-wrap: balance; }
h1 { font-size: clamp(1.9rem, 5vw, 2.9rem); font-weight: 800; }
h2 { font-size: 1.45rem; font-weight: 800; margin-top: 1.4rem; padding-bottom: 0.35rem; border-bottom: 2px solid var(--line); }
h3 { font-size: 1.1rem; font-weight: 700; }
p { margin: 0; max-width: 80ch; }
a { color: var(--sea); text-underline-offset: 3px; }
a:focus-visible, button:focus-visible { outline: 3px solid var(--rose); outline-offset: 2px; border-radius: 6px; }
header { display: grid; gap: 0.55rem; }
.site-nav { position: sticky; top: 0; z-index: 4; display: flex; flex-wrap: nowrap; overflow-x: auto; gap: 0.4rem; margin: 0 -5px; padding: 0.55rem 5px; background: var(--bg); border-bottom: 1px solid var(--line); }
.site-nav > * { flex-shrink: 0; white-space: nowrap; }
.site-nav a { font-family: var(--font-data); font-size: 0.85rem; font-weight: 700; padding: 0.35rem 0.8rem; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); color: var(--ink); text-decoration: none; }
.site-nav a:hover { border-color: var(--sea); color: var(--sea); }
.site-nav a[aria-current="page"] { background: var(--sea-soft); border-color: var(--sea); color: var(--sea); }
.crumb, .eyebrow { font-family: var(--font-data); font-size: 0.82rem; }
.eyebrow { letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
figure.layout { background: #fff; border-radius: 12px; overflow: hidden; border: 1px solid var(--line); }
figure.layout a.shot { display: block; cursor: zoom-in; line-height: 0; }
figure.layout img { width: 100%; max-width: 980px; height: auto; display: block; margin: 0 auto; }
figure.layout figcaption { background: var(--surface); padding: 0.5rem 0.9rem; font-family: var(--font-data); font-size: 0.82rem; }
.table-wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); }
table { width: 100%; border-collapse: collapse; font-size: 0.95rem; }
th { text-align: left; font-family: var(--font-data); font-size: 0.76rem; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted); background: var(--raise); padding: 0.6rem 0.75rem; border-bottom: 1px solid var(--line); vertical-align: bottom; }
td { padding: 0.6rem 0.75rem; border-bottom: 1px solid var(--line); vertical-align: top; }
tr:last-child td { border-bottom: 0; }
tbody tr:nth-child(even) td { background: rgba(255, 255, 255, 0.025); }
td.c-item { font-weight: 700; }
td.c-source { color: var(--muted); font-size: 0.88rem; min-width: 12rem; }
table.t-facts td.c-fact { min-width: 24rem; }
ul { margin: 0; padding-left: 1.2rem; max-width: 80ch; display: grid; gap: 0.35rem; }
button.switch { font: inherit; font-family: var(--font-data); font-size: 0.78rem; background: var(--raise); color: var(--ink); border: 1px solid var(--line); border-radius: 8px; padding: 0.3rem 0.7rem; cursor: pointer; }
button.switch:hover { border-color: var(--sea); }
#newer-build { position: sticky; right: 0; }
dialog { border: 0; padding: 0; background: var(--surface); color: var(--ink); border-radius: 12px; width: min(96vw, 1800px); max-height: 94vh; }
dialog[open] { display: flex; flex-direction: column; }
dialog::backdrop { background: rgba(3, 8, 14, 0.82); }
dialog .bar { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding: 0.6rem 0.9rem; border-bottom: 1px solid var(--line); font-family: var(--font-data); font-size: 0.85rem; }
dialog .bar > span:last-child { display: flex; flex: none; align-items: center; gap: 1rem; }
dialog .bar button { min-height: 44px; font: inherit; background: var(--raise); color: var(--ink); border: 1px solid var(--line); border-radius: 8px; padding: 0.35rem 0.8rem; cursor: pointer; }
dialog .pic { flex: 1 1 auto; min-height: 0; overflow: auto; background: #fff; }
dialog .pic img { display: block; width: 100%; height: auto; }
@media (max-width: 860px) {
  .table-wrap.cards { border: 0; background: none; overflow: visible; }
  .cards table, .cards tbody, .cards tr, .cards td { display: block; width: 100%; }
  .cards thead { display: none; }
  .cards tbody tr { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; margin-bottom: 0.8rem; padding: 0.35rem 0; }
  .cards tbody tr:nth-child(even) td { background: none; }
  .cards td { display: grid; grid-template-columns: 5.8rem 1fr; gap: 0.6rem; border-bottom: 0; padding: 0.35rem 0.9rem; min-width: 0 !important; white-space: normal !important; }
  .cards td::before { content: attr(data-label); font-family: var(--font-data); font-size: 0.7rem; letter-spacing: 0.04em; text-transform: uppercase; color: var(--muted); padding-top: 0.2rem; }
  .cards td:empty { display: none; }
}
"""

PLAN_STYLE = """
.status { background: var(--pass-soft); border-left: 6px solid var(--pass); border-radius: 0 12px 12px 0; padding: 0.8rem 1.1rem; max-width: none; }
.gallery { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr)); gap: 1rem; }
.plan-card { background: var(--surface); border: 1px solid var(--line); border-radius: 14px; overflow: hidden; display: grid; }
.plan-card a.shot { display: block; background: #fff; line-height: 0; cursor: zoom-in; }
.plan-card img { width: 100%; height: 220px; object-fit: contain; background: #fff; }
.plan-card .words { padding: 0.8rem 1rem 1rem; display: grid; gap: 0.35rem; }
.plan-card b { font-family: var(--font-display); font-size: 1.05rem; }
.plan-card small { color: var(--muted); font-size: 0.9rem; }
.plan-card .links { display: flex; flex-wrap: wrap; gap: 0.4rem 1rem; font-family: var(--font-data); font-size: 0.82rem; }
.plan-card a.page-link { display: block; background: #fff; line-height: 0; }
tr.total td { background: var(--raise) !important; border-top: 2px solid var(--sea); font-weight: 700; }
.tag { display: inline-block; font-family: var(--font-data); font-size: 0.7rem; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; border-radius: 999px; padding: 0.05rem 0.55rem; margin-right: 0.45rem; vertical-align: 0.15em; white-space: nowrap; }
.tag.need { background: var(--rose-soft); color: var(--rose); }
.tag.want { background: var(--violet-soft); color: var(--violet); }
.tag.fail { background: var(--raise); color: var(--muted); border: 1px solid var(--line); }
.tag.all { background: var(--sea-soft); color: var(--sea); }
ul.notes { color: var(--muted); }
.glance { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 250px), 1fr)); gap: 0.8rem; }
.tile { background: var(--surface); border: 1px solid var(--line); border-top: 5px solid var(--line); border-radius: 12px; padding: 0.8rem 1rem 0.9rem; display: grid; gap: 0.3rem; }
.tile.need { border-top-color: var(--rose); }
.tile.want { border-top-color: var(--violet); }
.tile.all { border-top-color: var(--sea); background: var(--raise); }
.tile .row { display: flex; justify-content: space-between; align-items: baseline; gap: 0.8rem; font-variant-numeric: tabular-nums; }
.tile .row span { font-family: var(--font-data); font-size: 0.74rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
.tile .row b { font-size: 1.08rem; }
.tile .row.fam b { color: var(--pass); }
.tile .row.hire b { color: var(--sea); }
.glance-note { color: var(--muted); font-size: 0.92rem; }
.jobs { display: grid; gap: 0.7rem; }
.job { background: var(--surface); border: 1px solid var(--line); border-left: 6px solid var(--line); border-radius: 10px; padding: 0.8rem 1.05rem 0.9rem; display: grid; gap: 0.4rem; }
.job.need { border-left-color: var(--rose); }
.job.want { border-left-color: var(--violet); }
.job:target { outline: 3px solid var(--sea); outline-offset: 2px; }
.job-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 0.5rem 1rem; }
.prices { display: flex; flex-wrap: wrap; gap: 0.45rem; }
.price { display: grid; border-radius: 8px; padding: 0.25rem 0.65rem; font-variant-numeric: tabular-nums; font-weight: 700; font-size: 0.95rem; min-width: 8.5rem; }
.price small { font-family: var(--font-data); font-size: 0.7rem; font-weight: 500; text-transform: uppercase; letter-spacing: 0.06em; opacity: 0.85; }
.price em { font-style: normal; font-weight: 400; font-size: 0.78rem; opacity: 0.85; }
.price.fam { background: var(--pass-soft); color: var(--pass); }
.price.hire { background: var(--sea-soft); color: var(--sea); }
.price.aside { background: var(--raise); color: var(--muted); border: 1px dashed var(--line); }
.when { font-family: var(--font-data); font-size: 0.84rem; color: var(--ink); }
.when .meta { color: var(--muted); }
.job .what { max-width: 90ch; }
.job .detail { color: var(--muted); font-size: 0.9rem; max-width: 90ch; }
.job .detail b { font-family: var(--font-data); font-size: 0.74rem; text-transform: uppercase; letter-spacing: 0.05em; }
table.t-total, table.t-summary { font-variant-numeric: tabular-nums; }
table.t-total td:not(:first-child), table.t-summary td:not(:first-child) { white-space: nowrap; }
table.t-total td:nth-child(2), table.t-summary td:nth-child(2) { color: var(--pass); }
table.t-total td:nth-child(3), table.t-summary td:nth-child(3) { color: var(--sea); }
table.t-summary tr.group th { background: var(--bg); padding-top: 0.9rem; }
table.t-summary td small { display: block; color: var(--muted); font-size: 0.76rem; font-weight: 400; }
.section-note { color: var(--muted); font-size: 0.9rem; }
.tag.done-tag { display: none; background: var(--pass-soft); color: var(--pass); }
.job.done .tag.done-tag, tr.done .tag.done-tag { display: inline-block; }
.job.done .name, tr.done td:first-child a { text-decoration: line-through; text-decoration-thickness: 2px; }
.job.done { background: var(--bg); }
tr.done td { color: var(--muted) !important; }
.controls { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; padding-top: 0.2rem; }
.done-label { display: inline-flex; align-items: center; justify-content: center; min-width: 24px; min-height: 24px; gap: 0.4rem; font-family: var(--font-data); font-size: 0.82rem; cursor: pointer; }
input.done-box { width: 1.15rem; height: 1.15rem; accent-color: var(--pass); cursor: pointer; margin: 0; }
.list-done { display: inline-flex; align-items: center; justify-content: center; min-width: 24px; min-height: 24px; vertical-align: middle; margin-right: 0.5rem; cursor: pointer; }
.who-bar { color: var(--muted); font-size: 0.9rem; }
button.linkish { font: inherit; background: none; border: 0; padding: 0; color: var(--sea); text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.plan-foot { position: fixed; left: 50%; bottom: 1rem; transform: translateX(-50%); width: min(92vw, 640px); z-index: 5; display: grid; gap: 0.5rem; pointer-events: none; }
.plan-foot > * { pointer-events: auto; }
.plan-note, .plan-saving { color: var(--ink); border-radius: 10px; padding: 0.6rem 0.9rem; max-width: none; }
.plan-note { background: var(--rose-soft); border: 1px solid var(--rose); white-space: pre-line; max-height: 40vh; overflow-y: auto; }
.plan-saving { background: var(--raise); border: 1px solid var(--line); }
#plan-note-close { justify-self: end; min-height: 44px; }
details.changes { color: var(--muted); }
details.changes summary { cursor: pointer; color: var(--ink); }
details.changes ol { margin: 0.6rem 0 0; padding-left: 1.2rem; display: grid; gap: 0.25rem; font-size: 0.9rem; }
@media (max-width: 860px) {
  table.t-total, table.t-summary { font-size: 0.86rem; }
  table.t-total td, table.t-total th, table.t-summary td, table.t-summary th { padding: 0.5rem 0.5rem; }
  table.t-total td:not(:first-child), table.t-summary td:not(:first-child) { white-space: normal; }
  .price { min-width: 0; flex: 1 1 8rem; }
  .prices { width: 100%; }
  .plan-card img { height: 200px; }
}
"""

CLOSED_STYLE = """
table.t-close td.c-num { color: var(--muted); font-family: var(--font-data); font-size: 0.82rem; white-space: nowrap; }
table.t-close tr.close-row { cursor: pointer; }
table.t-close tr.close-row:hover td { background: var(--raise) !important; }
table.t-close tr.close-group th { background: var(--bg); color: var(--ink); text-transform: none; letter-spacing: 0; font-family: var(--font-display); font-size: 1rem; padding: 1rem 0.75rem 0.5rem; border-top: 1px solid var(--line); }
table.t-close tr.close-group th .sum { float: right; font-family: var(--font-data); font-size: 0.82rem; color: var(--muted); font-weight: 500; }
table.t-close tr.close-group:first-child th { border-top: 0; padding-top: 0.8rem; }
table.t-close td.c-cost { white-space: nowrap; font-variant-numeric: tabular-nums; font-weight: 700; }
table.t-close td.c-who { white-space: nowrap; }
table.t-close td.c-more { text-align: right; white-space: nowrap; }
table.t-close button.more { font: inherit; font-family: var(--font-data); font-size: 0.76rem; background: var(--raise); color: var(--ink); border: 1px solid var(--line); border-radius: 8px; padding: 0.25rem 0.6rem; cursor: pointer; min-width: 3.6rem; }
table.t-close button.more:hover, table.t-close tr.open button.more { border-color: var(--sea); color: var(--sea); }
table.t-close tbody tr:nth-child(even) td { background: none; }
table.t-close tr.close-row.alt td { background: rgba(255, 255, 255, 0.025); }
table.t-close tr.open td, table.t-close tr.close-detail td { background: var(--raise) !important; }
table.t-close tr.open td { border-bottom: 0; }
table.t-close tr.close-detail td { padding: 0.1rem 0.75rem 0.9rem; }
tr.close-detail[hidden] { display: none !important; }
.close-dl { display: grid; gap: 0.45rem; margin: 0; max-width: 100ch; font-size: 0.92rem; }
.close-dl div { display: grid; grid-template-columns: 8rem 1fr; gap: 0.6rem; }
.close-dl dt { font-family: var(--font-data); font-size: 0.7rem; letter-spacing: 0.04em; text-transform: uppercase; color: var(--muted); padding-top: 0.2rem; }
.close-dl dd { margin: 0; }
.close-bar { display: flex; justify-content: flex-end; margin: 0 0 0.5rem; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
@media (max-width: 860px) {
  .cards table.t-close tr.close-detail { margin-top: -0.9rem; border-top: 0; border-radius: 0 0 12px 12px; padding-top: 0; }
  .cards table.t-close td.c-more, .cards table.t-close tr.close-detail td { grid-template-columns: 1fr; }
  .cards table.t-close td.c-more::before, .cards table.t-close tr.close-detail td::before { display: none; }
  .cards table.t-close td.c-more { text-align: left; }
  .cards table.t-close tr.close-group { background: none; border: 0; padding: 0.4rem 0 0; margin-bottom: 0.4rem; }
  .cards table.t-close tr.close-group th { display: block; border-top: 0; padding: 0.6rem 0.2rem 0.2rem; }
  .cards table.t-close tr.close-group th .sum { float: none; display: block; }
  .cards table.t-close td { white-space: normal !important; }
  .close-dl div { grid-template-columns: 1fr; gap: 0.1rem; }
}
"""

SCRIPT = """
(() => {
  const dlg = document.getElementById('pop');
  if (!dlg || !dlg.showModal) return;
  const img = dlg.querySelector('img'), title = dlg.querySelector('.title'), full = dlg.querySelector('.full'), pic = dlg.querySelector('.pic');
  document.querySelectorAll('a.shot').forEach(a => a.addEventListener('click', ev => {
    ev.preventDefault();
    img.src = a.href; img.alt = a.dataset.title; title.textContent = a.dataset.title; full.href = a.href;
    zoom(false); dlg.showModal();
  }));
  // Twice the larger of the drawing's own width and the box's, so a tap always enlarges it.
  function zoom(on) {
    img.style.width = on ? 2 * Math.max(img.naturalWidth, pic.clientWidth) + 'px' : '';
  }
  img.addEventListener('click', () => zoom(!img.style.width));
  dlg.querySelector('.close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', ev => { if (ev.target === dlg) dlg.close(); });
})();
"""

CLOSE_SCRIPT = """
(() => {
  if (!document.querySelector('table.t-close')) return;
  const set = (btn, open) => {
    const d = document.getElementById(btn.getAttribute('aria-controls'));
    if (!d) return;
    d.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    const word = open ? 'Less' : 'More';
    btn.textContent = word;
    btn.setAttribute('aria-label', btn.getAttribute('aria-label').replace(/^(More|Less)/, word));
    btn.closest('tr').classList.toggle('open', open);
  };
  document.querySelectorAll('table.t-close button.more').forEach(b =>
    b.addEventListener('click', ev => { ev.stopPropagation(); set(b, b.getAttribute('aria-expanded') !== 'true'); }));
  document.querySelectorAll('table.t-close tr.close-row').forEach(r =>
    r.addEventListener('click', ev => {
      if (ev.target.closest('a')) return;
      const b = r.querySelector('button.more');
      set(b, b.getAttribute('aria-expanded') !== 'true');
    }));
  document.querySelectorAll('button[data-close-all]').forEach(all => all.addEventListener('click', () => {
    const open = all.dataset.closeAll === 'open';
    const table = all.parentElement.nextElementSibling.querySelector('table.t-close');
    table.querySelectorAll('button.more').forEach(b => set(b, open));
    all.dataset.closeAll = open ? 'close' : 'open';
    all.textContent = open ? 'Close every row' : 'Open every row';
  }));
})();
"""

PLAN_SCRIPT = r"""
(() => {
  const cards = [...document.querySelectorAll('article.job[data-job]')];
  if (!cards.length) return;
  const API = '/house-plan/api/state';
  const NAME = 'house-search-name';
  const UNSENT = 'house-plan-unsent';
  const LABEL = { need: 'Needed', want: 'Wanted', fail: 'When it fails' };
  const note = document.getElementById('plan-note');
  const noteClose = document.getElementById('plan-note-close');
  const saving = document.getElementById('plan-saving');
  const wrap = document.querySelector('.wrap'), foot = document.querySelector('.plan-foot');
  const whoBar = document.getElementById('who-bar');
  const logEl = document.getElementById('plan-log');
  const rows = [...document.querySelectorAll('tr[data-job]')];
  const tbody = rows.length ? rows[0].parentElement : null;
  const totalRow = tbody ? tbody.querySelector('tr.total') : null;
  const groups = {};
  document.querySelectorAll('tr[data-group]').forEach(r => { groups[r.dataset.group] = r; });
  const byId = {}, base = {};
  cards.forEach(c => { byId[c.dataset.job] = c; base[c.dataset.job] = c.dataset.mark; });
  // saved is the last copy the Worker sent, waiting holds the changes it has not answered yet, and
  // state is what the page draws: the first with the second on top.
  let saved = {}, waiting = [], state = {}, log = [], name = '', queue = Promise.resolve();
  // Reads and taps take numbers in order, so an answer older than the newest one is dropped.
  let turns = 0, newest = 0;
  const notes = new Map();
  try { name = localStorage.getItem(NAME) || ''; } catch (err) { /* asked on the first change */ }
  const pair = s => (s ? s.split(',').map(Number) : null);
  const money = v => '$' + v.toLocaleString('en-US');
  const span = (lo, hi) => (hi ? money(Math.floor(lo / 100) * 100) + ' to ' + money(Math.ceil(hi / 100) * 100) : '$0');
  // A job built as When it fails has no switch, so a mark saved for it could never be taken back.
  const markOf = id => (base[id] !== 'fail' && state[id] && state[id].mark) || base[id];
  const doneOf = id => !!(state[id] && state[id].done);
  function cleanName(raw) {
    const n = String(raw || '').replace(/\s+/g, ' ').trim();
    try { return n.length <= 40 && new RegExp("^\\p{L}[\\p{L} '.-]*$", 'u').test(n) ? n : ''; }
    catch (err) { return n.length <= 40 && /^[A-Za-z][A-Za-z '.-]*$/.test(n) ? n : ''; }
  }
  // Each message has an owner, so one job's save cannot clear another's failure. Every one shows on its
  // own line. The failed read shows only when nothing else is standing, but before the first good read it
  // comes first, since it says why there is nothing to tap. A message about a change keeps that change, so
  // take() can drop it once the shared plan holds the value it asked for.
  function warn(owner, msg, about) {
    notes.delete(owner);
    if (msg) notes.set(owner, { msg, about });
    if (!note) return;
    const own = [...notes].filter(([k]) => k !== 'load').map(([, n]) => n.msg).join('\n');
    const read = (notes.get('load') || {}).msg || '';
    const text = loaded ? own || read : [read, own].filter(Boolean).join('\n');
    if (note.textContent !== text) note.textContent = text;
    note.hidden = !text;
    if (noteClose) noteClose.hidden = !own;
    makeRoom();
  }
  // The strip is fixed over the page, so while it shows the page ends that much lower.
  function makeRoom() {
    if (!wrap || !foot) return;
    const shown = [note, saving].some(el => el && !el.hidden);
    wrap.style.paddingBottom = shown ? 'calc(' + foot.offsetHeight + 'px + 5rem)' : '';
  }
  // Close takes each message away and drops the kept copy of its change, so the next page does not send a
  // change the reader has let go. The failed read's message stays until a read works.
  if (noteClose) noteClose.addEventListener('click', () => {
    [...notes].forEach(([k, { about }]) => {
      if (k === 'load') return;
      notes.delete(k);
      if (about) forget(about);
    });
    warn('name', '');
  });
  function render() {
    const zero = () => ({ need: [0, 0, 0, 0], want: [0, 0, 0, 0] });
    const sec = {}, all = zero();
    let done = 0, counted = 0;
    cards.forEach(c => {
      const id = c.dataset.job, m = markOf(id), d = doneOf(id);
      c.classList.remove('need', 'want');
      if (m !== 'fail') c.classList.add(m);
      const tag = c.querySelector('.tag.mark');
      if (tag) { tag.className = 'tag mark ' + m; tag.textContent = LABEL[m]; }
      c.classList.toggle('done', d);
      const box = c.querySelector('input.done-box');
      if (box) box.checked = d;
      const sw = c.querySelector('button.switch');
      if (sw) {
        sw.textContent = m === 'need' ? 'Move to Wanted' : 'Move to Needed';
        sw.setAttribute('aria-label', sw.textContent + ': ' + c.dataset.name);
      }
      if (m === 'fail') return;
      counted += 1;
      if (d) done += 1;
      const s = sec[c.dataset.sec] || (sec[c.dataset.sec] = zero());
      [[pair(c.dataset.fam), 0], [pair(c.dataset.hire), 2]].forEach(([fig, i]) => {
        if (!fig) return;
        s[m][i] += fig[0]; s[m][i + 1] += fig[1];
        all[m][i] += fig[0]; all[m][i + 1] += fig[1];
      });
    });
    const both = t => t.need.map((v, i) => v + t.want[i]);
    const show = (el, v, side) => { el.textContent = side === 'fam' ? span(v[0], v[1]) : span(v[2], v[3]); };
    document.querySelectorAll('table.t-total[data-sec]').forEach(table => {
      const s = sec[table.dataset.sec] || zero();
      const vals = { need: s.need, want: s.want, both: both(s) };
      table.querySelectorAll('[data-t]').forEach(td => { const [k, side] = td.dataset.t.split('-'); show(td, vals[k], side); });
    });
    document.querySelectorAll('[data-g]').forEach(el => {
      const [k, side] = el.dataset.g.split('-');
      show(el, k === 'all' ? both(all) : all[k], side);
    });
    if (tbody && totalRow) {
      const sorted = rows.slice().sort((a, b) => a.dataset.idx - b.dataset.idx);
      const wanted = ['need', 'want'].flatMap(g =>
        [groups[g], ...sorted.filter(r => markOf(r.dataset.job) === g)]).filter(Boolean);
      // Moving a row drops keyboard focus from the box in it, so a row already in its place stays put.
      const held = document.activeElement;
      let next = totalRow;
      wanted.reverse().forEach(r => {
        if (r.nextElementSibling !== next) tbody.insertBefore(r, next);
        next = r;
      });
      if (held && held !== document.activeElement && tbody.contains(held)) held.focus({ preventScroll: true });
      rows.forEach(r => {
        const d = doneOf(r.dataset.job);
        r.classList.toggle('done', d);
        const b = r.querySelector('input.done-box');
        if (b) b.checked = d;
      });
    }
    const prog = document.getElementById('plan-progress');
    if (prog) prog.textContent = done + ' of ' + counted + ' needed and wanted jobs done.';
  }
  function when(at) {
    try { return new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
    catch (err) { return ''; }
  }
  function sentence(e) {
    const who = e.name || 'Someone';
    const what = byId[e.job].dataset.name;
    const did = e.field === 'done'
      ? (e.to ? 'marked ' + what + ' done' : 'took the done mark off ' + what)
      : 'moved ' + what + ' to ' + (e.to === 'need' ? 'Needed' : 'Wanted');
    return who + ' ' + did + ', ' + when(e.at) + '.';
  }
  function showLog() {
    if (!logEl) return;
    logEl.textContent = '';
    // A change to a job that has since left the page has no name to show, so its line is left out.
    const known = log.filter(e => byId[e.job]);
    (known.length ? known : [null]).forEach(e => {
      const li = document.createElement('li');
      li.textContent = e ? sentence(e)
        : log.length ? 'The latest changes were to jobs no longer on this page.' : 'Nothing has been changed yet.';
      logEl.appendChild(li);
    });
  }
  function showWho() {
    if (!whoBar) return;
    whoBar.textContent = 'Every job has a Done box and a switch between Needed and Wanted, and a change saves for everyone. '
      + (name ? 'Changing as ' + name + '. ' : 'The first change asks for your first name. ');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'linkish';
    b.textContent = name ? 'Not you? Change the name' : 'Set your name now';
    b.addEventListener('click', () => { if (askName(true)) load(); });
    whoBar.appendChild(b);
  }
  function askName(force) {
    warn('name', '');
    if (name && !force) return name;
    const n = window.prompt('Your first name, so everyone can see who changed what. Type the same name on every phone or laptop you use.', name || '');
    if (n === null) return '';
    const clean = cleanName(n);
    if (!clean) { warn('name', 'A name is letters and spaces, up to 40 characters. Nothing was saved.'); return ''; }
    name = clean;
    try { localStorage.setItem(NAME, clean); } catch (err) { /* asked again next load */ }
    showWho();
    return clean;
  }
  function draw() {
    state = Object.assign({}, saved);
    waiting.forEach(w => { state[w.id] = Object.assign({}, state[w.id], { [w.field]: w.value }); });
    render();
    // A change is drawn before it is stored, so the page says which ones are still on their way.
    if (!saving) return;
    const n = waiting.length;
    saving.textContent = n ? 'Saving ' + n + (n === 1 ? ' change' : ' changes') + '. Keep this page open.' : '';
    saving.hidden = !n;
    makeRoom();
  }
  function savedValue(id, field) {
    const kept = saved[id] || {};
    return field === 'done' ? !!kept.done : kept.mark || base[id];
  }
  function take(j) {
    if (!j || !j.jobs || typeof j.jobs !== 'object') throw new Error('The answer was not the saved plan.');
    saved = j.jobs;
    if (Array.isArray(j.log)) log = j.log;
    showLog();
    warn('load', '');
    clearTimeout(retry);
    wait = RETRY;
    [...notes].forEach(([k, { about }]) => { if (about && savedValue(about.id, about.field) === about.value) { warn(k, ''); forget(about); } });
  }
  // Each request gets twenty seconds for its whole answer, body included. It fails when that runs out, when
  // the line drops, or when the body cannot be read.
  const LIMIT = 20000;
  function ask(opts) {
    const cut = new AbortController();
    const limit = setTimeout(() => cut.abort(), LIMIT);
    return fetch(API, Object.assign({ signal: cut.signal }, opts))
      .then(r => r.json().then(j => ({ ok: r.ok, j })))
      .finally(() => clearTimeout(limit));
  }
  // A phone can drop the page before a change is answered, so each one is kept on the phone until it is.
  // A request cut off by sleep or by leaving the page fails like a lost one, so a failure is no answer.
  // The list is read again at every write, because two open copies of the page share it.
  function unsent() {
    try {
      const kept = JSON.parse(localStorage.getItem(UNSENT) || '[]');
      return Array.isArray(kept) ? kept.filter(e => e && typeof e === 'object') : [];
    } catch (err) { return []; }
  }
  function keep(entries) {
    try { localStorage.setItem(UNSENT, JSON.stringify(entries)); } catch (err) { /* this page still holds them */ }
  }
  const forget = c => keep(unsent().filter(e => !(e.job === c.id && e.field === c.field && e.set === c.set)));
  // A kept change goes out again only for a job still on the page, with a value its control can set, and
  // within a day of the tap.
  const KEPT_FOR = 86400000;
  const resendable = e => !!byId[e.job] && !!cleanName(e.name) && e.set > Date.now() - KEPT_FOR
    && (e.field === 'done' ? typeof e.value === 'boolean'
      : e.field === 'mark' && base[e.job] !== 'fail' && (e.value === 'need' || e.value === 'want'));
  let unsure = false;
  function change(id, field, value) {
    const who = askName(false);
    if (!who) { render(); return; }
    const entry = { job: id, field, value, name: who, set: Date.now() };
    // The newest tap on a control is the one to keep.
    keep([...unsent().filter(e => !(e.job === id && e.field === field)), entry]);
    post(entry);
  }
  // A change sent again also says when it left, by the clock that stamped the tap, so the Worker can tell how
  // long it waited even when that clock runs ahead. A new tap does not: its wait holds the time on the line,
  // which could make it look older than the tap before it.
  function post(entry, resent) {
    const { job: id, field, value } = entry;
    const mine = { id, field, value, set: entry.set }, owner = id + ' ' + field;
    const settle = () => { waiting = waiting.filter(w => w !== mine); draw(); };
    const what = byId[id].dataset.name + (field === 'done' ? ' (Done)' : ' (Needed or Wanted)');
    newest = ++turns;
    warn(owner, '');
    waiting.push(mine);
    draw();
    const body = () => JSON.stringify(resent ? Object.assign({}, entry, { sent: Date.now() }) : entry);
    queue = queue.then(() => ask({ method: 'POST', headers: { 'content-type': 'application/json' }, body: body() })
      .then(({ ok, j }) => {
        if (!ok && j && typeof j.error === 'string' && j.error) {
          forget(mine);
          settle();
          warn(owner, 'Not saved: ' + what + '. ' + j.error + ' Try it again.', mine);
          return;
        }
        if (!ok) throw new Error('The save was refused without a reason.');
        take(j);
        forget(mine);
        settle();
        // A stale answer means the Worker kept a change stamped later than this one.
        warn(owner, j.stale && savedValue(id, field) !== value ? 'Somebody changed ' + what + ' more recently. Check it and tap again.' : '', mine);
      })
      .catch(() => {
        // Only a refusal in the Worker's own words says the change was not stored. After any other failure
        // it may have been, so the message says so and the shared state is read again. The phone keeps the
        // change until Close drops it, and the next page sends it under its first time, so the Worker can
        // keep a later tap over it.
        unsure = true;
        settle();
        warn(owner, 'No answer came for ' + what + ', so that change may not have saved. Check it, and tap again if it did not. '
          + 'This page sends it again the next time it opens, unless you press Close.', mine);
      })
      // A page that opened with kept changes put its first read off, and the controls wait on that read.
      .then(() => { if ((unsure || !loaded) && !waiting.length) { unsure = false; load(); } }));
  }
  // While a failed read's message stands and the page is in view, it reads again by itself: after thirty
  // seconds, then after twice as long each time, up to five minutes. There is never more than one timer.
  const RETRY = 30000, RETRY_MOST = 300000;
  let retry = 0, wait = RETRY, loaded = false;
  function again() {
    clearTimeout(retry);
    if (document.visibilityState !== 'visible') return;
    retry = setTimeout(load, wait);
  }
  // The first answer shows every control at once, and Safari does not hold the reader's place through that.
  // This notes the first thing in view below the menu and returns what puts it back where it was.
  function holdPlace() {
    if (!window.scrollY) return () => {};
    const menu = document.querySelector('.site-nav');
    const edge = menu ? menu.getBoundingClientRect().bottom : 0;
    const seen = [...document.querySelectorAll('.wrap > :not(.site-nav, .jobs, .plan-foot), article.job')]
      .find(el => el.getBoundingClientRect().bottom > edge);
    if (!seen) return () => {};
    const top = seen.getBoundingClientRect().top;
    return () => {
      const moved = seen.getBoundingClientRect().top - top;
      if (moved) window.scrollBy(0, moved);
    };
  }
  function load() {
    clearTimeout(retry);
    // The answer to the change on its way carries the whole plan and drops this timer.
    if (waiting.length) { again(); return; }
    const turn = ++turns;
    // The Worker names who made each change only to a reader whose own name is already in the log.
    ask({ cache: 'no-store', headers: name ? { 'x-viewer-name': encodeURIComponent(name) } : {} })
      .then(({ ok, j }) => {
        if (!ok) throw new Error('the saved changes did not load.');
        if (turn < newest) return;
        take(j);
        newest = turn;
        const putBack = loaded ? () => {} : holdPlace();
        loaded = true;
        draw();
        document.querySelectorAll('.controls, .list-done, #who-bar, #plan-progress, details.changes')
          .forEach(el => { el.hidden = false; });
        putBack();
      })
      .catch(() => {
        // With no shared state yet the page stays the plan as written, with no controls.
        if (turn < newest) return;
        newest = turn;
        warn('load', 'The saved changes did not load, so finished jobs may show as open.'
          + (loaded ? '' : ' The Done boxes and switches will show when they do, and this page keeps trying.'));
      })
      .then(() => { if (notes.has('load')) { again(); wait = Math.min(wait * 2, RETRY_MOST); } });
  }
  // The jobs and prices are written into the page, so an open plan keeps the ones it loaded. It compares
  // its own build mark with the one the site serves now and offers the newer page, never reloading by
  // itself. The site's cache can answer ten minutes old, so one differing read is not enough: a second,
  // more than ten minutes later, has to differ too.
  const BUILD_WAIT = 600000;
  const buildTag = document.querySelector('meta[name="house-plan-build"]');
  const mine = buildTag ? buildTag.content : '';
  const newer = document.getElementById('newer-build');
  let differedAt = 0;
  function checkBuild() {
    if (!mine || !newer) return;
    fetch(location.pathname, { cache: 'no-cache' })
      .then(r => (r.ok ? r.text() : ''))
      .then(text => {
        const theirs = (/<meta name="house-plan-build" content="([0-9a-f]+)">/.exec(text) || [])[1];
        if (!theirs) return;
        if (theirs === mine) { differedAt = 0; newer.hidden = true; return; }
        if (!differedAt) differedAt = Date.now();
        else if (Date.now() - differedAt > BUILD_WAIT) newer.hidden = false;
      })
      .catch(() => { /* a failed read says nothing about the build */ });
  }
  // A change still on its way is answered before the page goes. When it did not save, the message saying so
  // lives in this page alone, so the page stays. The next press loads the newer version, since that message
  // was already standing.
  if (newer) newer.addEventListener('click', () => {
    const standing = new Set(notes.values());
    queue.then(() => {
      if (![...notes.values()].some(n => n.about && !standing.has(n))) location.reload();
    });
  });
  cards.forEach(c => {
    const id = c.dataset.job;
    const box = c.querySelector('input.done-box');
    if (box) box.addEventListener('change', () => change(id, 'done', box.checked));
    const sw = c.querySelector('button.switch');
    // The switch asks for the opposite of what it shows, so the second tap of a double tap would undo the first.
    let flipped = -Infinity;
    if (sw) sw.addEventListener('click', () => {
      if (Math.abs(Date.now() - flipped) < 500) return;
      flipped = Date.now();
      change(id, 'mark', markOf(id) === 'need' ? 'want' : 'need');
    });
  });
  rows.forEach(r => {
    const box = r.querySelector('input.done-box');
    if (box) box.addEventListener('change', () => change(r.dataset.job, 'done', box.checked));
  });
  showWho();
  render();
  if (typeof fetch === 'function') {
    const left = unsent().filter(resendable);
    if (unsent().length) keep(left);
    left.forEach(e => post(e, true));
    load();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') { clearTimeout(retry); return; }
      load();
      checkBuild();
    });
    window.addEventListener('online', () => load());
    window.addEventListener('resize', makeRoom);
    // A change not yet answered goes out again only when this page is next opened, so leaving asks first.
    window.addEventListener('beforeunload', e => {
      if (!waiting.length) return;
      e.preventDefault();
      e.returnValue = '';
    });
  }
})();
"""

COLUMN_CLASS = [
    (r"^#$", "num"), (r"^cost", "cost"), (r"^when$", "when"), (r"^date$", "date"), (r"^what$", "what"), (r"^who$", "who"),
    (r"^family", "family"), (r"^hired", "hired"), (r"^item$", "item"), (r"^fact$", "fact"),
    (r"^source$", "source"), (r"^project$", "project"), (r"^when and why$", "why"),
    (r"family$", "family"), (r"hired$", "hired"),
]


def text_of(fragment):
    return html.unescape(re.sub(r"<[^>]+>", "", fragment)).strip()


def column_class(label):
    low = label.lower()
    for pattern, name in COLUMN_CLASS:
        if re.search(pattern, low):
            return "c-" + name
    return "c-other"


def close_table(table, heads):
    """The closing table. The number, the item, who and the cost stay in the row; every other column folds into
    a detail row under it, opened by the row's button or a click anywhere on the row, so the page shows what
    matters and keeps the rest a click away. A row with no number is a group heading for the rows under it, its
    cost cell the group's sum. Without scripts every detail row shows."""
    show = 4
    classes = [column_class(h) for h in heads[:show]]
    head_html = "".join(f"<th>{html.escape(h)}</th>" for h in heads[:show]) + '<th><span class="sr">Detail</span></th>'
    out = []
    n = 0
    for row in re.findall(r"<tr>\s*<td.*?</tr>", table, re.S):
        cells = [c.strip() for c in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)]
        if len(cells) != len(heads):
            sys.exit(f"the closing table's row {n + 1} has {len(cells)} cells for {len(heads)} columns")
        if not cells[0]:
            total = f'<span class="sum">{cells[3]}</span>' if cells[3] else ""
            out.append(f'<tr class="close-group"><th colspan="{show + 1}" scope="rowgroup">{cells[1]}{total}</th></tr>')
            continue
        n += 1
        tds = "".join(f'<td class="{classes[i]}" data-label="{html.escape(heads[i], quote=True)}">{cells[i]}</td>'
                      for i in range(show))
        alt = " alt" if n % 2 == 0 else ""
        name = html.escape(f"More: {text_of(cells[1])}", quote=True)
        out.append(f'<tr class="close-row{alt}" data-detail="close-d-{n}">{tds}<td class="c-more" data-label="">'
                   f'<button type="button" class="more" aria-expanded="false" aria-controls="close-d-{n}" '
                   f'aria-label="{name}">More</button></td></tr>')
        detail = "".join(f"<div><dt>{html.escape(heads[i])}</dt><dd>{cells[i]}</dd></div>"
                         for i in range(show, len(heads)) if cells[i])
        out.append(f'<tr class="close-detail" id="close-d-{n}" hidden><td colspan="{show + 1}">'
                   f'<dl class="close-dl">{detail}</dl></td></tr>')
    bar = ('<p class="close-bar"><noscript><style>tr.close-detail[hidden]{display:table-row!important}</style></noscript>'
           '<button type="button" class="switch" data-close-all="open">Open every row</button></p>')
    return (f'{bar}<div class="table-wrap cards">'
            f'<table class="t-close"><thead><tr>{head_html}</tr></thead><tbody>{"".join(out)}</tbody></table></div>')


def label_table(match):
    table = match.group(0)
    heads = [text_of(h) for h in re.findall(r"<th[^>]*>(.*?)</th>", table, re.S)]
    if heads[:4] == ["#", "Item", "Who", "Cost in the area"] and len(heads) > 4:
        return close_table(table, heads)
    kind = "t-facts" if "Fact" in heads else "t-long"

    def label_row(row):
        cells = iter(range(len(heads)))

        def label_cell(cell):
            i = next(cells, None)
            if i is None:
                return cell.group(0)
            return f'<td class="{column_class(heads[i])}" data-label="{html.escape(heads[i], quote=True)}"'
        return re.sub(r"<td(?=[\s>])", label_cell, row.group(0))

    table = re.sub(r"<tr>.*?</tr>", label_row, table, flags=re.S)
    table = table.replace("<table>", f'<table class="{kind}">', 1)
    # An empty cell renders as nothing, so a phone card skips it.
    table = re.sub(r'(<td [^>]*>)\s*(</td>)', r"\1\2", table)
    return f'<div class="table-wrap cards">{table}</div>'


def stamped(rel, base=ROOT / "house-plan"):
    """A picture's path with a hash of its bytes on the end. The site serves pictures with a four-hour
    cache lifetime, so a redrawn layout under the same name stays stale in a browser that saw the old
    one; the hash changes the address whenever the picture changes."""
    data = (base / rel).read_bytes()
    return f"{rel}?v={hashlib.sha256(data).hexdigest()[:10]}"


def card(f):
    f = {k: (stamped(v) if k in ("thumb", "full") else v) for k, v in f.items()}
    title = html.escape(f["title"])
    if f.get("page"):
        return (f'<figure class="plan-card" style="margin:0"><a class="page-link" href="{f["page"]}">'
                f'<img src="{f["thumb"]}" alt="{title}" loading="lazy"></a>'
                f'<figcaption class="words"><b>{title}</b><small>{html.escape(f["text"])}</small>'
                f'<span class="links"><a href="{f["page"]}">Open the page</a></span></figcaption></figure>')
    return (f'<figure class="plan-card" style="margin:0">'
            f'<a class="shot" href="{f["full"]}" data-title="{title}" target="_blank" rel="noopener">'
            f'<img src="{f["thumb"]}" alt="{title}" loading="lazy"></a>'
            f'<figcaption class="words"><b>{title}</b><small>{html.escape(f["text"])}</small>'
            f'<span class="links"><a href="{f["full"]}" target="_blank" rel="noopener">Full size in a new tab</a>'
            f'</span></figcaption></figure>')


def gallery():
    return ('<section class="plans" aria-labelledby="plans-h"><h2 id="plans-h">Floor plans and build plans</h2>'
            '<div class="gallery">' + "".join(card(f) for f in PLAN_GALLERY) + "</div></section>")


# How each drawing's spoken description ends. Only the floors are drawn over a grid.
GRID, MEASURED = "drawn to a 1-foot grid", "with its measurements"
FIGURES = {
    "layout-office": ("basement", "layout-office.svg", "The basement with the studio beside the office", GRID),
    "main-floor": ("floors", "main.svg", "The main floor", GRID),
    "upper-floor": ("floors", "upper.svg", "The upper floor", GRID),
    "dnd-room": ("dnd-room", "dnd-room.svg", "The D&D room and the office, closets back to back", MEASURED),
    "tote-shelf": ("bins", "tote-shelf.svg", "The tote shelf units, front and side", MEASURED),
    "box-shelf": ("bins", "box-shelf.svg", "The cardboard box shelf, front and side", MEASURED),
}


def drawing_size(path):
    """The width and height a drawing states in its own svg tag. The page repeats them, so a browser keeps
    the drawing's room before it arrives."""
    tag = re.search(r"<svg\b[^>]*>", path.read_text(encoding="utf-8"))
    size = [re.search(rf'\s{side}="(\d+)"', tag.group(0)) if tag else None for side in ("width", "height")]
    if not all(size):
        sys.exit(f"{path.name} states no width and height in its svg tag")
    return [m.group(1) for m in size]


def layout_figure(marker, page_dir):
    """A drawing placed on a page, its address written relative to the page's own folder, so the floors page
    can show the basement drawing from the basement's folder."""
    folder, file, title, ending = FIGURES[marker]
    width, height = drawing_size(ROOT / "house-plan" / folder / file)
    name = stamped(file, ROOT / "house-plan" / folder)
    if (ROOT / "house-plan" / folder) != page_dir:
        name = f"../{folder}/{name}"
    return (f'<figure class="layout" style="margin:0">'
            f'<a class="shot" href="{name}" data-title="{title}" target="_blank" rel="noopener">'
            f'<img src="{name}" alt="{title}, {ending}" width="{width}" height="{height}"></a>'
            f'<figcaption><a href="{name}" target="_blank" rel="noopener">Full size in a new tab</a></figcaption></figure>')


MONEY = re.compile(r"\$([\d,]+(?:\.\d+)?)(?:\s+to\s+\$([\d,]+(?:\.\d+)?))?")
FAMILY = ("Nick", "Lexi", "Bill", "Gannan", "AJ", "Obo", "Dom", "Everyone")
SET_ASIDE = (("a year", "Every year"), ("if needed", "Only if needed"), ("credit", "Credits asked of the sellers"),
             ("closing costs", "Paid in the closing costs"))


def money(text):
    return float(text.replace(",", ""))


PER_UNIT = re.compile(r"\s*(each|a bay|a square foot|a step|a gallon|a door|per\b)")
CUSHION = 0.15


def figure(cell, strict=False):
    """The row's figure, read from a cost cell: the first dollar amount, which by the page's rule is the
    row's total, with everything after it detail. Returns (low, high, set_aside, clause) or None. A
    figure whose clause says a year, if needed, credit or closing costs is set aside: the totals leave
    it out and the list at the bottom names it."""
    for clause in re.split(r";|\.\s", cell):
        m = MONEY.search(clause)
        if m:
            if strict and PER_UNIT.match(clause[m.end():]):
                sys.exit(f"a cost cell opens on a price per unit, which the totals would read as the row's total: {clause.strip()}")
            low = money(m.group(1))
            high = money(m.group(2) or m.group(1))
            kind = next((name for word, name in SET_ASIDE if word in clause.lower()), None)
            return low, high, kind, clause.strip().rstrip(".")
    return None


def cells(line):
    return [c.strip() for c in line.strip().strip("|").split("|")]


def tables(md):
    """Every markdown table in the text, as (first line, line after the last row, header, rows)."""
    lines = md.split("\n")
    i = 0
    while i < len(lines):
        if lines[i].startswith("|") and i + 1 < len(lines) and re.match(r"^\|[\s:|-]+\|$", lines[i + 1].strip()):
            j = i + 2
            while j < len(lines) and lines[j].startswith("|"):
                j += 1
            yield i, j, cells(lines[i]), [cells(r) for r in lines[i + 2:j]]
            i = j
        else:
            i += 1


def dollars(value, up):
    step = 100
    rounded = (math.ceil(value / step) if up else math.floor(value / step)) * step
    return f"${rounded:,.0f}"


def span(low, high):
    if not high:
        return "$0"
    return f"{dollars(low, False)} to {dollars(high, True)}"


MONTHS = {name: i for i, name in enumerate(("January", "February", "March", "April", "May", "June", "July",
                                             "August", "September", "October", "November", "December"), 1)}
DATE = re.compile(r"(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (" + "|".join(MONTHS) + r") (\d{1,2})")
OFFSET = re.compile(r"^(Contract day|Closing day|Move-in)\s*([+−-])\s*(\d+)(?:\s+to\s+(\d+))?\s+days?$")
ANCHOR_ROWS = {"Contract day": "Contract day", "Closing day": "Closing day", "Move-in day": "Move-in"}


def check_dates(md):
    """Every date in a table carries the right weekday, and every row timed as an offset (Contract day
    + 3 days, Move-in + 14 to 45 days) carries the dates that offset gives from its anchor row. The
    anchors are the rows whose When is Contract day, Closing day or Move-in day, so moving the closing
    moves the check with it. The year is the contract's, rolling over after December."""
    first = re.search(r"(" + "|".join(MONTHS) + r") (\d{1,2}), (20\d\d)", md)
    if not first:
        return
    year0, month0 = int(first.group(3)), MONTHS[first.group(1)]
    rows = []
    for _, _, head, body in tables(md):
        low = [h.lower() for h in head]
        if "when" in low and "date" in low:
            w, d = low.index("when"), low.index("date")
            rows += [(r[w], r[d]) for r in body if len(r) > max(w, d)]

    def dates_in(cell):
        found = []
        for weekday, month, day in DATE.findall(cell):
            year = year0 if MONTHS[month] >= month0 else year0 + 1
            found.append((weekday, datetime.date(year, MONTHS[month], int(day))))
        return found

    anchors, wrong = {}, []
    for when, date in rows:
        if when in ANCHOR_ROWS and dates_in(date):
            anchors[ANCHOR_ROWS[when]] = dates_in(date)[0][1]
    for when, date in rows:
        found = dates_in(date)
        for weekday, day in found:
            if day.strftime("%A") != weekday:
                wrong.append(f"{when}: {day:%B} {day.day} is a {day:%A}, not a {weekday}")
        m = OFFSET.match(when)
        if m and found and m.group(1) in anchors:
            sign = -1 if m.group(2) in "−-" else 1
            start = anchors[m.group(1)] + datetime.timedelta(days=sign * int(m.group(3)))
            if found[0][1] != start:
                wrong.append(f"{when}: starts {start:%A, %B} {start.day}, not {found[0][1]:%B} {found[0][1].day}")
            if m.group(4) and len(found) > 1:
                end = anchors[m.group(1)] + datetime.timedelta(days=int(m.group(4)))
                if found[-1][1] != end:
                    wrong.append(f"{when}: ends {end:%A, %B} {end.day}, not {found[-1][1]:%B} {found[-1][1].day}")
    if wrong:
        sys.exit("dates that do not match the calendar or their offsets:\n  " + "\n  ".join(wrong))


TAGS = {"Needed": "need", "Wanted": "want", "When it fails": "fail"}
TAG = re.compile(r"^\*\*(Needed|Wanted|When it fails)\.\*\*\s*")
# Every job row ends its Job cell on {#short-name}, the card's pinned id. The shared Done and Needed or
# Wanted state in workers/family-votes is keyed by it, so a renamed job keeps its state. The Worker
# takes job-[a-z0-9-]{1,80}, so a pin longer than 80 characters would be refused there.
PIN = re.compile(r"\s*\{#([a-z0-9-]+)\}\s*$")
PIN_MAX = 80


def inline(text):
    """A table cell's markdown as inline HTML: links and bold survive, the paragraph wrapper does not."""
    out = markdown.markdown(text, output_format="html")
    return out[3:-4] if out.startswith("<p>") and out.endswith("</p>") else out


def split_cost(text):
    """A cost cell's head, the figure with the words that qualify it, and its detail, which starts at the
    first colon or semicolon after the figure."""
    text = text.strip()
    m = MONEY.match(text)
    if not m:
        return text, ""
    rest = text[m.end():]
    cut = min([i for i in (rest.find(":"), rest.find(";")) if i >= 0], default=-1)
    if cut < 0:
        return text, ""
    return (m.group(0) + rest[:cut]).strip(), rest[cut + 1:].strip()


def pinned_id(cell, taken):
    """The job's pinned id and the cell without it. A row with no pin, a pin already used, or a pin past
    the Worker's limit stops the build, since each would orphan or merge the family's saved state."""
    pin = PIN.search(cell)
    if not pin:
        sys.exit(f"a job row carries no pinned id; end its Job cell on {{#short-name}}: {cell}")
    key = pin.group(1).strip("-")
    if not key or key != pin.group(1):
        sys.exit(f"a pinned id must open and close on a letter or digit: {cell}")
    if len(key) > PIN_MAX:
        sys.exit(f"a pinned id runs past the Worker's {PIN_MAX} characters: {key}")
    out = "job-" + key
    if out in taken:
        sys.exit(f"two job rows share the pinned id {key}")
    taken.add(out)
    return out, cell[:pin.start()].rstrip()


def read_jobs(head, rows, heading, taken):
    """The rows of one job table, each with its mark, its price and the figure the totals count. A row
    with a price needs a mark, and since the family does every job, a priced row needs someone from the
    family in its Who cell."""
    low = [h.lower() for h in head]
    col = {key: next((k for k, h in enumerate(low) if h.startswith(key)), None)
           for key in ("job", "when", "date", "what", "who", "cost")}
    jobs = []
    for row in rows:
        row = row + [""] * (len(head) - len(row))
        get = lambda key: row[col[key]].strip() if col[key] is not None else ""
        job_id, job = pinned_id(get("job"), taken)
        m = TAG.match(job)
        tag = TAGS[m.group(1)] if m else None
        name = job[m.end():].strip() if m else job
        fam_text = get("cost")
        fam = figure(fam_text, True)
        if (fam or fam_text) and not tag:
            sys.exit(f"a cost row carries no Needed, Wanted or When it fails mark: {name}")
        if fam and not any(n in get("who") for n in FAMILY):
            sys.exit(f"a priced row names nobody in the family; the family does every job: {name}")
        aside = {}
        for clause in re.split(r";|\.\s", fam_text):
            found = figure(clause)
            if found and found[2]:
                aside.setdefault(found[3].lower(), (found[2], found[3]))
        jobs.append({
            "name": name, "tag": tag, "id": job_id, "section": heading,
            "when": get("when"), "date": get("date"), "what": get("what"), "who": get("who"),
            "fam_text": fam_text, "hire_text": "",
            "fam": fam if (fam and not fam[2]) else None, "hire": None, "aside": list(aside.values()),
            "free": fam_text.lower() == "free",
        })
    return jobs


def sums(jobs, tag):
    t = [0.0] * 4
    for j in jobs:
        if j["tag"] != tag:
            continue
        for slot, pick in ((0, j["fam"]), (2, j["hire"])):
            if pick:
                t[slot] += pick[0]
                t[slot + 1] += pick[1]
    return t


def price_chip(cls, label, head, note=""):
    note = f" <em>{note}</em>" if note else ""
    return f'<span class="price {cls}"><small>{label}</small>{html.escape(head)}{note}</span>'


def chips(j):
    """The price at the head of a card. A figure the totals leave out (a yearly bill, a cost paid only if
    needed) gets a muted chip of its own."""
    text = j["fam_text"]
    if not text:
        return ""
    found = figure(text)
    aside = bool(found and found[2])
    chip = price_chip("aside" if aside else "fam", "Not in the totals" if aside else "Cost", split_cost(text)[0])
    return f'<div class="prices">{chip}</div>'


def figures(pick):
    return f"{pick[0]:g},{pick[1]:g}" if pick else ""


def job_card(j, sec):
    tag = f'<span class="tag mark {j["tag"]}">{[k for k, v in TAGS.items() if v == j["tag"]][0]}</span>' if j["tag"] else ""
    meta = [html.escape(x) for x in (j["when"], j["who"]) if x and x != j["date"]]
    when = (f'<p class="when">{html.escape(j["date"]) if j["date"] else ""}'
            f'{" " if j["date"] and meta else ""}<span class="meta">{" · ".join(meta)}</span></p>')
    detail = split_cost(j["fam_text"])[1] if j["fam_text"] else ""
    detail = f'<p class="detail"><b>Cost:</b> {inline(detail)}</p>' if detail else ""
    name = html.escape(j["name"])
    move = {"need": "Move to Wanted", "want": "Move to Needed"}.get(j["tag"])
    switch = (f'<button type="button" class="switch" aria-label="{move}: {html.escape(j["name"], quote=True)}">{move}</button>'
              if move else "")
    controls = (f'<div class="controls" hidden><label class="done-label"><input type="checkbox" class="done-box" '
                f'aria-label="{name} is done"> Done</label>{switch}</div>')
    return (f'<article class="job {j["tag"] or ""}" id="{j["id"]}" data-job="{j["id"]}" data-mark="{j["tag"]}" '
            f'data-sec="{sec}" data-name="{html.escape(j["name"], quote=True)}" data-fam="{figures(j["fam"])}" '
            f'data-hire="{figures(j["hire"])}">'
            f'<div class="job-head"><h3>{tag}<span class="tag done-tag">Done</span><span class="name">{name}</span></h3>'
            f'{chips(j)}</div>{when}<p class="what">{inline(j["what"])}</p>{detail}{controls}</article>')


def total_table(caption, rows, sec):
    total = ' class="total"'
    body = "".join(f'<tr{total if bold else ""}><td>{label}</td><td data-t="{key}-fam">{fam}</td></tr>'
                   for key, label, fam, bold in rows)
    return (f'<div class="table-wrap"><table class="t-total" data-sec="{sec}"><thead><tr><th>{caption}</th>'
            f'<th>Cost</th></tr></thead><tbody>{body}</tbody></table></div>')


def section_block(jobs, sec):
    need, want = sums(jobs, "need"), sums(jobs, "want")
    both = [a + b for a, b in zip(need, want)]
    table = total_table("Section total", [
        ("need", "Needed", span(need[0], need[1]), False),
        ("want", "Wanted", span(want[0], want[1]), False),
        ("both", "Needed and wanted", span(both[0], both[1]), True),
    ], sec)
    fails = sum(1 for j in jobs if j["tag"] == "fail")
    which = "one job marked When it fails is" if fails == 1 else f"{fails} jobs marked When it fails are"
    note = f'<p class="section-note">The {which} left out of these totals.</p>' if fails else ""
    return f'<div class="jobs">{"".join(job_card(j, sec) for j in jobs)}</div>{table}{note}', need, want


WORDS = {1: "one", 2: "two", 3: "three", 4: "four", 5: "five", 6: "six"}


def up(value):
    return dollars(value * (1 + CUSHION), True)


def glance(need, want, fails):
    both = [a + b for a, b in zip(need, want)]
    if fails:
        waits = "replacement that waits" if fails == 1 else "replacements that wait"
        outside = f", and the {WORDS.get(fails, fails)} {waits} for the old one to fail, sit"
    else:
        outside = " sits"

    def tile(cls, label, t):
        return (f'<div class="tile {cls}"><span><span class="tag {cls}">{label}</span></span>'
                f'<div class="row fam"><span>Cost</span><b data-g="{cls}-fam">{span(t[0], t[1])}</b></div></div>')
    return (f'<section class="glance" aria-label="The budget at a glance">{tile("need", "Needed", need)}'
            f'{tile("want", "Wanted", want)}{tile("all", "Everything", both)}</section>'
            f'<p class="glance-note">The family does every job, so every price is materials, tools and fees. With a '
            f'{CUSHION * 100:.0f} percent cushion on the high end, plan on up to {up(both[1])}. Anything needed only if a '
            f'check calls for it{outside} outside these totals. Each total is rounded outward to the hundred on its own, '
            f'so the lines can differ from their sum by $100. <a href="#everything-on-one-list">Every job on one list</a> is at the bottom.</p>'
            f'<p class="glance-note" id="plan-progress" hidden></p>'
            f'<p class="who-bar" id="who-bar" hidden>Every job has a Done box and a switch between Needed and Wanted. '
            f'A change saves for everyone who opens the page.</p>'
            f'<div class="plan-foot"><p class="plan-saving" id="plan-saving" role="status" hidden></p>'
            f'<p class="plan-note" id="plan-note" role="status" hidden></p>'
            f'<button type="button" class="switch" id="plan-note-close" hidden>Close</button></div>')


def summary(jobs, need, want):
    """The one list: every needed and wanted job, short name first, each linked to its card, then one
    total, then what the totals leave out. A price the totals leave out says so in its row, and a job
    with no price says that."""
    both = [a + b for a, b in zip(need, want)]
    rows = []
    for tag, label in (("need", "Needed"), ("want", "Wanted")):
        rows.append(f'<tr class="group" data-group="{tag}"><th colspan="2" scope="colgroup"><span class="tag {tag}">{label}</span></th></tr>')
        for j in jobs:
            if j["tag"] != tag:
                continue
            fam_cell = html.escape(split_cost(j["fam_text"])[0]) if j["fam_text"] else "No price listed"
            if j["fam_text"] and not (j["fam"] or j["free"]):
                fam_cell += "<small>not in the total</small>"
            rows.append(f'<tr data-job="{j["id"]}" data-idx="{jobs.index(j)}"><td><label class="list-done" hidden>'
                        f'<input type="checkbox" class="done-box" aria-label="{html.escape(j["name"], quote=True)} is done">'
                        f'</label><span class="tag done-tag">Done</span><a href="#{j["id"]}">{html.escape(j["name"])}</a></td>'
                        f'<td>{fam_cell}</td></tr>')
    rows.append(f'<tr class="total"><td>Total</td><td>{span(both[0], both[1])}</td></tr>')
    table = ('<div class="table-wrap"><table class="t-summary"><thead><tr><th>Job</th><th>Cost</th>'
             f'</tr></thead><tbody>{"".join(rows)}</tbody></table></div>')

    aside = {}
    for j in jobs:
        if j["tag"] == "fail":
            continue
        for kind, clause in j["aside"]:
            head, detail = split_cost(clause)
            words = f"{head} ({detail})" if detail else head
            aside.setdefault(kind, []).append(f'<a href="#{j["id"]}">{html.escape(j["name"])}</a>: {html.escape(words)}')
    notes = [f"<li><b>{name}:</b> {'; '.join(aside[name])}.</li>" for _, name in SET_ASIDE if name in aside]
    reserve = []
    for j in jobs:
        if j["tag"] == "fail" and j["fam_text"]:
            head = split_cost(j["fam_text"])[0]
            reserve.append(f'<a href="#{j["id"]}">{html.escape(j["name"])}</a> {html.escape(head)}')
    if reserve:
        notes.append(f"<li><b>When it fails, not budgeted:</b> {'; '.join(reserve)}.</li>")
    return (f'<p>Every needed and wanted job, in the plan\'s order. A name opens its full listing above. Every price is '
            f'what the family pays doing the job itself: materials, tools and fees, with nothing hired out.</p>{table}'
            f'<p>With a {CUSHION * 100:.0f} percent cushion on the high end, plan on up to {up(both[1])}.</p>'
            f'<h3>Not in the total</h3><ul class="notes">{"".join(notes)}</ul>'
            f'<details class="changes" hidden><summary>Recent changes: who ticked, unticked or moved what</summary>'
            f'<ol id="plan-log"><li>Nothing has been changed yet.</li></ol></details>')


def plan_blocks(md):
    """Swap every job table for a marker and build its cards, its section totals, the budget at a glance
    and the one list at the bottom. Returns the markdown with markers and the HTML for each marker."""
    lines = md.split("\n")
    blocks, jobs_all, taken = {}, [], set()
    need, want = [0.0] * 4, [0.0] * 4
    found = list(tables(md))
    headings = {}
    heading = ""
    for n, line in enumerate(lines):
        if line.startswith("## "):
            heading = line[3:].strip()
        headings[n] = heading
    for k, (start, end, head, rows) in reversed(list(enumerate(found))):
        low = [h.lower() for h in head]
        if not ("job" in low and "cost" in low):
            continue
        jobs = read_jobs(head, rows, headings[start], taken)
        block, s_need, s_want = section_block(jobs, k)
        blocks[f"jobs-{k}"] = block
        jobs_all[:0] = jobs
        need = [a + b for a, b in zip(need, s_need)]
        want = [a + b for a, b in zip(want, s_want)]
        lines[start:end] = [f"{{{{jobs-{k}}}}}"]
    if jobs_all:
        blocks["headline"] = glance(need, want, sum(1 for j in jobs_all if j["tag"] == "fail"))
        blocks["summary"] = summary(jobs_all, need, want)
    return "\n".join(lines), blocks


def build(page):
    text = page["src"].read_text(encoding="utf-8")
    first = text.splitlines()[0]
    if not first.startswith("# "):
        sys.exit(f"{page['src'].name} must open on its title heading")
    title = first[2:].strip()
    body_md = text.split("\n", 1)[1]
    check_dates(body_md)
    body_md, blocks = plan_blocks(body_md)
    body = markdown.markdown(body_md, extensions=["tables", "toc"], output_format="html")
    body = re.sub(r"<table>.*?</table>", label_table, body, flags=re.S)
    for word, kind in TAGS.items():
        body = body.replace(f"<strong>{word}.</strong>", f'<span class="tag {kind}">{word}</span>')
    if "{{floor-plans}}" in text:
        body = body.replace("<p>{{floor-plans}}</p>", gallery())
    for marker in FIGURES:
        if "{{" + marker + "}}" in text:
            body = body.replace("<p>{{" + marker + "}}</p>", layout_figure(marker, page["out"].parent))
    for marker, block in blocks.items():
        body = body.replace("<p>{{" + marker + "}}</p>", block)
    if "{{" in body:
        sys.exit(f"{page['src'].name} holds a marker the builder does not know")
    if page["status_first"]:
        body = body.replace("<p>", '<p class="status">', 1)
    style = STYLE
    if "{{summary}}" in text or 'class="tag ' in body:
        style += PLAN_STYLE
    if 'class="t-close"' in body:
        style += CLOSED_STYLE
    here = "/" + page["out"].parent.relative_to(ROOT).as_posix() + "/"
    nav = "".join(f'<a href="{href}"{" aria-current=" + chr(34) + "page" + chr(34) if href == here else ""}>'
                  f'{html.escape(label)}</a>' for href, label in NAV)
    is_plan = "{{summary}}" in text
    if is_plan:
        nav += '<button type="button" class="switch" id="newer-build" hidden>Load the newer version</button>'
    page_html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="description" content="{html.escape(page['description'])}">
<title>{html.escape(title)}</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%2306080b'/%3E%3Ctext x='16' y='22' text-anchor='middle' font-family='monospace' font-size='18' font-weight='600' fill='%23ff00ff'%3E%26%3C/text%3E%3C/svg%3E" />
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="{FONTS}" media="print" onload="this.media='all'">
<noscript><link rel="stylesheet" href="{FONTS}"></noscript>
<style>{style}</style>
</head>
<body>
<main class="wrap">
<nav class="site-nav" aria-label="Every house page">{nav}</nav>
<header>
<p class="eyebrow">{html.escape(page['eyebrow'])}</p>
<h1>{html.escape(title)}</h1>
</header>
{body}
</main>
<dialog id="pop" aria-label="Floor plan">
<div class="bar"><span class="title"></span><span><a class="full" href="#" target="_blank" rel="noopener">Full size</a> <button class="close" type="button">Close</button></span></div>
<div class="pic"><img alt=""></div>
</dialog>
<script>{SCRIPT}{CLOSE_SCRIPT}{PLAN_SCRIPT if is_plan else ""}</script>
</body>
</html>
"""
    if is_plan:
        # Hashed before the tag goes in, so a rebuild with nothing changed writes the same page.
        mark = hashlib.sha256(page_html.encode("utf-8")).hexdigest()[:16]
        page_html = page_html.replace("<title>", f'<meta name="{BUILD_META}" content="{mark}">\n<title>', 1)
    return page_html


def main():
    stale = 0
    for page in PAGES:
        html_text = build(page)
        out = page["out"]
        rel = out.relative_to(ROOT).as_posix()
        if "--check" in sys.argv:
            current = out.read_text(encoding="utf-8") if out.exists() else ""
            if current != html_text:
                print(f"{rel} is stale; run python scripts/build-house-plan.py")
                stale += 1
            else:
                print(f"{rel} matches its source")
            continue
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(html_text, encoding="utf-8", newline="\n")
        print(f"wrote {rel} ({len(html_text):,} bytes)")
    installed = getattr(markdown, "__version__", "unknown")
    if stale and installed != MARKDOWN_BUILT_WITH:
        print(f"the markdown package here is {installed} and the pages were last built with {MARKDOWN_BUILT_WITH}; "
              "a page can be stale for that alone")
    return 1 if stale else 0


if __name__ == "__main__":
    sys.exit(main())
