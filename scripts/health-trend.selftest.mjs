// Self-test for health-trend.py, and for the workflow that runs it.
//
//   node scripts/health-trend.selftest.mjs
//
// Copies the script into a temp tree with one status card. A damaged health-trend.json once read
// as an empty series, and the run then wrote a single day over ninety. A finding's age is pinned
// too: it once read one day too high on a row written after noon. A card that could not be read once
// dropped its project from the day's row without a word.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const ok = (cond, what, detail) => {
  if (cond) { console.log("  ok    " + what); return; }
  failed++;
  console.log("  FAIL  " + what + (detail ? "\n        " + detail : ""));
};

const row = (d) => ({ d, projects: { Alpha: { health: 80 } } });
const SERIES = JSON.stringify({ generatedAt: "2026-01-02T00:00:00Z", days: 2, rows: [row("2026-01-01"), row("2026-01-02")] }, null, 2) + "\n";

// seed: the text of health-trend.json before the run, or null for no file.
const trend = (seed, ...args) => {
  const tree = mkdtempSync(join(tmpdir(), "yae-health-trend-"));
  try {
    for (const d of ["scripts", "status/data", "dashboard/data"]) mkdirSync(join(tree, d), { recursive: true });
    copyFileSync(join(HERE, "health-trend.py"), join(tree, "scripts", "health-trend.py"));
    writeFileSync(join(tree, "status/data/Alpha.json"), JSON.stringify({ barRaise: { health: 81, openFindings: [] } }));
    const out = join(tree, "dashboard/data/health-trend.json");
    if (seed !== null) writeFileSync(out, seed);
    const run = spawnSync("python", [join(tree, "scripts", "health-trend.py"), ...args], { encoding: "utf8" });
    return { status: run.status, out: (run.stdout + run.stderr).trim(), text: existsSync(out) ? readFileSync(out, "utf8") : null };
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
};

const fresh = trend(null);
ok(fresh.status === 0 && fresh.text && JSON.parse(fresh.text).rows.length === 1, "an absent file starts a one-day series", `exit ${fresh.status}: ${fresh.out}`);

const grown = trend(SERIES);
const days = grown.text ? JSON.parse(grown.text).rows.map((r) => r.d) : [];
ok(grown.status === 0 && days.length === 3 && days[0] === "2026-01-01", "today's row is added to the days already there", `exit ${grown.status}: ${grown.out}`);

for (const [what, seed] of [
  ["a cut-off file", SERIES.slice(0, 120)],
  ["an empty file", ""],
  ["a file with no list of rows", '{ "days": 2 }\n'],
  ["a file that is a bare list", "[]\n"],
]) {
  for (const args of [[], ["--backfill"]]) {
    const g = trend(seed, ...args);
    ok(g.status === 1 && g.text === seed && /git restore/.test(g.out),
      `${what} stops the ${args.length ? "backfill" : "run"}, is left as it was, and the message says how to restore it`, `exit ${g.status}: ${g.out}`);
  }
}

// An unreadable card: the same day's entry is kept, the row is saved, and the run fails by name.
{
  const tree = mkdtempSync(join(tmpdir(), "yae-health-trend-"));
  try {
    for (const d of ["scripts", "status/data", "dashboard/data"]) mkdirSync(join(tree, d), { recursive: true });
    copyFileSync(join(HERE, "health-trend.py"), join(tree, "scripts", "health-trend.py"));
    const out = join(tree, "dashboard/data/health-trend.json");
    const card = (id, health) => writeFileSync(join(tree, "status/data", id + ".json"), JSON.stringify({ barRaise: { health } }));
    const run = () => {
      const r = spawnSync("python", [join(tree, "scripts", "health-trend.py")], { encoding: "utf8" });
      const rows = JSON.parse(readFileSync(out, "utf8")).rows;
      return { status: r.status, out: (r.stdout + r.stderr).trim(), rows, last: rows[rows.length - 1] };
    };
    writeFileSync(out, JSON.stringify({ rows: [{ d: "2026-01-01", projects: { Alpha: { health: 10 }, Beta: { health: 20 }, Gamma: { health: 30 } } }] }));
    card("Alpha", 81);
    card("Beta", 62);
    const good = run();
    ok(good.status === 0 && good.last.projects.Beta.health === 62, "two good cards write two entries and exit clean", `exit ${good.status}: ${good.out}`);

    card("Alpha", 82);
    for (const [what, text] of [["cut", '{"barRaise": {"hea'], ["bare-list", "[]"]]) {
      writeFileSync(join(tree, "status/data/Beta.json"), text);
      const bad = run();
      ok(bad.last.projects.Beta && bad.last.projects.Beta.health === 62, `a ${what} card keeps the entry the day already had`, bad.out);
      ok(bad.last.projects.Alpha.health === 82 && bad.rows.length === 2, `the good card beside a ${what} one is still saved`, bad.out);
      ok(bad.status === 1 && /Beta\.json could not be read/.test(bad.out) && !/Alpha/.test(bad.out), `the run fails and names the ${what} card alone`, `exit ${bad.status}: ${bad.out}`);
    }

    // Gamma has an entry on an older day only, and that number must not be dated today.
    writeFileSync(join(tree, "status/data/Gamma.json"), "");
    const none = run();
    ok(none.status === 1 && !("Gamma" in none.last.projects) && /Gamma\.json could not be read/.test(none.out), "an entry from an earlier day is never carried into today", `exit ${none.status}: ${none.out}`);
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

// One day, one age: the row is rewritten through the day, so the hour of the last run must not show.
{
  const probe = `
import importlib.util, json, sys
from datetime import datetime
spec = importlib.util.spec_from_file_location("health_trend", sys.argv[1])
ht = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ht)
def age(seen, *at):
    st = {"barRaise": {"openFindings": [{"firstSeen": s} for s in seen]}}
    return ht.entry(st, datetime(*at, tzinfo=ht.CENTRAL))["oldestOpen"]
hours = [(9, 0, 0), (21, 0, 0), (23, 59, 59)]
print(json.dumps({
    "days": [age(["2026-12-10", "2026-12-15"], 2026, 12, 17, *h) for h in hours],
    "late": [age(["2026-12-11T03:00:00Z"], 2026, 12, 17, *h) for h in hours],
    "clock": [age(["2026-10-30"], 2026, 11, 2, *h) for h in hours],
    "ahead": age(["2026-12-18"], 2026, 12, 17, 9, 0, 0),
    "none": age([], 2026, 12, 17, 9, 0, 0),
}))
`;
  const run = spawnSync("python", ["-", join(HERE, "health-trend.py")], { encoding: "utf8", input: probe });
  const got = run.status === 0 ? JSON.parse(run.stdout) : {};
  const same = (list, n) => Array.isArray(list) && list.length === 3 && list.every((v) => v === n);
  const said = run.stdout + run.stderr;
  ok(same(got.days, 7), "a finding's age is the same at nine in the morning, nine at night and the last second of the day", said);
  ok(same(got.late, 7), "a first-seen time given in universal time counts from its Central date", said);
  ok(same(got.clock, 3), "the day the clocks go back adds nothing to the age", said);
  ok(got.ahead === 0 && got.none === null, "a finding dated ahead is zero days old, and no findings is no age", said);
}

// The workflow: a stopped health step lets the usage files go out, and the run still ends red.
{
  const yml = readFileSync(join(HERE, "..", ".github", "workflows", "sync-dashboard-data.yml"), "utf8").replace(/\r\n/g, "\n");
  const steps = yml.split(/\n(?=      - )/).slice(1);
  const at = (re) => steps.findIndex((s) => re.test(s));
  const health = at(/run: python3 scripts\/health-trend\.py/);
  const publish = at(/name: Commit and push only if the payload actually moved/);
  const red = at(/if: always\(\) && steps\.health\.outcome == 'failure'/);
  ok(health >= 0 && /id: health\n/.test(steps[health]) && /continue-on-error: true/.test(steps[health]) && publish > health,
    "a stopped health step does not hold back the usage files");
  ok(red === steps.length - 1 && red > publish && /exit 1/.test(steps[red]), "the last step turns the run red when the health step stopped");

  // The fetched payload is written out indented. The step's own script runs here on a one-line copy.
  const fetch = steps[at(/name: Fetch the live usage payload/)] || "";
  const body = (fetch.match(/<<'PY'\n([\s\S]*?)\n\s*PY(?:\n|$)/) || [, ""])[1].replace(/^ {10}/gm, "");
  const tree = mkdtempSync(join(tmpdir(), "yae-sync-usage-"));
  try {
    mkdirSync(join(tree, "dashboard/data"), { recursive: true });
    const payload = { generatedAt: "2026-12-01T00:00:00Z", note: "café", projects: { Alpha: { cost: 1.5, daily: [{ d: "2026-12-01", input: 12345678901 }] } } };
    writeFileSync(join(tree, "live.json"), JSON.stringify(payload), "utf8");
    const run = spawnSync("python", ["-"], { cwd: tree, encoding: "utf8", input: body.replace("/tmp/usage.json", "live.json") });
    const out = join(tree, "dashboard/data/usage.json");
    const text = existsSync(out) ? readFileSync(out, "utf8") : "";
    ok(body !== "" && run.status === 0 && text === JSON.stringify(payload, null, 2) + "\n",
      "a one-line live payload is written indented, with the same data and its letters unescaped", `exit ${run.status}: ${run.stderr}`);
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

if (failed) { console.log("\nselftest FAILED: " + failed); process.exit(1); }
console.log("\nselftest passed");
