// Self-test: every public page names its language and carries the phone viewport line.
//
//   node scripts/page-basics.selftest.mjs
//
// Two forwarding pages, work/ and projects/here-there-be-hordes/gdd.html, shipped without the
// viewport line (found 2026-12-21). A phone that did not follow the refresh at once laid the one
// sentence out 980 pixels wide. A forwarding page is still a page somebody can land on.
// The pages read are the .html files the next push would hold, tracked or not yet added, outside
// docs/ and _skill-review/, which hold working papers the deploy does not publish. A list of
// tracked files alone first read a new page in the release after the one that shipped it.
//
// The checks under "single pages" each hold one fault found on 2026-12-23 shut.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pages = execFileSync("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "*.html"], { encoding: "utf8" })
  .split("\n").map((s) => s.trim()).filter(Boolean)
  .filter((p) => !p.startsWith("docs/") && !p.startsWith("_skill-review/"));

let failed = 0;
const fail = (page, what) => { failed++; console.log("  FAIL  " + page + ": " + what); };

for (const page of pages) {
  const html = readFileSync(join(root, page), "utf8");
  if (!/<html[^>]*\slang="[a-z-]+"/i.test(html)) fail(page, "the page names no language");
  if (!/<meta[^>]+name="viewport"/i.test(html)) fail(page, "the page carries no viewport line");
  // A forwarding stub refreshes at zero seconds. A page meant to be read never moves on its own.
  for (const tag of html.match(/<meta[^>]+http-equiv="?refresh[^>]*>/gi) || []) {
    const wait = /content="\s*([\d.]+)/i.exec(tag);
    if (!wait || Number(wait[1]) > 0) fail(page, "the page refreshes itself after a delay, with no way to stop it");
  }
}

// ---- single pages ----
const read = (page) => readFileSync(join(root, page), "utf8");
const home = read("index.html");

if (!/\.gate\[hidden\]\s*\{\s*display:\s*none/.test(home))
  fail("index.html", "no [hidden] rule for .gate, so the accepted notice stays in the page as an invisible dialog");

const short = /@media \(max-height: \d+px\) \{([\s\S]*?)\n    \}/.exec(home);
if (!short || !/\.gate-card\s*\{[^}]*overflow-y:\s*auto/.test(short[1]) || !/\.gate-actions\s*\{[^}]*position:\s*sticky/.test(short[1]))
  fail("index.html", "on a short viewport the notice does not scroll as a whole above a fixed accept button");

const reveal = /const io = new IntersectionObserver\([\s\S]*?\n      \}, (\{[^}]*\})\);/.exec(home);
const threshold = reveal && /threshold:\s*([\d.]+)/.exec(reveal[1]);
if (!reveal) fail("index.html", "the reveal observer's options were not found");
else if (threshold && Number(threshold[1]) > 0)
  fail("index.html", "the reveal observer waits for a share of the section, which a section taller than the window never reaches");

const noscript = /<noscript>([\s\S]*?)<\/noscript>/.exec(home);
if (!noscript || !noscript[1].includes('href="/terms/"')) fail("index.html", "no noscript message linking to /terms/");
else if (/<style|\.reveal/.test(noscript[1])) fail("index.html", "the noscript message shows page content ahead of the notice");

const palette = /\(function cmdk\(\) \{([\s\S]*?)\n      \}\)\(\);/.exec(home);
for (const word of ["combobox", "listbox", "'option'", "aria-selected", "aria-activedescendant"])
  if (!palette || !palette[1].includes(word)) fail("index.html", "the command palette sets no " + word);

const terms = read("terms/index.html");
const effective = /<p[^>]*>\s*Effective date:/.exec(terms);
if (!effective || /opacity/.test(effective[0])) fail("terms/index.html", "the effective date is missing or faded");
if (!/\.card a \{[^}]*overflow-wrap:\s*anywhere/.test(terms)) fail("terms/index.html", "a long link in a card does not wrap");

const cards = (home.match(/<article class="project"/g) || []).length;
const NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const stated = new RegExp("\\b(\\d+|" + NUMBERS.join("|") + ") project cards", "i").exec(read("sitemap/index.html"));
if (stated) {
  const word = stated[1].toLowerCase();
  const count = NUMBERS.includes(word) ? NUMBERS.indexOf(word) : Number(word);
  if (count !== cards) fail("sitemap/index.html", `the page says ${stated[1]} project cards and the homepage has ${cards}`);
}

if (pages.length < 20) fail("git ls-files", "only " + pages.length + " pages found, so the list is wrong");
console.log(failed ? `${failed} fault(s) across ${pages.length} pages` : `  ok    ${pages.length} pages name a language and carry the viewport line, and the single-page checks pass`);
process.exit(failed ? 1 : 0);
