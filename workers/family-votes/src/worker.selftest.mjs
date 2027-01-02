// Offline self-test for the family vote Worker and its VoteBox, against stand-in stores.
//     node workers/family-votes/src/worker.selftest.mjs
import { pbkdf2Sync } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import familyVotes, { VoteBox, HouseMarks, PlanState, PLAN_ROUTE, PLAN_WRITES, PLAN_MAX_JOBS, PLAN_NEW_JOBS, callerOf, cleanDevice, cleanName, rateStep, ROUTE, KV_PREFIX, IP_NEW_DEVICES, IP_WINDOW_MS, HOUSE_ROUTE, HOUSE_WRITES, HOUSE_MAX_SLUGS, BeerBoard, BEER_ROUTE, BEER_LIVE_ROUTE, BEER_WRITES, BEER_MAX_POURS, BEER_ADMIN_FAILS, BEER_ADMIN_FAILS_ALL, BEER_LABEL_READS, BEER_COPY_WRITES, BEER_PHOTO_MAX, beerText, beerKey, beerAdminKey, beerIsAdmin, beerAdminPassword } from "./worker.js";
import { knownName, beerApply, beerFresh, PLAN_LOG_KEEP, PLAN_LOG_SEND, BEER_LIVE_MAX, BEER_LIVE_PER_ADDRESS, BEER_PHOTO_WAS_KEEP, BEER_SNAPSHOT_RETRY_MS } from "./worker.js";
import { PLAN_PAGE, PLAN_COPY, PLAN_COPY_RETRY_MS, PLAN_NEW_JOBS_MS, PLAN_NEW_JOBS_ALL, PLAN_NEW_JOBS_ALL_MS, BEER_MARKS_MAX, BEER_STASH_MAX, BEER_NEW_STASH, BEER_NEW_STARS, BEER_NEW_POURS, BEER_LABEL_SHARE, BEER_LABEL_DAY, BEER_SHARE_MS, BEER_LOG_KEEP, BEER_LOG_YOUNG_MS, BEER_LOG_MAX, BEER_LOG_SEND, BEER_SPARE_MS, BEER_TOTALS, BEER_TOTAL_MS, beerLibApply } from "./worker.js";

// Every request below goes through here, so every answer the test provokes is held to both headers:
// the noindex one, the second guard behind the robots.txt line that keeps an obedient crawler off these
// routes, and the one that holds a browser to https.
const marked = r => r.headers.get("x-robots-tag") === "noindex, nofollow"
  && r.headers.get("strict-transport-security") === "max-age=63072000; includeSubDomains";
const unmarked = new Set();
const worker = {
  async fetch(request, env) {
    const r = await familyVotes.fetch(request, env);
    if (!marked(r)) unmarked.add(request.method + " " + new URL(request.url).pathname + " " + r.status + " " + r.headers.get("content-type"));
    return r;
  },
};

// The Worker reads the served plan page for a job it holds no record of. No request leaves this test: the
// read fails unless a check below puts a page in its place, and the line each failed read logs is counted.
globalThis.fetch = async () => { throw new Error("no network in this test"); };
let pageLines = 0;
const logged = console.error;
console.error = (...a) => { if (String(a[0]).startsWith("house plan: the plan page")) pageLines++; else logged(...a); };

// A stand-in admin password, hashed the way the real secret is, with fewer rounds to keep the test quick.
const TEST_ADMIN_PASSWORD = "selftest admin password";
const TEST_ADMIN_SALT = Buffer.from("00112233445566778899aabbccddeeff", "hex");
const TEST_ADMIN_HASH = "pbkdf2-sha256$2000$" + TEST_ADMIN_SALT.toString("hex") + "$" + pbkdf2Sync(TEST_ADMIN_PASSWORD, TEST_ADMIN_SALT, 2000, 32, "sha256").toString("hex");

class FakeKV {
  constructor() { this.m = new Map(); }
  writes = 0;
  async put(k, v, o) { this.writes++; this.m.set(k, { value: v, metadata: o && o.metadata }); }
  async delete(k) { this.m.delete(k); }
  async get(k) { const e = this.m.get(k); return e && e.value !== undefined ? e.value : null; }
  async list({ prefix = "" } = {}) {
    const keys = [...this.m.entries()].filter(([k]) => k.startsWith(prefix)).map(([name, e]) => ({ name, metadata: e.metadata }));
    return { keys, list_complete: true };
  }
}

// Durable Object storage stand-in. The real object holds other requests back only while it waits on its
// own storage, and takes the next one while it waits on anything else, such as the key-value store. The
// queues below are stricter: they run one request at a time, so a check on overlap calls the object itself.
class FakeStorage {
  constructor() { this.m = new Map(); }
  async get(k) { return this.m.has(k) ? structuredClone(this.m.get(k)) : undefined; }
  async put(k, v) { this.m.set(k, structuredClone(v)); }
  async delete(k) { this.m.delete(k); }
  async deleteAll() { this.m.clear(); }
  async getAlarm() { return this.alarmAt || null; }
  async setAlarm(t) { this.alarmAt = t; }
  async deleteAlarm() { this.alarmAt = null; }
  async list({ prefix = "", reverse = false, limit, end } = {}) {
    let rows = [...this.m.entries()].filter(([k]) => k.startsWith(prefix) && (end === undefined || k < end)).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    if (reverse) rows.reverse();
    if (limit) rows = rows.slice(0, limit);
    return new Map(rows.map(([k, v]) => [k, structuredClone(v)]));
  }
}

function makeEnv(kv) {
  const env = { VOTES: kv, BEER_ADMIN_HASH: TEST_ADMIN_HASH };
  // A stand-in for the label reader: it answers as the vision model does, or fails when told to.
  env.AI = {
    calls: [],
    async run(model, input) {
      this.calls.push({ model, input });
      if (this.fail) throw new Error("the reader is down");
      return this.reply || { response: { printed: { name: "Hop Goblin", brewery: "", style: "Hazy IPA" }, known: { name: "Hop Goblin", brewery: "Bramblewood Brewing", style: "Hazy IPA" } }, usage: { prompt_tokens: 1500, completion_tokens: 30 } };
    },
  };
  const box = new VoteBox({ storage: new FakeStorage() }, env);
  let queue = Promise.resolve();
  env.BOX = {
    idFromName: () => "one",
    get: () => ({ fetch: req => (queue = queue.then(() => box.fetch(req))) }),
  };
  env._box = box;
  const houseBox = new HouseMarks({ storage: new FakeStorage() });
  env._house = houseBox;
  let hqueue = Promise.resolve();
  env.HOUSE = {
    idFromName: () => "house",
    get: () => ({ fetch: req => (hqueue = hqueue.then(() => houseBox.fetch(req))) }),
  };
  const planBox = new PlanState({ storage: new FakeStorage() }, env);
  env._planBox = planBox;
  let pqueue = Promise.resolve();
  env.PLAN = {
    idFromName: () => "plan",
    get: () => ({ fetch: req => (pqueue = pqueue.then(() => planBox.fetch(req))) }),
  };
  // The beer board has two objects, the real board and the test board, each one at a time.
  env._beer = new Map();
  env.BEER = {
    idFromName: name => name,
    get: name => {
      if (!env._beer.has(name)) {
        const made = { storage: new FakeStorage(), queue: Promise.resolve(), sockets: [] };
        // Built once, so what it keeps in memory lasts between requests as it does live.
        made.obj = new BeerBoard({ storage: made.storage, getWebSockets: () => made.sockets }, env);
        env._beer.set(name, made);
      }
      const slot = env._beer.get(name);
      // A request that throws fails on its own, and the next one still runs.
      return { fetch: req => { const answer = slot.queue.then(() => slot.obj.fetch(req)); slot.queue = answer.catch(() => {}); return answer; } };
    },
  };
  return env;
}

let failed = 0;
function check(label, ok) { if (!ok) { failed++; console.error("FAIL " + label); } else console.log("ok   " + label); }

// The sample houses are made up, and every name shaped like a house's own folder says so.
{
  const here = dirname(fileURLToPath(import.meta.url));
  const shaped = ["worker.js", "worker.selftest.mjs"].flatMap(f => readFileSync(join(here, f), "utf8").match(/\b\d+(?:-[a-z]+)+-(?:ct|dr|ln|rd|st|ave|way|cir|pl|blvd|trl|ter|pkwy)\b/g) || []);
  check("every house name in the Worker and in this test is a made-up sample", shaped.length > 8 && shaped.every(s => s.includes("-sample-")));
}

const A = "deviceAAAAAAAAAAAAAAAA", B = "deviceBBBBBBBBBBBBBBBB", C = "deviceCCCCCCCCCCCCCCCC";
const kv = new FakeKV();
kv.m.set(KV_PREFIX + C, { metadata: { v: { "historic-house": 1, "bogus": 1 } } });
const env = makeEnv(kv);
const base = "https://yesandeverything.com" + ROUTE;
const post = body => worker.fetch(new Request(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env);
const get = q => worker.fetch(new Request(base + (q || "")), env).then(r => r.json());

check("device id accepted", cleanDevice(A) === A);
check("short id refused", cleanDevice("abc") === null);

let j = await get();
check("votes from the old store carried over", j.tallies["historic-house"].up === 1 && !("bogus" in j.tallies));

let r = await post({ device: A, option: "npb-pair", value: 1 });
j = await r.json();
check("vote saved", r.status === 200 && j.mine["npb-pair"] === 1 && j.tallies["npb-pair"].up === 1);

// Five quick taps from one phone, fired without waiting: every one must land.
const opts = ["casa-solara", "three-homes", "flamingo", "triplex", "jupiter-6br"];
await Promise.all(opts.map(o => post({ device: A, option: o, value: -1 })));
j = await get("?device=" + A);
check("five quick votes from one device all saved", opts.every(o => j.mine[o] === -1) && j.mine["npb-pair"] === 1);

// Twenty phones voting at once.
const many = Array.from({ length: 20 }, (_, i) => "phone" + String(i).padStart(12, "0"));
await Promise.all(many.map(d => post({ device: d, option: "pool-game-room", value: 1 })));
j = await get();
check("twenty devices at once all counted", j.tallies["pool-game-room"].up === 20);

r = await post({ device: A, option: "npb-pair", value: -1 });
j = await r.json();
check("a device changes its vote", j.tallies["npb-pair"].up === 0 && j.tallies["npb-pair"].down === 1);

r = await post({ device: C, option: "historic-house", value: 0 });
j = await r.json();
check("clearing a carried-over vote sticks", j.tallies["historic-house"].up === 0);
j = await get();
check("the old store does not bring it back", j.tallies["historic-house"].up === 0);

r = await post({ device: B, option: "not-a-listing", value: 1 });
check("unknown listing refused", r.status === 400);
r = await post({ option: "npb-pair", value: 1 });
check("missing device refused", r.status === 400);
r = await worker.fetch(new Request(base, { method: "POST", body: "x=1" }), env);
check("form post refused", r.status === 415);
j = await get("?device=" + A);
check("no device ids in the answer", !JSON.stringify(j).includes(A));
r = await worker.fetch(new Request("https://yesandeverything.com/thanksgiving-2026/api/other"), env);
check("other paths 404", r.status === 404);

// Rate limit: one address cannot create more than IP_NEW_DEVICES new device ids per window.
const postFrom = (ip, body) => worker.fetch(new Request(base, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body) }), env);
let codes = [];
for (let i = 0; i < IP_NEW_DEVICES + 3; i++) codes.push((await postFrom("203.0.113.9", { device: "flood" + String(i).padStart(12, "0"), option: "triplex", value: 1 })).status);
check("one address is cut off after the cap", codes.slice(0, IP_NEW_DEVICES).every(c => c === 200) && codes.slice(IP_NEW_DEVICES).every(c => c === 429));
// One connection on the longer kind of address owns a block of them, so the block is one caller.
const blockCodes = [];
for (let i = 1; i <= IP_NEW_DEVICES + 1; i++) blockCodes.push((await postFrom("2001:db8:1:2::" + i.toString(16), { device: "block" + String(i).padStart(12, "0"), option: "triplex", value: 1 })).status);
check("thirteen new devices from thirteen addresses in one block meet the cap at the thirteenth", blockCodes.slice(0, IP_NEW_DEVICES).every(c => c === 200) && blockCodes[IP_NEW_DEVICES] === 429);
check("a neighbouring block is another caller", (await postFrom("2001:db8:1:3::1", { device: "neighbour0000001", option: "triplex", value: 1 })).status === 200);
check("a short address counts as itself, in either form, and a missing one stays empty", callerOf("203.0.113.9") === "203.0.113.9" && callerOf("::ffff:203.0.113.9") === "203.0.113.9" && callerOf(null) === "" && callerOf("") === "");
r = await postFrom("203.0.113.9", { device: "flood" + "0".padStart(12, "0"), option: "flamingo", value: 1 });
check("a known device from a limited address still votes", r.status === 200);
r = await postFrom("198.51.100.4", { device: "other" + "0".padStart(12, "0"), option: "triplex", value: 1 });
check("another address is unaffected", r.status === 200);
const t0 = 1000;
let st = rateStep(null, t0, 2, 100);
st = rateStep(st.rec, t0 + 1, 2, 100);
check("rateStep blocks at the limit", rateStep(st.rec, t0 + 2, 2, 100).allowed === false);
check("rateStep resets after the window", rateStep(st.rec, t0 + 200, 2, 100).allowed === true);

r = await worker.fetch(new Request("https://yesandeverything.com/thanksgiving-2026/api/version"), { ...env, BUILD_HASH: "abc1234" });
j = await r.json();
check("version route reports the build", r.status === 200 && j.build === "abc1234");

// The house search votes, posted without a name, as a page from before names behaves.
const hbase = "https://yesandeverything.com" + HOUSE_ROUTE;
const hpost = (body, ip) => worker.fetch(new Request(hbase, { method: "POST", headers: { "content-type": "application/json", ...(ip ? { "cf-connecting-ip": ip } : {}) }, body: JSON.stringify(body) }), env);
const hget = () => worker.fetch(new Request(hbase), env).then(r => r.json());

j = await hget();
check("house list starts empty", JSON.stringify(j.marks) === "{}");
r = await hpost({ slug: "1-sample-ct", mark: "view" });
j = await r.json();
check("a view mark saves", r.status === 200 && j.marks["1-sample-ct"] === "view");
j = await hget();
check("a second viewer reads the same mark", j.marks["1-sample-ct"] === "view" && j.at > 0);
r = await hpost({ slug: "1-sample-ct", mark: "no" });
j = await r.json();
check("a no replaces the view, one mark per house", j.marks["1-sample-ct"] === "no" && Object.keys(j.marks).length === 1);
r = await hpost({ slug: "1-sample-ct", mark: "" });
j = await r.json();
check("clearing removes the mark", r.status === 200 && !("1-sample-ct" in j.marks));
const slugs = ["2-sample-dr", "3-sample-ct", "4-sample-dr", "5-sample-ct", "6-sample-dr"];
await Promise.all(slugs.map(s => hpost({ slug: s, mark: "view" })));
j = await hget();
check("five marks from two phones at once all land", slugs.every(s => j.marks[s] === "view"));
r = await hpost({ slug: "../etc", mark: "view" });
check("a slug that is not a house folder is refused", r.status === 400);
r = await hpost({ slug: "2-sample-dr", mark: "maybe" });
check("an unknown mark is refused", r.status === 400);
r = await worker.fetch(new Request(hbase, { method: "POST", body: "slug=x" }), env);
check("a form post to the house route is refused", r.status === 415);
r = await worker.fetch(new Request("https://yesandeverything.com/house-search/api/other"), env);
check("other house paths 404", r.status === 404);
codes = [];
for (let i = 0; i < HOUSE_WRITES + 2; i++) codes.push((await hpost({ slug: "2-sample-dr", mark: i % 2 ? "no" : "view" }, "203.0.113.7")).status);
check("one address is cut off after the write cap", codes.slice(0, HOUSE_WRITES).every(c => c === 200) && codes.slice(HOUSE_WRITES).every(c => c === 429));
r = await hpost({ slug: "2-sample-dr", mark: "view" }, "198.51.100.8");
check("another address still writes", r.status === 200);
for (let i = 0; i < HOUSE_MAX_SLUGS; i++) await hpost({ slug: "fill-" + i, mark: "no" });
r = await hpost({ slug: "one-more-house", mark: "no" });
check("a new house past the cap is refused", r.status === 429);
r = await hpost({ slug: "2-sample-dr", mark: "no" });
j = await r.json();
check("a house already on the list still changes past the cap", r.status === 200 && j.marks["2-sample-dr"] === "no");
j = await get();
check("the house marks never reach the Thanksgiving vote", !("2-sample-dr" in j.tallies));

// The house search votes by name: each person's vote is kept on its own.
{
  const env2 = makeEnv(new FakeKV());
  const vpost = body => worker.fetch(new Request(hbase, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.20" }, body: JSON.stringify(body) }), env2).then(async r => ({ status: r.status, j: await r.json() }));
  const vget = (who = "Kane") => worker.fetch(new Request(hbase, { headers: { "x-viewer-name": encodeURIComponent(who) } }), env2).then(r => r.json());
  // A minute back, since the Worker reads a stamp ahead of its own clock as now.
  const t = Date.now() - 60000;
  let x = await vpost({ slug: "7-sample-dr", mark: "view", name: "Kane", set: t });
  check("a named vote saves under that name", x.status === 200 && x.j.votes["7-sample-dr"]["n:kane"].mark === "view" && x.j.votes["7-sample-dr"]["n:kane"].name === "Kane");
  x = await vpost({ slug: "7-sample-dr", mark: "no", name: "Jane", set: t + 1 });
  check("a no from one person leaves the other's view in place", x.j.votes["7-sample-dr"]["n:kane"].mark === "view" && x.j.votes["7-sample-dr"]["n:jane"].mark === "no" && x.j.marks["7-sample-dr"] === "view");
  x = await vpost({ slug: "7-sample-dr", mark: "", name: "Jane", set: t + 2 });
  check("one person clearing clears only their own vote", x.j.votes["7-sample-dr"]["n:kane"].mark === "view" && !("n:jane" in x.j.votes["7-sample-dr"]));
  x = await vpost({ slug: "7-sample-dr", mark: "", name: "kane ", set: t + 3 });
  check("the same name typed on another phone is the same person", !("7-sample-dr" in x.j.votes));
  await vpost({ slug: "3-sample-ct", mark: "view", name: "Kane", set: t + 10 });
  x = await vpost({ slug: "3-sample-ct", mark: "", name: "Kane", set: t + 5 });
  check("an old tap that waited offline cannot undo a newer one", x.j.stale === true && x.j.votes["3-sample-ct"]["n:kane"].mark === "view");
  await vpost({ slug: "6-sample-dr", mark: "", name: "Kane", set: t + 21 });
  x = await vpost({ slug: "6-sample-dr", mark: "view", name: "Kane", set: t + 20 });
  check("a tick that arrives after its own later clear stays cleared", x.j.stale === true && !("6-sample-dr" in x.j.votes));
  const j2 = await vget();
  check("every change is in the log, newest first", j2.log.length === 5 && j2.log[0].slug === "3-sample-ct" && j2.log[0].to === "view" && j2.log.some(e => e.name === "Jane" && e.to === "no"));
  const anon = await vget("");
  check("an anonymous read of the house marks carries no names and no per-person votes", !("votes" in anon) && anon.marks["3-sample-ct"] === "view" && anon.log.every(e => !("name" in e) && !("why" in e)) && !/Kane|Jane|n:/.test(JSON.stringify(anon)));
  check("a reader not in the house log reads no names", !/Kane|Jane/.test(JSON.stringify(await vget("Stranger"))));
  const keptLog = [...(await env2._house.storage.list({ prefix: "log:" })).values()];
  check("the log carries no address or device id, as sent or as stored", keptLog.length === 5 && !JSON.stringify([j2.log, keptLog]).includes("device") && !JSON.stringify([j2, keptLog]).includes("203.0.113"));
  await vpost({ slug: "4-sample-dr", mark: "no", device: "deviceDDDDDDDDDDDDDDDD", set: t });
  check("a device id sent with a vote is never stored or sent back", !JSON.stringify(await vget()).includes("deviceDDDD"));
  x = await vpost({ slug: "3-sample-ct", mark: "view", name: "<script>" });
  check("a name that is not a name is refused", x.status === 400);
  check("names keep letters, spaces and apostrophes", cleanName("  Mary  Jo O'Neil ") === "Mary Jo O'Neil" && cleanName("x".repeat(41)) === "" && cleanName("Kane1") === "");
}

// The single-mark version's records carry over as unnamed votes, and the first named vote replaces each.
{
  const storage = new FakeStorage();
  await storage.put("m:8-sample-ct", { mark: "view", at: 1790000000000 });
  await storage.put("m:4-sample-dr", { mark: "no", at: 1780000000000 });
  const hm = new HouseMarks({ storage });
  const call = (body) => hm.fetch(new Request("https://housemarks" + HOUSE_ROUTE, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined)).then(r => r.json());
  let u = await call();
  check("old marks carry over as unnamed votes", (await storage.get("v:8-sample-ct")).earlier.mark === "view" && u.marks["8-sample-ct"] === "view" && u.marks["4-sample-dr"] === "no");
  check("the old records are kept as a backup", (await storage.get("bak:m:8-sample-ct")).mark === "view" && !(await storage.get("m:8-sample-ct")));
  u = await call({ slug: "8-sample-ct", mark: "view", name: "Kane", set: Date.now() });
  check("the first person to set the same mark claims the carried-over one", !("earlier" in u.votes["8-sample-ct"]) && u.votes["8-sample-ct"]["n:kane"].mark === "view" && u.log.some(e => e.from === "view" && e.to === "" && e.why === "claimed by Kane"));
  u = await call({ slug: "4-sample-dr", mark: "view", name: "Jane", set: Date.now() });
  check("a different mark sits beside a carried-over one and never removes it", u.votes["4-sample-dr"].earlier.mark === "no" && u.votes["4-sample-dr"]["n:jane"].mark === "view");
  await storage.put("m:2-sample-dr", { mark: "view", at: 1 });
  u = await call();
  check("the carry-over runs once", !("2-sample-dr" in u.marks) && !(await storage.get("v:2-sample-dr")));
}

// The house plan's state: a Needed or Wanted switch and a Done box per job, shared by every viewer.
{
  const env3 = makeEnv(new FakeKV());
  const pbase = "https://yesandeverything.com" + PLAN_ROUTE;
  const ppost = (body, ip) => worker.fetch(new Request(pbase, { method: "POST", headers: { "content-type": "application/json", ...(ip ? { "cf-connecting-ip": ip } : {}) }, body: JSON.stringify(body) }), env3).then(async r => ({ status: r.status, j: await r.json() }));
  const pget = () => worker.fetch(new Request(pbase), env3).then(r => r.json());
  let g = await pget();
  check("the plan starts with no changes", JSON.stringify(g.jobs) === "{}" && g.log.length === 0);
  // A minute back, since the Worker reads a stamp ahead of its own clock as now.
  const t0 = Date.now() - 60000;
  let x = await ppost({ job: "job-d-d-room", field: "mark", value: "need", name: "Kane", set: t0 });
  check("a job moves to Needed", x.status === 200 && x.j.jobs["job-d-d-room"].mark === "need");
  x = await ppost({ job: "job-d-d-room", field: "done", value: true, name: "Lexi", set: t0 + 1 });
  check("a job is ticked done and keeps its mark", x.j.jobs["job-d-d-room"].done === true && x.j.jobs["job-d-d-room"].mark === "need");
  x = await ppost({ job: "job-d-d-room", field: "done", value: false, name: "Kane", set: t0 + 2 });
  check("a job ticked done by mistake can be unticked", x.j.jobs["job-d-d-room"].done === false);
  check("the log keeps the tick and the untick, newest first, with who did each",
    x.j.log.length === 3 && x.j.log[0].to === false && x.j.log[0].name === "Kane" && x.j.log[1].to === true && x.j.log[1].name === "Lexi");
  const pread = who => worker.fetch(new Request(pbase, who === undefined ? undefined : { headers: { "x-viewer-name": encodeURIComponent(who) } }), env3).then(r => r.json());
  g = await pread();
  check("an anonymous read of the plan carries no first names", g.log.length === 3 && g.log.every(e => !("name" in e) && e.at > 0) && !/Kane|Lexi/.test(JSON.stringify(g)));
  g = await pread("Stranger");
  check("a reader whose name is not in the log reads no first names", g.log.every(e => !("name" in e)) && !/Kane|Lexi/.test(JSON.stringify(g)));
  g = await pread("Zo\u00eb");
  check("an accented name not in the log is read and still sees no names", g.log.length === 3 && g.log.every(e => !("name" in e)));
  g = await pread("lexi");
  check("a reader whose name is in the log reads who did each change", g.log[0].name === "Kane" && g.log[1].name === "Lexi");
  g = await worker.fetch(new Request(pbase, { headers: { "x-viewer-name": "%E0%A4%A" } }), env3).then(r => r.json());
  check("a malformed name header reads as anonymous", g.log.every(e => !("name" in e)));
  x = await ppost({ job: "job-d-d-room", field: "done", value: true, name: "Kane", set: t0 + 1 });
  check("an old tap that waited offline cannot undo a newer one", x.j.stale === true && x.j.jobs["job-d-d-room"].done === false);
  x = await ppost({ job: "job-d-d-room", field: "mark", value: "need", name: "Kane", set: t0 + 5 });
  check("setting the same value again adds nothing to the log", x.j.log.length === 3);
  const many = ["job-paint-the-whole-house", "job-office", "job-deck-rebuild", "job-move"];
  await Promise.all(many.map((job, i) => ppost({ job, field: "done", value: true, name: "Obo", set: t0 + 10 + i })));
  g = await pget();
  check("four ticks from two phones at once all land", many.every(job => g.jobs[job].done === true));
  x = await ppost({ job: "../etc", field: "done", value: true });
  check("a job that is not a card id is refused", x.status === 400);
  x = await ppost({ job: "job-office", field: "mark", value: "fail" });
  check("a mark other than need or want is refused", x.status === 400);
  x = await ppost({ job: "job-office", field: "done", value: "yes" });
  check("done must be true or false", x.status === 400);
  x = await ppost({ job: "job-office", field: "cost", value: 1 });
  check("an unknown field is refused", x.status === 400);
  x = await ppost({ job: "job-office", field: "done", value: true, name: "<b>" });
  check("a name that is not a name is refused", x.status === 400);
  const r = await worker.fetch(new Request(pbase, { method: "POST", body: "job=job-office" }), env3);
  check("a form post to the plan route is refused", r.status === 415);
  const big = await worker.fetch(new Request(pbase, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ job: "job-office", field: "done", value: true, pad: "x".repeat(2000) }) }), env3);
  check("an oversize plan body is refused by its real length, not its header", big.status === 413);
  const codes = [];
  for (let i = 0; i < PLAN_WRITES + 2; i++) codes.push((await ppost({ job: "job-bin-shelving", field: "done", value: i % 2 === 0, set: Date.now() + i }, "198.51.100.9")).status);
  check("one address is cut off after the plan write cap", codes.slice(0, PLAN_WRITES).every(c => c === 200) && codes.slice(PLAN_WRITES).every(c => c === 429));
  for (let i = 0; i < PLAN_MAX_JOBS; i++) await ppost({ job: "job-fill-" + i, field: "done", value: true });
  x = await ppost({ job: "job-one-more", field: "done", value: true });
  check("a new job past the cap is refused", x.status === 429);
  x = await ppost({ job: "job-office", field: "done", value: false, set: Date.now() + 1000 });
  check("a job already in the plan still changes past the cap", x.status === 200 && x.j.jobs["job-office"].done === false);
  {
    // One address adds only so many new jobs in a day, and another address is not held by its count.
    const planEnv = makeEnv(new FakeKV());
    const add = (job, ip) => worker.fetch(new Request(pbase, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify({ job, field: "done", value: true }) }), planEnv).then(r => r.status);
    const added = [];
    for (let i = 0; i < PLAN_NEW_JOBS + 2; i++) added.push(await add("job-junk-" + i, "198.51.100.20"));
    check("one address is refused a new job past its daily count", PLAN_NEW_JOBS < PLAN_MAX_JOBS && added.slice(0, PLAN_NEW_JOBS).every(c => c === 200) && added.slice(PLAN_NEW_JOBS).every(c => c === 429));
    check("a second address still adds a job", (await add("job-real-one", "198.51.100.21")) === 200);
    check("and the first still changes a job already stored", (await add("job-real-one", "198.51.100.20")) === 200);
  }
  check("the plan log carries no address", !JSON.stringify(await pget()).includes("198.51.100"));
  const h = await worker.fetch(new Request("https://yesandeverything.com" + HOUSE_ROUTE), env3).then(r => r.json());
  check("the plan state never reaches the house marks", !JSON.stringify(h).includes("job-"));
}

// Golden's Guzzlers: one beer board shared by every phone at the table.
{
  const env4 = makeEnv(new FakeKV());
  const bbase = "https://yesandeverything.com" + BEER_ROUTE;
  let seq = 0;
  const id = () => "change" + String(++seq).padStart(8, "0");
  const bpost = (body, o = {}) => worker.fetch(new Request(bbase + (o.test ? "?board=test" : ""), {
    method: "POST",
    headers: { "content-type": o.type || "application/json", ...(o.ip ? { "cf-connecting-ip": o.ip } : {}), ...(o.length ? { "content-length": String(o.length) } : {}) },
    body: o.raw !== undefined ? o.raw : JSON.stringify(body),
  }), env4).then(async r => ({ status: r.status, j: await r.json() }));
  const bget = test => worker.fetch(new Request(bbase + (test ? "?board=test" : "")), env4).then(r => r.json());

  let g = await bget();
  check("the beer board starts empty with Mike to pull", g.board.pours.length === 0 && g.board.nextPuller === "Mike" && g.board.rev === 0);
  let x = await bpost({ op: "pour", opId: id(), pid: "pourone1" });
  check("a pull makes pour 1, pulled by Mike, and Mike pulls the next one too", x.status === 200 && x.j.board.pours[0].n === 1 && x.j.board.pours[0].puller === "Mike" && x.j.board.nextPuller === "Mike");
  x = await bpost({ op: "pour", opId: id(), pid: "pourtwo2" });
  check("a second pull while pour 1 is in its coozie changes nothing", x.status === 200 && x.j.changed === false && x.j.board.pours.length === 1);

  const votes = { Mike: "up", Bill: "side", Brennan: "up", Nick: "down", AJ: "up", Gannan: "up" };
  await Promise.all(Object.entries(votes).map(([name, v]) => bpost({ op: "vote", opId: id(), pid: "pourone1", name, v })));
  g = await bget();
  check("six thumbs sent at once all land", Object.entries(votes).every(([k, v]) => g.board.pours[0].votes[k] === v));

  const again = { op: "vote", opId: "resendNICK01", pid: "pourone1", name: "Nick", v: "up" };
  await bpost(again);
  await bpost({ op: "vote", opId: id(), pid: "pourone1", name: "Nick", v: "down" });
  x = await bpost(again);
  check("a change sent again after a lost answer applies once", x.j.repeat === true && x.j.board.pours[0].votes.Nick === "down");
  x = await bpost({ op: "vote", opId: id(), pid: "pourone1", name: "Nick", v: "" });
  check("a vote can be cleared", x.status === 200 && !("Nick" in x.j.board.pours[0].votes));
  await bpost({ op: "vote", opId: id(), pid: "pourone1", name: "Nick", v: "down" });
  x = await bpost({ op: "vote", opId: id(), pid: "pourone1", name: "Nick", v: "maybe" });
  check("a vote other than up, side or down is refused, with the board sent back", x.status === 400 && x.j.board.pours.length === 1);
  x = await bpost({ op: "vote", opId: id(), pid: "pourone1", name: "Zed", v: "up" });
  check("a taster who is not at the table is refused", x.status === 400);
  x = await bpost({ op: "vote", opId: id(), pid: "nosuchpour", name: "Mike", v: "up" });
  check("a vote on a pour that is not on the board is refused", x.status === 400);

  x = await bpost({ op: "guess", opId: id(), pid: "pourone1", name: "Mike", who: "Nick" });
  check("a guess on who brought it saves", x.j.board.pours[0].guesses.Mike === "Nick");
  x = await bpost({ op: "guess", opId: id(), pid: "pourone1", name: "Mike", who: "Zed" });
  check("a guess naming someone not at the table is refused", x.status === 400);
  x = await bpost({ op: "guess", opId: id(), pid: "pourone1", name: "Mike", who: "" });
  check("a guess can be cleared", !("Mike" in x.j.board.pours[0].guesses));

  x = await bpost({ op: "reveal", opId: id(), pid: "pourone1", name: "   ", brewery: "x" });
  check("a reveal with no beer name is refused", x.status === 400 && x.j.board.pours[0].revealed === false);
  x = await bpost({ op: "reveal", opId: id(), pid: "pourone1", name: "Hop\u0007  Goblin" + "!".repeat(120), brewery: " Bramblewood  Brewing ", style: "Hazy IPA", provider: "Gannan" });
  const p1 = x.j.board.pours[0];
  check("a reveal saves the name, brewery, style and who brought it", x.status === 200 && p1.revealed === true && p1.brewery === "Bramblewood Brewing" && p1.style === "Hazy IPA" && p1.provider === "Gannan");
  check("a revealed name loses control characters and stops at 80", p1.name.startsWith("Hop Goblin!") && p1.name.length === 80 && !/[\u0000-\u001f]/.test(p1.name));
  x = await bpost({ op: "reveal", opId: id(), pid: "pourone1", name: "Late Form" });
  const stood = (await bget()).board.pours[0];
  check("a second reveal is refused and leaves the first one's words", x.status === 400 && /already/.test(x.j.error) && stood.name === p1.name && stood.brewery === "Bramblewood Brewing" && stood.style === "Hazy IPA" && stood.provider === "Gannan");
  x = await bpost({ op: "edit", opId: id(), pid: "pourone1", name: "Hop Goblin", provider: "Zed" });
  check("a provider who is not at the table is saved as nobody", x.j.board.pours[0].provider === "");

  x = await bpost({ op: "pour", opId: id(), pid: "pourtwo2" });
  check("after the reveal the next pull is pour 2, pulled by Mike again", x.j.board.pours[1].n === 2 && x.j.board.pours[1].puller === "Mike" && x.j.board.nextPuller === "Mike");
  x = await bpost({ op: "unpour", opId: id(), pid: "pourtwo2" });
  check("a pour pulled by mistake goes back in the bucket and Mike pulls again", x.j.board.pours.length === 1 && x.j.board.nextPuller === "Mike");
  await bpost({ op: "pour", opId: id(), pid: "pourtwo2" });
  await bpost({ op: "vote", opId: id(), pid: "pourtwo2", name: "AJ", v: "up" });
  x = await bpost({ op: "unpour", opId: id(), pid: "pourtwo2" });
  check("a pour with a vote on it cannot be put back", x.j.changed === false && x.j.board.pours.length === 2);

  x = await bpost({ op: "surprise", opId: id(), pid: "pourtwo2" });
  check("only a revealed beer can be the surprise", x.status === 400);
  x = await bpost({ op: "surprise", opId: id(), pid: "pourone1" });
  check("a revealed beer can be the surprise", x.j.board.surprise === "pourone1");

  x = await bpost({ op: "edit", opId: id(), pid: "pourone1", name: "Hop Goblin", brewery: "Bramblewood", style: "Hazy IPA", provider: "Gannan", votes: { Mike: "down", Zed: "up", Bill: "sideways", AJ: "side" }, guesses: { Nick: "Gannan", Bill: "Zed" } });
  const e1 = x.j.board.pours[0];
  check("a fix replaces the votes and guesses, keeping only real tasters and real votes", JSON.stringify(e1.votes) === JSON.stringify({ Mike: "down", AJ: "side" }) && JSON.stringify(e1.guesses) === JSON.stringify({ Nick: "Gannan" }) && e1.brewery === "Bramblewood");

  // Deleting is the admin's alone, with a key earned by the password, and every delete takes the word DELETE.
  x = await bpost({ op: "remove", opId: id(), pid: "pourone1", confirm: "DELETE" });
  check("a delete without the admin's key is refused and the pour stays", x.status === 403 && x.j.board.pours.length === 2);
  x = await bpost({ op: "admin-login", password: "not the password" });
  check("a wrong admin password is refused", x.status === 403 && !x.j.admin);
  x = await bpost({ op: "admin-login", password: TEST_ADMIN_PASSWORD });
  const adminKey = x.j.admin;
  check("the admin password earns a key that is not the password", x.status === 200 && /^\d{13}\.[0-9a-f]{64}$/.test(adminKey || "") && !adminKey.includes(TEST_ADMIN_PASSWORD));
  x = await bpost({ op: "remove", opId: id(), pid: "pourone1", admin: adminKey });
  check("a delete without the word DELETE is refused", x.status === 400 && x.j.board.pours.length === 2);
  x = await bpost({ op: "remove", opId: id(), pid: "pourone1", admin: adminKey.slice(0, -1) + (adminKey.endsWith("0") ? "1" : "0"), confirm: "DELETE" });
  check("a forged key is refused", x.status === 403 && x.j.board.pours.length === 2);
  check("a key past its year is refused", !(await beerIsAdmin(env4, await beerAdminKey(env4, Date.now() - 400 * 86400000), Date.now())));
  check("a secret stored with a trailing line break still matches", await beerAdminPassword({ BEER_ADMIN_HASH: TEST_ADMIN_HASH + "\r\n" }, TEST_ADMIN_PASSWORD));
  const unset = await new BeerBoard({ storage: new FakeStorage(), getWebSockets: () => [] }, { VOTES: new FakeKV() }).fetch(new Request("https://beerboard" + BEER_ROUTE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "admin-login", password: TEST_ADMIN_PASSWORD }) }));
  check("with no admin password set up, sign-in says so and nobody can delete", unset.status === 503 && /not set up/.test((await unset.json()).error));
  check("a key made under another password is refused", !(await beerIsAdmin({ BEER_ADMIN_HASH: TEST_ADMIN_HASH.replace(/.$/, c => (c === "0" ? "1" : "0")) }, adminKey, Date.now())));
  x = await bpost({ op: "remove", opId: id(), pid: "pourone1", admin: adminKey, confirm: "DELETE" });
  check("taking a pour off the board clears it as the surprise", x.j.board.pours.length === 1 && x.j.board.surprise === null);
  const live = env4._beer.get("goldens-guzzlers").storage;
  const kept = [...(await live.list({ prefix: "removed:" })).values()];
  check("a pour taken off the board is kept for recovery", kept.length === 1 && kept[0].pour.name === "Hop Goblin");

  x = await bpost({ op: "clear", opId: id(), admin: adminKey });
  check("clearing the board takes the word DELETE", x.status === 400 && x.j.board.pours.length === 1);
  x = await bpost({ op: "clear", opId: id(), confirm: "DELETE" });
  check("clearing without the admin's key is refused", x.status === 403 && x.j.board.pours.length === 1);
  const before = x.j.board.rev;
  x = await bpost({ op: "clear", opId: id(), confirm: "DELETE", admin: adminKey });
  const arch = [...(await live.list({ prefix: "archive:" })).values()];
  check("a cleared board empties and its pours are archived", x.j.board.pours.length === 0 && x.j.board.rev === before + 1 && arch.length === 1 && arch[0].board.pours.length === 1);
  const pullerBefore = x.j.board.nextPuller;
  await bpost({ op: "pour", opId: id(), pid: "pourthr3" });
  await bpost({ op: "vote", opId: id(), pid: "pourthr3", name: "Bill", v: "up" });
  x = await bpost({ op: "remove", opId: id(), pid: "pourthr3", admin: adminKey, confirm: "DELETE" });
  check("a pour deleted while still in its coozie hands the pull back", x.status === 200 && x.j.board.pours.length === 0 && x.j.board.nextPuller === pullerBefore);

  x = await bpost({ op: "explode", opId: id() });
  check("an unknown change is refused", x.status === 400);
  x = await bpost(null, { raw: "op=pour", type: "application/x-www-form-urlencoded" });
  check("a form post to the beer board is refused", x.status === 415);
  x = await bpost(null, { raw: JSON.stringify({ op: "puller", name: "Mike", pad: "x".repeat(5000) }) });
  check("a change past four kilobytes is refused", x.status === 413);
  x = await bpost({ op: "puller", opId: "bad id!", name: "Mike" });
  check("a change id that is not an id is refused", x.status === 400);

  await bpost({ op: "pour", opId: id(), pid: "testpour1" }, { test: true });
  const tb = await bget(true), lb = await bget();
  check("the test board never touches the real one", tb.board.pours.length === 1 && lb.board.pours.length === 0);

  const codes = [];
  for (let i = 0; i < BEER_WRITES + 2; i++) codes.push((await bpost({ op: "puller", opId: id(), name: i % 2 ? "Bill" : "Mike" }, { ip: "203.0.113.44" })).status);
  check("one address is cut off after the beer write cap", codes.slice(0, BEER_WRITES).every(c => c === 200) && codes.slice(BEER_WRITES).every(c => c === 429));
  x = await bpost({ op: "puller", opId: id(), name: "AJ" }, { ip: "198.51.100.44" });
  check("another address still writes to the board", x.status === 200 && x.j.board.nextPuller === "AJ");
  check("the board carries no address", !JSON.stringify(await bget()).includes("203.0.113"));

  await bpost({ op: "reveal", opId: id(), pid: "testpour1", name: "Test beer" }, { test: true });
  for (let i = 1; i < BEER_MAX_POURS; i++) {
    const pid = "fill" + String(i).padStart(4, "0");
    await bpost({ op: "pour", opId: id(), pid }, { test: true });
    await bpost({ op: "reveal", opId: id(), pid, name: "Beer " + i }, { test: true });
  }
  x = await bpost({ op: "pour", opId: id(), pid: "onetoomany" }, { test: true });
  check("a pull past the pour cap is refused", x.status === 400 && x.j.board.pours.length === BEER_MAX_POURS);

  for (let i = 0; i < BEER_ADMIN_FAILS; i++) await bpost({ op: "admin-login", password: "guess number " + i }, { test: true });
  x = await bpost({ op: "admin-login", password: TEST_ADMIN_PASSWORD }, { test: true });
  check("after eight wrong passwords admin sign-in pauses, even for the right one", x.status === 429 && !x.j.admin);
  x = await bpost({ op: "admin-login", password: TEST_ADMIN_PASSWORD });
  check("tries made through the test board pause the live board's sign-in too, since one key opens both", x.status === 429 && !x.j.admin);

  // Wrong passwords count by address, with a larger count for the whole board above it.
  {
    const lockEnv = makeEnv(new FakeKV());
    const login = (password, ip) => worker.fetch(new Request(bbase, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify({ op: "admin-login", password }) }), lockEnv).then(r => r.status);
    for (let i = 0; i < BEER_ADMIN_FAILS; i++) await login("guess " + i, "203.0.113.70");
    check("eight wrong passwords pause the address that sent them", (await login(TEST_ADMIN_PASSWORD, "203.0.113.70")) === 429);
    check("and leave a second address able to sign in", (await login(TEST_ADMIN_PASSWORD, "198.51.100.70")) === 200);
    const store = lockEnv._beer.get("goldens-guzzlers").storage;
    check("a right password gives its own try back and clears nobody else's", (await store.get("adminFails")).n === BEER_ADMIN_FAILS && !(await store.get("fail:198.51.100.70")));
    for (let i = BEER_ADMIN_FAILS; i < BEER_ADMIN_FAILS_ALL; i++) await login("guess " + i, "192.0.2." + i);
    check("the board's own count still pauses everyone", (await login(TEST_ADMIN_PASSWORD, "198.51.100.71")) === 429);
    await store.put("adminFails", { start: Date.now() - 16 * 60 * 1000, n: BEER_ADMIN_FAILS_ALL });
    check("and lets go after fifteen minutes", (await login(TEST_ADMIN_PASSWORD, "198.51.100.71")) === 200);
    // Guesses sent together, to an object that takes the next request while the password is checked.
    const burst = new BeerBoard({ storage: new FakeStorage(), getWebSockets: () => [] }, lockEnv);
    const guess = i => burst.fetch(new Request("https://beerboard" + BEER_ROUTE, { method: "POST", headers: { "content-type": "application/json", "x-client-ip": "203.0.113.71" }, body: JSON.stringify({ op: "admin-login", password: "burst " + i }) })).then(r => r.status);
    const first = [];
    for (let i = 0; i < 20; i++) { first.push(guess(i)); await new Promise(r => setTimeout(r, 0)); }
    check("guesses sent together are each counted before the password is checked", (await Promise.all(first)).filter(c => c === 403).length <= BEER_ADMIN_FAILS);
  }

  check("beerText keeps one space at a time and drops control characters", beerText("  Two\u0000  Spires\n Brewing ", 80) === "Two Spires Brewing");
  const h = await worker.fetch(new Request("https://yesandeverything.com" + HOUSE_ROUTE), env4).then(r => r.json());
  const pl = await worker.fetch(new Request("https://yesandeverything.com" + PLAN_ROUTE), env4).then(r => r.json());
  check("the beer board never reaches the house marks or the plan", !JSON.stringify(h).includes("pour") && !JSON.stringify(pl).includes("pour"));
}

// The yearly record: each year's board kept for good, the beer log's bring-back list and stash.
{
  const env5 = makeEnv(new FakeKV());
  const ybase = "https://yesandeverything.com" + BEER_ROUTE;
  let n5 = 0;
  const id = () => "yearchg" + String(++n5).padStart(8, "0");
  const ypost = (body, test) => worker.fetch(new Request(ybase + (test ? "?board=test" : ""), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env5).then(async r => ({ status: r.status, j: await r.json() }));
  const yget = q => worker.fetch(new Request(ybase + (q || "")), env5).then(r => r.json());

  let g = await yget();
  check("the board starts on 2026", g.year === 2026 && JSON.stringify(g.years) === "[2026]" && g.board.year === 2026);
  await ypost({ op: "pour", opId: id(), pid: "yearone1", y: 2026 });
  await ypost({ op: "vote", opId: id(), pid: "yearone1", name: "Mike", v: "up", y: 2026 });
  let x = await ypost({ op: "stash-add", opId: id(), sid: "stash0001", name: "Hop  Goblin", brewery: "Bramblewood Brewing Co.", who: "Brennan" });
  check("a beer goes in the stash, with who has it", x.status === 200 && x.j.libRev === 1);
  await ypost({ op: "reveal", opId: id(), pid: "yearone1", name: "Hop Goblin", brewery: "Bramblewood Brewing", style: "Hazy IPA", provider: "Gannan", y: 2026 });
  let lib = await yget("?view=library");
  check("a revealed beer that was in a stash comes off it as poured", lib.stash[0].pouredYear === 2026 && lib.stash[0].pouredPour === 1 && lib.stash[0].who === "Brennan");
  check("brewery words like Brewing and Co. do not split one beer in two", beerKey("Hop Goblin", "Bramblewood Brewing Co.") === beerKey("hop  goblin", "Bramblewood"));
  await ypost({ op: "bringback", opId: id(), name: "Hop Goblin", brewery: "Bramblewood Brewing", on: true });
  lib = await yget("?view=library");
  check("a beer can be marked to bring back", lib.marks.bringBack[beerKey("Hop Goblin", "Bramblewood")].name === "Hop Goblin");
  x = await ypost({ op: "bringback", opId: id(), name: "Hop Goblin", brewery: "Bramblewood", on: "yes" });
  check("bring back is on or off, nothing else", x.status === 400);

  const k5 = (await ypost({ op: "admin-login", password: TEST_ADMIN_PASSWORD })).j.admin;
  x = await ypost({ op: "newyear", opId: id(), year: 2027, confirm: "new year" });
  check("only the admin can start a new year", x.status === 403 && x.j.year === 2026);
  x = await ypost({ op: "newyear", opId: id(), year: 2027, admin: k5 });
  check("a new year needs its confirming words", x.status === 400 && x.j.year === 2026);
  x = await ypost({ op: "newyear", opId: id(), year: 2026, confirm: "new year", admin: k5 });
  check("a new year has to come after this one", x.status === 400);
  x = await ypost({ op: "newyear", opId: id(), year: 2027, confirm: "new year", admin: k5 });
  check("a new year waits until this one is final", x.status === 400 && /Finalize 2026/.test(x.j.error) && x.j.year === 2026);
  x = await ypost({ op: "final", opId: id(), on: true, y: 2026 });
  check("only the admin can call the night final", x.status === 403 && !x.j.board.final);
  x = await ypost({ op: "final", opId: id(), on: "yes", y: 2026, admin: k5 });
  check("final is on or off, nothing else", x.status === 400 && !x.j.board.final);
  x = await ypost({ op: "final", opId: id(), on: true, y: 2026, admin: k5 });
  check("the admin calls the night final", x.status === 200 && x.j.board.final > 0);
  const snapF = JSON.parse(await env5.VOTES.get("goldens-guzzlers:live:latest"));
  check("calling the night final writes the backup at once", !!snapF && snapF.boards["2026"].final === x.j.board.final);
  x = await ypost({ op: "vote", opId: id(), pid: "yearone1", name: "Bill", v: "down", y: 2026 });
  check("a final night takes no more votes", x.status === 400 && !("Bill" in x.j.board.pours[0].votes));
  x = await ypost({ op: "pour", opId: id(), pid: "yearone2", y: 2026 });
  check("a final night takes no new pours", x.status === 400 && x.j.board.pours.length === 1);
  x = await ypost({ op: "edit", opId: id(), pid: "yearone1", name: "Hop Goblin Two", brewery: "Bramblewood Brewing", style: "Hazy IPA", y: 2026 });
  check("on a final night only the admin can fix a pour", x.status === 409 && x.j.board.pours[0].name === "Hop Goblin");
  x = await ypost({ op: "edit", opId: id(), pid: "yearone1", name: "Hop Goblin", brewery: "Bramblewood Brewing", style: "Hazy IPA", y: 2026, admin: k5 });
  check("the admin's own fix still lands on a final night", x.status === 200 && x.j.board.final > 0 && x.j.board.pours[0].votes.Mike === "up");
  x = await ypost({ op: "surprise", opId: id(), pid: "yearone1", y: 2026 });
  check("the table's surprise pick still lands on a final night", x.status === 200 && x.j.board.surprise === "yearone1");
  x = await ypost({ op: "final", opId: id(), on: false, y: 2026, admin: k5 });
  check("the admin can reopen a final night", x.status === 200 && !x.j.board.final);
  x = await ypost({ op: "final", opId: id(), on: true, y: 2026, admin: k5 });
  check("and call it final again", x.status === 200 && x.j.board.final > 0);
  x = await ypost({ op: "newyear", opId: id(), year: 2027, confirm: "new year", admin: k5 });
  check("starting 2027 gives an empty board on 2027", x.status === 200 && x.j.year === 2027 && x.j.board.pours.length === 0 && JSON.stringify(x.j.years) === "[2026,2027]");
  g = await yget("?year=2026");
  check("2026 stays saved after 2027 starts", g.board.year === 2026 && g.board.pours.length === 1 && g.board.pours[0].name === "Hop Goblin" && g.board.pours[0].votes.Mike === "up");
  x = await ypost({ op: "vote", opId: id(), pid: "yearone1", name: "Bill", v: "down", y: 2026 });
  check("a change meant for 2026 is turned away once 2027 has started", x.status === 409 && x.j.year === 2027);
  g = await yget("?year=2026");
  check("and 2026 is untouched by it", !("Bill" in g.board.pours[0].votes));
  lib = await yget("?view=library");
  check("the log holds every year's board", Object.keys(lib.boards).join(",") === "2026,2027" && lib.boards["2026"].pours[0].name === "Hop Goblin");
  x = await ypost({ op: "stash-remove", opId: id(), sid: "stash0001", confirm: "DELETE" });
  check("only the admin can take a beer out of the stash", x.status === 403 && x.j.libRev === lib.libRev);
  x = await ypost({ op: "stash-remove", opId: id(), sid: "stash0001", admin: k5 });
  check("taking a beer out of the stash takes the word DELETE", x.status === 400 && x.j.libRev === lib.libRev);
  x = await ypost({ op: "stash-remove", opId: id(), sid: "stash0001", admin: k5, confirm: "DELETE" });
  check("a stash entry can be taken out", x.status === 200 && x.j.libRev > lib.libRev);
  lib = await yget("?view=library");
  check("and it is gone from the stash", lib.stash.length === 0);

  // Banning is the admin's alone, needs no DELETE, and keeps a beer out of every future stash.
  const hg = beerKey("Hop Goblin", "Bramblewood");
  await ypost({ op: "bringback", opId: id(), name: "Hop Goblin", brewery: "Bramblewood", on: true });
  x = await ypost({ op: "ban", opId: id(), name: "Hop Goblin", brewery: "Bramblewood", on: true });
  check("only the admin can ban a beer", x.status === 403);
  x = await ypost({ op: "ban", opId: id(), name: "Hop Goblin", brewery: "Bramblewood Brewing", style: "Hazy IPA", on: true, admin: k5 });
  lib = await yget("?view=library");
  check("a ban needs no DELETE, and a banned beer leaves the bring-back list", x.status === 200 && lib.marks.banned[hg].name === "Hop Goblin" && !lib.marks.bringBack[hg]);
  // A ban clears every mark it matches through a blank brewery, on either side, and no other beer's.
  for (const [marked, ban] of [["Bramblewood", ""], ["", "Bramblewood"]]) {
    await ypost({ op: "bringback", opId: id(), name: "Princess Donut", brewery: marked, on: true });
    await ypost({ op: "bringback", opId: id(), name: "Jane Smith", brewery: "", on: true });
    x = await ypost({ op: "ban", opId: id(), name: "Princess Donut", brewery: ban, on: true, admin: k5 });
    const left = (await yget("?view=library")).marks.bringBack;
    check(`a ban with brewery "${ban}" clears a mark with brewery "${marked}" and leaves other beers`, x.status === 200 && !left[beerKey("Princess Donut", marked)] && !!left[beerKey("Jane Smith", "")]);
    await ypost({ op: "ban", opId: id(), name: "Princess Donut", brewery: ban, on: false, admin: k5 });
  }
  x = await ypost({ op: "stash-add", opId: id(), sid: "banned01", name: "hop  goblin", brewery: "Bramblewood Brewing Co." });
  check("a banned beer cannot go in the stash, and the answer says it is banned", x.status === 400 && /banned/.test(x.j.error));
  x = await ypost({ op: "stash-add", opId: id(), sid: "banned02", name: "Hop Goblin" });
  check("leaving the brewery off does not slip a banned beer past", x.status === 400);
  x = await ypost({ op: "stash-add", opId: id(), sid: "banned03", name: "Hop Goblin", brewery: "Other Barn Ales" });
  check("the same name from another brewery can still be stashed", x.status === 200);
  x = await ypost({ op: "bringback", opId: id(), name: "Hop Goblin", brewery: "Bramblewood", on: true });
  check("a banned beer cannot be marked to bring back", x.status === 400 && /banned/.test(x.j.error));
  // Two years, a star, a ban and a stashed beer are all stored here, so the copy has each of them to hold.
  lib = await yget("?view=library");
  await env5._beer.get("goldens-guzzlers").obj.alarm();
  const whole = JSON.parse(await env5.VOTES.get("goldens-guzzlers:live:latest"));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check("there is a star, a ban and a stashed beer for the copy to hold", Object.keys(lib.marks.bringBack).length > 0 && Object.keys(lib.marks.banned).length > 0 && lib.stash.length > 0);
  check("the scheduled copy holds every year's board", Object.keys(whole.boards).join(",") === "2026,2027" && same(whole.boards, lib.boards));
  check("and the stars, the bans and the stash", same(whole.marks, lib.marks) && same(whole.stash, lib.stash));
  x = await ypost({ op: "ban", opId: id(), name: "Hop Goblin", brewery: "Bramblewood", on: "yes", admin: k5 });
  check("a ban is on or off, nothing else", x.status === 400);
  await ypost({ op: "ban", opId: id(), name: "Hop Goblin", brewery: "Bramblewood", on: false, admin: k5 });
  x = await ypost({ op: "stash-add", opId: id(), sid: "banned04", name: "Hop Goblin", brewery: "Bramblewood" });
  lib = await yget("?view=library");
  check("once unbanned it can be stashed again", x.status === 200 && !lib.marks.banned[hg]);
  const r404 = await worker.fetch(new Request(ybase + "?year=2031"), env5);
  check("a year with no board answers not found", r404.status === 404);

  const st = new FakeStorage();
  await st.put("board", { v: 1, rev: 3, nextPuller: "AJ", surprise: null, pours: [{ id: "oldpour1", n: 1, puller: "Mike", votes: {}, guesses: {}, revealed: true, name: "Old One", brewery: "", style: "", provider: "" }] });
  const old = await new BeerBoard({ storage: st }).fetch(new Request("https://beerboard" + BEER_ROUTE)).then(r => r.json());
  check("a board from before years moves under 2026 with its pours", old.year === 2026 && old.board.pours[0].name === "Old One" && !(await st.get("board")) && (await st.get("board:2026")).rev === 3);

  x = await ypost({ op: "wipe", opId: id(), confirm: "wipe the test board" });
  check("the real board cannot be wiped", x.status === 400 && x.j.years.length === 2);
  await ypost({ op: "pour", opId: id(), pid: "testwipe1" }, true);
  x = await ypost({ op: "wipe", opId: id(), confirm: "wipe the test board" }, true);
  g = await yget("?board=test");
  check("the test board wipes clean", x.status === 200 && g.board.pours.length === 0 && JSON.stringify(g.years) === "[2026]");

  // Anyone may wipe the test board, so a wipe must not hand a stranger a fresh set of tries.
  const wipe = () => ypost({ op: "wipe", opId: id(), confirm: "wipe the test board" }, true);
  for (let i = 0; i < BEER_ADMIN_FAILS; i++) await ypost({ op: "admin-login", password: "guess " + i }, true);
  await wipe();
  x = await ypost({ op: "admin-login", password: TEST_ADMIN_PASSWORD }, true);
  check("a wipe does not reset the pause after eight wrong passwords", x.status === 429 && !x.j.admin);
  const can = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 0xff, 0xd9]);
  const readTest = () => worker.fetch(new Request(ybase + "?board=test&read=label", { method: "POST", headers: { "content-type": "image/jpeg", "cf-connecting-ip": "203.0.113.80" }, body: can }), env5).then(r => r.status);
  const wiped = env5._beer.get("goldens-guzzlers-test").storage;
  const today5 = new Date().toISOString().slice(0, 10);
  const reads = [await readTest()];
  await wipe();
  check("a label read counted before a wipe is still counted after it", (await wiped.get("reads:" + today5)) === 1 && (await wiped.get("a:203.0.113.80")).n === 1);
  for (let i = 1; i < BEER_LABEL_READS; i++) reads.push(await readTest());
  const heldKeys = ["r:203.0.113.81", "p:203.0.113.81", "copies"];
  for (const k of heldKeys) await wiped.put(k, { start: Date.now(), n: 7 });
  await wipe();
  check("a wipe keeps the counts of changes, photos and the day's copies too", (await Promise.all(heldKeys.map(k => wiped.get(k)))).every(rec => rec && rec.n === 7));
  check("the sixty-first read from one address in the hour is refused after a wipe", reads.every(c => c === 200) && (await readTest()) === 429);
}

// Live connections, the journal, and the snapshots kept outside the board's own storage.
{
  const kv6 = new FakeKV();
  const env6 = makeEnv(kv6);
  const b6 = "https://yesandeverything.com" + BEER_ROUTE;
  let n6 = 0;
  const id = () => "livechg" + String(++n6).padStart(8, "0");
  const post6 = (body, test) => worker.fetch(new Request(b6 + (test ? "?board=test" : ""), { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.60" }, body: JSON.stringify(body) }), env6).then(async r => ({ status: r.status, j: await r.json() }));
  const get6 = (q, admin) => worker.fetch(new Request(b6 + (q || ""), admin ? { headers: { "x-beer-admin": admin } } : undefined), env6).then(r => r.json());
  await get6();
  const k6 = (await post6({ op: "admin-login", password: TEST_ADMIN_PASSWORD })).j.admin;
  const slot = env6._beer.get("goldens-guzzlers");
  const phone = () => ({ sent: [], send(m) { this.sent.push(m); } });
  const phoneA = phone(), phoneB = phone();
  slot.sockets.push(phoneA, phoneB);
  const last = p => JSON.parse(p.sent[p.sent.length - 1] || "{}");
  await post6({ op: "pour", opId: id(), pid: "livepour1", y: 2026 });
  check("every open phone hears a change the moment it lands", last(phoneA).type === "state" && last(phoneA).board.pours[0].id === "livepour1" && last(phoneB).board.pours.length === 1);
  await post6({ op: "vote", opId: id(), pid: "livepour1", name: "Mike", v: "up", y: 2026, by: "Mike" });
  check("and hears the next one too", last(phoneB).board.pours[0].votes.Mike === "up" && phoneB.sent.length === 2);
  await post6({ op: "vote", opId: id(), pid: "livepour1", name: "Mike", v: "up", y: 2026 });
  check("a repeated vote is sent again", phoneB.sent.length === 3);
  const r426 = await worker.fetch(new Request("https://yesandeverything.com" + BEER_LIVE_ROUTE), env6);
  check("the live address takes only a live connection", r426.status === 426);
  const jr = await get6("?view=journal", k6);
  check("every change is in the journal, newest first, without its change id", jr.entries[0].op.op === "vote" && jr.entries[jr.entries.length - 1].op.op === "pour" && !("opId" in jr.entries[0].op) && jr.entries[0].year === 2026);
  check("the journal says who sent each change", jr.entries[1].op.by === "Mike" && !("by" in jr.entries[0].op));
  const jr403 = await worker.fetch(new Request(b6 + "?view=journal"), env6);
  check("only the admin can read the journal", jr403.status === 403);
  await post6({ op: "vote", opId: id(), pid: "livepour1", name: "Bill", v: "up", y: 2026, by: "Zed" });
  await post6({ op: "stash-add", opId: id(), sid: "keepme01", name: "Lake Fog Pils", by: "Brennan" });
  const lib6 = await get6("?view=library");
  check("the stash shown to every phone never says who stashed a beer", lib6.stash.length === 1 && !JSON.stringify(lib6.stash).includes("Brennan"));
  await post6({ op: "stash-remove", opId: id(), sid: "keepme01", admin: k6, confirm: "DELETE", by: "Nick" });
  const keptStash = [...(await slot.storage.list({ prefix: "removedStash:" })).values()];
  check("a beer taken out of the stash is kept for recovery", keptStash.length === 1 && keptStash[0].entry.name === "Lake Fog Pils");
  const jr2 = await get6("?view=journal", k6);
  check("a name that is not at the table is left off the journal", jr2.entries[2].op.op === "vote" && !("by" in jr2.entries[2].op));
  check("the admin's key and password never reach the journal", !JSON.stringify(jr2).includes(k6) && !JSON.stringify(jr2).includes(TEST_ADMIN_PASSWORD) && !("admin" in jr2.entries[0].op));
  check("a change schedules a snapshot", typeof (await slot.storage.getAlarm()) === "number");
  await slot.obj.alarm();
  const snap = JSON.parse(await kv6.get("goldens-guzzlers:live:latest"));
  check("the snapshot holds the board's name and its first pour", snap.boards["2026"].pours[0].id === "livepour1" && snap.board === "live");
  const today = new Date().toISOString().slice(0, 10);
  check("and a copy is kept for the day", !!(await kv6.get("goldens-guzzlers:live:day:" + today)));
  const bk = await get6("?view=backups");
  check("the backups view lists the snapshots and counts the journal", bk.keys.includes("latest") && bk.keys.includes("day:" + today) && bk.snapshotAt > 0 && bk.journal === 6);
  const puts = () => kv6.writes;
  const beforeSn = puts();
  const snNo = await post6({ op: "snapshot", opId: id() }, true);
  check("a snapshot without the admin's key is refused and writes nothing", snNo.status === 403 && puts() === beforeSn);
  const sn = await post6({ op: "snapshot", opId: id(), admin: k6 }, true);
  check("a snapshot can be taken on demand, and the test board's goes under its own name", sn.status === 200 && sn.j.snapshotAt > 0 && !!(await kv6.get("goldens-guzzlers:test:latest")));
  // The day's writes to the key-value store stop at a limit, and the copy goes out the next day.
  await slot.storage.put("copies", { day: today, n: BEER_COPY_WRITES - 1 });
  await slot.storage.setAlarm(null);
  const atLimit = puts();
  await slot.obj.alarm();
  const nextCopy = await slot.storage.getAlarm();
  check("a scheduled copy past the day's limit writes nothing and waits for the next day", puts() === atLimit && nextCopy > Date.now() && new Date(nextCopy).toISOString().slice(0, 10) > today);
  await post6({ op: "snapshot", opId: id(), admin: k6 });
  check("the admin's own copy still goes out", puts() === atLimit + 2);
  await slot.storage.put("copies", { day: "2026-01-01", n: BEER_COPY_WRITES });
  await slot.obj.alarm();
  check("and a new day starts a new count", puts() === atLimit + 4 && (await slot.storage.get("copies")).n === 2);
  check("the journal and the snapshots carry no address", !JSON.stringify([jr, jr2]).includes("203.0.113") && !(await kv6.get("goldens-guzzlers:live:latest")).includes("203.0.113"));
}

// Secret ballots, and a photo of the can kept with its pour.
{
  const kv7 = new FakeKV();
  const env7 = makeEnv(kv7);
  const b7 = "https://yesandeverything.com" + BEER_ROUTE;
  let n7 = 0;
  const id = () => "ballots" + String(++n7).padStart(8, "0");
  const post7 = body => worker.fetch(new Request(b7, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env7).then(async r => ({ status: r.status, j: await r.json() }));
  await post7({ op: "pour", opId: id(), pid: "secret01", y: 2026 });
  let x = await post7({ op: "vote", opId: id(), pid: "secret01", name: "Mike", v: "up", y: 2026, by: "Bill" });
  check("with secret ballots off, any phone enters anyone's vote", x.status === 200 && x.j.board.pours[0].votes.Mike === "up");
  x = await post7({ op: "vote", opId: id(), pid: "secret01", name: "Bill", v: "down", y: 2026, by: "Bill" });
  check("a phone votes for whoever is holding it", x.status === 200 && x.j.board.pours[0].votes.Bill === "down");
  x = await post7({ op: "guess", opId: id(), pid: "secret01", name: "Mike", who: "Nick", y: 2026, by: "Bill" });
  check("and anyone's guess", x.status === 200 && x.j.board.pours[0].guesses.Mike === "Nick");
  x = await post7({ op: "guess", opId: id(), pid: "secret01", name: "Bill", who: "Nick", y: 2026, by: "Bill" });
  check("a phone guesses for whoever is holding it", x.status === 200 && x.j.board.pours[0].guesses.Bill === "Nick");

  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
  const up = (pid, body, type = "image/jpeg", extra = "") => worker.fetch(new Request(b7 + "?photo=" + pid + extra, { method: "POST", headers: { "content-type": type }, body }), env7).then(async r => ({ status: r.status, j: await r.json() }));
  x = await up("secret01", jpeg, "image/jpeg", "&by=Bill");
  check("a photo of the can lands on its pour", x.status === 200 && x.j.board.pours[0].photo > 0);
  const img = await worker.fetch(new Request(b7 + "?photo=secret01"), env7);
  const got = new Uint8Array(await img.arrayBuffer());
  check("the photo reads back as the same image", img.status === 200 && img.headers.get("content-type") === "image/jpeg" && got.length === jpeg.length && got.every((b, i) => b === jpeg[i]));
  check("a pour's photo carries the noindex and https-only headers", marked(img));
  check("a spare copy of the photo goes to the key-value store", !!kv7.m.get("goldens-guzzlers:live:photo:secret01"));
  x = await post7({ op: "vote", opId: id(), pid: "secret01", name: "AJ", v: "up", y: 2026, by: "AJ" });
  check("a vote sent after a photo leaves the photo on its pour", x.status === 200 && x.j.board.pours[0].votes.AJ === "up" && x.j.board.pours[0].photo > 0);
  const slot7 = env7._beer.get("goldens-guzzlers").storage;
  const spare = kv7.writes;
  await slot7.put("copies", { day: new Date().toISOString().slice(0, 10), n: BEER_COPY_WRITES });
  x = await up("secret01", jpeg, "image/jpeg", "&by=Bill");
  check("past the day's limit a photo still lands on its pour, without the spare copy", x.status === 200 && x.j.board.pours[0].photo > 0 && kv7.writes === spare);
  x = await up("secret01", new Uint8Array(BEER_PHOTO_MAX + 1));
  check("a photo past the size cap is refused", x.status === 413);
  x = await up("secret01", jpeg, "text/plain");
  check("a photo that is not an image is refused", x.status === 415);
  x = await up("nosuchpour", jpeg);
  check("a photo for a pour not on the board is refused", x.status === 400);
  x = await post7({ op: "photo", opId: id(), pid: "secret01" });
  check("a photo cannot be claimed without the image", x.status === 400);
  const none = await worker.fetch(new Request(b7 + "?photo=nophoto1"), env7);
  check("a pour with no photo answers not found", none.status === 404);
  const k7 = (await post7({ op: "admin-login", password: TEST_ADMIN_PASSWORD })).j.admin;
  const jr7 = await worker.fetch(new Request(b7 + "?view=journal", { headers: { "x-beer-admin": k7 } }), env7).then(r => r.json());
  check("the journal notes the photo, and who sent it, without the image", jr7.entries[0].op.op === "photo" && jr7.entries[0].op.by === "Bill" && !("bytes" in jr7.entries[0].op));
}

// The scorekeeper's tablet, and the label reader.
{
  const env8 = makeEnv(new FakeKV());
  const b8 = "https://yesandeverything.com" + BEER_ROUTE;
  let n8 = 0;
  const id = () => "keeper0" + String(++n8).padStart(8, "0");
  const post8 = body => worker.fetch(new Request(b8, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env8).then(async r => ({ status: r.status, j: await r.json() }));
  const k8 = (await post8({ op: "admin-login", password: TEST_ADMIN_PASSWORD })).j.admin;
  await post8({ op: "pour", opId: id(), pid: "tablet01", y: 2026 });
  let x = await post8({ op: "vote", opId: id(), pid: "tablet01", name: "Mike", v: "up", y: 2026, by: "Nick", admin: k8 });
  check("the admin's tablet enters someone else's vote", x.status === 200 && x.j.board.pours[0].votes.Mike === "up");
  x = await post8({ op: "guess", opId: id(), pid: "tablet01", name: "Gannan", who: "Bill", y: 2026, by: "Nick", admin: k8 });
  check("and someone else's guess", x.status === 200 && x.j.board.pours[0].guesses.Gannan === "Bill");
  x = await post8({ op: "vote", opId: id(), pid: "tablet01", name: "Bill", v: "up", y: 2026, by: "Nick", keeper: true });
  check("a vote sent with a forged keeper flag still lands with secret ballots off", x.status === 200 && x.j.board.pours[0].votes.Bill === "up");
  const jr8 = await worker.fetch(new Request(b8 + "?view=journal", { headers: { "x-beer-admin": k8 } }), env8).then(r => r.json());
  check("the journal shows the scorekeeper entered the vote, without the key", jr8.entries.some(e => e.op.op === "vote" && e.op.name === "Mike" && e.op.by === "Nick" && e.op.keeper === true) && !JSON.stringify(jr8).includes(k8));
  const forged = jr8.entries.find(e => e.op.op === "vote" && e.op.name === "Bill");
  check("and the keeper flag a phone sent is dropped from it", !!forged && !("keeper" in forged.op));

  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6, 0xff, 0xd9]);
  const read = (body, type = "image/jpeg", extra = "") => worker.fetch(new Request(b8 + "?read=label" + extra, { method: "POST", headers: { "content-type": type }, body }), env8).then(async r => ({ status: r.status, j: await r.json() }));
  const snapped = async id => {
    const r = await worker.fetch(new Request(b8 + "?snap=" + id), env8);
    return r.status === 200 && Buffer.from(await r.arrayBuffer()).equals(Buffer.from(jpeg));
  };
  x = await read(jpeg);
  const call = env8.AI.calls[env8.AI.calls.length - 1];
  const sent = call && call.input.messages[1].content[1].image_url.url;
  check("a photo of a can comes back as what the label prints", x.status === 200 && x.j.label.name === "Hop Goblin" && x.j.label.brewery === "" && x.j.label.style === "Hazy IPA");
  check("and as what the reader recognizes, kept apart so the page can mark it a guess", x.j.known.brewery === "Bramblewood Brewing" && x.j.known.name === "Hop Goblin");
  check("the reader gets the photo itself, as a data address", call.model === "@cf/meta/llama-4-scout-17b-16e-instruct" && sent === "data:image/jpeg;base64," + Buffer.from(jpeg).toString("base64"));
  check("the token count comes back so the cost can be measured", x.j.tokens && x.j.tokens.input === 1500 && x.j.tokens.output === 30);
  check("the snap gets an address of its own for a picture search", /^\d{13}[a-z0-9]{4}$/.test(x.j.snap || ""));
  const snapRes = await worker.fetch(new Request(b8 + "?snap=" + x.j.snap), env8);
  const snapBytes = new Uint8Array(await snapRes.arrayBuffer());
  check("a snap carries the noindex and https-only headers", snapRes.status === 200 && marked(snapRes));
  check("and that address serves the photo back", snapRes.status === 200 && snapRes.headers.get("content-type") === "image/jpeg" && snapBytes.length === jpeg.length);
  env8.AI.reply = { response: 'Here it is: {"name": "Lake  Fog\\u0007 Pils", "brewery": "Test Brewing", "style": ""}' };
  x = await read(jpeg);
  check("an answer with words around its JSON is still read, and cleaned", x.status === 200 && x.j.label.name === "Lake Fog Pils" && x.j.label.style === "" && x.j.known.name === "");
  env8.AI.reply = { response: "I cannot read this label." };
  x = await read(jpeg);
  check("an answer with no JSON says to type it in", x.status === 502 && /Type it in/.test(x.j.error));
  env8.AI.reply = null;
  env8.AI.fail = true;
  x = await read(jpeg);
  check("a reader that is down says to type it in, and the snap is still there to search by", x.status === 502 && /^\d{13}[a-z0-9]{4}$/.test(x.j.snap || "") && (await snapped(x.j.snap)));
  env8.AI.fail = false;
  x = await read(jpeg, "text/plain");
  check("a label read takes only an image", x.status === 415);
  const slot8 = env8._beer.get("goldens-guzzlers");
  await slot8.storage.put("reads:" + new Date().toISOString().slice(0, 10), 120);
  x = await read(jpeg);
  check("the reads stop for the day at the cap", x.status === 429 && /today/.test(x.j.error) && !!x.j.snap);
  check("and a snap sent past the cap is still there to search by", await snapped(x.j.snap));
  const slotSnaps = [...(await slot8.storage.list({ prefix: "snap:" })).values()];
  const oldSnap = slotSnaps[0];
  oldSnap.at = Date.now() - 2 * 24 * 60 * 60 * 1000;
  const oldKey = [...(await slot8.storage.list({ prefix: "snap:" })).keys()][0];
  await slot8.storage.put(oldKey, oldSnap);
  const gone = await worker.fetch(new Request(b8 + "?snap=" + oldKey.slice(5)), env8);
  check("a snap older than a day is gone", gone.status === 404);
  check("reading a label stores no photo on the board and changes no pour", !(await slot8.storage.list({ prefix: "photo:" })).size && (await worker.fetch(new Request(b8), env8).then(r => r.json())).board.pours[0].photo === undefined);
}

// Renaming from the beer log: the words change, the votes and guesses stay.
{
  const env9 = makeEnv(new FakeKV());
  const b9 = "https://yesandeverything.com" + BEER_ROUTE;
  let n9 = 0;
  const id = () => "rename0" + String(++n9).padStart(8, "0");
  const post9 = body => worker.fetch(new Request(b9, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env9).then(async r => ({ status: r.status, j: await r.json() }));
  await post9({ op: "pour", opId: id(), pid: "rename01", y: 2026 });
  await post9({ op: "vote", opId: id(), pid: "rename01", name: "Mike", v: "up", y: 2026 });
  await post9({ op: "guess", opId: id(), pid: "rename01", name: "Bill", who: "AJ", y: 2026 });
  await post9({ op: "reveal", opId: id(), pid: "rename01", name: "HOP GOBLN", brewery: "Bramblewood", style: "Hazy IPA", provider: "AJ", y: 2026 });
  let x = await post9({ op: "edit", opId: id(), pid: "rename01", name: "Hop Goblin", brewery: "Bramblewood Brewing", style: "Hazy IPA", y: 2026 });
  const r9 = x.j.board.pours[0];
  check("a rename from the beer log keeps the votes, the guesses and who brought it", x.status === 200 && r9.name === "Hop Goblin" && r9.brewery === "Bramblewood Brewing" && r9.votes.Mike === "up" && r9.guesses.Bill === "AJ" && r9.provider === "AJ");
  await post9({ op: "stash-add", opId: id(), sid: "stashren1", name: "Lake Fgo Pils" });
  x = await post9({ op: "stash-edit", opId: id(), sid: "stashren1", name: "Lake Fog Pils", brewery: "Test Brewing", style: "Pilsner" });
  const lib9 = await worker.fetch(new Request(b9 + "?view=library"), env9).then(r => r.json());
  check("a stash entry can be renamed by anyone", x.status === 200 && lib9.stash[0].name === "Lake Fog Pils" && lib9.stash[0].brewery === "Test Brewing" && lib9.stash[0].id === "stashren1");
  x = await post9({ op: "stash-edit", opId: id(), sid: "stashren1", name: "" });
  check("a stash entry keeps a name", x.status === 400);
}

// The stash and the marks follow a pour: marked once on its reveal, put back when the pour turns out
// to be another beer or leaves the board, with the star and the ban moving to the corrected name.
{
  let env10, n10 = 0;
  const b10 = "https://yesandeverything.com" + BEER_ROUTE;
  const post = body => worker.fetch(new Request(b10, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ opId: "follow0" + String(++n10).padStart(8, "0"), ...body }) }), env10).then(async r => ({ status: r.status, j: await r.json() }));
  const library = () => worker.fetch(new Request(b10 + "?view=library"), env10).then(r => r.json());
  const slot = () => env10._beer.get("goldens-guzzlers").storage;
  const fresh = async () => { env10 = makeEnv(new FakeKV()); return (await post({ op: "admin-login", password: TEST_ADMIN_PASSWORD })).j.admin; };
  const pour = async (pid, name, brewery) => { await post({ op: "pour", pid }); return post({ op: "reveal", pid, name, brewery, style: "Lager", provider: "" }); };
  const stash = (sid, name, brewery) => post({ op: "stash-add", sid, name, brewery });
  const poured = l => l.stash.filter(s => s.pouredYear).map(s => s.id).join(",");
  const star = (name, brewery) => post({ op: "bringback", name, brewery, on: true });

  let k = await fresh();
  await stash("follow01", "Lake Fog", "Test Brewing");
  await stash("follow02", "Lake Fog", "Test");
  await stash("follow03", "Hop Goblin", "Bramblewood");
  let rev = (await library()).libRev;
  await pour("followp1", "Lake Fog", "Test");
  let l = await library();
  check("one reveal takes only the oldest match off the stash, with the pour's id on it", poured(l) === "follow01" && l.stash[0].pouredId === "followp1" && l.libRev === rev + 1);
  let x = await post({ op: "edit", pid: "followp1", name: "Lake Fog", brewery: "Test Brewing Co.", style: "Pilsner" });
  l = await library();
  check("an edit that leaves the beer the same leaves the stash alone", x.status === 200 && poured(l) === "follow01" && l.libRev === rev + 1);
  await post({ op: "edit", pid: "followp1", name: "Hop Goblin", brewery: "Bramblewood" });
  l = await library();
  check("a corrected name puts the wrong beer back and takes the right one, in one change", poured(l) === "follow03" && l.stash[0].pouredPour === undefined && l.stash[0].pouredId === undefined && l.libRev === rev + 2);
  await post({ op: "remove", pid: "followp1", admin: k, confirm: "DELETE" });
  l = await library();
  check("removing a pour puts its beer back in the stash", poured(l) === "" && l.stash.length === 3 && l.libRev === rev + 3);
  await pour("followp2", "Hop Goblin", "Bramblewood");
  await pour("followp3", "Lake Fog", "Test");
  rev = (await library()).libRev;
  await post({ op: "clear", admin: k, confirm: "DELETE" });
  l = await library();
  check("clearing the board puts every beer back, in one change", poured(l) === "" && l.libRev === rev + 1);

  // Entries marked before the pour's id was kept.
  await pour("followp4", "Hop Goblin", "Bramblewood");
  const marks4 = [
    { id: "legacy01", name: "Hop Goblin", brewery: "Bramblewood Brewing", style: "", who: "", at: 1, pouredYear: 2026, pouredPour: 1 },
    { id: "legacy02", name: "Other Beer", brewery: "", style: "", who: "", at: 2, pouredYear: 2026, pouredPour: 1 },
    { id: "legacy03", name: "Hop Goblin", brewery: "Bramblewood", style: "", who: "", at: 3, pouredYear: 2025, pouredPour: 1 },
  ];
  await slot().put("stash", marks4);
  await post({ op: "remove", pid: "followp4", admin: k, confirm: "DELETE" });
  check("an entry marked without a pour id is put back by its year, number and beer", poured(await library()) === "legacy02,legacy03");

  // The star.
  const typo = beerKey("Bomb", "Prairie"), right = beerKey("Bomb!", "Prairie Artisan"), third = beerKey("Bomb Three", "Prairie");
  k = await fresh();
  await pour("followp5", "Bomb", "Prairie");
  await pour("followp6", "Bomb", "Prairie");
  await star("Bomb", "Prairie");
  rev = (await library()).libRev;
  await post({ op: "edit", pid: "followp5", name: "Bomb!", brewery: "Prairie Artisan" });
  l = await library();
  check("a star stays while another revealed pour is still that beer", !!l.marks.bringBack[typo] && !l.marks.bringBack[right] && l.libRev === rev);
  await stash("follow04", "Bomb!", "Prairie Artisan");
  rev = (await library()).libRev;
  await post({ op: "edit", pid: "followp6", name: "Bomb!", brewery: "Prairie Artisan", style: "Stout" });
  l = await library();
  check("a corrected beer takes its star along, with the new words", !l.marks.bringBack[typo] && l.marks.bringBack[right].name === "Bomb!" && l.marks.bringBack[right].brewery === "Prairie Artisan" && l.marks.bringBack[right].style === "Stout");
  check("the star and the stash moving together are one change to the lists", poured(l) === "follow04" && l.libRev === rev + 1);
  await post({ op: "ban", name: "Bomb Three", brewery: "Prairie", on: true, admin: k });
  await post({ op: "remove", pid: "followp5", admin: k, confirm: "DELETE" });
  await post({ op: "edit", pid: "followp6", name: "Bomb Three", brewery: "Prairie" });
  l = await library();
  check("a star is dropped when the corrected beer is banned", !l.marks.bringBack[typo] && !l.marks.bringBack[right] && !l.marks.bringBack[third] && !!l.marks.banned[third]);

  // A pour of an earlier year still counts as that beer.
  k = await fresh();
  await pour("followp7", "Bomb", "Prairie");
  await star("Bomb", "Prairie");
  await post({ op: "final", on: true, admin: k });
  await post({ op: "newyear", year: 2027, confirm: "new year", admin: k });
  await pour("followp8", "Bomb", "Prairie");
  await post({ op: "edit", pid: "followp8", name: "Bomb!", brewery: "Prairie Artisan" });
  l = await library();
  check("a star stays while an earlier year's pour is still that beer", !!l.marks.bringBack[typo] && !l.marks.bringBack[right]);

  // The ban.
  k = await fresh();
  await pour("followp9", "Bomb", "Prairie");
  await post({ op: "ban", name: "Bomb", brewery: "Prairie", on: true, admin: k });
  await post({ op: "edit", pid: "followp9", name: "Bomb!", brewery: "Prairie Artisan", admin: "not a key" });
  l = await library();
  check("an edit without the admin's key copies a ban and never lifts one", !!l.marks.banned[typo] && l.marks.banned[right]?.name === "Bomb!");
  x = await stash("follow05", "Bomb!", "Prairie Artisan");
  check("a ban still refuses the corrected beer", x.status === 400 && /banned/.test(x.j.error));
  await post({ op: "edit", pid: "followp9", name: "Bomb Three", brewery: "Prairie", admin: k });
  l = await library();
  check("the admin's own edit moves the ban to the new name", !l.marks.banned[right] && !!l.marks.banned[third] && !!l.marks.banned[typo]);

  // A mistaken rename and the edit that takes it back leave both lists as they began.
  const bomb = ["Bomb", "Prairie"], fog = ["Lake Fog", "Test"], haze = ["Haze", "Test"];
  const fogKey = beerKey(...fog), hazeKey = beerKey(...haze);
  const rename = (pid, beer, admin) => post({ op: "edit", pid, name: beer[0], brewery: beer[1], ...(admin ? { admin } : {}) });
  const ban = (beer, on = true) => post({ op: "ban", name: beer[0], brewery: beer[1], on, admin: k });
  const lists = async () => JSON.stringify((await library()).marks, (key, v) => (v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
  const kept = async () => (await slot().get("moves")) || {};
  const starred = m => Object.keys(m.marks.bringBack).sort().join(","), banned = m => Object.keys(m.marks.banned).sort().join(",");

  k = await fresh();
  await pour("backpr01", ...bomb);
  await pour("backpr02", ...fog);
  await star(...bomb);
  let began = await lists();
  await rename("backpr01", fog);
  check("a mistaken rename to a beer already revealed takes the star along", starred(await library()) === fogKey);
  check("the record of a move stays out of what the phones are sent", !("moves" in (await library())) && !!(await kept()).backpr01);
  await rename("backpr01", bomb);
  check("renaming it back returns the star, with the other beer still on the board", (await lists()) === began);
  check("and the record is spent", Object.keys(await kept()).length === 0);

  // Back by way of a third name.
  await rename("backpr01", fog);
  await rename("backpr01", haze);
  await rename("backpr01", bomb);
  check("coming back by way of a third beer returns the star too", (await lists()) === began);

  // Two pours whose names really were swapped.
  await rename("backpr01", fog);
  await rename("backpr02", bomb);
  check("a real swap of two pours moves the star with its pour", starred(await library()) === fogKey);

  // The ban, moved and returned with the admin's key.
  k = await fresh();
  await pour("backpr03", ...bomb);
  await pour("backpr04", ...fog);
  await ban(bomb);
  began = await lists();
  await rename("backpr03", fog, k);
  check("the admin's mistaken rename moves the ban", banned(await library()) === fogKey);
  await rename("backpr03", bomb, k);
  check("the admin's edit back returns the ban", (await lists()) === began);
  await rename("backpr03", fog, k);
  await rename("backpr03", bomb);
  check("an edit back without the key never lifts a ban the admin's edit moved", banned(await library()) === [typo, fogKey].sort().join(","));

  // A copied ban that took the other beer's star.
  k = await fresh();
  await pour("backpr05", ...bomb);
  await ban(bomb);
  await star(...fog);
  began = await lists();
  await rename("backpr05", fog);
  l = await library();
  check("a mistaken rename of a banned beer copies the ban and takes the other star", banned(l) === [typo, fogKey].sort().join(",") && starred(l) === "");
  await rename("backpr05", bomb);
  check("the edit back lifts the copied ban and returns the other star", (await lists()) === began);

  // Marks set by hand after the move stand.
  await rename("backpr05", fog);
  await ban(fog);
  await rename("backpr05", bomb);
  check("a ban the admin sets again after the move outlasts the edit back", banned(await library()) === [typo, fogKey].sort().join(","));
  k = await fresh();
  await pour("backpr06", ...bomb);
  await pour("backpr07", ...fog);
  await star(...bomb);
  await rename("backpr06", fog);
  await post({ op: "bringback", name: fog[0], brewery: fog[1], on: false });
  await rename("backpr06", bomb);
  check("a star cleared by hand after the move is not brought back", starred(await library()) === "");

  // Another pour's move changes the same marks, and a pour that leaves takes its record.
  await star(...bomb);
  await rename("backpr06", fog);
  await rename("backpr07", haze);
  await rename("backpr06", haze);
  check("a later move replaces the pour's record", starred(await library()) === hazeKey && (await kept()).backpr06?.from === fogKey);
  await pour("backpr08", "Third Beer", "Test");
  await star("Third Beer", "Test");
  await rename("backpr08", fog);
  check("a record goes once another pour's move changes one of its beers", Object.keys(await kept()).join(",") === "backpr08");
  await post({ op: "remove", pid: "backpr08", admin: k, confirm: "DELETE" });
  check("a removed pour takes its record with it", Object.keys(await kept()).length === 0);

  // A mistaken rename onto a marked beer that has no pour of its own, from a beer with no marks.
  for (const twin of [false, true]) {
    k = await fresh();
    await pour("backpr09", ...bomb);
    if (twin) await pour("backpr10", ...bomb);
    await star(...haze);
    began = await lists();
    await rename("backpr09", haze);
    await rename("backpr09", bomb);
    check("an edit back leaves the other beer its own star" + (twin ? ", with a second pour of the first beer" : ""), (await lists()) === began);
  }
  k = await fresh();
  await pour("backpr11", ...bomb);
  await ban(haze);
  began = await lists();
  await rename("backpr11", haze);
  await rename("backpr11", bomb);
  check("an edit back brings no ban along from the other beer", (await lists()) === began);

  // A second pour that passes through the same beer moves no mark, so the first pour's record stands.
  k = await fresh();
  await pour("backpr14", ...bomb);
  await pour("backpr15", ...haze);
  await star(...bomb);
  began = await lists();
  await rename("backpr14", fog);
  await rename("backpr15", fog);
  await rename("backpr14", bomb);
  await rename("backpr15", haze);
  check("two mistaken renames to one beer, both taken back, leave the star where it began", (await lists()) === began);

  // Two bans that meet on one beer: the copy goes back, the admin's own does not.
  k = await fresh();
  await pour("backpr12", ...bomb);
  await pour("backpr13", ...haze);
  await ban(bomb);
  await ban(haze);
  await rename("backpr12", fog);
  await rename("backpr13", fog, k);
  await rename("backpr12", bomb);
  check("an edit back never lifts a ban the admin has since moved onto the same beer", banned(await library()) === [typo, fogKey].sort().join(","));
}

// The two reads the pages poll, and the refusal that builds its own headers.
{
  const envH = makeEnv(new FakeKV());
  const ask = (path, init) => worker.fetch(new Request("https://yesandeverything.com" + path, init), envH);
  const board = await ask(BEER_ROUTE), planRead = await ask(PLAN_ROUTE);
  check("a board read carries the noindex and https-only headers", board.status === 200 && marked(board));
  check("a plan read carries the noindex and https-only headers", planRead.status === 200 && marked(planRead));
  let last;
  for (let i = 0; i <= PLAN_WRITES; i++) last = await ask(PLAN_ROUTE, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.90" }, body: JSON.stringify({ job: "job-office", field: "done", value: i % 2 === 0, set: Date.now() + i }) });
  check("a too-many-changes answer carries the noindex and https-only headers", last.status === 429 && marked(last) && Number(last.headers.get("retry-after")) > 0);
}
// Every try at the admin password is counted on the live board, whichever board it was sent through.
{
  const envA = makeEnv(new FakeKV());
  const bA = "https://yesandeverything.com" + BEER_ROUTE;
  const login = (password, test, ip = "203.0.113.90") => worker.fetch(new Request(bA + (test ? "?board=test" : ""), { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify({ op: "admin-login", password }) }), envA).then(async r => ({ status: r.status, j: await r.json() }));
  await worker.fetch(new Request(bA + "?board=test"), envA);
  for (let i = 0; i < BEER_ADMIN_FAILS / 2; i++) await login("guess " + i, true);
  for (let i = 0; i < BEER_ADMIN_FAILS / 2; i++) await login("guess " + i, false);
  const liveStore = envA._beer.get("goldens-guzzlers").storage, testStore = envA._beer.get("goldens-guzzlers-test").storage;
  check("wrong passwords sent through the test board are counted with the live board's", (await liveStore.get("fail:203.0.113.90")).n === BEER_ADMIN_FAILS && (await liveStore.get("adminFails")).n === BEER_ADMIN_FAILS);
  check("and the test board keeps no count of its own", (await testStore.get("fail:203.0.113.90")) === undefined && (await testStore.get("adminFails")) === undefined);
  let a = await login(TEST_ADMIN_PASSWORD, true);
  check("so four wrong tries on each board pause the sign-in on both", a.status === 429 && (await login(TEST_ADMIN_PASSWORD, false)).status === 429);
  a = await login(TEST_ADMIN_PASSWORD, true, "203.0.113.91");
  check("a right password through the test board still earns the key", a.status === 200 && (await beerIsAdmin(envA, a.j.admin, Date.now())));
  check("a sign-in through the test board does not rename the live board's copies", (await liveStore.get("which")) === "live" && (await testStore.get("which")) === undefined);
}

// A body is measured as it arrived, before it is read as JSON.
{
  const envS = makeEnv(new FakeKV());
  const site = "https://yesandeverything.com";
  const raw = (path, body) => worker.fetch(new Request(site + path, { method: "POST", headers: { "content-type": "application/json" }, body }), envS).then(async r => ({ status: r.status, j: await r.json() }));
  const pad = " ".repeat(5000);
  let s = await raw(BEER_ROUTE, '{"op":"pour",' + pad + '"opId":"paddedpour01","pid":"padpour1"}');
  const after = await worker.fetch(new Request(site + BEER_ROUTE), envS).then(r => r.json());
  check("a beer board change padded past the cap is refused before it is read", s.status === 413 && after.board.pours.length === 0);
  s = await raw(BEER_ROUTE, '{"op":"pour","opId":"plainpour001","pid":"plainpr1"}');
  check("a change inside the cap still lands", s.status === 200 && s.j.board.pours.length === 1);
  s = await raw(BEER_ROUTE, '{"op":"pour",');
  check("a beer board change that is not JSON is refused as unreadable", s.status === 400 && s.j.error === "That change could not be read.");
  s = await raw(ROUTE, '{"device":"' + A + '",' + pad + '"option":"npb-pair","value":1}');
  const tally = await worker.fetch(new Request(site + ROUTE), envS).then(r => r.json());
  check("a vote padded past the cap is refused before it is read", s.status === 413 && tally.tallies["npb-pair"].up === 0);
  s = await raw(ROUTE, '{"device":"' + A + '","option":"npb-pair","value":"' + "é".repeat(1100) + '"}');
  check("the cap counts bytes, so 1,100 two-byte letters are past it", s.status === 413);
  s = await raw(ROUTE, '{"device":"' + A + '","option":"npb-pair","value":1}');
  check("a vote inside the cap still lands", s.status === 200 && s.j.tallies["npb-pair"].up === 1);
  s = await raw(ROUTE, "device=" + A);
  check("a vote that is not JSON is refused as unreadable", s.status === 400 && s.j.error === "That vote could not be read.");
}

// Live connections are counted for each address as well as in total.
{
  const sockets = [], accepted = [];
  const ctx = {
    storage: new FakeStorage(),
    getWebSockets: tag => (tag ? sockets.filter(s => s.tags.includes(tag)) : sockets),
    acceptWebSocket: (ws, tags) => { accepted.push(tags); sockets.push({ tags }); },
  };
  const envV = makeEnv(new FakeKV());
  const liveBoard = new BeerBoard(ctx, envV);
  const asked = [];
  envV.BEER = { idFromName: name => name, get: name => { asked.push(name); return liveBoard; } };
  // Every connection goes through the Worker's own route, as a phone's does.
  const dial = (ip, q = "") => worker.fetch(new Request("https://yesandeverything.com" + BEER_LIVE_ROUTE + q, { headers: { Upgrade: "websocket", ...(ip ? { "cf-connecting-ip": ip } : {}) } }), envV);
  // Outside a Worker there is no socket pair to hand back: the object's own 426 means the caps let the phone
  // through. The route has a 426 of its own, so the words are read too.
  const through = async (ip, q) => { const r = await dial(ip, q); return r.status === 426 && /not available here/.test((await r.json()).error); };
  for (let i = 0; i < BEER_LIVE_PER_ADDRESS - 1; i++) sockets.push({ tags: ["from:203.0.113.5"] });
  check("an address under its cap of live connections is let through", await through("203.0.113.5"));
  check("a live connection reaches the real board", asked.join() === "goldens-guzzlers");
  check("and one for the test board reaches the test board", (await through("203.0.113.5", "?board=test")) && asked.join() === "goldens-guzzlers,goldens-guzzlers-test");
  sockets.push({ tags: ["from:203.0.113.5"] });
  const full = await dial("203.0.113.5");
  check("an address at its cap of live connections is refused", full.status === 429 && /from this address/.test((await full.json()).error));
  check("and every other address still connects", (await through("203.0.113.6")) && (await through("")));
  for (let i = 0; i < BEER_LIVE_PER_ADDRESS; i++) sockets.push({ tags: ["from:2001:db8:1:2::/64"] });
  check("one long address is counted by the four groups that name its connection", (await dial("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).status === 429 && (await through("2001:db8:1:3::1")));
  check("the cap for one address leaves room for others under the total", BEER_LIVE_PER_ADDRESS * 2 <= BEER_LIVE_MAX);
  // With a stand-in pair the connection is accepted. The 101 answer itself cannot be built outside a Worker.
  globalThis.WebSocketPair = class { constructor() { this[0] = {}; this[1] = {}; } };
  try {
    await dial("203.0.113.6").catch(() => null);
    await dial("").catch(() => null);
  } finally { delete globalThis.WebSocketPair; }
  check("an accepted connection carries its address, and one with no address carries none", JSON.stringify(accepted) === JSON.stringify([["from:203.0.113.6"], []]));
  while (sockets.length < BEER_LIVE_MAX) sockets.push({ tags: [] });
  const all = await dial("203.0.113.7");
  check("the total cap still stands", all.status === 429 && !/from this address/.test((await all.json()).error));
}

// A house plan read lists only the log rows it sends, and still knows whose names are in the whole log.
{
  const store = new FakeStorage();
  const listed = [];
  const list = store.list.bind(store);
  store.list = async o => { listed.push(o || {}); return list(o); };
  const planOne = new PlanState({ storage: store });
  const inner = "https://planstate" + PLAN_ROUTE;
  const read = name => planOne.fetch(new Request(inner, { headers: name ? { "x-viewer-name": name } : {} })).then(r => r.json());
  // The stored job is done, so the first write unticks it and the next ticks it: each one is a change.
  let stamp = Date.now(), ticked = true;
  const write = name => planOne.fetch(new Request(inner, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ job: "job-office", field: "done", value: (ticked = !ticked), name, set: ++stamp }) })).then(r => r.json());
  const rows = async () => [...(await list({ prefix: "log:" })).values()];
  // What the read sent before it listed in reverse: the newest sixty of the whole log, newest first.
  const before = async viewer => {
    const logged = await rows(), named = knownName(logged, viewer);
    return logged.slice(-PLAN_LOG_SEND).reverse().map(e => ({ job: e.job, field: e.field, from: e.from, to: e.to, ...(named ? { name: e.name || "" } : {}), at: e.at }));
  };
  const sameLog = async viewer => JSON.stringify((await read(viewer)).log) === JSON.stringify(await before(viewer));
  // A log from before the tally of names: Jane changed one job long ago, and Donut everything since.
  for (let i = 1; i < PLAN_LOG_KEEP; i++) await store.put("log:" + String(i).padStart(10, "0"), { job: "job-office", field: "done", from: i % 2 === 0, to: i % 2 !== 0, name: i === 1 ? "Jane" : "Donut", at: 1000 + i });
  await store.put("logseq", PLAN_LOG_KEEP - 1);
  await store.put("j:job-office", { done: true, sets: { done: 1 }, at: 1999 });
  check("a reader named only in an old row of the log still reads names", (await read("Jane")).log.every(e => e.name === "Donut") && (await sameLog("Jane")));
  listed.length = 0;
  const seen = await read("jane");
  const logLists = listed.filter(o => o.prefix === "log:");
  check("a plan read lists only the sixty rows it sends, newest first", seen.log.length === PLAN_LOG_SEND && logLists.length === 1 && logLists[0].limit === PLAN_LOG_SEND && logLists[0].reverse === true);
  check("a stranger and a reader with no name read the same rows without names", (await sameLog("Zed")) && (await sameLog("")) && !("name" in (await read("Zed")).log[0]));
  check("a name that is also a word every object knows is not taken for a reader in the log", !("name" in (await read("Constructor")).log[0]));
  await write("Donut");
  check("a write keeps the tally of names in step", JSON.stringify(await store.get("lognames")) === JSON.stringify({ jane: 1, donut: PLAN_LOG_KEEP - 1 }) && (await sameLog("Jane")));
  await write("Donut");
  const kept = await rows();
  check("the log still keeps a thousand rows", kept.length === PLAN_LOG_KEEP && kept[0].name === "Donut");
  check("a reader whose last row left the log stops reading names, as before", !("name" in (await read("Jane")).log[0]) && (await sameLog("Jane")) && JSON.stringify(await store.get("lognames")) === JSON.stringify({ donut: PLAN_LOG_KEEP }));
  check("and a reader still in it goes on reading them", (await read("Donut")).log[0].name === "Donut" && (await sameLog("Donut")));
}

// A failed label read and a failed spare copy of a photo each leave a line in the Worker's log.
{
  const kvL = new FakeKV();
  const envL = makeEnv(kvL);
  const bL = "https://yesandeverything.com" + BEER_ROUTE;
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 4, 3, 2, 1, 0xff, 0xd9]);
  const image = q => worker.fetch(new Request(bL + q, { method: "POST", headers: { "content-type": "image/jpeg" }, body: jpeg }), envL).then(async r => ({ status: r.status, j: await r.json() }));
  await worker.fetch(new Request(bL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "pour", opId: "logline00001", pid: "logpour1" }) }), envL);
  const lines = [], real = console.error;
  console.error = (...a) => lines.push(a.join(" "));
  let label, quiet, photo;
  try {
    quiet = await image("?read=label");
    quiet = quiet.status === 200 && lines.length === 0;
    envL.AI.fail = true;
    label = await image("?read=label");
    kvL.put = async () => { throw new Error("the second store is down"); };
    photo = await image("?photo=logpour1");
  } finally { console.error = real; }
  check("a label read that works leaves no error line", quiet);
  check("a failed label read is logged with its reason", label.status === 502 && lines.some(l => /label reader failed/.test(l) && l.includes("the reader is down")));
  check("a failed spare copy of a photo is logged with its pour and its reason, and the photo is still kept", photo.status === 200 && photo.j.board.pours[0].photo > 0 && lines.some(l => /spare copy/.test(l) && l.includes("logpour1") && l.includes("the second store is down")));
  check("each failure leaves one line", lines.length === 2);
}

// A new photo for a pour sets the old one aside, and sending more can never push the first one out.
{
  const envW = makeEnv(new FakeKV());
  const bW = "https://yesandeverything.com" + BEER_ROUTE;
  const can = n => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, n, 0xff, 0xd9]);
  const send = (pid, n) => worker.fetch(new Request(bW + "?photo=" + pid, { method: "POST", headers: { "content-type": "image/jpeg" }, body: can(n) }), envW).then(r => r.status);
  const change = body => worker.fetch(new Request(bW, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), envW);
  await change({ op: "pour", opId: "keepold00001", pid: "waspour1" });
  // The next beer is poured once this one is revealed.
  await change({ op: "reveal", opId: "keepold00002", pid: "waspour1", name: "Hop Goblin" });
  await change({ op: "pour", opId: "keepold00003", pid: "waspour2" });
  const held = async pid => [...(await envW._beer.get("goldens-guzzlers").storage.list({ prefix: "photoWas:" + pid + ":" })).values()].map(r => r.bytes[4]);
  const served = async pid => new Uint8Array(await (await worker.fetch(new Request(bW + "?photo=" + pid), envW)).arrayBuffer())[4];
  const codes = [await send("waspour1", 1)];
  check("a pour's first photo sets nothing aside", (await held("waspour1")).length === 0);
  codes.push(await send("waspour1", 2));
  check("a replaced photo is still held, and the new one is served", (await held("waspour1")).join() === "1" && (await served("waspour1")) === 2);
  // Every photo here can land in the same millisecond, so a name made of the time alone would lose some.
  const total = BEER_PHOTO_WAS_KEEP + 6;
  for (let n = 3; n <= total; n++) codes.push(await send("waspour1", n));
  const newest = Array.from({ length: BEER_PHOTO_WAS_KEEP }, (_, i) => total - BEER_PHOTO_WAS_KEEP + i);
  check("past the limit the first photo and the newest few are held", codes.every(c => c === 200) && (await held("waspour1")).join() === [1, ...newest].join() && (await served("waspour1")) === total);
  await send("waspour2", 50);
  await send("waspour2", 51);
  check("each pour keeps its own", (await held("waspour2")).join() === "50" && (await held("waspour1")).length === BEER_PHOTO_WAS_KEEP + 1);
}

// A scheduled copy that cannot be written is tried again in an hour, not dropped.
{
  const kvR = new FakeKV();
  const envR = makeEnv(kvR);
  const bR = "https://yesandeverything.com" + BEER_ROUTE;
  const change = body => worker.fetch(new Request(bR, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), envR);
  await change({ op: "pour", opId: "retrycopy001", pid: "retrypour1" });
  const slotR = envR._beer.get("goldens-guzzlers");
  // The platform clears an alarm before it runs the handler.
  const fire = async () => { await slotR.storage.setAlarm(null); await slotR.obj.alarm(); };
  const lines = [], real = console.error;
  console.error = (...a) => lines.push(a.join(" "));
  const sooner = Date.now() + 1000;
  let threw = false, before, after, next, kept, said;
  try {
    kvR.put = async () => { throw new Error("the second store is down"); };
    before = Date.now();
    try { await fire(); } catch (e) { threw = true; }
    after = Date.now();
    next = await slotR.storage.getAlarm();
    said = [...lines];
    // A change that lands while the copy is failing has already set its own alarm.
    kvR.put = async () => { await slotR.storage.setAlarm(sooner); throw new Error("the second store is down"); };
    try { await fire(); } catch (e) { threw = true; }
    kept = await slotR.storage.getAlarm();
  } finally { console.error = real; }
  check("a copy that fails does not throw, and is set to run again in an hour", !threw && next >= before + BEER_SNAPSHOT_RETRY_MS && next <= after + BEER_SNAPSHOT_RETRY_MS);
  check("and leaves one line with its reason", said.length === 1 && /scheduled copy/.test(said[0]) && said[0].includes("the second store is down"));
  check("an alarm already set is left as it is", !threw && kept === sooner);
  delete kvR.put;
  await change({ op: "vote", opId: "retrycopy002", pid: "retrypour1", name: "Bill", v: "up" });
  await fire();
  const copy = JSON.parse((await kvR.get("goldens-guzzlers:live:latest")) || "{}");
  check("once the store is back the next try writes the latest board", !!copy.boards && copy.boards["2026"].pours[0].votes.Bill === "up" && !(await slotR.storage.getAlarm()));
}

// A fix names the rows it changed, and every other row stays as the board holds it.
{
  const start = { ...beerFresh(), year: 2026, pours: [{ id: "rowpour1", n: 1, puller: "Mike", votes: { Mike: "up", Bill: "down" }, guesses: { Nick: "Bill", AJ: "Mike" }, revealed: true, name: "Hop Goblin", brewery: "", style: "", provider: "", at: 1 }] };
  // The whole lists are what this phone last saw: Bill's vote and AJ's guess landed after.
  let out = beerApply(start, { op: "edit", pid: "rowpour1", name: "Hop Goblin", votes: { AJ: "side" }, voteRows: { AJ: "side", Mike: "" }, guesses: { Nick: "Gannan" }, guessRows: { Nick: "Gannan" } }, 5);
  let p = out.board.pours[0];
  check("a fix with rows leaves the votes it does not name", JSON.stringify(p.votes) === JSON.stringify({ Bill: "down", AJ: "side" }));
  check("and the guesses it does not name", JSON.stringify(p.guesses) === JSON.stringify({ Nick: "Gannan", AJ: "Mike" }));
  out = beerApply(start, { op: "edit", pid: "rowpour1", name: "Hop Goblin", voteRows: { Mike: "sideways", Zed: "up", Bill: "side" }, guessRows: { Nick: "Zed", AJ: "" } }, 5);
  p = out.board.pours[0];
  check("a row with a value the board does not know is left as it was, and a stranger's row is dropped", JSON.stringify(p.votes) === JSON.stringify({ Mike: "up", Bill: "side" }) && JSON.stringify(p.guesses) === JSON.stringify({ Nick: "Bill" }));
  out = beerApply(start, { op: "edit", pid: "rowpour1", name: "Hop Goblin", votes: { AJ: "side" } }, 5);
  check("a fix from a page from before rows still replaces the whole list", JSON.stringify(out.board.pours[0].votes) === JSON.stringify({ AJ: "side" }) && JSON.stringify(out.board.pours[0].guesses) === JSON.stringify({ Nick: "Bill", AJ: "Mike" }));
  const envE = makeEnv(new FakeKV());
  const bE = "https://yesandeverything.com" + BEER_ROUTE;
  const sendE = body => worker.fetch(new Request(bE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), envE).then(async r => ({ status: r.status, j: await r.json() }));
  await sendE({ op: "pour", opId: "rowsroute001", pid: "rowpour2" });
  await sendE({ op: "vote", opId: "rowsroute002", pid: "rowpour2", name: "Bill", v: "down" });
  const viaRoute = await sendE({ op: "edit", opId: "rowsroute003", pid: "rowpour2", name: "Lake Fog Pils", votes: { AJ: "up" }, voteRows: { AJ: "up" } });
  check("the rows reach the board through the route", viaRoute.status === 200 && JSON.stringify(viaRoute.j.board.pours[0].votes) === JSON.stringify({ Bill: "down", AJ: "up" }));
}

// Runs work with the clock moved on by so many milliseconds.
async function later(ms, work) {
  const real = Date.now;
  Date.now = () => real() + ms;
  try { return await work(); } finally { Date.now = real; }
}
const DAY = 24 * 60 * 60 * 1000;

// The house plan holds a stranger back: a clock that runs ahead, the new-job count over many days, and a
// flood of changes to one job or to made-up ones.
{
  const site = "https://yesandeverything.com";
  const poster = (env, path) => (body, ip) => worker.fetch(new Request(site + path, { method: "POST", headers: { "content-type": "application/json", ...(ip ? { "cf-connecting-ip": ip } : {}) }, body: JSON.stringify(body) }), env).then(async r => ({ status: r.status, j: await r.json() }));
  const reader = env => who => worker.fetch(new Request(site + PLAN_ROUTE, who ? { headers: { "x-viewer-name": who } } : undefined), env).then(r => r.json());

  let env = makeEnv(new FakeKV());
  let send = poster(env, PLAN_ROUTE);
  await send({ job: "job-d-d-room", field: "done", value: false, name: "Zed", set: Date.now() + 240000 }, "203.0.113.30");
  let x = await send({ job: "job-d-d-room", field: "done", value: true, name: "Jane", set: Date.now() }, "198.51.100.30");
  check("a change stamped four minutes ahead does not hold off the next person's tap", x.status === 200 && !x.j.stale && x.j.jobs["job-d-d-room"].done === true);
  // A laptop ten minutes fast ticks a job, somebody unticks it four minutes later, and the laptop sends its
  // tick again two minutes after that. `sent` is when it left, by the laptop's own clock.
  const MIN = 60000, tap = Date.now(), fast = tap + 10 * MIN;
  const tick = { job: "job-office", field: "done", value: true, name: "Jane", set: fast };
  await send(tick, "198.51.100.30");
  await later(4 * MIN, () => send({ job: "job-office", field: "done", value: false, name: "Zed", set: tap + 4 * MIN }, "203.0.113.30"));
  x = await later(6 * MIN, () => send({ ...tick, sent: fast + 6 * MIN }, "198.51.100.30"));
  check("a change sent again from a clock that runs ahead cannot undo a tap made while it waited", x.status === 200 && x.j.stale === true && x.j.jobs["job-office"].done === false);
  x = await later(20 * MIN, () => send({ ...tick, set: fast + 18 * MIN, sent: fast + 20 * MIN }, "198.51.100.30"));
  check("one tapped after that change is kept when it is sent again", !x.j.stale && x.j.jobs["job-office"].done === true);
  // A slow clock: the wait never makes a change newer than its own stamp, or the same laptop's next tap,
  // stamped by the same clock, would be refused.
  const slow = tap - 10 * MIN, again = { job: "job-deck-rebuild", field: "done", name: "Jane" };
  await later(2 * MIN, () => send({ ...again, value: true, set: slow, sent: slow + 2 * MIN }, "198.51.100.30"));
  x = await later(3 * MIN, () => send({ ...again, value: false, set: slow + 3 * MIN }, "198.51.100.30"));
  check("a change sent again from a slow clock does not hold off that device's next tap", !x.j.stale && x.j.jobs["job-deck-rebuild"].done === false);
  // A sent time that is no number, or before the tap, says nothing about the wait.
  for (const [what, sent] of [["that is no number", "later"], ["written as text", String(tap + 9 * MIN)], ["before the tap", tap - MIN]]) {
    x = await later(4 * MIN, () => send({ ...again, value: true, set: tap + 4 * MIN, sent }, "198.51.100.30"));
    check(`a sent time ${what} leaves the stamp as it was`, !x.j.stale && x.j.jobs["job-deck-rebuild"].done === true);
    x = await later(4 * MIN, () => send({ ...again, value: false, set: tap + 3 * MIN }, "203.0.113.30"));
    check(`and a tap from before it is refused, with a sent time ${what}`, x.j.stale === true && x.j.jobs["job-deck-rebuild"].done === true);
    await later(4 * MIN, () => send({ ...again, value: false, set: tap + 4 * MIN }, "198.51.100.30"));
  }
  x = await later(5 * MIN, () => send({ ...again, value: true, set: null, sent: tap + 5 * MIN }, "198.51.100.30"));
  check("a sent time with no time of the tap leaves it counted as now", !x.j.stale && x.j.jobs["job-deck-rebuild"].done === true);
  const mark = poster(env, HOUSE_ROUTE);
  await mark({ slug: "2-sample-dr", mark: "no", name: "Jane", set: Date.now() + 240000 });
  x = await mark({ slug: "2-sample-dr", mark: "view", name: "Jane", set: Date.now() });
  check("and neither does a house mark stamped ahead", x.status === 200 && !x.j.stale && x.j.marks["2-sample-dr"] === "view");

  // One address over many days.
  env = makeEnv(new FakeKV());
  send = poster(env, PLAN_ROUTE);
  const tally = [];
  for (let day = 0; day < 4; day++) {
    await later(day * PLAN_NEW_JOBS_MS, async () => {
      let ok = 0;
      for (let i = 0; i < PLAN_NEW_JOBS + 1; i++) if ((await send({ job: "job-day" + day + "-" + i, field: "done", value: true }, "203.0.113.31")).status === 200) ok++;
      tally.push(ok);
    });
  }
  check("one address stops adding jobs at its count for the whole plan, however many days it takes", PLAN_NEW_JOBS_ALL * 2 < PLAN_MAX_JOBS && tally.join() === [PLAN_NEW_JOBS, PLAN_NEW_JOBS_ALL - PLAN_NEW_JOBS, 0, 0].join());
  await later(4 * PLAN_NEW_JOBS_MS, async () => {
    check("a second address still adds a job", (await send({ job: "job-real-one", field: "done", value: true }, "198.51.100.31")).status === 200);
    check("and the first still changes a job already stored", (await send({ job: "job-real-one", field: "done", value: false }, "203.0.113.31")).status === 200);
  });
  const store = env._planBox.storage;
  const counts = async () => [...(await store.list({ prefix: "alljobs:" })).keys()];
  check("the count for the whole plan carries no address", (await counts()).length === 2 && (await counts()).every(k => /^alljobs:[0-9a-f]{64}$/.test(k)));
  await later(PLAN_NEW_JOBS_ALL_MS + 5 * DAY, () => send({ job: "job-much-later", field: "done", value: true }, "198.51.100.32"));
  check("and goes once its window ends, which is after the plan comes down", (await counts()).length === 1 && Date.parse("2026-12-31") + PLAN_NEW_JOBS_ALL_MS > Date.parse("2027-06-02"));

  // Two floods, neither of which hides a real change.
  env = makeEnv(new FakeKV());
  send = poster(env, PLAN_ROUTE);
  const read = reader(env);
  await send({ job: "job-office", field: "done", value: true, name: "Jane" });
  await send({ job: "job-deck-rebuild", field: "mark", value: "want", name: "Donut" });
  const has = (g, job, name) => g.log.filter(e => e.job === job && (name === undefined ? !("name" in e) : e.name === name)).length === 1;
  for (let i = 0; i < PLAN_LOG_SEND; i++) await send({ job: "job-zz-" + i, field: "done", value: true });
  let g = await read("Jane");
  check("sixty new made-up jobs do not push a real change out of what is sent", has(g, "job-office", "Jane") && has(g, "job-deck-rebuild", "Donut") && g.log.length === PLAN_LOG_SEND + 2);
  for (let i = 0; i < PLAN_LOG_KEEP; i++) await send({ job: "job-zz-0", field: "done", value: i % 2 === 1 });
  g = await read("Jane");
  const kept = [...(await env._planBox.storage.list({ prefix: "log:" })).values()];
  check("a thousand changes to one job trim the log and still leave the others' last changes", !kept.some(e => e.job === "job-office") && has(g, "job-office", "Jane") && has(g, "job-deck-rebuild", "Donut"));
  check("the rows sent are newest first, and none is sent twice", g.log.every((e, i) => !i || g.log[i - 1].at >= e.at) && g.log.length === PLAN_LOG_SEND + 1 + PLAN_LOG_SEND && g.log[g.log.length - 1].job === "job-office");
  check("a name held only by a job's last change still counts as known", g.log[0].name === "" && has(await read("donut"), "job-office", "Jane"));
  g = await read("Zed");
  check("a stranger reads the same rows without names", has(g, "job-office") && !/Jane|Donut/.test(JSON.stringify(g)));

  // One job's untick stays in sight after a later move of the same job and a flood of changes to a made-up one.
  env = makeEnv(new FakeKV());
  send = poster(env, PLAN_ROUTE);
  await send({ job: "job-office", field: "done", value: true, name: "Jane" });
  await send({ job: "job-office", field: "done", value: false, name: "Donut" });
  await send({ job: "job-office", field: "mark", value: "want", name: "Jane" });
  for (let i = 0; i < PLAN_LOG_SEND; i++) await send({ job: "job-zz-0", field: "done", value: i % 2 === 1 });
  g = await reader(env)("Jane");
  const office = g.log.filter(e => e.job === "job-office").map(e => [e.field, e.from, e.to, e.name].join(" "));
  check("a later move of the same job does not hide who unticked it", office.join() === "mark  want Jane,done true false Donut" && g.log.length === PLAN_LOG_SEND + 2);

  // Records from before each job kept its own newest changes take them from the log.
  const old = new FakeStorage();
  await old.put("j:job-office", { done: true, sets: { done: 1 }, at: 1000 });
  await old.put("log:0000000001", { job: "job-office", field: "done", from: null, to: false, name: "Donut", at: 999 });
  await old.put("log:0000000002", { job: "job-office", field: "done", from: false, to: true, name: "Jane", at: 1000 });
  await old.put("log:0000000003", { job: "job-office", field: "mark", from: null, to: "want", name: "Donut", at: 1001 });
  // This job's rows have left the log, and its record holds the single newest change kept before.
  await old.put("j:job-deck-rebuild", { mark: "need", sets: { mark: 1 }, at: 900, last: { field: "mark", from: "want", to: "need", name: "Jane", at: 900, seq: 0 } });
  await old.put("lastsAt", 1000);
  await old.put("logseq", 3);
  const planOld = new PlanState({ storage: old });
  await planOld.fetch(new Request("https://planstate" + PLAN_ROUTE));
  const moved = await old.get("j:job-office");
  check("a job stored before this keeps the newest change to each field from the log, and its state", moved.lasts?.done?.name === "Jane" && moved.lasts.done.to === true && moved.lasts.done.seq === 2 && moved.lasts.mark?.name === "Donut" && moved.lasts.mark.seq === 3 && moved.done === true && moved.at === 1000);
  const deck = await old.get("j:job-deck-rebuild");
  check("and a single newest change the log no longer holds stays under its own field", deck.lasts?.mark?.name === "Jane" && deck.lasts.mark.seq === 0 && !deck.last && deck.mark === "need");
}

// What one address may add to the beer log's lists in a day, and what each list holds.
{
  const site = "https://yesandeverything.com" + BEER_ROUTE;
  let env = makeEnv(new FakeKV()), n = 0;
  const send = (body, ip, test) => worker.fetch(new Request(site + (test ? "?board=test" : ""), { method: "POST", headers: { "content-type": "application/json", ...(ip ? { "cf-connecting-ip": ip } : {}) }, body: JSON.stringify({ opId: "shares0" + String(++n).padStart(8, "0"), ...body }) }), env).then(async r => ({ status: r.status, j: await r.json() }));
  const library = test => worker.fetch(new Request(site + "?view=library" + (test ? "&board=test" : "")), env).then(r => r.json());
  const add = (i, ip, test) => send({ op: "stash-add", sid: "share" + String(i).padStart(4, "0"), name: "Beer " + i }, ip, test);
  const star = (i, ip, on = true) => send({ op: "bringback", name: "Beer " + i, on }, ip);
  const one = "203.0.113.40", two = "198.51.100.40";

  const codes = [];
  for (let i = 0; i < BEER_NEW_STASH; i++) codes.push((await add(i, one, true)).status);
  const again = await add(0, one, true);
  let x = await add(BEER_NEW_STASH, one, true);
  check("one address adds its share of stash entries in a day, and the next is refused in words", codes.every(c => c === 200) && x.status === 400 && /today/.test(x.j.error) && !!x.j.board && (await library(true)).stash.length === BEER_NEW_STASH);
  check("an entry sent again is not refused", again.status === 200 && again.j.changed === false);
  check("another address still adds one", (await add(900, two, true)).status === 200);
  await send({ op: "wipe", confirm: "wipe the test board" }, two, true);
  x = await add(901, one, true);
  check("a wipe of the test board does not give the share back", x.status === 400 && (await library(true)).stash.length === 0);
  await later(BEER_SHARE_MS, async () => {
    x = await add(902, one, true);
    const left = [...(await env._beer.get("goldens-guzzlers-test").storage.list({ prefix: "day:" })).keys()];
    check("the next day it adds again, and the spent counts are gone", x.status === 200 && left.join() === "day:stash:" + one);
  });

  const stars = [];
  for (let i = 0; i < BEER_NEW_STARS; i++) stars.push((await star(i, one)).status);
  x = await star(BEER_NEW_STARS, one);
  check("one address stars its share of beers in a day, and the next is refused in words", stars.every(c => c === 200) && x.status === 400 && /today/.test(x.j.error) && Object.keys((await library()).marks.bringBack).length === BEER_NEW_STARS);
  check("a star already on the list and a star taken off are not counted", (await star(0, one)).status === 200 && (await star(1, one, false)).status === 200);
  check("another address still stars a beer", (await star(BEER_NEW_STARS, two)).status === 200);

  // Over many days a total holds one address, below what either list holds.
  env = makeEnv(new FakeKV());
  const stashed = [], starred = [];
  let lastAdd, lastStar;
  for (let day = 0; day < 5; day++) await later(day * BEER_SHARE_MS, async () => {
    let a = 0, s = 0;
    for (let i = 0; i <= BEER_NEW_STASH; i++) {
      lastAdd = await add(1000 + day * 100 + i, one, true);
      if (lastAdd.status === 200) a++;
    }
    for (let i = 0; i <= BEER_NEW_STARS; i++) {
      lastStar = await star(1000 + day * 100 + i, one);
      if (lastStar.status === 200) s++;
    }
    stashed.push(a);
    starred.push(s);
  });
  check("one address stops at its total of stash entries however many days it takes", stashed.join() === "60,60,60,20,0" && BEER_TOTALS.stash < BEER_STASH_MAX && lastAdd.status === 400 && !/today|tomorrow/.test(lastAdd.j.error) && (await library(true)).stash.length === BEER_TOTALS.stash);
  check("and at its total of new stars", starred.join() === "60,60,60,20,0" && BEER_TOTALS.star < BEER_MARKS_MAX && lastStar.status === 400 && !/today|tomorrow/.test(lastStar.j.error));
  const totals = async () => [...(await env._beer.get("goldens-guzzlers-test").storage.list({ prefix: "total:" })).keys()];
  await later(5 * BEER_SHARE_MS, async () => {
    check("another address still adds to both lists", (await add(1900, two, true)).status === 200 && (await star(1900, two)).status === 200);
    await send({ op: "wipe", confirm: "wipe the test board" }, two, true);
    check("a wipe of the test board does not give the total back", (await add(1901, one, true)).status === 400);
    check("the totals carry no address", (await totals()).length === 2 && (await totals()).every(k => /^total:stash:[0-9a-f]{64}$/.test(k)));
  });
  await later(BEER_TOTAL_MS + 6 * BEER_SHARE_MS, async () => {
    check("and a total goes once its window ends", (await add(1902, one, true)).status === 200 && (await totals()).length === 1);
  });

  const full = { marks: { bringBack: {}, banned: {} }, stash: [] };
  for (let i = 0; i < BEER_MARKS_MAX; i++) full.marks.bringBack[beerKey("Beer " + i, "")] = { name: "Beer " + i, brewery: "", style: "", at: 1 };
  let out = beerLibApply(full, { op: "bringback", name: "One More", on: true }, 2);
  check("a new star past the end of the list is refused in words", out.error === "The bring-back list is full.");
  out = beerLibApply(full, { op: "bringback", name: "Beer 7", style: "Stout", on: true }, 2);
  check("a beer already on a full list can still be starred", out.changed === true && out.lib.marks.bringBack[beerKey("Beer 7", "")].style === "Stout");
  for (let i = 0; i < BEER_STASH_MAX; i++) full.stash.push({ id: "full" + i, name: "Beer " + i, brewery: "", style: "", who: "", at: 1 });
  check("a full stash takes no more", beerLibApply(full, { op: "stash-add", sid: "onemore1", name: "One More" }, 2).error === "The stash is full.");
  full.stash[0].pouredYear = 2026;
  check("a beer already poured takes no place in the stash", beerLibApply(full, { op: "stash-add", sid: "onemore1", name: "One More" }, 2).changed === true);
}

// What one address may pull in a day, so it cannot fill the board and leave nobody a beer to pull.
{
  const env = makeEnv(new FakeKV());
  const site = "https://yesandeverything.com" + BEER_ROUTE;
  const key = await beerAdminKey(env, Date.now());
  const one = "203.0.113.60", two = "198.51.100.60";
  let n = 0;
  const send = (body, ip) => worker.fetch(new Request(site + "?board=test", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify({ opId: "pours00" + String(++n).padStart(8, "0"), ...body }) }), env).then(async r => ({ status: r.status, j: await r.json() }));
  const pull = (pid, ip, more = {}) => send({ op: "pour", pid, ...more }, ip);
  const put = (pid, ip) => send({ op: "unpour", pid }, ip);
  const reveal = (pid, ip) => send({ op: "reveal", pid, name: "Beer " + pid }, ip);
  const count = async ip => ((await env._beer.get("goldens-guzzlers-test").storage.get("day:pour:" + ip)) || { n: 0 }).n;

  // A pull put back costs nothing, whoever puts it back, and only the address that pulled it gains.
  await pull("slipped1", one);
  await put("slipped1", one);
  check("a pour put back gives its place in the day's share back", (await count(one)) === 0);
  await pull("slipped2", one);
  await pull("slipped3", two);
  check("a second pull of one beer is not counted", (await count(one)) === 1 && (await count(two)) === 0);
  await put("slipped2", two);
  await put("slipped2", two);
  check("a pour put back by another address gives the place to the one that pulled it, once", (await count(one)) === 0 && (await count(two)) === 0);
  await pull("theirs01", two);
  await reveal("theirs01", two);
  await pull("theirs02", one);
  await send({ op: "remove", pid: "theirs02", confirm: "DELETE", admin: key }, one);
  await pull("theirs02", one, { admin: key });
  await put("theirs02", one);
  check("putting back a pull made with the admin's key gives no place back", (await count(one)) === 1 && (await count(two)) === 1);

  const codes = [];
  for (let i = 1; i < BEER_NEW_POURS; i++) {
    const pid = "share" + String(i).padStart(3, "0");
    codes.push((await pull(pid, one)).status, (await reveal(pid, one)).status);
  }
  let x = await pull("onemore1", one);
  check("one address pulls its share of beers in a day, and the next is refused in words", codes.every(c => c === 200) && x.status === 400 && /today/.test(x.j.error) && x.j.board.pours.length === BEER_NEW_POURS && BEER_NEW_POURS * 2 <= BEER_MAX_POURS);
  x = await pull("onemore2", one, { admin: "1900000000000." + "a".repeat(64) });
  check("a made-up admin key does not go past the share", x.status === 400);
  x = await pull("onemore3", one, { admin: key });
  check("the admin's key goes past the share", x.status === 200 && x.j.changed === true && (await count(one)) === BEER_NEW_POURS);
  await reveal("onemore3", one);
  x = await pull("onemore4", two);
  check("another address still pulls a beer", x.status === 200 && x.j.changed === true);
  check("the board carries no address of who pulled", !/203\.0\.113|198\.51\.100/.test(JSON.stringify(x.j)));
  await send({ op: "wipe", confirm: "wipe the test board" }, two);
  x = await pull("onemore5", one);
  check("a wipe of the test board does not give the share of pours back", x.status === 400 && x.j.board.pours.length === 0);
  await later(BEER_SHARE_MS, async () => {
    x = await pull("onemore6", one);
    check("the next day the address pulls again", x.status === 200 && x.j.board.pours.length === 1);
  });
}

// What one address may pull in all, so two days of pulling cannot fill the board either.
{
  const env = makeEnv(new FakeKV());
  const site = "https://yesandeverything.com" + BEER_ROUTE;
  const key = await beerAdminKey(env, Date.now());
  const one = "203.0.113.61", two = "198.51.100.61";
  let n = 0;
  const send = (body, ip) => worker.fetch(new Request(site, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify({ opId: "totals0" + String(++n).padStart(8, "0"), ...body }) }), env).then(async r => ({ status: r.status, j: await r.json() }));
  const pull = (pid, ip, more = {}) => send({ op: "pour", pid, ...more }, ip);
  const reveal = (pid, ip) => send({ op: "reveal", pid, name: "Beer " + pid }, ip);
  const pulled = [];
  let x;
  for (let day = 0; day < 3; day++) await later(day * BEER_SHARE_MS, async () => {
    let ok = 0;
    for (let i = 0; i <= BEER_NEW_POURS; i++) {
      const pid = "day" + day + "n" + String(i).padStart(3, "0");
      x = await pull(pid, one);
      if (x.status !== 200) continue;
      ok++;
      // The last place is pulled, put back and pulled again, which the total must allow.
      if (day === 1 && ok === BEER_TOTALS.pour - BEER_NEW_POURS) {
        await send({ op: "unpour", pid }, two);
        x = await pull(pid + "b", one);
        check("a pour put back gives its place in the total back", x.status === 200 && x.j.changed === true);
        await reveal(pid + "b", one);
      } else await reveal(pid, one);
    }
    pulled.push(ok);
  });
  check("one address stops at its total of pours however many days it takes", pulled.join() === [BEER_NEW_POURS, BEER_TOTALS.pour - BEER_NEW_POURS, 0].join() && BEER_TOTALS.pour < BEER_MAX_POURS && x.status === 400 && !/today|tomorrow/.test(x.j.error) && x.j.board.pours.length === BEER_TOTALS.pour);
  await later(2 * BEER_SHARE_MS, async () => {
    x = await pull("others01", two);
    await reveal("others01", two);
    const y = await pull("admins01", one, { admin: key });
    check("another address and the admin's key still pull", x.j.changed === true && y.status === 200 && y.j.changed === true);
  });
}

// A caller with many addresses cannot fill the plan: a new job counts only when the served page shows it.
{
  const env = makeEnv(new FakeKV());
  const send = (job, ip, value = true) => worker.fetch(new Request("https://yesandeverything.com" + PLAN_ROUTE, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip, "x-plan-pass": "second" }, body: JSON.stringify({ job, field: "done", value }) }), env).then(async r => ({ status: r.status, j: await r.json() }));
  const store = env._planBox.storage;
  const ids = async () => [...(await store.list({ prefix: "j:" })).keys()].join();
  const offline = globalThis.fetch;
  let page = '<article class="job need" id="job-office" data-job="job-office" data-mark="need">', status = 200, reads = [];
  globalThis.fetch = async url => { reads.push(String(url)); return new Response(page, { status }); };
  try {
    const made = [];
    for (let i = 0; i < 5; i++) made.push((await send("job-made-up", "2001:db8:0:" + i + "::1")).status);
    let x = await send("job-offic", "203.0.113.70");
    check("a job the plan page does not show is refused and stores nothing, whatever the address", made.every(c => c === 400) && x.status === 400 && /not on the plan/.test(x.j.error) && (await ids()) === "" && !(await store.list({ prefix: "alljobs:" })).size);
    check("and each refusal counts once against the address's changes, whatever its own headers say", reads.length === 6 && reads.every(u => u === PLAN_PAGE) && (await store.get("r:203.0.113.70")).n === 1);
    x = await send("job-office", "203.0.113.71");
    check("a job the page shows is added, and counted once", x.status === 200 && x.j.jobs["job-office"].done === true && (await store.get("r:203.0.113.71")).n === 1 && (await store.get("new:203.0.113.71")).n === 1);
    reads = [];
    x = await send("job-office", "203.0.113.71", false);
    check("a job already stored changes with no read of the page", x.status === 200 && x.j.jobs["job-office"].done === false && reads.length === 0);
    const lines = pageLines;
    status = 503;
    const down = (await send("job-paint", "203.0.113.72")).status;
    status = 200; page = "<p>Back soon.</p>";
    const bare = (await send("job-deck", "203.0.113.72")).status;
    globalThis.fetch = offline;
    const cut = (await send("job-move", "203.0.113.72")).status;
    check("a page that cannot be read, or shows no job, leaves the counts alone to hold, and says so", [down, bare, cut].join() === "200,200,200" && (await store.get("new:203.0.113.72")).n === 3 && pageLines === lines + 3);
  } finally { globalThis.fetch = offline; }
}

// The plan as it stood before each day's first change is copied out of the object, so a wrecked plan can be put back.
{
  const kvC = new FakeKV();
  const env = makeEnv(kvC);
  const send = (job, field, value, name) => worker.fetch(new Request("https://yesandeverything.com" + PLAN_ROUTE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ job, field, value, name }) }), env).then(r => r.status);
  const store = env._planBox.storage;
  const fire = async () => { store.alarmAt = null; await env._planBox.alarm(); };
  // One o'clock in universal time, so the days below never turn over inside a step.
  const base = Date.parse(new Date().toISOString().slice(0, 10) + "T01:00:00Z") + DAY - Date.now();
  const second = PLAN_COPY + new Date(Date.now() + base + DAY).toISOString().slice(0, 10);
  await later(base, async () => {
    await send("job-office", "done", true, "Jane");
    await send("job-deck-rebuild", "mark", "want", "Donut");
    await fire();
  });
  const firstWrites = kvC.writes;
  await later(base + DAY, async () => {
    await send("job-office", "done", true, "Jane");
    check("a tap that changes nothing makes no copy", !(await store.list({ prefix: "copy:" })).size);
    for (const job of ["job-office", "job-deck-rebuild"]) for (let i = 0; i < 4; i++) await send(job, "done", i % 2 === 0);
    for (let i = 0; i < PLAN_LOG_KEEP; i++) await send("job-deck-rebuild", "done", i % 2 === 0);
    check("nothing is written outside the object while changes land, and an alarm is set", kvC.writes === firstWrites && !!store.alarmAt);
    // The store is down at first: the copy stays set aside, a line says so, and another try is set.
    const lines = [], real = console.error;
    console.error = (...a) => lines.push(a.join(" "));
    try { kvC.put = async () => { throw new Error("the second store is down"); }; await fire(); } finally { console.error = real; delete kvC.put; }
    check("a copy that cannot be written is logged and tried again in an hour", lines.length === 1 && lines[0].includes("the second store is down") && Math.abs(store.alarmAt - Date.now() - PLAN_COPY_RETRY_MS) < 60000 && (await kvC.get(second)) === null);
    await fire();
  });
  const now = [...(await store.list({ prefix: "log:" })).values()];
  const copy = JSON.parse(await kvC.get(second));
  check("a day of wrecking leaves the day's copy with the real ticks, names and log", !now.some(e => e.name) && (await store.get("j:job-office")).done === false
    && copy.jobs["job-office"].done === true && copy.jobs["job-office"].lasts.done.name === "Jane" && copy.jobs["job-deck-rebuild"].mark === "want"
    && copy.log.map(e => [e.seq, e.job, e.name].join(" ")).join() === "1 job-office Jane,2 job-deck-rebuild Donut");
  check("one copy is written a day, and nothing is left waiting", kvC.writes === firstWrites + 1 && !(await store.list({ prefix: "copy:" })).size && !store.alarmAt);
  check("and a copy carries no address", !/203\.0\.113|alljobs|"r:/.test(JSON.stringify(copy)));
  // With no second store bound there is nowhere to copy to, and a change still lands.
  const bare = makeEnv(undefined);
  const r = await worker.fetch(new Request("https://yesandeverything.com" + PLAN_ROUTE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ job: "job-office", field: "done", value: true }) }), bare);
  await bare._planBox.alarm();
  check("with no second store a change still lands and sets nothing aside", r.status === 200 && !(await bare._planBox.storage.list({ prefix: "copy" })).size);
}

// Who pulled a pour is kept under a plain address, and only while that pour can still be put back.
{
  const env = makeEnv(new FakeKV());
  const key = await beerAdminKey(env, Date.now());
  let n = 0;
  const send = body => worker.fetch(new Request("https://yesandeverything.com" + BEER_ROUTE, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.75" }, body: JSON.stringify({ opId: "puller0" + String(++n).padStart(8, "0"), ...body }) }), env).then(r => r.json());
  const puller = async () => ((await env._beer.get("goldens-guzzlers").storage.get("pouredBy")) || {}).pid;
  await send({ op: "pour", pid: "pulled01" });
  await send({ op: "vote", pid: "pulled01", name: "Mike", v: "up" });
  const held = await puller();
  await send({ op: "reveal", pid: "pulled01", name: "Hop Goblin" });
  check("a pour's puller is kept until its reveal, and no longer", held === "pulled01" && (await puller()) === undefined);
  await send({ op: "pour", pid: "pulled02" });
  await send({ op: "edit", pid: "pulled01", name: "Hop Goblins" });
  const other = await puller();
  await send({ op: "edit", pid: "pulled02", name: "Lake Fog" });
  check("a fix that reveals the pour clears it too, and a fix to another pour does not", other === "pulled02" && (await puller()) === undefined);
  await send({ op: "pour", pid: "pulled03" });
  await send({ op: "remove", pid: "pulled03", admin: key, confirm: "DELETE" });
  check("so does deleting the pour", (await puller()) === undefined);
}

// Label reads: a picture that is not one costs nothing, and one address cannot spend the table's day.
{
  const env = makeEnv(new FakeKV());
  const site = "https://yesandeverything.com" + BEER_ROUTE;
  const read = (bytes, ip, type = "image/jpeg") => worker.fetch(new Request(site + "?read=label", { method: "POST", headers: { "content-type": type, "cf-connecting-ip": ip }, body: new Uint8Array(bytes) }), env).then(async r => ({ status: r.status, j: await r.json() }));
  const jpeg = [0xff, 0xd8, 0xff, 0xe0, 1], png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1], webp = [0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1];
  const one = "203.0.113.50", two = "198.51.100.50";
  const junk = [await read([0], one), await read(png, one), await read(jpeg, one, "image/png"), await read(webp.slice(0, 8), one, "image/webp")];
  const store = env._beer.get("goldens-guzzlers").storage;
  const today = () => "reads:" + new Date(Date.now()).toISOString().slice(0, 10);
  check("a body that is not the picture it says it is is refused before anything is counted or kept", junk.every(r => r.status === 400) && (await store.get(today())) === undefined && !(await store.list({ prefix: "snap:" })).size && !(await store.list({ prefix: "a:" })).size && env.AI.calls.length === 0);
  const kinds = [await read(jpeg, two), await read(png, two, "image/png"), await read(webp, two, "image/webp")];
  check("each kind of picture is still read", kinds.every(r => r.status === 200));
  // Held to one universal-time day, so the day's own count does not turn over inside the test.
  const base = Date.parse(new Date().toISOString().slice(0, 10) + "T01:00:00Z") + DAY - Date.now();
  const codes = [];
  let refused;
  for (const hour of [0, 2]) await later(base + hour * IP_WINDOW_MS, async () => {
    for (let i = 0; i < BEER_LABEL_READS; i++) { const r = await read(jpeg, one); codes.push(r.status); if (r.status !== 200) refused = r; }
  });
  await later(base + 2 * IP_WINDOW_MS, async () => {
    check("one address stops at its share of the day's label reads", BEER_LABEL_SHARE < BEER_LABEL_DAY && codes.filter(c => c === 200).length === BEER_LABEL_SHARE && refused.status === 429 && /today/.test(refused.j.error) && !refused.j.snap && (await store.get(today())) === BEER_LABEL_SHARE);
    check("and another address still gets a read", (await read(jpeg, two)).status === 200);
  });

  // The hourly count is kept under the plain address, so one past its hour goes at the next read by anyone.
  await later(base + 4 * IP_WINDOW_MS, async () => {
    await read(jpeg, "198.51.100.51");
    check("a label read clears every address whose hour is over", [...(await store.list({ prefix: "a:" })).keys()].join() === "a:198.51.100.51");
  });

  // An address's share starts over with the table's count, so a read the day before buys no second share.
  const envD = makeEnv(new FakeKV());
  const label = ip => worker.fetch(new Request(site + "?read=label", { method: "POST", headers: { "content-type": "image/jpeg", "cf-connecting-ip": ip }, body: new Uint8Array(jpeg) }), envD).then(r => r.status);
  await later(base, () => label(one));
  let given = 0;
  for (const hour of [23, 24]) await later(base + hour * IP_WINDOW_MS + 1000, async () => {
    for (let i = 0; i < BEER_LABEL_READS; i++) if ((await label(one)) === 200) given++;
  });
  await later(base + 24 * IP_WINDOW_MS + 60000, async () => {
    check("an address's share of label reads starts over with the table's day, not a day after its first read", given === BEER_LABEL_SHARE && (await label(two)) === 200);
  });
}

// A photo leaves with a pour that is put back, and the test board copies none outside itself.
{
  const kvP = new FakeKV(), env = makeEnv(kvP);
  const site = "https://yesandeverything.com" + BEER_ROUTE;
  let n = 0;
  const send = (body, test) => worker.fetch(new Request(site + (test ? "?board=test" : ""), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ opId: "putback" + String(++n).padStart(8, "0"), ...body }) }), env).then(async r => ({ status: r.status, j: await r.json() }));
  const snap = (pid, i, test) => worker.fetch(new Request(site + "?photo=" + pid + (test ? "&board=test" : ""), { method: "POST", headers: { "content-type": "image/jpeg" }, body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, i]) }), env).then(r => r.status);
  const copies = () => [...kvP.m.keys()].filter(k => k.includes(":photo:")).join();
  await send({ op: "pour", pid: "testshot" }, true);
  await snap("testshot", 1, true);
  const served = await worker.fetch(new Request(site + "?board=test&photo=testshot"), env);
  check("a test board photo is served and leaves no copy in the key-value store", served.status === 200 && copies() === "");
  const held = async () => [...(await env._beer.get("goldens-guzzlers").storage.list({ prefix: "photo" })).keys()].join();
  await send({ op: "pour", pid: "backshot" });
  await snap("backshot", 1);
  await snap("backshot", 2);
  const before = await held();
  let x = await send({ op: "unpour", pid: "backshot" });
  check("a pour put back takes its photos with it", before.includes("photo:backshot") && before.includes("photoWas:backshot:") && x.j.board.pours.length === 0 && (await held()) === "");
  const live = env._beer.get("goldens-guzzlers");
  const spares = async () => [...(await live.storage.list({ prefix: "spare:" })).keys()].join();
  const fire = ms => later(ms, async () => { live.storage.alarmAt = null; await live.obj.alarm(); });
  await fire(0);
  check("a spare copy only just written waits for a later scheduled copy, which is set", copies() !== "" && (await spares()) === "spare:backshot" && !!live.storage.alarmAt);
  await fire(BEER_SPARE_MS + 1000);
  check("and that one deletes it", copies() === "" && (await spares()) === "" && !live.storage.alarmAt);
  await send({ op: "pour", pid: "keepshot" });
  await snap("keepshot", 3);
  await send({ op: "vote", pid: "keepshot", name: "Mike", v: "up" });
  x = await send({ op: "unpour", pid: "keepshot" });
  const stays = x.j.changed === false && (await held()) === "photo:keepshot" && copies() === "goldens-guzzlers:live:photo:keepshot";
  const key = (await send({ op: "admin-login", password: TEST_ADMIN_PASSWORD })).j.admin;
  await send({ op: "remove", pid: "keepshot", admin: key, confirm: "DELETE" });
  check("a pour that stays keeps its photo, and so does one the admin removed", stays && (await held()) === "photo:keepshot" && copies() === "goldens-guzzlers:live:photo:keepshot");
  const shown = pid => worker.fetch(new Request(site + "?photo=" + pid), env).then(r => r.status);
  check("but the photo of a pour the admin removed is no longer served", (await shown("keepshot")) === 404);
  const listed = (await worker.fetch(new Request(site + "?view=backups"), env).then(r => r.json())).keys;
  check("and the backups view names no photo", listed.includes("latest") && listed.every(k => k === "latest" || k.startsWith("day:")));
  x = await send({ op: "pour", pid: "keepshot" });
  await snap("keepshot", 9);
  await send({ op: "unpour", pid: "keepshot" });
  check("a stranger cannot pour under a removed pour's id to delete its photo", x.status === 400 && x.j.board.pours.length === 0 && (await held()) === "photo:keepshot" && (await live.storage.get("photo:keepshot")).bytes[4] === 3);
  // A pour put back and pulled again under the same id keeps the copy of its new photo.
  await send({ op: "pour", pid: "twiceshot" });
  await snap("twiceshot", 5);
  await send({ op: "unpour", pid: "twiceshot" });
  await send({ op: "pour", pid: "twiceshot" });
  await snap("twiceshot", 6);
  await fire(BEER_SPARE_MS + 1000);
  check("a pour pulled again under its id keeps its new photo's copy", copies().includes("photo:twiceshot") && (await spares()) === "");
  await send({ op: "unpour", pid: "twiceshot" });
  await fire(BEER_SPARE_MS + 1000);
  // A spare copy that cannot be deleted leaves a line, and is tried again.
  await send({ op: "pour", pid: "failshot" });
  await snap("failshot", 4);
  x = await send({ op: "unpour", pid: "failshot" });
  const lines = [], real = console.error;
  console.error = (...a) => lines.push(a.join(" "));
  try { kvP.delete = async () => { throw new Error("the second store is down"); }; await fire(BEER_SPARE_MS + 1000); } finally { console.error = real; delete kvP.delete; }
  check("a spare copy that cannot be deleted is logged, and another try is set", x.status === 200 && x.j.board.pours.length === 0 && lines.length === 1 && lines[0].includes("failshot") && lines[0].includes("the second store is down") && copies().includes("failshot") && !!live.storage.alarmAt);
  await fire(BEER_SPARE_MS + 1000);
  check("and the next try deletes it", !copies().includes("failshot") && (await spares()) === "");
}

// A photo is served for as long as any year's board has its pour, and a cleared board serves none.
{
  const env = makeEnv(new FakeKV());
  const site = "https://yesandeverything.com" + BEER_ROUTE;
  let n = 0;
  const send = body => worker.fetch(new Request(site, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ opId: "pastpic" + String(++n).padStart(8, "0"), ...body }) }), env).then(async r => ({ status: r.status, j: await r.json() }));
  const snap = pid => worker.fetch(new Request(site + "?photo=" + pid, { method: "POST", headers: { "content-type": "image/jpeg" }, body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]) }), env).then(r => r.status);
  const shown = pid => worker.fetch(new Request(site + "?photo=" + pid), env).then(r => r.status);
  const k = (await send({ op: "admin-login", password: TEST_ADMIN_PASSWORD })).j.admin;
  await send({ op: "pour", pid: "pastshot" });
  await snap("pastshot");
  await send({ op: "reveal", pid: "pastshot", name: "Hop Goblin" });
  await send({ op: "final", on: true, admin: k });
  const next = await send({ op: "newyear", year: 2027, confirm: "new year", admin: k });
  check("a pour on a past year's board still serves its photo", next.j.year === 2027 && next.j.board.pours.length === 0 && (await shown("pastshot")) === 200);
  await send({ op: "pour", pid: "wipeshot" });
  await snap("wipeshot");
  const before = await shown("wipeshot");
  await send({ op: "clear", admin: k, confirm: "DELETE" });
  check("a cleared board's photo is kept and no longer served", before === 200 && (await shown("wipeshot")) === 404 && !!(await env._beer.get("goldens-guzzlers").storage.get("photo:wipeshot")) && (await shown("pastshot")) === 200);
}

// A photo whose spare copy is not written is noted, and a later scheduled copy writes it.
{
  const kvO = new FakeKV(), env = makeEnv(kvO);
  const site = "https://yesandeverything.com" + BEER_ROUTE;
  let n = 0;
  const send = body => worker.fetch(new Request(site, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ opId: "owedpic" + String(++n).padStart(8, "0"), ...body }) }), env).then(async r => ({ status: r.status, j: await r.json() }));
  const snap = (pid, i) => worker.fetch(new Request(site + "?photo=" + pid, { method: "POST", headers: { "content-type": "image/jpeg" }, body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, i]) }), env).then(r => r.status);
  await send({ op: "pour", pid: "owedshot" });
  const live = env._beer.get("goldens-guzzlers");
  const name = pid => "goldens-guzzlers:live:photo:" + pid;
  const copied = pid => { const e = kvO.m.get(name(pid)); return e ? e.value[4] : null; };
  const owed = async () => [...(await live.storage.list({ prefix: "owed:" })).keys()].join();
  const fire = ms => later(ms, async () => { live.storage.alarmAt = null; await live.obj.alarm(); });
  const put = kvO.put.bind(kvO);
  const noPhotos = async (k, v, o) => { if (k.includes(":photo:")) throw new Error("the second store is down"); return put(k, v, o); };
  const lines = [], real = console.error;
  // A check that fails in here still says so.
  console.error = (...a) => (/^FAIL /.test(a[0]) ? real(...a) : lines.push(a.join(" ")));
  try {
    await snap("owedshot", 1);
    check("a spare copy that is written leaves no note", copied("owedshot") === 1 && (await owed()) === "");
    kvO.put = noPhotos;
    await snap("owedshot", 2);
    check("a spare copy that fails is noted", copied("owedshot") === 1 && (await owed()) === "owed:owedshot" && lines.length === 1);
    await fire(0);
    check("one that fails again keeps its note, and another try is set", copied("owedshot") === 1 && (await owed()) === "owed:owedshot" && !!live.storage.alarmAt && lines.length === 2);
    kvO.put = put;
    await fire(0);
    const meta = (kvO.m.get(name("owedshot")) || {}).metadata;
    check("once the store is back the next scheduled copy writes the newest photo", copied("owedshot") === 2 && !!meta && meta.type === "image/jpeg" && (await owed()) === "" && !live.storage.alarmAt);

    const spent = (n, day = new Date().toISOString().slice(0, 10)) => live.storage.put("copies", { day, n });
    await spent(BEER_COPY_WRITES);
    await snap("owedshot", 3);
    await fire(0);
    check("past the day's limit the photo waits with the board's copy", copied("owedshot") === 2 && (await owed()) === "owed:owedshot" && new Date(live.storage.alarmAt).toISOString().slice(0, 10) > new Date().toISOString().slice(0, 10));
    await spent(BEER_COPY_WRITES, "2026-01-01");
    await fire(0);
    check("and its copy is written the next day", copied("owedshot") === 3 && (await owed()) === "");
    await spent(BEER_COPY_WRITES);
    await snap("owedshot", 4);
    await spent(BEER_COPY_WRITES - 2);
    const before = (await live.storage.get("snapAt")) || 0;
    await fire(1000);
    check("the board's copy takes the last of the day's writes before a photo does", (await live.storage.get("snapAt")) !== before && copied("owedshot") === 3 && (await owed()) === "owed:owedshot" && !!live.storage.alarmAt);
    await spent(0);

    // A newer photo that lands while the older one is being copied is never left without its own copy.
    const during = async (at, work) => {
      let go, started;
      const begun = new Promise(r => { started = r; }), gate = new Promise(r => { go = r; });
      let first = true;
      kvO.put = async (k, v, o) => { if (k.includes(":photo:") && first) { first = false; started(); await gate; } return put(k, v, o); };
      const run = fire(at);
      await begun;
      await work();
      go();
      await run;
      kvO.put = put;
    };
    await during(2000, () => snap("owedshot", 5));
    const overlapped = [copied("owedshot"), await owed(), !!live.storage.alarmAt];
    await fire(3000);
    check("a photo sent during an older one's copy is noted again, and its own copy lands", JSON.stringify(overlapped) === JSON.stringify([4, "owed:owedshot", true]) && copied("owedshot") === 5 && (await owed()) === "");

    // A pour put back is owed nothing, and a note with no photo behind it goes.
    kvO.put = noPhotos;
    await send({ op: "reveal", pid: "owedshot", name: "Hop Goblin" });
    const second = await send({ op: "pour", pid: "nextshot" });
    await snap("nextshot", 6);
    const noted = await owed();
    await send({ op: "unpour", pid: "nextshot" });
    check("a pour put back takes its note with it", second.status === 200 && noted === "owed:nextshot" && (await owed()) === "");
    kvO.put = put;
    await live.storage.put("owed:ghostpr1", 1);
    await fire(4000);
    check("a note with no photo behind it is dropped", (await owed()) === "" && copied("ghostpr1") === null);
  } finally { console.error = real; kvO.put = put; }
}

// The board and the photo are saved before the spare copy is written, so a vote that lands during the
// write is kept. This calls the object itself, since the queue above would hold the vote back.
{
  const kvH = new FakeKV(), env = makeEnv(kvH);
  const board = new BeerBoard({ storage: new FakeStorage(), getWebSockets: () => [] }, env);
  const inner = "https://beerboard" + BEER_ROUTE;
  const send = body => board.fetch(new Request(inner, { method: "POST", headers: { "content-type": "application/json", "x-beer-board": "live" }, body: JSON.stringify(body) })).then(r => r.status);
  await send({ op: "pour", opId: "overlap00001", pid: "overpour" });
  let go, started;
  const begun = new Promise(r => { started = r; }), gate = new Promise(r => { go = r; });
  kvH.put = async () => { started(); await gate; };
  const photo = board.fetch(new Request(inner + "?photo=overpour", { method: "PUT", headers: { "content-type": "image/jpeg", "x-beer-board": "live" }, body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]) })).then(r => r.status);
  await begun;
  const vote = await send({ op: "vote", opId: "overlap00002", pid: "overpour", name: "Mike", v: "up" });
  go();
  const landed = await photo;
  const pour = (await board.storage.get("board:2026")).pours[0];
  check("a vote that lands while a photo's spare copy is being written is kept, and so is the photo", landed === 200 && vote === 200 && pour.votes.Mike === "up" && pour.photo > 0);
}

// The digest of an address is worked out before anything stored is read, on both objects.
{
  const subtle = globalThis.crypto.subtle, order = [];
  const watched = () => {
    const store = new FakeStorage();
    for (const call of ["get", "put", "list"]) { const real = store[call].bind(store); store[call] = (...a) => { order.push("storage"); return real(...a); }; }
    return store;
  };
  const firstCall = async (obj, url, body) => {
    order.length = 0;
    const r = await obj.fetch(new Request(url, { method: "POST", headers: { "content-type": "application/json", "x-client-ip": "203.0.113.90" }, body: JSON.stringify(body) }));
    return r.status === 200 && order.includes("storage") && order[0] === "digest" && order.lastIndexOf("digest") === 0;
  };
  subtle.digest = function (...a) { order.push("digest"); return Object.getPrototypeOf(subtle).digest.apply(subtle, a); };
  try {
    check("a plan change digests its address before it reads the store", await firstCall(new PlanState({ storage: watched() }), "https://planstate" + PLAN_ROUTE, { job: "job-office", field: "done", value: true, name: "Jane", set: Date.now() }));
    check("and so does a beer board change", await firstCall(new BeerBoard({ storage: watched(), getWebSockets: () => [] }, makeEnv(new FakeKV())), "https://beerboard" + BEER_ROUTE, { op: "pour", opId: "digestord001", pid: "digpour1" }));
  } finally { delete subtle.digest; }
}

// A night called final is saved whether or not its immediate copy is written.
{
  const kvN = new FakeKV(), env = makeEnv(kvN);
  const site = "https://yesandeverything.com" + BEER_ROUTE;
  const send = body => worker.fetch(new Request(site, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env).then(async r => ({ status: r.status, j: await r.json() })).catch(() => ({ status: 500, j: {} }));
  const k = (await send({ op: "admin-login", password: TEST_ADMIN_PASSWORD })).j.admin;
  await send({ op: "pour", opId: "finalcp00001", pid: "finalpr1" });
  await send({ op: "reveal", opId: "finalcp00002", pid: "finalpr1", name: "Hop Goblin" });
  const live = env._beer.get("goldens-guzzlers");
  live.storage.alarmAt = null;
  const down = async () => { throw new Error("the second store is down"); };
  const lines = [], real = console.error;
  console.error = (...a) => lines.push(a.join(" "));
  let x, asked;
  try {
    kvN.put = down;
    x = await send({ op: "final", opId: "finalcp00003", on: true, admin: k });
    asked = await send({ op: "snapshot", opId: "finalcp00004", admin: k });
  } finally { console.error = real; delete kvN.put; }
  const seen = (await live.storage.get("seen")) || [];
  check("a final night whose copy fails still answers that it was saved", x.status === 200 && x.j.changed === true && x.j.board.final > 0 && seen.includes("finalcp00003"));
  check("the failed copy leaves one line with its reason, and the scheduled copy is set", lines.length === 1 && /final night/.test(lines[0]) && lines[0].includes("the second store is down") && !!live.storage.alarmAt);
  check("a copy asked for on demand still answers an error when it fails", asked.status === 500 && !seen.includes("finalcp00004"));
  live.storage.alarmAt = null;
  await live.obj.alarm();
  const copy = JSON.parse((await kvN.get("goldens-guzzlers:live:latest")) || "{}");
  check("and the scheduled copy then holds the final board", !!copy.boards && copy.boards["2026"].final > 0);

  // A change that lands while the copy is being written keeps its place in the list of changes already made.
  await send({ op: "final", opId: "finalcp00005", on: false, admin: k });
  const put = kvN.put.bind(kvN);
  let go, started;
  const begun = new Promise(r => { started = r; }), gate = new Promise(r => { go = r; });
  kvN.put = async (...a) => { started(); await gate; return put(...a); };
  const straight = body => live.obj.fetch(new Request("https://beerboard" + BEER_ROUTE, { method: "POST", headers: { "content-type": "application/json", "x-beer-board": "live" }, body: JSON.stringify(body) })).then(r => r.status);
  const final = straight({ op: "final", opId: "finalcp00006", on: true, admin: k });
  await begun;
  const pick = await straight({ op: "surprise", opId: "finalcp00007", pid: "finalpr1" });
  go();
  const ids = (await final) === 200 && pick === 200 ? await live.storage.get("seen") : [];
  check("a change that lands during the copy is still known as already made", ids.includes("finalcp00006") && ids.includes("finalcp00007"));
}

// A copied ban moves with the next edit, so one pour renamed over and over bans no trail of beers.
{
  const env = makeEnv(new FakeKV());
  const site = "https://yesandeverything.com" + BEER_ROUTE;
  let n = 0;
  const send = body => worker.fetch(new Request(site, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ opId: "trail00" + String(++n).padStart(8, "0"), ...body }) }), env).then(async r => ({ status: r.status, j: await r.json() }));
  const bans = async () => Object.values((await worker.fetch(new Request(site + "?view=library"), env).then(r => r.json())).marks.banned).map(b => b.name).sort().join();
  const k = (await send({ op: "admin-login", password: TEST_ADMIN_PASSWORD })).j.admin;
  const rename = (name, admin) => send({ op: "edit", pid: "trailpr1", name, ...(admin ? { admin } : {}) });
  await send({ op: "pour", pid: "trailpr1" });
  await send({ op: "reveal", pid: "trailpr1", name: "Bomb" });
  await send({ op: "ban", name: "Bomb", on: true, admin: k });
  for (const name of ["Good", "Third", "Fourth"]) await rename(name);
  check("three renames without the key leave the admin's ban and one copy", (await bans()) === "Bomb,Fourth");
  await rename("Bomb");
  check("going back to the first name leaves the one ban", (await bans()) === "Bomb");
  await rename("Good");
  await send({ op: "ban", name: "Good", on: true, admin: k });
  await rename("Third");
  check("a copied ban the admin then sets by hand survives the next rename", (await bans()) === "Bomb,Good,Third");
  await rename("Fifth", k);
  await rename("Sixth");
  check("a ban the admin's own edit moved is the admin's, and the next rename leaves it", (await bans()) === "Bomb,Fifth,Good,Sixth");
  // Going back and forth between two beers the admin banned must not leave a copy behind on the way.
  await send({ op: "ban", name: "Haze", on: true, admin: k });
  const start = (await bans()).split(",").length;
  for (const from of ["Seventh", "Eighth", "Ninth"]) for (const name of [from, "Bomb", "Haze", from, "Haze"]) await rename(name);
  await rename("Tenth");
  check("nor does a round trip between two banned beers leave a trail", (await bans()) === "Bomb,Fifth,Good,Haze,Tenth" && start === 5);
}

// Two pours passed through one name must not leave a copied ban on a beer neither of them is any more.
{
  const env = makeEnv(new FakeKV());
  const site = "https://yesandeverything.com" + BEER_ROUTE;
  let n = 0;
  const send = body => worker.fetch(new Request(site, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ opId: "twopour" + String(++n).padStart(8, "0"), ...body }) }), env).then(async r => ({ status: r.status, j: await r.json() }));
  const bans = async () => Object.values((await worker.fetch(new Request(site + "?view=library"), env).then(r => r.json())).marks.banned).map(b => b.name).sort().join();
  const k = (await send({ op: "admin-login", password: TEST_ADMIN_PASSWORD })).j.admin;
  const rename = (pid, name) => send({ op: "edit", pid, name });
  for (const [pid, name] of [["twopour1", "Bomb"], ["twopour2", "Clear"]]) {
    await send({ op: "pour", pid });
    await send({ op: "reveal", pid, name });
  }
  await send({ op: "ban", name: "Bomb", on: true, admin: k });
  const seen = [];
  for (const [mid, off] of [["Stray", "Dusk"], ["Second", "Ember"]]) {
    await rename("twopour1", mid);
    await rename("twopour2", mid);
    await rename("twopour1", off);
    seen.push(await bans());
    await rename("twopour2", "Clear");
    await send({ op: "bringback", name: mid, on: false });
    await rename("twopour1", "Bomb");
  }
  check("a copied ban stays while the other pour is still that beer", seen.join(" ") === "Bomb,Stray Bomb,Second");
  check("an edit back brings no copied ban to a beer no pour is any more", (await bans()) === "Bomb");
  // The same when the admin's own edit was the one that put the second pour on that beer.
  await rename("twopour1", "Third");
  await send({ op: "edit", pid: "twopour2", name: "Third", admin: k });
  await rename("twopour1", "Clear");
  const shared = await bans();
  await rename("twopour2", "Clear");
  check("nor does an edit back from the admin's own edit leave one there", shared === "Bomb,Third" && (await bans()) === "Bomb");
  // While another pour is still that beer, the copied ban stays there.
  await send({ op: "pour", pid: "twopour3" });
  await send({ op: "reveal", pid: "twopour3", name: "Open" });
  await rename("twopour2", "Open");
  for (const [pid, name] of [["twopour1", "Bomb"], ["twopour1", "Open"], ["twopour2", "Bomb"], ["twopour3", "Bomb"], ["twopour2", "Dusk"]]) await rename(pid, name);
  await send({ op: "edit", pid: "twopour2", name: "Open", admin: k });
  await rename("twopour2", "Dusk");
  check("but that edit back leaves one on a beer another pour still is", (await bans()) === "Bomb,Open");
}

// The journal reads back past its newest lines, and a flood of changes deletes no young one.
{
  const env = makeEnv(new FakeKV());
  const site = "https://yesandeverything.com" + BEER_ROUTE;
  let n = 0;
  const send = body => worker.fetch(new Request(site, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ opId: "journal" + String(++n).padStart(8, "0"), ...body }) }), env).then(async r => ({ status: r.status, j: await r.json() }));
  const k = (await send({ op: "admin-login", password: TEST_ADMIN_PASSWORD })).j.admin;
  const view = (q = "", key = k) => worker.fetch(new Request(site + "?view=journal" + q, { headers: { "x-beer-admin": key } }), env).then(async r => ({ status: r.status, j: await r.json() }));
  const total = BEER_LOG_SEND + 10;
  for (let i = 0; i < total; i++) await send({ op: "puller", name: i % 2 ? "Bill" : "Mike" });
  const first = (await view()).j.entries, oldest = first[first.length - 1].seq;
  const next = (await view("&before=" + oldest)).j.entries;
  check("the journal's next page holds the ten oldest lines, newest first", first.length === BEER_LOG_SEND && first[0].seq === total && oldest === 11 && next.map(e => e.seq).join() === "10,9,8,7,6,5,4,3,2,1" && next[9].op.op === "puller");
  check("a before that is not digits is ignored", (await view("&before=log")).j.entries[0].seq === total && (await view("&before=-5")).j.entries.length === BEER_LOG_SEND);
  check("a caller without the key still gets no older page", (await view("&before=" + oldest, "")).status === 403);

  const store = env._beer.get("goldens-guzzlers").storage;
  const lay = async (seq, rows) => {
    for (const key of (await store.list({ prefix: "log:" })).keys()) await store.delete(key);
    for (const [i, at] of rows) await store.put("log:" + String(i).padStart(10, "0"), { at, year: 2026, op: { op: "puller" } });
    await store.put("logseq", seq - 1);
    await send({ op: "puller", name: "AJ" });
    return [...(await store.list({ prefix: "log:" })).keys()].map(key => Number(key.slice(4))).join();
  };
  const young = Date.now() - DAY, aged = Date.now() - BEER_LOG_YOUNG_MS - DAY;
  let seq = BEER_LOG_KEEP + 200;
  check("a cut takes an old line past the count and leaves a young one", (await lay(seq, [[1, aged], [2, young], [201, aged]])) === [2, 201, seq].join());
  seq = BEER_LOG_MAX + 200;
  check("the hard stop takes a young line too", BEER_LOG_MAX > BEER_LOG_KEEP * 5 && (await lay(seq, [[200, young], [201, young]])) === [201, seq].join());
}

check("every answer in this test carried both headers" + (unmarked.size ? ", except: " + [...unmarked].join("; ") : ""), unmarked.size === 0);

// The build stamp: a hash of what a deploy uploads, taken here in a scratch copy of the folder.
{
  const home = join(dirname(fileURLToPath(import.meta.url)), ".."), copy = mkdtempSync(join(tmpdir(), "family-votes-hash-"));
  try {
    const parts = ["build-hash.mjs", "src/worker.js", "wrangler.jsonc"];
    const lay = () => { mkdirSync(join(copy, "src"), { recursive: true }); for (const f of parts) copyFileSync(join(home, f), join(copy, f)); };
    const hash = folder => spawnSync(process.execPath, [join(folder, "build-hash.mjs")], { encoding: "utf8" }).stdout.trim();
    const edit = (f, change) => writeFileSync(join(copy, f), change(readFileSync(join(copy, f), "utf8")));
    lay();
    const base = hash(home);
    check("the build hash is sixteen characters and repeats", /^[0-9a-f]{16}$/.test(base) && hash(home) === base && hash(copy) === base);
    for (const f of parts.slice(1)) edit(f, t => t.replace(/\r?\n/g, "\r\n"));
    check("line endings leave the build hash alone", hash(copy) === base);
    for (const f of parts.slice(1)) {
      lay();
      edit(f, t => t + "// edited\n");
      check("an edit to " + f + " changes the build hash", /^[0-9a-f]{16}$/.test(hash(copy)) && hash(copy) !== base);
    }
  } finally {
    rmSync(copy, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (failed) { console.error(failed + " failed"); process.exit(1); }
console.log("family-votes self-test passed");
