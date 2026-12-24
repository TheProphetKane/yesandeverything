// Self-test for two blocks of check-dashboard-live.ps1: the sync with origin, and the gate on
// the design documents.
//
//   node scripts/check-dashboard-live.selftest.mjs
//
// The whole script reads the live site, so each block is cut out between its markers and run
// alone, in a scratch repository or beside a stand-in verify script. Nothing here uses the network.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "check-dashboard-live.ps1"), "utf8");
const scratch = mkdtempSync(join(tmpdir(), "hub-live-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));

let failed = 0;
const ok = (cond, what, r) => {
  if (cond) { console.log("  ok    " + what); return; }
  failed++;
  console.log("  FAIL  " + what + (r ? "\n        " + JSON.stringify(r) : ""));
};
const git = (...args) => {
  const r = spawnSync("git", args, { encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
};

// Runs one block as scripts/block.ps1 under root and returns what it added to the two lists.
const block = (name, root) => {
  const cut = source.match(new RegExp(`# block:${name}:begin\\r?\\n([\\s\\S]*?)# block:${name}:end`));
  if (!cut) return { fail: [], note: [], raw: `no ${name} block between markers` };
  mkdirSync(join(root, "scripts"), { recursive: true });
  const file = join(root, "scripts", "block.ps1");
  writeFileSync(file, [
    '$ErrorActionPreference = "Continue"', "$MaxUnsyncedHours = 6", "$fail = @()", "$note = @()",
    cut[1],
    '"RESULT " + (ConvertTo-Json -Compress -InputObject @{ fail = @($fail); note = @($note) })', "",
  ].join("\n"));
  const run = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file], { encoding: "utf8", env });
  const line = run.stdout.split(/\r?\n/).find((l) => l.startsWith("RESULT "));
  return line ? JSON.parse(line.slice(7)) : { fail: [], note: [], raw: run.stdout + run.stderr };
};

try {
  // The sync with origin: a clone with nothing to push or pull, then the same clone with origin gone.
  {
    const origin = join(scratch, "origin.git"), root = join(scratch, "clone");
    git("init", "-q", "--bare", "-b", "main", origin);
    git("init", "-q", "-b", "main", root);
    git("-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "--allow-empty", "-m", "first");
    git("-C", root, "remote", "add", "origin", origin);
    git("-C", root, "push", "-q", "-u", "origin", "main");

    const good = block("sync", root);
    ok(good.fail.length === 0 && good.note.some((n) => /0 ahead and 0 behind/.test(n)), "a fetch that works adds no failure", good);

    renameSync(origin, origin + ".gone");
    const bad = block("sync", root);
    ok(bad.fail.length === 1 && /git fetch origin failed .*last successful fetch/.test(bad.fail[0]), "a fetch that fails is a failure", bad);
    ok(bad.note.some((n) => /0 ahead and 0 behind/.test(n)), "the counts are still taken after a failed fetch", bad);
  }

  // The gate on the design documents, with verify.ps1 replaced.
  {
    const gate = (name, verify) => {
      const root = join(scratch, name);
      mkdirSync(join(root, "workers", "gated-docs"), { recursive: true });
      if (verify !== null) writeFileSync(join(root, "workers", "gated-docs", "verify.ps1"), verify);
      return block("gate", root);
    };
    const pass = gate("pass", 'Write-Host "PASS  Hordes: asks for a password"\nexit 0\n');
    ok(pass.fail.length === 0 && pass.note.some((n) => /design documents/.test(n)), "a gate that passes its check adds a note and no failure", pass);

    const long = "Hordes: the plain http address answers a redirect to https  got 200 to '' " + "x".repeat(150);
    const bad = gate("bad", `Write-Host "PASS  Hordes: asks for a password"\nWrite-Host "FAIL  ${long}"\nWrite-Host "FAIL  Rising: cannot be framed"\nWrite-Host "=== OVERALL: FAIL (2) ==="\nexit 1\n`);
    ok(bad.fail.length === 2 && bad.fail[0].includes(long) && bad.fail[1].includes("Rising: cannot be framed"), "every line the gate check fails on is a failure, whole", bad);
    ok(bad.fail.length > 0 && bad.fail.every((f) => f.includes("workers\\gated-docs\\deploy.ps1")), "the failure names the deploy", bad);

    const mute = gate("mute", "exit 3\n");
    ok(mute.fail.length === 1 && /exit 3/.test(mute.fail[0]), "a gate check that stops without a reason is a failure", mute);

    const gone = gate("gone", null);
    ok(gone.fail.length === 1 && /verify\.ps1 is missing/.test(gone.fail[0]), "a missing gate check is a failure", gone);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(failed ? `\nselftest FAILED: ${failed}` : "\nselftest passed");
process.exit(failed ? 1 : 0);
