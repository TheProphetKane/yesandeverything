// Self-test: the dashboard's idle motion steps on one clock, and nothing on the page asks for a
// frame at the screen's own rate for as long as the page is open.
//
//   node scripts/dashboard-idle.selftest.mjs
//
// The board sat open on a 240 hertz monitor and drew itself 240 times a second: the sky, the
// chart's scan line and six endless style animations each asked for the next frame. Measured on
// 2026-12-22 with nobody touching it, that was one processor core in the page, one and a half in
// the browser's graphics process, and an eighth of the graphics card. The game benches on the same
// machine read a sixth to a quarter slower while it was open. Stopping any one of the eight saved
// almost nothing, so the rule is about all of them: one clock, and every endless motion on it.
//
// The clock is cut out of dashboard/index.html between its two markers and run here against a fake
// page, so the test reads the code that ships.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "dashboard", "index.html"), "utf8");

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log("  FAIL  " + what); } };

const start = html.indexOf("(idle-clock:start)");
const end = html.indexOf("(idle-clock:end)");
check(start > 0 && end > start, "the clock's two markers are in the page");
if (failed) { console.log("1 fault(s) in the dashboard's idle clock: without its markers there is no clock to test"); process.exit(1); }
const block = html.slice(html.lastIndexOf("/*", start), html.lastIndexOf("/*", end));

// A fake page: frames and timers queue up until the test runs them, and the animations are plain
// records that remember what was done to them.
const makePage = (reduced, animations) => {
  const frames = [], timers = [];
  const anim = (a) => ({
    playState: a.state || "running", currentTime: a.at || 0, pauses: 0,
    effect: { target: a.target === null ? null : { rule: a.rule || "running" }, pseudoElement: a.pseudo || null, getComputedTiming: () => ({ iterations: a.endless ? Infinity : 1 }) },
    pause() { this.pauses++; this.playState = "paused"; },
  });
  const list = animations.map(anim);
  const page = {
    REDUCED: reduced, frames, timers, list, styleReads: 0, writesBeforeLastRead: 0,
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    document: { getAnimations: () => list },
    getComputedStyle: (target) => { page.styleReads++; page.writesBeforeLastRead = list.reduce((n, a) => n + a.pauses, 0); return { animationPlayState: target.rule }; },
    Math, String, Infinity,
  };
  vm.createContext(page);
  vm.runInContext(block, page);
  return page;
};
const runTimers = (page) => page.timers.splice(0).forEach((t) => t.fn());
const runFrames = (page, now) => page.frames.splice(0).forEach((fn) => fn(now));
// One step of the clock at `now`: its timer fires, then the frame it asked for.
const step = (page, now) => { runTimers(page); runFrames(page, now); };

// 1. The rate: one timer per step, a little under a thirtieth of a second, and one frame per step.
{
  const page = makePage(false, []);
  check(vm.runInContext("IDLE_FPS", page) === 30, "the clock steps 30 times a second");
  check(page.timers.length === 1, "the clock arms itself once at load (" + page.timers.length + " timers)");
  check(page.timers[0].ms > 20 && page.timers[0].ms < 1000 / 30, "a step's timer sleeps most of a thirtieth of a second (" + page.timers[0].ms.toFixed(1) + " ms)");
  runFrames(page, 0); // the 40 frames that read the screen's own frame time belong to load, not to the clock
  let calls = 0;
  vm.runInContext("idleEach", page)(() => { calls++; });
  vm.runInContext("idleEach", page)(() => { calls++; });
  check(page.timers.length === 1, "two subscribers share the one timer (" + page.timers.length + ")");
  page.frames.length = 0;
  for (let i = 1; i <= 30; i++) {
    runTimers(page);
    check(page.frames.length === 1, "step " + i + " asks for exactly one frame (" + page.frames.length + ")");
    runFrames(page, i * 33);
  }
  check(calls === 60, "each subscriber is called once a step (" + calls + " calls over 30 steps for 2)");
}

// 2. A subscriber that answers false is dropped, and the others stay.
{
  const page = makePage(false, []);
  page.frames.length = 0;
  let gone = 0, kept = 0;
  vm.runInContext("idleEach", page)(() => { gone++; return false; });
  vm.runInContext("idleEach", page)(() => { kept++; });
  for (let i = 1; i <= 3; i++) step(page, i * 33);
  check(gone === 1 && kept === 3, "a subscriber that answers false is called once more and then dropped (" + gone + ", " + kept + ")");
}

// 3. Endless style animations are held and moved on by the step; the rest are left alone.
{
  const page = makePage(false, [
    { endless: true, at: 1000 },                          // 0: runs, so it is held and stepped
    { endless: false, at: 50 },                           // 1: an entrance, left alone
    { endless: true, at: 700, rule: "paused" },           // 2: the ticker under the pointer rests
    { endless: true, at: 400, state: "paused" },          // 3: already held by an earlier step
    { endless: true, at: 0, pseudo: "::after" },          // 4: the nebula, on a pseudo-element
    { endless: true, at: 9, target: null },               // 5: no element behind it, left alone
  ]);
  page.frames.length = 0;
  step(page, 1000);
  check(page.list[0].pauses === 1 && page.list[0].currentTime === 1000, "the first step holds an endless animation where it stands");
  step(page, 1033);
  check(page.list[0].currentTime === 1033 && page.list[0].pauses === 1, "the next step moves it on by the step's length and holds it once (" + page.list[0].currentTime + ")");
  check(page.list[3].currentTime === 433, "an animation held earlier moves on the same way (" + page.list[3].currentTime + ")");
  check(page.list[4].currentTime === 33, "an animation on a pseudo-element is stepped too (" + page.list[4].currentTime + ")");
  check(page.list[1].pauses === 0 && page.list[1].currentTime === 50, "an animation that ends is never touched");
  check(page.list[5].pauses === 0 && page.list[5].currentTime === 9, "an animation with no element behind it is never touched");
  check(page.list[2].currentTime === 700, "an animation its style rule rests stays where it is (" + page.list[2].currentTime + ")");
  page.list[2].effect.target.rule = "running";
  step(page, 1066);
  check(page.list[2].currentTime === 733, "and it moves again once the rule lets go (" + page.list[2].currentTime + ")");
  step(page, 60000);
  check(page.list[0].currentTime === 1066 + 250, "a long gap, a tab hidden for a minute, moves it by a quarter second at most (" + page.list[0].currentTime + ")");
  const before = page.styleReads;
  page.list.forEach((a) => { if (a.effect.target) a.playState = "running"; a.pauses = 0; });
  step(page, 60033);
  check(page.styleReads - before === 4 && page.writesBeforeLastRead === 0, "every style rule is read before any animation is written (" + (page.styleReads - before) + " reads, " + page.writesBeforeLastRead + " writes ahead of the last)");
}

// 4. Reduced motion starts no clock.
{
  const page = makePage(true, [{ endless: true, at: 5 }]);
  vm.runInContext("idleEach", page)(() => {});
  check(page.timers.length === 0 && page.frames.length === 0, "reduced motion arms no timer and asks for no frame");
}

// 5. Nothing else on the page asks for a frame every frame: a function that requests itself is a
//    loop at the screen's rate unless the request sits behind a condition that ends.
const script = html.slice(html.indexOf("<script"));
const selfLoops = [];
for (const m of script.matchAll(/requestAnimationFrame\((\w+)\)/g)) {
  const name = m[1];
  const fnAt = script.lastIndexOf("function " + name + "(", m.index);
  if (fnAt < 0) continue;
  // inside its own body? count braces from the function's start to the call
  let depth = 0, inside = false;
  for (let i = script.indexOf("{", fnAt); i < m.index; i++) { if (script[i] === "{") depth++; else if (script[i] === "}") depth--; if (depth === 0) break; inside = true; }
  if (!(inside && depth > 0)) continue;
  const line = script.slice(script.lastIndexOf("\n", m.index) + 1, script.indexOf("\n", m.index)).trim();
  if (!/^if \(|\belse\b|\? /.test(line) && !/if \([^)]*\) *requestAnimationFrame/.test(line)) selfLoops.push(name + ": " + line.slice(0, 90));
}
check(selfLoops.length === 0, "no function asks for its own next frame without a condition (" + selfLoops.join(" | ") + ")");
check(/idleEach\(frame\)/.test(script), "the sky draws on the clock");
check(/idleEach\(loop\)/.test(script), "the chart's scan line steps on the clock");

console.log(failed ? `${failed} fault(s) in the dashboard's idle clock` : "  ok    the dashboard's idle motion steps on one clock, 30 times a second");
process.exit(failed ? 1 : 0);
