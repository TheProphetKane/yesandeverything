// Self-test for audit-dashboard-page.py, the comparison behind the weekly page audit.
//
//   node scripts/audit-dashboard-page.selftest.mjs
//
// Whole groups of rows used to vanish without a failure when the page's text stopped matching, and
// the page's own error banner was captured and never compared. A small capture written out by hand
// passes here, then each group is emptied or reworded and has to fail by name. No network.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log("  FAIL  " + what); } };

// Runs the script's own functions on the cases handed to it. Any fetch is an error.
const DRIVER = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("audit_page", sys.argv[1])
A = importlib.util.module_from_spec(spec)
spec.loader.exec_module(A)
def no_fetch(url):
    raise RuntimeError("the test reached for " + url)
A.fetch = no_fetch
job = json.loads(sys.stdin.buffer.read().decode("utf-8"))
out = {"pages": [], "tokens": [], "open": []}
for c in job["pages"]:
    del A.rows[:]
    A.dashboard_rows(c["cap"], c["usage"], c["statuses"], c["constellation"], c["backfill"], c["reg"])
    out["pages"].append(list(A.rows))
for c in job["tokens"]:
    del A.rows[:]
    A.tokens_row("Gnosis", c["card"], A.status_usage(c["lean"], c["full"], c["today"]), c["today"])
    out["tokens"].append(list(A.rows))
for a in job["open"]:
    out["open"].append(A.action_open(a, job["statuses"]))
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
    wheel: 4,
    spotlights: [
      { head: { name: "All Projects", version: null, pos: "1 / 4", stale: false }, chips: [], text: "today 4.0k ($4.00) / all-time 20.0k ($12.00) / 10 sessions\n7d 6.0k · 30d 6.0k\nMEAN COMPLETE\nto done0 left\nfound1 open / 7 closed + 0 audit\nqueuedprivate + 0 backlog\n1 parked" },
      { head: { name: "Yes& Everything", version: "096cfc4b", pos: "2 / 4", stale: false }, chips: ["found0 open / 2 closed"], text: "today 3.0k ($3.00) / all-time 8.0k ($4.00) / 2 sessions\n7d 3.0k · 30d 3.0k" },
      { head: { name: "Gnosis", version: "v0.3.7", pos: "3 / 4", stale: false }, chips: ["found1 open / 4 closed"], text: "today 1.0k ($1.00) / all-time 9.0k ($5.00) / 3 sessions\n7d 3.0k · 30d 3.0k\n55%\nCOMPLETE" },
      { head: { name: "Coiled Guardian", version: null, pos: "4 / 4", stale: false }, chips: [], text: "today private / all-time 2.0k ($2.00) / 4 sessions" },
    ],
    strip: ["Guardian\nprivate", "All Projects\n4.0k\ntoday $4.00 · portfolio view", "Everything\n3.0k", "Gnosis\n1.0k"],
    lists: { found: "\nEverything\n0 open / 2 closed\nGnosis\n1 open / 4 closed" },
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
  ["an empty radar", (D) => { D.radar = ""; }, ["radar names read"]],
  ["a radar one project short", (D) => { D.radar = D.radar.replace("Gnosis\n", "").replace("55\n", ""); }, ["radar names read"]],
  ["a radar with no figures", (D) => { D.radar = D.radar.replace("84\n55\n", ""); }, ["radar completion Cattery", "radar completion Gnosis"]],
  ["an empty strip", (D) => { D.strip = []; }, ["strip names read"]],
  ["a strip with no figures", (D) => { D.strip = D.strip.map((s) => s.split("\n")[0]); }, ["strip ALL", ...cards.map((c) => "strip " + c)]],
  ["a reworded All Projects line", (D) => { D.spotlights[0].text = D.spotlights[0].text.replace("today 4.0k (", "today 4.0k  ("); }, ["spotlight ALL today", "spotlight ALL all-time", "spotlight ALL sessions"]],
  ["a reworded all-time figure", (D) => spots(D, "all-time ", "lifetime "), ["ALL today", "ALL all-time", "ALL sessions", ...cards.flatMap((c) => [c + " all-time", c + " sessions"])].map((r) => "spotlight " + r)],
  ["a reworded session count", (D) => { D.spotlights[2].text = D.spotlights[2].text.replace("sessions", "sittings"); }, ["spotlight Gnosis sessions"]],
  ["a commit hash printed as a version", (D) => { D.ticker = D.ticker.replace("096cfc4b", "v096cfc4b"); }, ["ticker Everything"]],
  ["a closed rollup action shown", (D) => { D.band.actions.splice(1, 0, "HIGH\nEverything\ndeploy the worker"); }, ["band actions shown", "band action still open: deploy the worker"]],
  ["a parked rollup action left out", (D) => { D.band.actions.shift(); }, ["band actions shown"]],
];

// ---------- tokens today on the status page ----------
const lean = (d) => ({ day: d, projects: { Gnosis: { input: 1500 } } });
const full = (generatedAt) => ({ generatedAt, projects: { Gnosis: { daily: [day("2026-12-22", 9000), day("2026-12-23", 2500)] } } });
const none = "treeclean a fix", chip = (v) => "treeclean tokens today" + v + " a fix";
const tokens = [
  ["the one-day file for today", lean("2026-12-23"), null, chip("1.5k"), true],
  ["yesterday's one-day file beside a full file made today", lean("2026-12-22"), full("2026-12-23T12:00:00Z"), chip("2.5k"), true],
  ["a full file made last night, Central time, and no figure", lean("2026-12-22"), full("2026-12-23T05:30:00Z"), none, true],
  ["a zero printed from last night's full file", lean("2026-12-22"), full("2026-12-23T05:30:00Z"), chip("0"), false],
  ["a full file with a stamp that cannot be read", lean("2026-12-22"), full("lately"), none, true],
  ["a full file with no stamp", lean("2026-12-22"), full(undefined), chip("2.5k"), false],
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
cases.push(
  ["a backlog summed over its totals", (D, f) => { f.statuses.Gnosis.backlog = { count: 1, totalOpen: 23 }; f.statuses.Cattery.backlog = { count: 5 }; f.statuses.Everything.backlog = { count: 0, totalOpen: null }; spots(D, "+ 0 backlog", "+ 28 backlog"); }, []],
  ["a backlog summed over its counts", (D, f) => { f.statuses.Gnosis.backlog = { count: 1, totalOpen: 23 }; spots(D, "+ 0 backlog", "+ 1 backlog"); }, ["backlog"]],
);

// The percent against yesterday, whose tokens are all Gnosis's. The page prints "--" for a day with
// none, and rounds a half up: 212.5 to 213, and 37.5 down to 37 down. The curve sums move with it.
const versus = (D, f, input, shown, gnosis, all) => {
  const daily = f.usage.projects.Gnosis.daily;
  if (input) daily[0].input = input; else daily.shift();
  D.totals[2] = shown + "\nVS YESTERDAY";
  for (const [i, sum] of [[0, all], [2, gnosis]]) D.spotlights[i].text = D.spotlights[i].text.replace(/7d \S+ · 30d \S+/, `7d ${sum} · 30d ${sum}`);
};
const percent = ["vs yesterday (percent)"];
cases.push(
  ["no tokens yesterday, shown as two hyphens", (D, f) => versus(D, f, 0, "--", "1.0k", "4.0k"), []],
  ["no tokens yesterday, shown as a percent", (D, f) => versus(D, f, 0, "▲ 100%", "1.0k", "4.0k"), percent],
  ["two hyphens over a day with tokens", (D) => { D.totals[2] = "--\nVS YESTERDAY"; }, percent],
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
};
cases.push(
  ["a thousand dollars and more, with its comma", (D, f) => thousand(D, f, "$1,238", "$1,230"), []],
  ["a thousand dollars printed without one", (D, f) => thousand(D, f, "$1238", "$1230"), ["all-time cost", "spotlight ALL all-time", "spotlight Everything all-time"]],
  ["a retired project with use today", (D, f) => retiredUse(D, f, [60, 20]), []],
  ["shares of the live projects alone on such a day", (D, f) => retiredUse(D, f, [75, 25]), ["legend Everything", "legend Gnosis"]],
);

const got = run({
  pages: cases.map(([, change]) => { const f = fixture(); change(f.cap.dashboard, f); return f; }),
  tokens: tokens.map(([, l, f, card]) => ({ lean: l, full: f, card, today: "2026-12-23" })),
  open: open.map(([a]) => a), statuses,
});
cases.forEach(([what, , want], i) => {
  const bad = got.pages[i].filter((r) => !r[4]).map((r) => r[1]);
  check(bad.slice().sort().join("; ") === want.slice().sort().join("; "), what + " fails " + (want.join("; ") || "nothing") + " (" + (bad.join("; ") || "nothing") + ")");
});
check(got.pages[0].length > 50, "the plain capture is compared row by row (" + got.pages[0].length + ")");
tokens.forEach(([what, , , , ok], i) => {
  const r = got.tokens[i];
  check(r.length === 1 && r[0][4] === ok, what + (ok ? " passes" : " fails") + " (" + JSON.stringify(r) + ")");
});
open.forEach(([, want, what], i) => check(got.open[i] === want, what));

if (failed) { console.log(failed + " failed"); process.exit(1); }
console.log("  ok    the page audit fails when the banner shows, or a group of rows stops matching the page");
