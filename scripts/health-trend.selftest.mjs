// Self-test for health-trend.py, and for the workflow that runs it.
//
//   node scripts/health-trend.selftest.mjs
//
// Copies the script into a temp tree with one status card. A damaged health-trend.json once read
// as an empty series, and the run then wrote a single day over ninety.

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
