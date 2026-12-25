// Self-test: the shared writer never puts a short file over a good one.
//
//   node scripts/atomic-write.selftest.mjs
//
// The writer once compared the content only after the rename, so a write cut short had already
// replaced the good file when the error came.

import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write.mjs";

const { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = fs;
const dir = mkdtempSync(join(tmpdir(), "hub-atomic-"));
let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log("  FAIL  " + what); } };
const OLD = "<html>the good page</html>\n", NEW = "<html>caf\u00e9, a longer page</html>\n";

// Writes over a page with the given file functions, and says what is left on the disk.
const attempt = (files) => {
  const page = join(dir, "page.html");
  writeFileSync(page, OLD);
  let error = "";
  try { writeFileAtomic(page, NEW, files); } catch (e) { error = e.message; }
  return { error, text: readFileSync(page, "utf8"), left: readdirSync(dir).join() };
};

try {
  const good = attempt();
  check(!good.error && good.text === NEW && good.left === "page.html", "a whole write replaces the page and leaves nothing beside it: " + good.error);

  const short = attempt({ ...fs, writeFileSync: (p, text, how) => writeFileSync(p, text.slice(0, text.length / 2), how) });
  check(/page\.html/.test(short.error), "a write cut short throws and names the page");
  check(short.text === OLD, "a write cut short leaves the good page in place");
  check(short.left === "page.html", "a write cut short leaves no temporary file: " + short.left);

  const swapped = attempt({ ...fs, renameSync: (a, b) => { fs.renameSync(a, b); writeFileSync(b, "short"); } });
  check(/verification failed/.test(swapped.error), "a page that is wrong after the rename still throws");
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(failed ? `${failed} fault(s) in the shared writer` : "  ok    a write cut short leaves the good file in place");
process.exit(failed ? 1 : 0);
