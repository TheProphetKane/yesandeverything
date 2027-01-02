// Self-test: the dashboard page's own figures, titles, timers and narrow layouts.
//
//   node scripts/dashboard-client.selftest.mjs
//
// Twelve faults were found in dashboard/index.html on 2026-12-23, most of them a true feed drawn
// wrongly: a refused refresh drew zeros, a week was seven rows instead of seven days, a day key
// repeated after a clock change. Each check below names the fault it holds shut.
//
// The groups from 11 on hold the keyboard and the screen reader: what takes focus and keeps it
// through a rebuild, what is said aloud, and which text clears the contrast minimum.
//
// Every block is cut out of the page between its two markers and run here against a fake page, so
// the test reads the code that ships. The layout checks read the page's stylesheet the same way.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE = "dashboard/index.html";
const html = readFileSync(join(root, FILE), "utf8");

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log("  FAIL  " + what); } };
// Each group runs on its own, so one missing block cannot hide the checks after it.
const group = async (name, fn) => {
  try { await fn(); } catch (e) { failed++; console.log("  FAIL  " + name + ": " + e.message); }
};

const cut = (name) => {
  const start = html.indexOf("(" + name + ":start)"), end = html.indexOf("(" + name + ":end)");
  if (!(start > 0 && end > start)) throw new Error("the block's two markers are not in " + FILE);
  return html.slice(html.lastIndexOf("/*", start), html.lastIndexOf("/*", end));
};
// One named function, from its first line to its closing brace.
const fnText = (name) => {
  const at = html.indexOf("function " + name + "(");
  if (at < 0) throw new Error("the function " + name + " is not in " + FILE);
  let depth = 0, i = html.indexOf("{", at);
  do { if (html[i] === "{") depth++; else if (html[i] === "}") depth--; i++; } while (depth);
  return html.slice(at, i);
};
// the page's own tooltips
const TIP_LIST = vm.runInNewContext("(" + /var TIPS = (\{[\s\S]*?\n  \});/.exec(html)[1] + ")");
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

// ---------- a fake page ----------
class Node {
  constructor(tag, text) { this.tag = tag; this.own = text || ""; this.kids = []; this.attrs = {}; this.style = {}; this.dataset = {}; this.on = {}; this.hidden = false; this.disabled = false; this.className = ""; this.parentNode = null; this.offsetWidth = 0;
    const names = () => this.className.split(" ").filter(Boolean);
    this.classList = { add: (...c) => { this.className = [...new Set([...names(), ...c])].join(" "); }, remove: (...c) => { this.className = names().filter((x) => !c.includes(x)).join(" "); },
      contains: (c) => names().includes(c), toggle: (c, on) => { if (on) this.classList.add(c); else this.classList.remove(c); } }; }
  // as in a browser, a node that is moved or taken out of the page loses focus
  drop(n) { if (Node.focused && n.contains(Node.focused)) Node.focused = null; n.parentNode = null; }
  appendChild(n) { if (n.parentNode) { const from = n.parentNode; from.kids.splice(from.kids.indexOf(n), 1); from.drop(n); } this.kids.push(n); n.parentNode = this; return n; }
  removeChild(n) { this.kids.splice(this.kids.indexOf(n), 1); this.drop(n); return n; }
  get firstChild() { return this.kids[0] || null; }
  get children() { return this.kids.filter((k) => k.tag !== "#text"); }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return !!n.root; }
  focus() { for (let n = this; n; n = n.parentNode) if (n.inert) return; if (this.isConnected) Node.focused = this; }
  all() { return this.kids.flatMap((k) => [k, ...k.all()]); }
  querySelectorAll(q) {
    const one = (n, part) => (part.startsWith("[") ? part.slice(1, -1) in n.attrs : part.startsWith(".") ? n.classList.contains(part.slice(1)) : n.tag === part.replace(/\[.*/, ""));
    return this.all().filter((n) => q.split(",").some((part) => one(n, part.trim())));
  }
  querySelector(q) { return this.querySelectorAll(q)[0] || null; }
  get innerHTML() { return this.own + this.kids.map((k) => "<" + k.tag + " " + k.className + JSON.stringify([k.attrs, k.style]) + ">" + k.innerHTML).join(""); }
  get textContent() { return this.own + this.kids.map((k) => k.textContent).join(""); }
  set textContent(v) { this.kids.splice(0).forEach((k) => this.drop(k)); this.own = String(v); }
  set innerHTML(v) { this.textContent = ""; }
  get title() { return this.attrs.title || ""; }
  set title(v) { this.attrs.title = v; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  press(key) { const e = { key, preventDefault() {}, stopPropagation() { this.stopped = true; } }; (this.on[key ? "keydown" : "click"] || []).forEach((fn) => fn(e)); return e; }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(ev, fn) { (this.on[ev] ||= []).push(fn); }
}
const makeWorld = (iso, extra = {}) => {
  const w = { now: new Date(iso).getTime(), nodes: {}, timers: new Map(), nextTimer: 1, onDocument: {} };
  class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(w.now); }
    static now() { return w.now; }
  }
  const world = {
    Date: FakeDate, Intl, console: { info() {} },
    $: (id) => (w.nodes[id] ||= Object.assign(new Node("div"), { root: true })),
    txt: (s) => new Node("#text", s),
    el: (tag, props, kids) => {
      const n = new Node(tag);
      for (const k in props || {}) { if (k === "className") n.className = props[k]; else if (k === "text") n.textContent = props[k]; else n.setAttribute(k, props[k]); }
      (kids || []).forEach((c) => c && n.appendChild(c));
      return n;
    },
    setInterval: (fn, ms) => { w.timers.set(w.nextTimer, { fn, ms }); return w.nextTimer++; },
    clearInterval: (id) => { w.timers.delete(id); },
    ...extra,
  };
  world.window ||= {};
  Node.focused = null;
  world.document = { hidden: false, get activeElement() { return Node.focused || "body"; }, addEventListener: (ev, fn) => { (w.onDocument[ev] ||= []).push(fn); }, querySelector: () => null, querySelectorAll: () => [] };
  Object.assign(world.document, extra.document || {});
  vm.createContext(world);
  return { w, world, run: (code) => vm.runInContext(code, world) };
};
const minutes = (w, ms) => [...w.timers.values()].filter((t) => t.ms === ms).length;
const daysBack = (key, n) => { const d = new Date(key + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

// 1. Day keys step by calendar day. Taking 24 hour blocks off the clock repeated 2026-11-01 and
//    skipped 2027-03-14 in the hour beside midnight.
await group("day keys", () => {
  for (const [iso, today] of [["2026-11-05T05:30:00Z", "2026-11-04"], ["2026-11-01T06:30:00Z", "2026-11-01"], ["2027-03-20T05:30:00Z", "2027-03-20"], ["2026-12-23T18:00:00Z", "2026-12-23"]]) {
    const p = makeWorld(iso);
    p.run(cut("day-key"));
    const keys = Array.from({ length: 30 }, (_, i) => p.run("dayKey(" + i + ")"));
    check(keys[0] === today, iso + " is " + today + " in Central time (" + keys[0] + ")");
    check(keys.every((k, i) => k === daysBack(today, i)), iso + " gives thirty days in a row");
  }
});

// 2. A refused refresh keeps the board and says so.
const refreshWorld = (answers) => {
  const p = makeWorld("2026-12-23T18:00:00Z", { LAST: null, renders: 0, published: 0, PROJECTS: [{ id: "Gnosis" }, { id: "Lexi", retired: "2026-07-12" }], CustomEvent: class {} });
  p.world.fetchData = (n) => Promise.resolve(answers[n]);
  p.world.fetchJson = (path) => Promise.resolve(answers[/([\w-]+)\.json/.exec(path)[1]]);
  p.world.fetchStatuses = () => Promise.resolve(answers.statuses);
  p.world.fetchConstellation = () => Promise.resolve(answers.constellation);
  p.world.renderAll = () => { p.world.renders++; };
  p.world.window.dispatchEvent = () => { p.world.published = p.world.renders; };
  p.run(cut("focus-keep")); p.run(cut("refresh"));
  return p;
};
await group("refresh", async () => {
  const answers = { usage: { projects: { Gnosis: {} } }, backfill: { b: 1 }, queue: { q: 1 }, statuses: { Gnosis: { version: "1" } }, constellation: { c: 1 }, "health-trend": { t: 1 } };
  const good = { ...answers };
  const p = refreshWorld(answers);
  await p.run("refresh()"); await settle();
  const first = JSON.stringify(p.world.LAST);
  const stamp = p.w.nodes["last-refreshed"].textContent;
  check(/^refreshed /.test(stamp), "a good refresh stamps its time");
  check(p.w.nodes["error-banner"].style.display === "none", "a good refresh shows no banner");
  check(p.world.published === 1, "the usage is published after the render, whose titles the enrichment adds to");
  check(JSON.stringify(p.world.window.__YAE_RETIRED__) === '["Lexi"]', "the retired ids are published beside the usage");
  for (const k of Object.keys(answers)) answers[k] = null;
  answers.statuses = {};
  p.w.nodes["last-refreshed"].textContent = "earlier";
  await p.run("refresh()"); await settle();
  check(JSON.stringify(p.world.LAST) === first, "six refused answers leave the held figures as they were");
  const banner = p.w.nodes["error-banner"];
  check(banner.style.display === "flex" && /usage and statuses did not arrive, so the board keeps the last figures it has/.test(banner.textContent), "the banner names what did not arrive (" + banner.textContent + ")");
  check(banner.kids.some((n) => n.tag === "button" && n.on.click), "the banner has its retry button");
  check(p.w.nodes["last-refreshed"].textContent === "earlier", "a refused refresh leaves the refreshed time alone");
  check(p.w.nodes["refresh-btn"].getAttribute("aria-disabled") === "false", "the refresh button comes back");
  Object.assign(answers, good, { backfill: null });
  await p.run("refresh()"); await settle();
  check(banner.style.display === "none" && /^refreshed /.test(p.w.nodes["last-refreshed"].textContent), "the next good refresh clears the banner, with a minor feed missing");
  check(p.world.LAST.backfill && p.world.LAST.backfill.b === 1, "a minor feed that did not arrive keeps its last answer");
  // a page that has never held usage: nothing to keep, and the banner does not say it kept something
  const none = refreshWorld({ statuses: {} });
  await none.run("refresh()"); await settle();
  check(!none.world.LAST.usage && none.w.nodes["error-banner"].style.display === "flex", "a first refresh that is refused holds no usage and shows the banner");
  const said = async (more) => { const q = refreshWorld({ statuses: {}, ...more }); await q.run("refresh()"); await settle(); return q.w.nodes["error-banner"].textContent; };
  const bare = await said({}), half = await said({ statuses: { Gnosis: { version: "1" } } });
  check(/usage and statuses did not arrive, and the board has no earlier figures/.test(bare) && !/keeps/.test(bare), "a first load refused in full claims no held figures (" + bare + ")");
  check(/: usage did not arrive, and the board has no earlier figures/.test(half) && !/statuses/.test(half), "nor does one with the usage alone missing (" + half + ")");
  // the statuses were held and usage never came
  const mixed = refreshWorld({ statuses: { Gnosis: { version: "1" } } });
  await mixed.run("refresh()"); await settle();
  mixed.world.fetchStatuses = () => Promise.resolve({});
  await mixed.run("refresh()"); await settle();
  check(/statuses did not arrive, so the board keeps the last figures it has; usage did not arrive, and the board has no earlier figures/.test(mixed.w.nodes["error-banner"].textContent), "one held and one never seen are told apart (" + mixed.w.nodes["error-banner"].textContent + ")");
});

// 3. One refresh timer, none behind the gate, none while hidden.
await group("refresh timer", () => {
  const make = () => {
    const p = makeWorld("2026-12-23T18:00:00Z", { refreshTimer: null, autoTimer: null, clockTimer: null, refreshes: 0, autos: 0, setHash() {}, tickClock() {} });
    p.world.refresh = () => { p.world.refreshes++; };
    p.world.resetAuto = () => { p.world.autos++; };
    p.run(cut("refresh-timer")); p.run(cut("boot"));
    p.show = (on) => { p.world.document.hidden = !on; p.w.onDocument.visibilitychange.forEach((fn) => fn()); };
    return p;
  };
  const gated = make();
  gated.world.$("app").hidden = true;
  gated.show(false); gated.show(true);
  check(minutes(gated.w, 60000) === 0 && gated.world.refreshes === 0, "nothing is fetched behind the gate");
  check(minutes(gated.w, 1000) === 1, "the clock comes back behind the gate");
  gated.run("boot()");
  check(minutes(gated.w, 60000) === 1, "unlocking leaves one refresh timer (" + minutes(gated.w, 60000) + ")");
  gated.show(false);
  check(gated.w.timers.size === 0, "hiding the tab leaves none (" + gated.w.timers.size + ")");
  gated.show(true);
  check(minutes(gated.w, 60000) === 1, "showing it again starts one");
  const background = make();
  background.world.document.hidden = true;
  background.run("boot()");
  check(minutes(background.w, 60000) === 0 && background.world.refreshes === 1, "a board opened in a background tab loads once and has no timer yet (" + minutes(background.w, 60000) + ", " + background.world.refreshes + ")");
  background.show(true);
  check(minutes(background.w, 60000) === 1, "a board opened in a background tab has one timer once shown (" + minutes(background.w, 60000) + ")");
  background.show(false);
  check(background.w.timers.size === 0, "and none once hidden");
  // the figures are as old as the time away, so the return itself refreshes
  const before = [background.world.refreshes, background.world.autos], since = () => [background.world.refreshes - before[0], background.world.autos - before[1]].join();
  background.show(true);
  check(since() === "1,1", "coming back refreshes once and starts the auto wheel once (" + since() + ")");
  [...background.w.timers.values()].filter((t) => t.ms === 60000).forEach((t) => t.fn());
  check(since() === "2,1", "and the minute timer is the one that refreshes (" + since() + ")");
});

// 4. The data signature moves at midnight Central, and when a probe reading goes out of date.
await group("data signature", () => {
  const LAST = { usage: { generatedAt: "2026-12-24T03:00:00Z" }, statuses: { Agents: { version: "1", tunnel: { up: true, lastSeen: "2026-12-24T03:00:00Z" } } } };
  const p = makeWorld("2026-12-24T05:58:00Z", { LAST, PROJECTS: [{ id: "Agents" }] });
  p.run(cut("day-key")); p.run(cut("probe-age")); p.run(cut("data-sig"));
  const at = (iso) => { p.w.now = new Date(iso).getTime(); return p.run("dataSig()"); };
  const before = at("2026-12-24T05:58:00Z");
  check(at("2026-12-24T05:59:00Z") === before, "the same data on the same day keeps the card");
  const after = at("2026-12-24T06:01:00Z");
  check(after !== before, "midnight Central rebuilds the card and the strip");
  check(at("2026-12-24T09:01:00Z") !== after, "a probe reading past its limit rebuilds the card");
  // a new collection, and a small file that missed the first load, each have to redraw the card
  let sig = at("2026-12-24T05:58:00Z");
  for (const [name, stamp] of [["usage", "2026-12-24T05:57:00Z"], ["trend", "2026-12-24T03:27:01Z"], ["trend", "2026-12-24T07:27:01Z"], ["backfill", "2026-06-11T20:40:41Z"]]) {
    LAST[name] = { ...LAST[name], generatedAt: stamp };
    const next = p.run("dataSig()");
    check(next !== sig, "a " + name + " file made at " + stamp + " rebuilds the card");
    check(p.run("dataSig()") === next, "and the same one again does not");
    sig = next;
  }
  // A status file can land one refresh after its usage feed, with the feed's stamp unchanged. The
  // signature held six fields of it, so a new completion, gate count or health stayed off the card.
  const status = () => ({ version: "1", completion: { pct: 50 }, itemsLeft: { count: 3 }, stale: false, barRaise: { health: 80, actionsClosed: 4, closedLog: [{ id: "a-01" }] } });
  const withStatus = (change) => { const s = status(); change(s); LAST.statuses = { Agents: s }; return p.run("dataSig()"); };
  const plain = withStatus(() => {});
  check(withStatus(() => {}) === plain, "an equal copy of a status keeps the card");
  for (const [what, change] of [["completion", (s) => { s.completion.pct = 51; }], ["count of gates", (s) => { s.itemsLeft.count = 2; }], ["health", (s) => { s.barRaise.health = 79; }],
    ["closed count", (s) => { s.barRaise.actionsClosed = 5; }], ["stale flag", (s) => { s.stale = true; }], ["milestone", (s) => { s.milestone = { name: "one" }; }], ["paused block", (s) => { s.paused = { since: "2026-09-22" }; }]])
    check(withStatus(change) !== plain, "a new " + what + " alone rebuilds the card");
  check(withStatus((s) => { s.barRaise.closedLog.push({ id: "a-02" }); }) === plain, "the log of closed findings, read only by its dialog, does not");
});

// A new signature draws the card, the strip and the radar again, and the same one leaves them.
await group("redraw on new data", () => {
  const drawn = { renderRadar: 0, renderSpotlight: 0, renderStrip: 0 };
  const p = makeWorld("2026-12-24T05:58:00Z", { LAST: { usage: { projects: { Gnosis: {} } }, statuses: {} }, DATA_SIG: null, dataSig: () => p.world.sig, sig: "one" });
  for (const name of ["buildFilters", "renderTotals", "renderBand", "renderTicker", "renderCore", "renderLensGrid"]) p.world[name] = () => {};
  for (const name of Object.keys(drawn)) p.world[name] = () => { drawn[name]++; };
  // the card's stage is not in the page until the first card is drawn
  const find = p.world.$;
  p.world.$ = (id) => (id === "spot-stage" && !drawn.renderSpotlight ? null : find(id));
  p.run(cut("focus-keep")); p.run(fnText("renderAll"));
  const counts = () => { p.run("renderAll()"); return Object.values(drawn).join(); };
  let now = counts();
  check(now === "1,1,1", "the first load draws the radar, the card, and the strip (" + now + ")");
  now = counts();
  check(now === "1,1,1", "the same data draws none of them again (" + now + ")");
  p.world.sig = "two"; now = counts();
  check(now === "2,2,2", "new data draws all three again (" + now + ")");
  now = counts();
  check(now === "2,2,2", "once (" + now + ")");
  // Each of these boxes is emptied before it is filled, which drops a keyboard user to the page body.
  // As on the page, drawing the card fills the dots too.
  const fill = (id) => { const box = find(id); box.innerHTML = ""; for (let i = 0; i < 3; i++) box.appendChild(new Node("button")); };
  p.world.renderSpotlight = () => { fill("spotlight"); fill("wheel-dots"); };
  p.world.renderStrip = () => fill("strip");
  const redraw = () => { p.world.sig += "+"; p.run("renderAll()"); };
  redraw();
  for (const [id, what] of [["spotlight", "the card"], ["wheel-dots", "the wheel's dots"], ["strip", "the strip"]]) {
    const was = find(id).kids[1];
    was.focus(); redraw();
    check(find(id).kids[1] !== was && Node.focused === find(id).kids[1], "new data keeps focus on the same stop in " + what);
  }
  const outside = find("refresh-btn");
  outside.focus(); redraw();
  check(Node.focused === outside, "and leaves focus that stands outside all three where it is");
});

// 5. The week is seven calendar days, a streak breaks on a gap, and the titles go where they belong.
const feed = (rows) => rows.map(([d, costUSD]) => ({ d, costUSD, input: 100 }));
const enrichWorld = (extra) => {
  const p = makeWorld("2026-12-23T18:00:00Z", extra);
  p.run(cut("enrich"));
  return p;
};
await group("weeks and streaks", () => {
  const p = enrichWorld({ window: { __YAE_RETIRED__: ["Scheduler"] } });
  p.world.d = {
    dailyCurvesWithheld: ["Guardian"],
    projects: {
      // seven rows over five weeks: by rows this read as a rise, by days it is a fall
      Spread: { daily: feed([["2026-11-20", 1], ["2026-11-27", 1], ["2026-12-04", 1], ["2026-12-11", 1], ["2026-12-12", 9], ["2026-12-13", 9], ["2026-12-21", 6]]) },
      Steady: { daily: feed([["2026-12-10", 1], ["2026-12-16", 1], ["2026-12-17", 2], ["2026-12-18", 1], ["2026-12-20", 1]]) },
      Scheduler: { daily: feed([["2026-12-22", 50]]) },
      Guardian: { daily: [], allTime: { input: 5 } },
    },
  };
  const M = p.run("compute(d)");
  check(M.per.Spread.last7 === 6 && Math.abs(M.per.Spread.wow - (6 - 19) / 19 * 100) < 1e-9, "a week is seven calendar days (" + M.per.Spread.last7 + ", " + M.per.Spread.wow + ")");
  check(M.per.Steady.wow === 100, "the day seven back belongs to the week before (" + M.per.Steady.wow + ")");
  check(M.mover.id === "Steady", "a retired project is not the mover (" + M.mover.id + ")");
  check(M.quiet.id === "Steady", "a withheld project is not the quietest (" + M.quiet.id + ")");
  check(M.per.Steady.best === 3 && M.per.Steady.active === 5, "a streak breaks on a missing day (" + M.per.Steady.best + " of " + M.per.Steady.active + ")");
  check(M.per.Spread.best === 3, "a streak does not run across weeks (" + M.per.Spread.best + ")");
});
await group("titles", () => {
  const tile = () => new Node("div");
  const tiles = Array.from({ length: 8 }, tile);
  const node = (text, title, id) => { const n = new Node("span", text); n.title = title; if (id) n.setAttribute("data-id", id); return n; };
  const gnosis = node("Gnosis 5M", "Gnosis share of the published day", "Gnosis");
  const held = node("Guardian private", "Guardian: daily figures are withheld", "Guardian");
  const note = node("Gnosis, Lexi retired", "who is not on the wheel");
  const strip = node("Gnosis 5M", "Gnosis \u00b7 55% complete \u00b7 click to spotlight", "Gnosis"); strip.className = "panel mini";
  const rows = [gnosis, held, note, strip];
  // the note carries no id, so a selector that asks for one cannot reach it
  const p = enrichWorld({ document: { createElement: (tag) => new Node(tag), querySelectorAll: (q) => (/totals/.test(q) ? tiles : rows.filter((n) => !/data-id/.test(q) || n.getAttribute("data-id"))) } });
  p.world.d = { generatedAt: "2026-12-23T17:00:00Z", dailyCurvesWithheld: ["Guardian"], projects: { Gnosis: { daily: feed([["2026-12-22", 1]]) }, Guardian: { allTime: { input: 5 } } } };
  p.run("enrich(d)"); p.run("enrich(d)");
  check(/^Gnosis share of the published day  \|  cache-hit /.test(gnosis.title) && gnosis.title.split("cache-hit").length === 2, "a legend entry keeps its own words and gets its figures after them, once (" + gnosis.title + ")");
  check(/^Gnosis: cache-hit/.test(strip.title) && strip.title.split("cache-hit").length === 2, "a strip card's title gives way to its figures (" + strip.title + ")");
  check(held.title === "Guardian: daily figures are withheld", "a withheld row keeps its notice (" + held.title + ")");
  check(note.title === "who is not on the wheel", "the roster note keeps its title (" + note.title + ")");
  const legendAt = html.indexOf("function coreLegend("), stripAt = html.indexOf("function miniFor(");
  check(/"data-id": p\.id/.test(html.slice(legendAt, legendAt + 1800)), "the legend writes each project's id on its row");
  check(/className: "panel mini"/.test(fnText("renderStrip")) && !/mini/.test(fnText("coreLegend")), "the class that tells a strip card from a legend entry is on the strip alone");
  check(/"data-id": id/.test(html.slice(stripAt, stripAt + 1200)), "the strip writes each project's id on its card");

  // A feed made before yesterday is short of whole days. They counted as days of no use, so every
  // project read as falling against its week before.
  const wk = () => { rows.slice(0, 1).concat(strip).forEach((n) => { n.title = ""; }); p.run("enrich(d)"); return [tiles[5].title, gnosis.title, strip.title]; };
  p.world.d.generatedAt = "2026-12-22T17:00:00Z";
  check(/^biggest mover wk\/wk: Gnosis \+100\.0%  \|  quietest: Gnosis$/.test(wk()[0]) && wk().slice(1).every((t) => /over 30 days, wk\/wk \+100\.0%, active 1d/.test(t)), "a feed made yesterday sets the week against the one before (" + wk().join("; ") + ")");
  p.world.d.generatedAt = "2026-12-21T17:00:00Z";
  check(wk().every((t) => !/wk\/wk|quietest|NaN/.test(t)) && wk().slice(1).every((t) => /over 30 days, active 1d/.test(t)), "one made two midnights back does not, and the line an earlier run added goes (" + wk().join("; ") + ")");
  p.world.d.generatedAt = "2026-12-23T17:00:00Z"; p.run("enrich(d)");

  // the all-time tiles, from all projects to one and back through the enrichment
  Object.assign(p.world, { TOT: tiles.map((t) => { const n = new Node("div"); t.appendChild(n); return { n }; }), LAST: { backfill: { horizon: "2026-04-28" } }, scopeTag: "", TIPS: { allTime: "every token", allTimeCost: "every dollar" },
    setCell() {}, fmtTok: String, fmtUSD: String, backfillFor: (f) => (f === "ALL" ? { estTokens: 1, estCostUSD: 1 } : null), frozenTag: () => "", frozenNote: () => "", noUsage: () => false });
  p.run(fnText("estimateWords"));
  let picked = "";
  const show = (filter, tok) => { p.world.FILTER = filter; p.world.tAll = { tok, cost: tok }; p.run("(function () {" + cut("all-time-title") + "})()"); picked = tiles[3].title; p.run("enrich(d)"); };
  show("ALL", 127);
  check(/^measured 127 .*cache-hit/.test(tiles[3].title), "all projects shows its measured figure and the added line (" + tiles[3].title + ")");
  show("Gnosis", 51);
  check(/^every token.*cache-hit/.test(picked) && picked === tiles[3].title, "the added line stays through a pick, once (" + picked + ")");
  check(/^every token.*cache-hit/.test(tiles[3].title) && !/127/.test(tiles[3].title), "the tokens title follows the view (" + tiles[3].title + ")");
  check(/^every dollar/.test(tiles[4].title) && !/127/.test(tiles[4].title), "the cost title follows the view (" + tiles[4].title + ")");
});

// 6. Two different burn rates print as two different texts.
await group("burn rate", () => {
  const p = makeWorld("2026-12-23T18:00:00Z");
  p.run(cut("burn-rate"));
  const at = (perThousand) => p.run("fmtBurn(burnRate({ tok: 2000000, cost: " + perThousand * 2000 + " }))");
  check(at(0.00089) === "$0.89" && at(0.00141) === "$1.41", "$0.00089 and $0.00141 a thousand print apart (" + at(0.00089) + ", " + at(0.00141) + ")");
  check(p.run("burnRate({ tok: 0, cost: 0 })") === null, "a day with no tokens has no rate");
  check(!/"\/1k/.test(html), "no tile still prints the old unit");
});

// 7. Closures since the rollup, read against its Central day.
await group("rollup counts", () => {
  const count = (log) => {
    const p = makeWorld("2026-12-23T18:00:00Z", { LAST: { statuses: { Gnosis: { barRaise: { actionsOpen: 2, closedLog: log } } } }, projByLoose: (id) => ({ id }) });
    p.run(cut("day-key")); p.run(cut("rollup-counts"));
    p.world.c = { generatedAt: "2026-12-21T00:35:25Z", projects: ["Gnosis"] };
    return p.run("liveRollupCounts(c)").closed;
  };
  check(count([{ date: "2026-12-21", id: "a" }]) === 1, "a row dated the day after the rollup counts");
  check(count([{ date: "2026-12-20", id: "a" }]) === 0, "a row dated the rollup's own day does not");
  check(count([{ closed: "2026-12-22", id: "a" }]) === 1, "a row keyed closed counts");
  check(count([{ at: "2026-12-21", ids: ["a", "b"] }]) === 2, "a batch counts each finding");
  check(count([{ at: "2026-12-20T19:00:00-06:00", id: "a" }]) === 1, "a row with a time is compared as a moment");
  check(count([{ at: "2026-12-20T18:00:00-06:00", id: "a" }]) === 0, "and one before the rollup does not count");
  check(count([{ closed: true, id: "a" }, { id: "b" }]) === 0, "a row with no date does not count");
});

// 8. The ticker's ages move and its track stays where it is.
await group("ticker", () => {
  const p = makeWorld("2026-12-23T18:00:00Z", { PROJECTS: [{ id: "Rising", tag: "Rising" }] });
  p.run(cut("day-key")); p.run(fnText("verText")); p.run(cut("ticker"));
  p.world.s = { Rising: { version: "1.2", lastReleaseAt: "2026-12-23T16:00:00Z", lastReleaseMessage: "a fix" } };
  p.run("renderTicker(s)");
  const track = p.w.nodes["ticker-track"], kids = [...track.kids];
  check(track.textContent.startsWith("Rising v1.2 a fix (2h ago)///"), "the ticker's text is as it was (" + track.textContent + ")");
  p.w.now += 86400000;
  p.run("renderTicker(s)");
  check((track.textContent.match(/\(1d ago\)/g) || []).length === 2, "both copies of the age move on (" + track.textContent + ")");
  check(track.kids.length === kids.length && track.kids.every((n, i) => n === kids[i]), "the track keeps its nodes, so the scroll does not restart");
  // a message over 110 characters ends on a whole word and three dots
  const shown = (msg) => { p.world.s = { Rising: { version: "1.2", lastReleaseAt: "2026-12-23T16:00:00Z", lastReleaseMessage: msg } }; p.run("TICKER_SIG = null; renderTicker(s)"); return /^Rising v1\.2 (.*?) \(/.exec(track.textContent)[1]; };
  const words = "abcdefghi ".repeat(12), cutAt = (n) => words.slice(0, n) + "z".repeat(140 - n);
  check(shown(cutAt(100)) === words.slice(0, 99) + "...", "a long message drops the word it would have been cut in (" + shown(cutAt(100)) + ")");
  const fits = "a".repeat(99) + " " + "b".repeat(7);
  check(shown(fits + " and more words") === fits + "...", "a word that ends at the limit is kept");
  check(shown("x".repeat(140)) === "x".repeat(107) + "...", "one long word is still held to 110 characters");
  const exact = words.slice(0, 100) + "y".repeat(10);
  check(exact.length === 110 && shown(exact) === exact, "a message of 110 characters prints whole");
});

// 9. The strip keeps registry order where it is a grid.
await group("strip order", () => {
  const CYCLE = ["ALL", "Agents", "Gnosis"];
  const p = makeWorld("2026-12-23T18:00:00Z", { CYCLE, FILTER: "Gnosis", STRIP: {}, centred: [], getComputedStyle: () => ({ display: "grid" }), LAST: {}, updates: 0, window: { matchMedia: () => ({ addEventListener: (ev, fn) => { p.world.turned = fn; } }) } });
  p.world.updateStrip = () => { p.world.updates++; };
  p.world.setMiniCenter = (id, on) => { if (on) p.world.centred.push(id); };
  p.run(cut("strip-order"));
  const box = p.world.$("strip");
  CYCLE.forEach((id) => { p.world.STRIP[id] = { node: new Node("div", id) }; });
  ["Gnosis", "ALL", "Agents"].forEach((id) => box.appendChild(p.world.STRIP[id].node));
  check(p.run("stripIsGrid()") === true, "a grid strip reads as one");
  p.run("updateStripGrid($('strip'))");
  check(box.textContent === "ALLAgentsGnosis", "a strip left turned by the wide layout goes back to registry order (" + box.textContent + ")");
  p.world.turned();
  check(p.world.updates === 1, "crossing the width between the two layouts puts the strip in order");
  let moves = 0;
  const append = box.appendChild.bind(box);
  box.appendChild = (n) => { moves++; return append(n); };
  p.run("updateStripGrid($('strip'))");
  check(moves === 0 && p.world.centred.join() === "Gnosis,Gnosis", "a selection moves no card and marks the chosen one");
});

// 10. Which declaration wins at a width, for one class, by weight and then by place. Only plain
//     rules and max-width rules are read, which is all these two layouts use.
const css = html.slice(html.indexOf("<style"), html.indexOf("</style>")).replace(/^<style[^>]*>/, "").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [];
const readRules = (text, media) => {
  for (let i = 0; i < text.length;) {
    const open = text.indexOf("{", i);
    if (open < 0) return;
    let depth = 1, j = open + 1;
    for (; depth && j < text.length; j++) { if (text[j] === "{") depth++; else if (text[j] === "}") depth--; }
    const head = text.slice(i, open).trim(), body = text.slice(open + 1, j - 1);
    if (head.startsWith("@media")) readRules(body, head); else if (!head.startsWith("@")) rules.push({ head, body, media });
    i = j;
  }
};
readRules(css, "");
const winner = (selectors, prop, width, touch) => {
  let best = { weight: -1, value: null };
  for (const r of rules) {
    if (r.media && !(touch && r.media === "@media (pointer: coarse)")) { const m = /^@media \(max-width: (\d+)px\)$/.exec(r.media); if (!m || width > Number(m[1])) continue; }
    for (const s of r.head.split(",").map((x) => x.trim())) {
      if (!selectors.includes(s)) continue;
      const weight = (s.match(/\./g) || []).length;
      for (const d of r.body.split(";")) {
        const at = d.indexOf(":");
        if (at > 0 && d.slice(0, at).trim() === prop && weight >= best.weight) best = { weight, value: d.slice(at + 1).trim() };
      }
    }
  }
  return best.value;
};
await group("narrow layouts", () => {
  const ghost = [".ghost", ".wheel .ghost", ".ghost.gprev", ".ghost.gnext"];
  check(winner(ghost, "display", 1501) === "flex", "the previous and next cards show above 1500 pixels");
  for (const px of [1500, 1024, 360]) check(winner(ghost, "display", px) === "none", "they are hidden at " + px + " pixels (" + winner(ghost, "display", px) + ")");
  check(winner([".strip"], "display", 1001) === "flex", "the strip slides above 1000 pixels");
  for (const [px, columns] of [[1000, "repeat(3, 1fr)"], [768, "repeat(3, 1fr)"], [680, "repeat(2, 1fr)"], [360, "1fr"]]) {
    check(winner([".strip"], "display", px) === "grid", "the strip is a grid at " + px + " pixels (" + winner([".strip"], "display", px) + ")");
    check(winner([".strip"], "grid-template-columns", px) === columns, "with its columns at " + px + " pixels (" + winner([".strip"], "grid-template-columns", px) + ")");
    check(winner([".strip"], "overflow", px) === "visible" && winner([".strip"], "mask-image", px) === "none" && winner([".strip"], "-webkit-mask-image", px) === "none", "and nothing cut off or faded at " + px + " pixels");
  }
});

await group("the chart's tip on a phone", () => {
  // it is as wide as its longest line, about 780 pixels, and was centred on the finger in a card that clips
  const tip = (prop, px) => winner([".flow .tip"], prop, px);
  for (const px of [980, 360]) check(tip("white-space", px) === "normal" && tip("max-width", px) === "100%" && tip("left", px) === "0 !important" && tip("transform", px) === "none", "the tip wraps inside the chart at " + px + " pixels (" + ["white-space", "max-width", "left", "transform"].map((k) => tip(k, px)).join(", ") + ")");
  for (const px of [1920, 981]) check(tip("white-space", px) === "normal" && tip("width", px) === "max-content" && tip("max-width", px) === "100%" && tip("left", px) === null && tip("transform", px) === "translate(-50%, 0)", "at " + px + " pixels it is centred on the pointer and never wider than the chart (" + ["white-space", "width", "max-width", "left", "transform"].map((k) => tip(k, px)).join(", ") + ")");
});
await group("the dialog's head on a phone", () => {
  const head = (prop, px) => winner([".glass-head"], prop, px);
  for (const px of [980, 360]) {
    check(head("position", px) === "sticky" && head("top", px) === "0" && head("background", px) === "var(--ink-2)", "the close button stays in reach at " + px + " pixels (" + head("position", px) + ")");
    check(/^0 /.test(winner([".glass"], "padding", px)), "with no strip of the list showing above it (" + winner([".glass"], "padding", px) + ")");
  }
  check(head("position", 1920) === null && winner([".glass"], "padding", 1920) === "24px 30px 28px", "a wide screen's dialog is as it was");
});
await group("room for a finger", () => {
  const px = (v) => parseFloat(v), row = (touch) => winner([".band-act"], "padding", 360, touch);
  check(px(winner([".ptab"], "line-height", 360, true)) >= 30 && px(winner([".ptabs"], "gap", 360, true)) >= 8, "the radar and lenses tabs are 30 pixels tall and 8 apart (" + winner([".ptab"], "line-height", 360, true) + ")");
  check(px(winner([".panel .ptitle"], "margin-bottom", 360, true)) >= 8 && winner(["#panel-radar .ptitle"], "display", 360, true) === "flow-root", "and stand clear of the panel under them, which opens a dialog");
  check(px(row(true)) >= 10, "a row of the first actions has 10 pixels above and below its line (" + row(true) + ")");
  // the wheel dots, the card's two link arrows, and its chips
  const dots = winner([".wdots"], "gap", 360, true), reach = (sel) => winner([sel], "inset", 360, true).split(" ").map(px), dot = px(winner([".wdots button"], "width", 360, true)), grown = px(/scale\(([\d.]+)\)/.exec(winner([".wdots button.on"], "transform", 360, true))[1]);
  const area = (sel, scale) => reach(sel).map((v) => (dot - 2 - 2 * v) * scale); // from inside the dot's one pixel border: tall, wide
  for (const [name, [tall, wide]] of [["a dot", area(".wdots button::after", 1)], ["the chosen dot", area(".wdots button.on::after", grown)]])
    check(tall >= 43.9 && wide >= 25.9 && wide <= dot + px(dots) + 0.01, name + " answers a finger 44 pixels tall and as wide as the gap allows with no overlap (" + tall + " by " + wide + ")");
  check(winner([".wdots button"], "position", 360, true) === "relative" && winner([".wdots button::after"], "position", 360, true) === "absolute" && winner([".wdots button::after"], "content", 360, true) === '""', "and that area is the dot's own");
  check(px(winner([".wdots"], "padding", 360, true)) >= 15, "with room above and below the row for it");
  check(winner([".wdots"], "gap", 1300, true) === "12px", "on a wide touch screen too");
  const arrow = (prop) => winner([".spot-head .name .repo"], prop, 360, true);
  check(arrow("display") === "inline-block" && arrow("padding") === "12px 14px" && arrow("margin") === "-12px 0", "a link arrow is about 44 by 36 pixels and moves no line of text (" + arrow("padding") + ")");
  const chip = (prop, touch) => winner([".chip", ".chips .chip"], prop, 360, touch);
  check(chip("padding", true) === "9px 12px" && chip("padding") === "3px 10px", "a chip on the card is taller for a finger alone (" + chip("padding", true) + ")");
  check(winner([".chips"], "max-height", 1300, true) === "none", "and no height cap cuts off a second line of them");
  check(winner([".wdots button::after"], "content", 360) === null && winner([".spot-head .name .repo"], "padding", 360) === null && winner([".wdots"], "padding", 360) === "1px 0 3px", "a mouse sees the dots and arrows as they were");
  check(row() === "1px 0" && winner([".ptab"], "line-height", 1920) === "15px", "a mouse keeps the short ones the one-screen board needs");
});

// 11. Every control answers the keyboard.
const boardWorld = (extra) => {
  const p = makeWorld("2026-12-23T18:00:00Z", extra);
  p.run(fnText("activatable")); p.run(cut("focus-keep"));
  return p;
};
await group("keyboard controls", () => {
  for (const [site, what] of [["activatable(t, d.go || openStats)", "the totals tiles"], ["activatable(n, go)", "the band numbers"], ["activatable(c, function (e) { e.stopPropagation(); openLists(tab, scopeId); })", "the list chips"], ['activatable($("ticker"), openReleases)', "the release ticker"]])
    check(html.includes(site), what + " take the keyboard");
  const opened = [];
  const p = boardWorld({ openLists: (tab, scope) => opened.push(tab + " " + scope), openStats: () => opened.push("stats") });
  p.world.chips = p.world.$("chips");
  p.run(cut("bucket-chip") + "; bucketChip(chips, 'found', null, '3 open', 'findings', 'found', 'Gnosis')");
  const chip = p.world.chips.kids[0];
  check(chip.getAttribute("tabindex") === "0" && chip.getAttribute("role") === "button", "a list chip is a tab stop with a button role");
  const e = chip.press("Enter");
  check(opened.join() === "found Gnosis" && e.stopped, "Enter on a chip opens its list and goes no further (" + opened.join() + ")");
  // the tile's own line, run on a tile
  p.world.t = new Node("div"); p.world.d = {};
  p.run("activatable(t, d.go || openStats)");
  p.world.t.press("Enter"); p.world.t.press(" "); p.world.t.press("a");
  check(opened.join() === "found Gnosis,stats,stats", "Enter and the space bar on a tile open the stats, and no other key does (" + opened.join() + ")");
});

// 12. The band keeps its nodes, and focus, while its words stay the same.
await group("focus in the band", () => {
  const constellation = { portfolioHealth: 90, portfolioVerdict: "healthy", summary: "words", topActions: [{ project: "Gnosis", severity: "HIGH", label: "first" }, { project: "Rising", severity: "MED", label: "second" }] };
  let closed = 5;
  const p = boardWorld({
    PROJECTS: [], LAST: { constellation, statuses: null }, FILTER: "ALL", CYCLE: ["ALL", "Gnosis", "Rising"], TIPS: {}, metaFor: (id) => ({ tag: id }), projByLoose: (id) => ({ id, tag: id }),
    closedFor: () => closed, oldestOpenFor: () => 9, auditFor: () => null, staleFor: () => 0, verdictColor: () => "#fff", liveRollupCounts: () => null, fmtAgo: () => "1h ago",
    jumpTo() {}, openLists() {}, openStats() {}, openSummary() {},
  });
  p.run(fnText("missingCards")); p.run(fnText("uncounted")); p.run(cut("band")); p.run(cut("band-rows"));
  p.run("renderBand()");
  const age = p.w.nodes["band-age"], score = p.w.nodes["band-health"];
  check(age.textContent === "" && score.textContent === "90/100" && p.w.nodes["band-verdict-word"].textContent === "healthy", "a rollup with no date has no age beside its score (" + age.textContent + ")");
  Object.assign(constellation, { generatedAt: "2026-12-21T00:35:25Z", projects: ["Gnosis", "Rising"] });
  p.world.TIPS = TIP_LIST; p.run("renderBand()");
  check(age.textContent === "scored 1h ago" && score.textContent === "90/100", "the age of the score is on screen, in a node of its own (" + age.textContent + "; " + score.textContent + ")");
  check(score.title === "weighted portfolio score from the latest weekly rollup, over the 2 projects it scored, 1h ago" && age.title === score.title, "and the score's title names it, its projects, and its age (" + score.title + ")");
  check(/<div class="band-h" id="band-health"><\/div><div class="band-age" id="band-age"><\/div>/.test(html), "the two stand side by side");
  const acts = p.w.nodes["band-actions"], nums = p.w.nodes["band-nums"], risk = p.w.nodes["band-risk"];
  const rows = [...acts.kids], numbers = [...nums.kids], more = risk.kids[0];
  check(rows.length === 2 && numbers.length === 2 && more, "the band draws its rows, its numbers, and its rollup link (" + rows.length + ", " + numbers.length + ")");
  check(numbers[0].getAttribute("tabindex") === "0", "a band number is a tab stop");
  rows[1].focus();
  p.run("renderBand()");
  check(acts.kids.every((n, i) => n === rows[i]) && nums.kids.every((n, i) => n === numbers[i]) && risk.kids[0] === more, "the same answer keeps the same nodes");
  check(Node.focused === rows[1], "and leaves focus on its row");
  constellation.topActions[0].label = "changed";
  p.run("renderBand()");
  check(acts.kids[0] !== rows[0] && /changed/.test(acts.textContent), "a changed action draws the rows again");
  check(Node.focused === acts.kids[1] && acts.kids[1] !== rows[1], "and focus goes to the row at the same place");
  constellation.topActions.pop();
  p.run("renderBand()");
  check(Node.focused === acts.kids[0], "a row that is gone hands focus to the last one left");
  numbers[0].focus(); closed = 6;
  p.run("renderBand()");
  check(Node.focused === nums.kids[0] && nums.kids[0] !== numbers[0], "a changed number keeps focus too");
  // The rollup is a file of its own. While it had not come, the live counts were hidden with it.
  const box = p.w.nodes.band, sub = p.w.nodes["band-sub"], first = p.w.nodes["band-first"], text = (id) => p.w.nodes[id].textContent;
  Object.assign(constellation, { summary: "words", atRiskProjects: ["Rising"] }); p.run("renderBand()");
  const live = nums.textContent, arrived = [score.style.color, text("band-verdict-word"), risk.textContent].join();
  p.world.LAST.constellation = null; closed = 7; p.run("renderBand()");
  check(box.style.display === "" && nums.textContent === live.replace("6", "7") && /7closed/.test(nums.textContent), "with no rollup the band stays, and its live counts go on (" + box.style.display + "; " + nums.textContent + ")");
  check(sub.textContent === "the weekly rollup did not load. The next refresh asks for it again." && sub.style.whiteSpace === "normal", "it says what did not load, on as many lines as that takes (" + sub.textContent + ")");
  check(score.textContent === "--" && !score.style.color && !score.style.textShadow, "the score is two hyphens in no colour (" + score.textContent + ", " + score.style.color + ")");
  check([text("band-age"), text("band-verdict-word"), acts.textContent, risk.textContent].join("") === "" && first.style.display === "none", "the age, the verdict, the actions, their heading, and the chips are gone");
  check(["band-health", "band-age", "band-verdict-word", "band-sub"].every((id) => !p.w.nodes[id].title), "and so are the titles of the last rollup");
  p.world.LAST.constellation = {}; p.run("renderBand()");
  check(box.style.display === "none", "a rollup that came with nothing in it still hides the band");
  p.world.LAST.constellation = constellation; p.run("renderBand()");
  check(box.style.display === "" && score.textContent === "90/100" && !/did not load/.test(sub.textContent) && sub.style.whiteSpace === "" && first.style.display === "" && acts.kids.length === 1, "a rollup that comes late takes the place of the sentence (" + sub.textContent + ")");
  check([score.style.color, text("band-verdict-word"), risk.textContent].join() === arrived, "with its colour, its verdict, and its chips");
  check(/<div class="band-title" id="band-first">do these first<\/div>/.test(html), "the heading is the one the band hides");
});

// The line's own title said it had counted every project the rollup scored while a card was missing.
await group("the band's counts short of a card", () => {
  const card = (actionsOpen) => ({ barRaise: { actionsOpen, closedLog: [] } });
  const cards = { Everything: card(2), Gnosis: card(1), Apothecary: card(9), Rising: card(4) };
  const p = boardWorld({ LAST: { statuses: cards, constellation: { portfolioHealth: 90, generatedAt: "2026-12-21T00:35:25Z", projects: Object.keys(cards), totalOpenActions: 20, totalClosedSinceLastConstellation: 3 } },
    TIPS: TIP_LIST, projByLoose: (id) => ({ id, tag: id }), verdictColor: () => "#fff", bandNums() {}, jumpTo() {}, openSummary() {}, metaFor: (id) => ({ tag: id }) });
  p.run(cut("day-key")); p.run(cut("rollup-counts")); p.run(cut("band-rows"));
  const line = () => { p.run("renderBand()"); const n = p.w.nodes["band-sub"]; return n.textContent + " | " + n.title; };
  check(/^16 open \/ 0 closed \| 16 review actions open right now across the 4 projects the rollup scored, and 0 closed since it ran, both counted live from the status files\. The rollup itself said 20 open/.test(line()), "with every card in, the line counts all four (" + line() + ")");
  p.world.LAST.statuses = { Everything: cards.Everything, Gnosis: cards.Gnosis, Apothecary: cards.Apothecary };
  check(/^12 open .* across 3 of the 4 projects the rollup scored, .* from the status files; not counting Rising\. The rollup itself/.test(line()), "with one missing it says how many and names it (" + line() + ")");
  p.world.projByLoose = () => ({ id: "ALL", tag: "All" });
  check(/; not counting Rising\. /.test(line()), "a scored project this page does not know goes by the rollup's name for it (" + line() + ")");
});

// 13. The refresh button is busy and never disabled, and only a press is answered aloud.
await group("a pressed refresh", async () => {
  check(!/\.disabled\s*=/.test(cut("refresh")), "a refresh never sets disabled, which drops focus");
  const answers = { usage: { projects: {} }, statuses: { Gnosis: {} }, constellation: {}, backfill: {}, queue: {}, "health-trend": {} };
  const p = refreshWorld(answers), said = () => p.world.$("said").textContent, btn = p.world.$("refresh-btn"), banner = p.world.$("error-banner");
  btn.focus();
  const wiring = /^ *\$\("refresh-btn"\)\.addEventListener\("click", .*$/m.exec(html);
  check(!!wiring, "the page wires its refresh button");
  if (wiring) p.run(wiring[0]);
  const first = p.run("refresh()");
  check(btn.getAttribute("aria-disabled") === "true" && btn.textContent === "syncing...", "the button says it is busy");
  check(Node.focused === btn, "and keeps focus");
  await first; await settle();
  check(said() === "" && p.world.renders === 1, "a timer refresh says nothing (" + said() + ")");
  btn.press(); btn.press();
  await settle();
  check(p.world.renders === 2, "a second press while one runs starts no other (" + p.world.renders + ")");
  check(/^refreshed /.test(said()), "a press says when it is done (" + said() + ")");
  // a timer refresh that is running does not hold the next one back, so a request that hangs cannot stop the board
  p.world.$("said").textContent = "";
  p.run("refresh()"); p.run("refresh()"); await settle();
  check(p.world.renders === 4 && said() === "", "the timer always starts its own (" + p.world.renders + ")");
  p.run("refresh()"); btn.press(); await settle();
  check(p.world.renders === 5 && /^refreshed /.test(said()), "a press during a timer refresh is answered by it");
  const kept = answers.usage; answers.usage = null;
  await p.run("refresh()"); await settle();
  const alert = banner.kids[0], retry = banner.kids[1];
  await p.run("refresh()"); await settle();
  check(alert && banner.kids[0] === alert, "an outage that goes on writes the banner once");
  retry.focus(); retry.press(); await settle();
  check(Node.focused === retry && said() === "refresh failed again", "a retry that fails keeps its focus and says so (" + said() + ")");
  const files = answers.statuses; answers.statuses = null;
  retry.press(); await settle();
  check(banner.kids[1] !== retry && Node.focused === banner.kids[1], "a retry that fails another way draws the banner again and keeps focus on its button");
  answers.usage = kept; answers.statuses = files;
  banner.kids[1].press(); await settle();
  check(banner.style.display === "none" && Node.focused === btn, "a retry that works hands focus to the refresh button");
});

// 14. What a screen reader is told.
await group("spoken state", () => {
  for (const id of ["gate-err", "error-banner"]) check(new RegExp('<div[^>]*id="' + id + '"[^>]*role="alert"').test(html), id + " is an alert");
  check((html.match(/role="status"/g) || []).length === 1, "the page has one status line");
  for (const id of ["filters", "wheel-dots"]) check(new RegExp('id="' + id + '" role="group" aria-label=').test(html), id + " is a named group");
  const p = boardWorld({ VIEW: "cost", FPILLS: { flow: new Node("button"), cost: new Node("button") }, DOTS: [new Node("button"), new Node("button")], SEL: 1, CYCLE: ["ALL", "Gnosis"], metaFor: (id) => ({ hue: "#fff", displayName: id }), localStorage: { setItem() {} } });
  p.run(fnText("updateFilterPills") + "; updateFilterPills()");
  check(p.world.FPILLS.cost.getAttribute("aria-pressed") === "true" && p.world.FPILLS.flow.getAttribute("aria-pressed") === "false", "the chosen wave is pressed and the others are not");
  p.run(cut("dots") + "; updateDots()");
  check(p.world.DOTS[1].getAttribute("aria-current") === "true" && p.world.DOTS[0].getAttribute("aria-current") === null, "the dot of the card on show is current");
  p.run("SEL = 0; updateDots()");
  check(p.world.DOTS[0].getAttribute("aria-current") === "true" && p.world.DOTS[1].getAttribute("aria-current") === null, "and it moves with the wheel");
  const tabs = ["radar", "lens"].map((v) => { const n = new Node("button"); n.setAttribute("data-v", v); return n; });
  p.world.document.querySelectorAll = () => tabs;
  p.run("var SIDE2;" + cut("side2") + "; setSide2('lens')");
  check(tabs.map((n) => n.getAttribute("aria-pressed")).join() === "false,true", "the radar and lenses buttons say which is on");
  Object.assign(p.world, { LAST: { statuses: {} }, FILTER: "ALL", PROJECTS: [], renderQueueTab() {}, buildListRow() {}, openOverlay: (t, node) => { p.world.shown = node; } });
  p.run(fnText("missingCards") + fnText("cardGap") + fnText("goneKey") + fnText("openLists") + "; openLists('found')");
  const lists = p.world.shown.querySelectorAll(".list-tab");
  check(lists.map((n) => n.getAttribute("aria-pressed")).join() === "false,true,false", "the list tabs say which is on");
  lists[2].press();
  check(lists.map((n) => n.getAttribute("aria-pressed")).join() === "false,false,true", "and follow a press");
});

// 15. A wheel move keeps focus, and says where it landed when the user made it.
await group("wheel moves", async () => {
  const later = [];
  const p = boardWorld({ LAST: {}, SEL: 0, DIR: 1, FILTER: "ALL", CYCLE: ["ALL", "Agents", "Gnosis"], REDUCED: false, spinning: false, metaFor: (id) => ({ displayName: id }),
    setHash() {}, resetAuto() {}, updateSelectionChrome() {}, renderSpotlight() {}, setTimeout: (fn) => later.push(fn) });
  p.world.buildInner = () => { const card = new Node("div"); card.className = "spot-inner"; const name = new Node("h2"); name.className = "name"; card.appendChild(name); card.appendChild(new Node("button")); return card; };
  p.run(cut("wheel-move"));
  // the card on a board in one column, under a stuck header of 100 pixels in a window of 800
  const header = { offsetHeight: 100 }, layout = { position: "sticky" }, spot = p.world.$("spotlight"), shown = [];
  p.world.document.querySelector = (q) => (q === "header.page" ? header : null);
  p.world.getComputedStyle = (n) => (n === header ? layout : {});
  p.world.window.innerHeight = 800;
  spot.scrollIntoView = (how) => shown.push(how.block);
  const cardAt = (top, bottom) => { spot.getBoundingClientRect = () => ({ top, bottom }); }, scrolls = (code) => { shown.length = 0; p.run(code); settled(); return shown.join(); };
  cardAt(200, 700);
  const stage = p.world.$("spot-stage"), dot = p.world.$("dot"), said = () => p.world.$("said").textContent;
  stage.querySelector = (q) => (/leaving/.test(q) ? stage.kids.find((k) => !k.classList.contains("leaving")) : null) || null;
  const settled = () => { later.splice(0).forEach((fn) => fn()); };
  stage.appendChild(p.world.buildInner());
  stage.kids[0].kids[1].focus();
  p.run("turn(1)");
  check(Node.focused === stage.kids[1].kids[0], "focus in the outgoing card goes to the new card's name");
  check(said() === "Agents, 2 of 3", "a move by hand says where it landed (" + said() + ")");
  settled();
  dot.focus(); p.run("jumpTo(2)"); settled();
  check(Node.focused === dot && said() === "Gnosis, 3 of 3", "focus outside the card stays where it is (" + said() + ")");
  p.run("advance(1)"); settled();
  check(p.world.SEL === 0 && said() === "Gnosis, 3 of 3", "the auto wheel says nothing");
  // A row pressed a screen away from the card turned it out of sight and showed nothing.
  cardAt(900, 1500);
  check(scrolls("jumpTo(1)") === "start", "a jump brings a card below the window into view");
  check(scrolls("jumpTo(1)") === "start", "and so does a jump to the project already chosen");
  cardAt(-600, 90);
  check(scrolls("jumpTo(2)") === "start", "a card that ends behind the stuck header is out of sight too");
  check(scrolls("advance(1)") === "" && scrolls("turn(-1)") === "", "the auto wheel and the arrows move no page");
  cardAt(-600, 110);
  check(scrolls("jumpTo(1)") === "start", "ten pixels of its foot under the header are as good as none");
  cardAt(790, 1500);
  check(scrolls("jumpTo(2)") === "start", "and so are ten pixels of its top at the window's foot");
  cardAt(-300, 400);
  check(scrolls("jumpTo(1)") === "", "a card partly in view stays where it is");
  cardAt(-600, 220);
  check(scrolls("jumpTo(2)") === "", "with 120 pixels of its foot showing too");
  cardAt(680, 1500);
  check(scrolls("jumpTo(1)") === "", "or 120 pixels of its top");
  cardAt(900, 1500); layout.position = "static";
  check(scrolls("jumpTo(2)") === "", "and a wide board never scrolls");
  p.run("jumpTo(0)"); settled();
  p.world.REDUCED = true;
  stage.kids[0].kids[1].focus(); p.run("turn(1)");
  check(Node.focused === stage.kids[0].kids[0], "the same holds with reduced motion");
  check(/setInterval\(function \(\) \{ if \(!hoverHold && !fingerDown && !spinning && \$\("overlay"\)\.hidden && !\$\("spotlight"\)\.querySelector\(":focus-visible"\)\) advance\(1\); \}/.test(html), "the auto wheel calls advance alone");
  check(/el\("h2", \{ className: "name", tabindex: "-1" \}\)/.test(html), "the card's name can take focus and is no tab stop");
});

// A pinch was read as a swipe: the second finger's place was measured against the first one's.
await group("fingers on the card", () => {
  const p = makeWorld("2026-12-23T18:00:00Z", { turns: [] });
  p.world.turn = (dir) => p.world.turns.push(dir);
  p.run("(" + fnText("swipe") + ")()");
  const at = (x) => ({ clientX: x, clientY: 100 }), card = p.world.$("spotlight");
  const down = (...xs) => card.on.touchstart.forEach((fn) => fn({ touches: xs.map(at) }));
  const up = (x, ...left) => card.on.touchend.forEach((fn) => fn({ changedTouches: [at(x)], touches: left.map(at) }));
  const turned = () => p.world.turns.splice(0).join();
  down(200); up(140);
  check(turned() === "1", "one finger moved 60 pixels turns the wheel once");
  down(100); down(100, 220); up(220, 100); up(100);
  check(turned() === "", "two fingers 120 apart turn nothing when the second lifts first");
  down(100); down(100, 220); up(30, 220); up(290);
  check(turned() === "", "nor when the first does");
  down(140); up(200);
  check(turned() === "-1", "and the next swipe works");
  p.world.window.visualViewport = { scale: 2 };
  down(200); up(100);
  check(turned() === "", "a finger moving about a card that is zoomed in turns nothing");
  p.world.window.visualViewport = { scale: 1 };
  down(200); up(100);
  check(turned() === "1", "and does again at the plain size");
  check(winner([".spotlight"], "touch-action", 360) === "pan-y pinch-zoom", "the card lets two fingers zoom the page");
});

// 16. Tab stays in an open dialog.
await group("the dialog", () => {
  const p = boardWorld({ hoverHold: false, touchHold: false, fingerDown: false });
  p.world.document.body = { style: {} };
  p.run(cut("overlay"));
  const app = p.world.$("app"), overlay = p.world.$("overlay"), opener = new Node("button");
  app.appendChild(opener); overlay.hidden = true; opener.focus();
  p.world.node = () => new Node("div");
  p.run("openOverlay('one', node())");
  check(app.inert === true && Node.focused === p.w.nodes["glass-close"], "an open dialog holds the board inert and takes focus");
  p.run("openOverlay('two', node())");
  p.run("closeOverlay()");
  check(app.inert === false && Node.focused === opener, "closing a dialog opened from a dialog goes back to the first opener");
  opener.focus(); p.run("openOverlay('three', node())"); app.removeChild(opener); p.run("closeOverlay()");
  check(Node.focused === p.w.nodes.main, "an opener that is gone hands focus to the main part");
  check(/id="glass-close"[^>]*aria-label="close"/.test(html), "the close button is named");
  // the auto wheel waits for the pointer on the card and for an open dialog, each on its own
  Object.assign(p.world, { hoverHold: false, spinning: false, autoTimer: null, AUTO: "jump", AUTO_MS: { jump: 12000 }, REDUCED: false, turns: 0 });
  let tick;
  p.world.setInterval = (fn) => { tick = fn; return 1; };
  p.world.advance = () => { p.world.turns++; };
  for (const line of html.match(/^  \$\("spotlight"\)\.addEventListener\("(?:mouseenter|mouseleave|touchstart)".*$/gm)) p.run(line);
  const pointer = (ev) => p.world.$("spotlight").on[ev].forEach((fn) => fn()), turned = () => { p.world.turns = 0; tick(); return p.world.turns; };
  p.run(fnText("resetAuto") + "; resetAuto()");
  check(turned() === 1, "the auto wheel turns with nothing holding it");
  pointer("mouseenter");
  check(turned() === 0, "the pointer on the card holds it");
  p.run("openOverlay('four', node())"); pointer("mouseleave");
  check(turned() === 0, "an open dialog holds it after the pointer has left the card");
  p.run("closeOverlay()");
  check(turned() === 1, "and closing the dialog lets it go");
  pointer("mouseenter"); p.run("openOverlay('five', node())"); p.run("closeOverlay()");
  check(turned() === 0, "a pointer still on the card holds it after a dialog closes");
  // A tap sends touchstart and then mouseenter, and no mouseleave follows until a tap lands elsewhere.
  pointer("mouseleave");
  check(!!p.world.$("spotlight").on.touchstart, "the card hears a touch begin");
  pointer("touchstart"); pointer("mouseenter");
  check(turned() === 0, "a tap on the card holds the wheel as a pointer does");
  p.run("openOverlay('six', node())"); p.run("closeOverlay()");
  check(turned() === 1, "and a dialog closed on a touch screen lets it go");
  pointer("mouseenter"); p.run("openOverlay('seven', node())"); p.run("closeOverlay()");
  check(turned() === 0, "a pointer that came after the touch still holds it");
  pointer("mouseleave"); pointer("touchstart"); pointer("mouseenter"); pointer("mouseleave");
  pointer("mouseenter"); p.run("openOverlay('eight', node())"); p.run("closeOverlay()");
  check(turned() === 0, "and so does one that came after a tap had moved off the card");
  // Keyboard focus in the card holds it too. A browser matches :focus-visible, not a mouse click.
  pointer("mouseleave");
  // A finger at rest has sent no mouseenter yet, so the first touch on the chart held nothing.
  const onWindow = {};
  p.world.addEventListener = (ev, fn) => { onWindow[ev] = fn; };
  for (const line of html.match(/^  (?:addEventListener\("touchstart"|\["touchend", "touchcancel"\]).*$/gm)) p.run(line);
  onWindow.touchstart({ touches: [1] });
  check(turned() === 0, "a finger down holds the wheel");
  onWindow.touchstart({ touches: [1, 2] }); onWindow.touchend({ touches: [1] });
  check(turned() === 0, "and so does the one left of two");
  onWindow.touchend({ touches: [] });
  check(turned() === 1, "the last one lifted lets it go");
  onWindow.touchstart({ touches: [1] }); onWindow.touchcancel({ touches: [] });
  check(turned() === 1, "and so does a touch the browser takes over");
  const spot = p.world.$("spotlight"), chip = new Node("button");
  spot.appendChild(chip);
  spot.querySelector = (q) => (q === ":focus-visible" && Node.focused && spot.contains(Node.focused) ? Node.focused : null);
  check(turned() === 1, "the wheel turns with focus outside the card");
  chip.focus();
  check(turned() === 0, "keyboard focus in the card holds it");
  opener.root = true; opener.focus();
  check(turned() === 1, "and focus leaving the card lets it go");
  check(/paused on hover or focus$/.test(p.w.nodes["auto-btn"].title), "the button says so (" + p.w.nodes["auto-btn"].title + ")");
  // A hidden tab arms no wheel, and the button is still labelled.
  tick = null; p.world.autoTimer = null; p.world.AUTO = "jump"; p.w.nodes["auto-btn"].textContent = "";
  p.world.document.hidden = true; p.run("resetAuto()");
  check(tick === null && p.world.autoTimer === null && p.w.nodes["auto-btn"].textContent === "auto: jump", "a hidden tab sets no wheel timer and keeps the label");
  p.world.document.hidden = false; p.run("resetAuto()");
  check(typeof tick === "function", "shown, it sets one");
});

// 17. The strip never scrolls, and its two cut-off cards are no tab stops.
await group("strip stops", () => {
  const CYCLE = ["ALL", "Agents", "Budget", "Gnosis", "Rising"];
  const p = boardWorld({ CYCLE, SEL: 2, FILTER: "Budget", STRIP: {}, REDUCED: true, LAST: {}, setMiniCenter() {}, layout: "flex" });
  p.world.getComputedStyle = () => ({ display: p.world.layout });
  p.run(fnText("stripOrderIds")); p.run(cut("strip-order")); p.run(cut("strip-move"));
  const box = p.world.$("strip");
  box.getBoundingClientRect = () => ({ left: 0, width: 0 });
  CYCLE.forEach((id) => { const n = new Node("div", id); n.getBoundingClientRect = () => ({ left: 0, width: 0 }); n.setAttribute("tabindex", "0"); p.world.STRIP[id] = { node: n }; box.appendChild(n); });
  const stops = () => box.kids.map((n) => n.getAttribute("tabindex")).join();
  p.world.STRIP.Gnosis.node.focus();
  p.run("SEL = 3; FILTER = 'Gnosis'; updateStrip()");
  check(stops() === "-1,0,0,0,-1", "in the row the two end cards leave the tab order (" + stops() + ")");
  check(Node.focused === p.world.STRIP.Gnosis.node, "a move gives focus back to the card that had it");
  p.run("SEL = 0; FILTER = 'ALL'; updateStrip()");
  p.world.STRIP.Budget.node.focus(); p.run("SEL = 4; FILTER = 'Rising'; updateStrip()");
  check(p.world.STRIP.Budget.node.getAttribute("tabindex") === "-1" && Node.focused === p.world.STRIP.Rising.node, "a card moved out of sight hands focus to the chosen one");
  p.world.layout = "grid"; p.run("updateStrip()");
  check(stops() === "0,0,0,0,0", "in the grid every card is a stop (" + stops() + ")");
  check(winner([".strip"], "overflow", 1001) === "clip", "the row clips, so focus cannot scroll it");
});

// 18. Charts say their figures.
await group("charts in words", () => {
  const p = boardWorld({ VIEW: "flow", metaFor: (id) => ({ displayName: id }), fmtTok: (n) => n + "t", fmtUSD: (n) => "$" + n, openOverlay: (t, node) => { p.world.shown = node; } });
  p.run(cut("chart-words"));
  check(p.run("flowLabel('Gnosis', 7, 30, { v: 9, d: '2026-12-01' })") === "30 day flow for Gnosis: 7 days 7t tokens, 30 days 30t tokens, busiest day 2026-12-01 at 9t tokens", "the chart's label holds its two sums and its busiest day");
  check(/no use recorded$/.test(p.run("flowLabel('Gnosis', 0, 0, { v: 0, d: null })")), "a chart of nothing says so");
  p.world.VIEW = "cost";
  check(p.run("flowLabel('Gnosis', 7, 30, { v: 9, d: '2026-12-01' })") === "30 day cost for Gnosis: 7 days $7, 30 days $30, busiest day 2026-12-01 at $9", "the cost chart's label is in dollars throughout");
  check(p.run("stripLabel({ displayName: 'Gnosis' }, false, 5, 55)") === "Gnosis, today 5t tokens, 55% complete", "a strip card says its figure and its progress");
  const held = p.run("stripLabel({ displayName: 'Coiled Guardian' }, true, 0, null)");
  check(held === "Coiled Guardian, today private", "a withheld project says private and never 0 (" + held + ")");
  p.run("tableButton('Gnosis', ['day', 'in'], function () { return [['2026-12-02', '4'], ['2026-12-01', '3']]; }, '')").press();
  check(p.world.shown.querySelectorAll("tr").length === 3 && p.world.shown.querySelectorAll("th").filter((n) => n.getAttribute("scope") === "col").length === 2, "the button opens the days as a table with its heads");
  const card = fnText("buildInner");
  check(/if \(heldHere\) \{(?:(?!buildFlow)[\s\S])*\} else \{\s*inner\.appendChild\(buildFlow\(/.test(card), "a withheld project has no chart, so it has no table");
  check(/"aria-hidden": "true"/.test(fnText("arcGauge")), "the gauge drawings are hidden, their value being printed beside them");
});

// 19. The page has its parts.
await group("page parts", () => {
  check((html.match(/<main\b/g) || []).length === 1 && (html.match(/<\/main>/g) || []).length === 1, "the page has one main part");
  const target = /class="skip-link" id="skip-link" href="#([\w-]+)"/.exec(html);
  check(target && new RegExp("<main id=\"" + target[1] + "\" tabindex=\"-1\">").test(html), "the skip link names it");
  // the address after the # holds the project and the wave, so following the link would reset both
  check(/\$\("skip-link"\)\.addEventListener\("click", function \(e\) \{ e\.preventDefault\(\); \$\("main"\)\.focus\(\)/.test(html), "and moves focus without touching the address");
  for (const id of ["core-title", "side2-title"]) check(html.includes('<h2 id="' + id + '">'), id + " is a heading");
  check(!/activatable\(\$\("panel-core"\)/.test(html) && html.includes('activatable($("core-body"), openCoreBig)'), "the core opens from a wrapper");
  for (const id of ["core-body", "side2-body"]) {
    const at = html.indexOf('<div id="' + id + '"'), rest = html.slice(at);
    let depth = 0, end = 0;
    for (const m of rest.matchAll(/<(\/?)div\b/g)) { depth += m[1] ? -1 : 1; if (!depth) { end = m.index; break; } }
    check(at > 0 && end > 0 && !/<h[1-6]\b/.test(rest.slice(0, end)), id + " is a button with no heading in it");
  }
});

// The stand-in page above makes any element it is asked for, so a page whose markup had lost one
// drew nothing and passed every check here.
await group("every element asked for", () => {
  const lost = (page) => {
    const script = page.indexOf("<script>"), markup = page.slice(0, script).replace(/<!--[\s\S]*?-->/g, ""), code = page.slice(script);
    const names = [...new Set([...code.matchAll(/\$\("([\w-]+)"\)/g)].map((m) => m[1]))];
    return { names, gone: names.filter((id) => !markup.includes(' id="' + id + '"') && !new RegExp('\\bel\\("\\w+", \\{[^}]*\\bid: "' + id + '"').test(code)) };
  };
  const now = lost(html);
  check(now.names.length >= 40, "the names asked for were found (" + now.names.length + ")");
  check(now.gone.length === 0, "each one is in the markup or made by the script (" + now.gone.join() + ")");
  check(lost(html.replace(' id="collector-notice"', ' id="collector-note"')).gone.join() === "collector-notice", "and one renamed in the markup alone is caught");
});

// 20. Phone widths: the message has its own line, and no chip is cut.
await group("phone rows", () => {
  for (const px of [640, 320]) {
    check(winner([".rel-row"], "flex-wrap", px) === "wrap" && winner([".rel-row .rmsg"], "flex", px) === "1 0 100%" && winner([".rel-row .rmsg"], "order", px) === "1", "a release's message has a line of its own at " + px + " pixels");
  }
  check(winner([".rel-row"], "flex-wrap", 641) === null, "the row stays one line above 640 pixels");
  check(winner([".chips"], "max-height", 900) === "none" && winner([".chips"], "max-height", 901) === "52px", "the chips are capped only where the board is one screen");
});

// 21. Text clears 4.5 to 1 on its panel, and no project colour is a text colour.
await group("contrast", () => {
  const root = Object.fromEntries([...css.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].reverse().map((m) => [m[1], m[2]]));
  const colour = (v) => { const m = /^var\(--([\w-]+)\)$/.exec(v || ""); return m ? root[m[1]] : v; };
  const light = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [hi, lo] = [light(colour(a)), light(colour(b))].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  check(Math.abs(ratio("#ffffff", "#000000") - 21) < 1e-9, "the ratio of white on black is 21");
  for (const [sel, panel] of [[".lensdomain .ld-pj", "var(--ink-2)"], [".flow .side-label.loss", "var(--ink-1)"], [".ghost .gname", "var(--ink-1)"], [".ghost .gtok", "var(--ink-1)"], [".core-legend", "var(--ink-1)"], [".daytable th", "var(--ink-2)"]]) {
    const ink = winner([sel], "color", 1920);
    check(ink && ratio(ink, panel) >= 4.5, sel + " clears 4.5 (" + (ink && ratio(ink, panel).toFixed(2)) + ")");
  }
  check(ratio("#a4aeba", "var(--ink-2)") >= 4.5 && root["fg-1"] === "#a4aeba", "the names drawn in the radar and the core clear 4.5");
  for (const sel of [".core-legend > span.dim", ".ghost", ".ghost:hover", ".flow .side-label.loss", ".lensgrid.dimrow .lg-lab.off"]) check(winner([sel], "opacity", 1920) === null, sel + " fades no text");
  check(winner([".core-legend > span.dim .sw"], "opacity", 1920) === "0.34" && winner([".ghost .gdot"], "opacity", 1920) === "0.32", "the fade sits on the drawing");
  check(winner([".ghost:focus-visible .gdot"], "opacity", 1920) === "1", "and lifts when the card has focus");
  check(!/style\.color = (?:p|r|m|meta)\.hue/.test(html), "no project colour is set as a text colour");
  const svgText = [...html.matchAll(/svgEl\("text", \{[\s\S]*?\}\)/g)].map((m) => m[0]);
  check(svgText.length > 5 && !svgText.some((t) => /\.hue/.test(t)), "nor drawn as text in a chart");
  const bands = [...new Set(fnText("lensColor").match(/#[0-9a-f]{6}/g))], score = winner([".lensgrid.big .lg-cell"], "color", 360);
  check(bands.length === 5 && bands.every((b) => score && ratio(score, b) >= 4.5), "a score printed in its cell clears 4.5 on all five band colours (" + bands.map((b) => score && ratio(score, b).toFixed(2)).join() + ")");
  check(!/style\.color = lensColor/.test(html) && !/it\.style\.opacity/.test(html), "a score's colour is on its border, and a parked row is not faded");
  check(winner([".gate input"], "outline", 1920) === null, "the gate field keeps its focus ring");
});

// 22. A finding's age is a count of Central days, whatever clock the viewer keeps.
await group("finding ages", () => {
  // set here, because Git Bash does not pass TZ on to Node on Windows
  const zone = process.env.TZ;
  try {
    for (const [tz, iso, seen, want] of [
      ["Asia/Tokyo", "2026-12-23T16:00:00Z", "2026-12-23", 0], ["Asia/Tokyo", "2026-12-23T16:00:00Z", "2026-12-22", 1],
      ["America/Los_Angeles", "2026-12-23T06:30:00Z", "2026-12-22", 1], ["America/Chicago", "2027-03-15T05:30:00Z", "2027-03-13", 2],
      ["America/Chicago", "2026-12-23T18:00:00Z", "2026-12-22T23:50:00-06:00", 1], ["America/Chicago", "2026-12-23T18:00:00Z", "2026-12-24", 0],
      ["America/Chicago", "2026-12-23T18:00:00Z", "not a date", null], ["America/Chicago", "2026-12-23T18:00:00Z", "never seen before", null], ["America/Chicago", "2026-12-23T18:00:00Z", null, null],
    ]) {
      process.env.TZ = tz;
      const p = makeWorld(iso, { seen });
      p.run(cut("day-key")); p.run(fnText("ageDays"));
      const age = p.run("ageDays(seen)");
      check(age === want, "seen " + seen + ", read at " + iso + " in " + tz + ", is " + want + " days old (" + age + ")");
    }
  } finally {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
});

// 23. "Pushed today" goes at midnight Central.
await group("pushed today", () => {
  const at = (iso, pushed) => { const p = makeWorld(iso, { pushed }); p.run(cut("day-key")); return p.run("pushedToday(pushed)"); };
  const push = "2026-12-23T14:02:56-06:00";
  check(at("2026-12-24T05:59:00Z", push) === true, "a 14:02 push still shows at 23:59 Central");
  check(at("2026-12-24T06:01:00Z", push) === false, "and is gone at 00:01");
  check(at("2026-12-23T18:00:00Z", "not a release stamp") === false && at("2026-12-23T18:00:00Z", undefined) === false, "a stamp that cannot be read shows nothing");
  check(/if \(pushedToday\(status\.lastReleaseAt\)\)/.test(fnText("buildInner")), "the card asks for the Central day");
});

// 24. The rollup is dated by its Central day.
await group("rollup date", () => {
  const dated = (generatedAt) => {
    const p = makeWorld("2026-12-23T18:00:00Z", { projByLoose: (id) => ({ id }), openOverlay: (t, node) => { p.world.shown = node; }, c: { generatedAt } });
    p.run(cut("day-key")); p.run(fnText("openSummary") + "; openSummary(c)");
    return p.world.shown.textContent;
  };
  check(dated("2026-12-21T00:35:25Z") === "rolled up 2026-12-20", "a Sunday evening run is dated Sunday (" + dated("2026-12-21T00:35:25Z") + ")");
  check(dated("2026-12-21") === "rolled up 2026-12-21", "a bare date is printed as it is (" + dated("2026-12-21") + ")");
  check(dated("some other time") === "rolled up some other time", "a stamp that cannot be read is printed as it is");
});

// 25. A rollup action stays while its finding is open or parked. One with no id goes when its project has none open.
await group("rollup actions", () => {
  const p = makeWorld("2026-12-23T18:00:00Z", { projByLoose: (id) => ({ id: id === "cross-cutting" ? "ALL" : id }) });
  p.run(cut("band-rows"));
  p.world.st = {
    Rising: { barRaise: { actionsOpen: 0, actions: [], deferred: [{ id: "scope-01" }] } },
    Everything: { barRaise: { actionsOpen: 0, actions: [{ id: "listed-01" }] } },
    Gnosis: { barRaise: { actionsOpen: 2 } },
    Hordes: { barRaise: {} },
    Apothecary: { barRaise: { actionsOpen: 2, actions: [{ id: "open-01" }, { id: "open-02" }], deferred: [{ id: "held-01" }] } },
  };
  const kept = (list) => { p.world.list = list; return p.run("stillOpenActions(list, st)").map((a) => a.label).join(); };
  check(kept([{ project: "Rising", id: "scope-01", label: "parked" }]) === "parked", "an action whose finding is parked stays");
  check(kept([{ project: "Everything", id: "listed-01", label: "listed" }]) === "listed", "one whose finding is listed as open stays");
  check(kept([{ project: "Rising", id: "scope-02", label: "closed" }]) === "", "one whose finding closed goes");
  check(kept([{ project: "Rising", label: "bare" }]) === "", "one with no id goes when its project has nothing open");
  check(kept([{ project: "Gnosis", label: "a" }, { project: "Hordes", label: "b" }, { project: "cross-cutting", label: "c" }]) === "a,b,c", "an open project, one with no count, and a cross-cutting action all stay");
  const busy = (id, label) => ({ project: "Apothecary", id, label });
  check(kept([busy("open-02", "open"), busy("held-01", "parked"), busy("shut-01", "closed"), busy(undefined, "bare")]) === "open,parked,bare", "beside other open findings, an action goes once its own finding closed (" + kept([busy("open-02", "open"), busy("held-01", "parked"), busy("shut-01", "closed"), busy(undefined, "bare")]) + ")");
  const withheld = [{ project: "cross-cutting", label: "REDACTED: withheld", redacted: true }, { project: "cross-cutting", label: "a flagged row", redacted: true }, { project: "Gnosis", label: "REDACTED: withheld" }, { project: "Gnosis", label: "a" }];
  check(kept(withheld) === "a", "a withheld row goes, flagged or by its label (" + kept(withheld) + ")");
  p.world.list = withheld;
  check(p.run("stillOpenActions(list, null)").length === 1, "with no statuses held too");
  p.world.list = [{ label: "a" }];
  check(p.run("stillOpenActions(list, null)").length === 1, "with no statuses held every action stays");
  check(/stillOpenActions\(c\.topActions, LAST && LAST\.statuses\)/.test(fnText("renderBand")), "the band draws from it");
});

// 26. A version gets its v and a commit hash does not.
await group("version text", () => {
  const p = makeWorld("2026-12-23T18:00:00Z");
  p.run(fnText("verText"));
  for (const [v, want] of [["1.7.1", "v1.7.1"], ["0.3.1183", "v0.3.1183"], ["096cfc4b", "096cfc4b"], ["12345678", "12345678"]])
    check(p.run("verText('" + v + "')") === want, v + " prints as " + want + " (" + p.run("verText('" + v + "')") + ")");
  check(!/text: "v" \+/.test(html) && (html.match(/text: verText\(/g) || []).length === 3, "the ticker, the pushes list, and the card use it");
});

// 27. A review opens as its findings. The report files are not published, so a link to one is dead.
await group("review links", () => {
  check(!html.includes("latestReportPath"), "the page builds no address from a report's path");
  check(!/click for the review report/.test(html) && (html.match(/openFindings, "click for the findings"/g) || []).length === 2, "the health and verdict gauges open the findings and say so");
  const p = makeWorld("2026-12-23T18:00:00Z", { auditOf: () => null, oldestOpenOf: () => null, fmtAgo: () => "9d ago", findingAges: () => ({}), sevColor: () => "",
    PROJECTS: [{ id: "Gnosis", tag: "Gnosis" }, { id: "Bare", tag: "Bare" }], FILTER: "ALL", metaFor: (id) => ({ tag: id }), openOverlay: (t, node) => { p.world.shown = node; },
    LAST: { statuses: { Gnosis: { barRaise: { actionsOpen: 0, actionsClosed: 107, health: 91, verdict: "working", latestReportAt: "2026-12-13T00:45:00Z", topFinding: "REDACTED: withheld" } }, Bare: {} } } });
  p.world.listRowHead = (m, count) => new Node("div", m.tag + " " + count);
  for (const name of ["missingCards", "cardGap", "goneKey", "buildListRow", "openLists"]) p.run(fnText(name));
  p.run("openLists('found', 'Gnosis')");
  const own = p.world.shown.textContent;
  check(/Gnosis 0 open \/ 107 closed/.test(own) && /health 91 · reviewed 9d ago/.test(own) && !/nothing here/.test(own), "a reviewed project with no findings still has a row in its own view (" + own + ")");
  check(!/REDACTED/.test(own), "and a withheld summary is not printed");
  p.world.LAST.statuses.Gnosis.barRaise.topFinding = "Healthy";
  p.run("openLists('found', 'Gnosis')");
  check(/Healthy/.test(p.world.shown.textContent), "while a plain one is");
  p.run("openLists('found', 'Bare')");
  check(/nothing here for Bare/.test(p.world.shown.textContent), "one never reviewed says nothing is here");
  const held = p.world.LAST.statuses; p.world.LAST.statuses = { Gnosis: held.Gnosis };
  p.run("openLists('found', 'Bare')");
  check(/its status card did not arrive/.test(p.world.shown.textContent) && !/nothing here/.test(p.world.shown.textContent), "one whose card did not come says that and not nothing (" + p.world.shown.textContent + ")");
  p.world.LAST.statuses = held;
  p.run("openLists('found', 'ALL')");
  check(!p.world.shown.querySelector(".list-row") && !/0 open/.test(p.world.shown.textContent), "the list of every project leaves out the ones with no findings");
  // the band's closed figure counts them, so a last line accounts for what the rows do not
  const cards = p.world.LAST.statuses, foot = () => p.world.shown.querySelectorAll(".list-meta").map((n) => n.textContent).filter((t) => /^nothing open in/.test(t)).join("; ");
  check(foot() === "nothing open in Gnosis: 107 closed", "and says how many each of those has closed (" + foot() + ")");
  p.world.PROJECTS.push({ id: "Rising", tag: "Rising" }, { id: "Agents", tag: "Agents" });
  cards.Rising = { barRaise: { actionsOpen: 2, actionsClosed: 160 } }; cards.Agents = { barRaise: { actionsOpen: 0, actionsClosed: 5 } };
  p.run(fnText("closedFor")); p.run("openLists('found', 'ALL')");
  const listed = [...p.world.shown.textContent.matchAll(/(\d+) closed/g)].reduce((s, m) => s + +m[1], 0);
  check(foot() === "nothing open in Agents: 5 closed, Gnosis: 107 closed" && listed === 272 && p.run("closedFor('ALL')") === 272, "so the list adds up to the band (" + foot() + "; " + listed + ")");
  p.run(cut("milestone-words")); p.run(fnText("gatesOf")); p.run("openLists('done', 'ALL')"); check(foot() === "", "the To done list has no such line");
  p.run("openLists('found', 'Gnosis')"); check(foot() === "", "nor has a project's own view");
  // the private queue's note comes first in its tab, so the sentence for an empty list never showed there
  for (const name of ["queuePrivate", "queueItemsFor", "backlogCountOf", "renderQueueTab"]) p.run(fnText(name));
  p.run(cut("backlog-words")); p.world.LAST.queue = { private: true };
  const gone = (tab, id) => { p.run("openLists('" + tab + "', '" + id + "')"); return (p.world.shown.textContent.match(/its status card did not arrive|the project cards did not load|no status card for [A-Za-z, ]+/g) || []).join("; "); };
  const tabs = ["done", "found", "queue"], each = (id) => tabs.map((t) => gone(t, id)).join(" / ");
  check(each("ALL") === " /  / " && each("Rising") === " /  / ", "with every card in, no list says that one is missing (" + each("ALL") + "; " + each("Rising") + ")");
  p.world.LAST.statuses = { Gnosis: cards.Gnosis, Bare: cards.Bare, Agents: cards.Agents };
  check(each("ALL") === Array(3).fill("no status card for Rising").join(" / "), "each list of every project names the missing one, once (" + each("ALL") + ")");
  check(each("Rising") === Array(3).fill("its status card did not arrive").join(" / ") && each("Gnosis") === " /  / ", "its own lists say so once, the queued one too, and another project's do not (" + each("Rising") + "; " + each("Gnosis") + ")");
  p.world.LAST.statuses = {};
  check(each("ALL") === Array(3).fill("the project cards did not load").join(" / "), "and with no card at all each says that once (" + each("ALL") + ")");
});

// 28. The enlarged views print a status file's words and never read them as markup.
await group("key rows", () => {
  const p = makeWorld("2026-12-23T18:00:00Z", { requestAnimationFrame() {} });
  p.run(fnText("keyRow"));
  const label = "Load <name>.tres <img src=x onerror=alert(1)>", verdict = "<img src=x onerror=alert(2)>";
  p.world.bits = [label, p.world.el("b", { text: verdict }), "today 5"];
  const line = p.run("keyRow('#fff', 'Gnosis', 0.5, '5', bits)").querySelector(".ksub");
  check(line.textContent === label + " · " + verdict + " · today 5", "every part prints whole (" + line.textContent + ")");
  check(line.title === line.textContent, "and its title holds the same words");
  check(line.querySelectorAll("img").length === 0 && line.querySelectorAll("b").length === 1, "no tag in a label or a verdict becomes a node");
  check(p.run("keyRow('#fff', 'Gnosis', 0.5, '5', [])").querySelector(".ksub") === null, "a row with no parts has no line for them");
  check(!/innerHTML/.test(fnText("keyRow")) && [fnText("openCoreBig"), fnText("openRadarBig")].every((f) => /keyRow\(/.test(f) && !/bits\.join|"<b>"/.test(f)), "both enlarged views hand over their parts and no markup");
});

await group("key rows on a phone", () => {
  for (const sel of [".keyrow .ksub", ".readout .rk"]) {
    for (const px of [980, 360]) check(winner([sel], "white-space", px) === "normal" && winner([sel], "overflow", px) === "visible", sel + " wraps and is whole at " + px + " pixels");
    check(winner([sel], "white-space", 1920) === "nowrap", sel + " stays one line on a wide screen");
  }
  check(winner([".keyrow .kname"], "width", 360) === null, "a project's name has the whole of its column");
});

// 29. The band's list of first actions sits in the wide column, not under the 150 pixel verdict.
await group("the band's columns", () => {
  for (const px of [901, 1024, 1100]) check(winner([".band-right"], "grid-column", px) === "2" && winner([".band-right"], "grid-row", px) === "1", "the actions take the second column at " + px + " pixels");
  check(winner([".band-right"], "grid-column", 900) === "auto" && winner([".band-right"], "grid-row", 900) === "auto", "they go back in the one column at 900 pixels");
  check(winner([".band-right"], "grid-column", 1101) === null, "and are left alone above 1100");
});

// 30. A chart's side labels are placed from the drawing, so a totals row of two lines cannot meet them.
await group("chart labels", () => {
  for (const name of ["buildHealth", "buildFlow"]) {
    const f = fnText(name);
    check(/plot\.appendChild\(svg\)/.test(f) && /wrap\.appendChild\(plot\)/.test(f) && /wrap\.appendChild\(axis\)/.test(f), name + " holds its drawing apart from its totals");
    check(/className: "side-label/.test(f) && !/wrap\.appendChild\((?:el\("span", \{ className: "side-label|lbl)/.test(f), name + " puts no side label straight in the chart box");
  }
  check(/wrap\.appendChild\(xhair\); wrap\.appendChild\(tip\); wrap\.appendChild\(snapI\); wrap\.appendChild\(snapO\)/.test(fnText("buildFlow")), "the pointer line, the tip, and the dots stay in the chart box they are measured from");
  check(winner([".flow .plot"], "position", 390) === "relative", "the labels take their place from the drawing");
});

// 31. Focus moving backwards stops clear of the stuck header.
await group("header room", () => {
  const header = { offsetHeight: 138 }, page = { style: {} };
  let resized, watched;
  const p = makeWorld("2026-12-23T18:00:00Z", { position: "sticky" });
  p.world.document.querySelector = (q) => (q === "header.page" ? header : null);
  p.world.document.documentElement = page;
  p.world.getComputedStyle = () => ({ position: p.world.position });
  p.world.ResizeObserver = p.world.window.ResizeObserver = class { constructor(fn) { resized = fn; } observe(n) { watched = n; } };
  p.run(cut("header-room"));
  check(watched === header, "the header's size is watched");
  resized();
  check(page.style.scrollPaddingTop === "146px", "a header of 138 pixels keeps 146 clear (" + page.style.scrollPaddingTop + ")");
  header.offsetHeight = 182; resized();
  check(page.style.scrollPaddingTop === "190px", "a header that wraps to 182 keeps 190 clear");
  p.world.position = "static"; resized();
  check(page.style.scrollPaddingTop === "0px", "a header that scrolls away keeps none");
});

// 32. The enlarged lens grid fits a small phone, and no domain score is cut off.
await group("the enlarged lens grid", () => {
  check(winner([".chip", ".lensdomain .chip"], "white-space", 320) === "normal", "a domain chip wraps, so its score shows");
  const lenses = /var CORE_LENSES = (\[[\s\S]*?\n  \]);/.exec(html), count = vm.runInNewContext(lenses[1]).length;
  const columns = (px) => winner([".lensgrid", ".lensgrid.big"], "grid-template-columns", px);
  check(columns(401) === "132px repeat(" + count + ", 1fr)" && winner([".lensgrid", ".lensgrid.big"], "gap", 401) === "3px", "the wide grid has a column for each lens (" + columns(401) + ")");
  check(columns(400) === "88px repeat(" + count + ", minmax(0, 1fr))" && winner([".lensgrid", ".lensgrid.big"], "gap", 400) === "2px", "the narrow one can shrink its columns (" + columns(400) + ")");
  const shows = (name, px) => winner([".lensgrid ." + name], "display", px) !== "none";
  check(shows("lg-full", 401) && !shows("lg-tag", 401) && !shows("lg-full", 400) && shows("lg-tag", 400), "the short name takes the full one's place in the narrow column");
  const f = fnText("openLensBig");
  check(/className: "lensgrid big"/.test(f) && !/grid\.style/.test(f) && /className: "lg-lab", title: p\.displayName/.test(f), "the grid is laid out by the stylesheet and each row's title is its full name");
});

// 33. The real feeds under the real refresh. A static file stands in for the Worker, and it can be
//     hours older than the figures the board holds, so it must not replace them or pass for a refresh.
const feedsWorld = () => {
  const p = makeWorld("2026-12-23T20:10:00Z", { LAST: null, renders: 0, PROJECTS: [{ id: "Gnosis" }, { id: "Rising" }], CustomEvent: class {}, location: { hostname: "yesandeverything.com", protocol: "https:" }, AbortController });
  const limits = p.limits = new Map();
  let id = 0;
  p.world.setTimeout = (fn, ms) => { limits.set(++id, { fn, ms }); return id; };
  p.world.clearTimeout = (n) => { limits.delete(n); };
  p.world.renderAll = () => { p.world.renders++; };
  p.world.window.dispatchEvent = () => {};
  p.worker = {}; p.files = {}; p.asked = []; p.calls = [];
  // The Worker's feeds go by name, and the site's own files by their whole path, so a wrong folder is
  // refused. An answer is a value, null for a refusal, or "never"; "body never" answers and then stalls.
  p.world.fetch = (url, opts) => {
    const name = /([\w-]+)\.json/.exec(url)[1], live = /^https:\/\/usage\.yesandeverything\.com\/([\w-]+)\.json(\?|$)/.test(url), from = live ? p.worker : p.files, answer = from[live ? name : url.split("?")[0]];
    p.asked.push(name); p.calls.push({ name, url, cache: opts.cache, tag: opts.headers && opts.headers["If-None-Match"] });
    if (p.reply && from === p.worker) return Promise.resolve(p.reply(name, opts));
    const never = () => new Promise((_, no) => opts.signal.addEventListener("abort", () => no(new Error("aborted"))));
    if (answer === "never") return never();
    return Promise.resolve({ ok: answer != null, status: answer == null ? 503 : 200, headers: { get: () => null }, json: () => (answer === "body never" ? never() : Promise.resolve(JSON.parse(JSON.stringify(answer)))) });
  };
  p.go = async () => { const done = p.run("refresh()"); await settle(); return done; };
  p.banner = () => { const n = p.world.$("error-banner"); return n.style.display === "flex" ? n.textContent : ""; };
  p.stamp = () => p.world.$("last-refreshed").textContent;
  p.run(cut("focus-keep")); p.run(cut("feeds")); p.run(cut("refresh"));
  return p;
};
const usageAt = (generatedAt, n) => ({ generatedAt, projects: { Gnosis: { n } } });
const small = { "data/backfill.json": { b: 1 }, "../status/data/constellation.json": { c: 1 }, "data/health-trend.json": { t: 1 } };
const copyOf = { usage: "data/usage.json", queue: "data/queue.json", backfill: "data/backfill.json", Gnosis: "../status/data/Gnosis.json" };
await group("the static copy", async () => {
  const p = feedsWorld();
  p.worker = { usage: usageAt("2026-12-23T20:07:00Z", 2), statuses: { Gnosis: { version: "2" }, Rising: { version: "9" } }, queue: { private: true } };
  p.files = { ...small, [copyOf.usage]: usageAt("2026-12-23T14:23:00Z", 1), [copyOf.Gnosis]: { version: "1" } };
  const live = p.worker, held = () => p.world.LAST.usage.projects.Gnosis.n;
  await p.go();
  check(["backfill", "constellation", "trend"].every((k) => p.world.LAST[k]), "the site's own small files are found in their folders (" + JSON.stringify(p.calls.map((c) => c.url)) + ")");
  check(held() === 2 && p.banner() === "" && /^refreshed /.test(p.stamp()), "a Worker that answers is a good refresh (" + p.banner() + ")");
  p.world.$("last-refreshed").textContent = "earlier";
  p.worker = {};
  await p.go();
  check(p.world.LAST.statuses.Gnosis.version === "1", "with the Worker out, a project's status comes from its own static file");
  // the host can hand out an old copy from its cache, so each request for a site file has an address of its own
  const site = p.calls.filter((c) => !c.url.startsWith("https://usage."));
  check(site.length === 9 && site.every((c) => c.url.endsWith("?t=" + p.w.now) && c.cache === "no-store"), "every request for a site file carries the time and is kept by no cache (" + JSON.stringify(site) + ")");
  check(held() === 2, "an older static copy does not replace the figures the board holds");
  check(p.world.LAST.statuses.Rising && p.world.LAST.statuses.Rising.version === "9", "a project whose static file fails keeps its held status");
  check(/the live feed did not answer/.test(p.banner()) && /usage is as of Dec 23, /.test(p.banner()) && /project statuses come from the site's own copy/.test(p.banner()), "the banner says so, and when the figures were made (" + p.banner() + ")");
  check(p.stamp() === "earlier", "and the refreshed time is left alone (" + p.stamp() + ")");
  const alert = p.world.$("error-banner").kids[0];
  p.w.now += 3600000;
  await p.go();
  check(p.world.$("error-banner").kids[0] === alert, "an hour of the same outage reads the banner out once");
  p.files[copyOf.usage] = usageAt("2026-12-23T21:00:00Z", 3);
  await p.go();
  check(held() === 3, "a static copy later than the held figures is taken");
  p.worker = { ...live, usage: usageAt("2026-12-23T20:30:00Z", 4), statuses: { Gnosis: { version: "3" } } };
  await p.go();
  check(held() === 4, "an answer from the Worker wins whatever its time");
  check(!("Rising" in p.world.LAST.statuses), "a project the Worker withdraws goes");
  check(p.banner() === "" && /^refreshed /.test(p.stamp()), "and the banner clears");
  p.worker = { ...live, statuses: null };
  await p.go();
  check(/^Refresh failed: the live feed did not answer, so project statuses come/.test(p.banner()), "one feed on its static copy names that one alone (" + p.banner() + ")");
  // a first visit has nothing to keep, so it draws the copy and says what it is
  const first = feedsWorld();
  first.files = { ...small, [copyOf.usage]: usageAt("2026-12-23T14:23:00Z", 1), [copyOf.Gnosis]: { version: "1" } };
  await first.go();
  check(first.world.LAST.usage.projects.Gnosis.n === 1 && /as of Dec 23, /.test(first.banner()) && first.stamp() === "", "a first load on the static copy draws it under the banner (" + first.banner() + ")");
});

// 34. A request that never answers is given up after twenty seconds, its body included.
await group("a stalled request", async () => {
  for (const stall of ["never", "body never"]) {
    const p = feedsWorld();
    p.worker = { usage: usageAt("2026-12-23T20:07:00Z", 2), statuses: { Gnosis: {} }, queue: { private: true } };
    p.files = { ...small, [copyOf.backfill]: stall };
    p.run("refresh()"); await settle();
    check(p.world.renders === 0 && p.limits.size === 1, "only the stalled request (" + stall + ") still has its limit running (" + p.limits.size + ")");
    check([...p.limits.values()].every((t) => t.ms === 20000), "the limit is twenty seconds");
    [...p.limits.values()].forEach((t) => t.fn());
    await settle();
    check(p.world.renders === 1 && p.world.LAST.usage && p.world.LAST.backfill === null && /^refreshed /.test(p.stamp()), "the rest of the board draws without it (" + stall + ")");
    check(p.limits.size === 0, "and no limit is left behind");
  }
  const p = feedsWorld();
  p.worker = { usage: "never", statuses: { Gnosis: {} }, queue: { private: true } };
  p.files = { ...small, [copyOf.usage]: usageAt("2026-12-23T14:23:00Z", 1) };
  p.run("refresh()"); await settle();
  [...p.limits.values()].forEach((t) => t.fn()); await settle();
  check(p.world.LAST && p.world.LAST.usage.projects.Gnosis.n === 1 && /did not answer/.test(p.banner()), "a Worker that stalls falls back to the static copy and says so");
});
// A tag the page sends to another host costs a permission request, so the browser sends its own
// wherever the Worker lets it hold the answer. Under a Worker that answers no-store the page's tag
// is the only one there is.
await group("whose entity tag", async () => {
  const p = feedsWorld();
  let cacheControl = "no-store", n = 1;
  p.files = small;
  p.reply = (name, opts) => {
    const tag = 'W/"' + name + n + '"', same = !!opts.headers && opts.headers["If-None-Match"] === tag;
    const body = { usage: usageAt("2026-12-23T20:07:00Z", n), statuses: { Gnosis: { version: String(n) } }, queue: { private: true } }[name];
    return { ok: !same, status: same ? 304 : 200, headers: { get: (h) => ({ etag: tag, "cache-control": cacheControl })[h.toLowerCase()] || null }, json: () => Promise.resolve(JSON.parse(JSON.stringify(body))) };
  };
  const ask = async () => { p.calls.length = 0; await p.go(); return p.calls.filter((c) => c.url.startsWith("https://usage.")); };
  const usage = (calls) => calls.find((c) => c.name === "usage"), held = () => p.world.LAST.usage.projects.Gnosis.n;
  let calls = await ask();
  check(calls.map((c) => c.name).join() === "usage,queue,statuses" && calls.every((c) => !c.tag), "the first load asks for the three feeds with no tag (" + calls.map((c) => c.name) + ")");
  calls = await ask();
  check(usage(calls).tag === 'W/"usage1"' && usage(calls).cache === "no-store" && /\?t=/.test(usage(calls).url), "a Worker that answers no-store is sent the page's tag, so it need not send the feed again");
  check(held() === 1 && p.banner() === "", "and its 304 keeps the figures");
  check(calls.map((c) => c.name).join() === "usage,statuses" && p.world.LAST.queue.private === true, "a queue feed that answered private is not asked again (" + calls.map((c) => c.name) + ")");
  cacheControl = "no-cache";
  await ask();
  check(held() === 1, "a 304 from a Worker that now lets the browser hold it still keeps the figures");
  for (n of [2, 3]) {
    calls = await ask();
    check(calls.every((c) => !c.tag && c.cache === "no-cache" && !c.url.includes("?")), "from then on the browser asks with its own tag, at one address (" + JSON.stringify(calls) + ")");
    check(held() === n && p.world.LAST.statuses.Gnosis.version === String(n), "and a new answer is drawn");
  }
  cacheControl = "no-store";
  await ask(); calls = await ask();
  check(usage(calls).tag === 'W/"usage3"', "a Worker put back to no-store gets the page's tag again");
  // opened from the working tree, the local queue copy is read each time, as it was
  const local = feedsWorld();
  local.world.location = { hostname: "localhost", protocol: "http:" };
  local.worker = { usage: usageAt("2026-12-23T20:07:00Z", 1), statuses: { Gnosis: {} }, queue: { private: true } };
  local.files = { ...small, [copyOf.queue]: { queued: { Gnosis: 2 } } };
  await local.go(); local.files[copyOf.queue] = { queued: { Gnosis: 5 } }; await local.go();
  check(local.world.LAST.queue.queued.Gnosis === 5, "a local copy of the queue is still read at each refresh");
});

// 35. The health view tells a history that did not load from one with no rows.
await group("an empty health view", () => {
  const p = makeWorld("2026-12-23T18:00:00Z", { DAYS: 30, LAST: { trend: null } });
  p.run(fnText("trendSeries")); p.run(fnText("buildHealth"));
  const words = () => p.run("buildHealth('ALL')").textContent;
  check(/^the health history did not load/.test(words()), "a file that did not come is said to have not loaded (" + words() + ")");
  p.world.LAST.trend = { generatedAt: "2026-12-23T18:00:00Z", rows: [] };
  check(/^no health history yet for this scope/.test(words()), "a file with no rows says there is no history yet (" + words() + ")");
  check(!/collector|ledger|2026-08-24/.test(words()) && /data sync writes one row per day/.test(words()), "and says what writes the rows (" + words() + ")");
});

// 36. A step of the scan line writes transforms alone and reads no size, so it lays nothing out.
await group("the scan line", () => {
  const observers = [];
  const make = (over = {}) => {
    const drawing = { isConnected: true, get clientHeight() { throw new Error("a step read clientHeight"); }, get clientWidth() { throw new Error("a step read clientWidth"); } };
    const flat = (y) => ({ getTotalLength: () => 640, getPointAtLength: (at) => ({ x: at, y }) });
    const p = makeWorld("2026-12-23T18:00:00Z", { W: 640, H: 130, SCAN_MS: 7000, REDUCED: false, svg: drawing, wrap: new Node("div"), plot: new Node("div"), upPathEl: flat(13), dnPathEl: flat(65), steps: [], ...over });
    p.world.idleEach = (fn) => { p.world.steps.push(fn); };
    p.world.ResizeObserver = p.world.window.ResizeObserver = class { constructor(fn) { this.fn = fn; this.on = null; observers.push(this); } observe(n) { this.on = n; } disconnect() { this.on = null; } };
    p.run(cut("scan"));
    return p;
  };
  const p = make(), [step] = p.world.steps, watch = observers[0], size = (width, height) => watch.fn([{ contentRect: { width, height } }]);
  const line = p.world.plot.kids[0], [out, up] = p.world.wrap.kids;
  check(p.world.steps.length === 1 && watch.on === p.world.svg, "the step is on the idle clock and the drawing's size is watched");
  check(parseFloat(line.style.top) / 100 * 130 === 4 && Math.abs(parseFloat(line.style.height) / 100 * 130 - 110) < 1e-9, "the line runs from 4 to 114 of the drawing's 130, as it did");
  const fixed = JSON.stringify([line.style, out.style, up.style]);
  check(step(0) !== false && JSON.stringify([line.style, out.style, up.style]) === fixed, "a step before the first size waits");
  size(1280, 260);
  // from here on any write but a transform is a fault
  const wrote = new Set();
  for (const n of [line, out, up]) n.style = new Proxy(n.style, { set(t, k, v) { wrote.add(k); t[k] = v; return true; } });
  step(3500);
  check(line.style.transform === "translateX(640.00px) translateX(-50%)", "half way through, the line is half way across (" + line.style.transform + ")");
  check(out.style.transform === "translate(640.00px, 130.00px) translate(-50%, -50%)" && up.style.transform === "translate(640.00px, 26.00px) translate(-50%, -50%)", "each dot is centred on its own curve (" + out.style.transform + ")");
  size(640, 390); step(1750);
  check(out.style.transform === "translate(160.00px, 195.00px) translate(-50%, -50%)", "a resized chart moves the dots to match (" + out.style.transform + ")");
  check([...wrote].join() === "transform", "a step writes nothing but transforms (" + [...wrote].join() + ")");
  p.world.svg.isConnected = false;
  check(step(1800) === false && watch.on === null, "a chart that is rebuilt drops its step and its observer");
  check(make({ REDUCED: true }).world.steps.length === 0 && observers.length === 1, "reduced motion has neither");
  check(winner([".flow .scan"], "background", 1920) === "rgba(255,102,255,0.45)" && winner([".flow .scan"], "width", 1920) === "1px", "the line keeps its colour and is one pixel wide");
  check(winner([".flow .scan"], "position", 1920) === "absolute" && winner([".flow .rdot"], "left", 1920) === "0" && winner([".flow .rdot"], "top", 1920) === "0", "the boxes start from the drawing's corner");
  check(winner([".flow .scan"], "z-index", 1920) === null && winner([".flow .rdot"], "z-index", 1920) === "2", "the line stays under the labels and the dots");
});

// 37. A radar value never prints on its project's name.
await group("radar values", () => {
  const listed = /var PROJECTS = (\[[\s\S]*?\n  \]);/.exec(html);
  const p = makeWorld("2026-12-23T18:00:00Z", { PROJECTS: vm.runInNewContext(listed[1]), FILTER: "ALL", REDUCED: true, VERDICT_APPROX: {}, inFilter: () => true, stoppedWords: () => "", reviewWords: () => "", cardGap: () => "" });
  p.world.svgEl = (tag, attrs) => { const n = p.world.el(tag, attrs); Object.defineProperty(n, "lastChild", { get: () => n.kids[n.kids.length - 1] || null }); return n; };
  for (const name of ["nameSwatch", "radarVals", "valueOnName", "radarFocus", "radarSvg"]) p.run(fnText(name));
  const tags = p.world.PROJECTS.map((x) => x.tag);
  const drawn = (pct) => {
    p.world.st = Object.fromEntries(p.world.PROJECTS.map((x) => [x.id, pct == null ? { version: "1" } : { completion: { pct } }]));
    const drawing = p.run("radarSvg(st, 300, 'small').svg").kids, texts = drawing.filter((k) => k.tag === "text"), n = (t, k) => Number(t.getAttribute(k));
    // a box a little inside the drawn letters: six tenths of the size a character, seven tenths tall
    const box = (t) => { const w = t.own.length * n(t, "font-size") * 0.3; return { t: t.own, x: n(t, "x"), y: n(t, "y"), l: n(t, "x") - w, r: n(t, "x") + w, top: n(t, "y") - n(t, "font-size") * 0.7, b: n(t, "y") }; };
    const swatches = drawing.filter((k) => k.tag === "rect").map((k) => ({ t: "a swatch", l: n(k, "x"), r: n(k, "x") + n(k, "width"), top: n(k, "y"), b: n(k, "y") + n(k, "height") }));
    return { swatches, names: texts.filter((t) => tags.includes(t.textContent)).map(box), values: texts.filter((t) => t.own === (pct == null ? "--" : String(pct))).map(box) };
  };
  const meets = (a, b) => a.l < b.r && b.l < a.r && a.top < b.b && b.top < a.b;
  const faults = [];
  for (const pct of [null, ...Array.from({ length: 101 }, (_, i) => i)]) {
    const { names, values, swatches } = drawn(pct);
    if (names.length < 8 || values.length !== names.length) faults.push(pct + ": " + names.length + " names, " + values.length + " values");
    for (const v of values) for (const m of [...names, ...swatches]) if (meets(v, m)) faults.push(pct + " on " + m.t);
  }
  check(faults.length === 0, "no score from 0 to 100, and no unknown one, lands on a name (" + faults.slice(0, 6).join(", ") + ")");
  const out = (v) => Math.hypot(v.x - 150, v.y - 3 - 150), near = (a, b) => Math.abs(a - b) < 0.01;
  check(drawn(50).values.every((v) => near(out(v), 54 + 12)), "a middling score keeps its place 12 past its point");
  check(drawn(100).values.every((v) => out(v) < 108), "a score of 100 is drawn inside its point");
});

// 38. Rules, variables, and a function that nothing used are gone.
await group("nothing dead", () => {
  for (const name of ["fTok", "upKey", "dnKey", "lenscols", "today-pulse", "tpulse", "kextra"]) check(!new RegExp("(?<![\\w-])" + name + "(?![\\w-])").test(html), name + " is gone from the page");
});

// 39. A cache write is input the cache did not save, and a lifetime figure counts every day and project.
await group("cache share", () => {
  const p = enrichWorld();
  p.world.d = { generatedAt: "2026-12-23T17:00:00Z", dailyCurvesWithheld: ["Guardian"], projects: {
    Gnosis: { daily: [{ d: "2026-12-22", input: 0, cacheRead: 90, cacheWrite: 10 }], allTime: { input: 100, cacheRead: 90, cacheWrite: 10 } },
    Guardian: { daily: [], allTime: { input: 60, cacheRead: 30, cacheWrite: 10 } },
  } };
  const M = p.run("compute(d)");
  check(M.per.Gnosis.chr === 90 && M.port.chr === 90, "90 read and 10 written is 90 percent (" + M.per.Gnosis.chr + ", " + M.port.chr + ")");
  check(M.port.lifeChr === 40, "the lifetime figure reads all-time records, a project with no daily rows among them (" + M.port.lifeChr + ")");
  const tiles = Array.from({ length: 8 }, () => new Node("div")), row = new Node("span");
  row.setAttribute("data-id", "Gnosis");
  p.world.document.querySelectorAll = (q) => (/totals/.test(q) ? tiles : [row]);
  p.run("enrich(d)");
  check(/lifetime cache-hit 40\.0%/.test(tiles[3].title), "the all-time tile prints the lifetime figure (" + tiles[3].title + ")");
  check(/cache-hit 90\.0% over 30 days/.test(tiles[4].title) && /cache-hit 90% over 30 days/.test(row.title), "the thirty-day ones say so (" + tiles[4].title + "; " + row.title + ")");
});

// The board's own functions over a small feed: Gnosis is open, Guardian's daily rows are withheld.
const boardOf = (statuses, extra = {}) => {
  const rows = (cost) => Array.from({ length: 14 }, (_, i) => ({ d: daysBack("2026-12-23", i), input: 1000, cacheRead: 7000, cacheWrite: 2000, costUSD: cost }));
  const p = makeWorld("2026-12-23T18:00:00Z", {
    PROJECTS: ["Everything", "Gnosis", "Guardian", "Rising"].map((id) => ({ id, tag: id, displayName: id, hue: "#fff" })), CYCLE: ["ALL", "Everything", "Gnosis", "Guardian", "Rising"],
    FILTER: "ALL", VIEW: "flow", REDUCED: true, TOT: null, SEL: 0, DIR: 1, TIPS: TIP_LIST, DAYS: 30, requestAnimationFrame() {}, sparks: 0, unregisteredIds: () => [],
    LAST: { statuses, queue: { private: true }, backfill: null, usage: { generatedAt: "2026-12-23T17:00:00Z", dailyCurvesWithheld: ["Guardian"], projects: { Gnosis: { sessions: 2, daily: rows(3), allTime: { input: 500000, costUSD: 40 } }, Guardian: { sessions: 3, daily: [], allTime: { input: 700000, costUSD: 50 } } } } },
    metaFor: (id) => ({ id, tag: id, displayName: id, hue: "#fff" }), openOverlay: (t, node) => { p.world.shown = node; }, closeOverlay() {}, jumpTo() {}, openLists() {}, openReleases() {},
    ...extra,
  });
  p.world.REGISTERED_IDS = Object.fromEntries(p.world.PROJECTS.map((x) => [x.id, true]));
  p.world.LIVE_PROJECTS = p.world.PROJECTS;
  p.world.svgEl = (tag, attrs) => { const n = p.world.el(tag, attrs); Object.defineProperty(n, "lastChild", { get: () => n.kids[n.kids.length - 1] || null }); return n; };
  p.world.sparkSvg = () => { p.world.sparks++; return new Node("svg"); };
  for (const name of ["day-key", "burn-rate", "probe-age", "backlog-words", "milestone-words"]) p.run(cut(name));
  for (const name of ["activatable", "totalIn", "totalTok", "fmtTok", "fmtUSD", "fmtCount", "countUp", "inFilter", "isWithheld", "byDayFor", "backfillFor", "queuedFor", "queuePrivate", "waitingFor", "closedFor", "auditOf", "auditFor", "auditDated", "missingCards", "uncounted", "cardGap", "goneKey", "healthTip", "estimateWords", "ageDays", "oldestOpenOf", "oldestOpenFor", "staleFor",
    "gatesOf", "backlogCountOf", "deferredCountFor", "stalledSince", "stoppedWords", "reviewWords", "meanTip", "withheldIds", "privateNote", "notCollected", "dayPending", "missedNote", "noUsage", "dayWord", "dayGap", "frozenOn", "shortDay", "frozenTag", "frozenNote", "verText", "verdictColor", "completionColor", "listRowHead", "arcGauge", "keyRow", "coreMetric", "coreRows", "coreUnit", "nameSwatch", "spotlightRow", "renderTotals", "openStats", "openCoreBig", "openRadarBig", "buildListRow", "buildInner"]) p.run(fnText(name));
  p.world.buildFlow = () => new Node("div"); p.world.radarSvg = () => ({ svg: new Node("svg") });
  return p;
};
// the stats view as label and figure
const statsOf = (p, filter) => {
  p.world.FILTER = filter; p.world.sparks = 0; p.run("openStats()");
  const out = {}, seen = p.world.shown.all();
  for (const n of seen) if (n.className === "blabel" && n.parentNode.querySelector(".bnum")) out[n.textContent] ??= n.parentNode.querySelector(".bnum").textContent;
  return { ...out, bars: seen.filter((n) => n.className === "meterrow" && /tok$/.test(n.title)).length, sparks: p.world.sparks };
};

// 40. A project whose daily rows are withheld prints private for every day figure.
await group("private day figures", () => {
  const p = boardOf({});
  const tiles = (filter) => { p.world.FILTER = filter; p.run("renderTotals(LAST.usage, LAST.statuses)"); return p.world.TOT.map((c) => c.n.textContent); };
  const day = (t) => [t[0], t[1], t[2], t[5]].join();
  const open = tiles("Gnosis");
  check(open[0] === "10.0ktok" && open[1] === "$3.00est" && /0%$/.test(open[2]) && open[5] === "$300.00/1M", "an open project prints its day figures (" + open.join() + ")");
  check(/ \$3\.00 today$/.test(p.world.document.title), "in the tab title too (" + p.world.document.title + ")");
  const held = tiles("Guardian");
  check(day(held) === "private,private,private,private", "a withheld one prints private (" + day(held) + ")");
  check(/^700\.0k/.test(held[3]) && /^\$50\.00/.test(held[4]), "and keeps its all-time figures (" + held[3] + ", " + held[4] + ")");
  check(/ private today$/.test(p.world.document.title), "its tab title says private (" + p.world.document.title + ")");
  check(day(tiles("Gnosis")) === day(open), "and going back brings the figures back");
  // a count still running when the wheel turns must not write over the word
  const frames = [];
  Object.assign(p.world, { REDUCED: false, requestAnimationFrame: (fn) => frames.push(fn) });
  p.world.TOT.forEach((c) => { c.n.__cu = null; });
  tiles("Gnosis"); const after = () => { for (let t = 1; frames.length && t < 9000; t += 400) frames.splice(0).forEach((fn) => fn(t)); };
  tiles("Guardian"); after();
  check(day(p.world.TOT.map((c) => c.n.textContent)) === "private,private,private,private", "a count left running does not replace it");
  Object.assign(p.world, { REDUCED: true, requestAnimationFrame() {} });
  const names = ["tokens today", "cost today", "vs past week", "tokens this week", "cost this week", "burn rate today"];
  const mine = statsOf(p, "Gnosis"), theirs = statsOf(p, "Guardian");
  check(mine["tokens today"] === "10.0ktok" && mine["cost this week"] === "$21.00est" && mine.bars === 7 && mine.sparks === 2, "the stats view of an open project has its numbers, bars and curves (" + JSON.stringify(mine) + ")");
  check(names.every((n) => theirs[n] === "private") && theirs.bars === 0 && theirs.sparks === 0, "a withheld one has private, no bars and no curves (" + JSON.stringify(theirs) + ")");
  const week = p.world.shown.all().find((n) => n.className === "blabel" && n.textContent === "tokens this week").parentNode;
  check(/cache reads and cache writes/.test(week.title + week.querySelector(".bnum").title + week.all().map((n) => n.title).join()), "the week's tokens say that they hold the cache too");
  check(/^700\.0k/.test(theirs["all-time tokens"]) && /^\$50\.00/.test(theirs["all-time cost"]), "and its all-time figures");
  check([TIP_LIST.tokensToday, TIP_LIST.costToday].every((t) => /private daily figures are not counted/.test(t) && !/Guardian|Skylight/.test(t)), "both today tooltips say what is not counted and name nobody");
});

// 41. The stats view of one project counts that project's findings.
await group("stats for one project", () => {
  const seen = (d) => [{ id: "x", firstSeen: d }];
  const p = boardOf({
    Gnosis: { barRaise: { actionsOpen: 1, actionsClosed: 107, openFindings: seen("2026-12-13") }, audit: { findings: { low: 6 } } },
    Rising: { barRaise: { actionsOpen: 0, actionsClosed: 160 } },
  });
  p.world.LAST.queue = { queued: { Gnosis: 2 }, waiting: { Gnosis: 4 } };
  const all = statsOf(p, "ALL"), gnosis = statsOf(p, "Gnosis"), rising = statsOf(p, "Rising");
  check(all["findings closed"] === "267" && gnosis["findings closed"] === "107" && rising["findings closed"] === "160", "closed findings follow the choice (" + [all, gnosis, rising].map((s) => s["findings closed"]) + ")");
  check(gnosis["oldest open finding"] === "10d" && gnosis["nightly audit findings"] === "6" && gnosis["waiting on Kane"] === "4", "a project with an open finding, an audit and a wait shows them (" + JSON.stringify(gnosis) + ")");
  check(!("oldest open finding" in rising) && !("nightly audit findings" in rising) && !("waiting on Kane" in rising), "one with none leaves them out (" + JSON.stringify(rising) + ")");
  check(!/since the previous/.test(TIP_LIST.closed) && /to date/.test(TIP_LIST.closed), "the closed tooltip calls it a running total (" + TIP_LIST.closed + ")");
});

// The queue feed is private, so a count of none beside "live" was false when it did not answer.
await group("a queue feed that did not answer", () => {
  const p = boardOf({ Everything: {}, Gnosis: { barRaise: { actionsOpen: 1 } }, Guardian: {}, Rising: { barRaise: { actionsOpen: 0 } } });
  const cell = () => { const got = statsOf(p, "ALL").queued; return got + ": " + p.world.shown.all().find((n) => n.className === "blabel" && n.textContent === "queued").parentNode.title; };
  for (const name of ["queueItemsFor", "renderQueueTab", "openLists"]) p.run(fnText(name));
  const tab = (id) => { p.run("openLists('queue', '" + id + "')"); return p.world.shown.querySelector(".list-body").textContent; };
  check(/^private: /.test(cell()) && /^Work-queue detail is private/.test(tab("Rising")), "a private answer keeps its word and its note (" + cell() + ")");
  p.world.LAST.queue = null;
  check(cell() === "--: the work-queue feed did not answer", "no answer is two hyphens, and the title says why (" + cell() + ")");
  check(tab("Rising") === "the work-queue feed did not answer" && tab("ALL") === tab("Rising"), "the Queued list says it too, and not that nothing is here (" + tab("Rising") + ")");
  p.world.LAST.queue = { queued: {}, items: [] };
  check(/^0: .*\(live\)$/.test(cell()) && tab("Rising") === "nothing here for Rising", "a feed that came with no rows is a true 0 (" + cell() + "; " + tab("Rising") + ")");
});

// The stats view prints a count with a comma at each thousand, as it prints its dollars. It read
// 18966 sessions beside $122,805.
await group("counts in the stats view", () => {
  const p = boardOf({ Gnosis: { barRaise: { actionsOpen: 1, actionsClosed: 2104 } } });
  p.world.LAST.usage.projects.Gnosis.sessions = 18963;
  const all = statsOf(p, "ALL"), one = statsOf(p, "Guardian");
  check(all["transcripts logged"] === "18,966" && all["findings closed"] === "2,104", "a count past 999 has its comma (" + all["transcripts logged"] + ", " + all["findings closed"] + ")");
  check(one["transcripts logged"] === "3" && all["review actions open"] === "1", "a small count is as it was (" + one["transcripts logged"] + ", " + all["review actions open"] + ")");
  for (const [n, want] of [[999, "999"], [999.6, "1,000"], [1234567, "1,234,567"], [0, "0"], [null, "0"], [NaN, "0"]])
    check(p.run("fmtCount(" + n + ")") === want, n + " prints " + want + " (" + p.run("fmtCount(" + n + ")") + ")");
  check(!/String\(Math\.round\(n\)\)/.test(fnText("openStats")), "no cell of the stats view prints a count its own way");
});

// The bottom row of the stats view gives each cell the room its figure needs. The word private
// under queued, at the size of a figure, ran ten pixels short of the age in the next cell.
await group("room in the stats row", () => {
  const p = boardOf({});
  p.world.FILTER = "ALL"; p.run("openStats()");
  const label = p.world.shown.all().find((n) => n.className === "blabel" && n.textContent === "queued");
  const row = label.parentNode.parentNode, cells = row.kids;
  check(label.parentNode.querySelector(".bnum").textContent === "private", "the queued cell holds the word");
  check(/display:flex/.test(row.style.cssText) && /flex-wrap:wrap/.test(row.style.cssText) && /gap:28px/.test(row.style.cssText), "the row keeps its gap and can take a second line (" + row.style.cssText + ")");
  check(cells.length >= 3 && cells.every((c) => /min-width:min-content/.test(c.style.cssText) && !/min-width:\d/.test(c.style.cssText)), "no cell can be narrower than what it holds (" + cells[0].style.cssText + ")");
  check(cells.every((c) => /flex:1 0 120px/.test(c.style.cssText)), "each starts at 120 pixels, shares what is left, and does not shrink");
  check(cells.every((c) => /white-space:nowrap/.test(c.querySelector(".bnum").style.cssText || "")), "a figure stays on one line, so its cell takes its whole width");
});

const cardOf = (p, id) => { p.world.SEL = p.world.CYCLE.indexOf(id); return p.run("buildInner()"); };
const chipOf = (card, key) => card.querySelectorAll(".chip").find((c) => c.kids[0] && c.kids[0].className === "k" && c.kids[0].textContent === key);
const today = daysBack("2026-12-23", 0);

// The collector holds a withheld project's all-time total for a month and stamps the day it was
// moved. The page printed it as the figure of now, and said it still counted every day.
await group("a held all-time total", () => {
  const p = boardOf({}), projects = p.world.LAST.usage.projects;
  p.world.LAST.usage.dailyCurvesWithheld = ["Guardian", "Rising"];
  projects.Rising = { sessions: 1, daily: [], allTime: { input: 100, costUSD: 1 } }; // no stamp
  projects.Guardian.asOf = "2026-11-30";
  const tiles = (id) => { p.world.FILTER = id; p.run("renderTotals(LAST.usage, LAST.statuses)"); return p.world.TOT.slice(3, 5).map((c) => c.l.textContent + ": " + c.n.parentNode.title); };
  const [tok, cost] = tiles("Guardian");
  check(/^all-time to Nov 30 \(Guardian\): /.test(tok) && /^all-time cost to Nov 30 \(Guardian\): /.test(cost), "its two tiles say the day they count to (" + tok + "; " + cost + ")");
  check(tiles("ALL").every((t) => /^all-time( cost)?: .*; counted only to the date shown: Guardian 2026-11-30 · click/.test(t)), "all projects' titles name it and its day, and keep their labels (" + tiles("ALL") + ")");
  check(tiles("Rising").every((t) => /^all-time( cost)? \(Rising\): /.test(t) && !/counted only/.test(t)), "one with no stamp says nothing of a day (" + tiles("Rising") + ")");
  check(tiles("Gnosis").every((t) => /^all-time( cost)? \(Gnosis\): /.test(t) && !/counted only/.test(t)), "nor does an open one (" + tiles("Gnosis") + ")");
  const card = (id) => cardOf(p, id).querySelector(".list-sub").textContent, word = (id) => cardOf(p, id).querySelector(".usage-line").querySelector("b").title;
  check(/The all-time total above counts every day to Nov 30\.$/.test(card("Guardian")) && /all-time total counts them to 2026-11-30$/.test(word("Guardian")), "its card says the same twice (" + card("Guardian") + "; " + word("Guardian") + ")");
  check(/still counts every day\.$/.test(card("Rising")) && /still counts them$/.test(word("Rising")), "and one with no stamp keeps its sentence (" + card("Rising") + ")");
  const mine = statsOf(p, "Guardian");
  check(/^\$50\.00/.test(mine["all-time cost to Nov 30"]) && /^700\.0k/.test(mine["all-time tokens to Nov 30"]), "the stats view carries the day too (" + JSON.stringify(mine) + ")");
  statsOf(p, "ALL");
  check(p.world.shown.all().filter((n) => /; counted only to the date shown: Guardian 2026-11-30$/.test(n.title)).length === 2, "and all projects' two cells there name it in their titles");
});

// From midnight Central to the first collection the feed holds nothing for today. The board printed
// 0 tokens, $0.00, and a fall of 100 percent.
await group("a day not collected yet", () => {
  const p = boardOf({ Gnosis: { completion: { pct: 55 } } });
  p.run(fnText("buildMsub")); p.run(fnText("updateGhost")); p.run(cut("chart-words"));
  const tiles = (id) => { p.world.FILTER = id; p.run("renderTotals(LAST.usage, LAST.statuses)"); return [0, 1, 2, 5].map((i) => p.world.TOT[i].n.textContent).join(); };
  const before = tiles("ALL");
  check(/^10\.0ktok,\$3\.00est,.*0%,\$300\.00\/1M$/.test(before), "a collected day has its figures (" + before + ")");
  const collected = (usage) => { const held = p.world.LAST.usage; p.world.LAST.usage = usage; tiles("ALL"); p.world.LAST.usage = held; return p.world.TOT[7].n.parentNode.title; };
  const lastTips = [p.world.LAST.usage, null, p.world.LAST.usage].map(collected).join("; ");
  check(lastTips === [TIP_LIST.lastCollected, "usage did not load", TIP_LIST.lastCollected].map((t) => t + " \u00b7 click for the full stats view").join("; "), "the last collected tile's usual title gives way while no feed is in, and returns with it (" + lastTips + ")");
  p.w.now = Date.parse("2026-12-24T06:10:00Z"); // ten past midnight, over a feed made the noon before
  check(tiles("ALL") === "--,--,--,--" && tiles("Gnosis") === "--,--,--,--", "past midnight the four day tiles print two hyphens (" + tiles("ALL") + ")");
  check(/today not collected yet$/.test(p.world.document.title), "the tab title says why (" + p.world.document.title + ")");
  const tips = (id) => { tiles(id); return [0, 1, 2, 5].map((i) => p.world.TOT[i].n.parentNode.title); }, click = " \u00b7 click for the full stats view";
  const usual = [TIP_LIST.tokensToday, TIP_LIST.costToday, TIP_LIST.vsYesterday, TIP_LIST.burnRate].map((t) => t + click).join("; ");
  p.world.TOT[5].n.parentNode.title += "  |  biggest mover"; // as the enrichment script leaves it
  check(tips("ALL").join("; ") === Array(4).fill("today is not collected yet" + click).join("; ") + "  |  biggest mover", "so do the four tiles' titles, and the line added to the last one stays (" + tips("ALL").join("; ") + ")");
  check(p.world.TOT[5].n.parentNode.dataset.baseTitle === "today is not collected yet" + click, "the enrichment adds to the same words");
  check(tips("Guardian").join("; ") === usual + "  |  biggest mover", "a withheld project's keep the usual words (" + tips("Guardian").join("; ") + ")");
  check(tiles("Guardian") === "private,private,private,private", "a withheld project is still private (" + tiles("Guardian") + ")");
  tiles("ALL");
  check(/^1\.20M/.test(p.world.TOT[3].n.textContent), "the all-time tile keeps its figure (" + p.world.TOT[3].n.textContent + ")");
  const all = statsOf(p, "ALL");
  check(["tokens today", "cost today", "vs past week", "burn rate today"].every((n) => all[n] === "--"), "the stats view prints them for the day (" + JSON.stringify(all) + ")");
  check(all["tokens this week"] === "60.0ktok" && all["cost this week"] === "$18.00est" && all.sparks === 2, "and keeps the week, which has six days in it already");
  const why = (label) => p.world.shown.all().find((n) => n.className === "blabel" && n.textContent === label).parentNode.title;
  check(why("burn rate today") === "today is not collected yet" && /last 7 days/.test(why("tokens this week")) && /last 7 days/.test(why("cost this week")), "its burn rate's title says why, and the week's titles stay (" + why("burn rate today") + ")");
  const dayCells = ["tokens today", "cost today", "vs past week"];
  check(dayCells.every((n) => why(n) === "today is not collected yet"), "the three day cells beside it say why too (" + dayCells.map(why).join("; ") + ")");
  check(why("last collected") === TIP_LIST.lastCollected && /^one for each session/.test(why("transcripts logged")), "and the cells that count no day keep their own titles (" + why("last collected") + "; " + why("transcripts logged") + ")");
  const bar = p.world.shown.querySelectorAll(".meterrow").filter((n) => /^2026-/.test(n.title)).slice(0, 2).map((n) => n.title + " " + n.querySelector(".mval").textContent);
  check(bar.join("; ") === "2026-12-24 · not collected yet --; 2026-12-23 · 10.0k tok 10.0k", "today's bar says it, and yesterday's keeps its figure (" + bar.join("; ") + ")");
  const card = (id) => cardOf(p, id), top = (id) => card(id).querySelector(".usage-line").textContent;
  check(/^today -- \/ all-time /.test(top("ALL")) && /^today -- \/ all-time /.test(top("Gnosis")) && /^today private \/ /.test(top("Guardian")), "the card's line agrees (" + top("ALL") + "; " + top("Guardian") + ")");
  check(card("Gnosis").querySelector(".pdot").title === "today is not collected yet", "its dot does not call the project quiet");
  check(p.run("buildMsub('Gnosis')").textContent === "today -- · 55% done", "so does the strip (" + p.run("buildMsub('Gnosis')").textContent + ")");
  check(p.run("stripLabel({ displayName: 'Gnosis' }, false, null, 55)") === "Gnosis, today not collected yet, 55% complete", "whose spoken label says it in words");
  const side = { g: new Node("div"), dot: new Node("i"), nm: new Node("b"), tk: new Node("b"), dir: 1 };
  p.world.side = side; p.run("updateGhost(side, 2)");
  check(side.tk.textContent === "-- today · 55% done", "and the card beside the wheel (" + side.tk.textContent + ")");
  p.world.FILTER = "ALL"; p.run("openCoreBig()");
  check(/today is not collected yet/.test(p.world.shown.textContent) && !/burned/.test(p.world.shown.textContent), "the enlarged core does not say nothing was burned");
  const big = (view) => { p.world.VIEW = view; p.run("openCoreBig()"); p.world.VIEW = "flow"; return p.world.shown.querySelectorAll("text").find((n) => n.getAttribute("font-size") === "34").textContent; };
  check(["flow", "cost", "cache"].every((v) => big(v) === "--"), "its centre is two hyphens in the three views that count a day (" + ["flow", "cost", "cache"].map(big) + ")");
  p.world.FILTER = "Guardian"; check(big("flow") === "--", "whoever is on the wheel, since it shows every project (" + big("flow") + ")"); p.world.FILTER = "ALL";
  p.world.LAST.statuses.Gnosis.barRaise = { actionsOpen: 9 };
  check(big("health") === "9", "and the findings view keeps its count (" + big("health") + ")");
  // the findings rows come from the cards, so they are drawn on a day with no usage in hand
  const row = () => { big("health"); return p.world.shown.querySelector(".ksub").textContent; };
  check(/ \u00b7 today --/.test(row()) && !/\$0\.00/.test(row()), "whose rows print no cost for the day (" + row() + ")");
  const heldUsage = p.world.LAST.usage; p.world.LAST.usage = null;
  check(/ \u00b7 today --/.test(row()) && !/\$0\.00/.test(row()), "nor when usage never loaded (" + row() + ")");
  p.world.LAST.usage = heldUsage; p.world.LAST.statuses.Guardian = { barRaise: { actionsOpen: 20 } };
  check(/ \u00b7 today private/.test(row()) && !/\$0\.00/.test(row()), "and a withheld project's row says its day is private (" + row() + ")");
  delete p.world.LAST.statuses.Guardian;
  p.world.LAST.usage.generatedAt = "2026-12-24T06:05:00Z";
  check(/ \u00b7 \$0\.00 est today/.test(row()), "a feed made after midnight gives a true zero (" + row() + ")");
  delete p.world.LAST.statuses.Gnosis.barRaise;
  check(tips("ALL").join("; ") === usual + "  |  biggest mover", "and the tiles' titles are the usual ones again (" + tips("ALL").join("; ") + ")");
  check(tiles("ALL") === "0tok,$0.00est,\u25bc 100%,--", "a feed made after midnight with no use in it is a true zero, with no burn rate (" + tiles("ALL") + ")");
  check(big("flow") === "0" && big("cost") === "$0.00", "so is the enlarged core's (" + big("flow") + ", " + big("cost") + ")");
  const idle = statsOf(p, "ALL");
  check(idle["tokens today"] === "0tok" && idle["burn rate today"] === "--", "the stats view says the same (" + JSON.stringify(idle) + ")");
  p.world.side = side; p.world.LAST.statuses.Rising = { completion: { pct: null } }; p.run("updateGhost(side, 4)");
  check(side.tk.textContent === "0 today", "a card with no completion score prints none beside the wheel (" + side.tk.textContent + ")");
});

// A collector that stops over more than one midnight leaves whole days out, and the board printed
// each as a day of 0 tokens. The feed here was made two days before the board is read.
await group("whole days not collected", () => {
  const p = boardOf({});
  p.w.now = Date.parse("2026-12-25T18:00:00Z");
  p.world.LAST.usage.projects.Gnosis.daily = p.world.LAST.usage.projects.Gnosis.daily.filter((d) => d.d !== "2026-12-21");
  const all = statsOf(p, "ALL");
  const bars = p.world.shown.querySelectorAll(".meterrow").filter((n) => /^2026-/.test(n.title)).map((n) => n.title.slice(5) + " " + n.querySelector(".mval").textContent);
  check(bars.slice(0, 5).join("; ") === "12-25 \u00b7 not collected yet --; 12-24 \u00b7 not collected yet --; 12-23 \u00b7 10.0k tok 10.0k; 12-22 \u00b7 10.0k tok 10.0k; 12-21 \u00b7 0 tok 0", "a missed day says so, and a day before the stamp with no row is still a true zero (" + bars.join("; ") + ")");
  const tip = (label) => p.world.shown.all().find((n) => n.className === "blabel" && n.textContent === label).parentNode.title;
  check(all["tokens this week"] === "40.0ktok" && ["tokens this week", "cost this week"].every((n) => /; 1 day not collected$/.test(tip(n))), "the week's two sums say how many whole days they miss (" + tip("tokens this week") + "; " + tip("cost this week") + ")");
  // an estimate is a figure for its day
  p.world.LAST.backfill = { totals: { perDay: [{ d: "2026-12-24", tok: 500, cost: 2 }] } };
  statsOf(p, "ALL");
  check(p.world.shown.querySelectorAll(".meterrow").some((n) => n.title === "2026-12-24 \u00b7 500 tok"), "a missed day with an estimate prints it");
  p.world.LAST.backfill = null;
  p.w.now = Date.parse("2026-12-24T18:00:00Z"); statsOf(p, "ALL");
  check(!/not collected/.test(tip("tokens this week") + tip("cost this week")), "with today alone missing the sums say nothing more (" + tip("tokens this week") + ")");
  check(p.run("notCollected('2026-12-24')") === true && p.run("notCollected('2026-12-23')") === false, "the day the feed was made on is a collected one");
  p.w.now = Date.parse("2026-12-27T18:00:00Z");
  check(p.run("missedNote(7)") === "; 3 days not collected", "three whole days are counted, today not among them (" + p.run("missedNote(7)") + ")");
  Object.assign(p.world, { STRIP: {}, stripIsGrid: () => true, setMiniCenter() {}, stripStops() {} });
  p.run(cut("chart-words")); for (const name of ["smoothPath", "renderStrip"]) p.run(fnText(name));
  const spark = (iso, id) => { p.w.now = Date.parse(iso); p.run("renderStrip()"); return p.world.STRIP[id].svg.querySelector("title").textContent; };
  check(["ALL", "Gnosis"].every((id) => spark("2026-12-25T18:00:00Z", id) === TIP_LIST.spark + "; 1 day not collected"), "the strip's curve says how many of its days are missing (" + spark("2026-12-25T18:00:00Z", "Gnosis") + ")");
  check(spark("2026-12-24T18:00:00Z", "Gnosis") === TIP_LIST.spark && !/not collected/.test(spark("2026-12-25T18:00:00Z", "Guardian")), "and nothing more with today alone missing, or for a withheld project");
});

// With no usage feed and no statuses on the first load the board drew every figure as a zero.
await group("a first load with nothing in it", () => {
  const p = boardOf({}, { STRIP: {}, getComputedStyle: () => ({ display: "grid" }), stripStops() {}, setMiniCenter() {}, W: 640, H: 130, MID: 58, AMP: 48 });
  p.run(cut("chart-words")); p.run(cut("strip-order"));
  for (const name of ["smoothPath", "buildFlow", "buildMsub", "updateGhost", "renderStrip"]) p.run(fnText(name));
  Object.assign(p.world, { setMiniCenter() {}, stripStops() {} });
  // the file of estimates can come when usage does not, and is no measured total
  const empty = { statuses: {}, usage: null, queue: { private: true }, backfill: { totals: { estTokens: 900, estCostUSD: 7, perDay: [{ d: "2026-12-20", tok: 900, cost: 7 }] } } };
  const words = (n) => n.textContent + " | " + n.all().map((k) => k.title).join(" | ");
  const zero = /\b0 ?tok|\$0\.00|measured 0|today 0|\b0 open|not collected|\b900\b/;
  for (const backfill of [null, empty.backfill]) {
    p.world.LAST = { ...empty, backfill }; p.world.TOT = null; p.world.STRIP = {}; p.world.$("totals").textContent = "";
    p.world.FILTER = "ALL"; p.run("renderTotals(LAST.usage, LAST.statuses)");
    const tiles = p.world.TOT.map((c) => c.n.textContent);
    check(tiles.join() === "--,--,--,--,--,--,--,--", "every tile is two hyphens (" + tiles + ")");
    check([0, 1, 2, 3, 4, 5, 7].every((i) => /^usage did not load \u00b7 click/.test(p.world.TOT[i].n.parentNode.title)), "the titles of the seven that read the usage feed say why (" + p.world.TOT.map((c) => c.n.parentNode.title).join("; ") + ")");
    check(p.world.document.title === "dashboard \u00b7 usage did not load", "and so does the tab title (" + p.world.document.title + ")");
    const card = cardOf(p, "ALL");
    check(card.querySelector(".usage-line").textContent === "today -- / all-time --" && !zero.test(words(card)), "the card prints no zero (" + words(card) + ")");
    check(card.querySelectorAll(".gv").map((n) => n.textContent).join() === "--actions open" && card.querySelectorAll(".chip").some((c) => c.textContent === "found-- open"), "its open count is not called 0 (" + card.querySelectorAll(".gv").map((n) => n.textContent) + ")");
    check(/^the usage feed did not load/.test(card.querySelector(".flow").textContent) && !card.querySelector(".flow").querySelector("svg"), "a sentence stands where the chart would be (" + card.querySelector(".flow").textContent + ")");
    const one = cardOf(p, "Gnosis");
    check(one.querySelector(".usage-line").textContent === "today -- / all-time --" && one.querySelector(".pdot").title === "usage did not load", "one project's card agrees (" + words(one) + ")");
    const stats = statsOf(p, "ALL");
    check(["tokens today", "cost today", "vs past week", "all-time cost", "all-time tokens", "tokens this week", "cost this week", "burn rate today", "transcripts logged", "last collected"].every((n) => stats[n] === "--") && stats.bars === 0 && stats.sparks === 0, "the stats view has no figure, bar, or curve (" + JSON.stringify(stats) + ")");
    check(!zero.test(words(p.world.shown)), "and no title of its own that claims one (" + words(p.world.shown) + ")");
    const why = (label) => p.world.shown.all().find((n) => n.className === "blabel" && n.textContent === label).parentNode.title;
    const usageCells = ["tokens today", "cost today", "vs past week", "tokens this week", "cost this week", "burn rate today", "transcripts logged", "last collected"];
    check(usageCells.every((n) => why(n) === "usage did not load"), "the title of every cell that reads the usage feed says why (" + usageCells.map((n) => n + ": " + why(n)).join("; ") + ")");
    p.run("renderStrip()");
    const mini = p.world.STRIP.Gnosis.node;
    check(mini.querySelector(".mtok").textContent === "--" && mini.querySelector(".mtok").title === "usage did not load" && mini.querySelectorAll("path").length === 0, "the strip draws no flat line (" + words(mini) + ")");
    check(mini.getAttribute("aria-label") === "Gnosis, today unknown, usage did not load", "and says so aloud (" + mini.getAttribute("aria-label") + ")");
    p.world.$("core-title").textContent = "core"; p.run("openCoreBig()");
    check(/usage did not load/.test(p.world.shown.textContent) && !/burned|\b0\b/.test(p.world.shown.textContent), "the enlarged core says it too (" + p.world.shown.textContent + ")");
    p.world.VIEW = "health"; p.run("openCoreBig()"); p.world.VIEW = "flow";
    check(/--FINDINGS OPEN/.test(p.world.shown.textContent) && /the project cards did not load/.test(p.world.shown.textContent) && !/no open findings|\b0\b|no status card/.test(p.world.shown.textContent), "and with no card in, the findings view claims no count of none (" + p.world.shown.textContent + ")");
  }
  // the notice is for a feed that came with nothing in it
  for (const name of ["buildFilters", "renderBand", "renderTicker", "renderCore", "renderRadar", "renderLensGrid", "keepFocus"]) p.world[name] = () => {};
  p.world.DATA_SIG = null; p.world.dataSig = () => "x"; p.run(fnText("renderAll"));
  const notice = (usage) => { p.world.LAST = { ...empty, backfill: null, usage }; p.run("renderAll()"); return p.world.$("collector-notice").style.display; };
  check(notice(null) === "none", "a feed that did not arrive does not say that none was collected");
  check(notice({ generatedAt: "2026-12-23T17:00:00Z", projects: {} }) === "block", "one that came with no project does");
  check(notice({ generatedAt: "2026-12-23T17:00:00Z", projects: { Gnosis: {} } }) === "none", "and one with a project does not");
});

// Nothing audits a paused or retired project, so its last findings could never leave the band.
await group("audits that still run", () => {
  const audited = (low, medium, day) => ({ audit: { latestReportAt: day + "T06:14:37Z", findings: { critical: 0, high: 0, medium, low } }, barRaise: { actionsOpen: 0, actionsClosed: 1 } });
  const p = boardOf({ Gnosis: audited(1, 0, "2026-12-23"), Everything: { ...audited(0, 2, "2026-09-22"), paused: { since: "2026-09-22" } }, Rising: audited(4, 0, "2026-08-31") });
  p.world.PROJECTS.find((x) => x.id === "Rising").retired = "2026-08-31";
  const total = (id) => p.run("(auditFor('" + id + "') || {}).total");
  check(total("ALL") === 1, "all projects count the running one's findings alone (" + total("ALL") + ")");
  check(total("Everything") === 2 && total("Rising") === 4 && total("Gnosis") === 1, "each project's own view keeps its count");
  check(/ \+ 1 audit$/.test(chipOf(cardOf(p, "ALL"), "found").textContent) && statsOf(p, "ALL")["nightly audit findings"] === "1", "the found chip and the stats view agree (" + chipOf(cardOf(p, "ALL"), "found").textContent + ")");
  p.run(cut("focus-keep")); p.run(cut("band")); p.world.FILTER = "ALL"; p.run("bandNums()");
  const num = p.world.$("band-nums").kids.find((n) => /audit$/.test(n.textContent));
  check(num.textContent === "1audit" && num.querySelector(".bn-v").style.color === "#00d68f" && /paused and retired projects are not counted/.test(num.title), "so does the band, whose title says who is left out (" + num.textContent + ", " + num.title + ")");
  p.run(fnText("findingAges")); p.run(fnText("sevColor"));
  const row = (id) => { p.world.s = p.world.LAST.statuses[id]; p.world.who = p.world.metaFor(id); return p.run("buildListRow('found', who, s)").textContent; };
  check(/2 medium, 0 low \(paused since 2026-09-22, last audited 2026-09-22\)/.test(row("Everything")) && /4 low \(retired 2026-08-31, last audited 2026-08-31\)/.test(row("Rising")), "a stopped project's row in the list gives the day of its last audit (" + row("Everything") + "; " + row("Rising") + ")");
  check(/1 low(?! \()/.test(row("Gnosis")), "a running one's does not (" + row("Gnosis") + ")");
  // A count from an audit that stopped read as last night's: green, and with no date.
  const bandOf = (id) => { p.world.FILTER = id; p.run("bandNums()"); const n = p.world.$("band-nums").kids.find((k) => /audit/.test(k.textContent)); return { text: n.textContent, hue: n.querySelector(".bn-v").style.color, title: n.title }; };
  const statTip = (id) => { statsOf(p, id); return p.world.shown.all().find((n) => n.className === "blabel" && n.textContent === "nightly audit findings").parentNode.title; };
  const tips = (id) => [bandOf(id).title, chipOf(cardOf(p, id), "found").title, statTip(id)];
  check(tips("Gnosis").every((t) => /, audited 2026-12-23/.test(t)), "one project's three titles give the day of its audit (" + tips("Gnosis").join("; ") + ")");
  check(tips("ALL").every((t) => /, oldest audit 2026-12-23/.test(t)), "all projects' give the oldest among the running ones (" + tips("ALL").join("; ") + ")");
  check(tips("Everything").every((t) => /, audited 2026-09-22/.test(t)) && bandOf("Everything").text === "2audit", "a paused project's own view gives its last day, and its label stays (" + bandOf("Everything").text + ")");
  const cards = p.world.LAST.statuses, zero = (day) => { cards.Gnosis = audited(0, 0, day); return bandOf("ALL"); };
  for (const day of ["2026-12-23", "2026-12-21"]) check(zero(day).text === "0audit" && zero(day).hue === "#00d68f", "a zero from " + day + " is green, since one night can be missed (" + zero(day).text + ")");
  for (const [day, age] of [["2026-12-20", "3d old"], ["2026-12-13", "10d old"]]) check(zero(day).text === "0audit, " + age && zero(day).hue === "var(--fg-3)", "one from " + day + " is grey and gives its age (" + zero(day).text + ", " + zero(day).hue + ")");
  cards.Guardian = audited(0, 0, "2026-12-23");
  check(/oldest audit 2026-12-13/.test(bandOf("ALL").title) && bandOf("ALL").text === "0audit, 10d old" && bandOf("Guardian").text === "0audit", "one late project among fresh ones is enough, and the fresh one's view is not late (" + bandOf("ALL").text + ")");
  zero("2026-12-23"); delete cards.Guardian.audit.latestReportAt;
  check(bandOf("ALL").text === "0audit, undated" && /, 1 with no audit date/.test(bandOf("ALL").title) && bandOf("ALL").hue === "var(--fg-3)" && /, no audit date/.test(bandOf("Guardian").title), "a count with no date is grey and says so (" + bandOf("ALL").text + "; " + bandOf("Guardian").title + ")");
  p.world.LAST.statuses = { Rising: audited(4, 0, "2026-08-31") };
  check(p.run("auditFor('ALL')") === null, "with none still audited, all projects have no count");
});

// 42. The recycled gauge counts cache writes on both cards.
await group("the recycled gauge", () => {
  const p = boardOf({}), gauge = (id) => cardOf(p, id).querySelectorAll(".gv").map((n) => n.textContent).find((t) => /ctx recycled/.test(t));
  p.world.LAST.usage.projects.Gnosis.daily = [{ d: today, input: 0, cacheRead: 90, cacheWrite: 10 }];
  check(gauge("Gnosis") === "90%ctx recycled" && gauge("ALL") === "90%ctx recycled", "90 read and 10 written is 90 percent (" + gauge("Gnosis") + ", " + gauge("ALL") + ")");
});

// 43. A milestone may be a bare string, and prints in all three places.
await group("milestones", () => {
  const note = "v0.5 shipped; no numbered milestone follows (spec section 5)";
  const p = boardOf({ Gnosis: { milestone: note }, Rising: { milestone: { id: "M6", label: "Art Integration", status: "in-progress" } }, Guardian: { milestone: null } });
  const chip = (id) => chipOf(cardOf(p, id), "milestone");
  check(chip("Gnosis") && chip("Gnosis").textContent === "milestonev0.5 shipped" && chip("Gnosis").title.includes(note), "a string has its chip, with all of it in the tooltip (" + (chip("Gnosis") || {}).title + ")");
  check(chip("Rising").textContent === "milestoneM6: Art Integration (in-progress)" && /: M6 Art Integration /.test(chip("Rising").title), "an object has its id, label and status (" + chip("Rising").textContent + ")");
  check(!chip("Guardian"), "none has no chip");
  const done = (id) => { p.world.s = p.world.LAST.statuses[id]; p.world.who = p.world.metaFor(id); const n = p.run("buildListRow('done', who, s)"); return n && n.textContent; };
  check(/milestone v0\.5 shipped$/.test(done("Gnosis")), "the To done row opens for a string alone (" + done("Gnosis") + ")");
  check(/milestone M6: Art Integration \(in-progress\)$/.test(done("Rising")) && done("Guardian") === null, "for an object, and not for none");
  p.run("openRadarBig()");
  check(/v0\.5 shipped/.test(p.world.shown.textContent) && /M6: Art Integration/.test(p.world.shown.textContent), "the enlarged radar's rows hold both");
  const long = p.run("fmtMilestone('" + "word ".repeat(20) + "', 32)");
  check(long.length <= 32 && /word\.\.\.$/.test(long), "a long label ends on a whole word inside its room (" + long + ")");
});

// 44. A backlog count that is part of a larger one says so.
await group("backlog of a larger one", () => {
  const items = (n) => Array.from({ length: n }, (_, i) => "row " + i);
  const p = boardOf({ Rising: { backlog: { count: 1, totalOpen: 23, items: items(1) } }, Gnosis: { backlog: { count: 5, items: items(5) } }, Everything: { backlog: { count: 0, totalOpen: 4, items: [] } }, Guardian: { backlog: { count: 0, items: [] } } });
  const chip = (id) => chipOf(cardOf(p, id), "queued").textContent;
  const row = (id) => { p.world.s = p.world.LAST.statuses[id]; p.world.who = p.world.metaFor(id); const n = p.run("buildListRow('backlog', who, s)"); return n && n.querySelector(".list-count").textContent; };
  check(chip("Rising") === "queued1 of 23 backlog" && row("Rising") === "1 of 23 in backlog, the active milestone's rows", "with a total, both are printed (" + chip("Rising") + "; " + row("Rising") + ")");
  check(chip("Gnosis") === "queued5 backlog" && row("Gnosis") === "5 in backlog", "without one, the count alone (" + chip("Gnosis") + "; " + row("Gnosis") + ")");
  check(chip("Everything") === "queued0 of 4 backlog" && /^0 of 4 in backlog/.test(row("Everything")), "a count of none keeps its chip and row while others are open (" + chip("Everything") + "; " + row("Everything") + ")");
  check(chip("Guardian") === "queuedprivate" && row("Guardian") === null, "and none at all has neither");
  check(chip("ALL") === "queuedprivate + 32 backlog", "All Projects sums every open row (" + chip("ALL") + ")");
});

// 45. The health view's core counts findings, and says findings.
await group("the health core", () => {
  const p = boardOf({ Everything: {}, Gnosis: { barRaise: { actionsOpen: 9 } }, Guardian: {}, Rising: {} });
  const big = (view) => { p.world.VIEW = view; p.world.$("core-title").textContent = "core"; p.run("openCoreBig()"); return p.world.shown; };
  const health = big("health"), row = () => p.world.shown.querySelector(".ksub").textContent;
  check(health.querySelectorAll("text").some((n) => n.textContent === "FINDINGS OPEN") && !/TOKENS/.test(health.textContent), "the enlarged core is labelled findings open");
  check(/^100% of the open findings · /.test(row()) && !/of today/.test(row()), "its share is of the open findings (" + row() + ")");
  check(/TOKENS TODAY/.test(big("flow").textContent) && /^100% of the published day · /.test(row()), "the token view keeps its words (" + row() + ")");
  const apart = (view) => big(view).querySelector(".keyrows").querySelectorAll(".list-meta").map((n) => n.textContent).join("; ");
  check(["flow", "cost", "cache"].every((v) => apart(v) === "not counted, daily figures private: Guardian"), "a line under the rows names the project whose day is not in the whole (" + apart("flow") + ")");
  check(apart("health") === "", "the findings view, which counts no day, has no such line (" + apart("health") + ")");
  const held = p.world.LAST.usage.dailyCurvesWithheld; p.world.LAST.usage.dailyCurvesWithheld = [];
  check(apart("flow") === "", "and with no day withheld there is none"); p.world.LAST.usage.dailyCurvesWithheld = held;
  check(/CACHE TODAY/.test(big("cache").textContent) && /EST COST TODAY/.test(big("cost").textContent), "so do the cache and cost views");
  const { Rising, ...short } = p.world.LAST.statuses; p.world.LAST.statuses = short;
  check(apart("health") === "no status card for Rising" && !/no status card/.test(apart("flow")), "with a card missing the findings view names it under its rows, and the others do not (" + apart("health") + "; " + apart("flow") + ")");
  p.world.LAST.statuses = { ...short, Rising, Gnosis: { barRaise: { actionsOpen: 0 } } };
  check(/0FINDINGS OPEN.*no open findings/.test(big("health").textContent) && !/burned/.test(p.world.shown.textContent), "with every card in and none open it says so (" + p.world.shown.textContent + ")");
  check(/% of the open findings\)/.test(fnText("renderCore")), "the small core's arcs say it too");
});

// 46. The enlarged radar's summary counts the projects the All Projects card counts.
await group("the radar summary", () => {
  const st = (health, open, pct) => ({ completion: { pct }, barRaise: { health, actionsOpen: open, verdict: "working" } });
  const p = boardOf({ Everything: st(99, 5, 100), Gnosis: st(80, 1, 50), Rising: st(70, 0, 60) });
  p.run("openRadarBig()");
  const chips = p.world.shown.querySelector(".gsummary").kids.map((n) => n.textContent), card = cardOf(p, "ALL").querySelectorAll(".gv").map((n) => n.textContent);
  check(card.includes("83mean health") && chips.includes("mean health 83"), "mean health agrees (" + chips + "; " + card + ")");
  check(card.includes("6actions open") && chips.includes("6 actions open") && chips.includes("3 working") && chips.includes("mean 70% complete"), "so do the open actions, the verdicts and the mean complete");
  const names = p.world.shown.querySelector(".keyrows").textContent;
  check(/Gnosis/.test(names) && !/Everything/.test(names), "the rows still leave this site out");

  // A project that stopped keeps its place in the averages and loses its place in the verdict counts.
  const over = boardOf({ Everything: st(99, 5, 100), Gnosis: { ...st(80, 1, 50), barRaise: { health: 80, verdict: "needs-attention" }, paused: { since: "2026-09-20" } }, Rising: { ...st(70, 0, 60), barRaise: { health: 70, verdict: "needs-attention" } } });
  over.world.PROJECTS.find((x) => x.id === "Rising").retired = "2026-10-12";
  over.world.PROJECTS.find((x) => x.id === "Guardian").usageOnly = true; // it has no card to miss
  over.run("openRadarBig()");
  const big = over.world.shown.querySelector(".gsummary").kids, small = cardOf(over, "ALL"), few = small.querySelector(".chips").kids;
  const counts = (list) => list.map((n) => n.textContent).filter((t) => /^\d+ (working|needs-attention|paused or retired)$/.test(t)).join();
  check(counts(big) === "1 working,2 paused or retired" && counts(few) === counts(big), "both panels count the verdicts of the running projects and how many are left out (" + counts(big) + "; " + counts(few) + ")");
  check([...big, ...few].filter((n) => /paused or retired$/.test(n.textContent)).every((n) => n.className === "chip" && /not in the counts/.test(n.title)), "that count is a plain chip that says why");
  const tips = [...big, ...small.querySelectorAll(".gauge")].filter((n) => /mean/.test(n.textContent)).map((n) => n.title);
  check(tips.join("; ") === ["completion", "health", "completion", "health"].map((w) => "average " + w + " of all 3 projects with a score, paused and retired included").join("; "), "the averages still take in all three, and say so (" + tips.join("; ") + ")");
  check(/health 80 · paused since 2026-09-20/.test(over.world.shown.querySelector(".keyrows").textContent) && /health 70 · retired 2026-10-12/.test(over.world.shown.querySelector(".keyrows").textContent), "each row of the enlarged radar says who stopped, and when");
});

// 47. The cost chart's sums are dollars.
await group("cost sums", () => {
  const p = boardOf({}, { W: 640, H: 130, MID: 58, AMP: 48 });
  p.world.window.ResizeObserver = null;
  p.world.LAST.backfill = { projects: { Gnosis: { perDay: [{ d: daysBack(today, 1), tok: 500, cost: 2 }] } } };
  p.run(cut("chart-words")); p.run(fnText("smoothPath")); p.run(fnText("buildFlow"));
  const line = (view) => { p.world.VIEW = view; const f = p.run("buildFlow('Gnosis', byDayFor('Gnosis'))"); return { sums: f.querySelector(".axis-note").kids[0], label: f.querySelector("svg").getAttribute("aria-label") }; };
  const cost = line("cost"), flow = line("flow");
  check(cost.sums.textContent === "7d $23.00 · 30d $44.00" && /dollars/.test(cost.sums.title), "the cost view prints dollars, estimates included (" + cost.sums.textContent + ", " + cost.sums.title + ")");
  check(/7 days \$23\.00, 30 days \$44\.00/.test(cost.label), "and its label says them (" + cost.label + ")");
  check(/^7d 70\.5k · 30d 140\.5k$/.test(flow.sums.textContent) && /token/.test(flow.sums.title), "the token view keeps its counts (" + flow.sums.textContent + ")");
  // The sums over every project leave out the ones whose daily rows are private, and say so.
  const every = (view) => { p.world.VIEW = view; const f = p.run("buildFlow('ALL', byDayFor('ALL'))"); return { sums: f.querySelector(".axis-note").kids[0], label: f.querySelector("svg").getAttribute("aria-label") }; };
  for (const view of ["flow", "cost", "cache"]) {
    const all = every(view), mine = line(view);
    check(/^7d \S+ · 30d \S+ · 1 private not counted$/.test(all.sums.textContent), "all projects' " + view + " sums count who is left out (" + all.sums.textContent + ")");
    check([all.sums.title, all.label].every((t) => /; projects with private daily figures are not counted$/.test(t) && !/Guardian/.test(t)), "their title and their spoken label say it, and name nobody (" + all.sums.title + "; " + all.label + ")");
    check(![mine.sums.textContent, mine.sums.title, mine.label].some((t) => /private/.test(t)), "one project's " + view + " chart says none of it (" + mine.sums.textContent + ")");
  }
  p.world.LAST.usage.dailyCurvesWithheld = [];
  check(!/private/.test(every("flow").sums.textContent + every("flow").sums.title), "and with nobody withheld, neither do all projects");
  p.world.LAST.usage.dailyCurvesWithheld = ["Guardian"];
  // a day under a dollar peaks at its own figure, never at the one dollar floor of the scale
  p.world.LAST.backfill = null;
  p.world.LAST.usage.projects.Gnosis.daily = [[0, 0.3, 0.4, 0.1], [1, 0.65, 0.2, 0.24]].map(([i, costUSD, gainUsd, ttlLossUsd]) => ({ d: daysBack(today, i), input: 1000, costUSD, cacheEff: { gainUsd, ttlLossUsd } }));
  const chart = (view) => { p.world.VIEW = view; return p.run("buildFlow('Gnosis', byDayFor('Gnosis'))"); };
  const note = chart("cost").querySelector(".axis-note").kids[1].textContent, wave = chart("flow"), tip = (cls) => /peak \$[\d.]+\/day/.exec(wave.querySelectorAll(".side-label").find((l) => l.classList.contains(cls)).title);
  check(note === "peak $0.65/day", "the cost note prints the busiest day (" + note + ")");
  check(String(tip("loss")) === "peak $0.24/day" && String(tip("gain")) === "peak $0.40/day", "so do the two cache titles (" + tip("loss") + ", " + tip("gain") + ")");
});

// The curve's scale starts at one finding, and that floor was printed as a peak.
await group("the health view's peak", () => {
  const p = boardOf({}, { W: 640, H: 130, MID: 58, AMP: 48 });
  p.run(cut("chart-words")); for (const name of ["smoothPath", "livePoint", "trendSeries", "buildHealth"]) p.run(fnText(name));
  const peak = (opens) => {
    p.world.LAST.trend = { rows: opens.map((open, i) => ({ d: daysBack("2026-12-23", opens.length - 1 - i), projects: { Gnosis: { open, closed: 1, health: 84 } } })) };
    const f = p.run("buildHealth('Gnosis')");
    return f.querySelector(".axis-note").kids[1].textContent + "; " + /peak .*$/.exec(f.querySelector("svg").getAttribute("aria-label"))[0];
  };
  const none = Array(30).fill(0);
  check(peak(none) === "peak 0 open; peak 0 open", "thirty days with none open peak at 0 (" + peak(none) + ")");
  p.world.PROJECTS.find((x) => x.id === "Rising").retired = "2026-10-12";
  p.world.LAST.trend = { rows: [{ d: "2026-12-23", projects: { Gnosis: { open: 0, audit: 2 }, Rising: { open: 0, audit: 3 } } }] };
  const audits = (id) => p.run("buildHealth('" + id + "')").querySelector(".axis-note").kids[0].textContent;
  check(audits("ALL") === "0 open · 2 from the nightly audit" && audits("Rising") === "0 open · 3 from the nightly audit", "all projects leave out a retired project's last audit, and its own view keeps it (" + audits("ALL") + "; " + audits("Rising") + ")");
  check(peak([...none.slice(1), 3]) === "peak 3 open; peak 3 open", "one day with three peaks at 3 (" + peak([...none.slice(1), 3]) + ")");
});

// The file's row for today is hours behind the cards, so one card printed 2 open beside 0 open.
await group("the health view's newest day", () => {
  const seen = [{ id: "a-01", firstSeen: "2026-12-20" }];
  const p = boardOf({}, { W: 640, H: 130, MID: 58, AMP: 48 });
  p.run(cut("chart-words")); for (const name of ["smoothPath", "livePoint", "trendSeries", "buildHealth"]) p.run(fnText(name));
  p.world.PROJECTS = p.world.PROJECTS.filter((x) => /Gnosis|Rising/.test(x.id));
  const row = (back, open) => ({ d: daysBack("2026-12-23", back), projects: { Gnosis: { open, closed: 110, health: 80 }, Rising: { open: 1, closed: 5, health: 60 } } });
  const draw = (id) => { const f = p.run("buildHealth('" + id + "')"); return { note: f.querySelector(".axis-note").kids[0], edge: f.querySelector(".axis-note").kids[2], label: f.querySelector("svg").getAttribute("aria-label") }; };
  p.world.LAST.trend = { rows: [row(1, 3), row(0, 2)] };
  const file = draw("Gnosis");
  check(file.note.textContent === "2 open \u00b7 110 closed \u00b7 health 80" && /newest row/.test(file.note.title), "with no card in yet the file's rows stand (" + file.note.textContent + ")");
  check(!/collector|ledger|2026-08-24/.test(file.edge.title) && /data sync/.test(file.edge.title) && /keeps 90 days/.test(file.edge.title), "the history says what writes it and how much it keeps (" + file.edge.title + ")");
  p.world.LAST.statuses = { Gnosis: { barRaise: { actionsOpen: 0, actionsClosed: 112, health: 90 } }, Rising: { barRaise: { actionsOpen: 1, actionsClosed: 6, health: 70, openFindings: seen }, audit: { latestReportAt: "2026-12-22T06:14:37Z", findings: { low: 2 } } } };
  const one = draw("Gnosis"), all = draw("ALL"), other = draw("Rising");
  check(other.note.title === "the figures now, from the project cards, audited 2026-12-22" && all.note.title === "the figures now, from the project cards, oldest audit 2026-12-22", "a count from the nightly audit has its day in the title (" + other.note.title + "; " + all.note.title + ")");
  check(one.note.title === "the figures now, from the project cards", "and a line with no such count has none (" + one.note.title + ")");
  check(one.note.textContent === "0 open \u00b7 112 closed \u00b7 health 90" && /project cards/.test(one.note.title), "a project's figures are its card's (" + one.note.textContent + "; " + one.note.title + ")");
  check(all.note.textContent === "1 open \u00b7 118 closed \u00b7 health 80 \u00b7 oldest 3d \u00b7 2 from the nightly audit", "and all projects' are the cards' together (" + all.note.textContent + ")");
  check(/, 2 days, latest 2026-12-23: 0 open/.test(one.label), "today's point takes the place of today's row (" + one.label + ")");
  p.world.LAST.trend = { rows: Array.from({ length: 30 }, (_, i) => row(30 - i, 2)) };
  check(/, 30 days, latest 2026-12-23: 0 open/.test(draw("Gnosis").label), "or follows the last row, and the chart still draws thirty (" + draw("Gnosis").label + ")");
  // a sum short of one card is no point for today
  const both = p.world.LAST.statuses; p.world.LAST.statuses = { Gnosis: both.Gnosis };
  check(/latest 2026-12-22: 3 open/.test(draw("ALL").label) && /newest row/.test(draw("ALL").note.title) && /latest 2026-12-23: 0 open/.test(draw("Gnosis").label), "with a card missing all projects end on the file's newest row, and one with its card does not (" + draw("ALL").label + ")");
  p.world.LAST.statuses = both;
  p.world.LAST.trend = { rows: [] };
  check(/^no health history yet/.test(p.run("buildHealth('Gnosis')").textContent), "a card alone is not a history");
});

// The points stood side by side whatever their dates, so a curve ran straight over days with no row.
await group("missing days in the health view", () => {
  const p = boardOf({}, { W: 640, H: 130, MID: 58, AMP: 48 });
  p.world.PROJECTS = p.world.PROJECTS.filter((x) => x.id === "Gnosis");
  p.run(cut("chart-words")); for (const name of ["smoothPath", "livePoint", "trendSeries", "buildHealth"]) p.run(fnText(name));
  const cards = { Gnosis: { barRaise: { actionsOpen: 4, actionsClosed: 9, health: 90 } } };
  const row = (back) => ({ d: daysBack("2026-12-23", back), projects: { Gnosis: { open: 2, closed: 8, health: 80 } } });
  const span = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => row(from - i));
  const draw = (rows, statuses = cards) => {
    Object.assign(p.world.LAST, { trend: { rows }, statuses });
    const f = p.run("buildHealth('Gnosis')"), svg = f.querySelector("svg");
    if (!svg) return { words: f.textContent };
    const lines = svg.kids.filter((n) => n.tag === "path" && n.getAttribute("fill") === "none").map((n) => { const x = [...n.getAttribute("d").matchAll(/(-?[\d.]+),/g)].map((m) => +m[1]); return [Math.min(...x), Math.max(...x)].map(Math.round).join("-"); });
    f.querySelector(".axis-note").querySelector("button").press();
    const table = p.world.shown.querySelector("tbody").kids.map((r) => r.kids.map((c) => c.textContent).join(" "));
    return { lines: lines.join(), dots: svg.kids.filter((n) => n.tag === "circle").map((n) => Math.round(n.getAttribute("cx"))).join(), edge: f.querySelector(".axis-note").kids[2].textContent.replace("as a table", ""), label: svg.getAttribute("aria-label"), table };
  };
  const whole = draw(span(60, 0));
  check(whole.lines === "0-640,0-640" && whole.dots === "" && whole.edge === "30d of history" && !/missing/.test(whole.label), "thirty days in a row are one line from edge to edge (" + whole.lines + "; " + whole.edge + ")");
  const hole = draw(span(60, 10));
  check(/, 21 days, 9 days missing, latest 2026-12-23: 4 open/.test(hole.label) && hole.edge === "21d of history \u00b7 9 days missing", "nine days with no row are said to be missing (" + hole.edge + "; " + hole.label + ")");
  check(hole.lines === "0-419,0-419" && hole.dots === "640,640", "the line stops at the last of them, and today stands alone ten days on (" + hole.lines + "; " + hole.dots + ")");
  check(hole.table.length === 30 && hole.table[0] === "2026-12-23 4 9 90" && hole.table[1] === "2026-12-22 -- -- --" && hole.table[9] === "2026-12-14 -- -- --" && hole.table[10] === "2026-12-13 2 8 80", "the table gives each missing day two hyphens (" + hole.table.slice(0, 2).join("; ") + ")");
  const mid = draw([...span(29, 20), ...span(18, 1)]);
  check(mid.lines === "0-199,243-640,0-199,243-640" && / \u00b7 1 day missing$/.test(mid.edge), "a hole of one day breaks both curves (" + mid.lines + "; " + mid.edge + ")");
  check(draw(span(4, 1)).edge === "5d of history" && draw(span(4, 1)).lines === "0-640,0-640", "days before the file's first row are not missing (" + draw(span(4, 1)).edge + ")");
  check(draw(span(3, 1), {}).edge === "3d of history", "nor is today before it has a row or a card (" + draw(span(3, 1), {}).edge + ")");
  check(draw(span(3, 2), {}).edge === "2d of history \u00b7 1 day missing", "yesterday is (" + draw(span(3, 2), {}).edge + ")");
  check(draw(span(60, 40)).edge === "1d of history \u00b7 29 days missing", "a file that stopped before the window leaves all of it missing but today (" + draw(span(60, 40)).edge + ")");
  check(draw(span(60, 40), {}).words === "no health history for this scope in the last 30 days.", "and with no card, the view says so (" + draw(span(60, 40), {}).words + ")");
});

// The script left room for a tip 140 pixels wide, and the longest line makes it 580 to 770.
await group("the chart's tip near an edge", () => {
  const p = boardOf({}, { W: 640, H: 130, MID: 58, AMP: 48 });
  p.world.window.ResizeObserver = null;
  p.run(cut("chart-words")); for (const name of ["smoothPath", "dow", "buildFlow"]) p.run(fnText(name));
  const f = p.run("buildFlow('Gnosis', byDayFor('Gnosis'))"), box = f.querySelector(".tip");
  Object.assign(f.querySelector("svg"), { getBoundingClientRect: () => ({ left: 0, width: 980, height: 130 }) });
  // the width is there to read only once the day's lines are in
  let wide = 580;
  Object.defineProperty(box, "offsetWidth", { get: () => (box.kids.length ? wide : 0) });
  const left = (x) => { box.textContent = ""; f.on.mousemove[0]({ clientX: x }); return Math.round(parseFloat(box.style.left)); };
  check(left(0) === 290, "on the first day a tip 580 wide starts at the chart's left edge (" + left(0) + ")");
  check(left(980) === 690, "and on the last day it ends at the right one (" + left(980) + ")");
  check(left(507) === 507, "in the middle it is centred on the day (" + left(507) + ")");
  wide = 140;
  check(left(0) === 70 && left(980) === 910, "a narrow tip goes as near the edge as it did (" + left(0) + ", " + left(980) + ")");
  wide = 1200;
  check(left(0) === 490 && left(980) === 490, "one as wide as the chart stays in its middle (" + left(0) + ", " + left(980) + ")");
});

// Every day of use since the classifier started has its cache figures, so an empty one is a day of no use.
await group("a day of no use in the flow chart", () => {
  const p = boardOf({}, { W: 640, H: 130, MID: 58, AMP: 48 });
  p.world.window.ResizeObserver = null;
  p.run(cut("chart-words")); for (const name of ["smoothPath", "dow", "buildFlow"]) p.run(fnText(name));
  const open = (used) => {
    p.world.LAST.usage.projects.Gnosis.daily = used.map((i) => ({ d: daysBack(p.run("dayKey(0)"), i), input: 1000, costUSD: 1, cacheEff: { gainUsd: 2, ttlLossUsd: 1 } }));
    const f = p.run("buildFlow('Gnosis', byDayFor('Gnosis'))");
    Object.assign(f.querySelector("svg"), { getBoundingClientRect: () => ({ left: 0, width: 290, height: 130 }) });
    return { titles: ["gain", "loss"].map((c) => (f.querySelectorAll(".side-label").find((l) => l.classList.contains(c)) || {}).title), // the flow view alone has the two
      tip: (back) => { f.on.mousemove[0]({ clientX: (29 - back) * 10 }); return f.querySelector(".tip").textContent; },
      sums: f.querySelector(".axis-note").kids[0].title, label: f.querySelector("svg").getAttribute("aria-label"),
      rows: () => { f.querySelectorAll("button").find((b) => b.textContent === "as a table").press(); return p.world.shown.querySelector("tbody").kids.map((row) => row.kids.map((c) => c.textContent).join(" ")); } };
  };
  const quiet = open([27, 5]);
  check(quiet.titles.every((t) => !/Measured from/.test(t)), "a first row two days into the window does not date the measuring (" + quiet.titles[0] + ")");
  check(/cache saved \/ lost: no use this day$/.test(quiet.tip(10)) && /cache saved \/ lost: no use this day$/.test(quiet.tip(0)), "an empty day says there was no use (" + quiet.tip(10) + ")");
  check(/cache saved \$2\.00/.test(quiet.tip(5)), "a day of use keeps its figures (" + quiet.tip(5) + ")");
  p.world.LAST.usage.generatedAt = "2026-12-23T05:50:00Z";
  for (const view of ["flow", "cost", "cache"]) {
    p.world.VIEW = view;
    const night = open([27, 5]), row = night.rows();
    check(/ 2026-12-23 \u00b7 todaynot collected yet$/.test(night.tip(0)), "a day not collected yet has the date and that line alone in the " + view + " view (" + night.tip(0) + ")");
    check(/\$0\.00 est/.test(night.tip(1)) && row[0] === "2026-12-23 -- -- -- --" && row[1] === "2026-12-22 0 0 0 $0.00", "the table agrees, and the empty day before it is a true zero (" + row.slice(0, 2).join("; ") + ")");
    check(!/not collected/.test(night.sums + night.label), "with today alone missing the sums say nothing of it (" + night.sums + ")");
    p.world.LAST.usage.generatedAt = "2026-12-21T17:00:00Z";
    const gap = open([27, 5]), rows = gap.rows();
    check(/ 1d agonot collected yet$/.test(gap.tip(1)) && !/not collected/.test(gap.tip(2)), "a whole day missed says it, and the day the feed was made does not (" + gap.tip(1) + "; " + gap.tip(2) + ")");
    check(rows.slice(0, 3).join("; ") === "2026-12-23 -- -- -- --; 2026-12-22 -- -- -- --; 2026-12-21 0 0 0 $0.00", "in the table too (" + rows.slice(0, 3).join("; ") + ")");
    check([gap.sums, gap.label].every((t) => /; 1 day not collected$/.test(t)), "and the sums' title and spoken label count it (" + gap.sums + "; " + gap.label + ")");
    p.world.LAST.usage.generatedAt = "2026-12-23T17:00:00Z";
    check(/\$0\.00 est/.test(open([27, 5]).tip(0)) && open([27, 5]).rows()[0] === "2026-12-23 0 0 0 $0.00", "a feed made today with no use in it prints a true zero");
    p.world.LAST.usage.generatedAt = "2026-12-23T05:50:00Z";
  }
  p.world.VIEW = "flow";
  // a window that opens before the classifier's first day, 2026-08-24
  p.w.now = Date.parse("2026-09-10T18:00:00Z"); p.world.LAST.usage.generatedAt = "2026-09-10T17:00:00Z";
  const early = open([10, 0]);
  check(early.titles.every((t) => / Measured from 2026-08-24; nothing is drawn before that/.test(t)), "a window that opens earlier gives the classifier's own first day (" + early.titles[0] + ")");
  check(/not measured this day$/.test(early.tip(18)) && /no use this day$/.test(early.tip(17)), "and only a day before it is not measured (" + early.tip(18) + "; " + early.tip(17) + ")");
});

// The collector files a session's ordinary cache growth apart from the switch loss, and the chart shows it.
await group("cache growth in the flow chart", () => {
  const p = boardOf({}, { W: 640, H: 130, MID: 58, AMP: 48 });
  p.world.window.ResizeObserver = null;
  p.run(cut("chart-words")); for (const name of ["smoothPath", "dow", "buildFlow"]) p.run(fnText(name));
  const clock = (day) => { p.w.now = Date.parse(day + "T18:00:00Z"); p.world.LAST.usage.generatedAt = day + "T17:00:00Z"; };
  const day = (back, cacheEff) => ({ d: daysBack(p.run("dayKey(0)"), back), input: 1000, costUSD: 1, cacheEff });
  const older = { gainUsd: 2, switchLossUsd: 1, subagentUsd: 0.5 }, newer = { gainUsd: 2, switchLossUsd: 0.4, growthUsd: 0.6, growthTokens: 900 }, helper = { gainUsd: 2, subagentUsd: 1 };
  const words = " Before 2026-12-29 the ordinary growth of a session's cached text was counted as lost, so earlier days read higher.";
  const open = (id, rows) => {
    p.world.LAST.usage.projects.Gnosis.daily = rows;
    const f = p.run("buildFlow('" + id + "', byDayFor('" + id + "'))"), label = (c) => f.querySelectorAll(".side-label").find((l) => l.classList.contains(c)).title;
    Object.assign(f.querySelector("svg"), { getBoundingClientRect: () => ({ left: 0, width: 290, height: 130 }) });
    return { gain: label("gain"), loss: label("loss"), tip: (back) => { f.on.mousemove[0]({ clientX: (29 - back) * 10 }); return f.querySelector(".tip").textContent; } };
  };
  check(winner([".flow .side-label", ".flow .side-label[title]"], "pointer-events", 1920) === "auto" && winner([".flow .side-label"], "pointer-events", 1920) === "none", "a label with a title answers the pointer, or its title could never open");
  // a window that ends before the change, on the board's own clock of 2026-12-23
  check(!/ordinary growth/.test(open("Gnosis", [day(5, older), day(1, older)]).loss), "a window that ends before the measure changed says nothing of it");
  // 2027-01-10: fifteen days back is 2026-12-26, thirteen back is the mixed day
  clock("2027-01-10");
  const mixed = open("Gnosis", [day(15, older), day(13, { gainUsd: 2, switchLossUsd: 0.7, growthUsd: 0.1, growthTokens: 50 }), day(1, newer), day(0, { gainUsd: 2, ttlLossUsd: 0.2, sessionStartUsd: 0.3, growthUsd: 0, growthTokens: 0 })]);
  check(/not counted as loss: subagent \$0\.00 .* new session \$0\.00 · new text cached \$0\.60$/.test(mixed.tip(1)), "a day with growth names it among the writes that are no loss (" + mixed.tip(1) + ")");
  check(/re-cache lost \$0\.40 /.test(mixed.tip(1)), "and keeps it out of the loss (" + mixed.tip(1) + ")");
  check(/not counted as loss: subagent \$0\.50 .* new session \$0\.00$/.test(mixed.tip(15)) && /new session \$0\.30$/.test(mixed.tip(0)), "a day with other writes and no growth ends its line where it did (" + mixed.tip(15) + "; " + mixed.tip(0) + ")");
  check(mixed.loss.endsWith(words) && !/ordinary growth/.test(mixed.gain), "the loss label dates the change of measure, and the saving's label does not (" + mixed.loss.slice(-130) + ")");
  // the date is the collector's, never the first day a project happens to show growth
  const late = open("Gnosis", [day(13, helper), day(11, newer)]);
  check(late.loss.endsWith(words), "a project whose first growth comes two days late carries the same date (" + late.loss.slice(-130) + ")");
  check(!/ordinary growth/.test(open("Gnosis", [day(12, helper), day(2, newer)]).loss), "a window whose first measured day is 2026-12-29 says nothing, whichever day growth first shows");
  // the day the change went out holds some of each, so the first whole day decides
  clock("2026-12-28");
  check(!/ordinary growth/.test(open("Gnosis", [day(5, older), day(0, newer)]).loss), "a window that ends on the day of the change says nothing yet");
  clock("2026-12-29");
  check(open("Gnosis", [day(5, older), day(0, newer)]).loss.endsWith(words), "and one that ends a day later does");
  // every project's growth adds up in the chart of all projects
  clock("2027-01-10");
  p.world.LAST.usage.projects.Rising = { sessions: 1, daily: [day(1, { gainUsd: 1, growthUsd: 0.25, growthTokens: 100 })], allTime: { input: 1000, costUSD: 1 } };
  const all = open("ALL", [day(15, older), day(1, newer)]);
  check(/ · new text cached \$0\.85$/.test(all.tip(1)), "the chart of all projects adds each project's growth (" + all.tip(1) + ")");
  check(all.loss.endsWith(words), "and dates the change the same way (" + all.loss.slice(-130) + ")");
});

// The estimate fills days inside the logged window, and the titles called it older than the log.
await group("what the estimate stands for", () => {
  const p = boardOf({}), days = (...list) => ({ estTokens: 500, estCostUSD: 2, perDay: list.map((d) => ({ d, tok: 100, cost: 1 })) });
  p.world.LAST.backfill = { horizon: "2026-04-28", totals: days("2026-05-01", "2026-05-09", "2026-06-08"), projects: { Gnosis: days("2026-05-09") } };
  const titles = (id) => {
    p.world.FILTER = id; p.run("renderTotals(LAST.usage, LAST.statuses)"); const out = [3, 4].map((i) => p.world.TOT[i].n.parentNode.title);
    p.run("openStats()"); out.push(p.world.shown.all().find((n) => n.className === "blabel" && /^all-time tokens/.test(n.textContent)).parentNode.title);
    return [...out, cardOf(p, id).querySelector(".usage-line").title];
  };
  const all = titles("ALL"), one = titles("Gnosis");
  check(all.every((t) => /~\S+ estimated for days from 2026-05-01 to 2026-06-08 whose logs were partly deleted/.test(t)), "the tiles, the stats view, and the card date the estimate by its own days (" + all.join(" | ") + ")");
  check(one.every((t) => /~\S+ estimated for 2026-05-09, whose logs were partly deleted/.test(t)), "and one project by its own (" + one.join(" | ") + ")");
  check(![...all, ...one].some((t) => /pre-log|2026-04-28/.test(t)), "none calls it older than the log");
});

// Guardian here publishes no card, as Skylight and Architecture do not. A zero said it had been reviewed.
await group("a project with no card", () => {
  const p = boardOf({ Gnosis: { barRaise: { actionsOpen: 0, actionsClosed: 3 } }, Rising: { stale: true } });
  p.run(cut("focus-keep")); p.run(cut("band"));
  const see = (id) => {
    p.world.FILTER = id; p.run("renderTotals(LAST.usage, LAST.statuses)"); p.run("bandNums()");
    const stale = p.world.$("band-nums").querySelectorAll(".band-num").find((n) => /stale$/.test(n.textContent));
    return [p.world.TOT[6].n.textContent, stale ? stale.textContent : "none", statsOf(p, id)["review actions open"]].join();
  };
  check(see("Guardian") === "--,none,--", "it prints no count of open findings and no stale figure (" + see("Guardian") + ")");
  check(see("Gnosis") === "0open,0stale,0", "a reviewed project with none open keeps its zeros (" + see("Gnosis") + ")");
  check(see("Rising") === "--,1stale,--", "a card with no review is stale or not, and has no count (" + see("Rising") + ")");
  check(see("ALL") === "0open,1stale,0", "all projects sum the cards there are (" + see("ALL") + ")");
});

await group("the lenses behind a health score", () => {
  const lenses = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => ["lens-" + i, 80]));
  const p = boardOf({ Gnosis: { barRaise: { health: 88, verdict: "working", lensScores: lenses(24), latestReportAt: "2026-12-17T18:00:00Z" } }, Rising: { barRaise: { health: 70, verdict: "working" } } });
  const tip = (id) => cardOf(p, id).querySelectorAll(".gauge").find((g) => /health/.test(g.textContent)).title;
  check(/^weighted mean of 24 review lenses, reviewed 6d ago \u00b7 click/.test(tip("Gnosis")), "the health title counts the card's own lenses and dates the review (" + tip("Gnosis") + ")");
  check(/^weighted mean of the review lenses \u00b7 click/.test(tip("Rising")), "a card with no lens scores gives no count (" + tip("Rising") + ")");
  check(!/daily/.test(TIP_LIST.verdict), "the verdict's title does not call the review daily (" + TIP_LIST.verdict + ")");
});

// A day still running was set against whole days in red.
await group("today against the past week", () => {
  const p = boardOf({}), daily = p.world.LAST.usage.projects.Gnosis.daily;
  const figure = (input) => { Object.assign(daily[0], { input, cacheRead: 0, cacheWrite: 0 }); statsOf(p, "Gnosis"); return p.world.shown.all().find((n) => n.className === "blabel" && n.textContent === "vs past week").parentNode.querySelector(".bnum"); };
  for (const [input, words] of [[2800, "\u25bc 72%"], [20000, "\u25b2 100%"]]) {
    const n = figure(input);
    check(n.textContent === words + "today so far vs prior 7-day avg", "the words say the day is not over (" + n.textContent + ")");
    check(n.querySelectorAll(".up,.dn").length === 0 && n.kids[0].className === "", "and the figure is neither green nor red");
  }
  // the tile that opens the stats view sets the same running day against the whole of yesterday
  const tile = (input) => { Object.assign(daily[0], { input, cacheRead: 0, cacheWrite: 0 }); p.world.FILTER = "Gnosis"; p.run("renderTotals(LAST.usage, LAST.statuses)"); return p.world.TOT[2].n; };
  for (const [input, words] of [[2800, "\u25bc 72%"], [20000, "\u25b2 100%"]]) {
    const n = tile(input);
    check(n.textContent === words && n.querySelectorAll(".up,.dn").length === 0 && n.kids[0].className === "arrow", "the tile's arrow is neither green nor red (" + n.textContent + ", " + n.kids[0].className + ")");
  }
  check(/so far/.test(p.world.TOT[2].n.parentNode.title), "and its title says the day is not over (" + p.world.TOT[2].n.parentNode.title + ")");
  check(winner([".total .num .arrow"], "font-size", 1920) === "14px" && winner([".total .num .arrow"], "color", 1920) === null, "the arrow keeps its size and takes the figure's colour");
});

// An empty track is how 0 percent is drawn.
await group("progress bars on the strip", () => {
  const p = boardOf({ Gnosis: { completion: { pct: 55 } }, Rising: { completion: { pct: 0 } }, Everything: { version: "1" } }, { STRIP: {}, getComputedStyle: () => ({ display: "grid" }), stripStops() {}, setMiniCenter() {} });
  p.run(cut("chart-words")); p.run(cut("strip-order")); p.world.setMiniCenter = () => {};
  for (const name of ["smoothPath", "renderStrip"]) p.run(fnText(name));
  p.world.stripStops = () => {};
  p.run("renderStrip(LAST.usage, LAST.statuses)");
  const bars = (id) => p.world.STRIP[id].node.querySelectorAll(".mbar").map((n) => n.title).join();
  check(["ALL", "Everything", "Guardian"].every((id) => bars(id) === ""), "a card with no score has no bar, all projects among them (" + ["ALL", "Everything", "Guardian"].map(bars) + ")");
  check(bars("Gnosis") === "55% to done" && bars("Rising") === "0% to done", "a scored card has one, at 0 percent too (" + bars("Gnosis") + "; " + bars("Rising") + ")");
});

// 48. Every wheel move ends in updateSelectionChrome, so what follows the choice is drawn there.
const chromeOf = (statuses, extra) => {
  const p = boardOf(statuses, { GHOSTS: null, DOTS: null, STRIP: null, updateGhosts() {}, updateDots() {}, updateStrip() {}, VERDICT_APPROX: {}, ...extra });
  p.run(cut("focus-keep")); p.run(cut("band"));
  p.run("var CORE_LENSES = [['architecture', 'architecture'], ['security', 'security']], RADAR_MARKS = [], CORE = { sig: null, arcs: [], centerT: null, centerL: null, rows: [] };");
  for (const name of ["rosterNote", "coreSig", "findingsWord", "coreLegend", "coreCentre", "updateCoreFocus", "renderCore", "radarVals", "valueOnName", "radarFocus", "radarSvg", "hollowKey", "renderRadar", "lensColor", "lensProjects", "scoresOf", "renderLensGrid", "updateSelectionChrome"]) p.run(fnText(name));
  p.world.PRIVATE_COUNT = 0;
  p.pick = (id) => { p.world.FILTER = id; p.run("updateSelectionChrome()"); };
  return p;
};
const reviewed = (closed, open) => ({ completion: { pct: 50 }, barRaise: { actionsOpen: open, actionsClosed: closed, health: 80, lensScores: { architecture: 80, security: 70 } } });
await group("the core's centre", () => {
  const p = chromeOf({ Gnosis: reviewed(1, 9), Guardian: reviewed(1, 4) });
  const centre = () => p.world.CORE.centerT.textContent;
  for (const [view, number] of [["flow", "10.0k"], ["cost", "$3.00"], ["cache", "9.0k"]]) {
    p.world.VIEW = view;
    p.pick("Gnosis"); check(centre() === number, "an open project's " + view + " centre is its number (" + centre() + ")");
    p.pick("Guardian"); check(centre() === "private", "a withheld one's is private after a move (" + centre() + ")");
    p.run("renderCore(LAST.usage)"); check(centre() === "private", "and on a full draw (" + centre() + ")");
    p.pick("ALL"); check(centre() === number, "and all projects brings the number back (" + centre() + ")");
  }
  // a feed made the evening before holds nothing for today
  p.world.VIEW = "flow"; p.world.LAST.usage.generatedAt = "2026-12-23T05:50:00Z";
  const rowOf = (id) => p.world.$("core-legend").kids.find((n) => n.getAttribute("data-id") === id).textContent;
  p.pick("ALL"); check(centre() === "--" && rowOf("Gnosis") === "Gnosis --" && rowOf("Guardian") === "Guardian private", "a day not collected yet is two hyphens in the centre and the legend (" + centre() + "; " + rowOf("Gnosis") + ")");
  const titleOf = (id) => p.world.$("core-legend").kids.find((n) => n.getAttribute("data-id") === id).title;
  for (const view of ["flow", "cost", "cache"]) {
    p.world.VIEW = view; p.pick("ALL");
    check(titleOf("Gnosis") === "Gnosis: today is not collected yet" && /^Guardian: daily figures are withheld/.test(titleOf("Guardian")), "the entry's title says why in the " + view + " view (" + titleOf("Gnosis") + "; " + titleOf("Guardian") + ")");
  }
  const feed = p.world.LAST.usage;
  p.world.VIEW = "flow"; p.world.LAST.usage = null; p.pick("ALL");
  check(rowOf("Gnosis") === "Gnosis --" && titleOf("Gnosis") === "Gnosis: usage did not load", "and with no usage feed it says that (" + rowOf("Gnosis") + "; " + titleOf("Gnosis") + ")");
  p.world.LAST.usage = feed;
  p.world.VIEW = "health"; p.pick("ALL");
  check(centre() === "13" && rowOf("Gnosis") === "Gnosis 9 \u00b7 69%", "and the findings view, which counts no day, keeps its figures (" + centre() + "; " + rowOf("Gnosis") + ")");
  p.world.LAST.usage.generatedAt = "2026-12-23T17:00:00Z";
  p.world.VIEW = "health";
  p.pick("Guardian"); check(centre() === "4", "the health view still counts its open findings (" + centre() + ")");
  // nobody reviews a project that only reports its usage, and a zero would say it has nothing open
  const item = (id) => p.world.$("core-legend").kids.find((n) => n.getAttribute("data-id") === id);
  const meta = p.world.metaFor; p.world.metaFor = (id) => ({ ...meta(id), usageOnly: id === "Rising" });
  p.pick("ALL"); p.world.CORE.centerT.__cu = null;
  p.pick("Rising");
  check(centre() === "--" && item("Rising").textContent === "Rising not reviewed" && item("Rising").title === "Rising not reviewed", "a project with no review says so, with two hyphens in the centre (" + centre() + "; " + item("Rising").textContent + "; " + item("Rising").title + ")");
  p.run("renderCore(LAST.usage)"); check(centre() === "--", "on a full draw too (" + centre() + ")");
  check(item("Everything").textContent === "Everything --" && /did not arrive/.test(item("Everything").title), "one whose card did not arrive is not called unreviewed (" + item("Everything").textContent + "; " + item("Everything").title + ")");
  p.world.LAST.statuses.Everything = reviewed(3, 0); p.pick("Everything");
  check(centre() === "0" && item("Everything").textContent === "Everything 0 \u00b7 0%", "and a reviewed one with nothing open keeps its zero (" + centre() + "; " + item("Everything").textContent + ")");
  delete p.world.LAST.statuses.Everything; p.world.metaFor = meta;
  const cards = p.world.LAST.statuses, both = () => ["renderCore(LAST.usage)", "updateCoreFocus()"].map((draw) => { p.world.CORE.centerT && (p.world.CORE.centerT.__cu = null); p.run(draw); return centre(); }).join();
  p.pick("ALL"); p.world.LAST.statuses = {};
  check(both() === "--,--", "with no card in, the centre for every project is two hyphens (" + both() + ")");
  p.world.LAST.statuses = { Everything: reviewed(1, 0), Gnosis: reviewed(1, 0), Guardian: reviewed(1, 0), Rising: reviewed(1, 0) };
  check(both() === "0,0", "with every card in and none open it is a true 0 (" + both() + ")");
  p.world.LAST.statuses = cards; p.run("renderCore(LAST.usage)");
  p.world.VIEW = "flow"; p.pick("ALL");
  check(item("Gnosis").title === "Gnosis share of the published day", "a day's share names its whole (" + item("Gnosis").title + ")");
  // a count still running when the wheel turns must not write over the word
  const frames = [];
  p.world.VIEW = "flow"; p.pick("ALL");
  Object.assign(p.world, { REDUCED: false, requestAnimationFrame: (fn) => frames.push(fn) });
  p.world.CORE.centerT.__cu = null;
  p.run("updateCoreFocus()"); p.world.FILTER = "Guardian"; p.run("updateCoreFocus()");
  check(frames.length > 0, "a count was running");
  for (let t = 1; frames.length && t < 9000; t += 400) frames.splice(0).forEach((fn) => fn(t));
  check(centre() === "private", "a count left running does not replace it (" + centre() + ")");
});
await group("the band follows the wheel", () => {
  const p = chromeOf({ Gnosis: reviewed(107, 0), Rising: reviewed(160, 0) });
  const closed = () => p.world.$("band-nums").kids[0];
  p.pick("ALL"); check(closed().querySelector(".bn-v").textContent === "267", "all projects sums them (" + closed().textContent + ")");
  p.pick("Rising");
  check(closed().querySelector(".bn-v").textContent === "160" && /\(Rising\)/.test(closed().title), "a move gives the picked project's count and title (" + closed().textContent + ", " + closed().title + ")");
});
await group("the radar and the lens grid follow the wheel", () => {
  const p = chromeOf({ Gnosis: reviewed(1, 0), Guardian: reviewed(1, 0), Rising: reviewed(1, 0) });
  p.world.FILTER = "Rising"; // as an address that names a project does, before the first draw
  p.run("renderRadar(LAST.statuses)");
  const drawing = p.world.$("radar").kids[0];
  const marks = (tag, k) => drawing.kids.filter((n) => n.tag === tag).map((n) => Number(n.getAttribute(k))).join();
  const off = () => p.world.$("lensgrid").kids.filter((n) => n.classList.contains("lg-lab") && n.classList.contains("off")).map((n) => n.textContent).join();
  const seen = () => [marks("circle", "opacity"), marks("circle", "r"), marks("rect", "opacity"), off()].join(" / ");
  p.run("renderLensGrid()");
  check(seen() === "0.3,0.3,1 / 2.6,2.6,4 / 0.3,0.3,1 / Gnosis,Guardian", "the first draw marks the chosen project (" + seen() + ")");
  p.pick("Gnosis");
  check(seen() === "1,0.3,0.3 / 4,2.6,2.6 / 1,0.3,0.3 / Guardian,Rising", "a move marks the new one and fades the rest (" + seen() + ")");
  p.pick("ALL");
  check(seen() === "1,1,1 / 2.6,2.6,2.6 / 1,1,1 / ", "all projects fades nothing (" + seen() + ")");
  check(p.world.$("radar").kids[0] === drawing, "and the radar is never drawn again");
});

// A score was a colour and a hover title, and a tap on its cell turned the wheel.
await group("lens scores without a pointer", () => {
  const p = chromeOf({ Gnosis: reviewed(1, 0), Rising: { ...reviewed(1, 0), barRaise: { ...reviewed(1, 0).barRaise, lensScores: { architecture: 100 } } } });
  const jumps = [];
  p.world.jumpTo = (at) => jumps.push(p.world.CYCLE[at]);
  const small = () => { p.run("renderLensGrid()"); return p.world.$("lensgrid").querySelectorAll(".lg-cell"); };
  const mouse = small();
  check(mouse.length === 4 && mouse.every((c) => c.textContent === ""), "the small grid is colours alone");
  const e = mouse[0].press();
  check(jumps.join() === "Gnosis" && e.stopped, "a click on one of its cells turns the wheel (" + jumps.join() + ")");
  p.world.window.matchMedia = (q) => ({ matches: q === "(pointer: coarse)" });
  check(small().every((c) => !c.on.click), "on a touch screen its cells have no click of their own, so a tap opens the enlarged grid");
  for (const name of ["swatch", "tensionsOf", "openLensBig"]) p.run(fnText(name));
  p.run("openLensBig()");
  const big = p.world.shown.querySelectorAll(".lg-cell");
  check(big.map((c) => c.textContent).join() === "80,70,100,", "the enlarged grid prints each score, and nothing where there is none (" + big.map((c) => c.textContent).join() + ")");
  check(big.every((c) => !c.on.click), "none of them takes a click, so a finger on a score leaves the dialog open");
  check(big[0].title === "Gnosis \u00b7 architecture: 80", "and keeps the title (" + big[0].title + ")");
});

await group("stopped projects on the radar and the lens grids", () => {
  const seen = (day) => { const r = reviewed(1, 0); r.barRaise.latestReportAt = day + "T18:00:00Z"; return r; };
  const p = chromeOf({ Everything: { version: "1" }, Gnosis: seen("2026-12-20"), Guardian: { ...seen("2026-09-20"), paused: { since: "2026-09-22" } }, Rising: seen("2026-08-14") });
  p.world.PROJECTS.find((x) => x.id === "Rising").retired = "2026-08-31";
  p.run("renderRadar(LAST.statuses)");
  const dots = p.world.$("radar").kids[0].kids.filter((n) => n.tag === "circle"), key = () => p.world.$("radar-legend").kids.map((n) => n.textContent).join();
  const words = [", reviewed 2026-12-20", ", paused since 2026-09-22, reviewed 2026-09-20", ", retired 2026-08-31, reviewed 2026-08-14"];
  check(dots.map((n) => n.textContent).join("; ") === ["Gnosis", "Guardian", "Rising"].map((id, i) => id + " 50% complete, health 80" + words[i]).join("; "), "each dot's title says when its project was reviewed, and when it stopped (" + dots.map((n) => n.textContent).join("; ") + ")");
  check(dots.map((n) => (n.getAttribute("fill") === "#fff" ? "full" : n.getAttribute("fill") + " in " + n.getAttribute("stroke"))).join() === "full,var(--ink-1) in #fff,var(--ink-1) in #fff", "the stopped ones are hollow");
  check(key() === "complete,review health,hollow: paused or retired", "and the legend says what hollow means (" + key() + ")");
  const bigKey = () => { p.run("openRadarBig()"); return p.world.shown.querySelector(".bigviz").querySelectorAll(".list-meta").map((n) => n.textContent + ": " + n.title).join(); };
  check(bigKey() === "hollow: paused or retired: " + p.world.$("radar-legend").kids[2].title, "the enlarged radar has the same key under its drawing (" + bigKey() + ")");
  p.run("renderLensGrid()");
  check(p.world.$("lensgrid").querySelectorAll(".lg-lab").map((n) => n.title).join("; ") === ["Gnosis", "Guardian", "Rising"].map((id, i) => id + words[i]).join("; "), "the lens grid's rows say the same");
  for (const name of ["swatch", "tensionsOf", "openLensBig"]) p.run(fnText(name));
  p.run("openLensBig()");
  check(p.world.shown.querySelectorAll(".lg-lab").map((n) => n.title).join("; ") === ["Gnosis", "Guardian", "Rising"].map((id, i) => id + words[i]).join("; "), "and so do the enlarged one's");
  // the lists under the grid go by each project's first chip, a tie in the registry's order
  const cards = p.world.LAST.statuses, give = (id, scores, runs) => { Object.assign(cards[id].barRaise.lensScores, scores); cards[id].barRaise.tensionsOpen = runs.map((runsSeen) => ({ lenses: ["cost", "reach"], runsSeen })); };
  give("Gnosis", { audio: 90, lore: 60 }, [3, 1]); give("Guardian", { audio: 60 }, [3]); give("Rising", { lore: 40, audio: 95 }, [2, 12]);
  p.run("openLensBig()");
  const lists = p.world.shown.querySelectorAll(".lensdomain").map((n) => n.querySelectorAll(".ld-row").map((r) => r.textContent).join("; "));
  check(lists[0] === "Risinglore40audio95; Gnosislore60audio90; Guardianaudio60", "the domain lenses are worst first across projects (" + lists[0] + ")");
  check(lists[1] === "Risingcost against reach 12 runscost against reach 2 runs; Gnosiscost against reach 3 runscost against reach 1 run; Guardiancost against reach 3 runs", "and the tensions longest standing first (" + lists[1] + ")");
  check(p.world.shown.querySelectorAll(".lg-lab").map((n) => n.title.split(",")[0]).join() === "Gnosis,Guardian,Rising", "while the grid above keeps the registry's order");
  p.world.LAST.statuses = { Gnosis: seen("2026-12-20") }; p.world.PROJECTS = p.world.PROJECTS.filter((x) => x.id === "Gnosis"); p.run("renderRadar(LAST.statuses)");
  check(key() === "complete,review health", "with every project running, no dot is hollow and the legend has no such entry (" + key() + ")");
  check(bigKey() === "", "nor has the enlarged one (" + bigKey() + ")");
});

// A project whose card did not come was drawn as a score near zero, and left the totals in silence.
await group("a status card that did not arrive", () => {
  const all = () => ({ Everything: { version: "1", ...reviewed(2, 0) }, Gnosis: reviewed(3, 1), Guardian: reviewed(4, 2), Rising: { ...reviewed(160, 4), completion: { pct: 67 } } });
  const p = chromeOf(all());
  const draw = (statuses, size = "small") => {
    p.world.LAST.statuses = statuses; p.run("renderRadar(LAST.statuses)");
    const svg = p.run("radarSvg(LAST.statuses, 300, '" + size + "')").svg, shapes = svg.kids.filter((n) => n.tag === "polygon").slice(4);
    const texts = svg.kids.filter((n) => n.tag === "text");
    return { points: shapes.map((n) => n.getAttribute("points").split(" ").filter(Boolean).length).join(), dots: svg.kids.filter((n) => n.tag === "circle" && n.kids.length).map((n) => n.textContent.split(" ")[0]).join(),
      texts: texts.map((n) => n.own).join(), unknown: texts.filter((n) => n.own === "--").map((n) => n.textContent).join(), legend: p.world.$("radar-legend").kids.map((n) => n.textContent).join() };
  };
  const whole = draw(all()), { Rising, ...short } = all(), one = draw(short);
  check(whole.points === "3,3" && whole.dots === "Gnosis,Guardian,Rising" && whole.unknown === "" && whole.legend === "complete,review health", "with every card in, every axis has its point (" + JSON.stringify(whole) + ")");
  check(one.points === "2,2" && one.dots === "Gnosis,Guardian", "a project with no card is in neither shape and has no point (" + one.points + "; " + one.dots + ")");
  check(one.unknown === "--Rising: no status card" && /50%$/.test(one.texts), "its axis has two hyphens, and the middle leaves it out (" + one.unknown + "; " + one.texts + ")");
  check(one.legend === "complete,review health,no status card for Rising", "the legend names it (" + one.legend + ")");
  check(/Rising \u00b7 --,/.test(draw(short, "big").texts + ","), "so does the enlarged drawing (" + draw(short, "big").texts + ")");
  const nil = draw({ ...short, Rising: { ...reviewed(1, 0), completion: { pct: 0 } } });
  check(nil.points === "3,3" && nil.dots === "Gnosis,Guardian,Rising" && nil.unknown === "" && /,0,33%$/.test(nil.texts), "a true 0 is drawn and counted as one (" + JSON.stringify(nil) + ")");
  const bare = draw({ ...short, Rising: { version: "1" } });
  check(bare.unknown === "--Rising: no completion published" && !/no status card/.test(bare.legend), "a card with no score is not called missing (" + bare.unknown + ")");
  const none = draw({});
  check(none.points === "0" && none.dots === "" && none.legend === "the project cards did not load. The next refresh asks for them again.", "with no card at all nothing is drawn at the centre, and the legend says why (" + JSON.stringify(none) + ")");
  p.run("renderLensGrid()");
  check(p.world.$("lensgrid").textContent === none.legend, "so does the lens grid (" + p.world.$("lensgrid").textContent + ")");
  // the lenses tab hides the radar and its legend, so the grid's own key names a project it leaves out
  for (const name of ["swatch", "tensionsOf", "openLensBig"]) p.run(fnText(name));
  const lens = (statuses) => {
    p.world.LAST.statuses = statuses; p.run("renderLensGrid()"); p.run("openLensBig()");
    return { key: p.world.$("lens-key").kids.map((n) => n.textContent).filter((t) => !/^(\d\d\+|under 35)$/.test(t)).join(), big: p.world.shown.querySelectorAll(".list-meta").slice(1).map((n) => n.textContent).join(), grid: p.world.shown.querySelectorAll(".lensgrid").length };
  };
  check(JSON.stringify(lens(short)) === JSON.stringify({ key: "no status card for Rising", big: "no status card for Rising", grid: 1 }), "the small lens grid's key and the enlarged grid name it (" + JSON.stringify(lens(short)) + ")");
  check(JSON.stringify(lens(all())) === JSON.stringify({ key: "", big: "", grid: 1 }), "neither does with every card in (" + JSON.stringify(lens(all())) + ")");
  check(JSON.stringify(lens({})) === JSON.stringify({ key: "", big: none.legend, grid: 0 }) && p.world.$("lens-key").kids.length === 0, "with none the enlarged grid says why in place of its column names (" + JSON.stringify(lens({})) + ")");
  p.world.LAST.statuses = { Gnosis: { version: "1" } }; p.run("renderLensGrid()");
  check(p.world.$("lensgrid").textContent === "no lens scores collected yet", "which keeps its words for cards with no scores");
  check(/^no status card for .*Rising/.test(p.world.$("lens-key").textContent), "and its key still names the missing ones (" + p.world.$("lens-key").textContent + ")");
  // the counts over every project say who is not in them, and one project's own say nothing
  const titles = (id) => {
    p.world.FILTER = id; p.run("renderTotals(LAST.usage, LAST.statuses)"); p.run("bandNums()");
    const card = cardOf(p, id); statsOf(p, id);
    const cell = (word) => p.world.shown.all().find((n) => n.className === "blabel" && n.textContent === word).parentNode.title;
    return { tile: p.world.TOT[6].n.parentNode.title, closed: p.world.$("band-nums").kids[0].title, chip: chipOf(card, "found").title, cell: cell("findings closed"), open: cell("review actions open") };
  };
  p.world.LAST.statuses = short;
  check(Object.values(titles("ALL")).every((t) => /; not counting Rising/.test(t)), "every count of all projects names who is left out (" + JSON.stringify(titles("ALL")) + ")");
  check(Object.values(titles("Gnosis")).every((t) => !/not counting/.test(t)), "a project's own counts do not");
  // a project with no card has no closed count to read, so these two titles are read on their own
  const counts = (id) => {
    p.world.FILTER = id; p.run("renderTotals(LAST.usage, LAST.statuses)"); statsOf(p, id);
    return [p.world.TOT[6].n.parentNode.title, p.world.shown.all().find((n) => n.className === "blabel" && n.textContent === "review actions open").parentNode.title];
  };
  const go = " \u00b7 click for the detail behind it", usual = [TIP_LIST.reviewActions + go, TIP_LIST.reviewActions].join("; ");
  check(counts("Rising").join("; ") === "its status card did not arrive" + go + "; its status card did not arrive", "the review actions of the project left out say why they are two hyphens (" + counts("Rising").join("; ") + ")");
  check(counts("Gnosis").join("; ") === usual, "a project with its card keeps the usual words (" + counts("Gnosis").join("; ") + ")");
  const own = cardOf(p, "Rising");
  check(own.querySelectorAll(".list-sub").map((n) => n.textContent).join() === "its status card did not arrive", "the project's own card says why it is bare (" + own.textContent + ")");
  p.world.LAST.statuses = all();
  check(Object.values(titles("ALL")).every((t) => !/not counting/.test(t)) && !/did not arrive/.test(cardOf(p, "Rising").textContent), "with every card in, none of it is said");
  check(["ALL", "Rising"].every((id) => counts(id).join("; ") === usual), "and the review actions have their usual words (" + counts("ALL").join("; ") + ")");
  const gone = "the project cards did not load. The next refresh asks for them again.";
  p.world.LAST.statuses = {};
  check(counts("ALL").join("; ") === gone + go + "; " + gone, "with no card in, the review actions of all projects say so (" + counts("ALL").join("; ") + ")");
  p.world.LAST.statuses = short; p.world.PROJECTS.find((x) => x.id === "Rising").usageOnly = true;
  check(counts("ALL").join("; ") === usual && counts("Rising").join("; ") === usual, "a project that publishes no card changes no title (" + counts("ALL").join("; ") + "; " + counts("Rising").join("; ") + ")");
  check(p.run("missingCards()").length === 0 && !/did not arrive/.test(cardOf(p, "Rising").textContent), "a project that publishes no card is not missing one");
});

// 49. A withheld project's card and its place in the strip say private, not zero and not quiet.
await group("private on the card", () => {
  const p = boardOf({ Gnosis: { completion: { pct: 55 } } });
  p.run(fnText("buildMsub"));
  const line = (id) => p.run("buildMsub('" + id + "')").textContent, dot = (id) => cardOf(p, id).querySelector(".pdot").title;
  check(line("Guardian") === "today private", "the strip card says private (" + line("Guardian") + ")");
  Object.assign(p.world, { CYCLE: ["Gnosis", "Guardian", "ALL"], STRIP: null, stripIsGrid: () => true, setMiniCenter() {}, stripStops() {} });
  for (const name of ["smoothPath", "stripLabel", "renderStrip"]) p.run(fnText(name));
  p.run("renderStrip()");
  const drawing = (id) => p.world.STRIP[id].svg, spoken = (id) => p.world.STRIP[id].node.getAttribute("aria-label"), head = (id) => p.world.STRIP[id].node.querySelector(".mtok");
  check(drawing("Guardian").kids.map((n) => n.tag).join() === "title" && drawing("Guardian").textContent === "daily figures withheld from the public feed", "a withheld project's strip card draws no line, and its title says why (" + drawing("Guardian").innerHTML + ")");
  check(p.world.STRIP.Guardian.node.contains(drawing("Guardian")), "the empty drawing keeps its place in the card");
  check(drawing("Gnosis").querySelectorAll("path").length === 1 && drawing("Gnosis").textContent === TIP_LIST.spark && drawing("ALL").querySelectorAll("path").length === 1, "an open project's card and all projects' keep their line");
  check(head("ALL").title === "tokens burned today; projects with private daily figures are not counted" && head("Gnosis").title === "tokens burned today", "all projects' figure says who is not in it (" + head("ALL").title + ")");
  const usage = (id) => cardOf(p, id).querySelector(".usage-line").title;
  p.world.CYCLE = ["ALL", "Everything", "Gnosis", "Guardian", "Rising"];
  check(/; projects with private daily figures are not counted$/.test(usage("ALL")) && !/private/.test(usage("Gnosis")), "so does the line under all projects' name (" + usage("ALL") + ")");
  check(line("Gnosis") === "today $3.00 · 55% done", "an open project keeps its cost (" + line("Gnosis") + ")");
  check(dot("Guardian") === "daily figures withheld from the public feed", "the card's dot does not call it quiet (" + dot("Guardian") + ")");
  check(dot("Gnosis") === "tokens burned today: active" && dot("Rising") === "no tokens today: quiet" && dot("ALL") === "tokens burned today: active", "the other dots keep their words");
});

// 50. A retired project has no slot on the wheel, so its row in a dialog is no button.
await group("rows with nowhere to go", () => {
  const jumps = [], pushed = { lastReleaseAt: "2026-12-20T18:00:00Z", version: "1.0", ...reviewed(1, 0) };
  const p = boardOf({ Gnosis: pushed, Rising: pushed }, { CYCLE: ["ALL", "Everything", "Gnosis", "Guardian"], jumpTo: (i) => jumps.push(i), closeOverlay: () => jumps.push("close") });
  p.world.PROJECTS = p.world.PROJECTS.filter((x) => /Gnosis|Rising/.test(x.id));
  p.run(fnText("openReleases"));
  for (const [open, rows, link] of [["openReleases", ".rel-row", "rel-link"], ["openRadarBig", ".keyrow", "kr-link"]]) {
    p.run(open + "()");
    const [live, gone] = ["Gnosis", "Rising"].map((id) => p.world.shown.querySelectorAll(rows).find((n) => n.textContent.includes(id)));
    check(live.getAttribute("role") === "button" && live.getAttribute("tabindex") === "0" && live.classList.contains(link) && live.title === "spotlight Gnosis", open + ": a live project's row is a button");
    jumps.length = 0; live.press("Enter");
    check(jumps.join() === "close,2", open + ": which closes the dialog and turns the wheel (" + jumps + ")");
    check(gone && gone.getAttribute("role") === null && gone.getAttribute("tabindex") === null && !gone.classList.contains(link) && !gone.title && !gone.on.click, open + ": a retired one's is a plain row");
  }
  p.run("var CORE_LENSES = [['architecture', 'architecture']];");
  for (const name of ["swatch", "lensColor", "lensProjects", "scoresOf", "tensionsOf", "renderLensGrid", "openLensBig"]) p.run(fnText(name));
  p.run("openLensBig()");
  const [name, plain] = p.world.shown.querySelectorAll(".lg-lab");
  jumps.length = 0;
  check(name.getAttribute("role") === "button" && name.getAttribute("tabindex") === "0" && name.classList.contains("kr-link") && /^Gnosis/.test(name.title), "a live project's name in the enlarged lens grid is a button, and keeps its title (" + name.title + ")");
  name.press("Enter");
  check(jumps.join() === "close,2", "which closes the dialog and turns the wheel (" + jumps + ")");
  check(!plain.on.click && plain.getAttribute("role") === null && !plain.classList.contains("kr-link"), "a retired one's is plain");
  p.run("renderLensGrid()");
  const cells = p.world.$("lensgrid").querySelectorAll(".lg-cell");
  check(cells.length === 2 && !!cells[0].on.click && !cells[1].on.click, "and its cells in the small grid leave a click to the panel, which opens the enlarged one");
});

// Dollars from 100 up are whole, with a comma at each thousand, from both of the page's formatters.
// One printed $115963 and the other $1,831 for the same kind of figure.
await group("dollars", () => {
  const p = enrichWorld();
  p.run(fnText("fmtUSD"));
  for (const [n, want] of [[115963.06, "$115,963"], [1831.4, "$1,831"], [999.5, "$1,000"], [1234567.2, "$1,234,567"], [100, "$100"], [99.5, "$99.50"], [0.356, "$0.36"], [0, "$0.00"]]) {
    const got = [p.run("fmtUSD(" + n + ")"), p.run("fUSD(" + n + ")")];
    check(got[0] === want && got[1] === want, n + " prints " + want + " from both (" + got + ")");
  }
  check(p.run("fmtUSD(null)") === "$0.00" && p.run("fmtUSD(NaN)") === "$0.00", "nothing to print is still zero dollars");
  check(!/toLocaleString\(\)/.test(html), "no figure is left to the reader's own locale");
});

// A retired project can still have use on a day, and the tile counts it. The ring, its centre and
// the enlarged core then carry one row for the retired ones, so all three say what the tile says.
await group("retired use today", () => {
  const p = chromeOf({ Gnosis: reviewed(1, 0) });
  const live = p.world.PROJECTS;
  p.world.PROJECTS = [...live, { id: "Lexi", tag: "Lexi", displayName: "Yes& Lexi", hue: "#9aa4b2", usageOnly: true, retired: "2026-07-12" }, { id: "Ring", tag: "Ring", displayName: "Yes& Ring", hue: "#ff5e7e", usageOnly: true, retired: "2026-11-10" }];
  p.world.LIVE_PROJECTS = live;
  p.world.REGISTERED_IDS.Lexi = p.world.REGISTERED_IDS.Ring = true;
  const use = (rows) => { p.world.LAST.usage.projects.Lexi = { sessions: 1, daily: rows, allTime: { input: 9000, costUSD: 9 } }; };
  const draw = (view, filter) => { Object.assign(p.world, { VIEW: view, FILTER: filter || "ALL" }); p.run("renderTotals(LAST.usage, LAST.statuses); renderCore(LAST.usage)"); };
  const centre = () => p.world.CORE.centerT.textContent, tile = (i) => p.world.TOT[i].n.textContent;
  const legend = () => p.world.$("core-legend").kids.map((k) => k.textContent), note = () => p.world.$("core-legend").querySelector(".rosternote");
  use([{ d: "2026-12-22", input: 400, costUSD: 4 }]);
  draw("flow");
  check(centre() === "10.0k" && p.world.CORE.rows.length === 1 && p.world.CORE.arcs.length === 1, "a day with no retired use draws the live rows alone (" + centre() + ", " + p.world.CORE.rows.length + ")");
  check(note().textContent === "Lexi, Ring retired" && !/today/.test(note().title), "and the roster note names no figure (" + note().textContent + ")");
  use([{ d: "2026-12-23", input: 2000, output: 500, costUSD: 0.5 }, { d: "2026-12-22", input: 400, costUSD: 4 }]);
  draw("flow");
  check(tile(0) === "12.5ktok" && centre() === "12.5k", "with retired use, the centre is the tile's tokens today (" + tile(0) + ", " + centre() + ")");
  const rows = p.world.CORE.rows, last = rows[rows.length - 1];
  check(rows.length === 2 && last.retired === true && last.val === 2500 && last.inT === 2000 && last.outT === 500, "the retired ones share one last row (" + JSON.stringify(last) + ")");
  check(rows.reduce((s, r) => s + r.val, 0) === 12500, "and the rows sum to the tile");
  check(p.world.CYCLE.indexOf(last.id) < 0 && !live.some((x) => x.id === last.id), "which is no project and has no slot on the wheel");
  check(legend().length === live.length + 1 && legend().includes("Gnosis 10.0k \u00b7 80%"), "the small legend keeps its rows, with shares of the whole day (" + legend().join("; ") + ")");
  check(note().textContent === "2.5k today from Lexi, Ring retired" && /account for 2\.5k of today/.test(note().title), "the roster note carries the figure (" + note().textContent + "; " + note().title + ")");
  const arcTitle = p.world.CORE.arcs.length === 2 && p.world.$("core").all().filter((n) => n.tag === "title").map((n) => n.textContent)[1];
  check(arcTitle === "retired: 2.5k today (20% of the published day)", "the ring has an arc for it (" + arcTitle + ")");
  draw("cost");
  check(tile(1) === "$3.50est" && centre() === "$3.50", "the cost view agrees with the cost tile (" + tile(1) + ", " + centre() + ")");
  draw("flow", "Gnosis");
  check(centre() === "10.0k", "one project's centre is its own figure still (" + centre() + ")");
  draw("flow");
  p.run("openCoreBig()");
  const keys = p.world.shown.querySelectorAll(".keyrow"), gone = keys.find((n) => /retired projects/.test(n.textContent));
  check(keys.length === 2 && !!gone && /20% of the published day/.test(gone.textContent) && /in 2\.0k \/ out 500/.test(gone.textContent) && /\$0\.50 est/.test(gone.textContent), "the enlarged core lists it with its share, split and cost (" + (gone && gone.textContent) + ")");
  check(!!gone && gone.getAttribute("role") === null && !gone.on.click && !gone.title && !gone.classList.contains("kr-link"), "as a plain row that jumps nowhere");
  p.world.VIEW = "health";
  check(p.run("coreRows(LAST.usage)").every((r) => !r.retired), "the findings view, which counts no tokens, has no such row");
});

// The bars under all-time cost stopped at seven projects and said nothing of the rest, so with
// fifteen projects they fell short of the headline above them.
await group("all-time cost bars", () => {
  const bars = (n) => {
    const p = boardOf({});
    p.world.LAST.usage.projects = Object.fromEntries(Array.from({ length: n }, (_, i) => ["P" + i, { sessions: 1, daily: [], allTime: { input: 1000, costUSD: (i + 1) * 100 } }]));
    p.run("openStats()");
    const block = p.world.shown.all().find((x) => x.className === "blabel" && x.textContent === "all-time cost").parentNode;
    const rows = block.querySelectorAll(".meterrow").map((r) => ({ name: r.querySelector(".mid").textContent, cost: r.querySelector(".mval").textContent, title: r.title, hue: r.querySelector(".mf").style.background }));
    const dollars = (t) => +t.replace(/[^\d.]/g, "");
    return { rows, head: dollars(block.querySelector(".bnum").textContent), sum: rows.reduce((s, r) => s + dollars(r.cost), 0) };
  };
  const nine = bars(9), last = nine.rows[nine.rows.length - 1];
  check(nine.rows.length === 8 && last.name === "2 more" && last.cost === "$300", "nine projects draw seven bars and one for the other two (" + JSON.stringify(last) + ")");
  check(nine.head === 4500 && nine.sum === nine.head, "and the rows sum to the headline (" + nine.sum + " of " + nine.head + ")");
  check(last.title === "P1 $200, P0 $100" && last.hue === "#8b95a3", "the last row names who is in it, in a grey the page already uses (" + last.title + ", " + last.hue + ")");
  const seven = bars(7), eight = bars(8);
  check(seven.rows.length === 7 && seven.rows.every((r) => !/more$/.test(r.name)) && seven.sum === seven.head, "seven projects draw seven bars and no more (" + seven.rows.length + ")");
  check(eight.rows.length === 8 && eight.rows[7].name === "1 more" && eight.sum === eight.head, "eight draw the eighth as one more (" + eight.rows.map((r) => r.name) + ")");
});

// A published count of zero stands. Cattery publishes none left beside one sentence that says it
// is retired, and the list printed "1 condition left" from the sentence.
await group("conditions left", () => {
  const p = boardOf({});
  const row = (itemsLeft) => { p.world.s = { completion: { pct: 84 }, itemsLeft }; const r = p.run("buildListRow('done', { id: 'Cattery', tag: 'Cattery', hue: '#fff' }, s)"); return { meta: r.querySelectorAll(".list-meta").map((n) => n.textContent).join(), items: r.querySelectorAll(".li-title").map((n) => n.textContent) }; };
  const zero = row({ gates: 0, items: ["Retired: the five launch gates closed unmet."] });
  check(zero.meta === "" && zero.items.length === 1, "zero left beside one sentence prints the sentence and no count (" + zero.meta + ")");
  check(row({ count: 0, items: ["Princess Donut has shipped."] }).meta === "", "in the newer shape of the file too");
  const none = row({ items: ["one", "two"] });
  check(/^2 conditions left/.test(none.meta) && none.items.length === 2, "a list with no count is counted by its rows (" + none.meta + ")");
  check(/^3 conditions left/.test(row({ count: 3, items: ["one"] }).meta) && /^1 condition left/.test(row({ gates: 1, items: [] }).meta), "and a published count is printed as it is");
});

// A long project name in a tile's label is cut at the tile's edge instead of running past it, and
// the whole label is its title for as long as it is cut.
await group("tile labels", () => {
  const rule = /^  \.total \.label \{([^}]*)\}/m.exec(html)[1];
  check(/white-space: nowrap/.test(rule) && /overflow: hidden/.test(rule) && /text-overflow: ellipsis/.test(rule), "a label too long for its tile is cut short inside it (" + rule.trim() + ")");
  // the narrowest tile has nine pixels of padding, so six of them lent to the label leave it inside the border
  const pads = [...html.matchAll(/^\s*\.total \{ padding: \d+px (\d+)px; \}/gm)].map((m) => +m[1]), lent = -(/margin-right: (-?\d+)px/.exec(rule) || [0, 1])[1];
  check(pads.length === 3 && lent > 0 && lent < Math.min(...pads), "it borrows less of the right padding than the narrowest tile has (" + lent + " of " + pads + ")");
  const p = boardOf({});
  p.world.FILTER = "Gnosis"; p.run("renderTotals(LAST.usage, LAST.statuses)");
  const label = p.world.TOT[6].l, hover = () => label.on.mouseenter.forEach((fn) => fn());
  check(label.textContent === "review actions (Gnosis)", "the label names the project (" + label.textContent + ")");
  Object.assign(label, { scrollWidth: 207, clientWidth: 158 }); hover();
  check(label.getAttribute("title") === "review actions (Gnosis)", "a cut label's title is the whole label (" + label.getAttribute("title") + ")");
  Object.assign(label, { scrollWidth: 158, clientWidth: 158 }); hover();
  check(label.getAttribute("title") === null, "one that fits has none, so the tile's own title shows");
});

// The sky set a new colour string for every link on every step. One colour and a number each now.
await group("sky links", () => {
  const ctx = { sets: [], strokes: [], globalAlpha: 1, set strokeStyle(v) { this.sets.push(v); }, beginPath() {}, moveTo() {}, lineTo() {}, stroke() { this.strokes.push(this.globalAlpha); } };
  const p = makeWorld("2026-12-23T18:00:00Z", { ctx, LINKD: 150, stars: [{ x: 0, y: 0 }, { x: 75, y: 0 }, { x: 0, y: 30 }, { x: 900, y: 900 }] });
  const block = cut("sky-links");
  p.run(block);
  check(ctx.sets.join() === "rgb(2,164,211)", "the colour is set once a step (" + ctx.sets.join("; ") + ")");
  check(ctx.strokes.join() === "0.15,0.24,0.138", "each link within reach is drawn at its own strength, to a thousandth (" + ctx.strokes.join() + ")");
  check(ctx.globalAlpha === 1, "and what is drawn after the links is at full strength again");
  check(!/rgba\(/.test(block.replace(/\/\*[\s\S]*?\*\//, "")), "no colour string is built inside the loop");
});

// The titles' figures wait for the board's own feed. A call 400 milliseconds after the board
// showed found nothing on a slower load and fetched the usage feed a second time.
await group("one usage fetch", () => {
  const start = (published) => {
    const heard = [], timers = [];
    const p = makeWorld("2026-12-23T18:00:00Z", { window: { __YAE_USAGE__: published, addEventListener: (ev, fn) => heard.push([ev, fn]) }, setTimeout: (fn, ms) => timers.push(ms), calls: 0 });
    p.run("function go() { calls++; }");
    p.run(cut("enrich-start"));
    return { p, heard, timers };
  };
  const slow = start(null);
  check(slow.p.world.calls === 0 && slow.timers.length === 0, "with no feed in yet, nothing is fetched and no timer is set (" + slow.p.world.calls + ", " + slow.timers + ")");
  check(slow.heard.length === 1 && slow.heard[0][0] === "yae:usage", "it listens for the board's feed");
  slow.heard[0][1]();
  check(slow.p.world.calls === 1, "and reads it when the board says it is in");
  const quick = start({ projects: {} });
  check(quick.p.world.calls === 1 && quick.heard.length === 1, "a feed that was in before it started is read at once");
  check(!/setTimeout\(go\b/.test(html), "no timed call is left in the page");
});

if (failed) { console.log(failed + " failed"); process.exit(1); }
console.log("  ok    the dashboard's figures, titles, timers, narrow layouts, keyboard, and spoken words hold");
