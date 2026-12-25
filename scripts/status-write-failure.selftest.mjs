// Self-test: a failed status write marks the card stale and leaves the release able to go on.
//
//   node scripts/status-write-failure.selftest.mjs
//
// Runs scripts/record-status-write-failure.ps1 on a scratch folder. The projector is the real
// one where this machine has it, loaded with both of its folders pointed at the scratch ones;
// a run without it uses a stand-in that copies the file. Neither touches the real folders.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "hub-status-"));
const REAL = "X:/PortfolioOps/scripts/project-status.py";

// The path and the backslashes stand for what a real error carries and the card must not.
const ERROR = "Access to the path 'C:\\Users\\somebody\\Everything.json' is denied.";
const CARD = {
  project: "Everything", version: "abc1234", lastReleaseMessage: "caf\u00e9 page",
  audit: { lastRunAt: "2026-01-02T03:04:05Z" },
  barRaise: { actions: [], closedLog: [{ id: "one", deep: { deeper: { deepest: ["kept"] } } }] },
  stale: false, staleReason: null, tags: ["static-site"],
};

let failed = 0;
const check = (ok, what, r) => {
  if (ok) return;
  failed++;
  console.log("  FAIL  " + what + (r ? `\n        exit ${r.status} ${(r.stdout + r.stderr).trim().slice(-600)}` : ""));
};

let n = 0;
function world(text) {
  const dir = join(scratch, "w" + n++), canon = join(dir, "canon"), pub = join(dir, "pub");
  mkdirSync(canon, { recursive: true });
  mkdirSync(pub);
  if (text !== null) writeFileSync(join(canon, "Everything.json"), text);
  const wrapper = join(dir, "projector.py");
  writeFileSync(wrapper, existsSync(REAL)
    ? `import importlib.util, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("projector", ${JSON.stringify(REAL)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.CANON, m.PUB, m.NEVER = ${JSON.stringify(canon)}, ${JSON.stringify(pub)}, set()
sys.exit(m.main(sys.argv[1:]))
`
    : `import shutil, sys, filecmp
a, b = ${JSON.stringify(join(canon, "Everything.json"))}, ${JSON.stringify(join(pub, "Everything.json"))}
if "--check" in sys.argv: sys.exit(0 if filecmp.cmp(a, b, False) else 1)
shutil.copyfile(a, b)
`);
  const python = (...a) => spawnSync("python", [wrapper, ...a], { encoding: "utf8" });
  const record = (projector) => spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
    join(here, "record-status-write-failure.ps1"), "-Message", ERROR, ...(projector ? ["-Projector", projector] : [])],
    { encoding: "utf8", env: { ...process.env, EVERYTHING_STATUS_DIR: canon } });
  return { dir, canon, pub, wrapper, python, record, read: (d) => readFileSync(join(d, "Everything.json"), "utf8") };
}

try {
  // ---- 1. the release's own path: flag the card, refresh the public copy, go on -----------
  {
    const w = world(JSON.stringify(CARD, null, 2) + "\n");
    w.python("Everything");
    check(w.python("--check").status === 0, "the scratch copies agree before the failure");
    const r = w.record(w.wrapper);
    check(r.status === 0, "the release may go on", r);
    const after = JSON.parse(w.read(w.canon)), shown = JSON.parse(w.read(w.pub));
    check(after.stale === true, "stale is the boolean true");
    check(typeof after.staleReason === "string" && after.staleReason.length > 0, "the card carries a reason");
    check(!/[\\/]|somebody|denied/.test(after.staleReason), "the reason is a fixed sentence with nothing from the error in it: " + after.staleReason);
    check(r.stdout.includes("somebody"), "the error itself is on the console", r);
    const rest = ({ stale, staleReason, ...x }) => JSON.stringify(x);
    check(rest(after) === rest(CARD), "every other field is as it was");
    check(shown.stale === true && shown.staleReason === after.staleReason, "the public copy carries the same flag");
    const c = w.python("--check");
    check(c.status === 0, "Step 4's comparison passes afterwards", c);
    check(readdirSync(w.canon).join() === "Everything.json", "no temporary file is left behind: " + readdirSync(w.canon));
  }

  // ---- 2. the scratch switch alone never reaches the real projector -----------------------
  {
    const w = world(JSON.stringify(CARD));
    const r = w.record();
    check(r.status === 0 && JSON.parse(w.read(w.canon)).stale === true && readdirSync(w.pub).length === 0, "a scratch run with no projector writes the canonical copy only", r);
  }

  // ---- 3. nothing to flag: stop, change nothing, and say what failed first ----------------
  for (const [what, text] of [["does not parse", '{"project": "Everything", "barRaise": {'], ["is empty", ""], ["is missing", null]]) {
    const w = world(text);
    writeFileSync(join(w.pub, "Everything.json"), "the public copy");
    const r = w.record(w.wrapper);
    check(r.status === 1 && r.stdout.includes("somebody"), `a canonical file that ${what} stops the release and names the first error`, r);
    check(text === null ? readdirSync(w.canon).length === 0 : w.read(w.canon) === text && readdirSync(w.canon).length === 1, `a canonical file that ${what} is left untouched`);
    check(w.read(w.pub) === "the public copy", `the public copy is left alone when the canonical file ${what}`);
  }

  // ---- 4. the projection fails too ---------------------------------------------------------
  {
    const w = world(JSON.stringify(CARD)), broken = join(w.dir, "broken.py");
    writeFileSync(broken, "import sys\nsys.exit(3)\n");
    const r = w.record(broken);
    check(r.status === 1 && r.stdout.includes("somebody"), "a projection that fails stops the release and names the first error", r);
  }

  // ---- 5. the release calls it -------------------------------------------------------------
  {
    const release = readFileSync(join(here, "release.ps1"), "utf8");
    check(/"record-status-write-failure\.ps1"\) -Message "\$_"\s*\n\s*if \(\$LASTEXITCODE -ne 0\) \{ exit 1 \}/.test(release), "release.ps1 calls the script and stops when it says to");
    check(!/staleReason/.test(release), "release.ps1 writes no stale reason of its own");

    // The second write, after the push. The real lines run in a scratch folder with stand-ins: a
    // writer that throws or not, a record script, and a python that notes what it was asked for.
    const from = release.indexOf("    try {", release.indexOf("Step 5, after the push")), to = release.indexOf('    Write-Host ""', from);
    const block = from < 0 || to < 0 ? "" : release.slice(from, to);
    check(/publish-status\.py/.test(block), "the write after the push and its publish are found in release.ps1");
    for (const [what, writer, record, want] of [
      ["works", "'write' >> $log", "'record' >> $log", "write,publish"],
      ["throws", "throw 'made up'", "'record ' + $Message >> $log; exit 1", "record made up,publish"],
      ["throws and the card cannot be marked", "throw 'made up'", "throw 'again'", "publish"],
    ]) {
      const dir = join(scratch, "after" + n++);
      mkdirSync(dir);
      const log = "$log = Join-Path $PSScriptRoot 'log.txt'\n";
      writeFileSync(join(dir, "write-dashboard-status.ps1"), log + writer + "\n");
      writeFileSync(join(dir, "record-status-write-failure.ps1"), "param([string]$Message)\n" + log + record + "\n");
      writeFileSync(join(dir, "driver.ps1"), '$ErrorActionPreference = "Stop"\n$here = $PSScriptRoot\n' + log
        + "function python { if (\"$args\" -match 'publish-status\\.py Everything$') { 'publish' >> $log }; $global:LASTEXITCODE = 0 }\n" + block + "\nexit 0\n");
      const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(dir, "driver.ps1")], { encoding: "utf8" });
      const did = existsSync(join(dir, "log.txt")) ? readFileSync(join(dir, "log.txt")).toString("utf8").replace(/[^\x20-\x7e\n]/g, "").trim().split(/\n+/).join(",") : "";
      check(r.status === 0 && did === want, `when the write after the push ${what}, the steps are ${want}; got ${did}`, r);
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(failed ? `${failed} fault(s) in recording a failed status write` : "  ok    a failed status write flags both copies of the card and the release goes on");
process.exit(failed ? 1 : 0);
