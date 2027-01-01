// Self-test for the gate attempt counter (bar-raise security-03).
//
//   node workers/gated-docs/src/attempts.selftest.mjs
//
// Both gates paid a flat 600 millisecond cost per wrong password and kept no
// state, so a run from one address could keep guessing all day and nothing
// recorded that it happened. These pin the counter's contract, including the
// two parts that matter more than the counting: it fails open when the store
// is unreachable, and a correct password clears the count.

import {
  ATTEMPT_MAX, ATTEMPT_WINDOW_S, callerOf, clearFailures, forgiveTry, lockedOut, recordFailure,
  WRITES_A_DAY,
} from "./attempts.mjs";
import { readFileSync } from "node:fs";

let failures = 0;
const ok = (name, cond) => {
  console.log(`  ${cond ? "ok   " : "FAIL "} ${name}`);
  if (!cond) failures++;
};

// A key-value stand-in. `broken` makes every call throw, which is the outage case.
// A write must name its life in whole seconds, 60 or more, which is the least the real store
// takes. `lives` keeps that life by key.
function store({ broken = false } = {}) {
  const m = new Map();
  const lives = new Map();
  return {
    m,
    lives,
    get: async (k) => { if (broken) throw new Error("kv down"); return m.has(k) ? m.get(k) : null; },
    put: async (k, v, options) => {
      if (broken) throw new Error("kv down");
      const life = options?.expirationTtl;
      if (!Number.isInteger(life) || life < 60) throw new Error(`kv refused a life of ${life}`);
      m.set(k, v);
      lives.set(k, life);
    },
    delete: async (k) => { if (broken) throw new Error("kv down"); m.delete(k); },
  };
}

const req = (ip = "203.0.113.7") => new Request("https://example.invalid/x/login", {
  method: "POST",
  headers: { "cf-connecting-ip": ip },
});

// --- counting ---------------------------------------------------------------
{
  const kv = store();
  ok("a fresh caller is not locked out", (await lockedOut(kv, "doc", req())) === false);

  let n = 0;
  for (let i = 0; i < ATTEMPT_MAX; i++) n = await recordFailure(kv, "doc", req());
  ok(`${ATTEMPT_MAX} wrong passwords count up to the allowance`, n === ATTEMPT_MAX);
  ok("and the caller is locked out at the allowance", (await lockedOut(kv, "doc", req())) === true);
}

// --- a stored count expires, and not before its window does -----------------------
// A write the store refuses is counted as 0 and logged nowhere, and one with no life is kept
// for good under a key that names the caller's address.
{
  const kv = store();
  ok("the store takes the write of a first wrong password",
    (await recordFailure(kv, "doc", req("192.0.2.60"))) === 1 && kv.m.size === 1);
  const [life] = kv.lives.values();
  ok("and keeps the count for at least the attempt window", life >= ATTEMPT_WINDOW_S);
}

// --- one caller's count is their own -----------------------------------------
{
  const kv = store();
  for (let i = 0; i < ATTEMPT_MAX; i++) await recordFailure(kv, "doc", req("203.0.113.7"));
  ok("a second address is unaffected by the first's lockout",
    (await lockedOut(kv, "doc", req("198.51.100.4"))) === false);
}

// --- one connection is one caller, however many addresses it holds ---------------
{
  ok("two addresses in one block are one caller",
    callerOf("2001:db8:1:2::1") === callerOf("2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd"));
  ok("the next block is another caller", callerOf("2001:db8:1:2::1") !== callerOf("2001:db8:1:3::1"));
  ok("a short address stands for itself, in either spelling",
    callerOf("203.0.113.7") === "203.0.113.7" && callerOf("::ffff:203.0.113.7") === "203.0.113.7");
  ok("an address that opens on zeros still reads as eight groups", callerOf("::1") === "0:0:0:0::/64");
  ok("no address at all is counted too", callerOf(null) === "unknown");

  const kv = store();
  let through = 0;
  for (let i = 1; i <= 40; i++) {
    const r = req(`2001:db8:9:9::${i.toString(16)}`);
    if (await lockedOut(kv, "doc", r)) continue;
    through++;
    await recordFailure(kv, "doc", r);
  }
  ok(`40 guesses from 40 addresses in one block: ${ATTEMPT_MAX} are compared`, through === ATTEMPT_MAX);
}

// --- guesses sent together are counted together ------------------------------------
{
  const kv = store();
  const slow = { ...kv, get: async (k) => { await new Promise((r) => setTimeout(r, 5)); return kv.get(k); } };
  const r = req("198.51.100.77");
  const answers = await Promise.all(Array.from({ length: 40 }, async () => {
    if (await lockedOut(slow, "doc", r)) return false;
    await recordFailure(slow, "doc", r);
    return true;
  }));
  ok(`40 guesses at once: ${ATTEMPT_MAX} are compared`, answers.filter(Boolean).length === ATTEMPT_MAX);
  await clearFailures(slow, "doc", r);
  ok("and a correct password clears that tally too", (await lockedOut(slow, "doc", r)) === false);
}

// --- one document's count is its own ------------------------------------------
{
  const kv = store();
  for (let i = 0; i < ATTEMPT_MAX; i++) await recordFailure(kv, "hordes", req());
  ok("a lockout on one document does not lock the other",
    (await lockedOut(kv, "cg", req())) === false);
}

// --- a correct password clears it ---------------------------------------------
{
  const kv = store();
  await recordFailure(kv, "doc", req());
  await recordFailure(kv, "doc", req());
  await clearFailures(kv, "doc", req());
  ok("a correct password clears the count, so two typos do not follow the reader",
    (await recordFailure(kv, "doc", req())) === 1);
}

// --- a reader's own sign-in takes back its own try and no other ----------------
{
  const kv = store();
  const r = req("198.51.100.90");
  let out = false;
  for (let i = 0; i < ATTEMPT_MAX * 3; i++) {
    if (await lockedOut(kv, "doc", r)) out = true;
    forgiveTry("doc", r);
  }
  ok("a household of readers signing in over and over is never locked out", out === false);

  // This store keeps nothing, so the tally in memory is all that holds, as past the day's writes.
  const blank = { get: async () => null, put: async () => {} };
  let compared = 0;
  for (let i = 0; i < 40; i++) {
    if (await lockedOut(blank, "doc", r)) continue;
    compared++;
    await recordFailure(blank, "doc", r);
    if (!(await lockedOut(blank, "doc", r))) forgiveTry("doc", r);
  }
  ok(`a sign-in between wrong passwords buys none: ${ATTEMPT_MAX} are compared`, compared === ATTEMPT_MAX);
}

// --- the outage case ----------------------------------------------------------
{
  const broken = store({ broken: true });
  ok("an unreachable store never locks anybody out", (await lockedOut(broken, "doc", req())) === false);
  ok("and recording a failure against it does not throw", (await recordFailure(broken, "doc", req())) === 0);
  await clearFailures(broken, "doc", req());   // must not throw
  ok("no store at all is the same as an unreachable one", (await lockedOut(null, "doc", req())) === false);
}

// --- the window rolls over -----------------------------------------------------
{
  const kv = store();
  const real = Date.now;
  try {
    for (let i = 0; i < ATTEMPT_MAX; i++) await recordFailure(kv, "doc", req());
    ok("locked out inside the window", (await lockedOut(kv, "doc", req())) === true);
    const later = real() + (ATTEMPT_WINDOW_S + 5) * 1000;
    Date.now = () => later;
    ok("and free again in the next window", (await lockedOut(kv, "doc", req())) === false);
  } finally {
    Date.now = real;
  }
}

// --- a day's writes to the store have a ceiling -----------------------------------
// The clock moves to a later day first, so the writes made above are not counted here.
{
  const real = Date.now;
  const start = (Math.floor(real() / 86400000) + 2) * 86400000;
  let now = start;
  try {
    Date.now = () => now;
    const kv = store();
    let puts = 0;
    const counted = { ...kv, put: async (k, v, options) => { puts++; return kv.put(k, v, options); } };
    let compared = 0;
    let last = 0;
    let ninth = 0;
    for (let i = 0; i < 200; i++) {
      const r = req(`198.51.100.${i}`);
      for (let t = 0; t < ATTEMPT_MAX; t++) {
        if (await lockedOut(counted, "doc", r)) continue;
        compared++;
        last = await recordFailure(counted, "doc", r);
      }
      if (await lockedOut(counted, "doc", r)) ninth++;
    }
    ok(`200 callers with ${ATTEMPT_MAX} wrong passwords each make ${WRITES_A_DAY} writes`, puts === WRITES_A_DAY);
    ok("every one of those tries was compared", compared === 200 * ATTEMPT_MAX);
    ok("and every caller is locked out on the next try, stored or not", ninth === 200);
    ok("past the ceiling the count returned is still the caller's own", last === ATTEMPT_MAX);

    now = start + 86400000;
    ok("the next day writes again", (await recordFailure(counted, "doc", req("192.0.2.1"))) === 1
      && puts === WRITES_A_DAY + 1);
  } finally {
    Date.now = real;
  }
}

// --- the two gates keep one counter ---------------------------------------------
// The design documents' gate holds a copy of this counter, because each Worker ships
// from its own folder. A fix made in one copy and not the other would leave one gate
// counting by the old rule, so the copies are read here and held equal, byte for byte.
{
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const mine = read("./attempts.mjs");
  const theirs = read("../../gated-docs/src/attempts.mjs");

  ok("the design documents' counter is this one, byte for byte", mine.length > 0 && mine === theirs);
}

console.log(failures === 0 ? "\nselftest passed" : `\nselftest FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
