// Self-test: the dashboard page's own figures, titles, timers and narrow layouts.
//
//   node scripts/dashboard-client.selftest.mjs
//
// Twelve faults were found in dashboard/index.html on 2026-12-23, most of them a true feed drawn
// wrongly: a refused refresh drew zeros, a week was seven rows instead of seven days, a day key
// repeated after a clock change. Each check below names the fault it holds shut.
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
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

// ---------- a fake page ----------
class Node {
  constructor(tag, text) { this.tag = tag; this.own = text || ""; this.kids = []; this.attrs = {}; this.style = {}; this.dataset = {}; this.on = {}; this.hidden = false; this.disabled = false; this.className = ""; this.parentNode = null;
    this.classList = { add: (c) => { this.className += " " + c; }, remove: () => {} }; }
  appendChild(n) { if (n.parentNode) n.parentNode.kids.splice(n.parentNode.kids.indexOf(n), 1); this.kids.push(n); n.parentNode = this; return n; }
  get firstChild() { return this.kids[0] || null; }
  get textContent() { return this.own + this.kids.map((k) => k.textContent).join(""); }
  set textContent(v) { this.kids = []; this.own = String(v); }
  set innerHTML(v) { this.kids = []; this.own = ""; }
  get title() { return this.attrs.title || ""; }
  set title(v) { this.attrs.title = v; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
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
    $: (id) => (w.nodes[id] ||= new Node("div")),
    txt: (s) => new Node("#text", s),
    el: (tag, props, kids) => {
      const n = new Node(tag);
      for (const k in props || {}) { if (k === "className") n.className = props[k]; else if (k === "text") n.textContent = props[k]; else n.setAttribute(k, props[k]); }
      (kids || []).forEach((c) => c && n.appendChild(c));
      return n;
    },
    setInterval: (fn, ms) => { w.timers.set(w.nextTimer, ms); return w.nextTimer++; },
    clearInterval: (id) => { w.timers.delete(id); },
    ...extra,
  };
  world.window ||= {};
  world.document = { hidden: false, addEventListener: (ev, fn) => { (w.onDocument[ev] ||= []).push(fn); }, querySelector: () => null, querySelectorAll: () => [], ...(extra.document || {}) };
  vm.createContext(world);
  return { w, world, run: (code) => vm.runInContext(code, world) };
};
const minutes = (w, ms) => [...w.timers.values()].filter((v) => v === ms).length;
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
  p.run(cut("refresh"));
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
  check(banner.style.display === "flex" && /usage and statuses did not arrive/.test(banner.textContent), "the banner names what did not arrive (" + banner.textContent + ")");
  check(banner.kids.some((n) => n.tag === "button" && n.on.click), "the banner has its retry button");
  check(p.w.nodes["last-refreshed"].textContent === "earlier", "a refused refresh leaves the refreshed time alone");
  check(p.w.nodes["refresh-btn"].disabled === false, "the refresh button comes back");
  Object.assign(answers, good, { backfill: null });
  await p.run("refresh()"); await settle();
  check(banner.style.display === "none" && /^refreshed /.test(p.w.nodes["last-refreshed"].textContent), "the next good refresh clears the banner, with a minor feed missing");
  check(p.world.LAST.backfill && p.world.LAST.backfill.b === 1, "a minor feed that did not arrive keeps its last answer");
  // a page that has never held usage: nothing to keep, and the collector notice still has its cue
  const none = refreshWorld({ statuses: {} });
  await none.run("refresh()"); await settle();
  check(!none.world.LAST.usage && none.w.nodes["error-banner"].style.display === "flex", "a first refresh that is refused holds no usage and shows the banner");
});

// 3. One refresh timer, none behind the gate, none while hidden.
await group("refresh timer", () => {
  const make = () => {
    const p = makeWorld("2026-12-23T18:00:00Z", { refreshTimer: null, autoTimer: null, clockTimer: null, refreshes: 0, setHash() {}, tickClock() {}, resetAuto() {} });
    p.world.refresh = () => { p.world.refreshes++; };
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
  background.show(true);
  check(minutes(background.w, 60000) === 1, "a board opened in a background tab has one timer once shown (" + minutes(background.w, 60000) + ")");
  background.show(false);
  check(background.w.timers.size === 0, "and none once hidden");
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
  const gnosis = node("Gnosis 5M", "Gnosis share of today", "Gnosis");
  const held = node("Guardian private", "Guardian: daily figures are withheld", "Guardian");
  const note = node("Gnosis, Lexi retired", "who is not on the wheel");
  const rows = [gnosis, held, note];
  // the note carries no id, so a selector that asks for one cannot reach it
  const p = enrichWorld({ document: { querySelectorAll: (q) => (/totals/.test(q) ? tiles : rows.filter((n) => !/data-id/.test(q) || n.getAttribute("data-id"))) } });
  p.world.d = { generatedAt: "2026-12-23T17:00:00Z", dailyCurvesWithheld: ["Guardian"], projects: { Gnosis: { daily: feed([["2026-12-22", 1]]) }, Guardian: { allTime: { input: 5 } } } };
  p.run("enrich(d)");
  check(/^Gnosis: cache-hit/.test(gnosis.title), "a project's own row gets its figures (" + gnosis.title + ")");
  check(held.title === "Guardian: daily figures are withheld", "a withheld row keeps its notice (" + held.title + ")");
  check(note.title === "who is not on the wheel", "the roster note keeps its title (" + note.title + ")");
  const legendAt = html.indexOf("function coreLegend("), stripAt = html.indexOf("function miniFor(");
  check(/"data-id": p\.id/.test(html.slice(legendAt, legendAt + 1800)), "the legend writes each project's id on its row");
  check(/"data-id": id/.test(html.slice(stripAt, stripAt + 1200)), "the strip writes each project's id on its card");

  // the all-time tiles, from all projects to one and back through the enrichment
  Object.assign(p.world, { TOT: tiles.map((t) => { const n = new Node("div"); t.appendChild(n); return { n }; }), LAST: { backfill: { horizon: "2026-04-28" } }, scopeTag: "", TIPS: { allTime: "every token", allTimeCost: "every dollar" },
    setCell() {}, fmtTok: String, fmtUSD: String, backfillFor: (f) => (f === "ALL" ? { estTokens: 1, estCostUSD: 1 } : null) });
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
  check(p.run("burnRate({ tok: 0, cost: 0 })") === 0, "a day with no tokens reads zero");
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
  p.run(cut("day-key")); p.run(cut("ticker"));
  p.world.s = { Rising: { version: "1.2", lastReleaseAt: "2026-12-23T16:00:00Z", lastReleaseMessage: "a fix" } };
  p.run("renderTicker(s)");
  const track = p.w.nodes["ticker-track"], kids = [...track.kids];
  check(track.textContent.startsWith("Rising v1.2 a fix (2h ago)///"), "the ticker's text is as it was (" + track.textContent + ")");
  p.w.now += 86400000;
  p.run("renderTicker(s)");
  check((track.textContent.match(/\(1d ago\)/g) || []).length === 2, "both copies of the age move on (" + track.textContent + ")");
  check(track.kids.length === kids.length && track.kids.every((n, i) => n === kids[i]), "the track keeps its nodes, so the scroll does not restart");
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
const winner = (selectors, prop, width) => {
  let best = { weight: -1, value: null };
  for (const r of rules) {
    if (r.media) { const m = /^@media \(max-width: (\d+)px\)$/.exec(r.media); if (!m || width > Number(m[1])) continue; }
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

if (failed) { console.log(failed + " failed"); process.exit(1); }
console.log("  ok    the dashboard's figures, titles, timers, and narrow layouts hold");
