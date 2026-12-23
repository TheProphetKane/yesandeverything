// Self-test for check-status-json.ps1.
//
//   node scripts/check-status-json.selftest.mjs
//
// Runs a copy of the guard over fixture trees in a temp directory. Every run passes its own
// phrases file, made up here, so the real one is never opened.

import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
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

const CARD = {
  schemaVersion: 1, project: "Alpha", displayName: "Alpha", version: "v1.0.0", lastReleaseAt: "2026-12-01T00:00:00Z",
  workTreeClean: true, repoUrl: "https://example.invalid/alpha", stale: false, tags: ["fixture"],
};
const USAGE_TODAY = JSON.stringify({ generatedAt: "2026-12-01T00:00:00Z", day: "2026-12-01", projects: { Alpha: { input: 1 } } }, null, 2) + "\n";
const PHRASES = { hv: "plain fixture words", he: "fixture's other words", rv: "third fixture words", re: "fourth fixture words" };
const phraseText = (p) => [
  "Gated documents", "",
  `  https://yesandeverything.com/hordes/           viewer: ${p.hv}`,
  `                                                 editor: ${p.he}`,
  `  https://yesandeverything.com/brackish-rising/  viewer: ${p.rv}`,
  `                                                 editor: ${p.re}`,
  "", "  SESSION_SECRET: fixture", "",
].join("\r\n");

// files: relative path -> text. phrases: the phrases file's text, or null for no file.
const guard = (files, phrases) => {
  const tree = mkdtempSync(join(tmpdir(), "yae-status-guard-"));
  try {
    mkdirSync(join(tree, "scripts"));
    copyFileSync(join(HERE, "check-status-json.ps1"), join(tree, "scripts", "check-status-json.ps1"));
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(tree, rel)), { recursive: true });
      writeFileSync(join(tree, rel), text, "utf8");
    }
    const phraseFile = join(tree, "phrases.txt");
    if (phrases !== null) writeFileSync(phraseFile, phrases, "utf8");
    const run = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(tree, "scripts", "check-status-json.ps1"),
      "-PhraseFile", phraseFile], { encoding: "utf8" });
    return { status: run.status, out: run.stdout + run.stderr };
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
};
const tree = (card = {}, more = {}) => ({
  "status/data/Alpha.json": JSON.stringify({ ...CARD, ...card }, null, 2) + "\n",
  "dashboard/data/usage-today.json": USAGE_TODAY,
  ...more,
});
const why = (g) => `exit ${g.status}: ${g.out.trim()}`;
const noPhrase = (g) => Object.values(PHRASES).every((p) => !g.out.includes(p));

// The file list.
{
  const clean = guard(tree(), null);
  ok(clean.status === 0 && /1 status cards, 2 files/.test(clean.out), "a clean tree passes and prints how many cards it read", why(clean));
  ok(/comparison skipped/.test(clean.out), "an absent phrases file prints the skip line", why(clean));

  const empty = guard({}, null);
  ok(empty.status === 1 && /no status card found/.test(empty.out), "a tree with no status card fails", why(empty));
  const rollup = guard({ "status/data/constellation.json": "{}\n" }, null);
  ok(rollup.status === 1 && /no status card found/.test(rollup.out), "the portfolio roll-up alone does not count as a card", why(rollup));

  const cut = guard(tree({}, { "dashboard/data/usage-today.json": USAGE_TODAY.slice(0, 60) }), null);
  ok(cut.status === 1 && /usage-today\.json/.test(cut.out), "a cut-off usage-today.json fails", why(cut));
}

// The phrase comparison.
{
  const text = phraseText(PHRASES);
  const clean = guard(tree(), text);
  ok(clean.status === 0 && /4 of 4 phrases read/.test(clean.out), "a clean tree passes with all four phrases compared", why(clean));

  for (const [key, label] of [["hv", "Hordes viewer"], ["he", "Hordes editor"], ["rv", "Rising viewer"], ["re", "Rising editor"]]) {
    const g = guard(tree({ note: `the gate takes ${PHRASES[key]} today` }), text);
    ok(g.status === 1 && /Alpha\.json: republishes/.test(g.out), `a status card quoting the ${label} phrase fails`, why(g));
    ok(noPhrase(g), `the failure on the ${label} phrase does not print it`);
  }

  // PowerShell's JSON writer turns an apostrophe into \u0027.
  const escaped = tree({ note: `the gate takes ${PHRASES.he}` });
  escaped["status/data/Alpha.json"] = escaped["status/data/Alpha.json"].replace("fixture's", "fixture\\u0027s");
  const esc = guard(escaped, text);
  ok(esc.status === 1 && /Alpha\.json: republishes/.test(esc.out), "a phrase with an escaped apostrophe is still found", why(esc));

  const dash = guard(tree({}, { "dashboard/data/usage.json": JSON.stringify({ note: PHRASES.rv }) + "\n" }), text);
  ok(dash.status === 1 && /usage\.json: republishes/.test(dash.out), "a dashboard data file quoting a phrase fails", why(dash));

  const none = guard(tree(), "nothing in here follows the layout\r\n");
  ok(none.status === 1 && /no phrase could be read/.test(none.out), "a phrases file that yields no phrase fails", why(none));

  const partial = guard(tree(), phraseText({ ...PHRASES, re: "abc" }));
  ok(/WARN: .*Rising editor/.test(partial.out) && /3 of 4 phrases read/.test(partial.out), "a phrase that cannot be used is named by its place, not its text", why(partial));
}

if (failed) { console.log("\nselftest FAILED: " + failed); process.exit(1); }
console.log("\nselftest passed");
