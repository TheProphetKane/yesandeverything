// Self-test: a dashboard page left open takes the next build by itself, once, and only while
// nobody is using it.
//
//   node scripts/dashboard-newer-build.selftest.mjs
//
// The board stays open on a monitor for days. On 2026-12-22 the fix for its idle cost was live
// from 04:59, and the tab opened before it kept the old code until a reload by hand. The page now
// reads its own address every ten minutes while it shows and reloads when the styles and scripts
// in that answer differ from the ones it was built from.
//
// A page that reloads itself can loop, so most of this file is about when it must not: the same
// build twice, a second time inside an hour, with someone at the board, with the tab hidden, on a
// failed answer, and on a token the network writes into every answer.
//
// The block is cut out of the page between its two markers and run here against a fake page, so
// the test reads the code that ships.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE = "dashboard/index.html";
const html = readFileSync(join(root, FILE), "utf8");

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log("  FAIL  " + what); } };

const start = html.indexOf("(newer-build:start)"), end = html.indexOf("(newer-build:end)");
if (!(start > 0 && end > start)) {
  console.log("  FAIL  the block's two markers are not in " + FILE + ", so there is nothing to test");
  process.exit(1);
}
const block = html.slice(html.lastIndexOf("/*", start), html.lastIndexOf("/*", end));

const heldLine = (/^  window\.buildHeld = .*$/m.exec(html) || [])[0];
const MIN = 60000;
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };

// A fake page. Answers to the page's reads of its own address queue up in `answers`: a text, or
// "fail" for a dead network, or { ok: false } for a refused one.
const makeWorld = ({ kept, storageBroken, reducedData, noFetch, dialog, answers = [] } = {}) => {
  const w = { now: 1700000000000, answers: [...answers], asked: [], timers: [], intervals: [], onWindow: {}, onDocument: {}, reloads: 0, store: new Map(kept || []) };
  const storage = (fn) => (...a) => { if (storageBroken) throw new Error("storage is shut"); return fn(...a); };
  const world = {
    Date: { now: () => w.now },
    fetch: (url, opts) => {
      w.asked.push({ url, mode: opts && opts.cache });
      const a = w.answers.shift();
      if (a === undefined || a === "fail") return Promise.reject(new Error("no answer"));
      if (typeof a === "object") return Promise.resolve({ ok: a.ok, text: () => Promise.resolve(a.text || "") });
      return Promise.resolve({ ok: true, text: () => Promise.resolve(a) });
    },
    location: { pathname: "/dashboard/", reload: () => { w.reloads++; } },
    sessionStorage: { getItem: storage((k) => (w.store.has(k) ? w.store.get(k) : null)), setItem: storage((k, v) => { w.store.set(k, String(v)); }) },
    document: { hidden: false, addEventListener: (ev, fn) => { (w.onDocument[ev] ||= []).push(fn); } },
    setTimeout: (fn, ms) => { w.timers.push({ fn, ms }); return w.timers.length; },
    setInterval: (fn, ms) => { w.intervals.push({ fn, ms }); return w.intervals.length; },
  };
  world.window = {
    fetch: noFetch ? undefined : world.fetch,
    matchMedia: (q) => ({ matches: !!reducedData && /reduced-data/.test(q) }),
    addEventListener: (ev, fn) => { (w.onWindow[ev] ||= []).push(fn); },
  };
  vm.createContext(world);
  vm.runInContext(block + "\nbuildWatch();", world);
  // the page's own line that says a dialog is open, run against a dialog the test opens and shuts
  w.overlay = { hidden: !dialog };
  world.$ = (id) => (id === "overlay" ? w.overlay : null);
  if (heldLine) vm.runInContext(heldLine, world);
  return { w, world };
};
// Ten minutes pass and the page's own timer fires, with `answer` waiting for its read.
const tick = async (page, answer, minutes = 10) => {
  page.w.now += minutes * MIN;
  if (answer !== undefined) page.w.answers.push(answer);
  page.w.intervals.forEach((t) => t.fn());
  await settle();
};
const opened = async (opts) => { const page = makeWorld(opts); await settle(); return page; };

const pageOf = ({ style = "a{color:red}", script = "var a = 1;", body = "<p>board</p>", extra = "" } = {}) =>
  `<!doctype html>\n<html><head><style>${style}</style></head>\n<body>${body}\n<script>${script}</` + `script>${extra}</body></html>\n`;
const OLD = pageOf(), NEW = pageOf({ script: "var a = 2;" }), NEWER = pageOf({ script: "var a = 3;" });

// ---- 1. the mark: what counts as a build -------------------------------------------------------
{
  const { world } = await opened({ answers: [OLD] });
  const mark = world.buildOf;
  check(typeof mark === "function", "the block names buildOf, the mark of a copy of the page");
  if (typeof mark === "function") {
    check(mark(OLD) !== "" && mark(OLD) === mark(OLD), "one copy gives one mark");
    check(mark(OLD) !== mark(NEW), "a changed script is a new build");
    check(mark(OLD) !== mark(pageOf({ style: "a{color:blue}" })), "a changed style is a new build");
    check(mark(OLD) === mark(OLD.replace(/\n/g, "\r\n")), "line ends alone are not a new build");
    check(mark(OLD) === mark(pageOf({ extra: '<script src="https://static.example/beacon.js?v=7"></' + "script>" })), "a script loaded from another address is not the page's own");
    const token = (t) => pageOf({ extra: `<script>(function(){window.__CF$cv$params={r:'${t}',t:'${t}'};var a=document.createElement('script');a.src='/cdn-cgi/challenge-platform/scripts/jsd/main.js';})();</` + "script>" });
    check(mark(token("8f1a")) === mark(token("9c2b")) && mark(token("8f1a")) === mark(OLD), "a script the network writes in with a fresh token is not a new build");
    check(mark("") === "" && mark("<p>no code here</p>") === "" && mark(undefined) === "", "a copy with no code in it has no mark");
    check(mark(pageOf({ style: "ab", script: "c" })) !== mark(pageOf({ style: "a", script: "bc" })), "text moving from one block to the next is a new build");

    // the page that ships: every block of its own is inside the mark
    const own = [];
    for (const tag of ["style", "script"]) {
      let at = 0;
      for (;;) {
        const open = html.indexOf("<" + tag, at);
        if (open < 0) break;
        const body = html.indexOf(">", open) + 1, close = html.indexOf("</" + tag + ">", body);
        if (close < 0) break;
        if (!(tag === "script" && /\bsrc\s*=/.test(html.slice(open, body)))) own.push(html.slice(body, close));
        at = close + tag.length + 3;
      }
    }
    const chars = own.reduce((n, s) => n + s.replace(/\r\n?/g, "\n").length + 1, 0);
    check(own.length >= 3, "the page holds its style and its two scripts (found " + own.length + " blocks)");
    check(mark(html).split(":")[0] === String(chars), `the mark covers every block of the page's own (${mark(html).split(":")[0]} characters marked, ${chars} written)`);
    check(chars > 0.9 * html.length, "the styles and scripts are over nine tenths of the page, so a build that changes only markup is rare");
    const cut = html.indexOf("var BUILD_CHECK_MS");
    check(mark(html) !== mark(html.slice(0, cut) + "var BUILD_SEEN = 1; " + html.slice(cut)), "one line added to the page that ships is a new build");
  }
}

// ---- 2. the same build: nothing happens --------------------------------------------------------
{
  const page = await opened({ answers: [OLD] });
  check(page.w.asked.length === 1 && page.w.asked[0].mode === "force-cache" && page.w.asked[0].url === "/dashboard/", "on opening, the page reads the copy the browser kept of its own address");
  check(page.w.intervals.length === 1 && page.w.intervals[0].ms === 10 * MIN, "one timer, every ten minutes");
  await tick(page, OLD);
  await tick(page, OLD);
  check(page.w.asked.length === 3 && page.w.asked[1].mode === "no-cache" && page.w.asked[2].mode === "no-cache", "each check asks the server, which answers with no body while its copy is the one kept");
  check(page.w.reloads === 0 && page.w.store.size === 0, "the same build never reloads the page");
}

// ---- 3. a newer build, nobody at the board: one reload -----------------------------------------
let takenNote = null;
{
  const page = await opened({ answers: [OLD] });
  await tick(page, NEW);
  check(page.w.reloads === 1, "a newer build reloads the quiet board (reloads: " + page.w.reloads + ")");
  takenNote = page.w.store.get("dashBuildTaken");
  check(typeof takenNote === "string" && takenNote === page.world.buildOf(NEW) + "@" + page.w.now, "the page writes down which build it reloaded for, and when, before it reloads");
}

// ---- 4. the reload did not take: never a second one for that build -----------------------------
{
  // the browser hands back the old copy again, and the live one is still the newer build
  const page = await opened({ answers: [OLD], kept: [["dashBuildTaken", takenNote]] });
  page.w.now = Number(takenNote.split("@")[1]) + 2 * MIN;
  for (let i = 0; i < 8; i++) await tick(page, NEW);
  check(page.w.reloads === 0, "a build already reloaded for is never reloaded for again, eighty minutes on");
}

// ---- 5. one reload an hour, whatever the builds do ---------------------------------------------
{
  const page = await opened({ answers: [OLD], kept: [["dashBuildTaken", takenNote]] });
  page.w.now = Number(takenNote.split("@")[1]) + 25 * MIN;
  await tick(page, NEWER);
  await tick(page, NEWER);
  check(page.w.reloads === 0, "a second new build inside the hour waits (35 and 45 minutes after the last reload)");
  await tick(page, NEWER);
  await tick(page, NEWER);
  check(page.w.reloads === 1, "and is taken once the hour is up");
}

// ---- 6. someone is at the board: wait for two quiet minutes ------------------------------------
for (const [where, ev] of [["onWindow", "pointermove"], ["onWindow", "pointerdown"], ["onWindow", "keydown"], ["onWindow", "wheel"], ["onWindow", "touchstart"], ["onDocument", "scroll"]]) {
  const page = await opened({ answers: [OLD] });
  const touch = (page.w[where][ev] || [])[0];
  check(typeof touch === "function", "the page listens for " + ev);
  if (!touch) continue;
  page.w.now += 9 * MIN;
  touch();
  await tick(page, NEW, 1);
  check(page.w.reloads === 0 && page.w.timers.length === 1, "a " + ev + " a minute ago holds the reload");
  if (page.w.timers.length !== 1) continue;
  check(page.w.timers[0].ms > 55000 && page.w.timers[0].ms <= 2 * MIN, "and the page looks again when the two minutes are up (" + page.w.timers[0].ms + " ms)");
  // touched again while waiting: still held
  page.w.now += 50000;
  touch();
  page.w.now += page.w.timers[0].ms - 50000;
  page.w.timers.shift().fn();
  check(page.w.reloads === 0 && page.w.timers.length === 1, "a second " + ev + " while waiting holds it again");
  page.w.now += page.w.timers[0].ms;
  page.w.timers.shift().fn();
  check(page.w.reloads === 1, "two quiet minutes after the last " + ev + ", the page reloads");
}

// ---- 7. a hidden tab reads nothing; a tab shown again checks at once ---------------------------
{
  const page = await opened({ answers: [OLD] });
  page.world.document.hidden = true;
  await tick(page);
  await tick(page);
  check(page.w.asked.length === 1 && page.w.reloads === 0, "a hidden tab does not read its address");
  page.world.document.hidden = false;
  page.w.answers.push(NEW);
  (page.w.onDocument.visibilitychange || []).forEach((fn) => fn());
  await settle();
  check(page.w.asked.length === 2 && page.w.reloads === 1, "a tab shown again checks at once and takes the build");
}
{
  const page = await opened({ answers: [OLD] });
  await tick(page, OLD);
  page.w.now += 2 * MIN;
  (page.w.onDocument.visibilitychange || []).forEach((fn) => fn());
  (page.w.onDocument.visibilitychange || []).forEach((fn) => fn());
  await settle();
  check(page.w.asked.length === 2, "flipping between tabs does not read the address again inside ten minutes");
}
{
  // the build arrives while the tab is hidden behind a pending wait
  const page = await opened({ answers: [OLD] });
  page.w.now += 9 * MIN;
  page.w.onWindow.pointermove[0]();
  await tick(page, NEW, 1);
  page.world.document.hidden = true;
  page.w.now += 3 * MIN;
  page.w.timers.shift().fn();
  check(page.w.reloads === 0, "a tab hidden while it waited does not reload out of sight");
  page.world.document.hidden = false;
  await tick(page, NEW);
  check(page.w.reloads === 1, "and takes the build at the next check after it shows again");
}

// ---- 8. a bad answer is not a build ------------------------------------------------------------
{
  const page = await opened({ answers: [OLD] });
  await tick(page, "fail");
  await tick(page, { ok: false, text: NEW });
  await tick(page, "");
  await tick(page, "<p>the host's error page, with no code in it</p>");
  check(page.w.reloads === 0 && page.w.store.size === 0, "a dead network, a refusal, an empty answer, and an error page reload nothing");
  await tick(page, NEW);
  check(page.w.reloads === 1, "and the next good answer is still read");
}

// ---- 9. the browser kept no copy: the first live answer stands in ------------------------------
{
  const page = await opened({ answers: ["fail"] });
  await tick(page, OLD);
  check(page.w.reloads === 0, "with no kept copy, the first live answer is taken as the build the page runs");
  await tick(page, OLD);
  await tick(page, NEW);
  check(page.w.reloads === 1, "and a later change is still a newer build");
}

// ---- 10. no storage, no reload -----------------------------------------------------------------
{
  const page = await opened({ answers: [OLD], storageBroken: true });
  for (let i = 0; i < 3; i++) await tick(page, NEW);
  check(page.w.reloads === 0, "where storage cannot remember the reload, the page never reloads itself");
}

// ---- 11. a build that went back ----------------------------------------------------------------
{
  const page = await opened({ answers: [OLD] });
  page.w.now += 9 * MIN;
  page.w.onWindow.keydown[0]();
  await tick(page, NEW, 1);
  await tick(page, OLD);
  page.w.timers.splice(0).forEach((t) => t.fn());
  check(page.w.reloads === 0, "a newer build withdrawn before the board went quiet reloads nothing");
}

// ---- 12. where the watch does not start --------------------------------------------------------
for (const [opts, why] of [[{ reducedData: true }, "a reader who asked for less data"], [{ noFetch: true }, "a browser with no fetch"]]) {
  const page = await opened({ answers: [OLD], ...opts });
  check(page.w.asked.length === 0 && page.w.intervals.length === 0 && Object.keys(page.w.onWindow).length === 0, "no watch for " + why);
}

// ---- 13. the page wires it, once, and reads nothing off itself ---------------------------------
{
  const after = html.slice(html.indexOf("*/", end) + 2).trimStart();
  check(after.startsWith("buildWatch();"), "the page starts the watch right after the block");
  check(html.split("buildWatch()").length - 1 === 2, "the watch is named once and started once");
  check(!/querySelector|getElementsBy|outerHTML|innerHTML/.test(block), "the block never reads the running page, which an extension may have added to");
  check(!/requestAnimationFrame/.test(block), "the block asks for no frame");
}

// ---- 14. a dialog somebody is reading ----------------------------------------------------------
{
  check(!!heldLine, "the page says when a dialog holds the reload");
  // The next timer the page armed runs when it is due.
  const wake = (page) => { const t = page.w.timers.shift(); if (!t) return false; page.w.now += t.ms; t.fn(); return true; };
  const reading = async () => {
    const page = await opened({ answers: [OLD], dialog: true });
    page.w.now += 5 * MIN;
    page.w.onWindow.pointerdown[0]();
    await tick(page, NEW, 5);
    return page;
  };
  let page = await reading();
  check(page.w.reloads === 0 && page.w.timers.length === 1, "an open dialog holds the reload after two quiet minutes");
  check(wake(page) && page.w.reloads === 0 && page.w.timers.length === 1, "and still holds it when the page looks again");
  page.w.overlay.hidden = true;
  page.w.onWindow.keydown[0]();
  const shut = page.w.now;
  page.w.now += MIN;
  page.w.timers[0].ms = 0;
  wake(page);
  check(page.w.reloads === 0, "a dialog shut a minute ago still counts as somebody there");
  wake(page);
  check(page.w.reloads === 1 && page.w.now - shut >= 2 * MIN && page.w.now - shut < 3 * MIN, "two quiet minutes after it shuts, the page reloads");

  page = await reading();
  let looks = 0;
  while (page.w.reloads === 0 && looks < 100 && wake(page)) looks++;
  check(page.w.reloads === 1 && looks > 20 && looks < 40, "an hour without input lets the reload go, dialog or not (" + looks + " looks)");

  // back at the tab after a quarter of an hour, and then after two hours, with a dialog open
  for (const away of [15, 120]) {
    page = await opened({ answers: [OLD], dialog: true });
    page.w.onWindow.pointerdown[0]();
    page.world.document.hidden = true;
    page.w.onDocument.visibilitychange.forEach((fn) => fn());
    page.w.now += away * MIN;
    page.world.document.hidden = false;
    page.w.answers.push(NEW);
    page.w.onDocument.visibilitychange.forEach((fn) => fn());
    await settle();
    check(page.w.asked.length === 2 && page.w.reloads === 0 && page.w.timers.length === 1, "a return after " + away + " minutes to an open dialog does not reload under it");
  }
}

console.log(failed ? `${failed} fault(s) in the open board's own reload` : "  ok    an open board takes a newer build once, while nobody is at it");
process.exit(failed ? 1 : 0);
