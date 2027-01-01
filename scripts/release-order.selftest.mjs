// Self-test: release.ps1 asks its questions in the order that lets the answers count.
//
//   node scripts/release-order.selftest.mjs
//
// The script is read, never run against this repository. A copy of it runs in a scratch repository,
// with a stand-in for the first thing it would write that always stops it there. Two later pieces
// are lifted out and run alone: the loop over the self-tests, on made-up ones, and the push. The
// cases are faults the script has had:
//   1. a release that could not ship was found out at the push, after its commit;
//   2. a failed live build check ended the script before the design documents were checked;
//   3. a missing gate check printed nothing;
//   4. a file already staged was found only at the push, after the release had rewritten its own files;
//   5. a comment gave the push the wrong step number, and three stood above a step they do not explain;
//   6. a self-test that failed stopped the release with what it had printed thrown away;
//   7. the release took no message, so its commit said only how many files moved;
//   8. it committed an older status copy the publisher had held back, over the newer one on origin.
// One more case guards a fault it has not had: a push the origin refuses must end the release.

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

const cards = at('publish-status.py" --check');
check(cards > canShip && cards < at("install-hooks.py") && cards < at("Step 1/6"), "the status cards are compared with origin before anything is written");

const gate = at("& $gateCheck"), live = at("check-live-build.mjs\") --commit"), push = at("Step 5/6");
check(gate >= 0 && live >= 0 && gate < live, "the gate check runs before the live build check, which can end the script");
check(gate > push, "the gate check runs after the push");
const gateBlock = code.slice(at("$gateCheck = "), live);
check(/\n\} else \{\n[^\n]*did not run[^\n]*verify\.ps1 is missing[^\n]*-ForegroundColor Red/.test(gateBlock), "a missing verify.ps1 prints a red line");
check(!/\b(throw|exit)\b/.test(gateBlock), "the gate check warns and never ends the release");

// The first code line under each comment that gives a reason is the heading of the step it explains.
const under = (mark) => (text.split(mark)[1] || "").split("\n").slice(1).find((l) => !/^\s*#/.test(l)) || "";
for (const [mark, step] of [["architecture-01", "2.3"], ["security-02", "2.4"], ["security-03", "2.5"]]) {
  check(under(mark).includes(`==== Step ${step}/6`), `the reason marked ${mark} stands right above step ${step}`);
}
const pushStep = (code.match(/==== Step (\d)\/6: push /) || [])[1];
check([...text.matchAll(/Step ([\d.]+) push/g)].every((m) => m[1] === pushStep), `a comment that names the push's step says ${pushStep}`);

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
  for (const f of ["release.ps1", "push-to-github.ps1", "git-guard.ps1", "check-secret-exposure.ps1"]) copyFileSync(join(here, f), join(dir, "scripts", f));
  // The stand-in marks that the release got this far, then fails, so no case goes further.
  writeFileSync(join(dir, "scripts", "hooks", "install-hooks.py"), "import pathlib, sys\npathlib.Path(__file__).with_name('reached').write_text('x')\nsys.exit(1)\n");
  // The real publisher reads the live repositories, so the copy asks a stand-in that prints what a
  // case wrote for it, and exits as told.
  const copy = join(dir, "scripts", "release.ps1"), asks = 'python "X:\\PortfolioOps\\scripts\\publish-status.py" --check';
  const publisher = join(scratch, "publisher.py"), answer = join(scratch, "answer.json");
  check(text.split(asks).length === 2, "release.ps1 asks the publisher once, read only");
  writeFileSync(copy, text.replace(asks, () => `python "${publisher}" --check`));
  writeFileSync(publisher, "import json, pathlib, sys\na = json.loads(pathlib.Path(__file__).with_name('answer.json').read_text())\nprint('\\n'.join(a['lines']))\nsys.exit(a['exit'])\n");
  const says = (exit, ...lines) => writeFileSync(answer, JSON.stringify({ exit, lines }));
  says(0, "same     Jars.json            origin serves the projection");
  mkdirSync(join(dir, "status", "data"), { recursive: true });
  for (const f of ["Jars", "Lids"]) writeFileSync(join(dir, "status", "data", f + ".json"), "{}\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("push", "-q", "origin", "main");
  const script = (file, ...a) => run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file, ...a]);
  const release = (...a) => script(join(dir, "scripts", "release.ps1"), ...a);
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
  const loose = release("scripts", "other.txt");
  check(loose.status !== 0 && !existsSync(reached), "a second path typed without a comma stops the release before it writes\n" + loose.stdout + loose.stderr);
  const allowed = release();
  check(allowed.status === 1 && existsSync(reached), "a release on main in the main folder goes on to its first step\n" + allowed.stdout + allowed.stderr);

  // What the publisher says about each card, and whether the release goes on to its first step.
  const goes = () => { rmSync(reached, { force: true }); const r = release(); return { on: existsSync(reached), said: r.stdout + r.stderr, status: r.status }; };
  const lids = join(dir, "status", "data", "Lids.json");
  writeFileSync(lids, '{"older": true}\n');
  for (const action of ["behind", "upstream", "newer"]) {
    says(1, "same     Jars.json            origin serves the projection", `${action.padEnd(8)} Lids.json            the reason`);
    const r = goes();
    check(r.status === 1 && !r.on && /Refusing to ship: origin serves a newer copy/.test(r.said) && new RegExp(`${action} +Lids\\.json +the reason`).test(r.said) && !/Jars\.json/.test(r.said) && /project-status\.py --all/.test(r.said),
      `an older copy of a card that is "${action}" stops the release before it writes, and is named\n` + r.said);
  }
  says(1, "publish  Lids.json            origin differs from the projection");
  let r = goes();
  check(r.on, "a card that is only waiting to be published stops nothing\n" + r.said);
  says(0, "behind   Jars.json            the reason", "publish  Lids.json            origin differs from the projection");
  r = goes();
  check(r.on, "a card that is behind, whose copy here nobody changed, stops nothing\n" + r.said);
  says(1, "newer    Everything.json      the reason");
  r = goes();
  check(!r.on && /newer +Everything\.json/.test(r.said), "Everything.json stops it unchanged, because the release rewrites that one\n" + r.said);
  for (const [exit, line] of [[1, "publish: FAILED, could not compare PortfolioOps with its upstream"], [1, "FLAG     Jars.json carries private: 1, which is neither true nor false."], [2, "same     Jars.json            origin serves the projection"]]) {
    says(exit, line);
    r = goes();
    check(r.status === 1 && !r.on && r.said.includes(line) && /could not compare the status cards with origin/.test(r.said), `a publisher that gives no answer (exit ${exit}) stops it and shows what it printed\n` + r.said);
  }
  git("checkout", "-q", "--", "status");
  rmSync(reached, { force: true });

  // Each piece runs under the release's own parameters, with the scripts folder it is given.
  const lift = (pattern) => (text.match(pattern) || ["", ""])[1];
  const params = lift(/^(param\([\s\S]*?^\))$/m);
  const loop = lift(/^( {4}foreach \(\$t in @\([\s\S]*?^ {4}\)\) \{[\s\S]*?^ {4}\})$/m);
  // The push, with everything up to the line that reads which commit went out, so the lines that
  // read the push's exit code are in the piece.
  const ship = lift(/Step 5\/6[^\n]*\n([\s\S]*?)^ {4}\$pushedCommit = /m);
  check(params && loop && ship, "the parameters, the self-test loop, and the push are found in release.ps1");
  const piece = (name, folder, body, end = "exit $LASTEXITCODE") => {
    writeFileSync(join(scratch, name), `${params}\n$ErrorActionPreference = "Stop"\n$here = '${folder}'\n$ownWrite = @()\n${body}\n${end}\n`);
    return (...a) => script(join(scratch, name), ...a);
  };

  const made = join(scratch, "made-up", "scripts");
  mkdirSync(made, { recursive: true });
  writeFileSync(join(made, "full.selftest.mjs"), 'console.log("  ok    every jar is full");\n');
  writeFileSync(join(made, "lids.selftest.mjs"), 'console.log("  FAIL  one jar has no lid");\nprocess.exit(1);\n');
  const list = '@("scripts\\full.selftest.mjs", "scripts\\lids.selftest.mjs", "scripts\\full.selftest.mjs")';
  const stopped = piece("loop.ps1", made, loop.replace(/@\([\s\S]*?^ {4}\)/m, () => list))();
  check(stopped.status === 1 && /FAIL {2}one jar has no lid\s+Aborting release: scripts\\lids\.selftest\.mjs failed/.test(stopped.stdout), "what a failed self-test printed is shown above the line that names it\n" + stopped.stdout + stopped.stderr);
  check(stopped.stdout.split("scripts\\full.selftest.mjs").length === 2 && !/every jar is full/.test(stopped.stdout), "a self-test that passes takes one line, and none runs after a failure\n" + stopped.stdout + stopped.stderr);

  // Ends on 0, as the release does, so only the release's own lines can report a failed push.
  const push5 = piece("push.ps1", join(dir, "scripts"), ship, "exit 0");
  const subject = () => run("git", ["-C", origin, "log", "-1", "--format=%s", "main"]).stdout.trim();
  for (const [given, ...scope] of [['Beer board: the "late pour" list opens by itself'], ["Notes: the second draft", "-Path", "notes.txt"]]) {
    writeFileSync(join(dir, "notes.txt"), given + "\n");
    const shipped = push5("-Message", given, ...scope);
    check(shipped.status === 0 && subject() === given, `the message is the commit's subject on the origin${scope.length ? " under -Path" : ""}, got "${subject()}"\n` + shipped.stdout + shipped.stderr);
  }
  const before = subject();
  mkdirSync(join(origin, "hooks"), { recursive: true });
  writeFileSync(join(origin, "hooks", "pre-receive"), "#!/bin/sh\necho no room on the shelf\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(dir, "notes.txt"), "a third draft\n");
  const turned = push5("-Message", "Notes: the third draft");
  check(turned.status !== 0 && /no room on the shelf/.test(turned.stdout + turned.stderr) && subject() === before, `a push the origin refuses ends the release with a failure, got exit ${turned.status}\n` + turned.stdout + turned.stderr);
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(failed ? `${failed} fault(s) in the release order` : "  ok    the release checks that it can ship first, shows what a failed self-test printed, sends its message, and reads the gate before the live build check");
process.exit(failed ? 1 : 0);
