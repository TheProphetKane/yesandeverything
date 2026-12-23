// Self-test: push-to-github.ps1 refuses what must never reach the public repository.
//
//   node scripts/push-to-github.selftest.mjs
//
// Each case runs the real script inside a scratch repository whose origin is a bare folder
// beside it, so nothing here reaches a network or this repository. The cases are faults the
// script has had:
//   1. a design document put back at one of its two old paths was committed and pushed;
//   2. a push the origin rejected, with nothing staged, exited 0;
//   3. a line-ending warning from git turned the unmerged-file check off.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "hub-push-"));

// A caller's git variables would point these repositories at the wrong place, and the
// override switch would turn one of the checks off.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|YAE_ALLOW)/i.test(k)));
const run = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8", env });

let failed = 0;
const check = (ok, what, r) => {
  if (ok) return;
  failed++;
  console.log("  FAIL  " + what);
  if (r) console.log(`        exit ${r.status}\n` + (r.stdout + r.stderr).trim().split(/\r?\n/).slice(-8).map((l) => "        " + l).join("\n"));
};

function makeRepo(name) {
  const dir = join(scratch, name), origin = dir + "-origin.git";
  mkdirSync(join(dir, "scripts"), { recursive: true });
  run("git", ["init", "-q", "--bare", "-b", "main", origin]);
  const git = (...a) => run("git", ["-C", dir, ...a]);
  git("init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.invalid"], ["core.autocrlf", "true"], ["commit.gpgsign", "false"]]) git("config", k, v);
  git("remote", "add", "origin", origin);
  for (const f of ["push-to-github.ps1", "git-guard.ps1", "check-secret-exposure.ps1"]) copyFileSync(join(here, f), join(dir, "scripts", f));
  copyFileSync(join(here, "..", ".gitattributes"), join(dir, ".gitattributes"));
  const write = (f, text) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), text); };
  write("index.html", "<html>\nline\n</html>\n");
  write("CNAME", "yesandeverything.com\n");
  write("notes.txt", "one\ntwo\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("push", "-q", "origin", "main");
  return {
    dir, origin, git, write,
    push: (...a) => run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(dir, "scripts", "push-to-github.ps1"), ...a]),
    head: () => git("rev-parse", "HEAD").stdout.trim(),
    remote: () => run("git", ["-C", origin, "rev-parse", "main"]).stdout.trim(),
    served: (f) => run("git", ["-C", origin, "show", "main:" + f]),
  };
}

try {
  // ---- 0. an ordinary change still ships --------------------------------------------------
  {
    const r = makeRepo("plain");
    r.write("index.html", "<html>\nchanged\n</html>\n");
    const out = r.push();
    check(out.status === 0 && r.remote() === r.head() && /changed/.test(r.served("index.html").stdout), "an ordinary change is committed and pushed", out);
    const again = r.push();
    check(again.status === 0, "a second run with nothing to commit exits 0", again);
    r.git("commit", "-q", "--allow-empty", "-m", "waiting");
    const waiting = r.push();
    check(waiting.status === 0 && r.remote() === r.head(), "a commit already waiting is pushed when nothing is staged", waiting);
  }

  // ---- 1. neither design document comes back ----------------------------------------------
  for (const path of ["hordes/index.html", "brackish-rising/index.html"]) {
    for (const [shape, body] of [["the old gate page", "var PASSWORD = 'made-up';\nvar ENCODED = 'AAAA';"], ["any other page", "var a = 1;"]]) {
      const r = makeRepo(path.split("/")[0] + (shape.startsWith("the") ? "-gate" : "-page"));
      const before = r.remote();
      r.write(path, `<html><script>${body}</` + "script></html>\n");
      const out = r.push();
      check(out.status === 1 && r.remote() === before, `${shape} at ${path} is refused, and nothing reaches the origin`, out);
    }
  }

  // ---- 2. a rejected push with nothing staged ---------------------------------------------
  {
    const r = makeRepo("rejected"), other = join(scratch, "other");
    run("git", ["clone", "-q", r.origin, other]);
    run("git", ["-C", other, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "ahead"]);
    run("git", ["-C", other, "push", "-q", "origin", "main"]);
    r.git("commit", "-q", "--allow-empty", "-m", "mine");
    const out = r.push();
    check(r.remote() !== r.head(), "the scratch origin is ahead, so this push cannot land");
    check(out.status !== 0 && out.status !== null, "a push the origin rejects exits non-zero when nothing is staged", out);
  }

  // ---- 3. unmerged files, with and without a line-ending warning --------------------------
  for (const warn of [false, true]) {
    const r = makeRepo(warn ? "conflict-warned" : "conflict");
    r.write("index.html", "<html>\nstashed\n</html>\n");
    r.git("stash");
    r.write("index.html", "<html>\ncommitted\n</html>\n");
    r.git("commit", "-qam", "c");
    r.git("push", "-q", "origin", "main");
    r.git("stash", "pop");
    if (warn) r.write("notes.txt", "one\r\ntwo\r\nthree\r\n");
    const diff = r.git("diff", "--name-only", "--diff-filter=U");
    check(diff.stdout.trim() === "index.html", "the scratch index.html is unmerged");
    check(/warning/.test(diff.stderr) === warn, "git " + (warn ? "warns" : "says nothing") + " about line endings in this case");
    const before = r.remote();
    const out = r.push("-Path", "index.html");
    check(out.status === 1 && r.remote() === before && !/<<<<<<</.test(r.served("index.html").stdout),
      "an unmerged index.html is refused" + (warn ? " while git warns about line endings" : ""), out);
  }

  // ---- 4. a provider key in a new file, which the scan of tracked files cannot see yet ----
  for (const kind of ["ant", "proj"]) {
    const r = makeRepo("key-" + kind), before = r.remote();
    r.write("page.txt", "key sk-" + kind + "-" + "A1b2C3d4E5".repeat(4) + "\n");
    const out = r.push();
    check(out.status === 1 && r.remote() === before, `a new file holding an sk-${kind} key is refused`, out);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(failed ? `${failed} fault(s) in the push guards` : "  ok    the push guards refuse a design document, a rejected push, an unmerged file, and a provider key");
process.exit(failed ? 1 : 0);
