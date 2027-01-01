// Self-test: the published-set check reads what the next push would add.
//
//   node scripts/stage-site.selftest.mjs
//
// The release runs --check before the push script stages the tree, so a check that lists only
// tracked files passes a new folder and then fails every deploy after it (found 2026-12-23).
// Each case runs a copy of stage-site.mjs inside a scratch repository of its own.

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = mkdtempSync(join(tmpdir(), "stage-site-"));

// A git hook sets GIT_DIR and its relatives, which would point the scratch repository's git at
// the real one.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("GIT_")));

let failed = 0, cases = 0;
const expect = (what, ok, detail) => {
  cases++;
  if (ok) console.log("  ok    " + what);
  else { failed++; console.log("  FAIL  " + what + (detail ? ": " + detail.trim() : "")); }
};
const put = (path, text) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};
// With a day, the script runs under a clock that reads noon on it.
const stage = (arg, day) => {
  const clock = day ? ["--import", "data:text/javascript," + encodeURIComponent(
    `const D = Date; globalThis.Date = class extends D { constructor(...a) { super(...(a.length ? a : ["${day}T12:00:00Z"])); } };`)] : [];
  const r = spawnSync(process.execPath, [...clock, join(repo, "scripts", "stage-site.mjs"), arg], { cwd: repo, env, encoding: "utf8" });
  return { code: r.status, text: r.stdout + r.stderr };
};

try {
  execFileSync("git", ["init", "-q"], { cwd: repo, env });
  put("index.html", "<!doctype html>\n");
  put(".gitignore", "ignored-folder/\n_site/\n");
  mkdirSync(join(repo, "scripts"));
  copyFileSync(join(here, "stage-site.mjs"), join(repo, "scripts", "stage-site.mjs"));
  execFileSync("git", ["-c", "core.safecrlf=false", "add", "-A"], { cwd: repo, env });

  let r = stage("--check");
  expect("a classified tree passes", r.code === 0, r.text);

  put("ignored-folder/note.txt", "x\n");
  r = stage("--check");
  expect("an ignored folder passes", r.code === 0, r.text);

  // The annex holds the removal date and the script enforces it, so a date moved in one alone fails here.
  const annex = readFileSync(join(here, "..", "docs", "HANDLER_ANNEX.md"), "utf8");
  const due = (/^### Retirement: house plan, due (\d{4}-\d{2}-\d{2})/m.exec(annex) || [])[1];
  expect("the annex dates the house plan's removal", Boolean(due));
  if (due) {
    const eve = new Date(Date.parse(due) - 86400000).toISOString().slice(0, 10);
    put("house-plan/index.html", "<!doctype html>\n");
    r = stage("--check", eve);
    expect("the house plan is not called retired the day before its date", !r.text.includes("retired on"), r.text);
    r = stage("--check", due);
    expect("a house plan still in the tree on its date fails",
      r.code === 1 && r.text.includes(`house-plan: retired on ${due}, still tracked`), r.text || `passed on ${due}`);
    rmSync(join(repo, "house-plan"), { recursive: true, force: true });
  }

  put("projects/draft.html", "<!doctype html>\n");
  r = stage("_site");
  expect("the copy leaves an untracked file out",
    r.code === 0 && existsSync(join(repo, "_site", "index.html")) && !existsSync(join(repo, "_site", "projects")), r.text);

  expect("the copy leaves a tracked private folder and file out",
    !existsSync(join(repo, "_site", "scripts")) && !existsSync(join(repo, "_site", ".gitignore")), "a private entry is in the copy");

  put("status/tool.ps1", "x\n");
  r = stage("--check");
  expect("a source file inside a public folder fails and is named",
    r.code === 1 && r.text.includes("status/tool.ps1: source file inside a public folder"), r.text || "passed");
  rmSync(join(repo, "status"), { recursive: true, force: true });

  put("new-folder/page.html", "<!doctype html>\n");
  r = stage("--check");
  expect("an untracked folder on neither list fails", r.code === 1 && r.text.includes("new-folder"), r.text);

  r = stage("_site");
  expect("the copy still runs beside an untracked folder", r.code === 0, r.text);
} finally {
  rmSync(repo, { recursive: true, force: true });
}

// The upload action leaves out every name that starts with a dot unless it is told not to, which
// would take /.well-known/security.txt off the site without a failed step.
{
  const listed = /"\.well-known"/.test(readFileSync(join(here, "stage-site.mjs"), "utf8"));
  const flow = readFileSync(join(here, "..", ".github", "workflows", "deploy-pages.yml"), "utf8").replace(/\r\n/g, "\n");
  const upload = flow.split(/\n(?=      - )/).find((s) => /uses: actions\/upload-pages-artifact@/.test(s)) || "";
  expect("the upload step keeps names that start with a dot while .well-known is public",
    !listed || /\n          include-hidden-files: true(?:\n|$)/.test(upload), upload);
}

console.log(failed ? `${failed} check(s) failed` : `stage-site: ${cases} checks pass`);
process.exit(failed ? 1 : 0);
