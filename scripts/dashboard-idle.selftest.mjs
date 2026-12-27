// Self-test: the idle motion of the dashboard and of the homepage steps on one clock, and nothing
// on either page asks for a frame at the screen's own rate for as long as the page is open.
//
//   node scripts/dashboard-idle.selftest.mjs
//
// The dashboard sat open on a 240 hertz monitor and drew itself 240 times a second: the sky, the
// chart's scan line and six endless style animations each asked for the next frame. Measured on
// 2026-12-22 with nobody touching it, that was one processor core in the page, one and a half in
// the browser's graphics process, and an eighth of the graphics card. The game benches on the same
// machine read a sixth to a quarter slower while it was open. The homepage cost the same, and its
// page never caught up with the screen. Stopping any one motion saved almost nothing, so the rule
// is about all of them: one clock a page, and every endless motion on it.
//
// On the clock, the homepage's page still took three quarters of a core. Its constellation built a
// colour string for each of about 7,000 links a draw. Section 6 holds the fix: one colour a draw.
//
// Each page is self-contained, so each carries its own copy of the clock. The copy is cut out of
// the page between its two markers and run here against a fake page, so the test reads the code
// that ships, and the two copies are held to one text.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGES = [
  { file: "dashboard/index.html", draws: ["frame", "loop"] }, // the sky, the chart's scan line
  { file: "index.html", draws: ["loop"], links: true },       // the constellation
];

let failed = 0;
let page = "";
const check = (ok, what) => { if (!ok) { failed++; console.log("  FAIL  " + page + ": " + what); } };

// A fake page: frames and timers queue up until the test runs them, and the animations are plain
// records that remember what was done to them.
const makePage = (block, reduced, animations) => {
  const frames = [], timers = [];
  const anim = (a) => ({
    playState: a.state || "running", currentTime: a.at || 0, pauses: 0,
    effect: { target: a.target === null ? null : { rule: a.rule || "running" }, pseudoElement: a.pseudo || null, getComputedTiming: () => ({ iterations: a.endless ? Infinity : 1 }) },
    pause() { this.pauses++; this.playState = "paused"; },
  });
  const list = animations.map(anim);
  const fake = {
    REDUCED: reduced, reduceMotion: reduced, frames, timers, list, styleReads: 0, writesBeforeLastRead: 0,
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    document: { getAnimations: () => list },
    getComputedStyle: (target) => { fake.styleReads++; fake.writesBeforeLastRead = list.reduce((n, a) => n + a.pauses, 0); return { animationPlayState: target.rule }; },
    Math, String, Infinity,
  };
  vm.createContext(fake);
  vm.runInContext(block, fake);
  return fake;
};
const runTimers = (fake) => fake.timers.splice(0).forEach((t) => t.fn());
const runFrames = (fake, now) => fake.frames.splice(0).forEach((fn) => fn(now));
// One step of the clock at `now`: its timer fires, then the frame it asked for.
const step = (fake, now) => { runTimers(fake); runFrames(fake, now); };

// The functions in a script that ask for their own next frame with nothing to end them, each with
// the line that asks. A condition made only of the reduced-motion flag is read once at load and
// never changes, so it ends nothing: the dashboard's sky once ran for ever behind one.
const FLAG = /^(REDUCED|reduceMotion|prefersReduce)$/;
const onlyFlags = (condition) => condition.split(/&&|\|\|/).every((part) => FLAG.test(part.replace(/[!()\s]/g, "")));
const findSelfLoops = (script) => {
  const loops = [];
  for (const m of script.matchAll(/requestAnimationFrame\((\w+)\)/g)) {
    const name = m[1], before = script.slice(0, m.index);
    // The nearest start of that function ahead of the request, in any of its three forms.
    const start = [...before.matchAll(new RegExp("\\bfunction " + name + "\\s*\\(|\\b" + name + "\\s*=\\s*(?:async\\s+)?(?:function\\b[^(]*\\(|(?:\\([^()]*\\)|\\w+)\\s*=>\\s*)", "g"))].pop();
    if (!start) continue;
    let i = start.index + start[0].length;
    const arrow = /=>\s*$/.test(start[0]);
    if (!arrow) { // step over the parameters to the body's own opening brace
      for (let depth = 1; depth && i < m.index; i++) { if (script[i] === "(") depth++; else if (script[i] === ")") depth--; }
      i = script.indexOf("{", i);
    }
    let inside = true; // is the request inside that function's own body?
    if (script[i] === "{") {
      if (i >= m.index) continue;
      for (let depth = 0; inside && i < m.index; i++) { if (script[i] === "{") depth++; else if (script[i] === "}" && --depth === 0) inside = false; }
    } else { // an arrow with no braces ends at the first comma, semicolon, or closing bracket of its own
      for (let depth = 0; inside && i < m.index; i++) {
        if ("([{".includes(script[i])) depth++;
        else if (")]}".includes(script[i])) { if (--depth < 0) inside = false; }
        else if (depth === 0 && ",;".includes(script[i])) inside = false;
      }
    }
    if (!inside) continue;
    const lineAt = before.lastIndexOf("\n") + 1, lineEnd = script.indexOf("\n", m.index);
    const ahead = script.slice(lineAt, m.index);
    const ends = [...ahead.matchAll(/\bif \(([^)]*)\)/g)].some((c) => !ahead.slice(c.index + c[0].length).includes(";") && !onlyFlags(c[1]));
    if (!ends) loops.push(name + ": " + script.slice(lineAt, lineEnd < 0 ? undefined : lineEnd).trim().slice(0, 90));
  }
  return loops;
};

// The scan is tried on small scripts first: an endless loop in each form is found, and one that
// ends is let through.
page = "the scan for endless loops";
for (const [what, text, found] of [
  ["a plain loop", "function frame(t) {\n  draw(t);\n  requestAnimationFrame(frame);\n}", 1],
  ["the old sky's loop behind the reduced-motion flag", "function frame(t) {\n  draw(t);\n  if (!REDUCED) requestAnimationFrame(frame);\n}", 1],
  ["a loop behind two reduced-motion flags", "function frame(t) {\n  if (!reduceMotion && !(prefersReduce)) requestAnimationFrame(frame);\n}", 1],
  ["an arrow loop", "const spin = (t) => {\n  draw(t);\n  requestAnimationFrame(spin);\n};", 1],
  ["an arrow loop with no braces", "const spin = () => requestAnimationFrame(spin);", 1],
  ["a loop in a function held by a name", "var spin = function (t) {\n  draw(t);\n  requestAnimationFrame(spin);\n};", 1],
  ["a loop whose parameter has braces of its own", "function frame({ t } = {}) {\n  requestAnimationFrame(frame);\n}", 1],
  ["a request behind t < 1", "function frame(t) {\n  if (t < 1) requestAnimationFrame(frame);\n}", 0],
  ["an arrow's request behind t < 1", "const frame = (t) => {\n  if (t < 1) requestAnimationFrame(frame);\n};", 0],
  ["a request behind a flag and t < 1", "function frame(t) {\n  if (!REDUCED && t < 1) requestAnimationFrame(frame);\n}", 0],
  ["a request behind ++n < 40", "function m(t) { p = t; if (++n < 40) requestAnimationFrame(m); }", 0],
  ["a first request made outside the function", "const frame = (t) => { draw(t); };\nrequestAnimationFrame(frame);", 0],
]) {
  const loops = findSelfLoops(text);
  check(loops.length === found, what + (found ? " is reported" : " is let through") + " (" + (loops.join(" | ") || "nothing reported") + ")");
}

const copies = [];
for (const p of PAGES) {
  page = p.file;
  const html = readFileSync(join(root, p.file), "utf8");
  const start = html.indexOf("(idle-clock:start)");
  const end = html.indexOf("(idle-clock:end)");
  if (!(start > 0 && end > start)) { check(false, "the clock's two markers are not in the page, so there is no clock to test"); continue; }
  const block = html.slice(html.lastIndexOf("/*", start), html.lastIndexOf("/*", end));
  copies.push(block.slice(block.indexOf("var IDLE_FPS")).split("\n").map((l) => l.trim()).join("\n"));

  // 1. The rate: one timer per step, a little under a thirtieth of a second, and one frame per step.
  {
    const fake = makePage(block, false, []);
    check(vm.runInContext("IDLE_FPS", fake) === 30, "the clock steps 30 times a second");
    check(fake.timers.length === 1, "the clock arms itself once at load (" + fake.timers.length + " timers)");
    check(fake.timers[0].ms > 20 && fake.timers[0].ms < 1000 / 30, "a step's timer sleeps most of a thirtieth of a second (" + fake.timers[0].ms.toFixed(1) + " ms)");
    let calls = 0;
    vm.runInContext("idleEach", fake)(() => { calls++; });
    vm.runInContext("idleEach", fake)(() => { calls++; });
    check(fake.timers.length === 1, "two subscribers share the one timer (" + fake.timers.length + ")");
    fake.frames.length = 0; // the frames that read the screen's own frame time belong to load, not to the clock
    for (let i = 1; i <= 30; i++) {
      runTimers(fake);
      check(fake.frames.length === 1, "step " + i + " asks for exactly one frame (" + fake.frames.length + ")");
      runFrames(fake, i * 33);
    }
    check(calls === 60, "each subscriber is called once a step (" + calls + " calls over 30 steps for 2)");
  }

  // 2. A subscriber that answers false is dropped, and the others stay.
  {
    const fake = makePage(block, false, []);
    fake.frames.length = 0;
    let gone = 0, kept = 0;
    vm.runInContext("idleEach", fake)(() => { gone++; return false; });
    vm.runInContext("idleEach", fake)(() => { kept++; });
    for (let i = 1; i <= 3; i++) step(fake, i * 33);
    check(gone === 1 && kept === 3, "a subscriber that answers false is called once more and then dropped (" + gone + ", " + kept + ")");
  }

  // 3. Endless style animations are held and moved on by the step; the rest are left alone.
  {
    const fake = makePage(block, false, [
      { endless: true, at: 1000 },                          // 0: runs, so it is held and stepped
      { endless: false, at: 50 },                           // 1: an entrance, left alone
      { endless: true, at: 700, rule: "paused" },           // 2: the ticker under the pointer rests
      { endless: true, at: 400, state: "paused" },          // 3: already held by an earlier step
      { endless: true, at: 0, pseudo: "::after" },          // 4: a drifting backdrop on a pseudo-element
      { endless: true, at: 9, target: null },               // 5: no element behind it, left alone
    ]);
    fake.frames.length = 0;
    step(fake, 1000);
    check(fake.list[0].pauses === 1 && fake.list[0].currentTime === 1000, "the first step holds an endless animation where it stands");
    step(fake, 1033);
    check(fake.list[0].currentTime === 1033 && fake.list[0].pauses === 1, "the next step moves it on by the step's length and holds it once (" + fake.list[0].currentTime + ")");
    check(fake.list[3].currentTime === 433, "an animation held earlier moves on the same way (" + fake.list[3].currentTime + ")");
    check(fake.list[4].currentTime === 33, "an animation on a pseudo-element is stepped too (" + fake.list[4].currentTime + ")");
    check(fake.list[1].pauses === 0 && fake.list[1].currentTime === 50, "an animation that ends is never touched");
    check(fake.list[5].pauses === 0 && fake.list[5].currentTime === 9, "an animation with no element behind it is never touched");
    check(fake.list[2].currentTime === 700, "an animation its style rule rests stays where it is (" + fake.list[2].currentTime + ")");
    fake.list[2].effect.target.rule = "running";
    step(fake, 1066);
    check(fake.list[2].currentTime === 733, "and it moves again once the rule lets go (" + fake.list[2].currentTime + ")");
    step(fake, 60000);
    check(fake.list[0].currentTime === 1066 + 250, "a long gap, a tab hidden for a minute, moves it by a quarter second at most (" + fake.list[0].currentTime + ")");
    const before = fake.styleReads;
    fake.list.forEach((a) => { if (a.effect.target) a.playState = "running"; a.pauses = 0; });
    step(fake, 60033);
    check(fake.styleReads - before === 4 && fake.writesBeforeLastRead === 0, "every style rule is read before any animation is written (" + (fake.styleReads - before) + " reads, " + fake.writesBeforeLastRead + " writes ahead of the last)");
  }

  // 4. Reduced motion starts no clock.
  {
    const fake = makePage(block, true, [{ endless: true, at: 5 }]);
    vm.runInContext("idleEach", fake)(() => {});
    check(fake.timers.length === 0 && fake.frames.length === 0, "reduced motion arms no timer and asks for no frame");
  }

  // 5. Nothing else on the page asks for a frame every frame: a function that requests its own next
  //    frame is a loop at the screen's rate unless the request sits behind a condition that ends.
  const script = html.slice(html.indexOf("<script"));
  const selfLoops = findSelfLoops(script);
  check(selfLoops.length === 0, "no function asks for its own next frame without a condition (" + selfLoops.join(" | ") + ")");
  for (const fn of p.draws) check(script.includes("idleEach(" + fn + ")"), "the drawing function " + fn + " is on the clock");

  // 6. The constellation sets one colour and one width for its links a draw. It used to build a
  //    colour string for every link, about 7,000 a draw while the nodes spell the name, and the
  //    browser parsed each one: that alone was half a processor core at 30 draws a second. The
  //    drawing function is cut out of the page and run against a canvas that only counts.
  if (p.links) {
    const at = script.indexOf("function loop(ts) {");
    let depth = 0, end = -1;
    for (let i = script.indexOf("{", at); at > 0 && i < script.length; i++) {
      if (script[i] === "{") depth++; else if (script[i] === "}" && --depth === 0) { end = i + 1; break; }
    }
    check(end > at && at > 0, "the constellation's drawing function is in the page");
    if (end > at && at > 0) {
      const N = 40, PAIRS = N * (N - 1) / 2; // every pair of these nodes is in reach of each other
      const seen = { strokes: 0, colours: 0, widths: 0, linkAlphas: [], dotAlphas: [] };
      const ctx = {
        alpha: 1, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, arc() {},
        stroke() { seen.strokes++; seen.linkAlphas.push(this.alpha); },
        fill() { seen.dotAlphas.push(this.alpha); },
        set strokeStyle(v) { seen.colours++; }, set lineWidth(v) { seen.widths++; }, set fillStyle(v) {},
        set globalAlpha(v) { this.alpha = v; }, get globalAlpha() { return this.alpha; },
      };
      const nodes = [];
      for (let i = 0; i < N; i++) nodes.push({ x: 100 + (i % 8) * 10, y: 100 + Math.floor(i / 8) * 10, vx: 0.05, vy: -0.05 });
      const world = {
        ctx, nodes, small: false, touch: true, last: 0, VSYNC: 1000 / 60, t0: 0, HOLD: 1500, W: 2000, H: 1800, dpr: 2,
        link: 310, link2: 310 * 310, mouse: { x: -99999, y: -99999 }, performance: { now: () => 5000 }, Math,
      };
      let ran = "";
      try { vm.createContext(world); vm.runInContext(script.slice(at, end) + "\nloop(0); loop(33);", world); } catch (e) { ran = String(e.message || e); }
      check(!ran, "the drawing function runs against the counting canvas (" + ran + ")");
      if (!ran) {
        check(seen.strokes === 2 * PAIRS, "a draw strokes every link in reach (" + seen.strokes + " over two draws of " + PAIRS + ")");
        check(seen.colours <= 2 && seen.widths <= 2, "the links' colour and width are set once a draw, never once a link (" + seen.colours + " colours and " + seen.widths + " widths over two draws)");
        const nearest = 0.32 * (1 - 10 / 310); // the first link drawn joins two nodes 10 apart
        check(Math.abs(seen.linkAlphas[0] - nearest) < 1e-9, "a link's strength rides on the context's alpha, stronger the nearer (" + seen.linkAlphas[0] + ")");
        check(seen.linkAlphas.every((a) => a > 0 && a <= 0.32), "no link is drawn stronger than 0.32 or at nothing");
        check(seen.dotAlphas.length === 2 * N && seen.dotAlphas.every((a) => a === 1), "every dot is drawn at full strength, so the alpha is put back after the links");
      }
    }
  }
}

// 7. Reduced motion stills every endless animation the dashboard's stylesheet starts, and the
//    ticker rests for the keyboard as it does for the pointer.
{
  page = "dashboard/index.html";
  const html = readFileSync(join(root, page), "utf8");
  const css = html.slice(html.indexOf("<style>") + 7, html.indexOf("</style>")).replace(/\/\*[\s\S]*?\*\//g, "");
  const endless = [], stilled = new Set();
  const read = (text, reduced) => {
    for (let i = 0; i < text.length;) {
      const open = text.indexOf("{", i);
      if (open < 0) return;
      let depth = 1, j = open + 1;
      for (; depth && j < text.length; j++) { if (text[j] === "{") depth++; else if (text[j] === "}") depth--; }
      const head = text.slice(i, open).trim(), body = text.slice(open + 1, j - 1);
      i = j;
      if (head.startsWith("@media")) { read(body, reduced || /prefers-reduced-motion: reduce/.test(head)); continue; }
      if (head.startsWith("@")) continue;
      const names = head.split(",").map((x) => x.trim());
      if (reduced && /animation:\s*none|display:\s*none/.test(body)) names.forEach((n) => stilled.add(n));
      else if (/animation:[^;]*\binfinite\b/.test(body)) endless.push(...names);
    }
  };
  read(css, false);
  check(endless.length >= 7, "the stylesheet's endless animations are found (" + endless.length + ")");
  const loose = endless.filter((n) => !stilled.has(n));
  check(loose.length === 0, "reduced motion stills every one of them (" + loose.join(", ") + ")");
  const rests = (css.match(/([^{}]*)\{\s*animation-play-state:\s*paused;?\s*\}/) || ["", ""])[1];
  check(rests.includes(".ticker:hover .tk") && rests.includes(".ticker:focus-visible .tk"), "the ticker rests on focus as well as under the pointer");
}

page = "both pages";
check(copies.length === PAGES.length && copies.every((c) => c === copies[0]), "the copies of the clock read the same, line for line");

console.log(failed ? `${failed} fault(s) in the idle clock` : `  ok    ${PAGES.length} pages step their idle motion on one clock, 30 times a second`);
process.exit(failed ? 1 : 0);
