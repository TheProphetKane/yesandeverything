// Self-test: robots.txt blocks no page that carries noindex, and never names a family page.
//
//   node scripts/robots.selftest.mjs
//
// Until 2026-12-23 robots.txt listed the two unlisted family pages, which printed their addresses to
// anyone who opened it. The same lines stopped an obedient crawler from ever reading the noindex mark
// on the pages behind them. The mark keeps a page out of search, so the page has to stay readable.
// The site map page is checked here too: it named a folder for the old Hordes redirect that never
// held one.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(root, file), "utf8");
let failed = 0;
const fail = (file, what) => { failed++; console.log("  FAIL  " + file + ": " + what); };

const NOINDEX = /<meta\s+name="robots"\s+content="[^"]*noindex/i;
const FAMILY = ["house-plan", "goldens-guzzlers"];
const UNINDEXED = [...FAMILY, "dashboard", "status", "work", "sitemap"];

const robots = read("robots.txt");
const blocked = [...robots.matchAll(/^\s*Disallow:[ \t]*(\S+)/gim)].map((m) => m[1]);
// A rule is read the way a crawler reads it: it matches from the start of the address, a star stands
// for any run of characters, and a dollar sign at the end means the address stops there.
const blockedBy = (rules, path) => rules.find((rule) => {
  const ends = rule.endsWith("$");
  const parts = (ends ? rule.slice(0, -1) : rule).split("*").map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"));
  return new RegExp("^" + parts.join("[^]*") + (ends ? "$" : "")).test(path);
});
const blocks = (path) => blockedBy(blocked, path);

for (const [rule, path, hit] of [
  ["/docs/", "/docs/a.html", true], ["/docs/", "/projects/docs/", false],
  ["/*", "/", true], ["/*/", "/projects/", true], ["/*/", "/", false],
  ["/*/api/", "/some-page/api/state", true], ["/*/api/", "/projects/", false],
  ["/page.html", "/pageXhtml", false],
  ["/work/$", "/work/", true], ["/work/$", "/work/one/", false], ["/*.html$", "/work/one.html", true], ["/*.html$", "/work/one.html.txt", false],
]) if (Boolean(blockedBy([rule], path)) !== hit) fail("scripts/robots.selftest.mjs", `the rule ${rule} ${hit ? "does not block" : "blocks"} ${path}, and a crawler reads it the other way`);

for (const name of FAMILY) if (robots.toLowerCase().includes(name)) fail("robots.txt", `it publishes the address of /${name}/`);
for (const path of ["/dashboard/data/usage.json", "/status/data/Everything.json"]) if (!blocks(path)) fail("robots.txt", path + " is open to crawlers, and a data file carries no noindex mark");
if (blocks("/") || blocks("/projects/")) fail("robots.txt", "it blocks the public pages");
// A page's shared state is served under <page>/api/ by a Worker. One wildcard line keeps a crawler off
// all of it without naming a page, whichever version of that Worker is deployed.
if (!/^[ \t]*Disallow:[ \t]*\/\*\/api\/[ \t]*$/im.test(robots)) fail("robots.txt", "the line Disallow: /*/api/ is gone, so the shared state behind the pages is open to crawlers");
if (!blocks("/some-page/api/state")) fail("robots.txt", "the shared state behind a page is open to crawlers");

// The two gates answer with a noindex header, which a crawler has to be let in to read.
for (const path of ["/hordes/", "/brackish-rising/"]) if (blocks(path)) fail("robots.txt", path + " is blocked, so its noindex header is never read");
if (!/"x-robots-tag": "noindex/.test(read("workers/gated-docs/src/auth.js"))) fail("workers/gated-docs/src/auth.js", "the gate sends no noindex header");
if (!/"x-robots-tag": "noindex/.test(read("workers/family-votes/src/worker.js"))) fail("workers/family-votes/src/worker.js", "the family pages' shared state is served with no noindex header");

const pages = execFileSync("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "*.html"], { encoding: "utf8" })
  .split("\n").map((s) => s.trim()).filter(Boolean)
  .filter((p) => !p.startsWith("docs/") && !p.startsWith("_skill-review/") && existsSync(join(root, p)));
for (const top of UNINDEXED) if (!pages.includes(top + "/index.html")) fail(top + "/index.html", "the page was not found, so its noindex tag cannot be checked");
for (const page of pages) {
  const noindex = NOINDEX.test(read(page));
  if (UNINDEXED.includes(page.split("/")[0]) && !noindex) fail(page, "the page carries no noindex tag, and robots.txt does not hide it");
  const address = "/" + page.replace(/index\.html$/, "");
  if (noindex && blocks(address)) fail("robots.txt", `${blocks(address)} hides the noindex tag on ${address}`);
}

// ---- the site map page's redirect row ----
const rows = read("sitemap/index.html").split("\n").filter((line) => line.includes('class="node"'));
const stub = "projects/here-there-be-hordes/gdd.html";
const row = rows.find((line) => line.includes(`<span class="path">/${stub}</span>`));
if (!row || !row.includes('class="badge redirect"')) fail("sitemap/index.html", `no redirect row for /${stub}`);
if (!existsSync(join(root, stub))) fail(stub, "the site map page lists it and the file is gone");
else {
  const target = (/http-equiv="refresh" content="0;url=([^"]+)"/.exec(read(stub)) || [])[1];
  if (!target || !existsSync(join(root, target))) fail(stub, "it forwards to no page in this repository");
  else if (row && !row.includes("forwards to " + target)) fail("sitemap/index.html", "the redirect row names a different target than the page, " + target);
}
const details = rows.find((line) => line.includes('href="/projects/here-be-hordes/"'));
if (!details || details.includes("gdd.html")) fail("sitemap/index.html", "the /projects/here-be-hordes/ row is missing, or names a gdd.html that folder does not hold");

console.log(failed ? `${failed} fault(s) in robots.txt, the noindex marks or the site map page`
  : `  ok    robots.txt blocks ${blocked.length} paths, hides no noindex mark across ${pages.length} pages, and names no family page`);
process.exit(failed ? 1 : 0);
