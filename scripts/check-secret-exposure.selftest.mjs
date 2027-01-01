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
const u = "_";
const hex = "0a1b2c3d4e".repeat(4);
// The shape of 32 random bytes in base64, which is what setup.ps1's New-Key32 writes.
const signing = "Qm9" + "x+Y/z0".repeat(6) + "Abcde=";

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
  for (const [what, files, value] of [
    ["an Anthropic key", { "note.txt": "key sk-" + "ant-api03-" + body + "\n" }],
    ["an OpenAI project key", { "note.txt": "key sk-" + "proj-" + body + "\n" }],
    ["a provider key of the older shape", { "note.txt": "key sk-" + body + "\n" }],
    ["a GitHub token", { "note.txt": "key " + github + "\n" }],
    ["a GitHub token at the end of a file over 600 kilobytes", { "big.json": filler + github + "\n" }],
    ["a GitHub token in a file whose name starts with a dot", { ".hidden": github + "\n" }],
    ["a fine-grained GitHub token", { "note.txt": "key github" + u + "pat" + u + body.slice(0, 22) + u + body.slice(0, 59) + "\n" }, body.slice(0, 22)],
    ...["", "RSA "].map((kind) => [`a private key block headed ${kind}PRIVATE KEY`, { "note.txt": "-----BEGIN " + kind + "PRIVATE" + " KEY-----\n" + body + "\n" }, body]),
    // The seven shapes scripts/hooks/pre-commit refuses, which this scan let through.
    ["a payment provider live key", { "note.txt": "key sk" + u + "live" + u + body.slice(0, 24) + "\n" }, body.slice(0, 24)],
    ["a payment provider restricted key", { "note.txt": "key rk" + u + "live" + u + body.slice(0, 24) + "\n" }, body.slice(0, 24)],
    ["a payment provider webhook signing key", { "note.txt": "key whsec" + u + body.slice(0, 32) + "\n" }, body.slice(0, 32)],
    ["an Amazon access key id", { "note.txt": "key AK" + "IA" + "ABCDEFGH12345678" + "\n" }, "ABCDEFGH12345678"],
    ["a Slack token", { "note.txt": "key xo" + "xb-" + "1234567890-" + body.slice(0, 24) + "\n" }, "1234567890-"],
    ["a Supabase access token", { "note.txt": "key sbp" + u + hex + "\n" }, hex],
    ["a Resend key", { "note.txt": "key re" + u + body.slice(0, 30) + "\n" }, body.slice(0, 30)],
    // The hook takes a webhook address on both of the service's host names. This scan took one.
    ...["discord", "discordapp"].map((host) => [`a webhook address on ${host}.com`, { "note.txt": "post to https://" + host + ".com/api" + "/webhooks/" + "1234567890" + "/" + body.slice(0, 40) + "\n" }]),
    // The layout workers/gated-docs/setup.ps1 writes its phrases file in.
    ["a session signing key in base64 behind its name", { "phrases.txt": "  SESSION" + u + "SECRET: " + signing + "\n" }, signing],
    ["a Cloudflare token assigned to its name", { "deploy.ps1": "$env:CLOUDFLARE_API" + u + "TOKEN = \"" + body.slice(0, 20) + "-" + body.slice(20, 39) + "\"\n" }, body.slice(20, 39)],
  ]) {
    const r = scan(files);
    check(r.status === 2 && r.stdout.includes(Object.keys(files)[0]), `${what} fails the scan`, r);
    check(!r.stdout.includes(value || body.slice(0, 40)), `${what} is not printed`);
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
    // Words that only look like the newer shapes: the wrong case, too short, or no secret-shaped name.
    "prose.md": "the ak" + "iaabcdefgh12345678 word, a score" + u + body.slice(0, 30) + " name, a pre" + u + "commit hook,\n" +
      "SESSION" + u + "SECRET: $($phrases.SESSION" + u + "SECRET)\npassword: a phrase of plain words, typed out\n" +
      "commit " + hex + hex + "\nsession" + u + "secret: " + ["test", "session", "secret"].join("-") + "\n",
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
