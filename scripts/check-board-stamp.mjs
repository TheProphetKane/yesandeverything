// Refuses a beer board release whose gg-build stamp did not rise.
//
//   node scripts/check-board-stamp.mjs               the copy in the working folder
//   node scripts/check-board-stamp.mjs --committed   the copy in the last commit
//
// An open board offers a newer page only when the stamp in that page's head sorts later than its
// own. The stamp is typed by hand, so a release that forgets it reaches nobody already on the page.
// release.ps1 runs this before the push and asks for the copy that push would send. It compares
// with origin/main as last fetched, which the release does first. Pinned by
// scripts/check-board-stamp.selftest.mjs.
//
// Exit 0 when the page is unchanged or its stamp rose, 1 otherwise, or when git cannot answer.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PAGE = "goldens-guzzlers/index.html";

// The same expression the page reads the served copy with.
const stampOf = (html) => (html.match(/<meta name="gg-build" content="([^"]+)"/) || [])[1] || "";
const plain = (text) => text.replace(/\r\n/g, "\n");

// Returns the fault, or null. A page missing on either side has nobody to offer an update to.
export function boardStampFault(oldPage, newPage) {
  if (oldPage === null || newPage === null || plain(oldPage) === plain(newPage)) return null;
  const was = stampOf(oldPage), now = stampOf(newPage);
  if (now > was) return null;
  return `${PAGE} changed, but its gg-build stamp ${now ? `"${now}"` : "is missing and"} does not sort later than the live "${was}". Set it to the time of this release.`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const git = (...args) => {
    const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) {
      console.error(`check-board-stamp: FAIL - git ${args[0]} did not answer: ${(r.stderr || String(r.error || "")).trim()}`);
      process.exit(1);
    }
    return r.stdout;
  };
  // The listing tells a page that is not in the commit apart from a git that failed.
  const at = (ref) => (git("ls-tree", "--name-only", ref, "--", PAGE).trim() ? git("show", `${ref}:${PAGE}`) : null);
  const file = join(root, PAGE);
  const sent = process.argv.includes("--committed") ? at("HEAD") : existsSync(file) ? readFileSync(file, "utf8") : null;
  const fault = boardStampFault(at("refs/remotes/origin/main"), sent);
  if (fault) { console.error("check-board-stamp: FAIL - " + fault); process.exit(1); }
  console.log("  ok    the beer board is unchanged or carries a later stamp");
}
