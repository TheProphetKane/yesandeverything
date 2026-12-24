// Self-test: a release accounts for the files it rewrites itself and the ones it leaves uncommitted.
//
//   node scripts/release-own-writes.selftest.mjs
//
// The functions are lifted out of release.ps1 and called in a scratch repository, so the release
// itself never runs here. The cases are faults the script has had:
//   1. a page it stamped, or a prose floor it lowered, stayed behind without a word;
//   2. the projection check passed while an older committed status copy stayed live;
//   3. a release of its own rewritten files alone took a release's subject.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "hub-own-writes-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
const run = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8", env });

let failed = 0;
const check = (ok, what, detail) => { if (!ok) { failed++; console.log("  FAIL  " + what + (detail ? "\n        " + detail : "")); } };
const same = (got, want, what) => check(JSON.stringify([...(got || [])].sort()) === JSON.stringify([...want].sort()), what, "got " + JSON.stringify(got) + ", wanted " + JSON.stringify(want));

const release = readFileSync(join(here, "release.ps1"), "utf8");
const specLine = (release.match(/^\s*(\$ownFiles = .*)$/m) || [])[1];
check(specLine, "release.ps1 lists the files it writes itself");
check(/\$changedBefore = [^\n]*\n[^\n]*update-project-pages\.mjs/.test(release), "the record is taken right before the page stamper runs");
check(release.indexOf("Get-OwnWrite $root") > release.indexOf("--ratchet --tighten") && release.indexOf("Get-OwnWrite $root") < release.indexOf("Step 5/6"), "the comparison runs between the ratchet and the push");
check(/\$Path = @\(\$Path\) \+ @\(\$own\.Add\)/.test(release), "the files the release rewrote join the list the push script gets");
const ownLine = (release.match(/^ {4}(\$ownWrite = .*)$/m) || [])[1];
check(ownLine, "every release, scoped or not, lists the clean files it rewrote");
check(release.indexOf("$ownWrite = ") > release.indexOf("--ratchet --tighten") && release.indexOf("$ownWrite = ") < release.indexOf("$Path = @($Path) + @($own.Add)"), "that list is taken after the ratchet and before the scope grows");
const pushes = release.split(/\r?\n/).filter((l) => /^\s*& .*"push-to-github\.ps1"/.test(l));
check(pushes.length === 2 && pushes.every((l) => / -OwnWrite \$ownWrite$/.test(l)) && pushes.filter((l) => / -Path \$Path /.test(l)).length === 1, "the scoped push and the unscoped push both get that list", pushes.join(" | "));

try {
  const dir = join(scratch, "repo");
  mkdirSync(dir);
  const git = (...a) => run("git", ["-C", dir, ...a]);
  const write = (f, text) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), text); };
  git("init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.invalid"], ["core.autocrlf", "true"], ["commit.gpgsign", "false"]]) git("config", k, v);
  const files = [".prose-ratchet.json", "index.html", "sitemap.xml", "projects/a/index.html", "projects/a/design.html", "projects/a/privacy/index.html",
    "status/data/Inside.json", "status/data/Outside.json", "status/data/Same.json", "notes.txt"];
  for (const f of files) write(f, "one\n");
  git("add", "-A");
  git("commit", "-qm", "base");

  const driver = join(scratch, "driver.ps1");
  writeFileSync(driver, `param([string]$Mode, [string]$Repo, [string]$Before, [string]$Scope)
$ErrorActionPreference = "Stop"
. '${join(here, "git-guard.ps1")}'
$ast = [System.Management.Automation.Language.Parser]::ParseFile('${join(here, "release.ps1")}', [ref]$null, [ref]$null)
foreach ($f in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $false)) { Invoke-Expression $f.Extent.Text }
${specLine}
[string[]]$b = @($Before.Split(",") | Where-Object { $_ })
[string[]]$s = @($Scope.Split(",") | Where-Object { $_ })
if ($Mode -eq "before") { $out = @{ list = @(Get-ChangedFile $Repo $ownFiles) } }
if ($Mode -eq "own") { $o = Get-OwnWrite $Repo $ownFiles $b $s; $out = @{ add = @($o.Add); held = @($o.Held) } }
if ($Mode -eq "subject") { $root = $Repo; $changedBefore = $b; ${ownLine || "$ownWrite = @()"}; $out = @{ list = @($ownWrite) } }
if ($Mode -eq "status") { $out = @{ list = @(Get-UnshippedStatus $Repo $s) } }
Write-Output ("RESULT " + (ConvertTo-Json $out -Compress))
`);
  const call = (mode, before = [], scope = []) => {
    const r = run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", driver, "-Mode", mode, "-Repo", dir, "-Before", before.join(",") || ",", "-Scope", scope.join(",") || ","]);
    const line = r.stdout.split(/\r?\n/).find((l) => l.startsWith("RESULT "));
    check(line, "the " + mode + " call answers", (r.stdout + r.stderr).trim());
    return line ? JSON.parse(line.slice(7)) : {};
  };

  // ---- 1. the release's own writes --------------------------------------------------------
  same(call("before").list, [], "a clean tree starts with nothing changed");
  write("index.html", "another session\n");
  const before = call("before").list;
  same(before, ["index.html"], "a page changed before the release is on the record");
  write("index.html", "another session, then stamped\n");
  write(".prose-ratchet.json", "lower\n");
  write("projects/a/index.html", "stamped\n");
  write("projects/a/privacy/index.html", "not a page the stamper writes\n");
  write("notes.txt", "in the scope\n");
  let own = call("own", before, ["notes.txt"]);
  same(own.add, [".prose-ratchet.json", "projects/a/index.html"], "the clean files the release rewrote are added, and an untouched one is not");
  same(own.held, ["index.html"], "a page that was already changed is named and stays out");
  own = call("own", before, ["index.html", "projects/a"]);
  same(own.add, [".prose-ratchet.json"], "a file the scope already covers, by name or by folder, is not added twice");
  same(own.held, [], "a file the scope names is not reported as held back");

  // ---- 3. the list the push script leaves out of the subject ------------------------------
  same(call("subject", before).list, [".prose-ratchet.json", "projects/a/index.html"], "the files the release rewrote are listed for the subject, and one changed by hand before it is not");

  git("rm", "-q", "sitemap.xml");
  same(call("own", before, ["sitemap.xml", "no-such-file.txt"]).held, ["index.html"], "a scope that names a deleted file, or none, is still compared");

  // ---- 2. status copies a scoped release leaves behind ------------------------------------
  write("status/data/Inside.json", "two\n");
  write("status/data/Outside.json", "two\n");
  write("status/data/New.json", "two\n");
  same(call("status", [], ["status/data/Inside.json"]).list, ["status/data/New.json", "status/data/Outside.json"], "changed copies outside the scope are named, and the one inside is not");
  same(call("status", [], ["status"]).list, [], "a scope that covers the folder leaves nothing to name");
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(failed ? `${failed} fault(s) in what a scoped release leaves behind` : "  ok    a scoped release carries the files it rewrote and names the ones it leaves");
process.exit(failed ? 1 : 0);
