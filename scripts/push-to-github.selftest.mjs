// Self-test: push-to-github.ps1 refuses what must never reach the public repository.
//
//   node scripts/push-to-github.selftest.mjs
//
// Each case runs the real script inside a scratch repository whose origin is a bare folder
// beside it, so nothing here reaches a network or this repository. The cases are faults the
// script has had:
//   1. a design document put back at one of its two old paths was committed and pushed;
//   2. a push the origin rejected, with nothing staged, exited 0;
//   3. a line-ending warning from git turned the unmerged-file check off;
//   4. a run from a linked worktree, another branch, or a detached HEAD committed, said done, and
//      shipped nothing;
//   5. a run behind the origin committed first and was rejected after;
//   6. a folder removed with git rm could not go through -Path;
//   7. a push of status copies alone took a release's subject;
//   8. so did a push of status copies with files the release rewrote, the prose floor among them;
//   9. a new file holding a hexadecimal key, or a token saved as UTF-16, was pushed, because the
//      whole-file scan ran before the file was staged;
//  10. a truncated page other than the homepage was pushed;
//  11. a token one waiting commit added and a later one removed was pushed with both;
//  12. a file already staged was refused only after the release had rewritten its own files, and a
//      run stopped after its own staging left the whole tree staged;
//  13. an edit to a tracked file with secret in its name needed an override, and that override let
//      a key inside any staged file through too;
//  14. no run took a message, so a release's commit said only how many files moved;
//  15. the staged gate passed a webhook address on the service's older host name.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "hub-push-"));

// A caller's git variables would point these repositories at the wrong place, and the
// override switches would turn some of the checks off.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|YAE_ALLOW|GUARD_OVERRIDE)/i.test(k)));
const run = (cmd, args, more = {}, cwd) => spawnSync(cmd, args, { encoding: "utf8", env: { ...env, ...more }, cwd });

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
  const pushWith = (more, folder, ...a) => run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(folder, "scripts", "push-to-github.ps1"), ...a], more);
  const pushFrom = (folder, ...a) => pushWith({}, folder, ...a);
  return {
    dir, origin, git, write, pushFrom,
    push: (...a) => pushFrom(dir, ...a),
    pushSet: (more, ...a) => pushWith(more, dir, ...a),
    subject: () => git("log", "-1", "--format=%s").stdout.trim(),
    staged: () => git("diff", "--cached", "--name-only").stdout.trim(),
    // Another machine lands a commit on the origin, and this repository has not fetched it.
    moveOrigin: () => {
      const other = dir + "-other";
      run("git", ["clone", "-q", origin, other]);
      run("git", ["-C", other, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "ahead"]);
      run("git", ["-C", other, "push", "-q", "origin", "main"]);
    },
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

  // ---- 2. a push the origin rejects, with nothing staged and with a commit made ------------
  for (const changed of [false, true]) {
    const r = makeRepo(changed ? "rejected-change" : "rejected");
    writeFileSync(join(r.origin, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    if (changed) r.write("notes.txt", "one\ntwo\nthree\n");
    else r.git("commit", "-q", "--allow-empty", "-m", "mine");
    const out = r.push();
    check(r.remote() !== r.head(), "the scratch origin rejects this push");
    check(out.status !== 0 && out.status !== null, "a push the origin rejects exits non-zero " + (changed ? "after a commit" : "when nothing is staged"), out);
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

  // A webhook address on either host name. The number alone is staged, with no token after it, so
  // the staged gate is the only check that reads it: the whole-file scan asks for the token too.
  for (const host of ["discord", "discordapp"]) {
    const r = makeRepo("hook-address-" + host), before = r.remote();
    r.write("page.txt", "post to https://" + host + ".com/api" + "/webhooks/" + "1234567890\n");
    const out = r.push();
    check(out.status === 1 && r.remote() === before && /content: page\.txt has an added line/.test(out.stdout), `a webhook address on ${host}.com is refused by the staged gate`, out);
  }

  // The shapes only the whole-file scan reads. The made-up values are put together here, so this
  // file never matches the scan itself.
  const hexKey = "api_key: " + "0123456789abcdef".repeat(3) + "\n";
  for (const [kind, body] of [["a hexadecimal key", hexKey], ["a UTF-16 token", Buffer.from("\ufeffghp" + "_" + "A1b2C3d4E5".repeat(4) + "\r\n", "utf16le")]]) {
    for (const scoped of [false, true]) {
      const r = makeRepo((kind.includes("hex") ? "hex" : "wide") + (scoped ? "-scoped" : "")), before = r.remote(), head = r.head();
      r.write("page.txt", body);
      const out = r.push(...(scoped ? ["-Path", "page.txt"] : []));
      check(out.status === 2 && r.remote() === before && r.head() === head && /page\.txt: contents look like a live secret/.test(out.stdout),
        `a new file holding ${kind} is refused before the commit${scoped ? " under -Path" : ""}`, out);
    }
  }

  // The commit hook, run by itself. The index check is a stand-in that always passes, left
  // unstaged, and every sample goes under status/data/, where the prose check is skipped. So the
  // secret scan alone decides the exit code, and the bare commit name below proves that it can be 0.
  {
    const r = makeRepo("hook"), hooks = join(here, "hooks").replace(/\\/g, "/");
    r.write("scripts/check-index-state.py", "raise SystemExit(0)\n");
    const said = (text, more) => {
      r.write("status/data/sample.json", text);
      r.git("add", "status/data/sample.json");
      // Git starts the hook with its own shell and sends what it prints to the error stream.
      return run("git", ["-C", r.dir, "-c", "core.hooksPath=" + hooks, "hook", "run", "pre-commit"], more);
    };
    const lower = said(hexKey), upper = said(hexKey.toUpperCase());
    check(lower.status === 1 && /carries a secret shape/.test(lower.stderr), "the commit hook refuses a hexadecimal key behind a secret name", lower);
    check(upper.status === 1 && /carries a secret shape/.test(upper.stderr), "the commit hook reads that name in capitals too", upper);
    // Three shapes check-secret-exposure.ps1 refuses and the hook once let through.
    const body = "A1b2C3d4E5".repeat(4);
    for (const [kind, text] of [
      ["a provider project key", "key sk-" + "proj-" + body + "\n"],
      ["an older provider key with no second hyphen", "key sk-" + body + "\n"],
      ["a base64 value behind a secret name", "SESSION" + "_SECRET: " + "Ab+/9xYz".repeat(5) + "abc=\n"],
    ]) {
      const out = said(text);
      check(out.status === 1 && /carries a secret shape/.test(out.stderr), "the commit hook refuses " + kind, out);
    }
    const plain = said("built from commit " + "0123456789abcdef".repeat(3).slice(0, 40) + "\n");
    check(plain.status === 0 && !/carries a secret shape/.test(plain.stderr), "the commit hook passes a bare commit name", plain);
    const override = said(hexKey, { GUARD_OVERRIDE: "1" });
    check(override.status === 0 && /carries a secret shape/.test(override.stderr), "GUARD_OVERRIDE=1 lets a secret shape through the commit hook, and the hook still names it", override);
  }

  // ---- 5. a run that cannot ship is refused before it stages or commits --------------------
  for (const from of ["a linked worktree", "a linked worktree on another branch", "another branch", "a detached HEAD"]) {
    const r = makeRepo("from-" + from.replace(/ /g, "-"));
    let folder = r.dir;
    if (from.startsWith("a linked")) {
      folder = r.dir + "-linked";
      // Main can be checked out in one folder at a time, so the main folder steps off it first.
      if (from === "a linked worktree") { r.git("checkout", "-q", "-b", "parked"); r.git("worktree", "add", "-q", folder, "main"); }
      else r.git("worktree", "add", "-q", "-b", "feature", folder);
    } else if (from === "another branch") r.git("checkout", "-q", "-b", "feature");
    else r.git("checkout", "-q", "--detach");
    const at = (...a) => run("git", ["-C", folder, ...a]).stdout.trim();
    const head = at("rev-parse", "HEAD"), before = r.remote();
    writeFileSync(join(folder, "notes.txt"), "one\ntwo\nthree\n");
    for (const args of from === "another branch" ? [[], ["-Path", "notes.txt"], ["-CheckOnly"]] : [["-Path", "notes.txt"]]) {
      const out = r.pushFrom(folder, ...args);
      const how = args.join(" ") || "no arguments";
      check(out.status === 1 && /Refusing to ship/.test(out.stdout), `a run from ${from} is refused (${how})`, out);
      // The end of the path is read inside its sentence, because the linked folder and the folder
      // git keeps for it under .git both hold the main folder's name.
      check(out.stdout.replace(/\\/g, "/").includes("/" + r.dir.replace(/\\/g, "/").split("/").pop() + " and run the script there"), `the refusal from ${from} names the main folder (${how})`, out);
      check(at("rev-parse", "HEAD") === head && at("diff", "--cached", "--name-only") === "" && r.remote() === before,
        `a run from ${from} commits, stages, and pushes nothing (${how})`, out);
    }
  }

  // ---- 6. an origin that has moved is found before the commit ------------------------------
  {
    const r = makeRepo("behind");
    r.moveOrigin();
    const head = r.head(), origin = r.remote();
    r.write("notes.txt", "one\ntwo\nthree\n");
    r.write("other.txt", "another writer's\n");
    r.git("add", "other.txt");
    const out = r.push("-Path", "notes.txt");
    check(out.status === 1 && /pull-safe\.py/.test(out.stdout), "a run behind the origin is refused and names pull-safe.py", out);
    check(r.head() === head && r.remote() === origin && r.staged() === "other.txt", "a run behind the origin makes no commit and leaves the index alone", out);
  }
  {
    const r = makeRepo("unreachable");
    const head = r.head();
    r.git("remote", "set-url", "origin", join(scratch, "no-such-origin.git"));
    r.write("notes.txt", "one\ntwo\nthree\n");
    const out = r.push();
    check(out.status !== 0 && out.status !== null && r.head() === head && r.staged() === "", "a run that cannot read the origin stops before it stages", out);
  }
  {
    const r = makeRepo("check-only");
    const head = r.head();
    r.write("notes.txt", "one\ntwo\nthree\n");
    const out = r.push("-CheckOnly");
    check(out.status === 0 && r.head() === head && r.staged() === "", "-CheckOnly passes on main in the main folder and changes nothing", out);
  }

  // ---- 7. a deletion staged with git rm ----------------------------------------------------
  {
    const r = makeRepo("deletion");
    r.write("old/a.txt", "a\n");
    r.write("old/b.txt", "b\n");
    r.git("add", "old");
    r.git("commit", "-qm", "old");
    r.git("push", "-q", "origin", "main");
    r.git("rm", "-rq", "old");
    r.write("other.txt", "another writer's\n");
    r.git("add", "other.txt");
    const refused = r.push();
    const advice = refused.stdout.indexOf("release.ps1 -Path"), all = refused.stdout.indexOf("push-to-github.ps1 -All");
    check(refused.status === 1 && advice >= 0 && all > advice && /skips the release checks/.test(refused.stdout), "the unscoped refusal offers the release script first and says what -All skips", refused);
    const before = r.head();
    const typo = r.push("-Path", "odl");
    check(typo.status !== 0 && typo.status !== null && r.head() === before, "a mistyped path still exits non-zero", typo);
    const out = r.push("-Path", "old");
    check(out.status === 0 && r.remote() === r.head() && r.head() !== before && r.served("old/a.txt").status !== 0, "a staged folder deletion ships under -Path", out);
    check(r.staged() === "other.txt" && r.served("other.txt").status !== 0, "another writer's staged file stays staged", out);
  }

  // ---- 8. the subject of a push that carries only status copies and a release's own files ---
  {
    const r = makeRepo("status-subject");
    const skip = JSON.parse(readFileSync(join(here, "everything-version-skip.json"), "utf8")).skipSubjectsStartingWith;
    r.write("status/data/Everything.json", "{}\n");
    let out = r.push("-Path", "status/data/Everything.json");
    check(out.status === 0 && r.subject() === "status: public copies published from canonical (Everything)", `a status copy alone takes the status subject, got "${r.subject()}"`, out);
    check(skip.some((s) => r.subject().startsWith(s)), "the version rule passes over that subject");
    r.write("status/data/Everything.json", "{ }\n");
    r.write("index.html", "<html>\nchanged\n</html>\n");
    out = r.push();
    check(out.status === 0 && r.subject() === "yae: update 2 files", `a status copy with a page keeps the release subject, got "${r.subject()}"`, out);

    // The files a release rewrites itself. The floor counts without being named, because one an
    // aborted run lowered was already changed when the next run started.
    r.write("projects/a/index.html", "<html>\none\n</html>\n");
    r.git("add", "projects");
    r.git("commit", "-qm", "a page");
    const passed = (what, want, o) => check(o.status === 0 && r.remote() === r.head() && r.subject() === want && skip.some((s) => want.startsWith(s)), `${what}, got "${r.subject()}"`, o);
    r.write("status/data/Everything.json", "{  }\n");
    r.write(".prose-ratchet.json", "{}\n");
    passed("a status copy with the prose floor takes the status subject and names the copy", "status: public copies published from canonical (Everything)", r.push());
    r.write(".prose-ratchet.json", "{ }\n");
    passed("the prose floor alone takes the status subject", "status: public copies published from canonical (bookkeeping only)", r.push("-Path", ".prose-ratchet.json"));
    r.write("status/data/Everything.json", "{   }\n");
    r.write("projects/a/index.html", "<html>\nstamped\n</html>\n");
    passed("a status copy with a page the release stamped takes the status subject", "status: public copies published from canonical (Everything)", r.push("-OwnWrite", "projects/a/index.html"));
    r.write("status/data/Everything.json", "{    }\n");
    r.write("projects/a/index.html", "<html>\nstamped again\n</html>\n");
    r.write("index.html", "<html>\nedited by hand\n</html>\n");
    out = r.push("-OwnWrite", "projects/a/index.html");
    check(out.status === 0 && r.subject() === "yae: update projects/a" && r.git("status", "--porcelain").stdout === "", `a page edited by hand keeps the release subject beside a stamped one, got "${r.subject()}"`, out);
    r.write("projects/a/index.html", "<html>\nedited by hand\n</html>\n");
    out = r.push();
    check(out.status === 0 && r.subject() === "yae: update projects/a", `a project page nobody named as stamped keeps the release subject, got "${r.subject()}"`, out);
  }

  // ---- 9. a page that lost its end, here and in the deploy workflow ------------------------
  {
    const flow = readFileSync(join(here, "..", ".github", "workflows", "deploy-pages.yml"), "utf8").replace(/\r\n/g, "\n");
    const guard = (/\n( +\$pages = @\(git [\s\S]*?)\n\n/.exec(flow) || [, ""])[1];
    check(guard !== "", "the deploy workflow checks a list of pages");
    const file = join(scratch, "guard.ps1");
    writeFileSync(file, '$ErrorActionPreference = "Stop"\n' + guard + "\nexit 0\n");
    const deploy = (r) => run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file], {}, r.dir);

    const r = makeRepo("cut-page");
    r.write("status/index.html", "<html>\nwhole\n</html>\n\n\n\n\n");
    let out = r.push();
    check(out.status === 0 && deploy(r).status === 0, "whole pages pass the push and the deploy", out);
    const before = r.remote();
    r.write("status/index.html", "<html>\ncut");
    out = r.push();
    check(out.status === 1 && r.remote() === before && r.staged() === "" && /status\/index\.html/.test(out.stdout), "a tracked page with no end is refused by name", out);
    out = deploy(r);
    check(out.status === 1 && /status\/index\.html/.test(out.stdout), "the deploy refuses that page by name", out);
    r.write("status/index.html", "<html>\nmended\n</html>\n");
    r.write("new/index.html", "<html>\ncut");
    out = r.push();
    check(out.status === 1 && r.remote() === before && /new\/index\.html/.test(out.stdout), "a new page with no end is refused", out);
    out = r.push("-Path", "status/index.html");
    check(out.status === 0 && r.remote() === r.head() && r.head() !== before, "a new page outside the scope stops nothing", out);
  }

  // ---- 10. a token that only the waiting commits still hold ----------------------------------
  {
    const token = "ghp" + "_" + "A1b2C3d4E5".repeat(4);
    for (const [shape, body] of [["plain", "key " + token + "\n"], ["UTF-16", Buffer.from("\ufeffkey " + token + "\r\n", "utf16le")], ["behind plus signs", "++ b/x.example\n" + token + "\n"]]) {
      const r = makeRepo("history-" + shape.replace(/ /g, "-")), before = r.remote();
      r.write("page.txt", body);
      r.git("add", "page.txt");
      r.git("commit", "-qm", "adds it");
      const named = r.git("rev-parse", "--short", "HEAD").stdout.trim();
      r.write("page.txt", "clean\n");
      r.git("commit", "-qam", "takes it out");
      r.write("notes.txt", "one\ntwo\nthree\n");
      const head = r.head(), out = r.push();
      check(out.status === 2 && r.remote() === before && r.head() === head && r.staged() === "", `a token (${shape}) that a later commit removed is refused, and nothing is staged`, out);
      check(out.stdout.includes(`commit ${named}, page.txt: `) && !(out.stdout + out.stderr).includes(token), `the refusal names the commit and the file and never the token (${shape})`, out);
    }
    const r = makeRepo("history-clean");
    r.write("page.txt", "plain\n");
    r.write("config.example", token + "\n");
    r.git("add", "-A");
    r.git("commit", "-qm", "waiting");
    const out = r.push();
    check(out.status === 0 && r.remote() === r.head(), "a clean waiting commit with a template beside it is pushed", out);
  }

  // ---- 11. a file already staged is found by -CheckOnly, and a stopped run leaves the index empty
  {
    const r = makeRepo("staged-early"), head = r.head(), before = r.remote();
    r.write("other.txt", "another writer's\n");
    r.git("add", "other.txt");
    let out = r.push("-CheckOnly");
    check(out.status === 1 && /Refusing an unscoped commit/.test(out.stdout) && r.staged() === "other.txt" && r.head() === head && r.remote() === before, "-CheckOnly refuses an unscoped run over a staged file and changes nothing", out);
    out = r.push("-CheckOnly", "-Path", "notes.txt");
    check(out.status === 0 && r.staged() === "other.txt", "-CheckOnly passes a scoped run over a staged file", out);
  }
  for (const [what, body, code] of [["the staged gate", "key sk-" + "ant-" + "A1b2C3d4E5".repeat(4) + "\n", 1], ["the whole-file scan", hexKey, 2]]) {
    const r = makeRepo("undo-" + code), head = r.head();
    r.write("page.txt", body);
    r.write("notes.txt", "one\ntwo\nthree\n");
    const out = r.push();
    check(out.status === code && r.head() === head && r.staged() === "", `an unscoped run stopped by ${what} leaves the index empty`, out);
    check(readFileSync(join(r.dir, "notes.txt"), "utf8") === "one\ntwo\nthree\n", `the edits stay on the disk after ${what} stops the run`);
  }
  {
    const r = makeRepo("undo-hook");
    const hook = join(r.dir, ".git", "hooks", "pre-commit");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    r.write("notes.txt", "one\ntwo\nthree\n");
    let out = r.push();
    check(out.status === 1 && r.staged() === "", "an unscoped run whose commit is refused leaves the index empty", out);
    r.write("other.txt", "another writer's\n");
    r.git("add", "other.txt");
    out = r.push("-Path", "notes.txt");
    check(out.status === 1 && r.staged().split(/\s+/).includes("other.txt"), "a scoped run whose commit is refused keeps another writer's staged file", out);
  }

  // ---- 12. the word shapes read new names only, and a name's override passes no content -------
  {
    const r = makeRepo("words");
    r.write("scripts/check-webhook-names.ps1", "# one\n");
    r.git("add", "-A");
    r.git("commit", "-qm", "a tracked name");
    r.git("push", "-q", "origin", "main");
    r.write("scripts/check-webhook-names.ps1", "# two\n");
    let out = r.push();
    check(out.status === 0 && r.remote() === r.head(), "an edit to a tracked file with a word shape in its name ships with no override", out);
    const before = r.remote();
    r.write("my-secret.txt", "plain\n");
    out = r.push();
    check(out.status === 1 && r.remote() === before && /filename: my-secret\.txt/.test(out.stdout), "a new file with a word shape in its name is refused", out);
    out = r.push("-Path", "my-secret.txt");
    check(out.status === 1 && r.remote() === before, "a new file with a word shape in its name is refused under -Path", out);
    r.git("restore", "--staged", ".");
    // The signed web token shape, which no other check here reads.
    r.write("page.txt", "eyJ" + "A1b2C3d4E5".repeat(3) + "." + "A1b2C3d4E5".repeat(2) + "\n");
    out = r.pushSet({ YAE_ALLOW_SECRET_SHAPE: "1" });
    check(out.status === 1 && r.remote() === before && /YAE_ALLOW_SECRET_CONTENT/.test(out.stdout), "the override for a name does not pass a token inside a file", out);
    out = r.pushSet({ YAE_ALLOW_SECRET_CONTENT: "1" });
    check(out.status === 1 && r.remote() === before, "the override for content does not pass a name", out);
    out = r.pushSet({ YAE_ALLOW_SECRET_SHAPE: "1", YAE_ALLOW_SECRET_CONTENT: "1" });
    check(out.status === 0 && r.remote() === r.head() && r.head() !== before, "both overrides together pass both", out);
    r.write("server.pem", "plain\n");
    r.git("add", "-A");
    r.git("commit", "-qm", "tracked");
    r.git("push", "-q", "origin", "main");
    r.write("server.pem", "plainer\n");
    out = r.push();
    check(out.status === 1 && /filename: server\.pem/.test(out.stdout), "an edit to a tracked key file is still refused", out);
  }

  // ---- 13. the message a run is given ---------------------------------------------------------
  {
    const r = makeRepo("message");
    const sent = (what, want, o) => check(o.status === 0 && r.remote() === r.head() && r.subject() === want, `${what}, got "${r.subject()}"`, o);
    const given = 'Beer board: the "late pour" list opens, and the caf\u00e9 card keeps its caption';
    r.write("notes.txt", "one\n");
    sent("a message is the subject, with its quotes and its accent", given, r.push("-Message", given));
    r.write("notes.txt", "two\n");
    r.write("other.txt", "not in the scope\n");
    sent("a scoped run takes one too", "Notes: the second draft", r.push("-Path", "notes.txt", "-Message", " Notes: the second draft "));
    check(r.git("status", "--porcelain").stdout.trim() === "?? other.txt", "a scoped run with a message commits only what the scope names");
    r.write("notes.txt", "three\n");
    sent("a blank message leaves the composed subject", "yae: update 1 file", r.push("-Path", "notes.txt", "-Message", " "));
    r.write("status/data/Everything.json", "{}\n");
    let out = r.push("-Path", "status/data/Everything.json", "-Message", "One card reads right");
    sent("a status copy alone keeps the subject the version rule passes over", "status: public copies published from canonical (Everything)", out);
    check(/The message was not used/.test(out.stdout), "that run says the message was not used", out);
    r.write("notes.txt", "four\n");
    const head = r.head();
    out = r.push("notes.txt", "other.txt");
    check(out.status !== 0 && out.status !== null && r.head() === head && r.staged() === "", "a second path typed without a comma is refused, not taken for the message", out);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(failed ? `${failed} fault(s) in the push guards` : "  ok    the push guards refuse a design document, a push that cannot ship, an unmerged file, a cut page, and a secret in a new file or a waiting commit");
process.exit(failed ? 1 : 0);
