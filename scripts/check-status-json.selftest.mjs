// Self-test for check-status-json.ps1.
//
//   node scripts/check-status-json.selftest.mjs
//
// Runs a copy of the guard over fixture trees in a temp directory. Every run passes its own
// phrases file, made up here, so the real one is never opened.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync } from "node:fs";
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

// A project's entry in the feed, in the collector's shape.
const ROWS = { daily: [{ d: "2026-12-01", input: 1, costUSD: 1 }] };
const FIGURES = { allTime: { input: 10, output: 20, costUSD: 1.5 }, sessions: 3, models: { opus: { input: 10, output: 20, costUSD: 1.5 } } };
const PRIVATE_ENTRY = { asOf: "2026-12-04", ...FIGURES, daily: [] };
const USAGE = (projects = { Alpha: { ...FIGURES, ...ROWS } }, more = {}) =>
  JSON.stringify({ generatedAt: "2026-12-01T00:00:00Z", projects, ...more }, null, 2) + "\n";
const TODAY = (...names) => JSON.stringify({ day: "2026-12-01", projects: Object.fromEntries(names.map((n) => [n, { input: 1 }])) }) + "\n";
// The June 2026 estimate with all four token parts counted, at 1.51 dollars per million.
const TOTALS = { estTokens: 2370571765, estCostUSD: 3568.53 };
const BACKFILL_OF = (totals) => JSON.stringify({ totals, projects: {} }) + "\n";
const BACKFILL = (...names) => JSON.stringify({ totals: TOTALS, projects: Object.fromEntries(names.map((n) => [n, { perDay: [{ d: "2026-07-01", estCostUSD: 1 }] }])) }) + "\n";
const REGISTRY = (...projects) => JSON.stringify({ projects }) + "\n";
const TREND = (...names) => JSON.stringify({ rows: names.map((n, i) => ({ d: `2026-12-0${i + 1}`, projects: { Alpha: { health: 80 }, [n]: { health: 81 } } })) }) + "\n";
// The names on the guard's typed private list, typed again here: read from the script, they would shrink with it.
const SEVEN = ["Skylight", "Counselor", "Kounselor", "Guardian", "CoiledGuardian", "SignalRD", "Architecture"];

// A git hook sets GIT_DIR and its relatives, which would point the fixtures at the real repository.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("GIT_")));

// files: relative path -> text, or null to leave that file out. phrases: the phrases file's text, or null for no file.
// args: more arguments for the guard. ignore: the lines of an ignore file, which makes the tree a repository; a tree
// without one is a plain folder, and git cannot answer about it. track: paths added to git, ignored or not. gone: paths
// deleted from the disk after that. outer: the tree stands inside another repository, which ignores all of it.
// commit: path -> text, what the last commit holds; the files are written over it. read: a path whose bytes come back.
const guard = (files, phrases, { args = [], ignore = null, track = [], gone = [], outer = false, commit = null, read = null } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "yae-status-guard-")), tree = join(root, "site");
  const git = (cwd, ...a) => {
    const r = spawnSync("git", a, { cwd, env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  };
  try {
    mkdirSync(join(tree, "scripts"), { recursive: true });
    for (const f of ["check-status-json.ps1", "git-guard.ps1"]) copyFileSync(join(HERE, f), join(tree, "scripts", f));
    const put = (set) => {
      for (const [rel, text] of Object.entries(set)) {
        if (text === null) continue;
        mkdirSync(dirname(join(tree, rel)), { recursive: true });
        writeFileSync(join(tree, rel), text, "utf8");
      }
    };
    if (commit) {
      put(commit);
      git(tree, "init", "-q", "-b", "main");
      git(tree, "add", "--", ...Object.keys(commit));
      git(tree, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "last");
    }
    put(files);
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
    return { status: run.status, out: run.stdout + run.stderr, bytes: read && readFileSync(join(tree, read)) };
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
  "data/projects.json": REGISTRY({ id: "Alpha" }, { id: "Beta", usageOnly: true }, { id: "Skylight", usageOnly: true }),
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

// Three things may stand in these folders and never ship: a card the registry has no project for, the work queue, and a
// file the guard does not know, as the collector's own state file is. The ignore file keeps them back, so git tracking one is a failure, and so is one that the next release would add.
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
    ["dashboard/data/.usage-state.json", "{}\n", "the collector's state file"],
    ["dashboard/data/old/usage.json", USAGE(), "a file in a folder below"],
    ["status/data/Alpha.json.bak", card("Alpha"), "a copy of a card under another ending"],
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

  const keep = run("status/data/.gitkeep", "", { ignore: [], track: ["status/data/.gitkeep"] });
  ok(keep.status === 0, "the empty file that keeps the card folder in git passes", why(keep));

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

  const whole = JSON.stringify(CARD, null, 2) + "\n";
  const padded = guard(tree({}, { "status/data/Alpha.json": whole + "\0".repeat(700) }), null, { read: "status/data/Alpha.json" });
  ok(padded.status === 0 && /Alpha\.json: stripped 700 trailing NUL/.test(padded.out), "a card with zero bytes after its end passes, and the output says what was taken off", why(padded));
  ok(padded.bytes.equals(Buffer.from(whole, "utf8")), "the card on the disk then holds its own bytes and nothing after them", `${padded.bytes.length} bytes, not ${whole.length}`);
  // This one ends on a brace, so only the parser can tell that the rest is gone.
  const text = USAGE(), inner = text.slice(0, text.lastIndexOf("}", text.lastIndexOf("}") - 1) + 1);
  const cut = guard(tree({}, { "dashboard/data/usage.json": inner + "\n" }), null);
  ok(cut.status === 1 && /  usage\.json: does not parse/.test(cut.out), "a usage.json cut off at an inner closing brace fails", why(cut));
  const { schemaVersion, ...unversioned } = CARD;
  for (const [what, card, said] of [
    ["whose stale flag is a sentence", { ...CARD, stale: "the last write failed" }, /Alpha\.json: 'stale' is String, not a boolean/],
    ["whose staleReason is not text", { ...CARD, staleReason: true }, /Alpha\.json: 'staleReason' is Boolean, not a string/],
    ["of another schema version", { ...CARD, schemaVersion: 2 }, /Alpha\.json: schemaVersion 2 does not match expected 1/],
    ["with no schema version", unversioned, /Alpha\.json: missing schemaVersion/],
  ]) {
    const g = guard(tree({}, { "status/data/Alpha.json": JSON.stringify(card) + "\n" }), null);
    ok(g.status === 1 && said.test(g.out), `a card ${what} fails`, why(g));
  }
}

// A private project's spend.
{
  // Architecture was on no list, and its daily rows sat in the public feed until 2026-12-24. The registry here calls
  // none of the seven usageOnly, so the typed list alone can refuse them.
  const files = {
    "dashboard/data/usage.json": USAGE(Object.fromEntries(SEVEN.map((n) => [n, { ...PRIVATE_ENTRY, ...ROWS }]))),
    "dashboard/data/usage-today.json": TODAY("Alpha", ...SEVEN),
    "dashboard/data/backfill.json": BACKFILL("Alpha", ...SEVEN),
    "dashboard/data/health-trend.json": TREND(...SEVEN),
    "data/projects.json": REGISTRY({ id: "Alpha" }, ...SEVEN.map((id) => ({ id }))),
  };
  const all = guard(tree({}, files), null);
  for (const [what, said] of [
    ["daily rows in usage.json", (n) => `  usage.json: projects.${n}.daily carries`],
    ["spend in usage-today.json", (n) => `  usage-today.json: projects.${n} carries`],
    ["spend in backfill.json", (n) => `  backfill.json: projects.${n} carries`],
    ["health in health-trend.json", (n) => `  health-trend.json: names ${n}, a private project`],
  ]) {
    const missed = SEVEN.filter((n) => !all.out.includes(said(n)));
    ok(all.status === 1 && missed.length === 0, `each of the seven private projects fails for its ${what}`, `not named: ${missed.join(", ")}\n` + why(all));
  }
  const total = guard(tree({}, { "dashboard/data/usage.json": USAGE({ Skylight: PRIVATE_ENTRY }) }), null);
  ok(total.status === 0, "a private project's dated lifetime figures in usage.json pass", why(total));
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
    USAGE({ Alpha: FIGURES, Skylight: PRIVATE_ENTRY }, { dailyCurvesWithheld: withheld }) });
  const held = guard(feed("Skylight"), null);
  ok(held.status === 0, "a withheld list of projects the feed holds passes", why(held));
  const stray = guard(feed("Counselor", "Skylight"), null);
  ok(stray.status === 1 && /usage\.json: dailyCurvesWithheld names Counselor, and/.test(stray.out), "a withheld name missing from the feed fails, and only that name is printed", why(stray));
  const cased = guard(feed("skylight"), null);
  ok(cased.status === 1 && /dailyCurvesWithheld names skylight/.test(cased.out), "a withheld name in another case fails", why(cased));
}

// The health history names only registered projects. One that now reports usage only may stand in it: its card was public then.
{
  const trend = (name) => guard(tree({}, { "dashboard/data/health-trend.json": TREND(name) }), null);
  const stray = trend("Delta");
  ok(stray.status === 1 && /health-trend\.json: names Delta, which is not in data\/projects\.json/.test(stray.out) && !/names Alpha/.test(stray.out),
    "a health row for a name the registry does not hold fails, and only that name is printed", why(stray));
  const old = trend("Beta");
  ok(old.status === 0, "a health row for a project that reports usage only passes", why(old));
}

// What usage.json may hold, in the full run and in the data sync's.
for (const [run, args] of [["the full run", []], ["-UsageOnly", ["-UsageOnly"]]]) {
  const usage = "dashboard/data/usage.json";
  const feed = (projects, more, opts) => guard(tree({}, { [usage]: USAGE({ Alpha: { ...FIGURES, ...ROWS }, ...projects }, more),
    "data/projects.json": REGISTRY({ id: "Alpha" }, ...["Beta", "Skylight", "Lexi", "Ring", "Scheduler"].map((id) => ({ id, usageOnly: true }))) }), null, { args, ...opts });

  // Who may ship daily rows.
  const beta = feed({ Beta: { ...PRIVATE_ENTRY, ...ROWS } });
  ok(beta.status === 1 && /  usage\.json: projects\.Beta\.daily/.test(beta.out), `${run} refuses daily rows of a project the registry calls usageOnly`, why(beta));
  const held = feed({ Alpha: { ...PRIVATE_ENTRY, ...ROWS } }, { dailyCurvesWithheld: ["Alpha"] });
  ok(held.status === 1 && /  usage\.json: projects\.Alpha\.daily/.test(held.out), `${run} refuses daily rows of a project on the withheld list`, why(held));
  const past = feed(Object.fromEntries(["Lexi", "Ring", "Scheduler"].map((n) => [n, { ...FIGURES, ...ROWS }])));
  ok(past.status === 0, `${run} passes the daily rows of the three stopped projects that were always public`, why(past));
  const stray = feed({ Delta: FIGURES });
  ok(stray.status === 1 && /  usage\.json: projects\.Delta is not in data\/projects\.json/.test(stray.out) && !/projects\.Alpha is not/.test(stray.out), `${run} refuses a project the registry does not hold`, why(stray));

  // What may stand beside the projects.
  for (const key of ["tasks", "spendAnomalies"]) {
    const g = feed({}, { [key]: [{ task: "a made-up routine", d: "2026-12-01", costUSD: 1 }] });
    ok(g.status === 1 && g.out.includes(`  usage.json: carries ${key} at the top level`), `${run} refuses a ${key} block`, why(g));
  }
  const nine = feed({}, { pricingVersion: "v1", pricingNote: "n", oldestRecord: "2026-04-28", dailyWindowDays: 30, dailyWindowFrom: "2026-11-02", dailyCurvesWithheld: [], dailyScopeNote: "n" });
  ok(nine.status === 0, `${run} passes the nine keys the collector publishes`, why(nine));

  // The lifetime figures of a private project: dated, and still for the month.
  for (const [what, asOf] of [["no date", undefined], ["a date that is not one", "2026-13-40"]]) {
    const g = feed({ Skylight: { ...PRIVATE_ENTRY, asOf } });
    ok(g.status === 1 && /  usage\.json: projects\.Skylight carries .* no asOf date/.test(g.out), `${run} refuses private lifetime figures with ${what}`, why(g));
  }
  const bare = feed({ Skylight: { daily: [] } });
  ok(bare.status === 0, `${run} passes a private project with no lifetime figures at all`, why(bare));
  const since = (now, was = PRIVATE_ENTRY) => feed({ Skylight: { ...PRIVATE_ENTRY, ...now } }, {}, { commit: { [usage]: USAGE({ Skylight: was }) } });
  for (const [field, now] of [
    ["allTime", { allTime: { ...FIGURES.allTime, costUSD: 1.75 } }],
    ["sessions", { sessions: 4 }],
    ["models", { models: { opus: { ...FIGURES.models.opus, output: 21 } } }],
    ["asOf", { asOf: "2026-12-05" }],
  ]) {
    const g = since(now);
    ok(g.status === 1 && g.out.includes(`  usage.json: projects.Skylight changed ${field} inside one month`), `${run} refuses a private project whose ${field} moved inside a month`, why(g));
  }
  const same = since({ allTime: { costUSD: 1.5, output: 20, input: 10 } });
  ok(same.status === 0 && !/not compared/.test(same.out), `${run} passes the same figures again, in any order`, why(same));
  const month = since({ asOf: "2027-01-01", sessions: 9, allTime: { ...FIGURES.allTime, costUSD: 9 } });
  ok(month.status === 0 && !/not compared/.test(month.out), `${run} passes new figures in a new month`, why(month));
  const first = since({}, { ...FIGURES, sessions: 2 });
  ok(first.status === 0, `${run} passes the first dated figures after an undated copy`, why(first));
  const alone = feed({ Skylight: PRIVATE_ENTRY });
  ok(alone.status === 0 && /Monthly figures not compared/.test(alone.out), `${run} says so when git has no last copy to compare`, why(alone));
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
  const two = { [usage]: USAGE(), [today]: USAGE_TODAY, "data/projects.json": REGISTRY({ id: "Alpha" }, { id: "Skylight" }) };
  const only = (more = {}) => guard({ ...two, ...more }, phraseText(PHRASES), { args: ["-UsageOnly"] });
  const clean = only();
  ok(clean.status === 0, "-UsageOnly passes the two usage files with only the registry beside them", why(clean));
  const rest = only({
    "status/data/Alpha.json": JSON.stringify({ note: PHRASES.rv }), "status/data/Beta.json": "{", "dashboard/data/.usage-state.json": "{",
    "dashboard/data/health-trend.json": '{ "rows": [', "dashboard/data/backfill.json": '{ "projects": { "Skylight": {} } }', "dashboard/data/queue.json": "[]",
  });
  ok(rest.status === 0, "-UsageOnly is not stopped by a fault in any other data file", why(rest));

  for (const [what, more, said] of [
    ["a missing usage.json", { [usage]: null }, /usage\.json: missing/],
    ["a missing usage-today.json", { [today]: null }, /usage-today\.json: missing/],
    ["a cut-off usage.json", { [usage]: USAGE().slice(0, 60) }, /  usage\.json: does not/],
    ["garbled text", { [usage]: USAGE(undefined, { pricingNote: "one \u00e2\u20ac two" }) }, /  usage\.json: contains mojibake/],
    ["a feed with no project in it", { [usage]: USAGE({}) }, /  usage\.json: lists no project/],
    ["a private project's daily rows", { [usage]: USAGE({ Skylight: { ...PRIVATE_ENTRY, ...ROWS } }) }, /  usage\.json: projects\.Skylight\.daily/],
    ["a missing registry", { "data/projects.json": null }, /  data\/projects\.json: could not be read/],
    ["a damaged registry", { "data/projects.json": "{" }, /  data\/projects\.json: could not be read/],
    ["a registry that lists no project", { "data/projects.json": REGISTRY() }, /  data\/projects\.json: lists no project/],
    ["a withheld name the feed does not hold", { [usage]: USAGE(undefined, { dailyCurvesWithheld: ["Counselor"] }) }, /  usage\.json: dailyCurvesWithheld names Counselor/],
    ["a private project in the one-day summary", { [today]: TODAY("Alpha", "Skylight") }, /  usage-today\.json: projects\.Skylight/],
    ["a quoted access phrase", { [usage]: USAGE(undefined, { pricingNote: PHRASES.rv }) }, /  usage\.json: republishes/],
  ]) {
    const g = only(more);
    ok(g.status === 1 && said.test(g.out), `-UsageOnly refuses ${what}`, why(g));
  }
}

if (failed) { console.log("\nselftest FAILED: " + failed); process.exit(1); }
console.log("\nselftest passed");
