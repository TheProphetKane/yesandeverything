// Self-test: every public page names its language and carries the phone viewport line.
//
//   node scripts/page-basics.selftest.mjs
//
// Two forwarding pages, work/ and projects/here-there-be-hordes/gdd.html, shipped without the
// viewport line (found 2026-12-21). A phone that did not follow the refresh at once laid the one
// sentence out 980 pixels wide. A forwarding page is still a page somebody can land on.
// The pages read are the tracked .html files outside docs/ and _skill-review/, which hold
// working papers the deploy does not publish.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pages = execFileSync("git", ["-C", root, "ls-files", "*.html"], { encoding: "utf8" })
  .split("\n").map((s) => s.trim()).filter(Boolean)
  .filter((p) => !p.startsWith("docs/") && !p.startsWith("_skill-review/"));

let failed = 0;
const fail = (page, what) => { failed++; console.log("  FAIL  " + page + ": " + what); };

for (const page of pages) {
  const html = readFileSync(join(root, page), "utf8");
  if (!/<html[^>]*\slang="[a-z-]+"/i.test(html)) fail(page, "the page names no language");
  if (!/<meta[^>]+name="viewport"/i.test(html)) fail(page, "the page carries no viewport line");
}

if (pages.length < 20) fail("git ls-files", "only " + pages.length + " pages found, so the list is wrong");
console.log(failed ? `${failed} fault(s) across ${pages.length} pages` : `  ok    ${pages.length} pages name a language and carry the viewport line`);
process.exit(failed ? 1 : 0);
