// Self-test: a write that stopped halfway leaves nothing a release would publish.
//
//   node scripts/release-path.selftest.mjs
//
// The status writers write <name>.json.tmp first and rename it over the card. A run stopped between
// the two leaves the .tmp in a folder the site serves, and the push script adds every changed file.
// The ignore file is what keeps it out, so this reads the ignore file two ways: it asks git about the
// paths in this repository, and it runs a wide add in a scratch repository that holds a copy of it.
// Nothing here uses the network, and nothing is written in this repository.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
let failed = 0, ran = 0;
const check = (ok, what) => { ran++; if (!ok) { failed++; console.log("  FAIL  " + what); } };
const git = (cwd, ...args) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env });

// The leftovers of a stopped write, one per folder a writer uses, and the files beside them that ship.
const LEFT = ["status/data/Anything.json.tmp", "dashboard/data/usage.json.tmp", "work/data/usage.json.tmp"];
const SHIPS = ["status/data/Anything.json", "dashboard/data/usage.json"];

// 1. Asked of this repository. check-ignore exits 0 for an ignored path and 1 for one that is not.
for (const path of LEFT) check(git(root, "check-ignore", "-q", "--no-index", path).status === 0, `${path} is ignored here`);
for (const path of SHIPS) check(git(root, "check-ignore", "-q", "--no-index", path).status === 1, `${path} is not ignored here`);

// 2. A wide add in a scratch repository under the same ignore file stages the cards and no leftover.
const scratch = mkdtempSync(join(tmpdir(), "hub-path-"));
try {
  check(git(scratch, "init", "-q", "-b", "main").status === 0, "a scratch repository starts");
  copyFileSync(join(root, ".gitignore"), join(scratch, ".gitignore"));
  for (const path of [...LEFT, ...SHIPS]) {
    mkdirSync(dirname(join(scratch, path)), { recursive: true });
    writeFileSync(join(scratch, path), "{}\n");
  }
  check(git(scratch, "add", "-A").status === 0, "the wide add runs");
  const staged = git(scratch, "diff", "--cached", "--name-only").stdout.split(/\r?\n/).filter(Boolean);
  for (const path of LEFT) check(!staged.includes(path), `a wide add leaves ${path} out`);
  for (const path of SHIPS) check(staged.includes(path), `a wide add takes ${path}`);
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

if (failed) { console.log(`release-path self-test: ${failed} of ${ran} checks failed`); process.exit(1); }
console.log(`release-path self-test: all ${ran} checks passed`);
