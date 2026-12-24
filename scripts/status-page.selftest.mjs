// Self-test: the status page keeps what it has when a read fails, fits a phone, and says its
// chart values and sections in words.
//
//   node scripts/status-page.selftest.mjs
//
// Four faults were found in status/index.html on 2026-12-23. A refresh with the network down
// wiped every card, said no project files exist, and printed a fresh time. The cards ran past a
// phone 360 pixels wide. The lens scores and the credential reason lived in hover text. Nothing
// below the page title was a heading.
//
// The page's own script runs here whole, against a fake page and a fake network.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "status/index.html"), "utf8");
const css = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
const markup = html.slice(html.indexOf("<body>"), html.lastIndexOf("<script>"));
const code = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log("  FAIL  " + what); } };
const group = async (name, fn) => {
  try { await fn(); } catch (e) { failed++; console.log("  FAIL  " + name + ": " + e.message); }
};

// ---------- a fake page ----------
class Node {
  constructor(tag, text) { this.tag = tag; this.own = text || ""; this.kids = []; this.attrs = {}; this.style = {}; this.on = {}; this.className = ""; }
  appendChild(n) { this.kids.push(n); return n; }
  get id() { return this.attrs.id || ""; }
  get children() { return this.kids; }
  get textContent() { return this.own + this.kids.map((k) => k.textContent).join(""); }
  set textContent(v) { this.kids = []; this.own = String(v); }
  set innerHTML(v) { this.kids = []; this.own = ""; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener(ev, fn) { (this.on[ev] ||= []).push(fn); }
  focus() { this.page.activeElement = this; }
  all(test) { return this.kids.flatMap((k) => [...(test(k) ? [k] : []), ...k.all(test)]); }
  byClass(c) { return this.all((n) => n.className.split(" ").includes(c)); }
}
const ids = ["Agents", "Apothecary", "Budget", "Cattery", "Chains", "Everything", "Gnosis", "Hordes", "Rising"];
const card = (id) => ({ project: id, displayName: "Card " + id, version: "1.0.0", lastReleaseAt: "2026-12-22T12:00:00Z", barRaise: { verdict: "working", lensScores: { architecture: 90, security: 41 } } });
const makePage = async (change) => {
  const p = { now: Date.parse("2026-12-23T18:00:00Z"), nodes: {}, files: {} };
  p.files["usage-today"] = { day: "2026-12-23", projects: { Gnosis: { input: 1000, output: 500 } } };
  p.files.usage = { projects: {} };
  p.files.constellation = { portfolioVerdict: "working", generatedAt: "2026-12-22", summary: "held summary" };
  for (const id of ids) p.files[id] = card(id);
  if (change) change(p.files);
  class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(p.now); }
    static now() { return p.now; }
  }
  const doc = {
    activeElement: null, hidden: false, addEventListener() {},
    getElementById: (id) => p.nodes.grid?.all((n) => n.attrs.id === id)[0] || (id.startsWith("lens-") ? null : (p.nodes[id] ||= new Node("div"))),
    createElement: (tag) => { const n = new Node(tag); n.page = doc; return n; },
    createTextNode: (s) => new Node("#text", s),
  };
  p.doc = doc;
  for (const id of ["last-refreshed", "error-banner"]) doc.getElementById(id);
  // A file here is its answer, a number is a status to answer with, "torn" is a body that does not
  // parse, and "down" is no network.
  const fetch = async (path) => {
    const f = p.files[/([\w-]+)\.json$/.exec(path)[1]];
    if (f === "down") throw new TypeError("Failed to fetch");
    if (typeof f === "number") return { ok: false, status: f, statusText: "refused" };
    return { ok: true, status: 200, json: async () => JSON.parse(f === "torn" ? '{"a":' : JSON.stringify(f)) };
  };
  vm.runInNewContext(code, { Date: FakeDate, Intl, console: { warn() {} }, document: doc, fetch, setInterval: () => 1, clearInterval() {} });
  const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
  await settle();
  p.refresh = async () => { p.nodes["refresh-btn"].on.click[0](); await settle(); };
  p.down = () => { for (const k in p.files) p.files[k] = "down"; };
  p.text = (id) => p.nodes[id].textContent;
  p.banner = () => (p.nodes["error-banner"].style.display === "none" ? "" : p.text("error-banner"));
  p.cards = () => p.nodes.grid.byClass("card");
  p.card = (id) => p.cards()[ids.indexOf(id)];
  return p;
};

await group("the network goes down after a good load", async () => {
  const p = await makePage();
  const before = p.text("grid"), time = p.text("last-refreshed");
  check(p.cards().length === 9 && /^refreshed /.test(time) && p.banner() === "", "a good load draws nine cards, a time and no banner");
  p.now += 60000; p.down();
  await p.refresh();
  check(p.cards().length === 9 && p.cards().every((c) => !c.className.includes("missing")), "nine cards stay up");
  check(/Card Gnosis/.test(p.text("grid")) && before.length > 0, "the cards keep their content");
  check(/tokens today1\.5k/.test(p.card("Gnosis").textContent), "today's tokens stay up");
  check(p.text("last-refreshed") === time, "the refreshed time stays at the last good one (" + p.text("last-refreshed") + ")");
  check(p.text("cn-summary") === "held summary" && p.text("cn-verdict") === "working", "the verdict stays up");
  check(/Gnosis\.json/.test(p.banner()) && /constellation\.json/.test(p.banner()), "the banner names the files (" + p.banner() + ")");
  p.now += 86400000;
  await p.refresh();
  check(!/tokens today/.test(p.text("grid")), "a kept one-day token count is not printed as the next day's");
  for (const id of ids) p.files[id] = card(id);
  p.files.constellation = { portfolioVerdict: "working" }; p.files["usage-today"] = 404; p.files.usage = { projects: {} };
  await p.refresh();
  check(p.banner() === "" && p.text("last-refreshed") !== time, "a good refresh clears the banner and moves the time");
});

for (const [how, answer] of [["refused", 503], ["torn", "torn"], ["offline", "down"]]) {
  await group("one file " + how, async () => {
    const p = await makePage();
    const time = p.text("last-refreshed");
    p.now += 60000; p.files.Gnosis = answer; p.files.Rising = { ...card("Rising"), displayName: "Newer Rising" };
    await p.refresh();
    check(/Card Gnosis/.test(p.card("Gnosis").textContent), how + ": the failed file keeps its card");
    check(/Newer Rising/.test(p.card("Rising").textContent), how + ": the others still move");
    check(/Gnosis\.json/.test(p.banner()) && !/Rising/.test(p.banner()), how + ": the banner names that file alone");
    check(p.text("last-refreshed") === time, how + ": the time stays");
  });
}

await group("a file that does not exist", async () => {
  const p = await makePage();
  p.files.Gnosis = 404;
  await p.refresh();
  check(p.card("Gnosis").className.includes("missing") && /No status JSON yet/.test(p.card("Gnosis").textContent), "a 404 draws the missing card");
  check(p.banner() === "", "a 404 is not a failure");
  for (const k in p.files) p.files[k] = 404;
  await p.refresh();
  check(/No project JSON files/.test(p.text("grid")) && /no constellation report yet/.test(p.text("cn-verdict")), "nothing but 404 still says there are no files");
});

await group("a first load that fails", async () => {
  const p = await makePage((files) => { for (const k in files) files[k] = "down"; });
  check(p.banner() !== "", "the banner shows");
  check(!/No project JSON files|No status JSON yet/.test(p.text("grid")), "it does not say the files do not exist");
  check(!/no constellation report/.test(p.text("cn-verdict")), "it does not say there is no report");
  check(!/^refreshed /.test(p.text("last-refreshed")), "it prints no refreshed time");
});

await group("chart values as text", async () => {
  const p = await makePage((files) => { files.Agents.auth = { ok: false, reason: "credential expired", checkedAt: "2026-12-23T17:00:00Z" }; });
  const bars = p.card("Gnosis").byClass("lens-bars")[0];
  check(bars.attrs.role === "img" && bars.attrs["aria-label"] === "Lens scores: architecture 90, security 41", "the bars' label lists every score (" + bars.attrs["aria-label"] + ")");
  const list = () => p.card("Gnosis").all((n) => n.tag === "details")[0];
  check(list() && list().all((n) => n.tag === "li").map((n) => n.textContent).join("|") === "architecture: 90|security: 41", "the same scores are a list in a details element");
  check(p.card("Agents").byClass("meta-row")[0].textContent.includes("DOWN credential expired (checked 1h ago)"), "the credential reason is printed");
  const was = list();
  was.open = true; was.on.toggle[0](); was.kids[0].focus();
  await p.refresh();
  check(list() !== was && list().open === true, "an opened list is still open after a refresh");
  check(p.doc.activeElement === list().kids[0], "the focus stays on it");
  check(!p.card("Rising").all((n) => n.tag === "details")[0].open, "the other lists stay shut");
});

await group("sections", async () => {
  const p = await makePage((files) => { files.Rising = 404; });
  const heads = p.nodes.grid.all((n) => /^h\d$/.test(n.tag));
  check(heads.filter((n) => n.tag === "h2" && n.className === "name").length === 9, "every project name is a second-level heading, the missing card's too");
  for (const t of ["latest audit", "bar-raise"]) check(heads.filter((n) => n.tag === "h3" && n.textContent === t).length === 8, t + " is a third-level heading on each of eight cards");
  check(/<h2 class="label">portfolio verdict<\/h2>/.test(markup), "the verdict label is a second-level heading");
  check((markup.match(/<main\b|role="main"/g) || []).length === 1, "the page has one main landmark");
  const skip = /class="skip-link" href="#([\w-]+)"/.exec(markup);
  check(skip && markup.includes('id="' + skip[1] + '"'), "the skip link has its target");
});

await group("layout rules", async () => {
  const rule = (sel) => { const i = css.indexOf("\n  " + sel + " {"); if (i < 0) throw new Error("no rule for " + sel); return css.slice(i, css.indexOf("}", i)); };
  check(/@media \(max-width: 720px\) \{\s*\.grid \{ grid-template-columns: minmax\(0, 1fr\); \}/.test(css), "the phone grid's one column may shrink under its widest card");
  const bar = rule(".card .panel.bar-raise .lens-bars .bar");
  check(/flex: 0 1 9px/.test(bar) && /min-width: 0/.test(bar) && !/[^-]width: 9px/.test(bar), "the lens bars may shrink");
  for (const sel of [".card .name", ".constellation .label", ".card .panel .heading"]) check(/margin: 0/.test(rule(sel)), sel + " drops the heading's own margin");
  for (const sel of [".constellation .label", ".card .panel .heading"]) check(/font-weight: 400/.test(rule(sel)), sel + " keeps its weight");
});

if (failed) { console.log(failed + " status page check(s) failed"); process.exit(1); }
console.log("status page: all checks pass");
