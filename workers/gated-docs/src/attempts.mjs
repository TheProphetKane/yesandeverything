// Per-visitor attempt counting for a password gate (bar-raise security-03).
//
// Both gates already pay a flat 600 millisecond cost per wrong password, which
// makes a guessing run expensive without keeping any state. That is the right
// floor and it is not a ceiling: a run from one address can still spend all day
// at roughly ninety guesses a minute, and nothing anywhere records that it
// happened.
//
// This adds the counter, and keeps it deliberately small. A fixed window per
// address, a count, and a lockout once the count passes the allowance. Fixed
// rather than rolling, because a rolling window needs a list of timestamps per
// caller, which is a second stored value and a second thing to get wrong, and
// the failure mode of the loose direction here is a few extra guesses while the
// failure mode of the tight direction is locking out the one person who owns the
// document.
//
// It fails OPEN. A key-value outage must not lock the author out of their own
// book, and the 600 millisecond delay is still there underneath as the floor
// this was only ever meant to raise.
//
// Two ways round the count were closed on 2026-12-19, each shown by 40 wrong guesses of
// which all 40 reached the comparison. One connection on the newer, longer kind of address
// (IPv6) owns a block of them and could spend a fresh allowance from each, so the count is
// now kept per block. Guesses sent together each read the stored count before any of them
// had written it, so a tally in memory now counts every try as it arrives. That tally lives
// in one running copy of the Worker, so it bounds a burst and the stored count still does
// the rest.
//
// The stored count costs one write for each wrong password, and the free plan stops at 1,000
// writes a day for the whole account, which the publish scripts and the beer board's copies
// share. Two addresses guessing all day could spend that (2026-12-24), so each running copy
// writes at most WRITES_A_DAY and past it counts in memory alone.

export const ATTEMPT_MAX = 8;          // wrong passwords allowed inside one window
export const ATTEMPT_WINDOW_S = 900;   // fifteen minutes
export const LOCKOUT_S = 900;          // and how long the lockout lasts
export const WRITES_A_DAY = 100;       // counts one running copy may store in a day

/* Who a try is counted against. A short address is one connection. A long one is eight
 * groups, the first four name the connection and its owner picks the rest freely, so only
 * those four count. A short address written in the long form counts as the short one. */
export function callerOf(ip) {
  const s = String(ip || "").trim().toLowerCase();
  if (!s) return "unknown";
  if (!s.includes(":")) return s;
  const short = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (short) return short[1];
  const [head, tail] = s.split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const rest = tail ? tail.split(":") : [];
    while (groups.length + rest.length < 8) groups.push("0");
    groups.push(...rest);
  }
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

function keyFor(scope, req, window) {
  return `gate:attempts:${scope}:${callerOf(req.headers.get("cf-connecting-ip"))}:${window}`;
}

// Tries this copy of the Worker has seen in the current window, by the same key.
const here = new Map();
let hereWindow = 0;
const HERE_MAX = 5000;   // callers remembered at once, so the tally cannot grow without end

function countHere(key, window) {
  if (window !== hereWindow || here.size >= HERE_MAX) {
    here.clear();
    hereWindow = window;
  }
  const n = (here.get(key) || 0) + 1;
  here.set(key, n);
  return n;
}

// Writes this copy has made since midnight in universal time, which is when the plan's own
// allowance starts again.
let writeDay = 0;
let writesMade = 0;

function mayWrite() {
  const day = Math.floor(Date.now() / 86400000);
  if (day !== writeDay) {
    writeDay = day;
    writesMade = 0;
  }
  if (writesMade >= WRITES_A_DAY) return false;
  writesMade++;
  return true;
}

/* Is this caller locked out right now? Called once for every try, before the password is
 * checked, so a locked-out caller never reaches the comparison at all. */
export async function lockedOut(kv, scope, req) {
  if (!kv) return false;
  const window = Math.floor(Date.now() / 1000 / ATTEMPT_WINDOW_S);
  const key = keyFor(scope, req, window);
  // Before the first await, so guesses that arrive together each see the ones before them.
  if (countHere(key, window) > ATTEMPT_MAX) return true;
  try {
    const n = Number((await kv.get(key)) || "0");
    return n >= ATTEMPT_MAX;
  } catch {
    return false;   // fail open: an outage must not lock the author out
  }
}

/* Record one wrong password. Returns the new count, or 0 when it could not be
 * recorded, so the caller can log a lockout without a second read. Past the day's writes the
 * count returned is the one in memory, which lockedOut has already raised for this try. */
export async function recordFailure(kv, scope, req) {
  if (!kv) return 0;
  const window = Math.floor(Date.now() / 1000 / ATTEMPT_WINDOW_S);
  const key = keyFor(scope, req, window);
  try {
    const n = Number((await kv.get(key)) || "0") + 1;
    if (!mayWrite()) return here.get(key) || 0;
    await kv.put(key, String(n), { expirationTtl: LOCKOUT_S + ATTEMPT_WINDOW_S });
    return n;
  } catch {
    return 0;
  }
}

/* Take back the one try a reader's own sign-in counted, and leave the wrong ones standing.
 * Clearing them here would let a reader with a phrase of their own guess at the author's
 * without end. Only the tally in memory counts a try that was right, so nothing is stored. */
export function forgiveTry(scope, req) {
  const key = keyFor(scope, req, Math.floor(Date.now() / 1000 / ATTEMPT_WINDOW_S));
  const n = here.get(key) || 0;
  if (n > 0) here.set(key, n - 1);
}

/* Clear the count on a correct password, so somebody who mistyped twice and
 * then got it right does not carry those two into their next visit. */
export async function clearFailures(kv, scope, req) {
  if (!kv) return;
  const window = Math.floor(Date.now() / 1000 / ATTEMPT_WINDOW_S);
  const key = keyFor(scope, req, window);
  here.delete(key);
  try {
    await kv.delete(key);
  } catch {
    // Nothing to do. The count expires on its own.
  }
}
