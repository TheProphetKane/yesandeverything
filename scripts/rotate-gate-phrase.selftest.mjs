// Self-test for rotate-gate-phrase.mjs.
//
//   node scripts/rotate-gate-phrase.selftest.mjs
//
// Copies the script into a temp tree with one gated page and one page that compares v === 'up' for
// a vote. The script once took the second for a gate, and --harden broke its whole script. Every
// phrase here is invented for the test, and no message prints one.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const ok = (cond, what, detail) => {
  if (cond) { console.log("  ok    " + what); return; }
  failed++;
  console.log("  FAIL  " + what + (detail ? "\n        " + detail : ""));
};

const FIRST = "invented-first-words";
const SECOND = "invented-second-words";
const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");

const GATED = `<!doctype html>
<form id="gateForm"><input id="pw"></form>
<script>
(function(){
  document.getElementById('gateForm').addEventListener('submit', function(e){
    e.preventDefault();
    var v = document.getElementById('pw').value;
    if (v === '${FIRST}') { document.body.className = 'open'; }
  });
})();
</script>
`;
const BOARD = `<!doctype html>
<script>
function tally(votes){ var u = 0; votes.forEach(function(v){ if (v === 'up') u++; }); return u; }
</script>
`;

const tree = mkdtempSync(join(tmpdir(), "yae-rotate-gate-"));
try {
  for (const d of ["scripts", "gated", "board"]) mkdirSync(join(tree, d));
  for (const f of ["rotate-gate-phrase.mjs", "atomic-write.mjs"]) copyFileSync(join(HERE, f), join(tree, "scripts", f));
  const gated = join(tree, "gated", "index.html");
  const board = join(tree, "board", "index.html");
  writeFileSync(gated, GATED);
  writeFileSync(board, BOARD);

  const run = (...args) => {
    const r = spawnSync(process.execPath, [join(tree, "scripts", "rotate-gate-phrase.mjs"), ...args], { encoding: "utf8" });
    const out = r.stdout + r.stderr;
    ok(!out.includes(FIRST) && !out.includes(SECOND), `${args[0]} prints no phrase`);
    ok(readFileSync(board).equals(Buffer.from(BOARD)), `${args[0]} leaves the page with no gate form byte for byte as it was`);
    return { status: r.status, out };
  };
  const parses = (html) => {
    try { new Function(html.match(/<script>([\s\S]*?)<\/script>/)[1]); return true; } catch { return false; }
  };

  const before = run("--check");
  ok(before.status === 1 && /1 gated page, 1 still comparing/.test(before.out), "--check counts the gated page alone and fails on its cleartext", `exit ${before.status}`);
  ok(readFileSync(gated, "utf8") === GATED, "--check writes nothing");

  const harden = run("--harden");
  const hardened = readFileSync(gated, "utf8");
  ok(harden.status === 0 && /1 page updated/.test(harden.out), "--harden updates one page", `exit ${harden.status}`);
  ok(!hardened.includes(FIRST) && hardened.includes(`GATE_SHA = "${sha(FIRST)}"`), "the hardened page holds the hash and not the phrase");
  ok(parses(hardened), "the hardened page's script still parses");

  const after = run("--check");
  ok(after.status === 0 && /1 gated page, 0 still comparing/.test(after.out), "--check passes once the page is hashed", `exit ${after.status}`);

  const set = run("--set", SECOND);
  const rotated = readFileSync(gated, "utf8");
  ok(set.status === 0 && /1 page updated/.test(set.out), "--set updates one page", `exit ${set.status}`);
  ok(rotated === hardened.replace(sha(FIRST), sha(SECOND)), "--set changes the hash and nothing else");
} finally {
  rmSync(tree, { recursive: true, force: true });
}

if (failed) { console.log("\nselftest FAILED: " + failed); process.exit(1); }
console.log("\nselftest passed");
