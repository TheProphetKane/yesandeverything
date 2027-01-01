// Self-test: the project pages open where they should, fit a narrow window, and link without a redirect.
//
//   node scripts/project-layout.selftest.mjs
//
// Four faults found on 2026-12-23 and a fifth a slip could bring, each held shut here:
//   1. the design pages pressed their own first tab on load, which wrote #overview into the
//      address. The browser then went to that panel, past the title and the skip link, and the
//      phrase field lost the cursor on the pages that have one;
//   2. on a short window, a tab pressed part way down opened the new panel in its middle;
//   3. a breadcrumb with no spaces round its slashes could not wrap, so a page scrolled sideways;
//   4. nine Budget links left off the closing slash and took a redirect on every press;
//   5. a tab whose name matches no panel opens an empty page.
// The tab script of each design page is run here against a stand-in for the page, never a browser.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (page) => readFileSync(join(root, page), "utf8");
let failed = 0;
const fail = (page, what) => { failed++; console.log("  FAIL  " + page + ": " + what); };

// ---- the design pages' tabs ----
const BAR_BOTTOM = 500;

// A page with the same tabs as the real one. panelTop says where an open panel starts.
function openPage(html, hash) {
  const seen = { writes: [], scrolls: [], panelTop: BAR_BOTTOM };
  const element = (extra = {}) => {
    const classes = new Set(), listeners = {}, attributes = {};
    return {
      classes, dataset: {}, value: "", textContent: "",
      classList: {
        add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
        toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
      },
      setAttribute: (k, v) => { attributes[k] = String(v); },
      getAttribute: (k) => attributes[k] ?? null,
      addEventListener: (type, fn) => (listeners[type] ||= []).push(fn),
      click() { for (const fn of listeners.click || []) fn({ preventDefault() {} }); },
      select() {}, focus() {},
      ...extra,
    };
  };
  const tabs = [...html.matchAll(/<button class="tab"[^>]*data-panel="([^"]+)"/g)].map((m) => {
    const t = element();
    t.dataset.panel = m[1];
    t.setAttribute("aria-selected", "false");
    return t;
  });
  const panels = [...html.matchAll(/<div class="panel" id="([^"]+)"/g)].map((m) => {
    const p = element({ id: m[1] });
    Object.defineProperty(p, "offsetTop", { get: () => (p.classes.has("on") ? seen.panelTop : 0) });
    return p;
  });
  const bar = element({ offsetTop: BAR_BOTTOM - 100, offsetHeight: 100 });
  const others = {};
  const document = {
    getElementById: (id) => panels.find((p) => p.id === id) || (others[id] ||= element()),
    querySelector: (q) => (q === ".tabs" ? bar : null),
    querySelectorAll: (q) => (q === ".tab" ? tabs : q === ".panel" ? panels : []),
  };
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes("'.tab'"));
  if (!script) return null;
  vm.runInNewContext(script, {
    document, location: { hash }, crypto: {}, TextEncoder,
    history: { replaceState: (state, title, address) => seen.writes.push(address) },
    sessionStorage: { getItem: () => null, setItem() {} },
    scrollBy: (x, y) => seen.scrolls.push(y),
  });
  const open = () => panels.filter((p) => p.classes.has("on")).map((p) => p.id).join();
  const chosen = () => tabs.filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.dataset.panel).join();
  return { seen, tabs, panels, open, chosen };
}

const designPages = readdirSync(join(root, "projects")).map((d) => `projects/${d}/design.html`).filter((p) => existsSync(join(root, p)));
if (designPages.length < 7) fail("projects", `only ${designPages.length} design pages found, so the list is wrong`);

for (const name of designPages) {
  const html = read(name);
  const page = openPage(html, "");
  if (!page || page.tabs.length < 3) { fail(name, "the tabs or their script were not found"); continue; }
  const first = page.tabs[0].dataset.panel, last = page.tabs.at(-1).dataset.panel;

  if (page.open() !== first || page.chosen() !== first) fail(name, `it opens on "${page.open()}" and not its first tab`);
  if (page.seen.writes.length) fail(name, `opening the page writes ${page.seen.writes[0]} into the address`);
  if (page.seen.scrolls.length) fail(name, "opening the page scrolls it");

  const shared = openPage(html, "#" + last);
  if (shared.open() !== last || shared.chosen() !== last) fail(name, `a shared #${last} address does not open that tab`);

  // Every tab, on a page of its own, so the address and scroll counts below stay as they are.
  const all = openPage(html, "");
  const names = all.tabs.map((t) => t.dataset.panel).join(), ids = all.panels.map((p) => p.id).join();
  if (names !== ids) fail(name, `its tabs are ${names} and its panels are ${ids}`);
  for (const tab of all.tabs) {
    const want = tab.dataset.panel;
    tab.click();
    if (all.open() !== want || all.chosen() !== want) fail(name, `pressing the tab "${want}" opens "${all.open()}"`);
  }

  page.tabs.at(-1).click();
  if (page.open() !== last || page.chosen() !== last) fail(name, "pressing a tab does not open its panel");
  if (page.seen.writes.join() !== "#" + last) fail(name, "pressing a tab does not write its address once");
  if (page.seen.scrolls.length) fail(name, "pressing a tab scrolls a page whose panel already starts below the bar");

  page.seen.panelTop = BAR_BOTTOM - 240;
  page.tabs[1].click();
  if (page.seen.scrolls.join() !== "-240") fail(name, "a panel that opens under the tab bar is not brought back below it");
  page.tabs[1].click();
  if (page.seen.scrolls.length > 1) fail(name, "pressing the tab already open moves the page");
}

// ---- text that has to wrap ----
const pages = execFileSync("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "*.html"], { encoding: "utf8" })
  .split("\n").map((s) => s.trim()).filter(Boolean)
  .filter((p) => !p.startsWith("docs/") && !p.startsWith("_skill-review/") && existsSync(join(root, p)));

// True when a rule for exactly this selector, alone or in a list, lets a long word break. The two
// Budget pages use break-word, which leaves the columns of a table at the widths they had.
const wraps = (html, selector) => [...html.matchAll(/([^{}]+)\{([^{}]*)\}/g)].some(([, list, body]) =>
  /overflow-wrap:\s*(?:anywhere|break-word)/.test(body) &&
  list.replace(/^[\s\S]*(?:\*\/|<style[^>]*>)/, "").split(",").some((s) => s.trim() === selector));

let crumbs = 0;
for (const page of pages) {
  const html = read(page);
  if (!/\.crumb \.sep\s*\{/.test(html)) continue;
  crumbs++;
  if (!wraps(html, ".crumb")) fail(page, "the breadcrumb cannot wrap, so a narrow window scrolls sideways");
}
if (crumbs < 13) fail("projects", `only ${crumbs} pages with a breadcrumb found, so the check reads the wrong rule`);

const LONG = {
  "terms/index.html": ["h1"],
  "projects/budget/privacy/index.html": ["strong", "code"],
  "projects/budget/security/index.html": ["strong", "code"],
  "sitemap/index.html": ["code", ".node .path"],
};
for (const [page, selectors] of Object.entries(LONG))
  for (const s of selectors) if (!wraps(read(page), s)) fail(page, `a long word in ${s} cannot wrap`);

// ---- links that take a redirect ----
// The host answers a folder's address without its closing slash with a redirect to the slashed one.
let links = 0;
for (const page of pages) {
  for (const [, href] of read(page).replace(/<script[\s\S]*?<\/script>/g, "").matchAll(/<a\b[^>]*?\shref="([^"]+)"/g)) {
    const path = href.replace(/^https:\/\/yesandeverything\.com(?=\/|$)/, "").replace(/[?#].*$/, "");
    if (!path || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(path)) continue;
    links++;
    if (path.endsWith("/") || /(?:^|\/)\.\.?$/.test(path)) continue;
    const target = path.startsWith("/") ? path.slice(1) : posix.join(posix.dirname(page), path);
    if (existsSync(join(root, target, "index.html"))) fail(page, `the link ${href} leaves off its closing slash and takes a redirect`);
  }
}
if (links < 50) fail("git ls-files", `only ${links} internal links found, so the check reads the wrong thing`);

console.log(failed ? `${failed} fault(s) in the project pages`
  : `  ok    ${designPages.length} design pages open at the top, ${crumbs} breadcrumbs wrap, and ${links} internal links need no redirect`);
process.exit(failed ? 1 : 0);
