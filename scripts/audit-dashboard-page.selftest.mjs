// Self-test for audit-dashboard-page.py, the comparison behind the weekly page audit.
//
//   node scripts/audit-dashboard-page.selftest.mjs
//
// Whole groups of rows used to vanish without a failure when the page's text stopped matching, and
// the page's own error banner was captured and never compared. A small capture written out by hand
// passes here, then each group is emptied or reworded and has to fail by name. No network.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log("  FAIL  " + what); } };

// Runs the script's own functions on the cases handed to it. Any fetch is an error.
const DRIVER = `
import importlib.util, json, os, sys, tempfile
from datetime import datetime, timezone
spec = importlib.util.spec_from_file_location("audit_page", sys.argv[1])
A = importlib.util.module_from_spec(spec)
spec.loader.exec_module(A)
def no_fetch(url):
    raise RuntimeError("the test reached for " + url)
A.fetch = no_fetch
job = json.loads(sys.stdin.buffer.read().decode("utf-8"))
out = {"pages": [], "tokens": [], "open": [], "status": [], "copies": [], "places": [], "files": []}
for c in job["pages"]:
    del A.rows[:]
    A.dashboard_rows(c["cap"], c["usage"], c["statuses"], c["constellation"], c["backfill"], c["reg"], c["trend"])
    out["pages"].append(list(A.rows))
for c in job["tokens"]:
    del A.rows[:]
    A.tokens_row("Gnosis", c["card"], A.status_usage(c["lean"], c["full"], c["today"]), c["today"])
    out["tokens"].append(list(A.rows))
for a in job["open"]:
    out["open"].append(A.action_open(a, job["statuses"]))
for c in job["status"]:
    del A.rows[:]
    A.status_rows(c["cap"], c["pages"], c["pages"], c["constellation"], c["reg"], None, "2026-12-23", [])
    out["status"].append(list(A.rows))
# Canonical is a scratch folder here, no repository is read, and every block is held to canonical.
A.REPOS, A.ON_COLLECTOR = {}, True
made = {"generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
for c in job["copies"]:
    del A.rows[:]
    with tempfile.TemporaryDirectory() as A.CANON:
        for name, body in (("Gnosis", c["canon"]), ("constellation", made)):
            with open(os.path.join(A.CANON, name + ".json"), "w", encoding="utf-8") as f:
                json.dump(body, f)
        A.feed_rows(made, {"Gnosis": c["canon"]}, made, {"Gnosis": c["copy"]}, json.dumps(made))
    out["copies"].append(list(A.rows))
for site in job["places"]:
    del A.rows[:]
    out["places"].append([A.report_place(site, datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc)), list(A.rows)])
for site in job["places"]:
    asked = []
    A.fetch = lambda url: asked.append(url) or {}
    A.site_files(site, None, ["Gnosis"])
    A.site_files(site, "{}", [])
    A.site_file(site, "/dashboard/data/usage.json")
    out["files"].append(asked)
sys.stdout.buffer.write(json.dumps(out).encode("utf-8"))
`;
const run = (job) => {
  const r = spawnSync("python", ["-c", DRIVER, join(HERE, "audit-dashboard-page.py")], { input: JSON.stringify(job), encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) { console.log("  FAIL  the script's functions run without the network\n" + (r.stderr || String(r.error))); process.exit(1); }
  return JSON.parse(r.stdout);
};

// ---------- the capture: two projects with a card, one withheld, one retired, one usage only ----------
const day = (d, input, costUSD) => ({ d, input, costUSD });
const fixture = () => ({
  reg: { projects: [
    { id: "Cattery", displayName: "Yes& Cattery", retired: "2026-08-31" },
    { id: "Everything", displayName: "Yes& Everything" },
    { id: "Gnosis", displayName: "Gnosis" },
    { id: "Guardian", displayName: "Coiled Guardian", usageOnly: true },
    { id: "Ring", displayName: "Yes& Ring", usageOnly: true, retired: "2026-11-10" },
  ] },
  usage: { generatedAt: "2026-12-23T17:50:00Z", dailyCurvesWithheld: ["Guardian"], projects: {
    Cattery: { sessions: 1, allTime: { input: 1000, costUSD: 1 }, daily: [] },
    Everything: { sessions: 2, allTime: { input: 8000, costUSD: 4 }, daily: [day("2026-12-23", 3000, 3)] },
    Gnosis: { sessions: 3, allTime: { input: 9000, costUSD: 5 }, daily: [day("2026-12-22", 2000, 1), day("2026-12-23", 1000, 1)] },
    Guardian: { sessions: 4, allTime: { input: 2000, costUSD: 2 } },
  } },
  backfill: {},
  // the health chart's newest point is the cards, 1 open and 7 closed; the row for today is hours behind them
  trend: { rows: [
    { d: "2026-12-22", projects: { Gnosis: { open: 9, closed: 1, health: 10 } } },
    { d: "2026-12-23", projects: { Cattery: { open: 0, closed: 1, health: 60, audit: 1 }, Gnosis: { open: 1, closed: 6, health: 85, oldestOpen: 4, audit: 2 } } },
  ] },
  statuses: {
    Cattery: { completion: { pct: 84 }, barRaise: { actionsOpen: 0, actionsClosed: 1 } },
    Everything: { version: "096cfc4b", barRaise: { actionsOpen: 0, actionsClosed: 2, deferred: [{ id: "upload-01" }] } },
    Gnosis: { version: "0.3.7", completion: { pct: 55 }, barRaise: { actionsOpen: 1, actionsClosed: 4 } },
  },
  constellation: { generatedAt: "2026-12-21T00:35:25Z", portfolioHealth: 90, portfolioVerdict: "working", projects: ["Everything", "Gnosis"], topActions: [
    { project: "Everything", id: "upload-01", label: "upload the archive" },
    { project: "Everything", id: "deploy-01", label: "deploy the worker" },
    { project: "Gnosis", label: "read the vault" },
  ] },
  cap: { capturedAt: "2026-12-23T18:00:00.000Z", dashboard: {
    errorBanner: "",
    ticker: "Everything 096cfc4b a fix (1h ago)///Gnosis v0.3.7 a page (2h ago)///",
    band: { health: "90\n/100", verdict: "WORKING", sub: "1 open / 0 closed", nums: ["7\nCLOSED", "0\nAUDIT", "0\nSTALE"], actions: ["HIGH\nEverything\nupload the archive", "LOW\nGnosis\nread the vault"], risk: "" },
    totals: ["4.0ktok\nTOKENS TODAY", "$4.00est\nCOST TODAY", "▲ 100%\nVS YESTERDAY", "20.0ktok est\nALL-TIME", "$12.00est\nALL-TIME COST", "$1000.00/1M\nBURN RATE TODAY", "1open\nREVIEW ACTIONS", "10m ago\nLAST COLLECTED"],
    legend: ["Everything 3.0k · 75%", "Gnosis 1.0k · 25%", "Guardian private", "Cattery, Ring retired · 1 private"],
    radar: "//PROJECT RADAR · COMPLETE AGAINST HEALTH\nRADAR\nLENSES\nCattery\nGnosis\n84\n55\n70%\ncomplete\nreview health",
    views: {
      flow: { centre: "4.0k", chart: "30 day flow for All Projects: 7 days 6.0k tokens, 30 days 6.0k tokens, busiest day 2026-12-23 at 4.0k tokens; projects with private daily figures are not counted" },
      cost: { centre: "$4.00", chart: "30 day cost for All Projects: 7 days $5.00, 30 days $5.00, busiest day 2026-12-23 at $4.00; projects with private daily figures are not counted" },
      cache: { centre: "0", chart: "30 day cache for All Projects: 7 days 6.0k tokens, 30 days 6.0k tokens, busiest day 2026-12-23 at 0 cached tokens; projects with private daily figures are not counted" },
      health: { centre: "1", chart: "health history for All Projects, 2 days, latest 2026-12-23: 1 open, 7 closed; peak 9 open" },
    },
    wheel: 4,
    spotlights: [
      { head: { name: "All Projects", version: null, pos: "1 / 4", stale: false }, chips: [], text: "today 4.0k ($4.00) / all-time 20.0k ($12.00) / 10 transcripts\n7d 6.0k · 30d 6.0k\n70%\nMEAN COMPLETE\n1\nACTIONS OPEN\nto done0 left\nfound1 open / 7 closed\nqueuedprivate + 0 backlog\n1 parked" },
      { head: { name: "Yes& Everything", version: "096cfc4b", pos: "2 / 4", stale: false }, chips: ["found0 open / 2 closed", "queuedprivate", "1 parked"], text: "today 3.0k ($3.00) / all-time 8.0k ($4.00) / 2 transcripts\n7d 3.0k · 30d 3.0k" },
      { head: { name: "Gnosis", version: "v0.3.7", pos: "3 / 4", stale: false }, chips: ["found1 open / 4 closed", "queuedprivate", "tunnel up"], text: "today 1.0k ($1.00) / all-time 9.0k ($5.00) / 3 transcripts\n7d 3.0k · 30d 3.0k\n55%\nCOMPLETE" },
      { head: { name: "Coiled Guardian", version: null, pos: "4 / 4", stale: false }, chips: [], text: "today private / all-time 2.0k ($2.00) / 4 transcripts" },
    ],
    strip: ["Guardian\nprivate", "All Projects\n4.0k\ntoday $4.00 · portfolio view", "Everything\n3.0k", "Gnosis\n1.0k"],
    lists: { found: "\nEverything\n0 open / 2 closed\nGnosis\n1 open / 4 closed", done: "To done\nFound\nQueued\nCattery\n84% complete\nGnosis\n55% complete", queue: "To done\nFound\nQueued\nWork-queue detail is private." },
    listsTitle: "lists",
  } },
});

// Each case changes the capture and names the rows that must fail, and no other may.
const spots = (D, from, to) => D.spotlights.forEach((s) => { s.text = s.text.replace(from, to); });
const cards = ["Everything", "Gnosis", "Guardian"];
const cases = [
  ["the capture as the page draws it", () => {}, []],
  ["the error banner showing", (D) => { D.errorBanner = "Refresh failed: usage did not arrive.\nretry"; }, ["error banner"]],
  ["a capture with no banner key", (D) => { delete D.errorBanner; }, ["error banner"]],
  ["a banner that read as null", (D) => { D.errorBanner = null; }, ["error banner"]],
  ["an empty legend", (D) => { D.legend = []; }, ["legend names read"]],
  ["a reworded legend", (D) => { D.legend = D.legend.map((l) => l.replace(/ · (\d+%)$/, " ($1)")); }, ["legend names read"]],
  ["a legend one project short", (D) => { D.legend.splice(1, 1); }, ["legend names read"]],
  ["an empty radar", (D) => { D.radar = ""; }, ["radar names read", "radar mean"]],
  ["a radar one project short", (D) => { D.radar = D.radar.replace("Gnosis\n", "").replace("55\n", ""); }, ["radar names read"]],
  ["a radar with no figures", (D) => { D.radar = D.radar.replace("84\n55\n", ""); }, ["radar completion Cattery", "radar completion Gnosis"]],
  ["an empty strip", (D) => { D.strip = []; }, ["strip names read"]],
  ["a strip with no figures", (D) => { D.strip = D.strip.map((s) => s.split("\n")[0]); }, ["strip ALL", ...cards.map((c) => "strip " + c)]],
  ["a reworded All Projects line", (D) => { D.spotlights[0].text = D.spotlights[0].text.replace("today 4.0k (", "today 4.0k  ("); }, ["spotlight ALL today", "spotlight ALL all-time", "spotlight ALL transcripts"]],
  ["a reworded all-time figure", (D) => spots(D, "all-time ", "lifetime "), ["ALL today", "ALL all-time", "ALL transcripts", ...cards.flatMap((c) => [c + " all-time", c + " transcripts"])].map((r) => "spotlight " + r)],
  ["a reworded transcript count", (D) => { D.spotlights[2].text = D.spotlights[2].text.replace("transcripts", "sittings"); }, ["spotlight Gnosis transcripts"]],
  ["a commit hash printed as a version", (D) => { D.ticker = D.ticker.replace("096cfc4b", "v096cfc4b"); }, ["ticker Everything"]],
  ["a closed rollup action shown", (D) => { D.band.actions.splice(1, 0, "HIGH\nEverything\ndeploy the worker"); }, ["band actions shown", "band action still open: deploy the worker"]],
  ["a parked rollup action left out", (D) => { D.band.actions.shift(); }, ["band actions shown"]],
];

// ---------- tokens today on the status page ----------
const lean = (d) => ({ day: d, projects: { Gnosis: { input: 1500 } } });
const full = (generatedAt) => ({ generatedAt, projects: { Gnosis: { daily: [day("2026-12-22", 9000), day("2026-12-23", 2500)] } } });
const none = "treeclean a fix", tokensChip = (v) => "treeclean tokens today" + v + " a fix";
const tokens = [
  ["the one-day file for today", lean("2026-12-23"), null, tokensChip("1.5k"), true],
  ["yesterday's one-day file beside a full file made today", lean("2026-12-22"), full("2026-12-23T12:00:00Z"), tokensChip("2.5k"), true],
  ["a full file made last night, Central time, and no figure", lean("2026-12-22"), full("2026-12-23T05:30:00Z"), none, true],
  ["a zero printed from last night's full file", lean("2026-12-22"), full("2026-12-23T05:30:00Z"), tokensChip("0"), false],
  ["a full file with a stamp that cannot be read", lean("2026-12-22"), full("lately"), none, true],
  ["a full file with no stamp", lean("2026-12-22"), full(undefined), tokensChip("2.5k"), false],
  ["no figure when there is a file for today", lean("2026-12-23"), null, none, false],
];

// ---------- the rule for a rollup action, as the two pages hold it ----------
const statuses = {
  Rising: { barRaise: { actionsOpen: 0, actions: [{ id: "a-01" }], deferred: [{ id: "d-01" }] } },
  Gnosis: { barRaise: { actionsOpen: 2 } },
  Hordes: { barRaise: {} },
  Apothecary: { barRaise: { actionsOpen: 2, actions: [{ id: "o-01" }, { id: "o-02" }], deferred: [{ id: "h-01" }] } },
};
const open = [
  [{ project: "Rising", id: "d-01" }, true, "a parked finding stays"],
  [{ project: "Rising", id: "a-01" }, true, "a listed finding stays"],
  [{ project: "Rising", id: "c-01" }, false, "a closed finding goes"],
  [{ project: "Rising" }, false, "an action with no id goes when nothing is open"],
  [{ project: "Gnosis" }, true, "a project with something open keeps its action"],
  [{ project: "Hordes" }, true, "a project with no count keeps its action"],
  [{ project: "cross-cutting" }, true, "a cross-cutting action stays"],
  [{ project: "Apothecary", id: "o-02" }, true, "one of two open findings stays"],
  [{ project: "Apothecary", id: "h-01" }, true, "a finding parked beside open ones stays"],
  [{ project: "Apothecary", id: "s-01" }, false, "a finding closed beside open ones goes"],
  [{ project: "Apothecary" }, true, "an action with no id stays beside open findings"],
  [{ project: "cross-cutting", label: "a flagged row", redacted: true }, false, "a flagged withheld action goes"],
  [{ project: "Gnosis", label: "REDACTED: withheld" }, false, "a withheld action with no flag goes"],
];

// The All Projects card sums every open backlog row, where a project publishes a count of part of them.
const chip = (D, i, from, to) => { D.spotlights[i].chips = D.spotlights[i].chips.map((c) => c.replace(from, to)); };
const queued = (D, rows) => { D.lists.queue += "\nbacklog, the prioritized future work each project keeps in its own BACKLOG.md\n" + rows; };
const gnosisQueued = (D) => { chip(D, 2, "queuedprivate", "queued1 of 23 backlog"); return "Gnosis\n1 of 23 in backlog, the active milestone's rows\n23 open rows in BACKLOG.md"; };
cases.push(
  ["a backlog summed over its totals", (D, f) => { queued(D, "Cattery\n5 in backlog\n5 open rows in BACKLOG.md\n" + gnosisQueued(D)); f.statuses.Gnosis.backlog = { count: 1, totalOpen: 23 }; f.statuses.Cattery.backlog = { count: 5 }; f.statuses.Everything.backlog = { count: 0, totalOpen: null }; spots(D, "+ 0 backlog", "+ 28 backlog"); }, []],
  ["a backlog summed over its counts", (D, f) => { queued(D, gnosisQueued(D)); f.statuses.Gnosis.backlog = { count: 1, totalOpen: 23 }; spots(D, "+ 0 backlog", "+ 1 backlog"); }, ["backlog"]],
);

// The percent against yesterday, whose tokens are all Gnosis's. The page prints "--" for a day with
// none, and rounds a half up: 212.5 to 213, and 37.5 down to 37 down. The curve sums move with it.
const versus = (D, f, input, shown, gnosis, all) => {
  const daily = f.usage.projects.Gnosis.daily;
  if (input) daily[0].input = input; else daily.shift();
  D.totals[2] = shown + "\nVS YESTERDAY";
  for (const v of ["flow", "cache"]) D.views[v].chart = D.views[v].chart.replaceAll("6.0k tokens", all + " tokens");
  if (!input) D.views.cost.chart = D.views.cost.chart.replaceAll("days $5.00", "days $4.00");
  for (const [i, sum] of [[0, all], [2, gnosis]]) D.spotlights[i].text = D.spotlights[i].text.replace(/7d \S+ · 30d \S+/, `7d ${sum} · 30d ${sum}`);
};
const percent = ["vs yesterday (percent)"];
cases.push(
  ["no tokens yesterday, shown as two hyphens", (D, f) => versus(D, f, 0, "--", "1.0k", "4.0k"), []],
  ["no tokens yesterday, shown as a percent", (D, f) => versus(D, f, 0, "▲ 100%", "1.0k", "4.0k"), percent],
  ["two hyphens over a day with tokens", (D) => { D.totals[2] = "--\nVS YESTERDAY"; }, percent],
  ["a rise shown as a fall", (D) => { D.totals[2] = "▼ 100%\nVS YESTERDAY"; }, percent],
  ["a fall shown as a rise", (D, f) => versus(D, f, 6400, "▲ 37%", "7.4k", "10.4k"), percent],
  ["a half percent up", (D, f) => versus(D, f, 1280, "▲ 213%", "2.3k", "5.3k"), []],
  ["a half percent down", (D, f) => versus(D, f, 6400, "▼ 37%", "7.4k", "10.4k"), []],
  // A card is looked up by the registry's name, so a new name there needs no edit in the audit.
  ["a project renamed in the registry", (D, f) => {
    f.reg.projects[2].displayName = D.spotlights[2].head.name = "Princess Donut";
  }, []],
  ["a card under a name the registry does not hold", (D) => { D.spotlights[2].head.name = "Princess Donut"; }, ["spotlight unknown card", "spotlight cards read"]],
);

// Dollars from 100 up are whole and carry a comma at each thousand, as fmtUSD in the page prints them.
const thousand = (D, f, total, own) => {
  f.usage.projects.Everything.allTime.costUSD = 1230;
  D.totals[4] = total + "est\nALL-TIME COST";
  D.spotlights[0].text = D.spotlights[0].text.replace("($12.00)", "(" + total + ")");
  D.spotlights[1].text = D.spotlights[1].text.replace("($4.00)", "(" + own + ")");
};
// A retired project with use today is in the tiles, and in the ring as one row of its own, so a
// legend share is of the whole day: 3.0k and 1.0k of 5.0k.
const retiredUse = (D, f, shares) => {
  f.usage.projects.Cattery.daily = [day("2026-12-23", 1000, 1)];
  D.totals[0] = "5.0ktok\nTOKENS TODAY"; D.totals[1] = "$5.00est\nCOST TODAY"; D.totals[2] = "\u25b2 150%\nVS YESTERDAY";
  D.legend = ["Everything 3.0k \u00b7 " + shares[0] + "%", "Gnosis 1.0k \u00b7 " + shares[1] + "%", "Guardian private", "1.0k today from Cattery, Ring retired \u00b7 1 private"];
  D.spotlights[0].text = D.spotlights[0].text.replace("today 4.0k ($4.00)", "today 5.0k ($5.00)").replace("7d 6.0k \u00b7 30d 6.0k", "7d 7.0k \u00b7 30d 7.0k");
  D.strip[1] = "All Projects\n5.0k\ntoday $5.00 \u00b7 portfolio view";
  D.views.flow.centre = "5.0k"; D.views.cost.centre = "$5.00";
  for (const v of ["flow", "cache"]) D.views[v].chart = D.views[v].chart.replaceAll("6.0k tokens", "7.0k tokens");
  D.views.cost.chart = D.views.cost.chart.replaceAll("days $5.00", "days $6.00");
};
cases.push(
  ["a thousand dollars and more, with its comma", (D, f) => thousand(D, f, "$1,238", "$1,230"), []],
  ["a thousand dollars printed without one", (D, f) => thousand(D, f, "$1238", "$1230"), ["all-time cost", "spotlight ALL all-time", "spotlight Everything all-time"]],
  ["a retired project with use today", (D, f) => retiredUse(D, f, [60, 20]), []],
  ["shares of the live projects alone on such a day", (D, f) => retiredUse(D, f, [75, 25]), ["legend Everything", "legend Gnosis"]],
);

// The core's centre and the chart in each view. The capture read the opening view's card and never
// the core, so three of the four views had no row at all.
const VIEWS = ["flow", "cost", "cache", "health"];
// The feed was collected today and no project was used.
const noUse = (D, f, rate) => {
  f.usage.projects.Everything.daily = []; f.usage.projects.Gnosis.daily.pop();
  D.totals.splice(0, 3, "0tok\nTOKENS TODAY", "$0.00est\nCOST TODAY", "\u25bc 100%\nVS YESTERDAY"); D.totals[5] = rate + "\nBURN RATE TODAY";
  D.legend = ["Everything 0 \u00b7 0%", "Gnosis 0 \u00b7 0%", "Guardian private"];
  D.strip = ["Guardian\nprivate", "All Projects\n0", "Everything\n0", "Gnosis\n0"];
  D.spotlights.forEach((s) => { s.text = s.text.replace(/today \S+ \(\$[\d.]+\)/, "today 0 ($0.00)").replace(/7d \S+ \u00b7 30d \S+/, s.head.name === "Yes& Everything" ? "7d 0 \u00b7 30d 0" : "7d 2.0k \u00b7 30d 2.0k"); });
  for (const [v, centre] of [["flow", "0"], ["cost", "$0.00"], ["cache", "0"]]) { D.views[v].centre = centre; D.views[v].chart = D.views[v].chart.replaceAll("6.0k tokens", "2.0k tokens").replaceAll("days $5.00", "days $1.00"); }
};
cases.push(
  ...[["flow", "4.1k"], ["cost", "$4.01"], ["cache", "1.0k"], ["health", "2"]].map(([v, wrong]) => ["a wrong centre in the " + v + " view", (D) => { D.views[v].centre = wrong; }, ["core centre, " + v + " view"]]),
  ...[["flow", "6.0k", "6.1k"], ["cost", "$5.00", "$5.01"], ["cache", "6.0k", "6.1k"], ["health", "1 open", "9 open"]].map(([v, from, to]) => ["a wrong chart label in the " + v + " view", (D) => { D.views[v].chart = D.views[v].chart.replace(from, to); }, ["chart label, " + v + " view"]]),
  ...VIEWS.map((v) => ["a capture with no " + v + " view", (D) => { delete D.views[v]; }, ["core centre, " + v + " view", "chart label, " + v + " view"]]),
  ["a capture that opened no view", (D) => { delete D.views; }, VIEWS.flatMap((v) => ["core centre, " + v + " view", "chart label, " + v + " view"])],
  // Gnosis's own health is on its card, so the scores here are a retired project's and the mean is its own.
  ["a health label with every figure of the cards in it", (D, f) => {
    f.statuses.Cattery.barRaise.health = 73; f.statuses.Gnosis.barRaise.openFindings = [{ id: "a-01", firstSeen: "2026-12-19" }, { id: "a-02", firstSeen: "2026-12-21T02:00:00Z" }]; f.statuses.Gnosis.audit = { latestReportAt: "2026-12-23T06:14:37Z", findings: { low: 2 } };
    D.band.nums[1] = "2\nAUDIT"; spots(D, "7 closed", "7 closed + 2 audit"); chip(D, 2, "4 closed", "4 closed + 2 audit");
    D.band.nums.push("4d\nOLDEST OPEN"); D.spotlights[0].text += "\n73\nMEAN HEALTH\n4d\nOLDEST FINDING";
    D.views.health.chart = D.views.health.chart.replace("7 closed;", "7 closed, health 73, oldest 4d, 2 from the nightly audit;");
  }, []],
  ["a health label from the file's row and not the cards", (D) => { D.views.health.chart = D.views.health.chart.replace("7 closed;", "7 closed, health 73, oldest 4d, 2 from the nightly audit;"); }, ["chart label, health view"]],
  ["no use today, whose burn rate is two hyphens", (D, f) => noUse(D, f, "--"), []],
  ["no use today, printed as a rate of nothing", (D, f) => noUse(D, f, "$0.00/1M"), ["burn rate today"]],
  ["cache reads and writes in the cache view's centre", (D, f) => { Object.assign(f.usage.projects.Gnosis.daily[1], { input: 100, cacheRead: 700, cacheWrite: 200 }); D.views.cache.centre = "900"; }, []],
  ["the same day with uncached input in it", (D, f) => { Object.assign(f.usage.projects.Gnosis.daily[1], { input: 100, cacheRead: 700, cacheWrite: 200 }); D.views.cache.centre = "1.0k"; }, ["core centre, cache view"]],
);

// Nothing reviews or audits a paused or retired project, so its last verdict and its last audit
// count are in no figure over every project. Cattery is retired here, and Everything is paused.
const chips = (D, f, words) => {
  f.statuses.Cattery.barRaise.verdict = f.statuses.Everything.barRaise.verdict = "needs-attention";
  f.statuses.Gnosis.barRaise.verdict = "working";
  f.statuses.Everything.paused = { since: "2026-09-22" };
  D.spotlights[0].text += "\n80\nMEAN HEALTH\n" + words;
  D.spotlights[1].chips.push("stalledsince 2026-09-22");
  [[1, "Everything", "needs-attention"], [2, "Gnosis", "working"]].forEach(([i, id, verdict]) => {
    f.statuses[id].barRaise.health = 80; D.views.health.chart = D.views.health.chart.replace("7 closed;", "7 closed, health 80;"); D.spotlights[i].chips.push(verdict + " 80"); D.spotlights[i].text += "\n80\nHEALTH";
  });
};
cases.push(
  ["verdicts of the running projects, and a count of the others", (D, f) => chips(D, f, "1 working\n2 paused or retired"), []],
  ["a stopped project's verdict counted", (D, f) => chips(D, f, "1 working\n2 needs-attention"), ["bucket needs-attention", "bucket paused or retired"]],
  ["an audit part of nothing, which the page never prints", (D) => spots(D, "7 closed", "7 closed + 0 audit"), ["found line"]],
  ["a retired project's audit left out", (D, f) => { f.statuses.Cattery.audit = { findings: { medium: 3 } }; }, []],
  ["a retired project's audit counted", (D, f) => { f.statuses.Cattery.audit = { findings: { medium: 3 } }; D.band.nums[1] = "3\nAUDIT"; spots(D, "7 closed", "7 closed + 3 audit"); }, ["band audit", "found line"]],
  ["a project the registry marks as paused, its audit counted", (D, f) => { f.reg.projects[2].stalled = "2026-09-22"; f.statuses.Gnosis.audit = { findings: { low: 2 } }; chip(D, 2, "4 closed", "4 closed + 2 audit"); D.spotlights[2].chips.push("stalledsince 2026-09-22"); D.band.nums[1] = "2\nAUDIT"; spots(D, "7 closed", "7 closed + 2 audit"); }, ["band audit", "found line"]],
);

// From midnight Central to the first collection the feed holds nothing for today. The page prints
// two hyphens for the day, and a zero there fails. 05:50 universal time is 23:50 the evening before.
const night = (D, f, day) => {
  f.usage.generatedAt = "2026-12-23T05:50:00Z"; f.cap.capturedAt = "2026-12-23T06:20:00.000Z";
  f.usage.projects.Everything.daily = []; f.usage.projects.Gnosis.daily.pop();
  D.totals = [day + "\nTOKENS TODAY", day + "\nCOST TODAY", day + "\nVS YESTERDAY", D.totals[3], D.totals[4], day + "\nBURN RATE TODAY", D.totals[6], "30m ago\nLAST COLLECTED"];
  D.legend = ["Everything " + day, "Gnosis " + day, "Guardian private"];
  D.strip = ["Guardian\nprivate", "All Projects\n" + day, "Everything\n" + day, "Gnosis\n" + day];
  D.spotlights.forEach((s) => { s.text = s.text.replace(/today \S+ \(\$[\d.]+\)/, "today " + day).replace(/7d \S+ · 30d \S+/, s.head.name === "Yes& Everything" ? "7d 0 · 30d 0" : "7d 2.0k · 30d 2.0k"); });
  for (const v of ["flow", "cost", "cache"]) { D.views[v].centre = day; D.views[v].chart = D.views[v].chart.replaceAll("6.0k tokens", "2.0k tokens").replaceAll("days $5.00", "days $1.00"); }
};
const dayRows = ["tokens today", "cost today", "burn rate today", "legend Everything", "legend Gnosis", "strip ALL", "strip Everything", "strip Gnosis", "spotlight ALL today", "spotlight Everything today", "spotlight Gnosis today", ...["flow", "cost", "cache"].map((v) => "core centre, " + v + " view")];
cases.push(
  ["a day not collected yet, shown as two hyphens", (D, f) => night(D, f, "--"), []],
  ["a day not collected yet, shown as a zero", (D, f) => night(D, f, "0"), [...dayRows.filter((r) => !/^legend/.test(r)), "vs yesterday (percent)", "legend names read"]],
  ["two hyphens over a day that was collected", (D) => { D.totals[0] = "--\nTOKENS TODAY"; D.strip[1] = "All Projects\n--"; }, ["tokens today", "strip ALL"]],
);

// The age of the oldest open finding, in whole Central days: 02:00 universal time on the 21st is
// still the 20th there, so it is 3 days old on the 23rd. The band and the All Projects card print it.
const oldest = (D, f, band, card) => {
  f.statuses.Gnosis.barRaise.openFindings = [{ id: "a-01", firstSeen: "2026-12-22" }, { id: "a-02", firstSeen: "2026-12-21T02:00:00Z" }, { id: "a-03" }];
  if (band) D.band.nums.push(band + "\nOLDEST OPEN");
  D.spotlights[0].text += "\n" + card + "\nOLDEST FINDING";
  D.views.health.chart = D.views.health.chart.replace("7 closed;", "7 closed, oldest 3d;");
};
const risk = (D, f, words) => { Object.assign(f.constellation, { atRiskProjects: ["Everything"], stalledProjects: ["Gnosis"], summary: "Two of two." }); D.band.risk = words; };
cases.push(
  ["the oldest finding's age", (D, f) => oldest(D, f, "3d", "3d"), []],
  ["a wrong age in the band", (D, f) => oldest(D, f, "2d", "3d"), ["band oldest open"]],
  ["no age in the band", (D, f) => oldest(D, f, "", "3d"), ["band oldest open"]],
  ["a wrong age on the All Projects card", (D, f) => oldest(D, f, "3d", "13d"), ["spotlight ALL oldest finding"]],
  ["an age no finding has", (D) => { D.band.nums.push("3d\nOLDEST OPEN"); }, ["band oldest open"]],
  ["the rollup's chips, and the button to it", (D, f) => risk(D, f, "AT RISK\nEverything\nSTALLED\nGnosis\nfull rollup"), []],
  ["a chip the rollup does not name", (D) => { D.band.risk = "AT RISK\nGnosis"; }, ["band risk"]],
  ["a chip under the wrong title", (D, f) => risk(D, f, "AT RISK\nGnosis\nSTALLED\nEverything\nfull rollup"), ["band risk"]],
  ["a button to the rollup alone", (D, f) => { f.constellation.summary = "Two of two."; D.band.risk = "full rollup"; }, []],
  // 84 and 55 are 69.5, printed 70. The mean health takes in the retired project: 73 and 80 are 76.5.
  ["a wrong mean completion", (D) => spots(D, "70%\nMEAN", "69%\nMEAN"), ["spotlight ALL mean complete"]],
  ["a wrong percent in the radar's centre", (D) => { D.radar = D.radar.replace("70%", "55%"); }, ["radar mean"]],
  ...[["77", []], ["80", ["spotlight ALL mean health"]]].map(([shown, want]) => ["a mean health of " + shown, (D, f) => {
    f.statuses.Cattery.barRaise.health = 73; f.statuses.Gnosis.barRaise.health = 80;
    D.spotlights[0].text += "\n" + shown + "\nMEAN HEALTH"; D.spotlights[2].text += "\n80\nHEALTH";
    D.views.health.chart = D.views.health.chart.replace("7 closed;", "7 closed, health 77;");
  }, want]),
  // Agents has a verdict and no completion: 90 stands in for it, and 84, 55, and 90 are 76.3. Lexi has neither.
  ["a verdict standing in for a score in the radar", (D, f) => {
    f.reg.projects.push({ id: "Agents", displayName: "Yes& Agents", retired: "2026-12-01" }, { id: "Lexi", displayName: "Yes& Lexi", retired: "2026-12-01" });
    Object.assign(f.statuses, { Agents: { completion: { pct: null }, barRaise: { verdict: "working" } }, Lexi: {} });
    D.radar = D.radar.replace("Gnosis\n84\n55\n70%", "Gnosis\nAgents\nLexi\n84\n55\n90\n76%");
    D.spotlights[0].text += "\n1 paused or retired";
  }, []],
);

// Every chip of a project's card, and its rows in the two other tabs of the lists.
const wholeCard = (D, f) => {
  Object.assign(f.statuses.Gnosis, { milestone: { id: "M4", label: "The seven wards of the old harbour town; two owed", status: "in-progress" }, itemsLeft: { gates: 2, items: ["one", "two"] },
    audit: { latestReportAt: "2026-12-21T06:14:37Z", findings: { medium: 3 } }, lastReleaseAt: "2026-12-23T23:30:00-06:00", workTreeClean: false });
  Object.assign(f.statuses.Gnosis.barRaise, { deferred: [{ id: "b-01" }, { id: "b-02" }], verdict: "working" });
  D.spotlights[2].chips = ["working", "milestoneM4: The seven wards of the old... (in-progress)", "to done2 left", "found1 open / 4 closed + 3 audit", "queuedprivate", "2 parked", "pushed today", "tree dirty", "credentials valid"];
  D.band.nums[1] = "3\nAUDIT";
  spots(D, "to done0", "to done2"); spots(D, "7 closed", "7 closed + 3 audit"); spots(D, "1 parked", "3 parked"); D.spotlights[0].text += "\n1 working";
  D.lists.done = D.lists.done.replace("55% complete", "55% complete\nmilestone M4: The seven wards of the old harbour town (in-progress)\n2 conditions left, from .project-context.json\none\ntwo");
  D.views.health.chart = D.views.health.chart.replace("7 closed;", "7 closed, 3 from the nightly audit;");
};
// A running project's audit that is late, or has no date, says so in the band's label.
const audited = (D, f, at, label) => {
  f.statuses.Gnosis.audit = { latestReportAt: at, findings: { low: 2 } };
  f.statuses.Cattery.audit = { latestReportAt: "2026-08-31T06:14:37Z", findings: { low: 1 } };
  D.band.nums[1] = "2\n" + label; spots(D, "7 closed", "7 closed + 2 audit"); chip(D, 2, "4 closed", "4 closed + 2 audit");
  D.views.health.chart = D.views.health.chart.replace("7 closed;", "7 closed, 2 from the nightly audit;");
};
// The collector left out Cattery's card: the health chart ends on the file's own newest row.
const cardMissing = (D, f, health) => {
  delete f.statuses.Cattery;
  D.band.nums[0] = "6\nCLOSED"; spots(D, "7 closed", "6 closed"); spots(D, "70%\nMEAN", "55%\nMEAN");
  D.radar = D.radar.replace("84\n55\n70%", "--\n55\n55%") + "\nno status card for Cattery";
  D.lists.done = D.lists.done.replace("Cattery\n84% complete\n", "");
  D.views.health.chart = D.views.health.chart.replace("1 open, 7 closed;", health);
};
const fileRow = "1 open, 7 closed, health 73, oldest 4d, 2 from the nightly audit;";
cases.push(
  ["an audit of two days ago, with a plain label", (D, f) => audited(D, f, "2026-12-21T06:14:37Z", "AUDIT"), []],
  ["an audit ten days old, with its age", (D, f) => audited(D, f, "2026-12-13T07:14:37Z", "AUDIT, 10D OLD"), []],
  ["an audit ten days old, with no age", (D, f) => audited(D, f, "2026-12-13T07:14:37Z", "AUDIT"), ["band audit label"]],
  ["an audit with no date, which the label says", (D, f) => audited(D, f, undefined, "AUDIT, UNDATED"), []],
  ["an age on a fresh audit", (D, f) => audited(D, f, "2026-12-23T07:14:37Z", "AUDIT, 10D OLD"), ["band audit label"]],
  ["no audit figure at all", (D) => { D.band.nums.splice(1, 1); }, ["band audit", "band audit label"]],
  ["a card that did not arrive", (D, f) => cardMissing(D, f, fileRow), []],
  ["a card that did not arrive, and a health point short of it", (D, f) => cardMissing(D, f, "1 open, 6 closed;"), ["chart label, health view"]],
  ["a completion of 0 in the radar", (D, f) => { f.statuses.Cattery.completion.pct = 0; D.radar = D.radar.replace("84\n55\n70%", "0\n55\n28%"); spots(D, "70%\nMEAN", "28%\nMEAN"); D.lists.done = D.lists.done.replace("84%", "0%"); }, []],
  ["a health history that stopped before the thirty days", (D, f) => { f.trend.rows = [{ d: "2026-11-01", projects: { Gnosis: { open: 1 } } }]; }, []],
);
const wrongChip = (what, kind, from, to) => [what, (D, f) => { wholeCard(D, f); chip(D, 2, from, to); }, ["spotlight Gnosis " + kind + " chip"]];
cases.push(
  ["a card with every chip", wholeCard, []],
  wrongChip("a wrong audit part", "found", "+ 3 audit", "+ 2 audit"),
  wrongChip("no audit part", "found", " + 3 audit", ""),
  wrongChip("a wrong count to done", "to done", "to done2", "to done12"),
  wrongChip("a wrong milestone", "milestone", "M4", "M5"),
  wrongChip("a health beside a verdict with none", "verdict", "working", "working 80"),
  ["no parked chip", (D, f) => { wholeCard(D, f); D.spotlights[2].chips.splice(5, 1); }, ["spotlight Gnosis parked chip"]],
  ["no pushed today chip", (D, f) => { wholeCard(D, f); D.spotlights[2].chips.splice(6, 1); }, ["spotlight Gnosis pushed today chip"]],
  ["a parked chip on another project's card", (D) => { D.spotlights[1].chips.pop(); D.spotlights[2].chips.push("1 parked"); }, ["spotlight Everything parked chip", "spotlight Gnosis parked chip"]],
  ["a stalled chip on a running project", (D) => { D.spotlights[2].chips.push("stalledsince 2026-09-22"); }, ["spotlight Gnosis stalled chip"]],
  ["a tree called dirty that is clean", (D) => { D.spotlights[2].chips.push("tree dirty"); }, ["spotlight Gnosis tree dirty chip"]],
  ["a queue count on a private feed", (D) => chip(D, 2, "queuedprivate", "queued3 queued"), ["spotlight Gnosis queued chip"]],
  ["a retired project printing one condition left", (D, f) => { f.statuses.Cattery.itemsLeft = { gates: 0, items: ["Retired on the last day of August."] }; D.lists.done = D.lists.done.replace("84% complete", "84% complete\n1 condition left, from .project-context.json"); }, ["lists to done Cattery"]],
  ["the same project printing none", (D, f) => { f.statuses.Cattery.itemsLeft = { gates: 0, items: ["Retired on the last day of August."] }; D.lists.done = D.lists.done.replace("84% complete", "84% complete\nRetired on the last day of August."); }, []],
  ["a wrong percent in the to done list", (D) => { D.lists.done = D.lists.done.replace("55%", "84%"); }, ["lists to done Gnosis"]],
  ["a project missing from the to done list", (D) => { D.lists.done = D.lists.done.replace("\nGnosis\n55% complete", ""); }, ["lists to done Gnosis"]],
  ["a wrong count in the queued list", (D, f) => { f.statuses.Gnosis.backlog = { count: 1, totalOpen: 23 }; spots(D, "+ 0 backlog", "+ 23 backlog"); queued(D, gnosisQueued(D).replace("1 of 23 in", "23 in")); }, ["lists queued Gnosis"]],
  ["a queued list with no backlog in it", (D, f) => { f.statuses.Gnosis.backlog = { count: 1, totalOpen: 23 }; spots(D, "+ 0 backlog", "+ 23 backlog"); gnosisQueued(D); }, ["lists queued Gnosis"]],
);

// ---------- the status page's cards ----------
const card = (name, id, more) => `${name} (${id})\n${more}\nLATEST AUDIT\n0 high\n1 med\n0 low\n3h ago\nBAR-RAISE\nno bar-raise yet (Phase 2)`;
const statusFixture = () => ({
  reg: { projects: [{ id: "Cattery", displayName: "Yes& Cattery", retired: "2026-08-31" }, { id: "Gnosis", displayName: "Gnosis" }, { id: "Hordes", displayName: "Here Be Hordes", stalled: "2026-09-20" }] },
  constellation: { generatedAt: "2026-12-21T00:35:25Z", portfolioVerdict: "working" },
  pages: {
    Cattery: { version: "0.25.6", retired: { on: "2026-08-31" }, stale: true, lastReleaseAt: "2026-08-14T22:23:58-05:00", milestone: "built, then retired", audit: { findings: { critical: 0, medium: 1 } } },
    Gnosis: { version: "0.3.7", stale: false, lastReleaseAt: "2026-12-22T23:30:00-06:00", milestone: { id: "M6", label: "Budgets + goals", status: "done" }, audit: { findings: { critical: 0, medium: 1 } } },
    Hordes: { version: "0.99.86", lastReleaseAt: "2026-09-23", audit: { findings: { medium: 1 } } },
  },
  cap: { capturedAt: "2026-12-23T18:00:00.000Z", status: {
    readAt: "2026-12-23T18:01:00.000Z",
    top: "PORTFOLIO VERDICT\nworking\nas of 2026-12-20\nAs of 2026 all is well.",
    versions: ["v0.25.6", "v0.3.7", "v0.99.86"],
    marks: [
      { stale: null, milestone: "built, then retired", released: "(2026-08-14, 4mo ago)" },
      { stale: null, milestone: "M6: Budgets + goals (done)", released: "(2026-12-22, 12h ago)" },
      { stale: null, milestone: null, released: "(2026-09-23, 3mo ago)" },
    ],
    cards: [card("Yes& Cattery", "cattery", "RETIRED 2026-08-31v0.25.6"), card("Gnosis", "gnosis", "v0.3.7\na fix for the latest audit"), card("Here Be Hordes", "hordes", "STALLED 2026-09-20v0.99.86")],
  } },
});
const critical = (S, f, shown) => { f.pages.Gnosis.audit.findings.critical = 2; if (shown) S.cards[1] = S.cards[1].replace("0 high", shown + " CRITICAL\n0 high"); };
const statusCases = [
  ["the status page as it draws itself", () => {}, []],
  ["two critical findings, printed", (S, f) => critical(S, f, 2), []],
  ["two critical findings, dropped", (S, f) => critical(S, f, 0), ["Gnosis critical"]],
  ["two critical findings, printed as twelve", (S, f) => critical(S, f, 12), ["Gnosis critical"]],
  ["a critical count where there is none", (S) => { S.cards[1] = S.cards[1].replace("0 high", "2 CRITICAL\n0 high"); }, ["Gnosis critical"]],
  ["a stale mark on a fresh card", (S) => { S.marks[1].stale = "STALE"; }, ["Gnosis stale mark"]],
  ["a stale mark on a retired card", (S) => { S.marks[0].stale = "STALE"; }, ["Cattery stale mark"]],
  ["a stale mark on a stalled card", (S) => { S.marks[2].stale = "STALE"; }, ["Hordes stale mark"]],
  ["a card that says it is stale, unmarked", (S, f) => { f.pages.Gnosis.stale = true; }, ["Gnosis stale mark"]],
  ["a card past the page's age limit, marked", (S, f) => { f.pages.Gnosis.lastReleaseAt = "2026-12-09T12:00:00-06:00"; Object.assign(S.marks[1], { stale: "STALE", released: "(2026-12-09, 14d ago)" }); }, []],
  ["a parked card of the same age, unmarked", (S, f) => { f.pages.Gnosis.lastReleaseAt = "2026-12-09T12:00:00-06:00"; f.pages.Gnosis.tags = ["parked"]; S.marks[1].released = "(2026-12-09, 14d ago)"; }, []],
  ["a card with no release date, marked", (S, f) => { delete f.pages.Gnosis.lastReleaseAt; Object.assign(S.marks[1], { stale: "STALE", released: null }); }, []],
  ["a wrong milestone", (S) => { S.marks[1].milestone = "M5: Budgets + goals (done)"; }, ["Gnosis milestone"]],
  ["a milestone cut at the page's length", (S, f) => { f.pages.Gnosis.milestone = "a first name for every keeper of the old lighthouse on the point"; S.marks[1].milestone = "a first name for every keeper of the old..."; }, []],
  ["a release on the universal day", (S) => { S.marks[1].released = "(2026-12-23, 12h ago)"; }, ["Gnosis release date"]],
  ["a capture that read no marks", (S) => { delete S.marks; }, ["Cattery", "Gnosis", "Hordes"].flatMap((p) => [p + " stale mark", p + " milestone", p + " release date"])],
  ["an old rollup, said to be old", (S, f) => { f.constellation.generatedAt = "2026-12-01T12:00:00Z"; S.top = S.top.replace("as of 2026-12-20", "STALE ROLL-UP, AS OF 2026-12-01"); }, []],
  ["an old rollup, not said to be old", (S, f) => { f.constellation.generatedAt = "2026-12-01T12:00:00Z"; S.top = S.top.replace("2026-12-20", "2026-12-01"); }, ["rollup date"]],
  ["an old rollup's date", (S) => { S.top = S.top.replace("2026-12-20", "2026-12-13"); }, ["rollup date"]],
];

// ---------- the public copy of a card against canonical ----------
const canon = () => ({ project: "Gnosis", version: "0.3.7", lastReleaseAt: "2026-12-22T23:30:00-06:00", workTreeClean: true, stale: false, completion: { pct: 55 }, milestone: { label: "the seventh ward" },
  audit: { latestReportAt: "2026-12-22T06:00:00Z", findings: { low: 1 } }, barRaise: { latestReportAt: "2026-12-20T06:00:00Z", verdict: "working", health: 90, actionsOpen: 0, actionsClosed: 114 } });
const copies = [
  ["a public copy like canonical", () => {}, []],
  ["a copy behind on health alone", (g) => { g.barRaise.health = 88; }, ["health"]],
  ["a copy behind on its closed count", (g) => { g.barRaise.actionsClosed = 113; }, ["actionsClosed"]],
  ["a copy behind on completion", (g) => { g.completion.pct = 54; }, ["completion"]],
  ["a copy behind on its milestone", (g) => { g.milestone.label = "the sixth ward"; }, ["milestone"]],
  ["a copy with another tree state", (g) => { g.workTreeClean = false; }, ["workTreeClean"]],
  ["a copy called stale", (g) => { g.stale = true; }, ["stale"]],
];

// ---------- where a report goes ----------
const LIVE = "docs/DASHBOARD_AUDIT-2026-12-23.md";
const places = [
  ["https://yesandeverything.com", LIVE, true],
  ["https://yesandeverything.com/", LIVE, true],
  ["http://localhost:8080", "docs/DASHBOARD_AUDIT_LOCAL-2026-12-23.md", true],
  [null, LIVE, false],
];

const got = run({
  status: statusCases.map(([, change]) => { const f = statusFixture(); change(f.cap.status, f); return f; }),
  copies: copies.map(([, change]) => { const copy = canon(); change(copy); return { canon: canon(), copy }; }),
  places: places.map(([site]) => site),
  pages: cases.map(([, change]) => { const f = fixture(); change(f.cap.dashboard, f); return f; }),
  tokens: tokens.map(([, l, f, card]) => ({ lean: l, full: f, card, today: "2026-12-23" })),
  open: open.map(([a]) => a), statuses,
});
const fails = (rows, what, want) => {
  const bad = rows.filter((r) => !r[4]).map((r) => r[1]);
  check(bad.slice().sort().join("; ") === want.slice().sort().join("; "), what + " fails " + (want.join("; ") || "nothing") + " (" + (bad.join("; ") || "nothing") + ")");
};
cases.forEach(([what, , want], i) => fails(got.pages[i], what, want));
statusCases.forEach(([what, , want], i) => fails(got.status[i], what, want));
copies.forEach(([what, , want], i) => fails(got.copies[i], what, want.map((k) => "Gnosis " + k)));
places.forEach(([site, file, ok], i) => {
  const [[at, title], rows] = got.places[i];
  check(at === file && title.includes(String(site)) === (file !== LIVE), "a capture of " + site + " is reported in " + file + " (" + at + ", " + title + ")");
  fails(rows, "a capture of " + site, ok ? [] : ["address captured"]);
});
// The pages read these by relative path, so a local copy is judged against its own files.
const base = ["https://yesandeverything.com", "https://yesandeverything.com", "http://localhost:8080", "https://yesandeverything.com"];
const rest = ["/status/data/constellation.json", "/dashboard/data/usage-today.json", "/dashboard/data/backfill.json"];
places.forEach(([site], i) => {
  const want = [...rest, "/dashboard/data/health-trend.json", "/status/data/Gnosis.json", ...rest, "/dashboard/data/usage.json"].map((p) => base[i] + p);
  check(got.files[i].join() === want.join(), "a capture of " + site + " is compared with the files of " + base[i] + " (" + got.files[i] + ")");
});
check(!/fetch\(SITE/.test(readFileSync(join(HERE, "audit-dashboard-page.py"), "utf8")), "no file of the site is read past the captured address");
check(got.pages[0].length > 50, "the plain capture is compared row by row (" + got.pages[0].length + ")");
tokens.forEach(([what, , , , ok], i) => {
  const r = got.tokens[i];
  check(r.length === 1 && r[0][4] === ok, what + (ok ? " passes" : " fails") + " (" + JSON.stringify(r) + ")");
});
open.forEach(([, want, what], i) => check(got.open[i] === want, what));

if (failed) { console.log(failed + " failed"); process.exit(1); }
console.log("  ok    the page audit fails when the banner shows, or a group of rows stops matching the page");
