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
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECTS } from "./registry.mjs";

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
  // A folder path on the owner's machine is no use to a visitor. apothecary/ is another project's mirror.
  if (!page.startsWith("apothecary/") && /\b[a-z]:\\/i.test(html)) fail(page, "the page prints a drive path");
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

// Sections wait at opacity 0 until they are scrolled to, and printing scrolls nothing.
const printed = /^    @media print \{([\s\S]*?)\n    \}/m.exec(home);
const shown = printed && /(?:^|\n)\s*\.reveal \{([^}]*)\}/.exec(printed[1]);
if (!shown || !/opacity:\s*1 !important/.test(shown[1]) || !/transition:\s*none !important/.test(shown[1]))
  fail("index.html", "a section nobody has scrolled to prints as a blank");

// A fixed box is laid out again on every sheet. The menu stands once at the top of the first, and
// the scroll bar, the back-to-top button, the command palette, and the drifting dots do nothing on paper.
// The bar's screen rule comes later in the sheet than the print block, so the bar's padding and its
// line on paper hold only when they are marked important.
const rules = printed ? [...printed[1].matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => [m[1].replace(/\/\*[\s\S]*?\*\//g, "").split(",").map((s) => s.trim()), m[2]]) : [];
const onPaper = (selector) => rules.filter(([names]) => names.includes(selector)).map(([, body]) => body).join(";");
if (!/position:\s*static !important/.test(onPaper(".topnav")))
  fail("index.html", "the fixed menu bar prints at the top of every sheet");
for (const line of ["padding", "border-bottom"])
  if (!new RegExp("(?:^|[;\\s])" + line + ":[^;]*!important").test(onPaper(".topnav")))
    fail("index.html", "the printed menu bar keeps its screen " + line + ", because the screen rule comes later");
for (const box of [".scrollprog", ".totop", ".cmdk", ".bg-canvas"]) {
  if (!new RegExp("\\" + box + " \\{[^}]*position:\\s*fixed").test(home)) fail("index.html", box + " is no longer a fixed box, so this check reads the wrong rule");
  else if (!/display:\s*none !important/.test(onPaper(box))) fail("index.html", "the fixed " + box + " box prints on every sheet");
}

// A sheet of paper is narrower than 768px, so the phone rules at the foot of the sheet apply on paper
// too, and they mark their card backgrounds important. A card's print rule holds only when it is
// important and named from html, which outranks them. A browser leaves backgrounds off unless asked,
// so every word on paper is black. The filter row goes with the list it filters, which stays off paper.
for (const card of [".window", ".about-card"])
  if (!/background:\s*none !important/.test(onPaper("html " + card)))
    fail("index.html", "the " + card + " card prints with its dark screen background");
if (!/(?:^|[;\s])color:\s*black !important/.test(onPaper("body *")))
  fail("index.html", "light screen text prints on white when the browser leaves backgrounds off");
if (!/display:\s*none !important/.test(onPaper(".filters")))
  fail("index.html", "the filter row prints above a list that stays off paper");

// The status page is the page of cards. The dashboard is another page, at /dashboard/.
const statusPage = read("status/index.html");
const statusSays = /<meta name="description" content="([^"]*)"/.exec(statusPage);
if (!statusSays) fail("status/index.html", "the page carries no description");
else if (/dashboard/i.test(statusSays[1])) fail("status/index.html", "the description calls the status page a dashboard");
const statusNoscript = /<noscript>([\s\S]*?)<\/noscript>/.exec(statusPage);
if (statusNoscript && /dashboard/i.test(statusNoscript[1])) fail("status/index.html", "the message shown without scripts calls the status page a dashboard");

const palette = /\(function cmdk\(\) \{([\s\S]*?)\n      \}\)\(\);/.exec(home);
for (const word of ["combobox", "listbox", "'option'", "aria-selected", "aria-activedescendant"])
  if (!palette || !palette[1].includes(word)) fail("index.html", "the command palette sets no " + word);

// The menu covers the top of the window, so a jump lands below it. The room is set once, on html:
// a scroll margin on the sections adds to it and shows the end of the section before.
if (!/html\s*\{[^}]*scroll-padding-top:\s*\d+px/.test(home)) fail("index.html", "html sets no scroll-padding-top, so a jump lands under the menu");
if (/scroll-margin(-top)?:/.test(home)) fail("index.html", "a scroll-margin-top adds to the scroll padding, so a jump stops short of its section");

// Narrow-screen rules. A later rule of the same weight wins, so where each one sits matters.
const narrow = [...home.matchAll(/^    @media \(max-width: (\d+)px\) \{([\s\S]*?)\n    \}/gm)]
  .map((m) => ({ width: Number(m[1]), body: m[2], at: m.index }));
const widthOf = (re) => (narrow.find((m) => re.test(m.body)) || { width: 0 }).width;
const title = narrow.find((m) => m.width >= 376 && m.width < 390 && /\.hero h1\s*\{/.test(m.body));
const smallest = title && /\.hero h1\s*\{[^}]*font-size:\s*clamp\((\d+)px/.exec(title.body);
if (!smallest || Number(smallest[1]) >= 36) fail("index.html", "no smaller .hero h1 on a narrow phone, so the end of the site's name is cut off");
if (title && title.at < home.indexOf("\n    .hero h1 {")) fail("index.html", "the narrow .hero h1 comes before the rule it has to win over");

const headAt = home.indexOf("\n    .project-head { flex-wrap: nowrap; }");
const cardRules = narrow.find((m) => m.width === 480 && /\.project-meta\s*\{/.test(m.body));
if (!cardRules || !/\.project-meta\s*\{[^}]*flex-wrap:\s*wrap/.test(cardRules.body)
  || !/\.project-meta > span:last-child\s*\{[^}]*white-space:\s*normal/.test(cardRules.body))
  fail("index.html", "a project card cuts the milestone short on a phone");
// The two columns that start at 760 pixels are as narrow as a phone, so the tag and the milestone wrap at every width.
const tagRule = /\n    \.badge \{([^}]*flex:[^}]*)\}/.exec(home);
const endRule = /\n    \.project-meta > span:last-child \{([^}]*)\}/.exec(home);
if (!tagRule || /nowrap|ellipsis|overflow:/.test(tagRule[1]) || /\.project-head \.badge[^}]*nowrap/.test(home)) fail("index.html", "a project card cuts the tag short");
if (!endRule || !/white-space:\s*normal/.test(endRule[1])) fail("index.html", "a project card in two columns cuts the milestone short");
if (headAt < 0 || (cardRules && cardRules.at < headAt)) fail("index.html", "the phone card rules come before the ones they have to win over");
if (widthOf(/\.project-head\s*\{[^}]*flex-wrap:\s*wrap/) < 320) fail("index.html", "the tag has no line of its own on the narrowest phones");

// The outline a screen reader steps through: the page, its three sections, and the cards.
const mainHtml = home.slice(home.indexOf('<main id="main"'), home.indexOf("</main>"));
const outline = [...mainHtml.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/g)]
  .map((m) => m[1] + " " + m[2].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim());
const cardNames = [...mainHtml.matchAll(/class="project-name">([^<]*)</g)].map((m) => "3 " + m[1].replace(/&amp;/g, "&"));
const wanted = ["1 &yesandeverything", "2 about", "2 projects", ...cardNames, "2 notice"];
if (cardNames.length !== (home.match(/<article class="project"/g) || []).length) fail("index.html", "a project card has no name");
if (outline.join("|") !== wanted.join("|")) fail("index.html", "the headings read " + outline.join(", ") + " and not " + wanted.join(", "));
if (!/\.about \.section-label\s*\{[^}]*font-family:\s*var\(--sans\)/.test(home)) fail("index.html", "the About heading has lost the face it had as a paragraph");

// The footer is a landmark of its own only outside main, and the one box around both keeps its width.
const footerAt = home.indexOf("<footer>");
if (footerAt < 0 || footerAt < home.indexOf("</main>")) fail("index.html", "the footer sits inside main, so a screen reader does not list it as the page footer");
if (!/<div class="wrap">\s*<main id="main">/.test(home) || !/<\/footer>\s*<\/div>/.test(home)) fail("index.html", "main and the footer do not share the .wrap box");
if (!/querySelectorAll\('#main > section'\)/.test(home)) fail("index.html", "the menu does not find its sections in main");

// The menu comes first in the page, and a jump takes the keyboard with it.
const menu = /\(function topnav\(\) \{([\s\S]*?)\n      \}\)\(\);/.exec(home);
if (!menu || /body\.appendChild\(nav\)/.test(menu[1]) || !/querySelector\('\.skip'\)\.after\(nav\)/.test(menu[1]))
  fail("index.html", "the menu is not placed straight after the skip link, so the keyboard reaches it last");
const dismissed = /function dismiss\(\) \{([\s\S]*?)\n        \}\n/.exec(home);
if (!dismissed || !/if \(previousFocus === body\) \{[\s\S]*?body\.focus\(/.test(dismissed[1]))
  fail("index.html", "accepting the notice leaves the keyboard below the menu, so a first visit reaches the menu last");
const layer = (re) => Number((re.exec(home) || [])[1]);
if (!(layer(/\.skip:focus \{[^}]*z-index:\s*(\d+)/) > layer(/\.topnav \{[^}]*z-index:\s*(\d+)/))) fail("index.html", "the focused skip link sits under the menu");
const jump = /function jumpTo\(el\) \{([\s\S]*?)\n      \}/.exec(home);
if (!jump || !/reduceMotion \? 'auto' : 'smooth'/.test(jump[1]) || !/tabindex', '-1'/.test(jump[1]) || !/\.focus\(\{ preventScroll: true \}\)/.test(jump[1]))
  fail("index.html", "jumpTo does not scroll by the motion setting and move focus to the target");
const top = /\(function totop\(\) \{([\s\S]*?)\n      \}\)\(\);/.exec(home);
const go = palette && /function go\(t\) \{([\s\S]*?)\n        \}/.exec(palette[1]);
// A filter chip hides cards the palette still lists, and a hidden card cannot be scrolled to.
if (go) {
  const pick = (hidden) => {
    const did = [];
    const card = { classList: { contains: (c) => c === "hide" && hidden } };
    const doc = { querySelector: (q) => (q === '.chip[data-key="all"]' ? { click() { hidden = false; did.push("show all"); } } : null) };
    new Function("close", "jumpTo", "document", "window", "t", go[1])(() => {}, (el) => did.push(el === card && !hidden ? "jump" : "jump to nothing"), doc, {}, { kind: "scroll", to: card });
    return did.join(", ");
  };
  if (pick(true) !== "show all, jump") fail("index.html", "the command palette jumps to a card a filter has hidden, so nothing happens");
  if (pick(false) !== "jump") fail("index.html", "the command palette resets the filter for a card already on the page");
}
const slash = /if \(e\.key === '\/'[\s\S]*?\n      \}\);/.exec(home);
for (const [name, body] of [["the menu", menu && menu[1]], ["the back to top button", top && top[1]], ["the command palette", go && go[1]], ["the slash key", slash && slash[0]]])
  if (!body || !body.includes("jumpTo(")) fail("index.html", name + " scrolls and leaves keyboard focus behind");
if (!slash || !/getElementById\('gate'\)\.hidden/.test(slash[0])) fail("index.html", "the slash key takes the keyboard out of the open notice");
if (/behavior:\s*['"]smooth['"]/.test(home)) fail("index.html", "a scroll animates without asking whether reduced motion is on");

// The light behind the page follows the mouse. Its position belongs on the one layer that reads
// it: set on the root element, it restyled every element in the page on every frame.
const mouse = /\/\/ -+ Mouse-tracked spotlight on the page bg -+\n([\s\S]*?)\n\n      \/\/ -{4}/.exec(home);
const trackMouse = (layerFound) => {
  const element = () => ({ set: {}, style: { setProperty(k, v) { this.owner.set[k] = v; } } });
  const spot = element(), rootEl = element(), moves = [];
  spot.style.owner = spot;
  rootEl.style.owner = rootEl;
  const win = { innerWidth: 1000, innerHeight: 800, addEventListener: (type, fn) => { if (type === "pointermove") moves.push(fn); } };
  const doc = { documentElement: rootEl, querySelector: (q) => (q === ".bg-spot" && layerFound ? spot : null) };
  new Function("window", "document", "requestAnimationFrame", "reduceMotion", "touchDevice", mouse[1])(win, doc, (fn) => fn(), false, false);
  for (const fn of moves) fn({ clientX: 120, clientY: 45 });
  return { spot: spot.set, rootEl: rootEl.set, listeners: moves.length };
};
if (!mouse) fail("index.html", "the code that moves the light behind the page was not found");
else {
  const moved = trackMouse(true);
  if (Object.keys(moved.rootEl).length) fail("index.html", "a mouse move sets " + Object.keys(moved.rootEl).join(" and ") + " on the root element, which restyles the whole page");
  if (moved.spot["--mouse-x"] !== "120px" || moved.spot["--mouse-y"] !== "45px") fail("index.html", "a mouse move does not place the light on .bg-spot");
  if (trackMouse(false).listeners) fail("index.html", "the mouse is followed with no .bg-spot in the page to move");
}

// Rules that matched nothing were cut on 2026-12-23. One may come back with the markup it styles.
const projectSlugs = ["apothecary", "brackish-rising", "cattery", "chains", "gnosis", "here-be-hordes"];
const unused = [
  ["index.html", ".traffic"], ["index.html", ".meta-link"], ["index.html", ".btn.cyan"],
  ...projectSlugs.map((slug) => [`projects/${slug}/index.html`, "ul.feat"]),
  ...[...projectSlugs, "budget"].map((slug) => [`projects/${slug}/design.html`, ".note"]),
];
for (const [page, selector] of unused) {
  const html = read(page);
  const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");
  const names = selector.split(".").slice(1);
  const worn = [...html.matchAll(/\sclass="([^"]*)"/g)].some((m) => names.every((n) => m[1].split(/\s+/).includes(n)));
  const styled = new RegExp(selector.replace(/\./g, "\\.") + "(?![\\w-])").test(styles);
  if (styled && !worn) fail(page, `the stylesheet has rules for ${selector} and nothing in the page uses it`);
}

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

// ---- project pages against each project's own document ----
const refuse = (page, words, why) => {
  const text = read(page);
  for (const w of words) if (text.includes(w)) fail(page, `still says "${w}": ${why}`);
};

// The Gnosis wiki is public. Only its pages about future plans ask for a password.
const gnosisPages = ["index.html", "projects/gnosis/index.html", "projects/gnosis/design.html"];
for (const page of gnosisPages) refuse(page, ["without a login", "Live &middot; gated"], "the wiki is open to read");
for (const page of gnosisPages) refuse(page, ["Elder Domain"], "the world is called Anevarr Domina");
for (const page of ["projects/gnosis/index.html", "projects/gnosis/design.html"])
  refuse(page, ["five cultures"], "the name generator has eight");
refuse("index.html", ["live behind a gate", "a gated worldbuilding wiki"], "the wiki is open to read");
refuse("data/projects.json", ["a gated worldbuilding wiki"], "the wiki is open to read, and the deploy writes this line into the homepage");
refuse("projects/gnosis/design.html", ["never reaches a player-visible surface", "Generate-and-save-to-vault", "A player-safe view"],
  "secret pages are listed, the save flow was cut and the public site replaced the separate view");

refuse("projects/brackish-rising/design.html", ["32x16", "NavigationAgent2D", "three zoom tiers", "M0 to M3 are done", "mute-MVP", "viewport-stretch", "open across M1 to M8"],
  "the game's own design document says otherwise");
for (const page of ["projects/brackish-rising/index.html", "projects/brackish-rising/design.html"])
  refuse(page, ["optional sorties", "only victory condition"], "sorties are required to expand, and a campaign mission may add an objective");

// The course library lives in the store behind the app. No data file ships with it.
for (const page of ["index.html", "projects/chains/index.html", "projects/chains/design.html"])
  refuse(page, ["6,300"], "the live library holds roughly 13,000 courses");
refuse("projects/chains/design.html", ["course_data.json"], "that file was deleted in Chains 1.8.0");

refuse("index.html", ["Everything runs on the same system"], "only the active projects still get the document check");
refuse("index.html", ["against the code every morning"], "that check runs in the afternoon and misses some days");
refuse("index.html", ["the repository stays up"], "the Here Be Hordes repository is private");
refuse("index.html", ["Three projects are in active development", "the one of these three still getting daily commits"], "Apothecary is in maintenance, as its own two pages say");
refuse("projects/here-be-hordes/index.html", ["every night"], "the game has no day and night cycle");
for (const page of ["projects/here-be-hordes/index.html", "projects/here-be-hordes/design.html"])
  refuse(page, ["rather than a fixed script", "escalates based on how the run is going"], "Terror weakens the colony, and the waves follow a fixed formula");
refuse("projects/here-be-hordes/design.html", ["real art wired across"], "most of the art is still to come");

refuse("projects/apothecary/index.html", ["current focus is symbol and label polish"], "that milestone shipped as v1.0");
refuse("index.html", ["five print-exact"], "the tool has eight sizes across two label kinds");
for (const page of ["projects/apothecary/index.html", "projects/apothecary/design.html"])
  refuse(page, ["Five label sizes"], "the tool has five jar sizes and three square tea tin sizes");
const apothecaryNext = /<h3>Next<\/h3>([\s\S]*?)<\/ul>/.exec(read("projects/apothecary/design.html"));
if (!apothecaryNext) fail("projects/apothecary/design.html", "no Next list found");
else if (/\btea\b/i.test(apothecaryNext[1])) fail("projects/apothecary/design.html", "the tea label is listed as next and shipped in v1.4.0");

for (const page of ["projects/cattery/index.html", "projects/cattery/design.html"])
  refuse(page, ["cannot read another user", "published views only"], "the project's own data notes say otherwise");
refuse("projects/cattery/design.html", ["as the entire backend", "breeder-to-buyer"], "a Worker ran the payments, and a deposit goes from the buyer to the breeder");
// Favourites shipped in phase one, so each page names them there and nowhere in the list of phase two work.
if (!/Phase one shipped:[^.]*favourites[^.]*\./.test(read("projects/cattery/index.html")) || /Phase two[^.]*favourites/.test(read("projects/cattery/index.html")))
  fail("projects/cattery/index.html", "favourites are not listed under phase one");
if (!/<li>[^<]*favourites[^<]*phase-one/.test(read("projects/cattery/design.html")) || /<li>Escrow[^<]*favourites/.test(read("projects/cattery/design.html")))
  fail("projects/cattery/design.html", "favourites are not listed under phase one");

// The stylesheet draws the section sign before a locked decision, so a typed one shows it twice.
for (const page of pages.filter((p) => /^projects\/[^/]+\/design\.html$/.test(p)))
  if (/class="dec">\s*(?:\u00a7|&sect;|&#167;|&#xa7;)/i.test(read(page))) fail(page, "a locked decision types the section sign the stylesheet already draws");

// The breadcrumb and footer links are small type, so padding makes them at least 24 pixels tall.
for (const slug of ["apothecary", "brackish-rising", "cattery", "chains", "gnosis", "here-be-hordes"])
  for (const page of [`projects/${slug}/index.html`, `projects/${slug}/design.html`])
    if (!read(page).includes(".crumb a,footer a{display:inline-block;padding:4px 0}")) fail(page, "the breadcrumb and footer links are under 24 pixels tall");

for (const [page, selector] of [["terms/index.html", ".footer a"], ["sitemap/index.html", ".crumb a"]]) {
  const rule = new RegExp("\\n\\s*\\" + selector + " \\{([^}]*)\\}").exec(read(page));
  if (!rule || !/display:\s*inline-block/.test(rule[1]) || !/padding:\s*4px 0/.test(rule[1])) fail(page, "the " + selector + " links are under 24 pixels tall");
}

// The site map's badge says what a page's own head says: "not in search" exactly when it carries noindex.
const siteMap = read("sitemap/index.html");
const mapped = [...siteMap.matchAll(/<a class="path" href="([^"]+)">[^<]*<\/a>((?:<span class="badge[^"]*">[^<]*<\/span>)*)/g)];
if (mapped.length < 10) fail("sitemap/index.html", "only " + mapped.length + " linked paths found, so this check reads the wrong rows");
for (const [, path, badges] of mapped) {
  const asked = /<meta[^>]+name="robots"[^>]*noindex/i.test(read(path.slice(1) + "index.html"));
  if (badges.includes(">not in search<") !== asked) fail("sitemap/index.html", `${path} ${asked ? "carries noindex and has no" : "is open to search and has the"} "not in search" badge`);
}
// "gated" is for the two documents a Worker guards. The dashboard's phrase is checked in the browser
// and its figures are public files, so that badge on its row promised a lock that is not there.
const guarded = [...siteMap.matchAll(/class="path"[^>]*>([^<]*)<\/(?:a|span)>((?:<span class="badge[^"]*">[^<]*<\/span>)*)/g)]
  .filter(([, , badges]) => badges.includes(">gated<")).map(([, path]) => path).sort().join(" ");
if (guarded !== "/brackish-rising/ /hordes/") fail("sitemap/index.html", `the "gated" badge stands on ${guarded || "no row"}, and a server guards /brackish-rising/ and /hordes/ alone`);
refuse("sitemap/index.html", ["password-protected", "key required"], "the dashboard's phrase keeps nobody from its figures");
refuse("dashboard/index.html", ["telemetry is private"], "the key is checked in the browser and the figures are public files, as the site map says");
refuse("sitemap/index.html", [">unlisted<", "Unlisted"], "the homepage links the pages that word was put on");
const badgeSize = /\n\s*\.badge \{[^}]*font-size:\s*([\d.]+)px/.exec(siteMap);
if (!badgeSize || Number(badgeSize[1]) < 11) fail("sitemap/index.html", "a badge is under 11 pixels, and nothing else in its row says the same");
if (/\b(HBH|BR)\b/.test(siteMap)) fail("sitemap/index.html", "a game is named by its initials");

// Notes a visitor cannot follow: decision numbers, a flag's name, and a project's initials.
refuse("projects/chains/design.html", ["ADR 0", "(Decision ", "CHAINS_VISIBLE", "YaC"], "nothing on the page explains it");
refuse("projects/chains/design.html", ["hand-tuned app.js"], "that file is the minified output of a build");

// The forwarding page's one line is read where the refresh is slow or switched off.
const light = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const moved = /<body style="background:(#[0-9a-f]{6});color:(#[0-9a-f]{6});/i.exec(read("work/index.html"));
if (!moved) fail("work/index.html", "the colours of the page were not found");
else {
  const [dark, bright] = [light(moved[1]), light(moved[2])].sort((a, b) => a - b);
  const ratio = (bright + 0.05) / (dark + 0.05);
  if (ratio < 4.5) fail("work/index.html", `the "Moved to" line stands at ${ratio.toFixed(2)} to 1, under 4.5`);
}

// ---- the homepage: its menu, its palette, and what is too small or too faint to use ----
// A phone has no Ctrl key, so the one menu control left on it says Search.
const menuRule = narrow.find((m) => /\.topnav \.navlinks/.test(m.body)) || /@media \(max-width: (?<width>\d+)px\) \{(?<body> \.topnav \.navlinks[^\n]*)\}/.exec(home)?.groups;
if (!menuRule || Number(menuRule.width) < 800) fail("index.html", "the menu runs past the side of a window just wide enough to show its links");
if (!menuRule || !/\.kbtn kbd \{ display: none/.test(menuRule.body) || /\.klabel/.test(menuRule.body)) fail("index.html", "on a phone the menu button names a key and not what it does");
const named = menu && /class="kbtn"[^>]*aria-label="([^"]*)"/.exec(menu[1]);
if (!named || !named[1].startsWith("Search")) fail("index.html", "the menu button's spoken name leaves out the word it shows");
const sitePages = /var SITE_PAGES = \[([\s\S]*?)\];/.exec(home);
if (!sitePages || !/label: 'dashboard', href: '\/dashboard\/'/.test(sitePages[1])) fail("index.html", "neither the menu nor the palette leads to the dashboard");

// Escape and Tab are heard only while focus is inside the palette, so a press on a row must not drop it.
const press = palette && /wrap\.addEventListener\('mousedown', (function \(e\) \{.*\})\);/.exec(palette[1]);
if (!press) fail("index.html", "a press on 'No matches' takes the keyboard out of the command palette");
else {
  const box = {};
  const cancelled = (target) => { let did = false; new Function("input", "return " + press[1])(box)({ target, preventDefault() { did = true; } }); return did; };
  if (!cancelled({})) fail("index.html", "a press on a palette row takes the keyboard out of the command palette");
  if (cancelled(box)) fail("index.html", "a press in the palette's own input is cancelled, so the caret cannot be placed");
}

// A title on a switched-off button is out of reach of a pointer, a finger, and the keyboard.
const off = [...home.matchAll(/<span class="btn disabled"([^>]*)>([^<]*)</g)];
if (!off.length) fail("index.html", "no switched-off button found, so this check reads the wrong markup");
for (const [, attrs, words] of off)
  if (/title=/.test(attrs) || words.trim() === "Launch") fail("index.html", "a switched-off Launch button does not say why");
if (/\.btn\.disabled \{[^}]*opacity/.test(home)) fail("index.html", "the reason a button is off is faded below reading");

// The rule of one selector, by its own first line in the sheet. `also` picks one of several.
const sheet = home.slice(home.indexOf("<style>"), home.indexOf("</style>"));
const ruleOf = (selector, also = /./) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = [...sheet.matchAll(new RegExp("\\n    " + escaped + " \\{([^}]*)\\}", "g"))].map((m) => m[1]).find((b) => also.test(b));
  if (!found) fail("index.html", "no rule for " + selector);
  return found || "";
};
const colour = (value) => {
  const name = /var\((--[\w-]+)\)/.exec(value);
  return name ? (new RegExp("\\n\\s*" + name[1] + ":\\s*(#[0-9a-f]{6})", "i").exec(home) || [])[1] : value;
};
const contrast = (a, b) => { const [dark, bright] = [light(a), light(b)].sort((x, y) => x - y); return (bright + 0.05) / (dark + 0.05); };
// The clause box lays 6 percent of the warning orange over the card, whose lightest end is --ink-2.
const tint = (over, share, under) => "#" + [1, 3, 5].map((i) => Math.round(parseInt(over.slice(i, i + 2), 16) * share + parseInt(under.slice(i, i + 2), 16) * (1 - share)).toString(16).padStart(2, "0")).join("");
const clauseBox = tint(colour("var(--warn)"), 0.06, colour("var(--ink-2)"));
for (const selector of [".gate-bar .tag", ".gate-clause .heading", ".gate-clause > details > summary .secnum", ".notice .clause strong", ".gate-clause ol li::before,\n    .notice .clause ol li::before", ".ghost-btn:hover", ".titlebar .tb-terms:hover"]) {
  const words = /(?:^|[;\s])color:\s*([^;]+);/.exec(ruleOf(selector));
  const ratio = words ? contrast(colour(words[1]), clauseBox) : 0;
  if (ratio < 4.5) fail("index.html", `${selector} stands at ${ratio.toFixed(2)} to 1 on the notice, under 4.5`);
}
const selected = /\.cmdk li\.sel \.meta, \.cmdk li:hover \.meta \{ color: ([^;]+);/.exec(home);
const onSelected = contrast(colour((selected || ["", "var(--fg-3)"])[1]), colour("var(--ink-3)"));
if (onSelected < 4.5) fail("index.html", `the label on the palette's selected row stands at ${onSelected.toFixed(2)} to 1, under 4.5`);

// Needed words are 11 pixels or more, on a phone too.
if ([...sheet.matchAll(/\.gate-actions \.fine \{([^}]*)\}/g)].some((m) => Number((/font-size:\s*([\d.]+)px/.exec(m[1]) || [0, 11])[1]) < 11))
  fail("index.html", "the line that says a click accepts the terms is under 11 pixels");
if (!(Number((/font-size:\s*([\d.]+)px/.exec(tagRule ? tagRule[1] : "") || [])[1]) >= 11)) fail("index.html", "a card's tag is under 11 pixels");

for (const selector of [".ptoggle", ".ghost-btn", ".titlebar .tb-terms"])
  if (!/min-height:\s*24px/.test(ruleOf(selector))) fail("index.html", selector + " is under 24 pixels tall");
if (!/min-width:\s*24px/.test(ruleOf(".ptoggle"))) fail("index.html", "the arrow that folds a card is under 24 pixels wide");

// While the phrase box is up, nothing behind it takes the keyboard. The skip link waits with the
// document it leads to, and the footer sits inside that document.
const gated = pages.filter((p) => /^projects\/[^/]+\/design\.html$/.test(p) && read(p).includes('id="gate"'));
if (gated.length < 5) fail("projects/*/design.html", "only " + gated.length + " gated pages found, so this check reads the wrong pages");
for (const page of gated) {
  const html = read(page);
  if (!/<a class="skip-link"[^>]*\shidden[\s>]/.test(html)) fail(page, "the skip link can be reached behind the phrase box");
  if (/\.skip-link[^{]*\{[^}]*display:/.test(html)) fail(page, "a display rule on the skip link overrides its hidden attribute");
  const start = html.indexOf('id="doc"');
  let depth = 1, end = -1;
  for (const m of html.slice(start).matchAll(/<(\/?)div\b/g)) {
    depth += m[1] ? -1 : 1;
    if (!depth) { end = start + m.index; break; }
  }
  const footer = html.indexOf("<footer");
  if (footer < start || footer > end || html.indexOf("<footer", end) >= 0) fail(page, "the footer can be reached behind the phrase box");
  const opener = /\n\s*(var gate=[^\n]*)\n\s*(function open\(\)\{[^\n]*\})\n/.exec(html);
  if (!opener) { fail(page, "the code that opens the document was not found"); continue; }
  const element = (...names) => ({ hidden: false, names: new Set(names), classList: { add(n) { this.of.names.add(n); }, remove(n) { this.of.names.delete(n); } } });
  const parts = { gate: element("gate"), doc: element("doc", "hidden"), skip: element("skip-link") };
  for (const part of Object.values(parts)) part.classList.of = part;
  parts.skip.hidden = true;
  new Function("document", opener[1] + "\n" + opener[2] + "\nopen();")({ getElementById: (id) => parts[id], querySelector: (q) => (q === ".skip-link" ? parts.skip : null) });
  if (parts.skip.hidden || parts.doc.names.has("hidden") || !parts.gate.names.has("hidden")) fail(page, "opening the document leaves the skip link hidden, or the phrase box up");
}

// A retired project's own two pages say so wherever a search result or a shared link quotes them.
for (const p of PROJECTS.filter((x) => x.slug && x.retired)) {
  for (const name of ["index.html", "design.html"]) {
    const page = `projects/${p.slug}/${name}`;
    if (!existsSync(join(root, page))) continue;
    refuse(page, ["Development stalled"], `the registry retired it on ${p.retired}`);
    const text = read(page);
    const quoted = { title: /<title>([^<]*)<\/title>/.exec(text) };
    for (const key of ["description", "twitter:title", "twitter:description"]) quoted[key] = new RegExp(`<meta name="${key}" content="([^"]*)"`).exec(text);
    for (const key of ["og:title", "og:description"]) quoted[key] = new RegExp(`<meta property="${key}" content="([^"]*)"`).exec(text);
    for (const [key, m] of Object.entries(quoted)) if (!m || !/\bretired\b/i.test(m[1])) fail(page, `the ${key} does not say the project is retired`);
  }
}

if (pages.length < 20) fail("git ls-files", "only " + pages.length + " pages found, so the list is wrong");
console.log(failed ? `${failed} fault(s) across ${pages.length} pages` : `  ok    ${pages.length} pages name a language and carry the viewport line, and the single-page checks pass`);
process.exit(failed ? 1 : 0);
