// Self-test for health-trend.py, and for the workflow that runs it.
//
//   node scripts/health-trend.selftest.mjs
//
// Copies the script into a temp tree with one status card. A damaged health-trend.json once read
// as an empty series, and the run then wrote a single day over ninety. A finding's age is pinned
// too: it once read one day too high on a row written after noon. A card that could not be read once
// dropped its project from the day's row without a word. Only a project the registry gives a public
// card gets an entry. The actions of every workflow are held to a pinned commit at the end.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, existsSync, chmodSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const ok = (cond, what, detail) => {
  if (cond) { console.log("  ok    " + what); return; }
  failed++;
  console.log("  FAIL  " + what + (detail ? "\n        " + detail : ""));
};

const row = (d) => ({ d, projects: { Alpha: { health: 80 } } });
const SERIES = JSON.stringify({ generatedAt: "2026-01-02T00:00:00Z", days: 2, rows: [row("2026-01-01"), row("2026-01-02")] }, null, 2) + "\n";

// Which projects have a public card. The script takes an entry from no other card.
const registry = (tree, ...projects) => {
  mkdirSync(join(tree, "data"), { recursive: true });
  writeFileSync(join(tree, "data/projects.json"), JSON.stringify({ projects }));
};

// seed: the text of health-trend.json before the run, or null for no file.
const trend = (seed, ...args) => {
  const tree = mkdtempSync(join(tmpdir(), "yae-health-trend-"));
  try {
    for (const d of ["scripts", "status/data", "dashboard/data"]) mkdirSync(join(tree, d), { recursive: true });
    copyFileSync(join(HERE, "health-trend.py"), join(tree, "scripts", "health-trend.py"));
    writeFileSync(join(tree, "status/data/Alpha.json"), JSON.stringify({ barRaise: { health: 81, openFindings: [] } }));
    registry(tree, { id: "Alpha" });
    const out = join(tree, "dashboard/data/health-trend.json");
    if (seed !== null) writeFileSync(out, seed);
    const run = spawnSync("python", [join(tree, "scripts", "health-trend.py"), ...args], { encoding: "utf8" });
    return { status: run.status, out: (run.stdout + run.stderr).trim(), text: existsSync(out) ? readFileSync(out, "utf8") : null };
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
};

const fresh = trend(null);
ok(fresh.status === 0 && fresh.text && JSON.parse(fresh.text).rows.length === 1, "an absent file starts a one-day series", `exit ${fresh.status}: ${fresh.out}`);

const grown = trend(SERIES);
const days = grown.text ? JSON.parse(grown.text).rows.map((r) => r.d) : [];
ok(grown.status === 0 && days.length === 3 && days[0] === "2026-01-01", "today's row is added to the days already there", `exit ${grown.status}: ${grown.out}`);

for (const [what, seed] of [
  ["a cut-off file", SERIES.slice(0, 120)],
  ["an empty file", ""],
  ["a file with no list of rows", '{ "days": 2 }\n'],
  ["a file that is a bare list", "[]\n"],
]) {
  for (const args of [[], ["--backfill"]]) {
    const g = trend(seed, ...args);
    ok(g.status === 1 && g.text === seed && /git restore/.test(g.out),
      `${what} stops the ${args.length ? "backfill" : "run"}, is left as it was, and the message says how to restore it`, `exit ${g.status}: ${g.out}`);
  }
}

// An unreadable card: the same day's entry is kept, the row is saved, and the run fails by name.
{
  const tree = mkdtempSync(join(tmpdir(), "yae-health-trend-"));
  try {
    for (const d of ["scripts", "status/data", "dashboard/data"]) mkdirSync(join(tree, d), { recursive: true });
    copyFileSync(join(HERE, "health-trend.py"), join(tree, "scripts", "health-trend.py"));
    const out = join(tree, "dashboard/data/health-trend.json");
    const card = (id, health) => writeFileSync(join(tree, "status/data", id + ".json"), JSON.stringify({ barRaise: { health } }));
    const run = () => {
      const r = spawnSync("python", [join(tree, "scripts", "health-trend.py")], { encoding: "utf8" });
      const rows = JSON.parse(readFileSync(out, "utf8")).rows;
      return { status: r.status, out: (r.stdout + r.stderr).trim(), rows, last: rows[rows.length - 1] };
    };
    writeFileSync(out, JSON.stringify({ rows: [{ d: "2026-01-01", projects: { Alpha: { health: 10 }, Beta: { health: 20 }, Gamma: { health: 30 } } }] }));
    card("Alpha", 81);
    card("Beta", 62);
    // Architecture is listed as public here by mistake, and the script's own list must still hold it back.
    registry(tree, { id: "Alpha" }, { id: "Beta" }, { id: "Gamma" }, { id: "Architecture" }, { id: "Lantern", usageOnly: true });
    card("Architecture", 43);
    card("Lantern", 44);
    card("Stray", 45);
    const good = run();
    ok(good.status === 0 && good.last.projects.Beta.health === 62, "two good cards write two entries and exit clean", `exit ${good.status}: ${good.out}`);
    ok(!("Architecture" in good.last.projects), "a private project's card gets no entry", JSON.stringify(good.last));
    ok(!("Lantern" in good.last.projects), "a card for a project that reports usage only gets no entry", JSON.stringify(good.last));
    ok(!("Stray" in good.last.projects), "a card for a name the registry does not hold gets no entry", JSON.stringify(good.last));
    writeFileSync(join(tree, "status/data/Lantern.json"), "{");
    const quiet = run();
    ok(quiet.status === 0, "a damaged card that gets no entry does not fail the run", `exit ${quiet.status}: ${quiet.out}`);

    card("Alpha", 82);
    for (const [what, text] of [["cut", '{"barRaise": {"hea'], ["bare-list", "[]"]]) {
      writeFileSync(join(tree, "status/data/Beta.json"), text);
      const bad = run();
      ok(bad.last.projects.Beta && bad.last.projects.Beta.health === 62, `a ${what} card keeps the entry the day already had`, bad.out);
      ok(bad.last.projects.Alpha.health === 82 && bad.rows.length === 2, `the good card beside a ${what} one is still saved`, bad.out);
      ok(bad.status === 1 && /Beta\.json could not be read/.test(bad.out) && !/Alpha/.test(bad.out), `the run fails and names the ${what} card alone`, `exit ${bad.status}: ${bad.out}`);
    }

    // With no registry nothing says which cards are public.
    const held = readFileSync(out, "utf8");
    for (const [what, text] of [["missing", null], ["cut", '{ "projects": ['], ["blank", "{}"]]) {
      if (text === null) rmSync(join(tree, "data/projects.json"));
      else writeFileSync(join(tree, "data/projects.json"), text);
      const r = run();
      ok(r.status === 1 && /data\/projects\.json could not be read/.test(r.out) && readFileSync(out, "utf8") === held,
        `a ${what} registry stops the run and the series is left as it was`, `exit ${r.status}: ${r.out}`);
    }
    registry(tree, { id: "Alpha" }, { id: "Beta" }, { id: "Gamma" });

    // Gamma has an entry on an older day only, and that number must not be dated today.
    writeFileSync(join(tree, "status/data/Gamma.json"), "");
    const none = run();
    ok(none.status === 1 && !("Gamma" in none.last.projects) && /Gamma\.json could not be read/.test(none.out), "an entry from an earlier day is never carried into today", `exit ${none.status}: ${none.out}`);
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

// Yesterday's row: a card published after a day's last run belongs to that day. The checkout is a
// shallow clone, as the workflow's is, deepened by the workflow's own fetch step.
{
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("GIT_")));
  const yml = readFileSync(join(HERE, "..", ".github", "workflows", "sync-dashboard-data.yml"), "utf8");
  const fetch = (yml.match(/run: git (fetch .*--shallow-since=.*)/) || [, ""])[1].trim();
  ok(fetch !== "" && yml.indexOf("run: git " + fetch) < yml.indexOf("run: python3 scripts/health-trend.py"), "the workflow fetches some history before the health row is written");
  // The two days, taken from the script's own clock.
  const clock = spawnSync("python", ["-c", `
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
now = datetime.now(ZoneInfo("America/Chicago"))
print(now.date(), *[(now.date() - timedelta(days=n)) for n in (1, 2)], now.replace(hour=0, minute=0, second=0, microsecond=0).isoformat())
`], { encoding: "utf8" }).stdout.trim().split(" ");
  const [today, yesterday, before, midnight] = clock;
  // Seconds from the start of today, Central. The hour the clocks change by cannot move these across a midnight.
  const at = (seconds) => `@${Math.floor(Date.parse(midnight) / 1000) + seconds} +0000`;

  // cards: [seconds from the start of today, the cards as they stood]. deepen: run the workflow's fetch.
  const settle = (cards, deepen, stored, ...args) => {
    const dir = mkdtempSync(join(tmpdir(), "yae-health-day-"));
    try {
      const git = (cwd, args, when) => {
        const r = spawnSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
          { cwd, env: when ? { ...env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : env, encoding: "utf8" });
        if (r.status !== 0) throw new Error("git " + args.join(" ") + ": " + r.stderr);
        return r.stdout.trim();
      };
      const main = join(dir, "main"), runner = join(dir, "runner");
      for (const d of ["scripts", "status/data", "dashboard/data"]) mkdirSync(join(main, d), { recursive: true });
      copyFileSync(join(HERE, "health-trend.py"), join(main, "scripts", "health-trend.py"));
      writeFileSync(join(main, "dashboard/data/health-trend.json"), JSON.stringify({ rows: stored }));
      registry(main, { id: "Alpha" }, { id: "Beta" }, { id: "Lantern", usageOnly: true });
      git(main, ["init", "-q", "-b", "main"]);
      for (const [when, state] of cards) {
        for (const [id, text] of Object.entries(state)) writeFileSync(join(main, "status/data", id + ".json"), text);
        git(main, ["add", "-A"]);
        git(main, ["commit", "-q", "-m", "cards"], at(when));
      }
      git(dir, ["clone", "-q", "--depth", "1", "file://" + (process.platform === "win32" ? "/" : "") + main.replace(/\\/g, "/"), runner]);
      if (deepen) git(runner, fetch.match(/(?:[^\s"]|"[^"]*")+/g).map((a) => a.replaceAll('"', "")));
      const run = spawnSync("python", [join(runner, "scripts", "health-trend.py"), ...args], { env, encoding: "utf8" });
      const rows = JSON.parse(readFileSync(join(runner, "dashboard/data/health-trend.json"), "utf8")).rows;
      return { status: run.status, out: (run.stdout + run.stderr).trim(), day: (d) => (rows.find((r) => r.d === d) || {}).projects, count: rows.length };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const health = (n, extra) => JSON.stringify({ barRaise: { health: n, openFindings: [], ...extra } });
  const HOUR = 3600;
  const stored = [{ d: before, projects: { Alpha: { health: 10 } } }, { d: yesterday, projects: { Alpha: { health: 20 }, Beta: { health: 25 } } }];
  const cards = [
    [-20 * HOUR, { Alpha: health(20), Beta: health(25) }],
    [-1 * HOUR, { Alpha: health(30, { openFindings: [{ firstSeen: before }] }), Beta: '{"barRaise": {"hea', Architecture: health(43) }],
    [0, { Alpha: health(40), Beta: health(45) }],
  ];
  const late = settle(cards, true, stored);
  const told = (r) => `exit ${r.status}, ${yesterday} ${JSON.stringify(r.day(yesterday))}: ${r.out}`;
  ok(late.status === 0 && late.day(yesterday).Alpha.health === 30, "a card published after yesterday's last run is put into yesterday's row", told(late));
  ok(late.day(yesterday).Alpha.oldestOpen === 1, "a finding's age in that row is measured on yesterday's date", told(late));
  ok((late.day(yesterday).Beta || {}).health === 25 && /Beta\.json could not be read/.test(late.out), "a card that was damaged at the end of yesterday keeps the stored entry", told(late));
  ok(!("Architecture" in late.day(yesterday)), "a private project's card gets no entry in yesterday's row", told(late));
  ok(late.day(today).Alpha.health === 40 && late.day(before).Alpha.health === 10 && late.count === 3, "today's row reads today's card, and an older day is left alone", late.out);

  // A stray card had already put two names into yesterday's stored row, and it stood past midnight.
  const strays = { Lantern: health(50), Stray: health(51) };
  const wrote = { d: yesterday, projects: { ...stored[1].projects, Lantern: { health: 50 }, Stray: { health: 51 } } };
  const slipped = settle([[-20 * HOUR, strays], ...cards], true, [stored[0], wrote]);
  ok(slipped.status === 0 && slipped.day(yesterday).Alpha.health === 30 && Object.keys(slipped.day(yesterday)).join() === "Alpha,Beta",
    "yesterday's row loses a project the registry does not give a public card", told(slipped));
  // An old day may hold a project that has since stopped, because its card was public then.
  const filled = settle([[-20 * HOUR, strays], ...cards], true, [{ d: before, projects: { Alpha: { health: 10 }, Lantern: { health: 9 } } }], "--backfill");
  ok(filled.status === 0 && (filled.day(yesterday).Lantern || {}).health === 50 && !("Stray" in filled.day(yesterday)),
    "the backfill still rebuilds a project that now reports usage only", told(filled));

  const thin = settle(cards, false, stored);
  ok(thin.status === 0 && JSON.stringify(thin.day(yesterday)) === JSON.stringify(stored[1].projects) && thin.out.includes(yesterday + ": git holds no"),
    "with too little history yesterday's stored row stays as it was, and the run says so", told(thin));
  ok(thin.day(today).Alpha.health === 40, "today's row is still written beside too little history", told(thin));
  const none = settle(cards, true, stored.slice(0, 1));
  ok(none.status === 0 && none.day(yesterday) === undefined && none.count === 2, "a day with no stored row is left to the backfill", told(none));
}

// One day, one age: the row is rewritten through the day, so the hour of the last run must not show.
{
  const probe = `
import importlib.util, json, sys
from datetime import datetime
spec = importlib.util.spec_from_file_location("health_trend", sys.argv[1])
ht = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ht)
def age(seen, *at):
    st = {"barRaise": {"openFindings": [{"firstSeen": s} for s in seen]}}
    return ht.entry(st, datetime(*at, tzinfo=ht.CENTRAL))["oldestOpen"]
hours = [(9, 0, 0), (21, 0, 0), (23, 59, 59)]
print(json.dumps({
    "days": [age(["2026-12-10", "2026-12-15"], 2026, 12, 17, *h) for h in hours],
    "late": [age(["2026-12-11T03:00:00Z"], 2026, 12, 17, *h) for h in hours],
    "clock": [age(["2026-10-30"], 2026, 11, 2, *h) for h in hours],
    "ahead": age(["2026-12-18"], 2026, 12, 17, 9, 0, 0),
    "none": age([], 2026, 12, 17, 9, 0, 0),
}))
`;
  const run = spawnSync("python", ["-", join(HERE, "health-trend.py")], { encoding: "utf8", input: probe });
  const got = run.status === 0 ? JSON.parse(run.stdout) : {};
  const same = (list, n) => Array.isArray(list) && list.length === 3 && list.every((v) => v === n);
  const said = run.stdout + run.stderr;
  ok(same(got.days, 7), "a finding's age is the same at nine in the morning, nine at night and the last second of the day", said);
  ok(same(got.late, 7), "a first-seen time given in universal time counts from its Central date", said);
  ok(same(got.clock, 3), "the day the clocks go back adds nothing to the age", said);
  ok(got.ahead === 0 && got.none === null, "a finding dated ahead is zero days old, and no findings is no age", said);
}

// Every number in an entry comes from its own key of the card. The dashboard draws a number that is not there as zero.
{
  const probe = `
import importlib.util, json, sys
from datetime import datetime
spec = importlib.util.spec_from_file_location("health_trend", sys.argv[1])
ht = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ht)
card = {
    "barRaise": {"health": 81, "actionsOpen": 3, "actionsClosed": 47, "openFindings": [{"firstSeen": "2026-12-06"}]},
    "completion": {"pct": 92},
    "itemsLeft": {"gates": 5},
    "backlog": {"count": 14},
    "audit": {"findings": {"critical": 100, "high": 200, "medium": 400, "low": 800}},
}
print(json.dumps(ht.entry(card, datetime(2026, 12, 17, 9, 0, 0, tzinfo=ht.CENTRAL))))
`;
  const run = spawnSync("python", ["-", join(HERE, "health-trend.py")], { encoding: "utf8", input: probe });
  const want = { health: 81, open: 3, closed: 47, completion: 92, gates: 5, backlog: 14, oldestOpen: 11, audit: 1500 };
  ok(run.status === 0 && run.stdout.trim() === JSON.stringify(want).replaceAll(":", ": ").replaceAll(",", ", "), "a full card gives all eight numbers, each from its own key", run.stdout + run.stderr);
}

// The workflow: a stopped health step lets the usage files go out, and the run still ends red.
{
  const yml = readFileSync(join(HERE, "..", ".github", "workflows", "sync-dashboard-data.yml"), "utf8").replace(/\r\n/g, "\n");
  const steps = yml.split(/\n(?=      - )/).slice(1);
  const at = (re) => steps.findIndex((s) => re.test(s));
  const health = at(/run: python3 scripts\/health-trend\.py/);
  const publish = at(/name: Commit and push only if the payload actually moved/);
  const red = at(/if: always\(\) && steps\.health\.outcome == 'failure'/);
  ok(health >= 0 && /id: health\n/.test(steps[health]) && /continue-on-error: true/.test(steps[health]) && publish > health,
    "a stopped health step does not hold back the usage files");
  ok(red === steps.length - 1 && red > publish && /exit 1/.test(steps[red]), "the last step turns the run red when the health step stopped");

  // The fetched payload is written out indented. The step's own script runs here on a one-line copy.
  const fetch = steps[at(/name: Fetch the live usage payload/)] || "";
  const body = (fetch.match(/<<'PY'\n([\s\S]*?)\n\s*PY(?:\n|$)/) || [, ""])[1].replace(/^ {10}/gm, "");
  const tree = mkdtempSync(join(tmpdir(), "yae-sync-usage-"));
  try {
    mkdirSync(join(tree, "dashboard/data"), { recursive: true });
    const payload = { generatedAt: "2026-12-01T00:00:00Z", note: "café", projects: { Alpha: { cost: 1.5, daily: [{ d: "2026-12-01", input: 12345678901 }] } } };
    writeFileSync(join(tree, "live.json"), JSON.stringify(payload), "utf8");
    const run = spawnSync("python", ["-"], { cwd: tree, encoding: "utf8", input: body.replace("/tmp/usage.json", "live.json") });
    const out = join(tree, "dashboard/data/usage.json");
    const text = existsSync(out) ? readFileSync(out, "utf8") : "";
    ok(body !== "" && run.status === 0 && text === JSON.stringify(payload, null, 2) + "\n",
      "a one-line live payload is written indented, with the same data and its letters unescaped", `exit ${run.status}: ${run.stderr}`);
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }

  // A step's own script, run whole by bash. The stand-ins replace the network and the waits.
  const script = (step) => ((step || "").match(/\n        run: \|\n([\s\S]*)$/) || [, ""])[1].replace(/^ {10}/gm, "");
  // A git hook sets GIT_DIR and its relatives, which would point the scratch repositories at the real one.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("GIT_")));
  // Windows can name another bash first, so the one that came with git is used there.
  const bash = process.platform === "win32"
    ? resolve(spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout.trim(), "../../../bin/bash.exe") : "bash";
  const STANDINS = 'sleep() { :; }\npython3() { python "$@"; }\n';
  const sh = (cwd, text) => {
    const r = spawnSync(bash, ["-c", STANDINS + text], { cwd, env: { ...env, GITHUB_OUTPUT: "output.txt" }, encoding: "utf8", timeout: 120000 });
    return { status: r.status, out: (r.stdout || "") + (r.stderr || "") + (r.error || "") };
  };

  // The live endpoint: each answer is a code, and "cut" is a connection lost partway through a 200.
  const fetchAt = at(/name: Fetch the live usage payload/);
  const refusal = at(/if: always\(\) && steps\.fetch\.outputs\.refused != ''/);
  const ask = (answers) => {
    const dir = mkdtempSync(join(tmpdir(), "yae-sync-fetch-"));
    try {
      mkdirSync(join(dir, "dashboard/data"), { recursive: true });
      writeFileSync(join(dir, "dashboard/data/usage.json"), "old\n");
      writeFileSync(join(dir, "answers.txt"), answers.join("\n") + "\n");
      writeFileSync(join(dir, "output.txt"), "");
      const curl = `curl() {
  local a; a=$(head -n 1 answers.txt); sed -i 1d answers.txt; echo "$*" >> calls.txt
  if [ "$a" = cut ]; then printf '{"generatedAt"' > live.json; printf 200; return 18; fi
  if [ "$a" = 200 ]; then printf '{"generatedAt":"new"}' > live.json; else printf 'refused' > live.json; fi
  printf '%s' "$a"
}
`;
      const r = sh(dir, curl + script(steps[fetchAt]).replaceAll("/tmp/usage.json", "live.json"));
      const read = (p) => (existsSync(join(dir, p)) ? readFileSync(join(dir, p), "utf8") : "");
      const lines = read("calls.txt").split("\n").slice(0, -1);
      return { ...r, usage: read("dashboard/data/usage.json"), output: read("output.txt").trim(), calls: lines.length, lines };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const said = (r) => `exit ${r.status}, ${r.calls} calls, output "${r.output}": ${r.out}`;
  const no = ask(["403", "403", "403", "200"]);
  ok(no.status === 0 && no.usage === "old\n" && no.output === "refused=403" && no.calls === 3,
    "an endpoint that keeps answering 403 is asked three times, usage.json is untouched, and the code goes to the step output", said(no));
  const late = ask(["503", "200"]);
  ok(late.status === 0 && /"new"/.test(late.usage) && late.output === "" && late.calls === 2, "a 200 on the second try is taken and nothing is reported", said(late));
  const cut = ask(["cut", "cut", "cut"]);
  ok(cut.status === 0 && cut.usage === "old\n" && /^refused=./.test(cut.output), "a 200 whose connection was lost is refused, not read", said(cut));
  ok(fetchAt >= 0 && /\n        id: fetch\n/.test(steps[fetchAt]) && refusal > publish && refusal < red,
    "the refused fetch turns the run red after the health row is out, before the health failure step");
  ok(refusal >= 0 && sh(HERE, script(steps[refusal])).status === 1, "the refused fetch's own step exits 1");

  // An endpoint can take the call and never answer. With no limit the job would wait out the six hours GitHub allows it.
  const waits = no.lines.map((l) => Number((l.match(/--max-time (\d+)/) || [])[1]));
  const limit = Number((yml.match(/\n    timeout-minutes: (\d+)\n/) || [])[1]);
  ok(waits.length === 3 && waits.every((s) => s > 0), "every try at the endpoint gives up by itself", no.lines.join(" | "));
  ok(limit * 60 > waits[0] * 3 + 20 && limit <= 60, "the job has a time limit, and three full waits fit inside it", `${limit} minutes, ${waits} seconds`);

  // The data guard, run by the step's own script. It must refuse a bad payload while main is still clean, and a
  // damaged health-trend.json must not make it refuse a good one. PhraseFile names no file, so the phrases kept on this machine stay unread.
  const summary = at(/name: Write the one-day summary from the same payload/), held = at(/name: Hold the two usage files to the data guard/);
  ok(summary >= 0 && summary < held && held < health && health < publish
    && /\n        shell: pwsh\n/.test(steps[held]) && !/\n        if:/.test(steps[held]),
    "the data guard runs on every sync, after the one-day summary is written and before the commit");
  const putback = at(/name: Put the usage files back when the payload was refused/);
  ok(putback > held && putback < publish && !/\n        continue-on-error:/.test(steps[putback]) && !/\n        if:/.test(steps[publish]),
    "the files are put back before the commit, and a failure to put them back skips the commit");
  const hold = (projects) => {
    const dir = mkdtempSync(join(tmpdir(), "yae-sync-guard-"));
    try {
      for (const d of ["scripts", "dashboard/data"]) mkdirSync(join(dir, d), { recursive: true });
      for (const f of ["check-status-json.ps1", "git-guard.ps1"]) copyFileSync(join(HERE, f), join(dir, "scripts", f));
      registry(dir, { id: "Alpha" }, { id: "Skylight", usageOnly: true });
      writeFileSync(join(dir, "dashboard/data/usage.json"), JSON.stringify({ generatedAt: "2026-12-01T00:00:00Z", projects }) + "\n");
      writeFileSync(join(dir, "dashboard/data/usage-today.json"), '{ "projects": {} }\n');
      writeFileSync(join(dir, "dashboard/data/health-trend.json"), SERIES.slice(0, 120));
      const lines = script(steps[held]).replaceAll("check-status-json.ps1", "check-status-json.ps1 -PhraseFile none.txt");
      writeFileSync(join(dir, "step.ps1"), "$ErrorActionPreference = 'stop'\n" + lines);
      const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(dir, "step.ps1")], { cwd: dir, env, encoding: "utf8" });
      return { status: r.status, out: r.stdout + r.stderr };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const daily = [{ d: "2026-12-01", cost: 1 }];
  const good = hold({ Alpha: { daily } });
  ok(good.status === 0 && /usage\.json and usage-today\.json pass/.test(good.out), "a good payload goes on beside a damaged health-trend.json", `exit ${good.status}: ${good.out}`);
  for (const [what, projects] of [["a private project's daily rows", { Alpha: { daily }, Skylight: { daily } }], ["no project", {}]]) {
    const g = hold(projects);
    ok(g.status === 1 && /::error::/.test(g.out) && /usage\.json: /.test(g.out), `a payload with ${what} is refused by the guard step`, `exit ${g.status}: ${g.out}`);
  }

  // The push: another writer can land on main between the checkout and the push.
  const subject = ((steps[publish] || "").match(/git commit -m "([^"]+)"/) || [, "?"])[1];
  const FILES = ["usage.json", "usage-today.json", "health-trend.json"].map((f) => "dashboard/data/" + f);
  // other: the file the second writer changes, or null for no second writer. refuse: pushes the server turns down.
  const push = (other, refuse) => {
    const dir = mkdtempSync(join(tmpdir(), "yae-sync-push-"));
    try {
      const git = (cwd, ...args) => {
        const r = spawnSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, env, encoding: "utf8" });
        if (r.status !== 0) throw new Error("git " + args.join(" ") + ": " + r.stderr);
        return r.stdout.trim();
      };
      const bare = join(dir, "main.git"), theirs = join(dir, "theirs"), runner = join(dir, "runner");
      const url = "file://" + (process.platform === "win32" ? "/" : "") + bare.replace(/\\/g, "/");
      git(dir, "init", "-q", "--bare", "-b", "main", bare);
      git(dir, "clone", "-q", url, theirs);
      git(theirs, "checkout", "-q", "-B", "main");
      mkdirSync(join(theirs, "dashboard/data"), { recursive: true });
      for (const f of [...FILES, "page.html"]) writeFileSync(join(theirs, f), "one\n");
      git(theirs, "add", "-A");
      git(theirs, "commit", "-q", "-m", "first");
      git(theirs, "push", "-q", "origin", "main");
      git(dir, "clone", "-q", "--depth", "1", url, runner);
      git(runner, "config", "core.autocrlf", "false");
      if (other) {
        writeFileSync(join(theirs, other), "theirs\n");
        git(theirs, "commit", "-q", "-a", "-m", "their release");
        git(theirs, "push", "-q", "origin", "main");
      }
      const hook = join(bare, "hooks", "pre-receive");
      writeFileSync(hook, `#!/bin/sh\necho x >> tries.txt\n[ "$(wc -l < tries.txt)" -gt ${Number(refuse) || 0} ]\n`);
      chmodSync(hook, 0o755);
      if (refuse !== "nothing moved") writeFileSync(join(runner, FILES[0]), "synced\n");
      writeFileSync(join(runner, "output.txt"), "");
      const r = sh(runner, script(steps[publish]));
      const tries = join(bare, "tries.txt");
      return {
        ...r, output: readFileSync(join(runner, "output.txt"), "utf8").trim(), tries: existsSync(tries) ? readFileSync(tries, "utf8").split("x").length - 1 : 0,
        log: git(bare, "log", "--pretty=%s", "main").split("\n"), head: git(runner, "log", "-1", "--pretty=%s"),
        usage: git(bare, "show", "main:" + FILES[0]),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const told = (r) => `exit ${r.status}, main holds ${JSON.stringify(r.log)}: ${r.out}`;
  const clean = push(null, 0);
  ok(clean.status === 0 && clean.log[0] === subject && clean.tries === 1, "an undisturbed sync pushes once", told(clean));
  const raced = push("page.html", 0);
  ok(raced.status === 0 && raced.log.join("|") === [subject, "their release", "first"].join("|") && raced.usage === "synced",
    "a sync that lost the race lands its commit on top of the other one", told(raced));
  ok(raced.status === 0 && raced.head === subject, "the sync commit keeps its subject through the rebase", raced.head);
  const blip = push(null, 1);
  ok(blip.status === 0 && blip.log[0] === subject && blip.tries === 2, "a push the server turned down once is sent again", told(blip));
  const clash = push(FILES[0], 0);
  ok(clash.status > 0 && clash.log[0] === "their release" && clash.usage === "theirs", "a conflicting change stops the run and leaves main alone", told(clash));
  const shut = push(null, 99);
  ok(shut.status > 0 && shut.tries === 3 && shut.log.length === 1, "a push refused three times fails the run", told(shut));

  // The whole run, step by step as GitHub takes it: a step with no always() in its condition is skipped once the job
  // has failed, and a step that may fail does not fail the job. A refused payload used to cost the chart its day.
  const whole = (live, broken) => {
    const dir = mkdtempSync(join(tmpdir(), "yae-sync-whole-"));
    try {
      const git = (...args) => {
        const r = spawnSync("git", args, { cwd: dir, env, encoding: "utf8" });
        if (r.status !== 0) throw new Error("git " + args.join(" ") + ": " + r.stderr);
        return r.stdout;
      };
      for (const d of ["scripts", "status/data", "dashboard/data"]) mkdirSync(join(dir, d), { recursive: true });
      for (const f of ["check-status-json.ps1", "git-guard.ps1", "health-trend.py"]) copyFileSync(join(HERE, f), join(dir, "scripts", f));
      writeFileSync(join(dir, "status/data/Alpha.json"), JSON.stringify({ barRaise: { health: 81 } }));
      registry(dir, { id: "Alpha" }, { id: "Skylight", usageOnly: true });
      writeFileSync(join(dir, FILES[0]), "old usage\n");
      writeFileSync(join(dir, FILES[1]), "old summary\n");
      writeFileSync(join(dir, FILES[2]), SERIES);
      git("init", "-q", "-b", "main");
      for (const [k, v] of [["core.autocrlf", "false"], ["user.name", "t"], ["user.email", "t@example.com"]]) git("config", k, v);
      git("add", "-A");
      git("commit", "-q", "-m", "first");
      writeFileSync(join(dir, "payload.txt"), live);
      const stand = `curl() { cp payload.txt live.json; printf 200; }
gh() { echo "$*" >> gh.txt; }
git() { if [ "$1" = push ] || { [ "$1" = checkout ] && [ -n "${broken ? "x" : ""}" ]; }; then echo "$1" >> gitcalls.txt; [ "$1" = push ]; else command git "$@"; fi; }
`;
      const done = {}, ran = [];
      let red = false, log = "";
      // An output nobody set, and a step that never ran, both compare equal to the empty string.
      const known = new Proxy({}, { get: (_, id) => ({ outcome: (done[id] || {}).outcome || "", outputs: new Proxy({}, { get: (_t, k) => ((done[id] || {}).outputs || {})[k] || "" }) }) });
      const value = (text) => new Function("steps", "always", "success", "github", "return (" + text + ")")(known, () => true, () => !red, { token: "none" });
      for (const step of steps) {
        const name = (step.match(/- name: (.*)/) || [])[1];
        const field = (k) => (step.match(new RegExp("\\n        " + k + ": (.*)")) || [])[1];
        const id = field("id") || name, when = field("if") || "success()";
        if (!name) continue; // the checkout
        if ((red && !/always\(\)/.test(when)) || !value(when)) { done[id] = { outcome: "skipped" }; continue; }
        const vars = [...((step.match(/\n        env:\n((?: {10}.*\n)+)/) || [, ""])[1]).matchAll(/ {10}(\w+): \$\{\{ (.*) \}\}/g)]
          .map((m) => `export ${m[1]}='${value(m[2])}'\n`).join("");
        const oneLine = field("run");
        writeFileSync(join(dir, "output.txt"), "");
        let r;
        if (field("shell") === "pwsh") {
          writeFileSync(join(dir, "step.ps1"), "$ErrorActionPreference = 'stop'\n" + script(step).replaceAll("check-status-json.ps1", "check-status-json.ps1 -PhraseFile none.txt"));
          const p = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(dir, "step.ps1")], { cwd: dir, env, encoding: "utf8" });
          r = { status: p.status, out: p.stdout + p.stderr };
        } else r = sh(dir, stand + vars + "set -e\n" + (oneLine === "|" ? script(step).replaceAll("/tmp/usage.json", "live.json") : oneLine));
        ran.push(name);
        log += `\n[${name}] exit ${r.status}: ${r.out}`;
        const outputs = Object.fromEntries(readFileSync(join(dir, "output.txt"), "utf8").split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
        done[id] = { outcome: r.status === 0 ? "success" : "failure", outputs };
        if (r.status !== 0 && field("continue-on-error") !== "true") red = true;
      }
      const main = (f) => git("show", "main:" + f);
      return {
        red, log, ran, usage: main(FILES[0]), today: main(FILES[1]), days: JSON.parse(main(FILES[2])).rows.length,
        commits: git("log", "--pretty=%s").trim().split("\n").length, refused: ((done.putback || {}).outputs || {}).refused || "",
        deployed: existsSync(join(dir, "gh.txt")),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const fine = { generatedAt: "2026-12-01T18:00:00Z", projects: { Alpha: { daily: [{ d: "2026-12-01", input: 7, cost: 1 }] } } };
  const sound = whole(JSON.stringify(fine));
  ok(!sound.red && sound.usage === JSON.stringify(fine, null, 2) + "\n" && JSON.parse(sound.today).projects.Alpha.input === 7 && sound.days === 3 && sound.deployed && sound.refused === "",
    "a good payload goes out whole with the health row, and the run is green", sound.log);
  for (const [what, live, reason] of [
    ["that is cut off", JSON.stringify(fine).slice(0, 40), /^fetch failure,/],
    ["with no generatedAt", JSON.stringify({ projects: fine.projects }), /one-day summary failure/],
    ["the guard refuses", JSON.stringify({ ...fine, projects: { ...fine.projects, Skylight: fine.projects.Alpha } }), /data guard failure$/],
  ]) {
    const w = whole(live);
    ok(w.usage === "old usage\n" && w.today === "old summary\n", `a payload ${what} leaves both usage files as they were`, w.log);
    ok(w.days === 3 && w.commits === 2 && w.deployed, `the health row still goes out beside a payload ${what}`, w.log);
    ok(w.red && reason.test(w.refused) && /::error::the live usage payload was refused/.test(w.log), `a payload ${what} ends the run red and says which step refused it`, `refused "${w.refused}"${w.log}`);
  }
  const stuck = whole(JSON.stringify({ projects: fine.projects }), true);
  ok(stuck.red && stuck.commits === 1 && !stuck.deployed && !stuck.ran.includes("Commit and push only if the payload actually moved"),
    "files that cannot be put back stop the run before the commit", stuck.log);

  // The deploy: asked for by a run that pushed, and by no other. The step once read the newest
  // subject on main, so a run that pushed nothing deployed an earlier sync commit again.
  const still = push(null, "nothing moved");
  ok(still.status === 0 && still.tries === 0 && still.output === "", "a run with nothing new pushes nothing and reports no push", told(still) + still.output);
  ok([clean, raced, blip].every((r) => r.output === "pushed=1") && [clash, shut].every((r) => r.output === ""), "only a push that landed is reported to the deploy step");
  const deploy = steps[at(/name: Start the Pages deploy for the commit just pushed/)] || "";
  ok(/\n        id: publish\n/.test(steps[publish]) && /\n        if: success\(\) && steps\.publish\.outputs\.pushed == '1'\n/.test(deploy) && /gh workflow run deploy-pages\.yml --ref main/.test(deploy) && !/git log/.test(deploy),
    "the deploy step runs only when the push step reported a push", deploy);
}

// The actions. A tag can be moved to other code, and the job then runs that code with its own write access.
{
  const dir = join(HERE, "..", ".github", "workflows");
  const uses = readdirSync(dir).flatMap((f) => readFileSync(join(dir, f), "utf8").split(/\r?\n/)
    .filter((l) => /^\s*(- )?uses:/.test(l)).map((l) => l.replace(/^.*?uses:\s*/, "")));
  const loose = uses.filter((u) => !/^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(u));
  ok(uses.length > 0 && loose.length === 0, "every action is pinned to a full commit, with its version beside it", loose.join(", "));
  const names = (list) => new Set(list.map((u) => u.split("@")[0])).size;
  ok(new Set(uses).size === names(uses), "an action used more than once is pinned to one commit everywhere", uses.join(", "));
}

if (failed) { console.log("\nselftest FAILED: " + failed); process.exit(1); }
console.log("\nselftest passed");
