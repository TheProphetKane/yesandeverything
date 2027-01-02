// Family vote for /thanksgiving-2026/: a thumbs up or down per listing, one record per device.
//
// There is no sign-in and no name. The page makes a random device id once, keeps it in the
// browser, and sends it with each vote, so each phone or laptop counts once per listing. It is a
// trust-the-family page, not a ballot; the bounds below keep a stray visitor from filling it.
//
// Every vote goes through one Durable Object, VoteBox, which handles requests one at a time
// against its own storage. That is what makes a vote save: two quick taps from one phone, or
// ten phones at once, can never overwrite each other, and every viewer reads the same totals
// the moment a vote lands. The first version kept votes in the key-value store, whose list
// lags writes by up to a minute and whose read-then-write could drop a vote; VoteBox copies
// anything still there on its first run, then the key-value store is only read, never written.
//
// The same Worker also keeps the Want to view and No votes for /house-search/ in its own
// Durable Object, HouseMarks. Each person's vote on a house is kept on its own, under the name
// that person types once on each phone or laptop, so one person's tap can never undo another's:
// a house sits in the Want to view table while anyone has it marked, and every viewer reads the
// same votes. Every change is written to a change log the page shows, so a vote that moves is
// always visible, with who moved it and when. Until 2026-10-31 a house held one shared mark,
// whoever set it, and the last tap won, which is how marks went missing between two people
// with nothing on record to say who cleared them. The marks from that version are carried over
// as unnamed votes, each claimed by the first person who sets the same mark under a name.
//
// Since 2026-11-03 the same Worker keeps the house plan's shared state (yesandeverything.com/house-plan/,
// the Needed and Wanted switch and the Done box on every job) in a third Durable Object, PlanState.
// It is its own object because the plan outlives the house search: the HouseMarks storage is wiped
// at closing and this one is not. Every change is logged with who made it and when, so a job ticked
// done by mistake can be unticked and the log still shows both.
//
// Since 2026-11-24 the same Worker keeps the board for Golden's Guzzlers, the family's annual blind
// beer tasting (yesandeverything.com/goldens-guzzlers/), in a fourth Durable Object, BeerBoard. The
// board is one record: every pour, its six thumbs, the guesses on who brought it, the reveal, the
// next puller and the surprise pick. A phone sends one change at a time, each with its own id, and
// the object applies it to the record and answers with the whole board, so every phone at the table
// reads the same standings. A change sent twice, because an answer was lost on bad wifi, applies
// once. Clearing the board for next year keeps the cleared board as an archive, and a pour taken off
// the board is kept too, so neither can be lost to a slipped tap. The query ?board=test points at a
// second object with the same rules, so the page can be tried without touching the real standings.
//
// Since 2026-11-24 the board is a yearly record. Each year's night is its own record, kept under
// its year for good: starting the next year opens a fresh board and leaves every past year as it
// was, and no change from the page can reach a past year. Beside the boards sit the beer log's two
// lists: beers marked to bring back for another try, and the stash, beers someone has collected
// for a future night. A revealed beer that was in someone's stash comes off it as poured, so the
// stash only ever shows what is still waiting.

export const ROUTE = "/thanksgiving-2026/api/votes";
export const MAX_VOTERS = 200;
export const KV_PREFIX = "tg26:d:";
export const MERGE_WINDOW_MS = 10 * 60 * 1000;
export const VERSION_ROUTE = "/thanksgiving-2026/api/version";
// New device ids one address may create per window. A household of phones fits; a script
// inventing ids to fill the voter cap does not. Counted in VoteBox storage, no paid service.
export const IP_NEW_DEVICES = 12;
export const IP_WINDOW_MS = 60 * 60 * 1000;
export const OPTIONS = new Set([
  "npb-pair",
  "jupiter-6br",
  "casa-solara",
  "historic-house",
  "pool-game-room",
  "three-homes",
  "flamingo",
  "triplex",
  // Added 2026-10-21 after the first round of votes; the keys above stay so their votes keep.
  "lakeview",
  "wpb-oasis-6br",
  "sweet-home-pbg",
  "golf-game-room",
  "tropical-pbg",
  "beach-oasis",
]);

// The house search votes: one record per house slug, in the HouseMarks Durable Object.
export const HOUSE_ROUTE = "/house-search/api/marks";
export const HOUSE_MARKS = new Set(["view", "no"]);
// A slug is the page's own folder name for a house (1-sample-ct); anything else is refused.
export const HOUSE_SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;
// More houses than the search will ever hold, so a stray visitor cannot fill the store.
export const HOUSE_MAX_SLUGS = 400;
// People voting on one house. A family fits many times over.
export const HOUSE_MAX_VOTERS = 16;
// Writes one address may make per hour. A family tapping through the list fits many times over.
export const HOUSE_WRITES = 120;
// Change log entries kept, and how many the page is sent.
export const HOUSE_LOG_KEEP = 1000;
export const HOUSE_LOG_SEND = 40;
// The voter the single-mark version's marks are carried over under.
export const EARLIER = "earlier";

// The house plan's shared state: one record per job card, in the PlanState Durable Object.
export const PLAN_ROUTE = "/house-plan/api/state";
// A job id is the card's own anchor on the plan page (job-d-d-room); anything else is refused.
export const PLAN_JOB = /^job-[a-z0-9-]{1,80}$/;
export const PLAN_MARKS = new Set(["need", "want"]);
// More jobs than the plan will ever hold, so a stray visitor cannot fill the store.
export const PLAN_MAX_JOBS = 300;
// Writes one address may make per hour.
export const PLAN_WRITES = 300;
// Jobs one address may add to the store in a day. The plan holds 43, so a family ticking every
// one of them for the first time in one evening still fits. This count starts over each day, so it
// only slows a fill down.
export const PLAN_NEW_JOBS = 60;
export const PLAN_NEW_JOBS_MS = 24 * 60 * 60 * 1000;
// Jobs one address may add in all, over a window that outlasts the plan (due down on 2027-06-02).
// Nothing removes a job from the store, so this is what keeps one address from filling it and
// shutting out the jobs nobody has touched yet. A caller who holds several addresses is not stopped by a
// count kept for each, so a job the store does not hold is also looked for on the plan page below.
export const PLAN_NEW_JOBS_ALL = 120;
export const PLAN_NEW_JOBS_ALL_MS = 200 * 24 * 60 * 60 * 1000;
// The served plan page, whose cards carry the job ids. A new job it does not show is refused. A read that
// fails, or that runs past this long, leaves only the counts above.
export const PLAN_PAGE = "https://yesandeverything.com/house-plan/";
export const PLAN_PAGE_MS = 5000;
// The plan as it stood before each day's first change goes to the key-value store under this and the date.
// A copy that could not be written is tried again this long after.
export const PLAN_COPY = "house-plan:day:";
export const PLAN_COPY_RETRY_MS = 60 * 60 * 1000;
// Change log entries kept, and how many of the newest the page is sent. Each job's newest tick
// and newest move between Needed and Wanted are sent besides, so later changes to that job or to any
// other never push them out of sight.
export const PLAN_LOG_KEEP = 1000;
export const PLAN_LOG_SEND = 60;

// A name as typed ("Kane", "kane ") becomes one voter key, so the same person on a phone and a
// laptop holds one vote. Letters, spaces, apostrophes, hyphens and periods, up to 40 characters.
export function cleanName(raw) {
  if (typeof raw !== "string") return "";
  const name = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  return name.length <= 40 && /^[\p{L}][\p{L} '.-]*$/u.test(name) ? name : "";
}

// No name (a page from before names) is one shared unnamed voter.
export function voterKey(name) {
  return name ? "n:" + name.toLowerCase() : "unnamed";
}

// Who is reading. The house plan page sends the first name it keeps in local storage in the
// x-viewer-name header, URI-encoded so a name with an accent survives a header.
export function viewerName(request) {
  const raw = request.headers.get("x-viewer-name") || "";
  try { return cleanName(decodeURIComponent(raw)); } catch { return ""; }
}

// First names go only to a reader whose own name is already in the change log, so a stranger
// who finds the route reads what changed and when but never who changed it (decided
// 2026-12-10, docs/HANDLER_ANNEX.md, House plan).
export function knownName(entries, viewer) {
  if (!viewer) return false;
  const want = viewer.toLowerCase();
  for (const e of entries) if (e && e.name && e.name.toLowerCase() === want) return true;
  return false;
}

// One row more or fewer in the tally of names the house plan's log holds, lower case as knownName
// reads them. A name whose last row leaves the log leaves the tally.
function planCount(names, entry, by) {
  const key = entry && entry.name ? entry.name.toLowerCase() : "";
  if (!key) return;
  const n = (Object.hasOwn(names, key) ? names[key] : 0) + by;
  if (n > 0) names[key] = n; else delete names[key];
}

// The newest change to one field of a job as the job's record keeps it, with the number of its row in the log.
function planLast(e, seq) {
  return { field: e.field, from: e.from, to: e.to, name: e.name || "", at: e.at, seq };
}

// The one-line answer older pages and the live checks read: a house is "view" while anyone has
// it marked to view, otherwise "no" while anyone has it marked no.
export function summary(votes) {
  const marks = {};
  for (const [slug, v] of Object.entries(votes)) {
    const all = Object.values(v).map(x => x.mark);
    if (all.includes("view")) marks[slug] = "view";
    else if (all.includes("no")) marks[slug] = "no";
  }
  return marks;
}

// Who a change is counted against. A short address is one connection. A long one is eight groups:
// the first four name the connection and its owner picks the rest freely, so only those four
// count. A short address written in the long form counts as the short one, and a request with no
// address stays empty, which the counts below skip. The same rule as callerOf in both gates'
// attempts.mjs; this Worker ships as one file, so it keeps its own copy.
export function callerOf(ip) {
  const s = String(ip || "").trim().toLowerCase();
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
  return groups.slice(0, 4).map(g => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

// On every answer, the photos included. robots.txt keeps an obedient crawler off these routes with one
// line that names no page; the noindex header is the second guard, for a crawler that asks anyway.
// The last line holds a returning browser to https.
const SITE_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
  "strict-transport-security": "max-age=63072000; includeSubDomains",
};

const HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  ...SITE_HEADERS,
};

// A count kept for months goes under a digest of the address, never the address itself.
async function addressDigest(ip) {
  const sum = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("house-plan|" + ip));
  return [...new Uint8Array(sum)].map(b => b.toString(16).padStart(2, "0")).join("");
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

export function cleanDevice(raw) {
  return typeof raw === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(raw) ? raw : null;
}

function cleanVotes(v) {
  const out = {};
  if (!v || typeof v !== "object") return out;
  for (const [opt, val] of Object.entries(v)) if (OPTIONS.has(opt) && (val === 1 || val === -1)) out[opt] = val;
  return out;
}

// Pure rate-limit step: given the stored record for one address, say whether a new device id
// may be created now and what to store. A record is {start, n}.
export function rateStep(rec, now, limit = IP_NEW_DEVICES, windowMs = IP_WINDOW_MS) {
  const cur = rec && now - rec.start < windowMs ? rec : { start: now, n: 0 };
  if (cur.n >= limit) return { allowed: false, rec: cur, retryAfter: Math.ceil((cur.start + windowMs - now) / 1000) };
  return { allowed: true, rec: { start: cur.start, n: cur.n + 1 } };
}

export class VoteBox {
  constructor(ctx, env) {
    this.storage = ctx.storage;
    this.env = env;
  }

  // Copy votes the key-value version saved. The first run copies everything; for ten minutes
  // after it, later runs pick up any device the lagging list had not shown yet, skipping any
  // device that has voted or cleared here since, so nothing comes back from the old store.
  async mergeFromKv() {
    if (!this.env.VOTES) return;
    const first = await this.storage.get("migratedAt");
    const now = Date.now();
    if (first && now - first > MERGE_WINDOW_MS) return;
    let cursor;
    do {
      const page = await this.env.VOTES.list({ prefix: KV_PREFIX, cursor });
      for (const k of page.keys) {
        const device = k.name.slice(KV_PREFIX.length);
        if (!cleanDevice(device)) continue;
        if (await this.storage.get("t:" + device)) continue;
        if (await this.storage.get("d:" + device)) continue;
        const v = cleanVotes(k.metadata && k.metadata.v);
        if (Object.keys(v).length) await this.storage.put("d:" + device, v);
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    if (!first) await this.storage.put("migratedAt", now);
  }

  async view(device) {
    const tallies = {};
    for (const opt of OPTIONS) tallies[opt] = { up: 0, down: 0 };
    const all = await this.storage.list({ prefix: "d:" });
    for (const v of all.values()) {
      for (const [opt, val] of Object.entries(v)) {
        if (!tallies[opt]) continue;
        if (val === 1) tallies[opt].up++; else if (val === -1) tallies[opt].down++;
      }
    }
    const mine = device ? (all.get("d:" + device) || {}) : {};
    return { tallies, mine, voters: all.size };
  }

  async fetch(request) {
    await this.mergeFromKv();
    const url = new URL(request.url);
    if (request.method === "GET") {
      const { tallies, mine } = await this.view(cleanDevice(url.searchParams.get("device")));
      return json({ tallies, mine });
    }
    const { device, option, value } = await request.json();
    const key = "d:" + device;
    const known = await this.storage.get(key);
    if (!known) {
      const { voters } = await this.view(null);
      if (voters >= MAX_VOTERS) return json({ error: "The vote is full." }, 429);
      const ip = request.headers.get("x-client-ip");
      if (ip) {
        const now = Date.now();
        const step = rateStep(await this.storage.get("r:" + ip), now);
        if (!step.allowed) {
          return new Response(JSON.stringify({ error: "Too many new devices from this address. Try again later." }), {
            status: 429, headers: { ...HEADERS, "retry-after": String(step.retryAfter) },
          });
        }
        await this.storage.put("r:" + ip, step.rec);
        // Drop expired records so the table cannot grow without bound.
        const old = await this.storage.list({ prefix: "r:" });
        for (const [k, rec] of old) if (now - rec.start >= IP_WINDOW_MS) await this.storage.delete(k);
      }
    }
    const v = { ...(known || {}) };
    if (value === 0) delete v[option]; else v[option] = value;
    if (Object.keys(v).length) {
      await this.storage.put(key, v);
      await this.storage.delete("t:" + device);
    } else {
      await this.storage.delete(key);
      await this.storage.put("t:" + device, 1);
    }
    const { tallies, mine } = await this.view(device);
    return json({ ok: true, tallies, mine });
  }
}

// The house search votes. One object serves every request in turn, so two people tapping at
// the same moment cannot overwrite each other, and a GET right after a POST reads the vote.
export class HouseMarks {
  constructor(ctx) {
    this.storage = ctx.storage;
  }

  // Carry the single-mark version's records (m:<slug>) over once, as unnamed votes, and keep a
  // copy of each under bak: so nothing from before is lost.
  async upgrade() {
    if (await this.storage.get("upgraded")) return;
    const old = await this.storage.list({ prefix: "m:" });
    for (const [k, rec] of old) {
      const slug = k.slice(2);
      const v = (await this.storage.get("v:" + slug)) || {};
      if (!v[EARLIER] && rec && HOUSE_MARKS.has(rec.mark)) v[EARLIER] = { mark: rec.mark, name: "", at: rec.at, set: rec.at };
      await this.storage.put("v:" + slug, v);
      await this.storage.put("bak:" + k, rec);
      await this.storage.delete(k);
    }
    await this.storage.put("upgraded", Date.now());
  }

  // A reader whose name is in the log is sent who, what and when; anyone else is sent the
  // one-line marks and an unnamed log, and no per-person votes, since those are keyed by name.
  async view(viewer = "") {
    const votes = {};
    let at = 0;
    const all = await this.storage.list({ prefix: "v:" });
    for (const [k, v] of all) {
      const out = {};
      for (const [voter, rec] of Object.entries(v)) {
        if (rec.at > at) at = rec.at;
        if (rec.mark) out[voter] = { mark: rec.mark, name: rec.name || "", at: rec.at };
      }
      if (Object.keys(out).length) votes[k.slice(2)] = out;
    }
    const logged = [...(await this.storage.list({ prefix: "log:" })).values()];
    const named = knownName(logged, viewer);
    const log = logged.slice(-HOUSE_LOG_SEND).reverse()
      .map(e => named
        ? { slug: e.slug, name: e.name || "", from: e.from, to: e.to, at: e.at, ...(e.why ? { why: e.why } : {}) }
        : { slug: e.slug, from: e.from, to: e.to, at: e.at });
    return { ...(named ? { votes } : {}), marks: summary(votes), at, log, count: all.size };
  }

  async fetch(request) {
    await this.upgrade();
    if (request.method === "GET") {
      const { votes, marks, at, log } = await this.view(viewerName(request));
      return json({ votes, marks, at, log });
    }
    const { slug, mark, name, set } = await request.json();
    const now = Date.now();
    const ip = request.headers.get("x-client-ip");
    if (ip) {
      const step = rateStep(await this.storage.get("r:" + ip), now, HOUSE_WRITES, IP_WINDOW_MS);
      if (!step.allowed) {
        return new Response(JSON.stringify({ error: "Too many changes from this address. Try again later." }), {
          status: 429, headers: { ...HEADERS, "retry-after": String(step.retryAfter) },
        });
      }
      await this.storage.put("r:" + ip, step.rec);
      const old = await this.storage.list({ prefix: "r:" });
      for (const [k, rec] of old) if (now - rec.start >= IP_WINDOW_MS) await this.storage.delete(k);
    }
    const key = "v:" + slug;
    const voter = voterKey(name);
    const stored = await this.storage.get(key);
    const v = { ...(stored || {}) };
    const mine = v[voter];
    // A change made on this person's other phone after this tap wins over it, so an old tap
    // that waited offline cannot undo a newer one when it finally goes up.
    if (mine && mine.set > set) {
      const state = await this.view(name);
      return json({ ok: true, stale: true, votes: state.votes, marks: state.marks, at: state.at, log: state.log });
    }
    if (!stored && mark) {
      const { count } = await this.view();
      if (count >= HOUSE_MAX_SLUGS) return json({ error: "The list is full." }, 429);
    }
    if (mark && !mine && Object.keys(v).length >= HOUSE_MAX_VOTERS) {
      return json({ error: "Too many people on this house." }, 429);
    }
    const from = mine ? mine.mark : "";
    const entries = [];
    if (from !== mark) entries.push({ slug, voter, name, from, to: mark, at: now });
    // A cleared vote stays as an empty record holding when it was cleared, so a tap made before
    // the clear that arrives after it is still recognised as older.
    v[voter] = { mark, name, at: now, set };
    // An unnamed mark carried over from the single-mark version is claimed by the first person who
    // sets the same mark under a name. A different mark sits beside it, so a no never removes it.
    if (name && voter !== EARLIER && v[EARLIER] && v[EARLIER].mark === mark) {
      entries.push({ slug, voter: EARLIER, name: "", from: v[EARLIER].mark, to: "", at: now, why: "claimed by " + name });
      delete v[EARLIER];
    }
    await this.storage.put(key, v);
    // Log keys count up, so the log reads in the order the changes were made.
    let seq = (await this.storage.get("logseq")) || 0;
    for (const e of entries) await this.storage.put("log:" + String(++seq).padStart(10, "0"), e);
    if (entries.length) await this.storage.put("logseq", seq);
    if (entries.length) {
      const logged = await this.storage.list({ prefix: "log:" });
      const extra = logged.size - HOUSE_LOG_KEEP;
      if (extra > 0) for (const k of [...logged.keys()].slice(0, extra)) await this.storage.delete(k);
    }
    const state = await this.view(name);
    return json({ ok: true, votes: state.votes, marks: state.marks, at: state.at, log: state.log });
  }
}

// The house plan's state. Each job holds two fields that change on their own: mark, need or want,
// which overrides the mark the page was built with, and done, true or false. Each field keeps when
// it was last set by the tapping person's clock, so an old tap that waited offline cannot undo a
// newer one. One object serves every request in turn, so two people tapping at once never collide.
export class PlanState {
  constructor(ctx, env) {
    this.storage = ctx.storage;
    this.env = env;
  }

  // Before the day's first change lands, the jobs and the log are set aside as they stood, and an alarm
  // takes that copy to the key-value store. A copy taken after the change could already hold the damage it
  // is there to undo. Days are in universal time.
  async setAside(now) {
    if (!this.env || !this.env.VOTES) return;
    const day = new Date(now).toISOString().slice(0, 10);
    if ((await this.storage.get("copyDay")) === day) return;
    const jobs = {}, log = [];
    for (const [k, rec] of await this.storage.list({ prefix: "j:" })) jobs[k.slice(2)] = rec;
    for (const [k, e] of await this.storage.list({ prefix: "log:" })) log.push({ seq: Number(k.slice(4)), ...e });
    await this.storage.put("copy:" + day, { at: now, jobs, log });
    await this.storage.put("copyDay", day);
    if (!(await this.storage.getAlarm())) await this.storage.setAlarm(now);
  }

  // The write waits on the other store, so it happens here and never inside a change. Each copy is for one
  // day and never changes once set aside, so a change that lands meanwhile cannot reach it.
  async alarm() {
    if (!this.env || !this.env.VOTES) return;
    for (const k of (await this.storage.list({ prefix: "copy:" })).keys()) {
      const day = k.slice(5);
      try {
        await this.env.VOTES.put(PLAN_COPY + day, JSON.stringify(await this.storage.get(k)));
        await this.storage.delete(k);
      } catch (e) {
        console.error("house plan: the copy for " + day + " was not written:", (e && e.message) || String(e));
      }
    }
    const left = (await this.storage.list({ prefix: "copy:", limit: 1 })).size > 0;
    if (left && !(await this.storage.getAlarm())) await this.storage.setAlarm(Date.now() + PLAN_COPY_RETRY_MS);
  }

  // How many of the kept log rows carry each name, so a read can tell whether its reader is in the
  // log without listing every row. Counted once from the whole log, then kept in step by each write.
  async names() {
    const kept = await this.storage.get("lognames");
    if (kept) return kept;
    const names = {};
    for (const e of (await this.storage.list({ prefix: "log:" })).values()) planCount(names, e, 1);
    await this.storage.put("lognames", names);
    return names;
  }

  // Each job's record holds the newest change to each of its fields in lasts, numbered as the log numbers
  // it. The records from before that take theirs from the log, once. One that held a single newest change,
  // in last, keeps it for its own field when the log has dropped the row.
  async lastChanges() {
    if (await this.storage.get("lastsByField")) return;
    const newest = new Map();
    for (const [k, e] of await this.storage.list({ prefix: "log:" })) {
      newest.set(e.job, { ...newest.get(e.job), [e.field]: planLast(e, Number(k.slice(4))) });
    }
    for (const [k, { last, ...rec }] of await this.storage.list({ prefix: "j:" })) {
      const lasts = { ...(last ? { [last.field]: last } : {}), ...newest.get(k.slice(2)), ...rec.lasts };
      if (last || Object.keys(lasts).length) await this.storage.put(k, { ...rec, lasts });
    }
    await this.storage.put("lastsByField", Date.now());
  }

  // The log carries first names only for a reader whose own name is already in it, or on one of
  // the changes a job's record keeps. What is sent is the newest rows of the log and every one of those
  // changes, newest first.
  async view(viewer = "") {
    await this.lastChanges();
    const jobs = {}, lasts = [];
    let at = 0;
    const all = await this.storage.list({ prefix: "j:" });
    for (const [k, rec] of all) {
      const out = {};
      if (rec.mark) out.mark = rec.mark;
      if (rec.done !== undefined) out.done = rec.done;
      if (Object.keys(out).length) jobs[k.slice(2)] = out;
      if (rec.at > at) at = rec.at;
      for (const last of Object.values(rec.lasts || {})) lasts.push({ job: k.slice(2), ...last });
    }
    const names = await this.names();
    const want = viewer ? viewer.toLowerCase() : "";
    const named = !!want && (Object.hasOwn(names, want) || knownName(lasts, viewer));
    // Of the log, only the rows that are sent are listed.
    const rows = new Map();
    for (const [k, e] of await this.storage.list({ prefix: "log:", reverse: true, limit: PLAN_LOG_SEND })) rows.set(Number(k.slice(4)), e);
    for (const e of lasts) if (!rows.has(e.seq)) rows.set(e.seq, e);
    const log = [...rows].sort(([a], [b]) => b - a)
      .map(([, e]) => e)
      .map(e => ({ job: e.job, field: e.field, from: e.from, to: e.to, ...(named ? { name: e.name || "" } : {}), at: e.at }));
    return { jobs, at, log, count: all.size };
  }

  async fetch(request) {
    if (request.method === "GET") {
      const { jobs, at, log } = await this.view(viewerName(request));
      return json({ jobs, at, log });
    }
    const { job, field, value, name, set } = await request.json();
    const now = Date.now();
    const ip = request.headers.get("x-client-ip");
    // Worked out before anything is read: waiting on it later would let another change to the same job in between.
    const allKey = ip ? "alljobs:" + await addressDigest(ip) : "";
    // A change planRoute has looked up on the plan page comes a second time, and is counted the first time only.
    const pass = request.headers.get("x-plan-pass");
    if (ip && pass !== "second") {
      const step = rateStep(await this.storage.get("r:" + ip), now, PLAN_WRITES, IP_WINDOW_MS);
      if (!step.allowed) {
        return new Response(JSON.stringify({ error: "Too many changes from this address. Try again later." }), {
          status: 429, headers: { ...HEADERS, "retry-after": String(step.retryAfter) },
        });
      }
      await this.storage.put("r:" + ip, step.rec);
      const old = await this.storage.list({ prefix: "r:" });
      for (const [k, rec] of old) if (now - rec.start >= IP_WINDOW_MS) await this.storage.delete(k);
    }
    await this.lastChanges();
    const key = "j:" + job;
    const stored = await this.storage.get(key);
    const rec = { ...(stored || {}), sets: { ...((stored && stored.sets) || {}) } };
    if (rec.sets[field] && rec.sets[field] > set) {
      const state = await this.view(name);
      return json({ ok: true, stale: true, jobs: state.jobs, at: state.at, log: state.log });
    }
    if (!stored && pass === "first") return json({ unknown: true });
    if (!stored) {
      const { count } = await this.view();
      if (count >= PLAN_MAX_JOBS) return json({ error: "The plan is full." }, 429);
      if (ip) {
        const all = rateStep(await this.storage.get(allKey), now, PLAN_NEW_JOBS_ALL, PLAN_NEW_JOBS_ALL_MS);
        if (!all.allowed) {
          return new Response(JSON.stringify({ error: "Too many new jobs from this address." }), {
            status: 429, headers: { ...HEADERS, "retry-after": String(all.retryAfter) },
          });
        }
        const step = rateStep(await this.storage.get("new:" + ip), now, PLAN_NEW_JOBS, PLAN_NEW_JOBS_MS);
        if (!step.allowed) {
          return new Response(JSON.stringify({ error: "Too many new jobs from this address. Try again tomorrow." }), {
            status: 429, headers: { ...HEADERS, "retry-after": String(step.retryAfter) },
          });
        }
        await this.storage.put("new:" + ip, step.rec);
        const old = await this.storage.list({ prefix: "new:" });
        for (const [k, rec] of old) if (now - rec.start >= PLAN_NEW_JOBS_MS) await this.storage.delete(k);
        await this.storage.put(allKey, all.rec);
        const oldAll = await this.storage.list({ prefix: "alljobs:" });
        for (const [k, rec] of oldAll) if (now - rec.start >= PLAN_NEW_JOBS_ALL_MS) await this.storage.delete(k);
      }
    }
    const from = rec[field] === undefined ? null : rec[field];
    if (from !== value) await this.setAside(now);
    rec[field] = value;
    rec.sets[field] = set;
    rec.at = now;
    const row = { job, field, from, to: value, name, at: now };
    let seq = (await this.storage.get("logseq")) || 0;
    if (from !== value) rec.lasts = { ...rec.lasts, [field]: planLast(row, seq + 1) };
    await this.storage.put(key, rec);
    if (from !== value) {
      // The tally of names follows the log: one more for this row, one fewer for each row dropped.
      // With no tally yet, the next read counts it from the whole log.
      const names = await this.storage.get("lognames");
      await this.storage.put("log:" + String(++seq).padStart(10, "0"), row);
      await this.storage.put("logseq", seq);
      if (names) planCount(names, row, 1);
      const logged = await this.storage.list({ prefix: "log:" });
      const extra = logged.size - PLAN_LOG_KEEP;
      if (extra > 0) for (const k of [...logged.keys()].slice(0, extra)) {
        await this.storage.delete(k);
        if (names) planCount(names, logged.get(k), -1);
      }
      if (names) await this.storage.put("lognames", names);
    }
    const state = await this.view(name);
    return json({ ok: true, jobs: state.jobs, at: state.at, log: state.log });
  }
}

function box(env) {
  return env.BOX.get(env.BOX.idFromName("thanksgiving-2026"));
}

function house(env) {
  return env.HOUSE.get(env.HOUSE.idFromName("house-search"));
}

// Reads a small JSON body as text and checks its real byte length before parsing, because the
// Content-Length header is the sender's word and a chunked body carries none. Returns the parsed
// value, or a Response to send back: 413 past the cap, 400 when it is not JSON.
export async function readSmallJson(request, cap, unreadable) {
  let text;
  try { text = await request.text(); } catch { return json({ error: unreadable }, 400); }
  if (new TextEncoder().encode(text).length > cap) return json({ error: "That request is too large." }, 413);
  try { return JSON.parse(text); } catch { return json({ error: unreadable }, 400); }
}

// The house search route: GET reads every vote, POST {slug, mark, name, set} sets that
// person's vote or, with an empty mark, clears it. The checks here are shape only; the object
// applies the bounds. `set` is when the person tapped, by their own clock; a missing or wild
// value is read as now.
async function houseRoute(request, env) {
  if (request.method === "GET") return house(env).fetch(new Request("https://housemarks" + HOUSE_ROUTE, { headers: { "x-viewer-name": request.headers.get("x-viewer-name") || "" } }));
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!(request.headers.get("content-type") || "").includes("application/json")) {
    return json({ error: "Send the mark as JSON." }, 415);
  }
  if (Number(request.headers.get("content-length") || 0) > 1024) {
    return json({ error: "That request is too large." }, 413);
  }
  const body = await readSmallJson(request, 1024, "That mark could not be read.");
  if (body instanceof Response) return body;
  const slug = body && typeof body.slug === "string" && HOUSE_SLUG.test(body.slug) ? body.slug : null;
  if (!slug) return json({ error: "That house is not on the page." }, 400);
  const mark = body.mark === "" ? "" : HOUSE_MARKS.has(body.mark) ? body.mark : null;
  if (mark === null) return json({ error: "A mark is view, no or cleared." }, 400);
  if (body.name !== undefined && body.name !== "" && !cleanName(body.name)) {
    return json({ error: "A name is letters and spaces, up to 40 characters." }, 400);
  }
  const now = Date.now();
  // A clock that runs ahead counts as now, or its stamp would hold off everyone else's later tap.
  const set = Number.isFinite(body.set) && body.set > now - 30 * 86400000 ? Math.min(body.set, now) : now;
  return house(env).fetch(new Request("https://housemarks" + HOUSE_ROUTE, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-client-ip": callerOf(request.headers.get("cf-connecting-ip")),
    },
    body: JSON.stringify({ slug, mark, name: cleanName(body.name), set }),
  }));
}

function plan(env) {
  return env.PLAN.get(env.PLAN.idFromName("house-plan"));
}

// Whether the served plan page shows a job: true or false, or null when the page could not be read or
// shows no job at all, which says nothing about this one.
async function planShows(job) {
  try {
    const r = await fetch(PLAN_PAGE, { signal: AbortSignal.timeout(PLAN_PAGE_MS) });
    if (!r.ok) throw new Error("it answered " + r.status);
    const text = await r.text();
    if (!text.includes('data-job="')) throw new Error("it shows no job");
    return text.includes('data-job="' + job + '"');
  } catch (e) {
    console.error("house plan: the plan page could not be read for a new job:", (e && e.message) || String(e));
    return null;
  }
}

// The house plan route: GET reads every job's state, POST {job, field, value, name, set} sets one
// field of one job: field "mark" with value "need" or "want", or field "done" with true or false.
// A change sent again adds `sent`, when it left by the same clock as `set`.
// The object answers a job it has no record of with unknown, and the page is read here and not there,
// so nobody else's change waits on it.
async function planRoute(request, env) {
  if (request.method === "GET") return plan(env).fetch(new Request("https://planstate" + PLAN_ROUTE, { headers: { "x-viewer-name": request.headers.get("x-viewer-name") || "" } }));
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!(request.headers.get("content-type") || "").includes("application/json")) {
    return json({ error: "Send the change as JSON." }, 415);
  }
  if (Number(request.headers.get("content-length") || 0) > 1024) {
    return json({ error: "That request is too large." }, 413);
  }
  const body = await readSmallJson(request, 1024, "That change could not be read.");
  if (body instanceof Response) return body;
  const job = body && typeof body.job === "string" && PLAN_JOB.test(body.job) ? body.job : null;
  if (!job) return json({ error: "That job is not on the plan." }, 400);
  let value;
  if (body.field === "mark" && PLAN_MARKS.has(body.value)) value = body.value;
  else if (body.field === "done" && typeof body.value === "boolean") value = body.value;
  else return json({ error: "A change is a mark of need or want, or done true or false." }, 400);
  if (body.name !== undefined && body.name !== "" && !cleanName(body.name)) {
    return json({ error: "A name is letters and spaces, up to 40 characters." }, 400);
  }
  const now = Date.now();
  // A clock that runs ahead counts as now, or its stamp would hold off everyone else's later tap.
  const oldest = now - 30 * 86400000;
  const stamp = Number.isFinite(body.set) && body.set > oldest ? Math.min(body.set, now) : now;
  // That alone would put a change sent again after every tap made while it waited. How long it waited is right
  // on any clock, so it may place the tap earlier, never later.
  const waited = Number.isFinite(body.sent) && Number.isFinite(body.set) ? body.sent - body.set : 0;
  const set = waited > 0 ? Math.max(oldest, Math.min(stamp, now - waited)) : stamp;
  const send = pass => plan(env).fetch(new Request("https://planstate" + PLAN_ROUTE, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-client-ip": callerOf(request.headers.get("cf-connecting-ip")),
      "x-plan-pass": pass,
    },
    body: JSON.stringify({ job, field: body.field, value, name: cleanName(body.name), set }),
  }));
  const first = await send("first");
  if (!first.ok || !(await first.clone().json()).unknown) return first;
  // The site's cache can answer ten minutes old, so a job row just added may be refused for that long.
  if ((await planShows(job)) === false) return json({ error: "That job is not on the plan. A new one can take ten minutes to count." }, 400);
  return send("second");
}

// Golden's Guzzlers: the beer tasting board, in the BeerBoard Durable Object.
export const BEER_ROUTE = "/goldens-guzzlers/api/board";
export const BEER_ROSTER = ["Mike", "Bill", "Brennan", "Nick", "AJ", "Gannan"];
export const BEER_VOTES = new Set(["up", "side", "down"]);
// Six people bring about six beers each; twice that still fits.
export const BEER_MAX_POURS = 80;
// Changes one address may send per hour. Every phone in one house shares one address, and a whole
// night of six thumbs, six guesses and a reveal per pour is about five hundred.
export const BEER_WRITES = 1200;
// Change ids remembered, so a change sent again after a lost answer applies once.
export const BEER_SEEN_KEEP = 400;
// Cleared boards and removed pours kept for recovery.
export const BEER_ARCHIVE_KEEP = 5;
export const BEER_REMOVED_KEEP = 60;
// The first night on the board.
export const BEER_FIRST_YEAR = 2026;
// Beers waiting in stashes for future nights.
export const BEER_STASH_MAX = 400;
// Beers on the bring-back list. All of them are one stored record, so the list has an end.
export const BEER_MARKS_MAX = 400;
// New stash entries, new stars, pours and label reads one address may make in a day, so one address cannot
// spend everybody's label reads. Every phone in one house shares one address. The 2026 night held 41
// pours, so a pull with the admin's key goes past the share. These counts start over each day, so for the
// lists and the board they only slow a fill down.
export const BEER_NEW_STASH = 60;
export const BEER_NEW_STARS = 60;
export const BEER_NEW_POURS = 40;
export const BEER_LABEL_SHARE = 80;
export const BEER_SHARE_MS = 24 * 60 * 60 * 1000;
// New stash entries, new stars and pours one address may make in all over 200 days, each below what the
// list or the board holds. This is what keeps one address from filling any of them.
export const BEER_TOTALS = { stash: 200, star: 200, pour: 60 };
export const BEER_TOTAL_MS = 200 * 24 * 60 * 60 * 1000;
// Changes that go to the beer log's lists rather than to this year's board.
export const BEER_LIB_OPS = new Set(["bringback", "stash-add", "stash-remove", "stash-edit", "ban"]);
// Live connections: every open phone hears each change the moment it lands.
export const BEER_LIVE_ROUTE = "/goldens-guzzlers/api/live";
export const BEER_LIVE_MAX = 300;
// How many of them one address may hold. Every phone in one house shares one address, and a whole
// table with the page open twice on each phone fits three times over. One address can no longer
// take every place.
export const BEER_LIVE_PER_ADDRESS = 40;
// The journal keeps every change, newest last. This many always stay, about forty nights, and a line
// younger than thirty days stays past that, so a flood of changes cannot push it out. The hard stop is
// for the storage: at four kilobytes a line, the most a change can hold, it is about 800 megabytes.
export const BEER_LOG_KEEP = 20000;
export const BEER_LOG_YOUNG_MS = 30 * 24 * 60 * 60 * 1000;
export const BEER_LOG_MAX = 200000;
// Journal lines the admin is sent at a time.
export const BEER_LOG_SEND = 50;
// A copy of every year goes to the second store this long after a change, and once a day.
export const BEER_SNAPSHOT_MS = 5 * 60 * 1000;
// The spare photo of a pour put back is deleted by the scheduled copy, once it is this old: the store takes
// one write a second for each key, so a delete right behind the photo itself would be refused.
export const BEER_SPARE_MS = 60 * 1000;
// Spare photos one scheduled copy deletes; the rest wait for the next.
export const BEER_SPARE_BATCH = 200;
// A scheduled copy that fails is tried again this long after.
export const BEER_SNAPSHOT_RETRY_MS = 60 * 60 * 1000;
// Photos still owed a spare copy that one scheduled copy writes; the rest wait for the next.
export const BEER_OWED_BATCH = 10;
// Writes one board may make to the key-value store in a day: two for each copy, one for each photo.
// The free plan stops at 1,000 a day for the whole account, so both boards at this limit still fit.
// A six-hour night of steady changes is about 150. Past it the scheduled copy waits for the next
// day, and a photo's spare copy waits with it; the board and its photos stay stored in the object
// either way.
export const BEER_COPY_WRITES = 400;
export const BEER_REMOVED_STASH_KEEP = 200;
// A photo of the can, shrunk on the phone before it is sent: one per pour, replaced when sent again.
export const BEER_PHOTO_MAX = 400 * 1024;
// A replaced photo is set aside in the board's storage: a pour's first one, and this many of the newest.
export const BEER_PHOTO_WAS_KEEP = 4;
export const BEER_PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
// Photos one address may send per hour. Each one also costs a write to the key-value store.
export const BEER_PHOTO_WRITES = 60;
// Secret ballots: a phone votes and guesses only for whoever is holding it. The admin's device keeps
// score for the table, so its key lets it enter anyone's vote or guess.
const BEER_OWN_ROW = "Each phone votes for whoever is holding it. Tap Switch to hand the phone over.";
// Off for the 2026 night (Kane, 2026-11-26 17:28): one tablet enters every vote, so any phone can
// enter any row. Turning it back on brings the own-row rule back on the board and on the page.
export const BEER_SECRET_BALLOTS = false;
// Snap the can: a vision model on Cloudflare reads a photo of the label for the beer's name, brewery
// and style. Reads are capped per address and per day, which keeps them inside the free daily allowance.
export const BEER_LABEL_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
export const BEER_LABEL_READS = 60;
export const BEER_LABEL_DAY = 120;
// Each snap is also kept for a day at an address of its own, so a picture search can fetch it.
export const BEER_SNAP_KEEP = 30;
export const BEER_SNAP_MS = 24 * 60 * 60 * 1000;
// The bytes each kind of picture opens with. A WebP names its own length between its two words.
function beerPhotoBytes(type, b) {
  const opens = (at, ...want) => want.every((v, i) => b[at + i] === v);
  if (type === "image/jpeg") return opens(0, 0xff, 0xd8, 0xff);
  if (type === "image/png") return opens(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (type === "image/webp") return opens(0, 0x52, 0x49, 0x46, 0x46) && opens(8, 0x57, 0x45, 0x42, 0x50);
  return false;
}
const BEER_LOG_BEFORE = /^\d{1,10}$/;
const BEER_SNAP_ID = /^\d{13}[a-z0-9]{4}$/;
const BEER_LABEL_ASK = "This photo shows a beer can or bottle. Under printed, copy what its label prints: the beer's name, the brewery that made it, and its style, such as Hazy IPA, Pilsner, Oatmeal Stout or Gose, leaving out the alcohol content and the size. Under known, give the name, brewery and style of this exact beer if you recognize it from its can or bottle, including anything the label leaves out. Use an empty string for anything you are not sure of, and never make up a beer.";
const BEER_POUR_ID = /^[a-z0-9]{4,24}$/;
const BEER_OP_ID = /^[A-Za-z0-9_-]{8,40}$/;
// Deleting, banning a beer, starting a new year and a copy on demand are for the admin alone. The Worker never
// holds the admin password: the BEER_ADMIN_HASH secret is pbkdf2-sha256$<rounds>$<salt hex>$<hash hex>,
// and a right password earns a signed key that the admin's phone keeps for a year.
export const BEER_ADMIN_OPS = new Set(["remove", "stash-remove", "clear", "newyear", "ban", "final", "snapshot"]);
// The deletes among them, which take the word DELETE as well.
export const BEER_DELETE_OPS = new Set(["remove", "stash-remove", "clear"]);
// A night called final (Kane, 2026-11-26) takes no new pours, votes, guesses or reveals until the
// admin reopens it. A fix from the admin's own device and the table's surprise pick still land.
export const BEER_FINAL_LOCKED = new Set(["pour", "unpour", "vote", "guess", "reveal", "puller", "remove", "clear"]);
export const BEER_ADMIN_DAYS = 365;
// Wrong passwords one address may send before its admin sign-in pauses, how many the whole board
// takes before everyone's pauses, and how long a pause lasts. The first number keeps a stranger's
// guesses from locking the admin out on another address; the second bounds guessing in total.
export const BEER_ADMIN_FAILS = 8;
export const BEER_ADMIN_FAILS_ALL = 40;
export const BEER_ADMIN_LOCK_MS = 15 * 60 * 1000;

const beerEnc = new TextEncoder();
const beerHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
const beerUnhex = hex => new Uint8Array((String(hex).match(/[0-9a-f]{2}/gi) || []).map(h => parseInt(h, 16)));

// Every character compared whatever the first difference, so the time taken gives nothing away.
function beerSame(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function beerAdminPassword(env, password) {
  const rec = String((env && env.BEER_ADMIN_HASH) || "").trim().split("$");
  if (rec.length !== 4 || rec[0] !== "pbkdf2-sha256") return false;
  if (typeof password !== "string" || !password || password.length > 200) return false;
  const rounds = Number(rec[1]);
  if (!Number.isInteger(rounds) || rounds < 1000 || rounds > 100000) return false;
  const key = await crypto.subtle.importKey("raw", beerEnc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: beerUnhex(rec[2]), iterations: rounds }, key, 256);
  return beerSame(beerHex(bits), rec[3].toLowerCase());
}

async function beerAdminSig(env, exp) {
  const key = await crypto.subtle.importKey("raw", beerEnc.encode("goldens-guzzlers-admin|" + String(env.BEER_ADMIN_HASH).trim()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return beerHex(await crypto.subtle.sign("HMAC", key, beerEnc.encode("admin:" + exp)));
}

export async function beerAdminKey(env, now) {
  const exp = now + BEER_ADMIN_DAYS * 86400000;
  return exp + "." + (await beerAdminSig(env, exp));
}

export async function beerIsAdmin(env, key, now) {
  if (!env || !env.BEER_ADMIN_HASH || typeof key !== "string") return false;
  const m = /^(\d{13})\.([0-9a-f]{64})$/.exec(key);
  if (!m || Number(m[1]) <= now) return false;
  return beerSame(await beerAdminSig(env, Number(m[1])), m[2]);
}

export function beerFresh() {
  return { v: 1, rev: 0, nextPuller: BEER_ROSTER[0], surprise: null, pours: [] };
}

export function beerNorm(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// One beer, however it was typed: "Bramblewood Brewing Co." and "bramblewood" are the same brewery.
// The page carries the same function, so its log and the stash agree on what counts as the same beer.
const BEER_BREWERY_FILLER = /\b(brewing|brewery|breweries|brewers|brewhouse|brew|beer|beers|co|company|ales|ale|works|craft|the|and)\b/g;
export function beerKey(name, brewery) {
  return beerNorm(name) + "|" + beerNorm(brewery).replace(BEER_BREWERY_FILLER, " ").replace(/\s+/g, " ").trim();
}

// A banned beer, matched on its name: the same brewery, or a brewery left blank on either side,
// so leaving the brewery off never slips a banned beer past. The page uses the same rule.
export function beerBanHit(banned, name, brewery) {
  const want = beerKey(name, brewery).split("|");
  for (const [key, m] of Object.entries(banned || {})) {
    const [n, b] = key.split("|");
    if (n === want[0] && (b === want[1] || !b || !want[1])) return m;
  }
  return null;
}

// Read a label with the vision model: the photo goes in as a data address, and the answer comes back
// as {name, brewery, style}, each cut to the page's lengths. The model's words are only suggestions:
// the page fills them into the form, and a person checks them before anything is saved.
// The reader answers twice: what the label prints, and what it knows of this exact beer from the
// can's look, which the page marks as a guess to check.
const BEER_LABEL_FIELDS = { type: "object", properties: { name: { type: "string" }, brewery: { type: "string" }, style: { type: "string" } }, required: ["name", "brewery", "style"] };
export async function beerReadLabel(env, bytes, type) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  const out = await env.AI.run(BEER_LABEL_MODEL, {
    messages: [
      { role: "system", content: "You read beer labels in photos. Answer with the JSON asked for and nothing else." },
      { role: "user", content: [{ type: "text", text: BEER_LABEL_ASK }, { type: "image_url", image_url: { url: "data:" + type + ";base64," + btoa(bin) } }] },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { type: "object", properties: { printed: BEER_LABEL_FIELDS, known: BEER_LABEL_FIELDS }, required: ["printed", "known"] },
    },
    max_tokens: 300,
    temperature: 0,
  });
  let r = out && out.response;
  if (typeof r === "string") {
    const m = r.match(/\{[\s\S]*\}/);
    r = m ? JSON.parse(m[0]) : null;
  }
  if (!r || typeof r !== "object") throw new Error("no label");
  // An answer in the older flat shape is read as what the label prints.
  const printed = r.printed && typeof r.printed === "object" ? r.printed : r;
  const known = r.known && typeof r.known === "object" ? r.known : {};
  const clean = f => ({ name: beerText(f.name, 80), brewery: beerText(f.brewery, 80), style: beerText(f.style, 60) });
  const usage = out.usage && typeof out.usage === "object" ? { input: out.usage.prompt_tokens || 0, output: out.usage.completion_tokens || 0 } : null;
  return { label: clean(printed), known: clean(known), tokens: usage };
}

// One change to the beer log's lists: the bring-back marks, the banned beers and the stash. Pure,
// like beerApply.
export function beerLibApply(lib, op, now) {
  const marks = {
    bringBack: { ...((lib.marks && lib.marks.bringBack) || {}) },
    banned: { ...((lib.marks && lib.marks.banned) || {}) },
  };
  const stash = (lib.stash || []).map(s => ({ ...s }));
  switch (op.op) {
    case "ban": {
      const name = beerText(op.name, 80), brewery = beerText(op.brewery, 80);
      if (!name) return { error: "A beer to ban needs its name." };
      const key = beerKey(name, brewery);
      if (op.on === true) {
        // Banning a beer that holds only a copied ban makes the ban the admin's own.
        if (marks.banned[key] && !marks.banned[key].copied) return { lib, changed: false };
        marks.banned[key] = { name, brewery, style: beerText(op.style, 60), at: now };
        // A banned beer never comes back, so every mark this ban matches goes, a blank brewery on
        // either side included.
        for (const [k, m] of Object.entries(marks.bringBack)) {
          if (beerBanHit({ [key]: marks.banned[key] }, m.name, m.brewery)) delete marks.bringBack[k];
        }
      } else if (op.on === false) {
        if (!marks.banned[key]) return { lib, changed: false };
        delete marks.banned[key];
      } else return { error: "A ban is on or off." };
      break;
    }
    case "bringback": {
      const name = beerText(op.name, 80), brewery = beerText(op.brewery, 80);
      if (!name) return { error: "A beer to bring back needs its name." };
      const key = beerKey(name, brewery);
      if (op.on === true) {
        if (beerBanHit(marks.banned, name, brewery)) return { error: name + " is banned, so it cannot come back." };
        if (!marks.bringBack[key] && Object.keys(marks.bringBack).length >= BEER_MARKS_MAX) return { error: "The bring-back list is full." };
        marks.bringBack[key] = { name, brewery, style: beerText(op.style, 60), at: now };
      } else if (op.on === false) {
        if (!marks.bringBack[key]) return { lib, changed: false };
        delete marks.bringBack[key];
      } else return { error: "Bring back is on or off." };
      break;
    }
    case "stash-add": {
      const name = beerText(op.name, 80);
      if (!name) return { error: "A stashed beer needs its name." };
      if (beerBanHit(marks.banned, name, beerText(op.brewery, 80))) return { error: name + " is banned from Golden's Guzzlers. Pick another beer." };
      if (typeof op.sid !== "string" || !BEER_POUR_ID.test(op.sid)) return { error: "That stash entry could not be read." };
      if (stash.some(s => s.id === op.sid)) return { lib, changed: false };
      // A beer already poured waits for nothing, so it takes no place.
      if (stash.filter(s => !s.pouredYear).length >= BEER_STASH_MAX) return { error: "The stash is full." };
      stash.push({ id: op.sid, name, brewery: beerText(op.brewery, 80), style: beerText(op.style, 60), who: beerWho(op.who), at: now });
      break;
    }
    case "stash-edit": {
      const i = stash.findIndex(s => s.id === op.sid);
      if (i < 0) return { error: "That stash entry is gone." };
      const name = beerText(op.name, 80), brewery = beerText(op.brewery, 80);
      if (!name) return { error: "A stashed beer needs its name." };
      if (beerBanHit(marks.banned, name, brewery)) return { error: name + " is banned from Golden's Guzzlers. Pick another beer." };
      stash[i] = { ...stash[i], name, brewery, style: beerText(op.style, 60) };
      break;
    }
    case "stash-remove": {
      const i = stash.findIndex(s => s.id === op.sid);
      if (i < 0) return { lib, changed: false };
      stash.splice(i, 1);
      break;
    }
    default:
      return { error: "That change is not one the board knows." };
  }
  return { lib: { marks, stash }, changed: true };
}

// Whether a stash entry came off the list for this pour. An entry marked before entries kept the
// pour's id has only the year and the pour's number, and a number can be used again after a remove,
// so that one has to be the same beer too.
function beerStashHolds(s, pour, year) {
  if (!s.pouredYear) return false;
  if (s.pouredId) return s.pouredId === pour.id;
  return s.pouredYear === year && s.pouredPour === pour.n && beerKey(s.name, s.brewery) === beerKey(pour.name, pour.brewery);
}

// The star and the ban one beer holds, as they stand.
function beerMarksOf(marks, key) {
  return { star: ((marks && marks.bringBack) || {})[key] || null, ban: ((marks && marks.banned) || {})[key] || null };
}

// The records of moved marks that still hold after the marks went from was to now. A record is good only
// while both its beers stand as its move left them, so a star or a ban changed since is never undone.
// touched names a beer whose star or ban was just set, cleared or moved onto, even when that changed nothing.
export function beerMovesHeld(moves, was, now, touched) {
  const same = key => key !== touched && JSON.stringify(beerMarksOf(was, key)) === JSON.stringify(beerMarksOf(now, key));
  return Object.fromEntries(Object.entries(moves || {}).filter(([, r]) => same(r.from) && same(r.to)));
}

// What a change to the board does to the beer log's lists. A first reveal takes the oldest waiting
// match off the stash. A pour that turns out to be another beer puts its entry back and takes the
// right one, and its bring-back mark or ban goes with it once no revealed pour in any year is still
// the old beer. A pour that leaves the board puts its entry back. Banning is the admin's, so only
// the admin's own edit takes the admin's ban off the old name; anyone else's edit copies it, marked
// copied. A copied ban moves on with the next edit instead of being copied again, so renaming one pour
// over and over leaves one copy, not a trail of banned beers. When a mark moves, or the new beer already had one,
// moves keeps what both beers held before the edit, under the pour's id, so an edit back to the old beer
// puts both as they were.
// Pure, like beerApply. was and now are the year's board before and after, others the boards of every
// other year.
export function beerLibFollow(lib, was, now, op, year, others, byAdmin) {
  const stash = (lib.stash || []).map(s => ({ ...s }));
  const marks = {
    bringBack: { ...((lib.marks && lib.marks.bringBack) || {}) },
    banned: { ...((lib.marks && lib.marks.banned) || {}) },
  };
  let changed = false, record = null;
  const release = pour => {
    for (const s of stash) if (beerStashHolds(s, pour, year)) {
      delete s.pouredYear;
      delete s.pouredPour;
      delete s.pouredId;
      changed = true;
    }
  };
  if (op.op === "remove" || op.op === "clear") {
    for (const p of was.pours) if (!now.pours.some(x => x.id === p.id)) release(p);
  } else if (op.op === "reveal" || op.op === "edit") {
    const before = was.pours.find(p => p.id === op.pid), after = now.pours.find(p => p.id === op.pid);
    if (!before || !after) return { lib, changed: false };
    const from = before.revealed ? beerKey(before.name, before.brewery) : null, to = beerKey(after.name, after.brewery);
    if (from === to) return { lib, changed: false };
    if (from !== null) release(before);
    const waiting = stash.find(s => !s.pouredYear && beerKey(s.name, s.brewery) === to);
    if (waiting) {
      waiting.pouredYear = year;
      waiting.pouredPour = after.n;
      waiting.pouredId = after.id;
      changed = true;
    }
    const back = from !== null && Object.hasOwn(lib.moves || {}, after.id) ? lib.moves[after.id] : null;
    const undo = !!back && back.from === to;
    const poured = key => [now, ...others].some(b => b.pours.some(p => p.revealed && beerKey(p.name, p.brewery) === key));
    if (undo) {
      const keys = [back.from, back.to];
      // The bans first, since a banned beer takes no star. A ban the admin's own edit moved stays on
      // the other beer too, unless the admin is the one going back. A copied ban comes back only while a
      // revealed pour is still that beer, and one on a beer no pour is any more goes, whoever made the move.
      for (const key of keys) {
        const ban = back.was[key].ban;
        if (ban && (!ban.copied || poured(key))) marks.banned[key] = ban;
        else if (byAdmin || !back.byAdmin || (marks.banned[key] && marks.banned[key].copied && !poured(key))) delete marks.banned[key];
      }
      for (const key of keys) {
        const star = back.was[key].star;
        if (star && !beerBanHit(marks.banned, star.name, star.brewery)) marks.bringBack[key] = star;
        else delete marks.bringBack[key];
      }
      changed = true;
    }
    // An edit straight back is finished here. One that comes back by way of a third beer still brings
    // along whatever mark that beer picked up.
    const kept = from === null || (undo && back.to === from) || poured(from);
    const held = from === null ? null : { [from]: beerMarksOf(marks, from), [to]: beerMarksOf(marks, to) };
    if (!kept) {
      const words = { name: after.name, brewery: after.brewery, style: after.style };
      const ban = marks.banned[from], star = marks.bringBack[from];
      if (ban) {
        const { copied, ...own } = ban;
        const there = marks.banned[to];
        // A ban the admin's own edit puts on a beer is the admin's, a copy already there included.
        if (!there || (byAdmin && there.copied)) {
          marks.banned[to] = { ...own, ...words, ...(byAdmin ? {} : { copied: true }) };
          changed = true;
        }
        if (byAdmin || copied) { delete marks.banned[from]; changed = true; }
        // A banned beer never comes back.
        if (marks.bringBack[to]) { delete marks.bringBack[to]; changed = true; }
      }
      if (star) {
        delete marks.bringBack[from];
        if (!marks.bringBack[to] && !beerBanHit(marks.banned, after.name, after.brewery)) marks.bringBack[to] = { ...star, ...words };
        changed = true;
      }
    }
    // A beer that already had a mark is recorded even when nothing moved, or the edit back would take
    // that mark along. An older record of this pour is kept over one like that.
    const moved = !!held && [from, to].some(key => JSON.stringify(held[key]) !== JSON.stringify(beerMarksOf(marks, key)));
    const already = !!held && (held[to].star || held[to].ban) && (!back || (undo && back.to !== from));
    if (moved || already) {
      // A copied ban the undo brought back came with this pour, so it leaves with it too.
      const own = undo && held[to].ban && held[to].ban.copied;
      record = { from, to, byAdmin: !!byAdmin, was: own ? { ...held, [to]: { ...held[to], ban: null } } : held };
    }
    if (undo || record) {
      // This pour's mark may have met one that another pour's move left on the same beer. It belongs to
      // both from here, so the other record goes.
      const moves = beerMovesHeld(lib.moves, lib.marks, marks, moved ? to : undefined);
      delete moves[after.id];
      if (record) moves[after.id] = record;
      return { lib: { marks, stash, moves }, changed };
    }
  }
  return changed ? { lib: { marks, stash, moves: lib.moves }, changed } : { lib, changed };
}

// Text from the page: no control characters, one space at a time, cut to a length.
export function beerText(raw, max) {
  if (typeof raw !== "string") return "";
  return raw.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
}

function beerWho(raw) {
  return BEER_ROSTER.includes(raw) ? raw : "";
}

function beerMap(raw, ok) {
  const out = {};
  if (raw && typeof raw === "object") for (const n of BEER_ROSTER) if (ok(raw[n])) out[n] = raw[n];
  return out;
}

// The rows a fix names, each with its new value or an empty string for a cleared one, laid over the
// rows the board holds. A row the fix does not name stays as it is.
function beerRows(map, raw, ok) {
  if (!raw || typeof raw !== "object") return;
  for (const n of BEER_ROSTER) {
    if (!Object.hasOwn(raw, n)) continue;
    if (raw[n] === "") delete map[n];
    else if (ok(raw[n])) map[n] = raw[n];
  }
}

// One change applied to the board. Pure, so the self-test can run it on its own. Answers
// {board, changed} with the new board, or {error} for a change the board refuses. A pull while
// another pour is still in its coozie changes nothing, so two phones pulling at once make one pour.
export function beerApply(board, op, now) {
  const b = structuredClone(board);
  const find = id => b.pours.find(p => p.id === id);
  const last = b.pours[b.pours.length - 1];
  const current = last && !last.revealed ? last : null;
  let archive = null, removed = null;
  if (board.final && BEER_FINAL_LOCKED.has(op.op)) return { error: "This night is final. The admin can reopen it to change it." };
  switch (op.op) {
    case "final": {
      if (op.on !== true && op.on !== false) return { error: "Final is on or off." };
      if (op.on) {
        if (b.final) return { board, changed: false };
        if (current) return { error: "A beer is still in the coozie. Reveal it or put it back in the bucket first." };
        if (!b.pours.some(p => p.revealed)) return { error: "Nothing has been revealed yet." };
        b.final = now;
      } else {
        if (!b.final) return { board, changed: false };
        b.final = null;
      }
      break;
    }
    case "puller": {
      const name = beerWho(op.name);
      if (!name) return { error: "That puller is not at the table." };
      b.nextPuller = name;
      // A beer still in its coozie was pulled by whoever pulls now.
      if (current && !Object.keys(current.votes).length) current.puller = name;
      break;
    }
    case "pour": {
      if (current || find(op.pid)) return { board, changed: false };
      if (typeof op.pid !== "string" || !BEER_POUR_ID.test(op.pid)) return { error: "That pour could not be read." };
      if (b.pours.length >= BEER_MAX_POURS) return { error: "The board is full." };
      const n = b.pours.reduce((m, p) => Math.max(m, p.n), 0) + 1;
      // One person pulls every beer (Mike, in 2026), so the puller stays put until someone changes it.
      b.pours.push({ id: op.pid, n, puller: b.nextPuller, votes: {}, guesses: {}, revealed: false, name: "", brewery: "", style: "", provider: "", at: now });
      break;
    }
    case "unpour": {
      if (!current || current.id !== op.pid || Object.keys(current.votes).length) return { board, changed: false };
      b.pours.pop();
      b.nextPuller = current.puller;
      break;
    }
    case "vote": {
      const p = find(op.pid), name = beerWho(op.name);
      if (!p) return { error: "That pour is not on the board." };
      if (!name) return { error: "That taster is not at the table." };
      if (BEER_SECRET_BALLOTS && op.by && op.by !== name && !op.keeper) return { error: BEER_OWN_ROW };
      if (op.v === "") delete p.votes[name];
      else if (BEER_VOTES.has(op.v)) p.votes[name] = op.v;
      else return { error: "A vote is up, side, down or cleared." };
      break;
    }
    case "guess": {
      const p = find(op.pid), name = beerWho(op.name), who = beerWho(op.who);
      if (!p) return { error: "That pour is not on the board." };
      if (!name) return { error: "That taster is not at the table." };
      if (BEER_SECRET_BALLOTS && op.by && op.by !== name && !op.keeper) return { error: BEER_OWN_ROW };
      if (who) p.guesses[name] = who;
      else if (op.who === "") delete p.guesses[name];
      else return { error: "A guess names someone at the table." };
      break;
    }
    case "reveal":
    case "edit": {
      const p = find(op.pid);
      if (!p) return { error: "That pour is not on the board." };
      // The first reveal stands. A later one, from a form left open or sent late, would blank its words.
      if (op.op === "reveal" && p.revealed) return { error: "Another phone already put this beer on the board." };
      const name = beerText(op.name, 80);
      if (!name) return { error: "A revealed beer needs its name." };
      p.name = name;
      // A fix from the beer log sends only the words it changes; whatever it leaves out stays as it was.
      if (op.op === "reveal" || op.brewery !== undefined) p.brewery = beerText(op.brewery, 80);
      if (op.op === "reveal" || op.style !== undefined) p.style = beerText(op.style, 60);
      if (op.op === "reveal" || op.provider !== undefined) p.provider = beerWho(op.provider);
      if (op.op === "edit") {
        // A fix names only the rows it changed (voteRows, guessRows), so one that waited offline cannot
        // erase a row another phone entered in the meantime. The whole lists it also carries are for a
        // board from before rows, and a page from before rows sends only those.
        if (op.voteRows !== undefined) beerRows(p.votes, op.voteRows, v => BEER_VOTES.has(v));
        else if (op.votes !== undefined) p.votes = beerMap(op.votes, v => BEER_VOTES.has(v));
        if (op.guessRows !== undefined) beerRows(p.guesses, op.guessRows, w => BEER_ROSTER.includes(w));
        else if (op.guesses !== undefined) p.guesses = beerMap(op.guesses, w => BEER_ROSTER.includes(w));
      }
      if (!p.revealed) { p.revealed = true; p.revealedAt = now; }
      break;
    }
    case "remove": {
      const p = find(op.pid);
      if (!p) return { board, changed: false };
      b.pours = b.pours.filter(x => x.id !== op.pid);
      if (b.surprise === op.pid) b.surprise = null;
      // A pour deleted while still in its coozie hands the pull back, as putting it back does.
      if (current && current.id === op.pid) b.nextPuller = current.puller;
      removed = p;
      break;
    }
    case "photo": {
      // Only the board's own photo upload makes this change, once the image is stored.
      const p = find(op.pid);
      if (!p) return { error: "That pour is not on the board." };
      p.photo = now;
      break;
    }
    case "surprise": {
      if (op.pid === null || op.pid === "") { b.surprise = null; break; }
      const p = find(op.pid);
      if (!p || !p.revealed) return { error: "Pick a beer that has been revealed." };
      b.surprise = p.id;
      break;
    }
    case "clear": {
      if (op.confirm !== "DELETE") return { error: "Clearing the board takes the word DELETE." };
      archive = board;
      b.pours = [];
      b.surprise = null;
      break;
    }
    default:
      return { error: "That change is not one the board knows." };
  }
  b.rev = (b.rev || 0) + 1;
  b.at = now;
  return { board: b, changed: true, archive, removed };
}

export class BeerBoard {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.storage = ctx.storage;
    this.env = env;
    // A phone's keep-alive ping is answered without waking the object.
    if (typeof ctx.setWebSocketAutoResponse === "function" && typeof WebSocketRequestResponsePair !== "undefined") {
      ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    }
  }

  // After every change: into the journal, a snapshot scheduled, every open phone told.
  async after(op, now, m, board) {
    await this.journal(op, now, m);
    await this.scheduleSnapshot();
    await this.broadcast(m, board);
  }

  // The journal: every change as it was sent, so any night can be rebuilt step by step.
  async journal(op, now, m) {
    const seq = ((await this.storage.get("logseq")) || 0) + 1;
    const entry = { at: now, year: m.year, op: { ...op } };
    delete entry.op.opId;
    delete entry.op.admin;
    delete entry.op.password;
    await this.storage.put("log:" + String(seq).padStart(10, "0"), entry);
    await this.storage.put("logseq", seq);
    if (seq > BEER_LOG_KEEP && seq % 200 === 0) {
      const oldest = await this.storage.list({ prefix: "log:", limit: 400 });
      for (const [k, e] of oldest) {
        const behind = seq - Number(k.slice(4));
        if (behind >= BEER_LOG_MAX || (behind >= BEER_LOG_KEEP && now - e.at >= BEER_LOG_YOUNG_MS)) await this.storage.delete(k);
      }
    }
  }

  // One more of something an address may do only so often in a day, each kind counted on its own.
  // The kinds in BEER_TOTALS also count toward a total that lasts, kept under a digest of the address, and
  // neither count is stored unless both have room. Answers an empty string when there is room, and otherwise
  // the word that ends the refusal. A request with no address is not counted.
  async dayShare(kind, ip, digest, now, limit) {
    if (!ip) return "";
    const totalKey = "total:" + kind + ":" + digest;
    const total = BEER_TOTALS[kind] ? rateStep(await this.storage.get(totalKey), now, BEER_TOTALS[kind], BEER_TOTAL_MS) : null;
    if (total && !total.allowed) return " already";
    const key = "day:" + kind + ":" + ip;
    let mine = await this.storage.get(key);
    // The table's own count of label reads starts over at midnight universal time, so an address's share
    // of them does too.
    if (kind === "read" && mine && Math.floor(mine.start / 86400000) < Math.floor(now / 86400000)) mine = undefined;
    const step = rateStep(mine, now, limit, BEER_SHARE_MS);
    if (!step.allowed) return " today";
    await this.storage.put(key, step.rec);
    const old = await this.storage.list({ prefix: "day:" });
    for (const [k, rec] of old) if (now - rec.start >= BEER_SHARE_MS) await this.storage.delete(k);
    if (total) {
      await this.storage.put(totalKey, total.rec);
      const oldTotals = await this.storage.list({ prefix: "total:" });
      for (const [k, rec] of oldTotals) if (now - rec.start >= BEER_TOTAL_MS) await this.storage.delete(k);
    }
    return "";
  }

  // A pour put back gives its place in the day's share and in the total back to the address that pulled it,
  // whoever puts it back. Only the newest pour can be put back, so one record of who pulled it is enough. A
  // pour that was not counted leaves no record.
  async pourBack(pid) {
    const by = await this.storage.get("pouredBy");
    if (!by || by.pid !== pid) return;
    await this.storage.delete("pouredBy");
    for (const key of ["day:pour:" + by.ip, "total:pour:" + by.digest]) {
      const rec = await this.storage.get(key);
      if (rec && rec.n > 0) await this.storage.put(key, { ...rec, n: rec.n - 1 });
    }
  }

  // Only the newest pour still in its coozie can be put back, so once the pour is revealed or off the board
  // the record of who pulled it, which holds a plain address, has no use and goes.
  async forgetPuller(board) {
    const by = await this.storage.get("pouredBy");
    if (by && !board.pours.some(p => p.id === by.pid && !p.revealed)) await this.storage.delete("pouredBy");
  }

  // The photo of a pour that was put back goes with it, and so do the ones it replaced. The spare copy is
  // noted here and deleted by the next scheduled copy.
  async dropPhotos(pid, where, now) {
    await this.storage.delete("photo:" + pid);
    await this.storage.delete("owed:" + pid);
    for (const k of (await this.storage.list({ prefix: "photoWas:" + pid + ":" })).keys()) await this.storage.delete(k);
    if (where === "live" && this.env && this.env.VOTES) await this.storage.put("spare:" + pid, now);
  }

  // Delete the spare copies noted above. One that cannot be deleted keeps its note for the next try.
  // Answers whether any note is left.
  async dropSpares() {
    if (!this.env || !this.env.VOTES) return false;
    const now = Date.now();
    for (const [k, at] of await this.storage.list({ prefix: "spare:", limit: BEER_SPARE_BATCH })) {
      if (now - at < BEER_SPARE_MS) continue;
      const pid = k.slice(6);
      try {
        // A pour under the same id may have a photo again by now, and that one's copy stays.
        if (!(await this.storage.get("photo:" + pid))) await this.env.VOTES.delete("goldens-guzzlers:live:photo:" + pid);
        await this.storage.delete(k);
      } catch (e) {
        console.error("beer board: the spare copy of the photo for pour " + pid + " was not deleted:", (e && e.message) || String(e));
      }
    }
    return (await this.storage.list({ prefix: "spare:", limit: 1 })).size > 0;
  }

  // One try at the spare copy of a pour's photo. The note that it is owed, left when the photo was stored,
  // goes once the copy is written. When a newer photo came in during the write, this copy may have landed
  // on top of that one's, so the newer photo is noted as owed again.
  async copyPhoto(pid, rec) {
    try {
      if (!(await this.spendCopies(1))) return;
      await this.env.VOTES.put("goldens-guzzlers:live:photo:" + pid, rec.bytes, { metadata: { type: rec.type, at: rec.at } });
      const held = await this.storage.get("photo:" + pid);
      if (held && held.at !== rec.at) await this.storage.put("owed:" + pid, held.at);
      else await this.storage.delete("owed:" + pid);
    } catch (e) {
      // The copy is a spare; the photo itself is stored in the object.
      console.error("beer board: the spare copy of the photo for pour " + pid + " was not written:", (e && e.message) || String(e));
    }
  }

  // Write the spare copies still owed. Answers whether any note is left.
  async copyOwed() {
    if (!this.env || !this.env.VOTES) return false;
    for (const k of (await this.storage.list({ prefix: "owed:", limit: BEER_OWED_BATCH })).keys()) {
      const pid = k.slice(5);
      const rec = await this.storage.get("photo:" + pid);
      if (rec) await this.copyPhoto(pid, rec);
      else await this.storage.delete(k);
    }
    return (await this.storage.list({ prefix: "owed:", limit: 1 })).size > 0;
  }

  async broadcast(m, board) {
    if (!this.ctx || typeof this.ctx.getWebSockets !== "function") return;
    const sockets = this.ctx.getWebSockets();
    if (!sockets.length) return;
    const msg = JSON.stringify({ type: "state", ...(await this.state(m, board)) });
    for (const ws of sockets) {
      try { ws.send(msg); } catch (e) { /* a phone that dropped reconnects and reads the board */ }
    }
  }

  async scheduleSnapshot() {
    if (!this.env || !this.env.VOTES || typeof this.storage.getAlarm !== "function") return;
    if (!(await this.storage.getAlarm())) await this.storage.setAlarm(Date.now() + BEER_SNAPSHOT_MS);
  }

  async alarm() {
    const left = await this.dropSpares();
    let at;
    try {
      at = await this.writeSnapshot();
    } catch (e) {
      // An alarm that keeps throwing is dropped after a few quick tries, so the next try is set here.
      // A change that landed while the copy was failing may have set a sooner one already.
      console.error("beer board: the scheduled copy was not written:", (e && e.message) || String(e));
      if (!(await this.storage.getAlarm())) await this.storage.setAlarm(Date.now() + BEER_SNAPSHOT_RETRY_MS);
      return;
    }
    // A copy that ran into the day's limit goes out just after the next day starts.
    if (at === false) {
      await this.storage.setAlarm(Math.floor(Date.now() / 86400000 + 1) * 86400000 + BEER_SNAPSHOT_MS);
      return;
    }
    // The photos come after the board, so near the day's limit the board's copy is the one that goes out.
    const owed = await this.copyOwed();
    if ((left || owed) && !(await this.storage.getAlarm())) await this.storage.setAlarm(Date.now() + BEER_SNAPSHOT_RETRY_MS);
  }

  // Count writes to the key-value store against the day's limit. False when they do not fit; the
  // admin's own copies always go out, and are counted too.
  async spendCopies(n, always) {
    const day = new Date().toISOString().slice(0, 10);
    const rec = await this.storage.get("copies");
    const used = rec && rec.day === day ? rec.n : 0;
    if (!always && used + n > BEER_COPY_WRITES) return false;
    await this.storage.put("copies", { day, n: used + n });
    return true;
  }

  // A full copy of every year and both lists, kept in the key-value store, outside this object's
  // own storage: one copy always current, and one kept for each day there was a change. Answers
  // false when the day's writes are spent.
  async writeSnapshot(always = false) {
    if (!this.env || !this.env.VOTES) return null;
    if (!(await this.spendCopies(2, always))) return false;
    const m = await this.meta();
    const which = (await this.storage.get("which")) || "live";
    const boards = {};
    for (const y of m.years) boards[y] = await this.board(y);
    const now = Date.now();
    const body = JSON.stringify({ at: now, board: which, year: m.year, years: m.years, libRev: m.libRev, boards, ...(await this.lib()) });
    const prefix = "goldens-guzzlers:" + which + ":";
    await this.env.VOTES.put(prefix + "latest", body);
    await this.env.VOTES.put(prefix + "day:" + new Date(now).toISOString().slice(0, 10), body);
    await this.storage.put("snapAt", now);
    return now;
  }

  async webSocketMessage(ws, message) {
    if (message === "ping") ws.send("pong");
  }

  async webSocketClose(ws, code, reason) {
    try { ws.close(code, reason); } catch (e) { /* already closed */ }
  }

  async webSocketError(ws) {
    try { ws.close(1011, "error"); } catch (e) { /* already closed */ }
  }

  // The year record: the year the board is on and every year that has a board. A store from before
  // years, one "board" record, moves under the first year once.
  async meta() {
    const m = await this.storage.get("meta");
    if (m) return m;
    const fresh = { year: BEER_FIRST_YEAR, years: [BEER_FIRST_YEAR], libRev: 0 };
    const old = await this.storage.get("board");
    if (old) {
      await this.storage.put("board:" + BEER_FIRST_YEAR, { ...old, year: BEER_FIRST_YEAR });
      await this.storage.delete("board");
    }
    await this.storage.put("meta", fresh);
    return fresh;
  }

  async board(year) {
    return (await this.storage.get("board:" + year)) || { ...beerFresh(), year };
  }

  async lib() {
    return {
      marks: (await this.storage.get("marks")) || { bringBack: {} },
      stash: (await this.storage.get("stash")) || [],
    };
  }

  // What each pour's last move of a star or a ban replaced, by the pour's id. Kept apart from the marks,
  // which the library view sends to every phone.
  async moves() {
    return (await this.storage.get("moves")) || {};
  }

  async keepMoves(moves) {
    if (JSON.stringify(moves) !== JSON.stringify(await this.moves())) await this.storage.put("moves", moves);
  }

  // What every answer carries: the year, every year, the log's revision and this year's board.
  async state(m, board) {
    return { ok: true, year: m.year, years: m.years, libRev: m.libRev, board: board || await this.board(m.year) };
  }

  // Set a pour's photo aside before a new one takes its place. The first one a pour ever had always
  // stays, so sending photos over and over cannot push it out. No route serves these.
  async keepOldPhoto(pid) {
    const old = await this.storage.get("photo:" + pid);
    if (!old) return;
    const prefix = "photoWas:" + pid + ":";
    const kept = [...(await this.storage.list({ prefix })).keys()];
    // Named by the time it was taken, moved past the last one kept so two never share a name.
    const last = kept.length ? Number(kept[kept.length - 1].slice(prefix.length)) : 0;
    const key = prefix + String(Math.max(old.at || 0, last + 1)).padStart(15, "0");
    await this.storage.put(key, old);
    for (const k of [...kept, key].slice(1, -BEER_PHOTO_WAS_KEEP)) await this.storage.delete(k);
  }

  // Keep the newest entries under one prefix and drop the rest.
  async trim(prefix, keep) {
    const all = await this.storage.list({ prefix });
    const extra = all.size - keep;
    if (extra > 0) for (const k of [...all.keys()].slice(0, extra)) await this.storage.delete(k);
  }

  async fetch(request) {
    // A phone opening a live connection. It hears every change from here on.
    if (request.headers.get("Upgrade") === "websocket") {
      if (this.ctx.getWebSockets().length >= BEER_LIVE_MAX) return json({ error: "Too many phones are connected." }, 429);
      // Each connection carries the address it came from, so the ones from one address can be counted.
      // A request with no address is not counted against any.
      const from = callerOf(request.headers.get("cf-connecting-ip"));
      const tags = from ? ["from:" + from] : [];
      if (from && this.ctx.getWebSockets(tags[0]).length >= BEER_LIVE_PER_ADDRESS) {
        return json({ error: "Too many phones are connected from this address." }, 429);
      }
      if (typeof WebSocketPair === "undefined") return json({ error: "Live connections are not available here." }, 426);
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server, tags);
      return new Response(null, { status: 101, webSocket: client });
    }
    const url = new URL(request.url);
    // Worked out before anything stored is read: waiting on it later would let another change in between.
    const caller = request.method === "POST" ? request.headers.get("x-client-ip") : "";
    const digest = caller ? await addressDigest(caller) : "";
    const m = await this.meta();
    if (request.method === "GET") {
      const snapId = url.searchParams.get("snap");
      if (snapId) {
        const rec = BEER_SNAP_ID.test(snapId) ? await this.storage.get("snap:" + snapId) : null;
        if (!rec || Date.now() - rec.at > BEER_SNAP_MS) return json({ error: "That snap is gone." }, 404);
        return new Response(rec.bytes, { headers: { "content-type": rec.type, "cache-control": "public, max-age=3600", ...SITE_HEADERS } });
      }
      const photo = url.searchParams.get("photo");
      if (photo) {
        // A deleted pour's photo stays stored for recovery, and is served only while a board has the pour.
        let poured = false;
        if (BEER_POUR_ID.test(photo)) for (const y of m.years) poured = poured || (await this.board(y)).pours.some(p => p.id === photo);
        const rec = poured ? await this.storage.get("photo:" + photo) : null;
        if (!rec) return json({ error: "There is no photo for that pour." }, 404);
        // The address carries the photo's time, so a replaced photo is a new address.
        return new Response(rec.bytes, { headers: { "content-type": rec.type, "cache-control": "public, max-age=31536000, immutable", ...SITE_HEADERS } });
      }
      const view = url.searchParams.get("view");
      // The journal names who did what, the stash included, so only the admin reads it.
      if (view === "journal") {
        if (!(await beerIsAdmin(this.env, request.headers.get("x-beer-admin"), Date.now()))) return json({ error: "Only the admin can read the journal." }, 403);
        // Each line carries its number, and before=<number> reads the lines older than that one.
        const before = url.searchParams.get("before") || "";
        const older = BEER_LOG_BEFORE.test(before) ? { end: "log:" + before.padStart(10, "0") } : {};
        const recent = await this.storage.list({ prefix: "log:", reverse: true, limit: BEER_LOG_SEND, ...older });
        return json({ ok: true, entries: [...recent].map(([k, e]) => ({ seq: Number(k.slice(4)), ...e })) });
      }
      // Dates and counts only, nothing from the board: when the last copy went out, and how long the journal is.
      // The spare photos are left out, since their names are the pours' ids.
      if (view === "backups") {
        const prefix = "goldens-guzzlers:" + ((await this.storage.get("which")) || "live") + ":";
        const keys = this.env && this.env.VOTES ? (await this.env.VOTES.list({ prefix })).keys.map(k => k.name.slice(prefix.length)).filter(k => k === "latest" || k.startsWith("day:")) : [];
        return json({ ok: true, snapshotAt: (await this.storage.get("snapAt")) || null, keys, journal: (await this.storage.get("logseq")) || 0 });
      }
      if (view === "library") {
        const boards = {};
        for (const y of m.years) boards[y] = await this.board(y);
        return json({ ok: true, year: m.year, years: m.years, libRev: m.libRev, boards, ...(await this.lib()) });
      }
      const y = Number(url.searchParams.get("year") || m.year);
      if (!m.years.includes(y)) return json({ error: "There is no board for that year." }, 404);
      return json({ ok: true, year: m.year, years: m.years, libRev: m.libRev, board: await this.board(y) });
    }
    // Snap the can: read the label and send back the beer's name, brewery and style. Nothing is stored.
    if (request.method === "PUT" && url.searchParams.get("read") === "label") {
      const type = request.headers.get("content-type") || "";
      const bytes = new Uint8Array(await request.arrayBuffer());
      const now = Date.now();
      if (!BEER_PHOTO_TYPES.has(type) || !bytes.length || bytes.length > BEER_PHOTO_MAX || !beerPhotoBytes(type, bytes)) return json({ error: "That photo could not be read." }, 400);
      const ip = request.headers.get("x-client-ip");
      if (ip) {
        const step = rateStep(await this.storage.get("a:" + ip), now, BEER_LABEL_READS, IP_WINDOW_MS);
        if (!step.allowed) return json({ error: "Too many labels read from this address. Type this one in." }, 429);
        if (await this.dayShare("read", ip, "", now, BEER_LABEL_SHARE)) return json({ error: "Too many labels read from this address today. Type this one in." }, 429);
        await this.storage.put("a:" + ip, step.rec);
        const old = await this.storage.list({ prefix: "a:" });
        for (const [k, rec] of old) if (now - rec.start >= IP_WINDOW_MS) await this.storage.delete(k);
      }
      // The snap is kept first, so a picture search still works when the reader cannot help.
      const tail = [...crypto.getRandomValues(new Uint8Array(4))].map(b => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
      const snap = String(now) + tail;
      await this.storage.put("snap:" + snap, { type, bytes, at: now });
      await this.trim("snap:", BEER_SNAP_KEEP);
      if (!this.env || !this.env.AI) return json({ error: "Reading labels is not set up here.", snap }, 503);
      const day = "reads:" + new Date(now).toISOString().slice(0, 10);
      const count = (await this.storage.get(day)) || 0;
      if (count >= BEER_LABEL_DAY) return json({ error: "The label reader is done for today. Type this one in.", snap }, 429);
      await this.storage.put(day, count + 1);
      try {
        return json({ ok: true, snap, ...(await beerReadLabel(this.env, bytes, type)) });
      } catch (e) {
        console.error("beer board: the label reader failed:", (e && e.message) || String(e));
        return json({ error: "The label could not be read. Type it in.", snap }, 502);
      }
    }

    // A photo of the can: kept with the pour, copied to the key-value store from the live board, and
    // every phone told.
    if (request.method === "PUT") {
      const pid = url.searchParams.get("photo") || "";
      const type = request.headers.get("content-type") || "";
      const bytes = new Uint8Array(await request.arrayBuffer());
      const now = Date.now();
      if (!BEER_POUR_ID.test(pid) || !BEER_PHOTO_TYPES.has(type) || !bytes.length || bytes.length > BEER_PHOTO_MAX) {
        return json({ error: "That photo could not be read." }, 400);
      }
      const ip = request.headers.get("x-client-ip");
      if (ip) {
        const step = rateStep(await this.storage.get("p:" + ip), now, BEER_PHOTO_WRITES, IP_WINDOW_MS);
        if (!step.allowed) return json({ error: "Too many photos from this address. Try again later." }, 429);
        await this.storage.put("p:" + ip, step.rec);
        const old = await this.storage.list({ prefix: "p:" });
        for (const [k, rec] of old) if (now - rec.start >= IP_WINDOW_MS) await this.storage.delete(k);
      }
      const board = await this.board(m.year);
      const out = beerApply(board, { op: "photo", pid }, now);
      if (out.error) return json({ error: out.error, ...(await this.state(m, board)) }, 400);
      await this.keepOldPhoto(pid);
      await this.storage.put("photo:" + pid, { type, bytes, at: now });
      await this.storage.put("board:" + m.year, out.board);
      // Anyone may wipe the test board, so its photos leave no copy behind outside it. On the live board the
      // copy is noted as owed first, so one that is not written now is written by a later scheduled copy.
      if (request.headers.get("x-beer-board") !== "test" && this.env && this.env.VOTES) {
        await this.storage.put("owed:" + pid, now);
        await this.copyPhoto(pid, { type, bytes, at: now });
      }
      const by = beerWho(url.searchParams.get("by"));
      await this.after(by ? { op: "photo", pid, by } : { op: "photo", pid }, now, m, out.board);
      return json({ ...(await this.state(m, out.board)), changed: true });
    }

    const op = await request.json();
    const now = Date.now();
    if (op.op === "photo") return json({ error: "A photo goes up as the image itself." }, 400);
    // Which board this object is, so its snapshots go under the right name.
    const which = request.headers.get("x-beer-board");
    if (which && which !== this.which) {
      this.which = which;
      await this.storage.put("which", which);
    }
    const ip = request.headers.get("x-client-ip");
    if (ip) {
      const step = rateStep(await this.storage.get("r:" + ip), now, BEER_WRITES, IP_WINDOW_MS);
      if (!step.allowed) {
        return new Response(JSON.stringify({ error: "Too many changes from this address. Try again later." }), {
          status: 429, headers: { ...HEADERS, "retry-after": String(step.retryAfter) },
        });
      }
      await this.storage.put("r:" + ip, step.rec);
      const old = await this.storage.list({ prefix: "r:" });
      for (const [k, rec] of old) if (now - rec.start >= IP_WINDOW_MS) await this.storage.delete(k);
    }
    // The admin signs in with the password and gets back a key; the password itself is never stored.
    if (op.op === "admin-login") {
      if (!this.env || !this.env.BEER_ADMIN_HASH) return json({ error: "The admin password is not set up yet." }, 503);
      // The try is counted before the password is checked, so guesses sent together cannot all read
      // the count from before any of them. A right password gives its own try back.
      const mineKey = "fail:" + (ip || "unknown");
      const mine = rateStep(await this.storage.get(mineKey), now, BEER_ADMIN_FAILS, BEER_ADMIN_LOCK_MS);
      const all = rateStep(await this.storage.get("adminFails"), now, BEER_ADMIN_FAILS_ALL, BEER_ADMIN_LOCK_MS);
      if (!mine.allowed || !all.allowed) return json({ error: "Too many wrong passwords. Try again in fifteen minutes." }, 429);
      await this.storage.put(mineKey, mine.rec);
      await this.storage.put("adminFails", all.rec);
      const old = await this.storage.list({ prefix: "fail:" });
      for (const [k, rec] of old) if (now - rec.start >= BEER_ADMIN_LOCK_MS) await this.storage.delete(k);
      if (!(await beerAdminPassword(this.env, op.password))) return json({ error: "That is not the admin password." }, 403);
      await this.storage.delete(mineKey);
      const after = await this.storage.get("adminFails");
      if (after && after.start === all.rec.start) await this.storage.put("adminFails", { ...after, n: Math.max(0, after.n - 1) });
      return json({ ok: true, admin: await beerAdminKey(this.env, now) });
    }
    delete op.password;
    // Who sent it, from the name picked when the page opened. It goes in the journal and nowhere else.
    if (op.by !== undefined) {
      const by = beerWho(op.by);
      if (by) op.by = by; else delete op.by;
    }

    const seen = (await this.storage.get("seen")) || [];
    if (op.opId && seen.includes(op.opId)) return json({ ...(await this.state(m)), changed: false, repeat: true });

    // The admin's device keeps score for the table: with its key, a vote or a guess can be anyone's.
    delete op.keeper;
    if ((op.op === "vote" || op.op === "guess") && op.by && op.name !== op.by && (await beerIsAdmin(this.env, op.admin, now))) op.keeper = true;

    // A delete, a ban, a new year or a copy on demand needs the admin's key, and a delete needs the word DELETE as well.
    if (BEER_ADMIN_OPS.has(op.op)) {
      if (!(await beerIsAdmin(this.env, op.admin, now))) return json({ error: "Only the admin can do that.", ...(await this.state(m)) }, 403);
      if (BEER_DELETE_OPS.has(op.op) && op.confirm !== "DELETE") return json({ error: "A delete takes the word DELETE.", ...(await this.state(m)) }, 400);
    }
    // On a final night only the admin's own device can still fix a pour.
    const fixByAdmin = op.op === "edit" && !!op.admin && (await beerIsAdmin(this.env, op.admin, now));
    // A pull from the admin's own device is not held to its address's share of the day or its total.
    const pourByAdmin = op.op === "pour" && !!op.admin && (await beerIsAdmin(this.env, op.admin, now));
    delete op.admin;
    const remember = async () => {
      if (!op.opId) return;
      // Read again here: another change may have landed while a copy was being written.
      const latest = (await this.storage.get("seen")) || [];
      await this.storage.put("seen", [...latest, op.opId].slice(-BEER_SEEN_KEEP));
    };

    // Only the test board can be wiped whole, so a trial run leaves nothing behind there.
    if (op.op === "wipe") {
      if (request.headers.get("x-beer-board") !== "test" || op.confirm !== "wipe the test board") {
        return json({ error: "Only the test board can be wiped.", ...(await this.state(m)) }, 400);
      }
      // Anyone may wipe the test board, so the counts that hold a stranger back outlast the wipe:
      // wrong passwords, changes, photos and label reads by address, each address's shares of the day and
      // its totals, and the day's reads and copies.
      const counts = [];
      for (const prefix of ["adminFails", "fail:", "r:", "a:", "p:", "day:", "total:", "reads:", "copies"]) counts.push(...(await this.storage.list({ prefix })));
      await this.storage.deleteAll();
      for (const [k, rec] of counts) await this.storage.put(k, rec);
      const fresh = await this.meta();
      await this.storage.put("which", "test");
      await this.broadcast(fresh);
      return json({ ...(await this.state(fresh)), changed: true });
    }

    // A snapshot on demand, to make sure the copy outside this object is current.
    if (op.op === "snapshot") {
      const at = await this.writeSnapshot(true);
      await remember();
      return json({ ...(await this.state(m)), changed: false, snapshotAt: at });
    }

    // A new year opens a fresh board and leaves every earlier year exactly as it was.
    if (op.op === "newyear") {
      const y = Number(op.year);
      if (op.confirm !== "new year" || !Number.isInteger(y) || y <= m.year || y > m.year + 5) {
        return json({ error: "A new year comes after " + m.year + ".", ...(await this.state(m)) }, 400);
      }
      const prev = await this.board(m.year);
      // The next year starts only from a night called final, so a slipped tap cannot end one early.
      if (!prev.final) return json({ error: "Finalize " + m.year + " before starting " + y + ".", ...(await this.state(m)) }, 400);
      const next = { ...beerFresh(), year: y, nextPuller: prev.nextPuller || BEER_ROSTER[0] };
      await this.storage.put("board:" + y, next);
      m.year = y;
      m.years = [...m.years, y];
      m.libRev++;
      await this.storage.put("meta", m);
      await this.after(op, now, m, next);
      await remember();
      return json({ ...(await this.state(m, next)), changed: true });
    }

    if (BEER_LIB_OPS.has(op.op)) {
      const before = await this.lib();
      const out = beerLibApply(before, op, now);
      if (out.error) return json({ error: out.error, ...(await this.state(m)) }, 400);
      // A new stash entry or a new star counts against the address's share of the day and its total, before
      // anything is stored. The refusal is a 400, since the page holds a 429 and every later change behind it.
      const key = beerKey(beerText(op.name, 80), beerText(op.brewery, 80));
      const newStar = op.op === "bringback" && op.on === true && !((before.marks && before.marks.bringBack) || {})[key];
      const overStash = out.changed && op.op === "stash-add" ? await this.dayShare("stash", ip, digest, now, BEER_NEW_STASH) : "";
      if (overStash) {
        return json({ error: "Too many beers stashed from this address" + overStash + ".", ...(await this.state(m)) }, 400);
      }
      const overStars = out.changed && newStar ? await this.dayShare("star", ip, digest, now, BEER_NEW_STARS) : "";
      if (overStars) {
        return json({ error: "Too many beers marked to bring back from this address" + overStars + ".", ...(await this.state(m)) }, 400);
      }
      // A star or a ban set by hand stands, so no later edit undoes it.
      if (op.op === "ban" || op.op === "bringback") {
        await this.keepMoves(beerMovesHeld(await this.moves(), before.marks, out.lib.marks, key));
      }
      if (out.changed) {
        // A beer taken out of the stash is kept, so a slipped tap loses nothing.
        const gone = op.op === "stash-remove" ? before.stash.find(s => s.id === op.sid) : null;
        if (gone) {
          let seq = (await this.storage.get("seq")) || 0;
          await this.storage.put("removedStash:" + String(++seq).padStart(8, "0"), { at: now, entry: gone });
          await this.storage.put("seq", seq);
          await this.trim("removedStash:", BEER_REMOVED_STASH_KEEP);
        }
        await this.storage.put("marks", out.lib.marks);
        await this.storage.put("stash", out.lib.stash);
        m.libRev++;
        await this.storage.put("meta", m);
        await this.after(op, now, m);
      }
      await remember();
      return json({ ...(await this.state(m)), changed: out.changed });
    }

    // Every other change is to this year's board. A change made for an earlier year, by a phone
    // that has not seen the new year start, is turned away rather than landing on the wrong night.
    if (op.y !== undefined && op.y !== m.year) {
      return json({ error: "The board has moved on to " + m.year + ", so that change was not saved.", ...(await this.state(m)) }, 409);
    }
    const board = await this.board(m.year);
    if (board.final && op.op === "edit" && !fixByAdmin) return json({ error: "This night is final. Only the admin can fix it now.", ...(await this.state(m, board)) }, 409);
    const out = beerApply(board, op, now);
    if (out.error) return json({ error: out.error, ...(await this.state(m, board)) }, 400);
    // A photo under a new pour's id belongs to a pour of an earlier year or one the admin removed. Putting the
    // new pour back would delete it, so that id is not used again.
    if (op.op === "pour" && out.changed && (await this.storage.get("photo:" + op.pid))) {
      return json({ error: "That pour was already used. Pull again.", ...(await this.state(m, board)) }, 400);
    }
    // A new pour counts against the address's share of the day and its total, before anything is stored. The
    // refusal is a 400, since the page holds a 429 and every later change behind it.
    if (op.op === "pour" && out.changed) {
      const overPours = pourByAdmin ? "" : await this.dayShare("pour", ip, digest, now, BEER_NEW_POURS);
      if (overPours) {
        return json({ error: "Too many beers pulled from this address" + overPours + ". The admin can still pull one.", ...(await this.state(m, board)) }, 400);
      }
      if (ip && !pourByAdmin) await this.storage.put("pouredBy", { pid: op.pid, ip, digest });
      else await this.storage.delete("pouredBy");
    }
    if (out.changed) {
      let seq = (await this.storage.get("seq")) || 0;
      if (out.archive) {
        await this.storage.put("archive:" + String(++seq).padStart(8, "0"), { at: now, board: out.archive });
        await this.trim("archive:", BEER_ARCHIVE_KEEP);
      }
      if (out.removed) {
        await this.storage.put("removed:" + String(++seq).padStart(8, "0"), { at: now, pour: out.removed });
        await this.trim("removed:", BEER_REMOVED_KEEP);
      }
      if (out.archive || out.removed) await this.storage.put("seq", seq);
      await this.storage.put("board:" + m.year, out.board);
      if (op.op === "unpour") await this.pourBack(op.pid);
      await this.forgetPuller(out.board);
      if (op.op === "unpour" && board.pours.some(p => p.id === op.pid && p.photo)) await this.dropPhotos(op.pid, which, now);
      // The stash, the bring-back marks and the bans follow what a pour turned out to be.
      if (op.op === "reveal" || op.op === "edit" || op.op === "remove" || op.op === "clear") {
        const others = [];
        for (const y of m.years) if (y !== m.year) others.push(await this.board(y));
        const next = beerLibFollow({ ...(await this.lib()), moves: await this.moves() }, board, out.board, op, m.year, others, fixByAdmin);
        // A pour that left the board takes its record with it.
        await this.keepMoves(Object.fromEntries(Object.entries(next.lib.moves || {}).filter(([pid]) => out.board.pours.some(p => p.id === pid))));
        if (next.changed) {
          await this.storage.put("marks", next.lib.marks);
          await this.storage.put("stash", next.lib.stash);
          m.libRev++;
          await this.storage.put("meta", m);
        }
      }
      await this.after(op, now, m, out.board);
      // A night called final is copied out at once, not on the next scheduled snapshot. The board is already
      // saved, so a copy that fails is left to the scheduled one and the phone still hears that it landed.
      if (op.op === "final" && op.on) {
        try {
          await this.writeSnapshot(true);
        } catch (e) {
          console.error("beer board: the copy of the final night was not written:", (e && e.message) || String(e));
        }
      }
    }
    await remember();
    return json({ ...(await this.state(m, out.board)), changed: out.changed });
  }
}

function beer(env, which) {
  return env.BEER.get(env.BEER.idFromName(which === "test" ? "goldens-guzzlers-test" : "goldens-guzzlers"));
}

// The beer board route: GET reads the board, POST sends one change, {op, opId, ...}. The checks
// here are shape only; beerApply applies the rules. ?board=test reads and writes the test board.
async function beerRoute(request, env) {
  const url = new URL(request.url);
  const which = url.searchParams.get("board") === "test" ? "test" : "live";
  const inner = "https://beerboard" + BEER_ROUTE;
  if (url.pathname === BEER_LIVE_ROUTE) {
    if (request.headers.get("Upgrade") !== "websocket") return json({ error: "This address takes a live connection." }, 426);
    return beer(env, which).fetch(request);
  }
  if (request.method === "GET") {
    const q = new URLSearchParams();
    const view = url.searchParams.get("view");
    if (view === "library" || view === "journal" || view === "backups") q.set("view", view);
    if (view === "journal" && BEER_LOG_BEFORE.test(url.searchParams.get("before") || "")) q.set("before", url.searchParams.get("before"));
    if (/^\d{4}$/.test(url.searchParams.get("year") || "")) q.set("year", url.searchParams.get("year"));
    if (BEER_POUR_ID.test(url.searchParams.get("photo") || "")) q.set("photo", url.searchParams.get("photo"));
    if (BEER_SNAP_ID.test(url.searchParams.get("snap") || "")) q.set("snap", url.searchParams.get("snap"));
    const qs = q.toString();
    return beer(env, which).fetch(new Request(inner + (qs ? "?" + qs : ""), { headers: { "x-beer-admin": request.headers.get("x-beer-admin") || "" } }));
  }
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  // Snap the can: the photo goes to the board's object, which counts the reads and asks the label reader.
  if (url.searchParams.get("read") === "label") {
    const type = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!BEER_PHOTO_TYPES.has(type)) return json({ error: "Send the photo as an image." }, 415);
    if (Number(request.headers.get("content-length") || 0) > BEER_PHOTO_MAX) return json({ error: "That photo is too large." }, 413);
    const bytes = await request.arrayBuffer();
    if (!bytes.byteLength) return json({ error: "That photo is empty." }, 400);
    if (bytes.byteLength > BEER_PHOTO_MAX) return json({ error: "That photo is too large." }, 413);
    return beer(env, which).fetch(new Request(inner + "?read=label", {
      method: "PUT",
      headers: { "content-type": type, "x-client-ip": callerOf(request.headers.get("cf-connecting-ip")), "x-beer-board": which },
      body: bytes,
    }));
  }
  // A photo of the can goes up as the image itself, never inside a change.
  if (url.searchParams.has("photo")) {
    const pid = url.searchParams.get("photo") || "";
    const type = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!BEER_POUR_ID.test(pid)) return json({ error: "That pour could not be read." }, 400);
    if (!BEER_PHOTO_TYPES.has(type)) return json({ error: "Send the photo as an image." }, 415);
    if (Number(request.headers.get("content-length") || 0) > BEER_PHOTO_MAX) return json({ error: "That photo is too large." }, 413);
    const bytes = await request.arrayBuffer();
    if (!bytes.byteLength) return json({ error: "That photo is empty." }, 400);
    if (bytes.byteLength > BEER_PHOTO_MAX) return json({ error: "That photo is too large." }, 413);
    const q = new URLSearchParams({ photo: pid });
    const by = beerWho(url.searchParams.get("by"));
    if (by) q.set("by", by);
    return beer(env, which).fetch(new Request(inner + "?" + q, {
      method: "PUT",
      headers: { "content-type": type, "x-client-ip": callerOf(request.headers.get("cf-connecting-ip")), "x-beer-board": which },
      body: bytes,
    }));
  }
  if (!(request.headers.get("content-type") || "").includes("application/json")) {
    return json({ error: "Send the change as JSON." }, 415);
  }
  if (Number(request.headers.get("content-length") || 0) > 4096) {
    return json({ error: "That request is too large." }, 413);
  }
  const body = await readSmallJson(request, 4096, "That change could not be read.");
  if (body instanceof Response) return body;
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.op !== "string") {
    return json({ error: "That change could not be read." }, 400);
  }
  if (JSON.stringify(body).length > 4096) return json({ error: "That request is too large." }, 413);
  if (body.opId !== undefined && !(typeof body.opId === "string" && BEER_OP_ID.test(body.opId))) {
    return json({ error: "That change could not be read." }, 400);
  }
  // The admin's key opens both boards, so every try at the password is counted in one place, on the
  // live board. Counted apart, the test board would give the same guesses a second allowance.
  const to = body.op === "admin-login" ? "live" : which;
  return beer(env, to).fetch(new Request(inner, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-client-ip": callerOf(request.headers.get("cf-connecting-ip")),
      "x-beer-board": to,
    },
    body: JSON.stringify(body),
  }));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === VERSION_ROUTE && request.method === "GET") {
      return json({ worker: "family-votes", build: env.BUILD_HASH || "dev" });
    }
    if (url.pathname === HOUSE_ROUTE) return houseRoute(request, env);
    if (url.pathname === PLAN_ROUTE) return planRoute(request, env);
    if (url.pathname === BEER_ROUTE || url.pathname === BEER_LIVE_ROUTE) return beerRoute(request, env);
    if (url.pathname !== ROUTE) return json({ error: "Not found." }, 404);

    if (request.method === "GET") {
      const device = cleanDevice(url.searchParams.get("device"));
      const q = device ? "?device=" + device : "";
      return box(env).fetch(new Request("https://votebox" + ROUTE + q));
    }

    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    if (!(request.headers.get("content-type") || "").includes("application/json")) {
      return json({ error: "Send the vote as JSON." }, 415);
    }
    if (Number(request.headers.get("content-length") || 0) > 2048) {
      return json({ error: "That request is too large." }, 413);
    }

    const body = await readSmallJson(request, 2048, "That vote could not be read.");
    if (body instanceof Response) return body;

    const device = cleanDevice(body && body.device);
    if (!device) return json({ error: "This browser could not be identified. Reload the page and try again." }, 400);
    if (!OPTIONS.has(body.option)) return json({ error: "That listing is not on the ballot." }, 400);
    if (![1, -1, 0].includes(body.value)) return json({ error: "A vote is up, down or cleared." }, 400);

    return box(env).fetch(new Request("https://votebox" + ROUTE, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-client-ip": callerOf(request.headers.get("cf-connecting-ip")),
      },
      body: JSON.stringify({ device, option: body.option, value: body.value }),
    }));
  },
};
