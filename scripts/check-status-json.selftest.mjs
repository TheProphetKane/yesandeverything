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

const USAGE = (projects = { Alpha: { totalCost: 1, daily: [{ d: "2026-12-01", cost: 1 }] } }, more = {}) =>
  JSON.stringify({ generatedAt: "2026-12-01T00:00:00Z", projects, ...more }, null, 2) + "\n";
const TODAY = (...names) => JSON.stringify({ day: "2026-12-01", projects: Object.fromEntries(names.map((n) => [n, { input: 1 }])) }) + "\n";
// The June 2026 estimate with all four token parts counted, at 1.51 dollars per million.
const TOTALS = { estTokens: 2370571765, estCostUSD: 3568.53 };
const BACKFILL_OF = (totals) => JSON.stringify({ totals, projects: {} }) + "\n";
const BACKFILL = (...names) => JSON.stringify({ totals: TOTALS, projects: Object.fromEntries(names.map((n) => [n, { perDay: [{ d: "2026-07-01", estCostUSD: 1 }] }])) }) + "\n";
const REGISTRY = (...projects) => JSON.stringify({ projects }) + "\n";

// A git hook sets GIT_DIR and its relatives, which would point the fixtures at the real repository.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("GIT_")));

// files: relative path -> text, or null to leave that file out. phrases: the phrases file's text, or null for no file.
// args: more arguments for the guard. ignore: the lines of an ignore file, which makes the tree a repository; a tree
// without one is a plain folder, and git cannot answer about it. track: paths added to git, ignored or not. gone: paths
// deleted from the disk after that. outer: the tree stands inside another repository, which ignores all of it.
const guard = (files, phrases, { args = [], ignore = null, track = [], gone = [], outer = false } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "yae-status-guard-")), tree = join(root, "site");
  const git = (cwd, ...a) => {
    const r = spawnSync("git", a, { cwd, env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  };
  try {
    mkdirSync(join(tree, "scripts"), { recursive: true });
    for (const f of ["check-status-json.ps1", "git-guard.ps1"]) copyFileSync(join(HERE, f), join(tree, "scripts", f));
    for (const [rel, text] of Object.entries(files)) {
      if (text === null) continue;
      mkdirSync(dirname(join(tree, rel)), { recursive: true });
      writeFileSync(join(tree, rel), text, "utf8");
    }
    if (outer) {
      writeFileSync(join(root, ".gitignore"), "*\n", "utf8");
      git(root, "init", "-q");
    }
    if (ignore) {
      writeFileSync(join(tree, ".gitignore"), ignore.join("\n") + "\n", "utf8");
      git(tree, "init", "-q", "-b", "main");
      if (track.length) git(tree, "add", "-f", "--", ...track);
      for (const rel of gone) rmSync(join(tree, rel));
    }
    const phraseFile = join(tree, "phrases.txt");
    if (phrases !== null) writeFileSync(phraseFile, phrases, "utf8");
    const run = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(tree, "scripts", "check-status-json.ps1"),
      "-PhraseFile", phraseFile, ...args], { env, encoding: "utf8" });
    return { status: run.status, out: run.stdout + run.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};
const tree = (card = {}, more = {}) => ({
  "status/data/Alpha.json": JSON.stringify({ ...CARD, ...card }, null, 2) + "\n",
  "dashboard/data/usage.json": USAGE(),
  "dashboard/data/usage-today.json": USAGE_TODAY,
  "dashboard/data/backfill.json": BACKFILL("Alpha"),
  "dashboard/data/health-trend.json": JSON.stringify({ rows: [] }) + "\n",
  "data/projects.json": REGISTRY({ id: "Alpha" }, { id: "Beta", usageOnly: true }),
  ...more,
});
const why = (g) => `exit ${g.status}: ${g.out.trim()}`;
const noPhrase = (g) => Object.values(PHRASES).every((p) => !g.out.includes(p));

// The file list.
{
  const clean = guard(tree(), null);
  ok(clean.status === 0 && /1 status cards, 5 files/.test(clean.out), "a clean tree passes and prints how many cards it read", why(clean));
  ok(/comparison skipped/.test(clean.out), "an absent phrases file prints the skip line", why(clean));

  const empty = guard({}, null);
  ok(empty.status === 1 && /no status card found/.test(empty.out), "a tree with no status card fails", why(empty));
  const rollup = guard({ "status/data/constellation.json": "{}\n" }, null);
  ok(rollup.status === 1 && /no status card found/.test(rollup.out), "the portfolio roll-up alone does not count as a card", why(rollup));

  const cut = guard(tree({}, { "dashboard/data/usage-today.json": USAGE_TODAY.slice(0, 60) }), null);
  ok(cut.status === 1 && /usage-today\.json/.test(cut.out), "a cut-off usage-today.json fails", why(cut));
}

// A file that should be there and is not. queue.json is optional: the clean tree has none.
{
  for (const f of ["usage.json", "usage-today.json", "backfill.json", "health-trend.json"]) {
    const g = guard(tree({}, { ["dashboard/data/" + f]: null }), null);
    ok(g.status === 1 && g.out.includes(`dashboard/data/${f}: missing`), `a tree without ${f} fails and names it`, why(g));
  }
  const card = guard(tree({}, { "data/projects.json": REGISTRY({ id: "Alpha" }, { id: "Gamma" }, { id: "Beta", usageOnly: true }) }), null);
  ok(card.status === 1 && /status\/data\/Gamma\.json: missing/.test(card.out), "a registry project with no card fails and names it", why(card));
  ok(!/Beta/.test(card.out), "a project that reports usage only needs no card", why(card));
  const none = guard(tree({}, { "data/projects.json": null }), null);
  ok(none.status === 1 && /data\/projects\.json: /.test(none.out), "a tree with no registry fails", why(none));
  const blank = guard(tree({}, { "data/projects.json": REGISTRY() }), null);
  ok(blank.status === 1 && /data\/projects\.json: /.test(blank.out), "a registry that lists no project fails", why(blank));
}

// Two things may stand in these folders and never ship: a card the registry has no project for, and the work queue. The
// ignore file keeps them back, so git tracking one is a failure, and so is one that the next release would add.
{
  const beta = "status/data/Beta.json", delta = "status/data/Delta.json", queue = "dashboard/data/queue.json";
  const card = (name) => JSON.stringify({ ...CARD, project: name, displayName: name }) + "\n";
  const rows = JSON.stringify({ items: [{ title: "a made-up row" }] }) + "\n";
  const run = (path, text, repo) => guard(tree({}, { [path]: text }), null, repo);
  const named = (g, path) => g.status === 1 && g.out.includes(`  ${path}: `);
  for (const [path, text, what] of [
    [beta, card("Beta"), "a card for a project that reports usage only"],
    [delta, card("Delta"), "a card for a name the registry does not hold"],
    [queue, rows, "a work queue with a row in it"],
  ]) {
    const tracked = run(path, text, { ignore: [path], track: [path] });
    ok(named(tracked, path), `${what} fails once git tracks it, past the ignore file`, why(tracked));
    const loose = run(path, text, { ignore: [] });
    ok(named(loose, path), `${what} fails when the next release would add it`, why(loose));
    const kept = run(path, text, { ignore: [path] });
    ok(kept.status === 0, `${what} passes while git ignores it`, why(kept));
  }
  const gone = run(beta, card("Beta"), { ignore: [], track: [beta], gone: [beta] });
  ok(gone.status === 0, "a tracked card already deleted from the disk passes, because a release takes it out", why(gone));

  const sentinel = run(queue, '{ "private": true }\n', { ignore: [], track: [queue] });
  ok(sentinel.status === 0, "a tracked queue file that is the private sentinel passes", why(sentinel));
  const more = run(queue, JSON.stringify({ private: true, itemsTotal: 3 }) + "\n", { ignore: [], track: [queue] });
  ok(named(more, queue), "a tracked queue file that holds more than the sentinel fails", why(more));

  // Git looks upward for a repository, and the one it finds there can ignore this whole folder.
  const plain = run(queue, rows, { outer: true });
  ok(named(plain, queue) && /git could not say/.test(plain.out), "where git cannot answer for this folder, one line says so and nothing counts as ignored", why(plain));
}

// The content rules.
{
  const { tags, ...untagged } = CARD;
  const key = guard(tree({}, { "status/data/Alpha.json": JSON.stringify(untagged) + "\n" }), null);
  ok(key.status === 1 && /Alpha\.json: missing required key 'tags'/.test(key.out), "a card without a required key fails", why(key));
  const garbled = guard(tree({ note: "one \u00e2\u20ac two" }), null);
  ok(garbled.status === 1 && /Alpha\.json: contains mojibake/.test(garbled.out), "a card with garbled text fails", why(garbled));
  const zero = guard(tree({}, { "status/data/Alpha.json": JSON.stringify(CARD).replace("fixture", "fix\0ture") + "\n" }), null);
  ok(zero.status === 1 && /Alpha\.json: embedded NUL/.test(zero.out), "a card with an embedded zero byte fails", why(zero));
}

// A private project's spend.
{
  // Architecture was on no list, and its daily rows sat in the public feed until 2026-12-24.
  const rows = { daily: [{ d: "2026-12-01", cost: 1 }] };
  const daily = guard(tree({}, { "dashboard/data/usage.json": USAGE({ Skylight: rows, Architecture: rows }) }), null);
  ok(daily.status === 1 && ["Skylight", "Architecture"].every((n) => daily.out.includes(`usage.json: projects.${n}.daily`)), "a private daily row in usage.json fails", why(daily));
  const total = guard(tree({}, { "dashboard/data/usage.json": USAGE({ Skylight: { totalCost: 1 } }) }), null);
  ok(total.status === 0, "a private project's all-time total in usage.json passes", why(total));
  const odd = guard(tree({}, { "dashboard/data/usage.json": USAGE(undefined, { spendAnomalies: [{ project: "Counselor" }] }) }), null);
  ok(odd.status === 1 && /spendAnomalies carries 1 row/.test(odd.out), "a private spend anomaly in usage.json fails", why(odd));
  const today = guard(tree({}, { "dashboard/data/usage-today.json": TODAY("Alpha", "Skylight") }), null);
  ok(today.status === 1 && /usage-today\.json: projects\.Skylight/.test(today.out), "a private project in usage-today.json fails", why(today));
  const back = guard(tree({}, { "dashboard/data/backfill.json": BACKFILL("Alpha", "Counselor") }), null);
  ok(back.status === 1 && /backfill\.json: projects\.Counselor/.test(back.out), "a private project in backfill.json fails", why(back));
  const cardless = guard(tree({}, { "dashboard/data/usage-today.json": TODAY("Alpha", "Beta") }), null);
  ok(cardless.status === 0 && /WARN: usage-today\.json .*Beta/.test(cardless.out), "a project with no card in usage-today.json is a warning, not a failure", why(cardless));
}

// A feed with no project in it. The guard used to stop on the first of these with a fault of its own, and pass the second.
{
  for (const [what, text] of [["an empty set of projects", USAGE({})], ["no projects at all", '{ "generatedAt": "2026-12-01T00:00:00Z" }\n']]) {
    const g = guard(tree({}, { "dashboard/data/usage.json": text }), null);
    ok(g.status === 1 && /usage\.json: lists no project/.test(g.out), `a usage.json with ${what} fails and says why`, why(g));
  }
}

// The withheld list names only projects the feed holds.
{
  const feed = (...withheld) => tree({}, { "dashboard/data/usage.json":
    USAGE({ Alpha: { totalCost: 1 }, Skylight: { totalCost: 1 } }, { dailyCurvesWithheld: withheld }) });
  const held = guard(feed("Skylight"), null);
  ok(held.status === 0, "a withheld list of projects the feed holds passes", why(held));
  const stray = guard(feed("Counselor", "Skylight"), null);
  ok(stray.status === 1 && /usage\.json: dailyCurvesWithheld names Counselor, and/.test(stray.out), "a withheld name missing from the feed fails, and only that name is printed", why(stray));
  const cased = guard(feed("skylight"), null);
  ok(cased.status === 1 && /dailyCurvesWithheld names skylight/.test(cased.out), "a withheld name in another case fails", why(cased));
}

// The backfill counts all four token parts, so its totals sit in a band of dollars per million.
{
  const back = (totals) => guard(tree({}, { "dashboard/data/backfill.json": BACKFILL_OF(totals) }), null);
  const four = back(TOTALS);
  ok(four.status === 0, "a backfill that counts all four token parts passes", why(four));
  // The totals published in June 2026, which count input and output alone.
  const two = back({ estTokens: 61519144, estCostUSD: 3568.53 });
  ok(two.status === 1 && /backfill\.json: totals come to 58\.01 dollars per million/.test(two.out), "a backfill that leaves out cache fails and prints its price", why(two));
  const cheap = back({ estTokens: 1e9, estCostUSD: 400 });
  ok(cheap.status === 1 && /totals come to 0\.40 dollars per million/.test(cheap.out), "a backfill cheaper than a cache read fails", why(cheap));
  for (const [totals, what] of [[undefined, "no totals"], [{ estTokens: 0, estCostUSD: 5 }, "no tokens"], [{ estTokens: 5 }, "no dollars"]]) {
    const g = back(totals);
    ok(g.status === 1 && /backfill\.json: totals\.estTokens and/.test(g.out), `a backfill with ${what} fails`, why(g));
  }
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

// -UsageOnly is the data sync's run: the two usage files, held to every rule the full run holds them to.
{
  const usage = "dashboard/data/usage.json", today = "dashboard/data/usage-today.json";
  const two = { [usage]: USAGE(), [today]: USAGE_TODAY };
  const only = (more = {}) => guard({ ...two, ...more }, phraseText(PHRASES), { args: ["-UsageOnly"] });
  const clean = only();
  ok(clean.status === 0, "-UsageOnly passes the two usage files with nothing beside them", why(clean));
  const rest = only({
    "status/data/Alpha.json": JSON.stringify({ note: PHRASES.rv }), "status/data/Beta.json": "{", "data/projects.json": "{",
    "dashboard/data/health-trend.json": '{ "rows": [', "dashboard/data/backfill.json": '{ "projects": { "Skylight": {} } }', "dashboard/data/queue.json": "[]",
  });
  ok(rest.status === 0, "-UsageOnly is not stopped by a fault in any other file", why(rest));

  const rows = { daily: [{ d: "2026-12-01", cost: 1 }] };
  for (const [what, more, said] of [
    ["a missing usage.json", { [usage]: null }, /usage\.json: missing/],
    ["a missing usage-today.json", { [today]: null }, /usage-today\.json: missing/],
    ["a cut-off usage.json", { [usage]: USAGE().slice(0, 60) }, /  usage\.json: does not/],
    ["garbled text", { [usage]: USAGE(undefined, { note: "one \u00e2\u20ac two" }) }, /  usage\.json: contains mojibake/],
    ["a feed with no project in it", { [usage]: USAGE({}) }, /  usage\.json: lists no project/],
    ["a private project's daily rows", { [usage]: USAGE({ Skylight: rows }) }, /  usage\.json: projects\.Skylight\.daily/],
    ["a private spend anomaly", { [usage]: USAGE(undefined, { spendAnomalies: [{ project: "Counselor" }] }) }, /  usage\.json: spendAnomalies carries 1 row/],
    ["a withheld name the feed does not hold", { [usage]: USAGE(undefined, { dailyCurvesWithheld: ["Counselor"] }) }, /  usage\.json: dailyCurvesWithheld names Counselor/],
    ["a private project in the one-day summary", { [today]: TODAY("Alpha", "Skylight") }, /  usage-today\.json: projects\.Skylight/],
    ["a quoted access phrase", { [usage]: USAGE(undefined, { note: PHRASES.rv }) }, /  usage\.json: republishes/],
  ]) {
    const g = only(more);
    ok(g.status === 1 && said.test(g.out), `-UsageOnly refuses ${what}`, why(g));
  }
}

if (failed) { console.log("\nselftest FAILED: " + failed); process.exit(1); }
console.log("\nselftest passed");
