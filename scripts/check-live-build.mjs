// After a push, prove the live site carries it.
//
//   node scripts/check-live-build.mjs --commit <hash> [--site <address>] [--limit <seconds>] [--every <seconds>]
//
// GitHub Pages goes on serving the previous site when a deploy fails, so a homepage that
// answers 200 says nothing about the push just made. The deploy workflow writes the commit it
// built into build.json; this passes when that commit is the pushed one or a descendant of it.
// A descendant counts because the status commit that ends a release, or the four-hourly data
// sync, cancels the release's own deploy and carries its content.
//
// The limit is five minutes: the workflow alone can wait 90 seconds between deploy attempts.
// Exit 0 = live. Exit 1 = not live inside the limit. Exit 2 = bad arguments.

import { spawnSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HASH = /^[0-9a-f]{40}$/;

// Polls until the live commit holds the pushed one, or the limit runs out. The clock, the
// wait, and the three questions are passed in, so the self-test can stand in for them.
export async function checkLive({ pushed, readBuild, holds, homeOk, now, wait, limitMs, everyMs }) {
  const deadline = now() + limitMs;
  let last = "never attempted";
  for (;;) {
    try {
      const live = await readBuild();
      if (!HASH.test(live)) last = "build.json names no commit";
      else if (live !== pushed && !(await holds(live))) last = `the site still serves ${live.slice(0, 8)}, which does not hold ${pushed.slice(0, 8)}`;
      else if (!(await homeOk())) last = "the build is live and the homepage does not answer 200";
      else return { ok: true, live };
    } catch (e) {
      last = e.message;
    }
    if (now() + everyMs > deadline) return { ok: false, last };
    await wait(everyMs);
  }
}

async function main(argv) {
  const arg = (name, fallback) => { const i = argv.indexOf("--" + name); return i < 0 ? fallback : argv[i + 1]; };
  const pushed = arg("commit", ""), site = arg("site", "https://yesandeverything.com/");
  const limit = Number(arg("limit", 300)), every = Number(arg("every", 10));
  if (!HASH.test(pushed) || !(limit >= 0) || !(every > 0)) {
    console.error("usage: node scripts/check-live-build.mjs --commit <40-character hash> [--site <address>] [--limit <seconds>] [--every <seconds>]");
    return 2;
  }

  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const git = (...a) => spawnSync("git", ["-C", root, ...a], { encoding: "utf8", timeout: 60000 }).status;
  // The query steps past the edge cache, which keeps an answer for ten minutes.
  const get = async (path) => {
    const url = new URL(path, site);
    url.searchParams.set("check", String(Date.now()));
    return fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
  };

  const result = await checkLive({
    pushed,
    limitMs: limit * 1000,
    everyMs: every * 1000,
    now: Date.now,
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    readBuild: async () => {
      const r = await get("build.json");
      if (!r.ok) throw new Error(`build.json answered ${r.status}`);
      const text = await r.text();
      try { return String(JSON.parse(text).commit); } catch { throw new Error("build.json does not parse"); }
    },
    holds: (live) => {
      if (git("cat-file", "-e", live + "^{commit}") !== 0) git("fetch", "--quiet", "origin", "main");
      return git("merge-base", "--is-ancestor", pushed, live) === 0;
    },
    homeOk: async () => { const r = await get(""); await r.arrayBuffer(); return r.status === 200; },
  });

  if (result.ok) {
    console.log(`Live check OK: ${site} serves ${result.live.slice(0, 8)}, which holds ${pushed.slice(0, 8)}.`);
    return 0;
  }
  console.log(`LIVE CHECK FAILED: ${site} did not serve ${pushed.slice(0, 8)} within ${limit} seconds. Last: ${result.last}`);
  return 1;
}

// By name, not by whole address: a drive letter typed in the other case would read as an
// import, and the check would exit 0 having looked at nothing.
// exitCode, not exit(): on Windows an exit with a fetch socket still closing aborts Node.
if (basename(process.argv[1] || "") === "check-live-build.mjs") process.exitCode = await main(process.argv.slice(2));
