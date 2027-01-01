// Self-test: the release's live check passes on the pushed build and never on the one before.
//
//   node scripts/check-live-build.selftest.mjs
//
// The decision is fed stand-in answers on a stand-in clock. Then the script itself runs
// against a server on this machine, with this repository's own two newest commits as the
// pushed build and the one before it.

import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkLive } from "./check-live-build.mjs";

const here = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log("  FAIL  " + what); } };

const OLD = "a".repeat(40), PUSHED = "b".repeat(40), LATER = "c".repeat(40);
// `answers` is what build.json gives on each read, the last one for ever. An Error is thrown.
const ask = async (answers, { home = true } = {}) => {
  let t = 0, reads = 0;
  const r = await checkLive({
    pushed: PUSHED, limitMs: 300000, everyMs: 10000, now: () => t, wait: async (ms) => { t += ms; },
    readBuild: async () => { const a = answers[Math.min(reads++, answers.length - 1)]; if (a instanceof Error) throw a; return a; },
    holds: async (live) => live === LATER,
    homeOk: async () => home,
  });
  return { ...r, reads, t };
};

{
  const stuck = await ask([OLD]);
  check(!stuck.ok && stuck.t <= 300000 && stuck.reads >= 30, `the build before, served until the limit, fails (${stuck.reads} reads, ${stuck.t / 1000} seconds)`);
  check(/aaaaaaaa/.test(stuck.last || ""), "and the failure names the commit the site still serves");
  check((await ask([PUSHED])).ok, "the pushed commit passes");
  check((await ask([LATER])).ok, "a descendant of the pushed commit passes");
  const slow = await ask([OLD, new Error("no answer"), OLD, PUSHED]);
  check(slow.ok && slow.reads === 4, "a deploy that lands on the fourth look passes then");
  const missing = await ask([new Error("build.json answered 404")]);
  check(!missing.ok && /404/.test(missing.last), "a missing build file fails and says so");
  check(!(await ask(["undefined"])).ok && !(await ask(["--upload-pack=x"])).ok, "a build file that names no commit fails");
  check(!(await ask([PUSHED], { home: false })).ok, "a live build whose homepage does not answer 200 fails");
}

// ---- the script itself ---------------------------------------------------------------------
{
  const git = (...a) => execFileSync("git", ["-C", join(here, ".."), ...a], { encoding: "utf8" }).trim();
  const head = git("rev-parse", "HEAD"), before = git("rev-parse", "HEAD~1");
  let build = null, asked = [];
  const server = createServer((req, res) => {
    asked.push(req.url);
    if (req.url.startsWith("/build.json")) { res.statusCode = build === null ? 404 : 200; res.end(build || ""); }
    else res.end("<html></html>");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const run = (commit) => new Promise((done) => {
    const p = spawn(process.execPath, [join(here, "check-live-build.mjs"), "--commit", commit, "--site", `http://127.0.0.1:${server.address().port}/`, "--limit", "1", "--every", "1"]);
    let out = "";
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { out += d; });
    p.on("close", (code) => done({ code, out }));
  });
  const says = (commit) => { build = JSON.stringify({ commit }); };

  says(head);
  let r = await run(head);
  check(r.code === 0 && /Live check OK/.test(r.out), "the script passes on the pushed commit: " + r.out);
  check(new Set(asked).size === asked.length && asked.every((u) => /\?check=\d+/.test(u)), "every read carries a query of its own, past the edge cache");
  r = await run(before);
  check(r.code === 0, "the script passes when the live commit is a descendant: " + r.out);
  says(before);
  r = await run(head);
  check(r.code === 1 && /LIVE CHECK FAILED/.test(r.out), "the script fails on the commit before: " + r.out);
  build = "<html>not this</html>";
  r = await run(head);
  check(r.code === 1 && /does not parse/.test(r.out), "the script fails on a build file that does not parse: " + r.out);
  build = null;
  r = await run(head);
  check(r.code === 1 && /404/.test(r.out), "the script fails on a missing build file: " + r.out);
  r = await run("main");
  check(r.code === 2, "a commit that is not a full hash is refused");
  server.close();
}

// ---- both ends are wired -------------------------------------------------------------------
{
  const flow = readFileSync(join(here, "..", ".github/workflows/deploy-pages.yml"), "utf8");
  const stage = flow.indexOf("stage-site.mjs _site"), write = flow.indexOf("_site/build.json"), upload = flow.indexOf("upload-pages-artifact@");
  check(stage > 0 && write > stage && upload > write, "the workflow writes build.json after staging and before the upload");
  // Comments are left out, so only the call itself counts.
  const release = readFileSync(join(here, "release.ps1"), "utf8").split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join("\n");
  const call = /check-live-build\.mjs"\) --commit \$pushedCommit[^\n]*\n/.exec(release);
  check(call, "the release hands the pushed commit to the check");
  // PowerShell does not stop on a program's exit code, so the line after the call has to.
  check(call && /^\s*if \(\$LASTEXITCODE -ne 0\) \{\n(?:[^}\n]*\n)*?\s*(?:throw|exit 1)\b/.test(release.slice(call.index + call[0].length)), "the release stops when the live check fails");
}

console.log(failed ? `${failed} fault(s) in the live check` : "  ok    the live check passes on the pushed build and fails on the one before");
process.exitCode = failed ? 1 : 0;
