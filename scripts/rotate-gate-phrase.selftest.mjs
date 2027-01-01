// Self-test for rotate-gate-phrase.mjs.
//
//   node scripts/rotate-gate-phrase.selftest.mjs
//
// Copies the script into a temp tree with one gated page and one page that compares v === 'up' for
// a vote. The script once took the second for a gate, and --harden broke its whole script. Every
// phrase here is invented for the test, and no message prints one. The Budget launcher once kept
// the design pages' phrase in an array, with no gate form, and --check passed it. So --check runs
// on the repository's own pages too, and the launcher's script runs with invented digests. The
// list of pages comes from git in a repository and from a folder walk outside one, so the array
// case runs both ways, and an empty list fails.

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

  // A second page that keeps the phrase in an array, with an apostrophe ahead of it in the prose.
  const launcher = join(tree, "board", "launcher.html");
  const holding = (phrase) => `<!doctype html>\n<p>It's a bookmark.</p>\n<script>\nvar WORDS = ['other', '${phrase}']; // the launcher's\n</script>\n`;
  const arrayCase = (where) => {
    writeFileSync(launcher, holding(FIRST));
    const stray = run("--check");
    ok(stray.status === 1 && /3 site pages read/.test(stray.out) && /1 page holds a gate's phrase/.test(stray.out) && /launcher\.html/.test(stray.out),
      `--check fails on a page that keeps the phrase in an array and has no gate form, ${where}`, `exit ${stray.status}`);
    writeFileSync(launcher, holding(SECOND));
    ok(run("--check").status === 0, `--check passes a page whose quoted words open no gate, ${where}`);
  };
  arrayCase("outside a repository");

  // Git lists a new page that is not ignored, so these need no commit.
  const init = spawnSync("git", ["init", "-q", tree], { encoding: "utf8" });
  ok(init.status === 0, "the temporary folder becomes a repository", init.stderr);
  arrayCase("inside a repository");
  rmSync(launcher);

  // Every page ignored: git answers, and the list is empty.
  writeFileSync(join(tree, ".gitignore"), "*.html\n");
  const none = run("--check");
  ok(none.status === 1 && /0 site pages read/.test(none.out), "--check fails when git lists no page", `exit ${none.status}`);

  const set = run("--set", SECOND);
  const rotated = readFileSync(gated, "utf8");
  ok(set.status === 0 && /1 page updated/.test(set.out), "--set updates one page", `exit ${set.status}`);
  ok(rotated === hardened.replace(sha(FIRST), sha(SECOND)), "--set changes the hash and nothing else");
} finally {
  rmSync(tree, { recursive: true, force: true });
}

const own = spawnSync(process.execPath, [join(HERE, "rotate-gate-phrase.mjs"), "--check"], { encoding: "utf8" });
ok(own.status === 0, "no page of this site holds a gate's phrase in clear text", (own.stdout + own.stderr).trim());
const ownRead = Number(own.stdout.match(/(\d+) site pages? read/)?.[1] ?? 0);
ok(ownRead >= 20, "--check reads this site's pages", `${ownRead} read`);

// The launcher's own script, on a page of stand-in elements, with invented digests for its list.
{
  const html = readFileSync(join(HERE, "..", "budget", "index.html"), "utf8");
  const list = /GATE_SHAS = \[[^\]]*\]/;
  const script = (html.match(/<script>([\s\S]*?)<\/script>/) || ["", ""])[1];
  ok(list.test(script), "the launcher compares against a list of digests");
  const open = async (typed) => {
    const made = {};
    const element = (id) => made[id] ??= { value: "", textContent: "", hidden: null, on: {}, select() {},
      addEventListener(name, fn) { this.on[name] = fn; },
      classList: { add: () => { made[id].hidden = true; }, remove: () => { made[id].hidden = false; } } };
    const held = { getItem: () => null, setItem() {} };
    new Function("document", "sessionStorage", "fetch", script.replace(list, `GATE_SHAS = ["${sha(FIRST)}", "${sha(SECOND)}"]`))(
      { getElementById: element }, held, () => Promise.reject(new Error("no network here")));
    element("pw").value = typed;
    await element("gate-submit").on.click();
    return { opened: element("app").hidden === false, error: element("gate-err").textContent };
  };
  for (const [typed, want, what] of [[FIRST, true, "its first phrase"], [` ${SECOND} `, true, "its second phrase, spaces around it"],
    [sha(FIRST), false, "a digest typed in"], ["", false, "nothing typed"]]) {
    const r = await open(typed);
    ok(r.opened === want && (r.error === "") === want, `the launcher ${want ? "opens" : "stays shut"} on ${what}`, JSON.stringify(r.opened));
  }
}

if (failed) { console.log("\nselftest FAILED: " + failed); process.exit(1); }
console.log("\nselftest passed");
