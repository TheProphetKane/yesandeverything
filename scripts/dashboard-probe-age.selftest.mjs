// Self-test: the tunnel and credentials chips say "unknown" once their reading is old.
//
//   node scripts/dashboard-probe-age.selftest.mjs
//
// On 2026-12-23 the site's copy of one status file said the tunnel was up with a heartbeat age of
// zero, and the heartbeat behind it was 23 hours old. The chip read the stored flag and nothing else.
//
// The block is cut out of the page between its two markers, so the test reads the code that ships.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE = "dashboard/index.html";
const html = readFileSync(join(root, FILE), "utf8");

let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log("  FAIL  " + what); } };

const start = html.indexOf("(probe-age:start)"), end = html.indexOf("(probe-age:end)");
if (!(start > 0 && end > start)) {
  console.log("  FAIL  the block's two markers are not in " + FILE + ", so there is nothing to test");
  process.exit(1);
}
const page = { fmtAgo: (at) => (at ? "[" + at + "]" : "never") };
vm.createContext(page);
vm.runInContext(html.slice(html.lastIndexOf("/*", start), html.lastIndexOf("/*", end)), page);

const HOUR = 3600000, NOW = Date.parse("2026-12-23T18:24:00Z");
const ago = (hours) => new Date(NOW - hours * HOUR).toISOString();
const chips = (status) => page.probeChips(status, NOW);
const tunnel = (hours, more, top) => chips({ generatedAt: ago(hours), tunnel: { up: true, serverHealthy: true, lastSeen: ago(hours), heartbeatAgeMin: 0, ...more }, ...top })[0];
const auth = (hours, more) => chips({ auth: { ok: true, reason: "ok", checkedAt: ago(hours), ...more } })[0];

for (const h of [0, 1, 4, 5.9]) {
  check(tunnel(h).text === "tunnel up" && tunnel(h).cls === "fresh", "a heartbeat " + h + " hours old reads up");
  check(auth(h).text === "credentials valid" && auth(h).cls === "fresh", "a check " + h + " hours old reads valid");
}
for (const h of [6.1, 23, 400]) {
  check(tunnel(h).text === "tunnel unknown" && tunnel(h).cls === "stalled", "a heartbeat " + h + " hours old reads unknown (" + tunnel(h).text + ")");
  check(auth(h).text === "credentials unknown" && auth(h).cls === "stalled", "a check " + h + " hours old reads unknown (" + auth(h).text + ")");
  check(auth(h, { ok: false }).text === "credentials unknown", "an old failure reads unknown too");
}
check(tunnel(1, { up: false }).text === "tunnel down" && tunnel(1, { serverHealthy: false }).text === "tunnel down", "a fresh reading that says down reads down");
check(auth(1, { ok: false }).text === "credentials failing", "a fresh check that failed reads failing");
// a tunnel that is down stops its heartbeat, so a file written an hour ago still knows it is down
check(tunnel(30, { up: false }, { generatedAt: ago(1) }).text === "tunnel down", "a long outage in a fresh file stays down");
check(tunnel(30, { up: false }).text === "tunnel unknown", "a long outage in an old file is unknown");
check(tunnel(1, { lastSeen: null }).text === "tunnel unknown" && auth(1, { checkedAt: null }).text === "credentials unknown", "a reading with no time is unknown");
check(chips({ tunnel: { up: true, lastSeen: "2026-12-23T18:08:22.1845947Z" } })[0].text === "tunnel up", "the writer's seven-digit fraction of a second parses");
check(tunnel(23).title.includes("[" + ago(23) + "]") && !/minutes old/.test(tunnel(23).title), "the tooltip prints the age worked out now, never the stored one (" + tunnel(23).title + ")");
check(chips({}).length === 0, "a project with neither probe gets no chip");

if (failed) { console.log(failed + " failed"); process.exit(1); }
console.log("  ok    an old tunnel or credentials reading says unknown");
