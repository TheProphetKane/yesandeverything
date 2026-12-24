// Self-test for check-index-state.py.
//
//   node scripts/check-index-state.selftest.mjs
//
// Works in a scratch repository. The commit hook calls the check with --concluding, and it once
// refused the commit that finishes a cherry-pick whose conflict was already resolved and staged.

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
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

const repo = mkdtempSync(join(tmpdir(), "yae-index-state-"));
const git = (...args) => spawnSync("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.com",
  "-c", "commit.gpgsign=false", "-c", "core.hooksPath=none", "-c", "core.editor=true", ...args], { encoding: "utf8" });
const must = (...args) => {
  const r = git(...args);
  if (r.status !== 0) throw new Error("git " + args.join(" ") + ": " + r.stderr);
};
const check = (...args) => {
  const r = spawnSync("python", [join(HERE, "check-index-state.py"), "--repo", repo, ...args], { encoding: "utf8" });
  return { status: r.status, out: (r.stdout + r.stderr).trim() };
};
const page = join(repo, "page.txt");
const data = join(repo, "status", "data", "Alpha.json");
const commit = (text, message) => { writeFileSync(page, text); must("add", "-A"); must("commit", "-q", "-m", message); };

try {
  must("init", "-q", "-b", "main");
  mkdirSync(dirname(data), { recursive: true });
  writeFileSync(data, "{}\n");
  commit("one\n", "one");
  must("checkout", "-q", "-b", "side");
  commit("side\n", "side");
  must("checkout", "-q", "main");
  commit("main\n", "main");

  let r = check("--concluding");
  ok(r.status === 0, "a clean repository passes", r.out);

  // cherry-pick and merge stop on the same conflict and are held to the same rule.
  for (const [verb, start, head] of [
    ["cherry-pick", ["cherry-pick", "side"], "CHERRY_PICK_HEAD"],
    ["merge", ["merge", "side"], "MERGE_HEAD"],
  ]) {
    ok(git(...start).status !== 0, `the ${verb} stops on its conflict`);
    r = check("--concluding");
    ok(r.status === 1 && /unmerged index entry: page\.txt/.test(r.out) && r.out.includes(head),
      `an unmerged ${verb} is refused with --concluding`, r.out);

    writeFileSync(page, "both\n");
    must("add", "page.txt");
    r = check("--concluding");
    ok(r.status === 0, `a resolved and staged ${verb} passes with --concluding`, `exit ${r.status}: ${r.out}`);
    r = check();
    ok(r.status === 1 && r.out.includes(head), `a ${verb} left there is reported without the flag`, `exit ${r.status}: ${r.out}`);

    writeFileSync(data, "<<<<<<< HEAD\n{}\n");
    r = check("--concluding");
    ok(r.status === 1 && /conflict marker at status\/data\/Alpha\.json:1/.test(r.out), `a marker left in the data stops the ${verb}`, r.out);
    writeFileSync(data, "{}\n");
    must(verb, "--abort");
  }

  // A rebase stops with the picked commit's own marker set, and stays refused.
  ok(git("rebase", "side").status !== 0, "the rebase stops on its conflict");
  writeFileSync(page, "both\n");
  must("add", "page.txt");
  r = check("--concluding");
  ok(r.status === 1 && /rebase-merge/.test(r.out), "a rebase in progress is still refused with --concluding", `exit ${r.status}: ${r.out}`);
} finally {
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
}

if (failed) { console.log("\nselftest FAILED: " + failed); process.exit(1); }
console.log("\nselftest passed");
