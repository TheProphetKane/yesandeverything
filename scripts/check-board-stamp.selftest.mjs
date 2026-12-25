// Self-test for check-board-stamp.mjs, and for the place release.ps1 calls it from.
//
//   node scripts/check-board-stamp.selftest.mjs
//
// The command line runs in a scratch repository whose origin is a bare folder beside it.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { boardStampFault } from "./check-board-stamp.mjs";

const here = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const ok = (cond, what, detail) => {
  if (cond) { console.log("  ok    " + what); return; }
  failed++;
  console.log("  FAIL  " + what + (detail ? "\n        " + detail : ""));
};

const page = (stamp, body) => `<html>\n<head>${stamp ? `<meta name="gg-build" content="${stamp}">` : ""}</head>\n${body}\n</html>\n`;
const live = page("2026-12-23-2345", "one");
const fault = (stamp, body = "two") => boardStampFault(live, page(stamp, body));

ok(boardStampFault(live, live) === null, "an unchanged page passes");
ok(boardStampFault(live, live.replace(/\n/g, "\r\n")) === null, "a page that differs only in its line endings passes");
ok(/2026-12-23-2345/.test(fault("2026-12-23-2345") || ""), "a changed page with an equal stamp fails");
ok(/2026-12-22-0900/.test(fault("2026-12-22-0900") || ""), "a changed page with an earlier stamp fails");
ok(/missing/.test(fault("") || ""), "a changed page with no stamp fails");
ok(fault("2026-12-24-0010") === null, "a changed page with a later stamp passes");
ok(boardStampFault(null, live) === null && boardStampFault(live, null) === null, "a page that is new or gone passes");

const scratch = mkdtempSync(join(tmpdir(), "hub-board-stamp-"));
try {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const run = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8", env });
  const dir = join(scratch, "repo"), origin = join(scratch, "origin.git"), board = join(dir, "goldens-guzzlers", "index.html");
  const git = (...a) => run("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...a]);
  for (const d of ["scripts", "goldens-guzzlers"]) mkdirSync(join(dir, d), { recursive: true });
  copyFileSync(join(here, "check-board-stamp.mjs"), join(dir, "scripts", "check-board-stamp.mjs"));
  run("git", ["init", "-q", "--bare", "-b", "main", origin]);
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", origin);
  const ask = (...a) => { const r = run("node", [join(dir, "scripts", "check-board-stamp.mjs"), ...a]); return { status: r.status, said: (r.stdout + r.stderr).trim() }; };
  const expect = (want, what, r) => ok(r.status === want, what, `exit ${r.status}: ${r.said}`);

  writeFileSync(board, live);
  git("add", "-A");
  git("commit", "-qm", "one");
  const lost = ask();
  ok(lost.status === 1 && /did not answer/.test(lost.said), "a repository that cannot name origin/main fails", `exit ${lost.status}: ${lost.said}`);
  git("push", "-q", "origin", "main");
  expect(0, "the live page passes", ask());

  writeFileSync(board, page("2026-12-23-2345", "two"));
  expect(1, "an edit in the working folder with the live stamp is refused", ask());
  expect(0, "the same edit does not stop a release that leaves it out", ask("--committed"));
  git("commit", "-qam", "two");
  expect(1, "once committed it is refused either way, because any push sends it", ask("--committed"));
  writeFileSync(board, page("2026-12-24-0010", "two"));
  expect(0, "a later stamp lets it through", ask());
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

// Comments are left out, so only the call itself counts.
const code = readFileSync(join(here, "release.ps1"), "utf8").split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join("\n");
const call = code.indexOf('"check-board-stamp.mjs") @boardArgs');
ok(call >= 0 && call < code.indexOf("Step 5/6"), "release.ps1 asks before the push");
ok(/^\n\s*if \(\$LASTEXITCODE -ne 0\) \{[^}]*\bexit 1\b/.test(code.slice(code.indexOf("\n", call))), "release.ps1 stops when the check fails");
ok(/\$Path\.Count -gt 0 -and @\(Get-ChangedFile \$root \$Path\) -notcontains "goldens-guzzlers\/index\.html"\) \{ \$boardArgs = @\("--committed"\)/.test(code), "a scoped release that leaves the page out reads the committed copy");

console.log(failed ? `\nselftest FAILED: ${failed}` : "\nselftest passed");
process.exit(failed ? 1 : 0);
