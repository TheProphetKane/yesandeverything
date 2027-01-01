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
// A second pass the same day pinned what the cards say: tokens and dates by the Central day, the
// milestone as the home page trims it, a hash without a v, why a card is stale, and the roll-up
// actions still waiting on somebody.
//
// A third pass that day pinned the requests: one timer and none while hidden, no second download
// on a quick return, and a file that never answers cut off after twenty seconds.
//
// On 2026-12-27 the token count took the time it runs to, the review sentence took its day, the
// queue count left the card, and the lens bars took the dashboard's scale.
//
// A page left open takes the next build by itself. The code is the dashboard's, and
// scripts/dashboard-newer-build.selftest.mjs tests it line by line. Here it has to match that
// copy, start beside the refresh timer, reload once on a changed script, and never while hidden.
//
// The page's own script runs here whole, against a fake page, a fake network, and a clock that
// moves only when a check moves it.

import { readdirSync, readFileSync } from "node:fs";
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
// One day's counts. The printed sum, 44.5k, changes when any one of the four is left out.
const COUNTS = { input: 1000, output: 500, cacheRead: 40000, cacheWrite: 3000 };
// Where the site keeps each file the page reads. Any other address answers 404, as the site does.
const SITE = "https://yesandeverything.com";
const SERVED = new Set([...["constellation", ...ids].map((n) => "/status/data/" + n + ".json"), "/dashboard/data/usage-today.json", "/dashboard/data/usage.json"]);
const served = (path) => { const at = new URL(path, SITE + "/status/"); return at.origin === SITE && SERVED.has(at.pathname); };
// `live` is the text the site answers with for the page's own address. Without it the browser has
// no window.fetch, so the watch for a newer build stays off and the counts below are the cards' own.
const makePage = async (change, hidden = false, live = null) => {
  const p = { now: Date.parse("2026-12-23T18:00:00Z"), nodes: {}, files: {}, asks: [], timers: new Map(), live, reads: [], reloads: 0, store: new Map(), onWindow: {} };
  p.files["usage-today"] = { day: "2026-12-23", projects: { Gnosis: { ...COUNTS } } };
  p.files.usage = { projects: {} };
  p.files.constellation = { portfolioVerdict: "working", generatedAt: "2026-12-22", summary: "held summary" };
  for (const id of ids) p.files[id] = card(id);
  if (change) change(p.files);
  class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(p.now); }
    static now() { return p.now; }
  }
  const doc = {
    activeElement: null, hidden, on: {}, addEventListener(ev, fn) { (this.on[ev] ||= []).push(fn); },
    getElementById: (id) => p.nodes.grid?.all((n) => n.attrs.id === id)[0] || (/^(lens|repo)-/.test(id) ? null : (p.nodes[id] ||= new Node("div"))),
    createElement: (tag) => { const n = new Node(tag); n.page = doc; return n; },
    createTextNode: (s) => new Node("#text", s),
  };
  p.doc = doc;
  for (const id of ["last-refreshed", "error-banner"]) doc.getElementById(id);
  // A file here is its answer, a number is a status to answer with, "torn" is a body that does not
  // parse, and "down" is no network. "stalled" never answers and "half" never ends its body, so
  // only the page's own abort signal ends either. "waits" answers once p.release() is called.
  const fetch = async (path, opts = {}) => {
    const name = /([\w-]+)\.json$/.exec(path)[1], f = p.files[name];
    p.asks.push({ name, cache: opts.cache });
    if (!served(path)) return { ok: false, status: 404, statusText: "Not Found" };
    const never = () => new Promise((_, no) => opts.signal?.addEventListener("abort", () => no(new Error("aborted"))));
    if (f === "stalled") return never();
    if (f === "waits") await new Promise((go, no) => { (p.waiting ||= []).push(go); opts.signal?.addEventListener("abort", () => no(new Error("aborted"))); });
    if (f === "waits") return { ok: true, status: 200, json: async () => card(name) };
    if (f === "half") return { ok: true, status: 200, json: never };
    if (f === "down") throw new TypeError("Failed to fetch");
    if (typeof f === "number") return { ok: false, status: f, statusText: "refused" };
    return { ok: true, status: 200, json: async () => JSON.parse(f === "torn" ? '{"a":' : JSON.stringify(f)) };
  };
  const window = { addEventListener(ev, fn) { (p.onWindow[ev] ||= []).push(fn); } };
  if (live !== null) window.fetch = fetch;
  const site = async (path, opts) => {
    if (path !== "/status/") return fetch(path, opts);
    p.reads.push(opts.cache);
    return { ok: true, status: 200, text: async () => p.live };
  };
  const location = { pathname: "/status/", reload() { p.reloads++; } };
  const sessionStorage = { getItem: (k) => p.store.get(k) ?? null, setItem(k, v) { p.store.set(k, String(v)); } };
  let last = 0;
  const arm = (every) => (fn, ms) => { p.timers.set(++last, { fn, ms, at: p.now + ms, every }); return last; };
  const disarm = (id) => { p.timers.delete(id); };
  vm.runInNewContext(code, { Date: FakeDate, Intl, console: { warn() {} }, document: doc, window, location, sessionStorage, fetch: site, AbortController, setTimeout: arm(false), clearTimeout: disarm, setInterval: arm(true), clearInterval: disarm });
  const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
  await settle();
  p.refresh = async () => { p.nodes["refresh-btn"].on.click[0](); await settle(); };
  p.tick = async (ms) => {
    const end = p.now + ms;
    for (;;) {
      const next = [...p.timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, t] = next;
      p.now = Math.max(p.now, t.at);
      if (t.every) t.at += t.ms; else p.timers.delete(id);
      t.fn();
      await settle();
    }
    p.now = end;
  };
  p.show = async (on) => { doc.hidden = !on; for (const fn of doc.on.visibilitychange) fn(); await settle(); };
  p.release = async () => { p.waiting.splice(0).forEach((go) => go()); await settle(); };
  p.repeating = () => [...p.timers.values()].filter((t) => t.every).length;
  p.limits = () => p.timers.size - p.repeating();
  p.down = () => { for (const k in p.files) p.files[k] = "down"; };
  p.text = (id) => p.nodes[id].textContent;
  p.banner = () => (p.nodes["error-banner"].style.display === "none" ? "" : p.text("error-banner"));
  p.cards = () => p.nodes.grid.byClass("card");
  p.card = (id) => p.cards()[ids.indexOf(id)];
  return p;
};

await group("the files the page reads are where it asks for them", async () => {
  // Read from the folder listing, because the site tells capitals apart and Windows does not.
  for (const path of SERVED) {
    const cut = path.lastIndexOf("/");
    check(readdirSync(join(root, path.slice(0, cut))).includes(path.slice(cut + 1)), path + " is in the repository");
  }
});

await group("the network goes down after a good load", async () => {
  const p = await makePage();
  const before = p.text("grid"), time = p.text("last-refreshed");
  check(p.cards().length === 9 && /^refreshed /.test(time) && p.banner() === "", "a good load draws nine cards, a time and no banner");
  p.now += 60000; p.down();
  await p.refresh();
  check(p.cards().length === 9 && p.cards().every((c) => !c.className.includes("missing")), "nine cards stay up");
  check(/Card Gnosis/.test(p.text("grid")) && before.length > 0, "the cards keep their content");
  check(/tokens today44\.5k/.test(p.card("Gnosis").textContent), "today's tokens stay up");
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

await group("focus on a card's repo link", async () => {
  const p = await makePage((files) => { files.Everything.repoUrl = "https://example.com/repo"; });
  const link = () => p.card("Everything").all((n) => n.tag === "a")[0];
  const was = link();
  was.focus();
  await p.refresh();
  check(link() !== was && p.doc.activeElement === link(), "the link drawn by a refresh takes the focus the old one held");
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

const stamp = (p, id) => p.card(id).byClass("when")[0].textContent;
const meta = (p, id, key) => p.card(id).byClass("meta-row").flatMap((r) => r.kids).filter((d) => d.kids[0].textContent === key).map((d) => d.kids.slice(1).map((k) => k.textContent).join(""))[0];

await group("tokens today before the first sync of the day", async () => {
  // 2026-12-23T18:00:00Z is noon Central on the 23rd. Rows are dated by Central day.
  const full = (generatedAt, d, counts = COUNTS) => ({ generatedAt, projects: { Gnosis: { daily: [{ d, ...counts }] } } });
  const load = (lean, usage) => makePage((files) => { files["usage-today"] = lean; files.usage = usage; });
  const old = { day: "2026-12-22", projects: { Gnosis: { input: 9 } } };
  let p = await load(old, full("2026-12-22T23:00:00Z", "2026-12-22"));
  check(!/tokens today/.test(p.text("grid")), "yesterday's two files print no tokens line");
  p = await load(old, full("2026-12-23T04:00:00Z", "2026-12-22"));
  check(!/tokens today/.test(p.text("grid")), "a full file of 22:00 Central yesterday is yesterday's");
  for (const bad of [undefined, "not a date"]) {
    p = await load(404, full(bad, "2026-12-23"));
    check(!/tokens today/.test(p.text("grid")) && p.cards().length === 9 && p.banner() === "", "a full file stamped " + bad + " is not today's, and the page still draws");
  }
  for (const lean of [404, old]) {
    p = await load(lean, full("2026-12-23T17:00:00Z", "2026-12-23"));
    check(meta(p, "Gnosis", "tokens today") === "44.5k as of 11:00", "a full file stamped today stands in for a missing or old one-day copy, all four counts summed (" + meta(p, "Gnosis", "tokens today") + ")");
  }
  const older = { input: 1000, output: 500 };
  p = await load({ day: "2026-12-23", projects: { Gnosis: older } }, 404);
  check(meta(p, "Gnosis", "tokens today") === "1.5k", "a one-day copy with no cache counts still sums");
  p = await load(404, full("2026-12-23T17:00:00Z", "2026-12-23", older));
  check(meta(p, "Gnosis", "tokens today") === "1.5k as of 11:00", "so does a full file with none");
});

await group("tokens today carry the time of the count", async () => {
  const load = (generatedAt) => makePage((files) => { files["usage-today"].generatedAt = generatedAt; });
  const line = (p) => p.card("Gnosis").byClass("meta-row")[0].kids.find((d) => d.kids[0].textContent === "tokens today");
  // The clock stands at noon Central on the 23rd.
  for (const [at, time] of [["2026-12-23T14:38:00Z", "08:38"], ["2026-12-23T06:05:00Z", "00:05"]]) {
    const tk = line(await load(at));
    check(tk.byClass("v")[0].textContent === "44.5k" && tk.textContent === "tokens today44.5k as of " + time, "a one-day file of " + time + " says so after the figure (" + tk.textContent + ")");
    check(tk.attrs.title === "tokens burned on this project today, counted up to " + time + " Central time", "the tooltip says how far the count runs (" + tk.attrs.title + ")");
  }
  for (const bad of [undefined, null, "not a date", "2026-12-22T14:38:00Z"]) {
    const tk = line(await load(bad));
    check(tk.textContent === "tokens today44.5k" && tk.attrs.title === "tokens burned on this project today", "a one-day file stamped " + bad + " prints the figure with no time (" + tk.textContent + ")");
  }
});

await group("a queue that mirrors the findings", async () => {
  const p = await makePage((files) => { files.Apothecary.workQueueDepth = 7; Object.assign(files.Apothecary.barRaise, { actionsOpen: 7, actionsClosed: 84 }); });
  const text = p.card("Apothecary").textContent;
  check(/7 actions open \/ 84 closed/.test(text), "the open actions are printed");
  check(meta(p, "Apothecary", "queue") === undefined && !/queue/.test(text), "the same seven are not printed again as a queue");
});

await group("a review sentence beside the count of today", async () => {
  const p = await makePage((files) => {
    const br = { topFinding: "Five are medium.", latestReportAt: "2026-12-22T00:39:56Z", actionsOpen: 0, actionsClosed: 112 };
    for (const id of ["Gnosis", "Budget", "Rising", "Cattery", "Apothecary", "Everything"]) Object.assign(files[id].barRaise, br);
    files.Rising.paused = { since: "2026-12-22" };
    files.Cattery.retired = { on: "2026-08-31" };
    delete files.Apothecary.barRaise.latestReportAt;
    files.Everything.barRaise.topFinding = "REDACTED: withheld from the public copy.";
  });
  const said = (id) => p.card(id).byClass("top-finding").map((n) => n.textContent).join("|");
  check(said("Gnosis") === "Review of 2026-12-21: Five are medium.", "the sentence opens with the Central day of its review (" + said("Gnosis") + ")");
  check(p.card("Gnosis").byClass("body").some((n) => n.textContent === "now 0 actions open / 112 closed"), "the count says it is today's");
  for (const [id, why] of [["Budget", "a project the registry calls paused"], ["Rising", "a project its own file calls paused"], ["Cattery", "a retired project"], ["Apothecary", "a review with no stamp"]]) {
    check(said(id) === "Five are medium.", why + " gets no review day (" + said(id) + ")");
  }
  check(said("Everything") === "" && !/Review of/.test(p.card("Everything").textContent), "a withheld sentence leaves no opening behind");
});

await group("lens scores on the dashboard's scale", async () => {
  const want = { a: [80, "top"], b: [79, "high"], c: [74, "high"], d: [65, "high"], e: [64, "mid"], f: [50, "mid"], g: [49, "low"], h: [40, "low"], i: [35, "low"], j: [34, "bottom"], k: [15, "bottom"] };
  const p = await makePage((files) => { files.Gnosis.barRaise.lensScores = Object.fromEntries(Object.entries(want).map(([k, [s]]) => [k, s])); });
  const bars = p.card("Gnosis").byClass("bar");
  const theirs = /function lensColor\(v\) \{[\s\S]*?\n  \}/.exec(readFileSync(join(root, "dashboard/index.html"), "utf8").replace(/\r\n/g, "\n"));
  check(theirs, "the dashboard's lensColor is where this test reads it");
  const lensColor = vm.runInNewContext("(" + theirs[0] + ")");
  Object.values(want).forEach(([score, cls], i) => {
    check(bars[i].className === "bar " + cls, score + " is " + cls + " (" + bars[i].className + ")");
    const paint = (new RegExp("\\.lens-bars \\.bar\\." + cls + " \\{ background: ([^;]+);").exec(css) || [])[1];
    check(paint === lensColor(score), score + " has the dashboard's colour (" + paint + ", " + lensColor(score) + ")");
  });
});

await group("dates are Central days", async () => {
  const p = await makePage((files) => {
    files.Gnosis.lastReleaseAt = "2026-12-22T19:23:55-06:00";
    files.Rising.lastReleaseAt = "2026-12-21";
    files.Agents.lastReleaseAt = "soon";
    files.constellation.generatedAt = "2026-12-21T00:35:25Z";
  });
  check(/^\(2026-12-22, /.test(stamp(p, "Gnosis")), "a release at 19:23 Central keeps its day (" + stamp(p, "Gnosis") + ")");
  check(/^\(2026-12-21, /.test(stamp(p, "Rising")), "a bare date is printed unchanged (" + stamp(p, "Rising") + ")");
  check(/^\(soon, /.test(stamp(p, "Agents")), "a value that is no date is printed as it came");
  check(p.text("cn-asof") === "as of 2026-12-20", "the roll-up of 18:35 Central on the 20th says the 20th (" + p.text("cn-asof") + ")");
});

await group("milestones", async () => {
  const cases = {
    Gnosis: ["v0.5 shipped; no numbered milestone follows (spec section 5, ruled 2026-09-22)", "v0.5 shipped"],
    Budget: [{ label: "Budgets + goals" }, "Budgets + goals"],
    Everything: [null, undefined],
    Cattery: [{ status: "done" }, undefined],
    Apothecary: [{ id: "v1.0", label: "v1.0 - core label designer complete", status: "done" }, "v1.0 - core label designer complete (done)"],
    Agents: [{ id: "v1", label: "v1 complete (all M1-M6 shipped)", status: "shipped" }, "v1 complete (shipped)"],
    Chains: [{ id: "1.0", label: "1.0 shipped; paused under D81 on 2026-09-22", status: "shipped" }, "1.0 shipped"],
    Rising: [{ id: "M6", label: "Art Integration", status: "in-progress" }, "M6: Art Integration (in-progress)"],
  };
  const p = await makePage((files) => { for (const id in cases) files[id].milestone = cases[id][0]; });
  for (const id in cases) check(meta(p, id, "milestone") === cases[id][1], id + " prints " + cases[id][1] + " (" + meta(p, id, "milestone") + ")");

  // The home page prints the trimmed label, with a word in front of one that opens on a number. The comment on the page's copy once said the
  // two pages print the same words, though this one adds an id and a status.
  const updater = readFileSync(join(root, "scripts/update-project-pages.mjs"), "utf8");
  const from = updater.indexOf("const mfmt = "), to = updater.indexOf("\n};", from);
  check(from >= 0 && to > from, "the home page's milestone trim is where this test reads it");
  const home = vm.runInNewContext("(() => {" + updater.slice(from, to + 3) + " return mfmt; })()");
  for (const id of ["Gnosis", "Budget", "Apothecary", "Agents", "Chains", "Rising"]) {
    const label = home(cases[id][0]);
    check(label && cases[id][1].includes(label), id + " keeps the home page's trimmed label (" + label + ")");
  }
  check(home(cases.Rising[0]) === "Art Integration", "the home page prints no id and no status");
  const note = /((?:  \/\/.*\n)+)  function fmtMilestone\(/.exec(code);
  check(note && !/same words/.test(note[1]) && /\bid\b[\s\S]*\bstatus\b/.test(note[1].split("home page")[1] || ""), "the comment on the milestone names the id and the status this page adds");
});

await group("the way to the dashboard", async () => {
  const crumb = /<div class="crumb">([\s\S]*?)<\/div>/.exec(markup);
  check(crumb && /<a href="\/dashboard\/">dashboard<\/a>/.test(crumb[1]), "the top line links the dashboard");
  const foot = /<footer class="page-foot">([\s\S]*?)<\/footer>/.exec(markup);
  check(foot && /^\s*Status page at <code>yesandeverything\.com\/status\/<\/code>/.test(foot[1]) && !/dashboard/i.test(foot[1]), "the footer calls this the status page");
});

await group("versions", async () => {
  const p = await makePage((files) => { files.Apothecary.version = "1.7.1"; files.Everything.version = "096cfc4b"; });
  const pill = (id) => p.card(id).byClass("version-pill")[0].textContent;
  check(pill("Apothecary") === "v1.7.1", "a dotted number gains the v (" + pill("Apothecary") + ")");
  check(pill("Everything") === "096cfc4b", "a commit hash stays bare (" + pill("Everything") + ")");
});

await group("why a card is stale", async () => {
  const p = await makePage((files) => {
    Object.assign(files.Everything, { stale: true, staleReason: "the last status write failed" });
    Object.assign(files.Rising, { stale: true, staleReason: null });
    Object.assign(files.Gnosis, { lastReleaseAt: "2026-10-01T12:00:00Z", staleReason: "left over" });
    Object.assign(files.Cattery, { stale: true, staleReason: "frozen", retired: { on: "2026-08-31" } });
  });
  const pills = (id) => p.card(id).byClass("stale-pill").length;
  check(pills("Everything") === 1 && meta(p, "Everything", "stale") === "the last status write failed", "a flagged card prints its reason");
  check(pills("Rising") === 1 && meta(p, "Rising", "stale") === undefined, "a flagged card with no reason keeps the bare pill");
  check(pills("Gnosis") === 1 && meta(p, "Gnosis", "stale") === undefined, "a card stale by the page's own clock keeps the bare pill");
  check(pills("Cattery") === 0 && !/frozen/.test(p.card("Cattery").textContent), "a retired card prints neither");
});

await group("a withheld finding", async () => {
  const p = await makePage((files) => {
    files.Gnosis.barRaise.topFinding = "REDACTED: withheld from the public copy.";
    files.Rising.barRaise.topFinding = "the save file grows without a limit";
  });
  check(p.card("Gnosis").byClass("top-finding").length === 0 && !/REDACTED/.test(p.card("Gnosis").textContent), "a withheld finding prints no line");
  check(p.card("Rising").byClass("top-finding")[0]?.textContent === "the save file grows without a limit", "an open finding still prints");
});

await group("roll-up actions", async () => {
  const p = await makePage((files) => {
    Object.assign(files.Rising.barRaise, { actionsOpen: 0, actions: [{ id: "listed-01" }], deferred: [{ id: "held-01" }] });
    Object.assign(files.Gnosis.barRaise, { actionsOpen: 2 });
    Object.assign(files.Apothecary.barRaise, { actionsOpen: 2, actions: [{ id: "open-01" }, { id: "open-02" }], deferred: [{ id: "held-01" }] });
    files.constellation.topActions = [
      { project: "Rising", id: "held-01", label: "waits on a ruling" },
      { project: "Rising", id: "listed-01", label: "still listed" },
      { project: "Rising", id: "closed-01", label: "finished since" },
      { project: "Rising", label: "names no finding" },
      { project: "Gnosis", label: "project has open work" },
      { project: "cross-cutting", label: "belongs to no project" },
    ];
  });
  const shown = () => p.nodes["cn-top-actions"].all((n) => n.tag === "li").map((n) => n.textContent.split("  ").pop().replace(/^.*?\/ \S+ /, "")).join("|");
  check(shown() === "waits on a ruling|still listed|project has open work|belongs to no project", "a deferred or listed finding stays, a closed one and one with no id go (" + shown() + ")");
  p.files.constellation.topActions = [
    { project: "cross-cutting", label: "REDACTED: withheld", redacted: true },
    { project: "cross-cutting", label: "a flagged row", redacted: true },
    { project: "Gnosis", label: "REDACTED: withheld with no flag" },
    { project: "Apothecary", id: "open-02", label: "one of two open" },
    { project: "Apothecary", id: "held-01", label: "parked beside them" },
    { project: "Apothecary", id: "shut-01", label: "finished beside them" },
    { project: "Apothecary", label: "names no finding" },
    { project: "Gnosis", label: "fourth to print" },
    { project: "Gnosis", label: "fifth to print" },
  ];
  await p.refresh();
  check(shown() === "one of two open|parked beside them|names no finding|fourth to print|fifth to print", "withheld rows and a finding closed beside open ones leave before the five are counted (" + shown() + ")");
});

await group("one refresh timer, and none while hidden", async () => {
  let p = await makePage(null, true);
  check(p.cards().length === 9, "a tab opened hidden still loads once");
  check(p.repeating() === 0, "a tab opened hidden has no timer (" + p.repeating() + ")");
  await p.show(true);
  check(p.repeating() === 1, "shown, it has one (" + p.repeating() + ")");
  await p.show(true);
  check(p.repeating() === 1, "a second show leaves one (" + p.repeating() + ")");
  await p.show(false);
  check(p.repeating() === 0, "hidden again, it has none (" + p.repeating() + ")");
  p = await makePage();
  check(p.repeating() === 1, "a tab opened in view has one timer");
  const was = p.asks.length;
  await p.tick(300000);
  check(p.asks.length === was * 2, "the timer refreshes after five minutes");
});

await group("a quick return asks for nothing", async () => {
  const p = await makePage();
  const each = p.asks.length;
  const added = async (fn) => { const was = p.asks.length; await fn(); return p.asks.length - was; };
  const back = () => added(async () => { await p.show(false); await p.show(true); });
  check(each === 11 && p.asks.every((a) => a.cache === "no-cache"), "each of the 11 requests asks the server first (" + each + ", " + p.asks[0].cache + ")");
  let n = 0;
  for (let i = 0; i < 3; i++) { p.now += 5000; n += await back(); }
  check(n === 0, "three quick returns after a complete load add no requests (" + n + ")");
  check(await added(p.refresh) === each, "the button asks at any time");
  p.now += 59999;
  check(await back() === 0, "a return just under a minute later asks for nothing");
  p.now += 1;
  check(await back() === each, "a return a minute later asks again");
  p.now -= 3600000;
  check(await back() === each, "a computer clock set back does not hold the refresh");
  for (const [name, answer] of [["Gnosis", 503], ["usage-today", "down"]]) {
    p.files[name] = answer;
    // Seconds after a good one, whose minute must not cover for the miss.
    p.now += 5000;
    await p.refresh();
    check(await back() > 0, "a return right after a refresh that missed " + name + " asks again");
    p.files[name] = name === "Gnosis" ? card(name) : { day: "2026-12-23", projects: {} };
    await p.refresh();
    check(await back() === 0, "a good refresh after it holds the next return");
  }
});

for (const how of ["stalled", "half"]) {
  await group("a file " + how, async () => {
    const p = await makePage((files) => { files.Budget = how; });
    check(p.limits() === 1, how + ": only the unanswered file keeps its limit (" + p.limits() + ")");
    await p.tick(19999);
    check(!p.nodes.grid || p.cards().length === 0, how + ": a slow file is not cut off before twenty seconds");
    await p.tick(1);
    check(p.nodes.grid && p.cards().length === 9 && /Card Gnosis/.test(p.card("Gnosis").textContent), how + ": the other cards draw at twenty seconds");
    check(/Budget\.json/.test(p.banner()) && !/Gnosis/.test(p.banner()), how + ": the banner names that file alone (" + p.banner() + ")");
    check(p.limits() === 0, how + ": no limit is left running");
    const was = p.asks.length;
    await p.show(false); await p.show(true);
    check(p.asks.length - was === 11, how + ": it does not count as a complete refresh");
  });
}

await group("a stalled refresh ends after a newer good one", async () => {
  const p = await makePage((files) => { files.Budget = "stalled"; });
  await p.tick(10000);
  p.files.Budget = card("Budget"); p.files.Rising = { ...card("Rising"), displayName: "Newer Rising" };
  await p.refresh();
  const time = p.text("last-refreshed");
  check(/Newer Rising/.test(p.text("grid")) && p.banner() === "", "the button draws the page while the first load waits");
  await p.tick(10000);
  check(/Newer Rising/.test(p.text("grid")) && p.banner() === "" && p.text("last-refreshed") === time, "the late one changes nothing (" + p.banner() + ")");
});

await group("a stalled refresh is cut off while a newer one still waits", async () => {
  const p = await makePage((files) => { files.Budget = "stalled"; });
  await p.tick(10000);
  p.files.Budget = "waits";
  await p.refresh();
  await p.tick(10000);
  check(/Budget\.json/.test(p.banner()), "the older one says what it missed (" + p.banner() + ")");
  await p.release();
  check(/Card Budget/.test(p.text("grid")) && /^refreshed /.test(p.text("last-refreshed")), "the newer one draws every card and a time");
  check(p.banner() === "", "and takes the older one's banner down (" + p.banner() + ")");
});

await group("the banner of a miss while the next refresh waits", async () => {
  const p = await makePage();
  p.files.Gnosis = 503;
  await p.refresh();
  check(/Gnosis\.json/.test(p.banner()), "the miss puts the banner up (" + p.banner() + ")");
  p.files.Gnosis = "waits";
  await p.refresh();
  check(/Gnosis\.json/.test(p.banner()), "it still names the file while the next answer is awaited (" + p.banner() + ")");
  await p.release();
  check(p.banner() === "", "a complete refresh takes it down (" + p.banner() + ")");
});

const newerBlock = (page, name) => {
  const start = page.indexOf("(newer-build:start)"), end = page.indexOf("/* (newer-build:end) */");
  if (!(start > 0 && end > start)) throw new Error("the newer-build block's two markers are not in " + name);
  return page.slice(page.indexOf("*/", start) + 2, end);
};

await group("the newer-build block is the dashboard's", async () => {
  // Whole-line comments go, and the storage key. Every other character has to match.
  const KEY = /BUILD_KEY = "(\w+)"/;
  const read = (page, name) => {
    const block = newerBlock(page, name);
    return { key: (KEY.exec(block) || [])[1], code: block.replace(/^[ \t]*\/\/.*\r?\n/gm, "").replace(KEY, "BUILD_KEY = KEY").replace(/\r\n/g, "\n").trim() };
  };
  const mine = read(html, "status/index.html"), theirs = read(readFileSync(join(root, "dashboard/index.html"), "utf8"), "dashboard/index.html");
  check(mine.code.length > 1000 && mine.code === theirs.code, "the code matches the dashboard's block");
  check(mine.key && theirs.key && mine.key !== theirs.key, "each page remembers its reload under a key of its own (" + mine.key + ", " + theirs.key + ")");
  check(html.split("buildWatch()").length - 1 === 2, "the watch is named once and started once");
});

const cut = html.lastIndexOf("</script>");
const nextBuild = html.slice(0, cut) + "var later = 1;\n" + html.slice(cut);

await group("a page left open takes a newer build once", async () => {
  const p = await makePage(null, false, html);
  check(p.reads.join() === "force-cache", "on opening, the page reads the copy the browser kept (" + p.reads + ")");
  const was = p.asks.length;
  await p.tick(1800000);
  check(p.reads.join() === "force-cache,no-cache,no-cache,no-cache", "it asks the site every ten minutes (" + p.reads + ")");
  check(p.reloads === 0, "the same build reloads nothing");
  check(p.asks.length === was * 7, "the cards still refresh every five minutes (" + p.asks.length + ")");
  p.live = nextBuild;
  await p.tick(600000);
  check(p.reloads === 1, "a changed script reloads the page (" + p.reloads + ")");
  await p.tick(10800000);
  check(p.reloads === 1, "three more hours on the same answer do not reload it again (" + p.reloads + ")");
});

await group("a hidden page never reloads", async () => {
  const p = await makePage(null, false, html);
  await p.show(false);
  p.live = nextBuild;
  const was = p.asks.length;
  await p.tick(7200000);
  check(p.reloads === 0 && p.reads.length === 1 && p.asks.length === was, "two hours hidden ask for nothing and reload nothing (" + p.reads + ")");
  await p.show(true);
  check(p.reloads === 1, "shown again, it takes the build at once (" + p.reloads + ")");
});

await group("somebody reading holds the reload", async () => {
  const p = await makePage(null, false, html);
  p.live = nextBuild;
  await p.tick(540000);
  p.onWindow.pointermove[0]();
  await p.tick(60000);
  check(p.reads.length === 2 && p.reloads === 0, "a pointer moved a minute ago holds it");
  await p.tick(120000);
  check(p.reloads === 1, "two quiet minutes later it reloads (" + p.reloads + ")");
});

await group("layout rules", async () => {
  const rule = (sel) => { const i = css.indexOf("\n  " + sel + " {"); if (i < 0) throw new Error("no rule for " + sel); return css.slice(i, css.indexOf("}", i)); };
  check(/@media \(max-width: 720px\) \{\s*\.grid \{ grid-template-columns: minmax\(0, 1fr\); \}/.test(css), "the phone grid's one column may shrink under its widest card");
  const bar = rule(".card .panel.bar-raise .lens-bars .bar");
  check(/flex: 0 1 9px/.test(bar) && /min-width: 0/.test(bar) && !/[^-]width: 9px/.test(bar), "the lens bars may shrink");
  for (const sel of [".card .name", ".constellation .label", ".card .panel .heading"]) check(/margin: 0/.test(rule(sel)), sel + " drops the heading's own margin");
  for (const sel of [".constellation .label", ".card .panel .heading"]) check(/font-weight: 400/.test(rule(sel)), sel + " keeps its weight");
  const small = [...css.matchAll(/([^{}]+)\{[^{}]*font-size:\s*([\d.]+)px/g)].filter((m) => Number(m[2]) < 11).map((m) => m[1].trim());
  check(!small.length, "no words are under 11 pixels (" + small.join(", ") + ")");
  check(/display: inline-block; padding: 4px 0/.test(rule(".crumb a")), "the breadcrumb links are at least 24 pixels tall");
  check(/padding: 4px 0/.test(rule(".card .panel.bar-raise .lens-scores summary")), "the lens scores line is at least 24 pixels tall");
});

if (failed) { console.log(failed + " status page check(s) failed"); process.exit(1); }
console.log("status page: all checks pass");
