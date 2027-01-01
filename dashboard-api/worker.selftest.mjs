// Self-test for the dashboard data worker's conditional answers (performance-01).
//
//   node dashboard-api/worker.selftest.mjs
//
// The dashboard refetches every open tab's data once a minute and the usage file
// only grows, so the same bytes crossed the wire sixty times an hour per tab
// whether or not anything had changed. These pin the entity tag's contract,
// including the parts that are easy to get subtly wrong: the browser may hold an
// answer and must ask before using it, the tag is over the value rather than a
// write stamp, and a 304 carries no body.
//
// The store is a stand-in and no network call leaves this file.

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import worker from "./worker.js";

let failures = 0;
const ok = (name, cond) => {
  console.log(`  ${cond ? "ok   " : "FAIL "} ${name}`);
  if (!cond) failures++;
};

// The store hands back the kind of value it is asked for, as the real one does: text unless the
// second argument, a word or an object with a type, names another. A stand-in that always answered
// text would hide a read whose entity tag is the same for every payload.
const KINDS = {
  text: (v) => v,
  json: (v) => JSON.parse(v),
  arrayBuffer: (v) => new TextEncoder().encode(v).buffer,
  stream: (v) => new Blob([v]).stream(),
};
const env = (values) => ({
  DASHBOARD: {
    get: async (k, how) => {
      const kind = (typeof how === "string" ? how : how && how.type) || "text";
      if (!Object.hasOwn(KINDS, kind)) throw new TypeError(`the store has no "${kind}" read`);
      return k in values ? KINDS[kind](values[k]) : null;
    },
  },
});
const get = (headers = {}) => new Request("https://usage.invalid/usage.json", { headers });

const PAYLOAD = JSON.stringify({ days: [{ d: "2026-09-22", in: 1, out: 2 }] });

// --- the first answer carries a tag ------------------------------------------
const first = await worker.fetch(get(), env({ usage: PAYLOAD }));
const tag = first.headers.get("etag");
ok("a plain request answers 200", first.status === 200);
ok("with an entity tag", typeof tag === "string" && tag.startsWith('W/"'));
ok("and the payload intact", (await first.text()) === PAYLOAD);
ok("the browser may hold it and must ask before using it", first.headers.get("cache-control") === "no-cache");
ok("and the tag is exposed to a cross-origin reader",
  (first.headers.get("access-control-expose-headers") || "").includes("ETag"));

// --- the same tag gets a 304 with no body -------------------------------------
{
  const again = await worker.fetch(get({ "if-none-match": tag }), env({ usage: PAYLOAD }));
  ok("the same tag answers 304", again.status === 304);
  ok("with no body", (await again.text()) === "");
  ok("and still says to ask", again.headers.get("cache-control") === "no-cache");
  ok("and repeats the tag", again.headers.get("etag") === tag);
}

// --- a changed payload gets a new tag and the body ----------------------------
{
  const changed = JSON.stringify({ days: [{ d: "2026-09-22", in: 9, out: 9 }] });
  const r = await worker.fetch(get({ "if-none-match": tag }), env({ usage: changed }));
  ok("a changed payload answers 200 even against the old tag", r.status === 200);
  ok("with a different tag", r.headers.get("etag") !== tag);
  ok("and the new payload", (await r.text()) === changed);
}

// --- a rewrite that changed nothing keeps its tag ------------------------------
{
  // The collector rewrites these keys on every run whether or not the contents
  // moved. The tag is over the value, so an identical rewrite is still a 304.
  const r = await worker.fetch(get({ "if-none-match": tag }), env({ usage: PAYLOAD }));
  ok("an identical rewrite does not invalidate the tag", r.status === 304);
}

// --- a stale or garbage tag is ignored ------------------------------------------
{
  const r = await worker.fetch(get({ "if-none-match": 'W/"deadbeefdeadbeef"' }), env({ usage: PAYLOAD }));
  ok("an unknown tag answers the body rather than 304", r.status === 200);
}

// --- the missing-key path is unchanged --------------------------------------------
{
  const r = await worker.fetch(get({ "if-none-match": tag }), env({}));
  ok("a missing key still answers 404, never 304", r.status === 404);
  ok("and a miss is never held", r.headers.get("cache-control") === "no-store");
}

// --- the queue address has one answer, whatever the store holds ---------------------
{
  const ask = (headers = {}) => new Request("https://usage.invalid/queue.json", { headers });
  const rows = JSON.stringify({ items: [{ title: "Feed Princess Donut" }] });
  for (const [what, store] of [["rows", env({ queue: rows })], ["nothing", env({})]]) {
    const r = await worker.fetch(ask(), store);
    ok(`with ${what} in the store, the queue answers 200`, r.status === 200);
    ok("and the private mark alone", (await r.text()) === '{"private":true}');
    ok("open to the dashboard page", r.headers.get("access-control-allow-origin") === "*");
    const queueTag = r.headers.get("etag");
    const again = await worker.fetch(ask({ "if-none-match": queueTag }), store);
    ok("and its own tag answers 304", typeof queueTag === "string" && again.status === 304);
  }
}

// --- the browser's permission request ---------------------------------------------
{
  // A page on another host that sends If-None-Match is asked about first. Drop the header from
  // the answer and the browser refuses every later poll, with no other check here noticing.
  const r = await worker.fetch(new Request("https://usage.invalid/usage.json", {
    method: "OPTIONS",
    headers: { origin: "https://example.invalid", "access-control-request-method": "GET", "access-control-request-headers": "if-none-match" },
  }), env({}));
  const names = (h) => (r.headers.get(h) || "").toLowerCase().split(",").map((s) => s.trim());
  ok("a permission request answers a success", r.ok);
  ok("allows the tag header", names("access-control-allow-headers").includes("if-none-match"));
  ok("allows a GET", names("access-control-allow-methods").includes("get"));
  ok("and allows any site", r.headers.get("access-control-allow-origin") === "*");
}

// --- the build stamp --------------------------------------------------------------
{
  const version = () => new Request("https://usage.invalid/version");
  const r = await worker.fetch(version(), { ...env({}), BUILD_HASH: "abc123" });
  ok("the version route answers the build it was deployed with", r.status === 200 && (await r.json()).build === "abc123");
  ok("and is never cached", r.headers.get("cache-control") === "no-store");
  const bare = await worker.fetch(version(), env({}));
  ok("a Worker deployed without a stamp says so", (await bare.json()).build === "unstamped");
  const hash = () => execFileSync(process.execPath, [fileURLToPath(new URL("./build-hash.mjs", import.meta.url))], { encoding: "utf8" }).trim();
  ok("the source hash is sixteen characters and repeats", /^[0-9a-f]{16}$/.test(hash()) && hash() === hash());
}

console.log(failures === 0 ? "\nselftest passed" : `\nselftest FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
