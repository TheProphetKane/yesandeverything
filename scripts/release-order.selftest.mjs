// Self-test: release.ps1 asks its questions in the order that lets the answers count.
//
//   node scripts/release-order.selftest.mjs
//
// The script is read, never run against this repository. One case runs a copy of it in a scratch
// repository on another branch, with a stand-in for the first thing it would write. The cases
// are faults the script has had:
//   1. a release that could not ship was found out at the push, after its commit;
//   2. a failed live build check ended the script before the design documents were checked;
//   3. a missing gate check printed nothing;
//   4. a file already staged was found only at the push, after the release had rewritten its own files.

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log("  FAIL  " + what); } };

const text = readFileSync(join(here, "release.ps1"), "utf8");
check(!/[^\x00-\x7f]/.test(text), "release.ps1 is plain ASCII, which Windows PowerShell 5.1 needs");
// Comments name these calls too, so only the code lines count.
const code = text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join("\n");
const at = (needle) => code.indexOf(needle);

const canShip = at('"push-to-github.ps1") -CheckOnly');
check(canShip >= 0 && canShip < at("install-hooks.py") && canShip < at("Step 1/6"), "the branch and origin check runs before anything is written");

const gate = at("& $gateCheck"), live = at("check-live-build.mjs\") --commit"), push = at("Step 5/6");
check(gate >= 0 && live >= 0 && gate < live, "the gate check runs before the live build check, which can end the script");
check(gate > push, "the gate check runs after the push");
const gateBlock = code.slice(at("$gateCheck = "), live);
check(/\n\} else \{\n[^\n]*did not run[^\n]*verify\.ps1 is missing[^\n]*-ForegroundColor Red/.test(gateBlock), "a missing verify.ps1 prints a red line");
check(!/\b(throw|exit)\b/.test(gateBlock), "the gate check warns and never ends the release");

const scratch = mkdtempSync(join(tmpdir(), "hub-release-order-"));
try {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|YAE_ALLOW)/i.test(k)));
  const run = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8", env });
  const dir = join(scratch, "repo"), origin = join(scratch, "origin.git");
  mkdirSync(join(dir, "scripts", "hooks"), { recursive: true });
  run("git", ["init", "-q", "--bare", "-b", "main", origin]);
  const git = (...a) => run("git", ["-C", dir, ...a]);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("remote", "add", "origin", origin);
  for (const f of ["release.ps1", "push-to-github.ps1", "git-guard.ps1"]) copyFileSync(join(here, f), join(dir, "scripts", f));
  // The stand-in marks that the release got this far, then fails, so no case goes further.
  writeFileSync(join(dir, "scripts", "hooks", "install-hooks.py"), "import pathlib, sys\npathlib.Path(__file__).with_name('reached').write_text('x')\nsys.exit(1)\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("push", "-q", "origin", "main");
  const release = (...a) => run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(dir, "scripts", "release.ps1"), ...a]);
  const reached = join(dir, "scripts", "hooks", "reached");

  git("checkout", "-q", "-b", "feature");
  const refused = release();
  check(refused.status === 1 && /Refusing to ship from branch feature/.test(refused.stdout) && !existsSync(reached), "a release from another branch stops before it writes\n" + refused.stdout + refused.stderr);
  git("checkout", "-q", "main");
  writeFileSync(join(dir, "other.txt"), "another writer's\n");
  git("add", "other.txt");
  const staged = release();
  check(staged.status === 1 && /Refusing an unscoped commit/.test(staged.stdout) && !existsSync(reached), "an unscoped release over a staged file stops before it writes\n" + staged.stdout + staged.stderr);
  const scoped = release("-Path", "scripts");
  check(scoped.status === 1 && existsSync(reached), "a scoped release over a staged file goes on to its first step\n" + scoped.stdout + scoped.stderr);
  rmSync(reached, { force: true });
  git("rm", "-q", "--cached", "other.txt");
  const allowed = release();
  check(allowed.status === 1 && existsSync(reached), "a release on main in the main folder goes on to its first step\n" + allowed.stdout + allowed.stderr);
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(failed ? `${failed} fault(s) in the release order` : "  ok    the release checks that it can ship first, and reads the gate before the live build check");
process.exit(failed ? 1 : 0);
