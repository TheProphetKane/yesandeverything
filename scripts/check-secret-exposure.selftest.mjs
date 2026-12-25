// Self-test: the scan of tracked files catches current key shapes in a file of any size, and
// fails when git cannot list the files.
//
//   node scripts/check-secret-exposure.selftest.mjs
//
// Runs the real script in scratch repositories. Every key is made up and put together from
// pieces, so the scan never matches this file.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "hub-scan-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
const run = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8", env });

const body = "A1b2C3d4E5".repeat(9);
const github = "gh" + "p_" + body.slice(0, 40);
const filler = "plain words\n".repeat(52000); // over 600 kilobytes

let failed = 0, n = 0;
const scan = (files, spoil) => {
  const dir = join(scratch, "r" + n++);
  mkdirSync(join(dir, "scripts"), { recursive: true });
  copyFileSync(join(here, "check-secret-exposure.ps1"), join(dir, "scripts", "check-secret-exposure.ps1"));
  copyFileSync(join(here, "..", ".gitattributes"), join(dir, ".gitattributes"));
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
  run("git", ["init", "-q", "-b", "main", dir]);
  if (spoil !== "empty") run("git", ["-C", dir, "add", "-A"]);
  if (spoil === "deleted") for (const f of Object.keys(files)) unlinkSync(join(dir, f));
  if (spoil === "damaged") writeFileSync(join(dir, ".git", "index"), "not an index\n");
  return run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(dir, "scripts", "check-secret-exposure.ps1")]);
};
const check = (ok, what, r) => {
  if (ok) return;
  failed++;
  console.log("  FAIL  " + what + (r ? `\n        exit ${r.status} ${(r.stdout + r.stderr).trim().slice(-400)}` : ""));
};

try {
  for (const [what, files] of [
    ["an Anthropic key", { "note.txt": "key sk-" + "ant-api03-" + body + "\n" }],
    ["an OpenAI project key", { "note.txt": "key sk-" + "proj-" + body + "\n" }],
    ["a provider key of the older shape", { "note.txt": "key sk-" + body + "\n" }],
    ["a GitHub token", { "note.txt": "key " + github + "\n" }],
    ["a GitHub token at the end of a file over 600 kilobytes", { "big.json": filler + github + "\n" }],
    ["a GitHub token in a file whose name starts with a dot", { ".hidden": github + "\n" }],
  ]) {
    const r = scan(files);
    check(r.status === 2 && r.stdout.includes(Object.keys(files)[0]), `${what} fails the scan`, r);
    check(!r.stdout.includes(body.slice(0, 40)), `${what} is not printed`);
  }

  // Git quotes and escapes an accented name in a plain listing. Only the ends of the name are
  // compared, because the console's own encoding decides how the accent prints.
  const accent = scan({ "caf\u00e9-note.txt": "key " + github + "\n" });
  check(accent.status === 2 && /caf\S+-note\.txt: contents look like/.test(accent.stdout), "a GitHub token in a file with an accented name fails the scan", accent);
  const accentClean = scan({ "caf\u00e9-note.txt": "plain words\n" });
  check(accentClean.status === 0 && !/not read: caf/.test(accentClean.stdout), "a clean file with an accented name is read", accentClean);

  const damaged = scan({ "note.txt": "key " + github + "\n" }, "damaged");
  check(damaged.status === 2 && /git could not list the tracked files/.test(damaged.stdout), "a damaged index fails the scan", damaged);
  const empty = scan({ "note.txt": "plain words\n" }, "empty");
  check(empty.status === 2 && /git lists no tracked file/.test(empty.stdout), "a repository that tracks no file fails the scan", empty);

  // A tracked file deleted from the disk is still in the next commit, so the index copy is read.
  for (const [what, text] of [["plain", "key " + github + "\n"], ["UTF-16", Buffer.from("\ufeffkey " + github + "\r\n", "utf16le")]]) {
    const gone = scan({ "a gone caf\u00e9.txt": text, "plain.txt": "words\n" }, "deleted");
    check(gone.status === 2 && /a gone caf\S+\.txt: contents look like/.test(gone.stdout), `a token in a tracked ${what} file missing from the disk fails the scan`, gone);
  }
  const goneClean = scan({ "gone.txt": "plain words\n" }, "deleted");
  check(goneClean.status === 0 && !/not read: gone/.test(goneClean.stdout), "a clean tracked file missing from the disk is read and passes", goneClean);

  const clean = scan({
    "page.html": "<p>the task-" + "ant-colony-simulator-page-of-notes, sk-ant- and sk-proj- named in prose</p>\n",
    "big.json": filler,
    "picture.png": "not a real picture " + github,
    "config.example": github,
  });
  check(clean.status === 0, "plain text passes", clean);
  check(/not read: picture\.png/.test(clean.stdout) && /not read: config\.example/.test(clean.stdout), "every file the scan leaves unread is printed", clean);
  check(!/not read: (big\.json|page\.html)/.test(clean.stdout), "a large text file is read", clean);
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(failed ? `${failed} fault(s) in the scan of tracked files` : "  ok    the scan catches current key shapes in a file of any size");
process.exit(failed ? 1 : 0);
