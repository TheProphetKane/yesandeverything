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

let failed = 0;
const expect = (what, ok, detail) => {
  if (ok) console.log("  ok    " + what);
  else { failed++; console.log("  FAIL  " + what + (detail ? ": " + detail.trim() : "")); }
};
const put = (path, text) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};
const stage = (arg) => {
  const r = spawnSync(process.execPath, [join(repo, "scripts", "stage-site.mjs"), arg], { cwd: repo, env, encoding: "utf8" });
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

  put("projects/draft.html", "<!doctype html>\n");
  r = stage("_site");
  expect("the copy leaves an untracked file out",
    r.code === 0 && existsSync(join(repo, "_site", "index.html")) && !existsSync(join(repo, "_site", "projects")), r.text);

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

console.log(failed ? `${failed} check(s) failed` : "stage-site: 6 checks pass");
process.exit(failed ? 1 : 0);
