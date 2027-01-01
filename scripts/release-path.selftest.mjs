// Self-test: a release publishes no leftover of a stopped write and no local report.
//
//   node scripts/release-path.selftest.mjs
//
// The status writers write <name>.json.tmp first and rename it over the card. A run stopped between
// the two leaves the .tmp in a folder the site serves, and the push script adds every changed file.
// The page stampers do the same through atomic-write.mjs, which ends the name in .tmp-<process number>.
// Reports written into docs stay local too, in markdown and as the page rendered from it.
// The ignore file is what keeps them out, so this reads the ignore file two ways: it asks git about the
// paths in this repository, and it runs a wide add in a scratch repository that holds a copy of it.
// The ignore file and the handler annex are public, so each says where private files live and stops there.
// Nothing here uses the network, and nothing is written in this repository.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
let failed = 0, ran = 0;
const check = (ok, what) => { ran++; if (!ok) { failed++; console.log("  FAIL  " + what); } };
const git = (cwd, ...args) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env });

// The leftovers of a stopped write, one per folder a writer uses, and the files beside them that ship.
const STOPPED = ["status/data/Anything.json.tmp", "dashboard/data/usage.json.tmp", "work/data/usage.json.tmp",
  "projects/anything/index.html.tmp-4242", "dashboard/index.html.tmp-4242"];
// One report of each kind the ignore file names, held in both forms, and a picture rendered for a look.
const REPORTS = ["docs/CANONICAL_AUDIT-2026-12-31", "docs/CANONICAL_AUDIT-HUB-2026-12-31", "docs/BAR_RAISE-2026-12-31",
  "docs/drift-fixes-2026-12-31", "docs/drift-fix-2026-12-31", "docs/digest-2026-12-31",
  "docs/DASHBOARD-IMPROVEMENTS-2026-12-31", "docs/IMPROVEMENTS-anything-2026-12-31",
  "docs/TRUNCATION_INVESTIGATION-2026-12-31", "docs/WORK_INVENTORY-2026-12-31", "docs/HUB-PROPOSAL-anything"];
// The work queue, its feed and its backups, and the cards of private projects.
const PRIVATE = [".work-queue.json", ".work-queue-archive.json", "dashboard/data/queue.json", ".work-queue.json.bak-1",
  ".work-queue.json.bak.1", "status/data/Skylight.json", "status/data/Counselor.json", "status/data/backlog-trend.json"];
const LEFT = [...STOPPED, ...PRIVATE, ...REPORTS.flatMap((name) => [`${name}.md`, `${name}.html`]), "docs/proofs/anything.png"];
const SHIPS = ["status/data/Anything.json", "dashboard/data/usage.json", "projects/anything/index.html",
  "docs/HANDLER_ANNEX.md", "docs/HOUSE-PLAN-MAIN.md"];

// 1. Asked of this repository. check-ignore exits 0 for an ignored path and 1 for one that is not.
for (const path of LEFT) check(git(root, "check-ignore", "-q", "--no-index", path).status === 0, `${path} is ignored here`);
for (const path of SHIPS) check(git(root, "check-ignore", "-q", "--no-index", path).status === 1, `${path} is not ignored here`);

// 2. A wide add in a scratch repository under the same ignore file stages what ships and nothing else.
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

// 3. The two public files say where a private file lives, and nothing of its past.
const ignore = readFileSync(join(root, ".gitignore"), "utf8").replace(/\s*\n#\s*/g, " ");
for (const phrase of [/publicly/i, /privatized/i, /sat tracked/i, /left this repo/i])
  check(!phrase.test(ignore), `the ignore file does not say ${phrase}`);
const annex = readFileSync(join(root, "docs", "HANDLER_ANNEX.md"), "utf8").split(/\r?\n/);
for (const name of [".work-queue.json", "invoices/"]) {
  const row = annex.find((line) => line.startsWith(`| \`${name}\` |`));
  check(!!row && !/\|\s*MOVED/i.test(row), `the annex gives no day ${name} left`);
}

if (failed) { console.log(`release-path self-test: ${failed} of ${ran} checks failed`); process.exit(1); }
console.log(`release-path self-test: all ${ran} checks passed`);
