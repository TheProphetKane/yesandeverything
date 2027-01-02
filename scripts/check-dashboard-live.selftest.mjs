// Self-test for eight blocks of check-dashboard-live.ps1: the sync with origin, the family-votes
// build stamp, the gate on the design documents, private rows in the live usage feed, the cards in
// the live status feed, the release each card named some hours ago, the age of the health history,
// and the beer board's copy.
//
//   node scripts/check-dashboard-live.selftest.mjs
//
// The whole script reads the live site, so each block is cut out between its markers and run
// alone, in a scratch repository or beside a stand-in verify script. Nothing here uses the network.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
// before: lines the block needs in front of it. after: lines that report what else it set.
const block = (name, root, before = [], after = []) => {
  const cut = source.match(new RegExp(`# block:${name}:begin\\r?\\n([\\s\\S]*?)# block:${name}:end`));
  if (!cut) return { fail: [], note: [], raw: `no ${name} block between markers` };
  mkdirSync(join(root, "scripts"), { recursive: true });
  const file = join(root, "scripts", "block.ps1");
  writeFileSync(file, [
    '$ErrorActionPreference = "Continue"', "$MaxUnsyncedHours = 6", "$fail = @()", "$note = @()", ...before,
    cut[1], ...after,
    '"RESULT " + (ConvertTo-Json -Compress -InputObject @{ fail = @($fail); note = @($note) })', "",
  ].join("\n"));
  const run = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file], { encoding: "utf8", env });
  const line = run.stdout.split(/\r?\n/).find((l) => l.startsWith("RESULT "));
  return line ? JSON.parse(line.slice(7)) : { fail: [], note: [], raw: run.stdout + run.stderr };
};

try {
  // The sync with origin: a clone with nothing to push or pull, then commits of a known age on one
  // side or both, then the first clone again with origin gone.
  {
    const origin = join(scratch, "origin.git"), root = join(scratch, "clone");
    git("init", "-q", "--bare", "-b", "main", origin);
    git("init", "-q", "-b", "main", root);
    git("-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "--allow-empty", "-m", "first");
    git("-C", root, "remote", "add", "origin", origin);
    git("-C", root, "push", "-q", "-u", "origin", "main");

    const good = block("sync", root);
    ok(good.fail.length === 0 && good.note.some((n) => /0 ahead and 0 behind/.test(n)), "a fetch that works adds no failure", good);

    // The oldest commit sets the age, so a folder stuck for days is caught however new the last one is.
    const base = spawnSync("git", ["-C", root, "rev-parse", "main"], { encoding: "utf8", env }).stdout.trim();
    const commit = (h, what) => {
      const at = new Date(Date.now() - h * 3600000).toISOString().slice(0, 19) + "Z";
      const r = spawnSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", what],
        { encoding: "utf8", env: { ...env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } });
      if (r.status !== 0) throw new Error("git commit: " + r.stderr);
    };
    const back = () => git("-C", root, "update-ref", "refs/heads/main", base);
    const push = () => git("-C", root, "push", "-q", "--force", "origin", "main");

    commit(30, "stuck");
    commit(1, "landed since");
    let r = block("sync", root);
    ok(r.fail.length === 1 && /holds 2 commit\(s\) not pushed to origin\/main, the oldest 30\.\d hours old \(limit 6\); push them/.test(r.fail[0]),
      "two commits not pushed are as old as the older one, and that is a failure", r);
    push();
    back();
    r = block("sync", root);
    ok(r.fail.length === 1 && /is 2 commit\(s\) behind origin\/main, the oldest 30\.\d hours old \(limit 6\); pull them/.test(r.fail[0]),
      "the same two on origin alone are a failure to pull", r);
    commit(1, "theirs");
    push();
    back();
    commit(1, "ours");
    r = block("sync", root);
    ok(r.fail.length === 0 && r.note.some((n) => /1 ahead and 1 behind/.test(n)), "a commit an hour old on each side is still in flight", r);
    back();
    push();

    renameSync(origin, origin + ".gone");
    const bad = block("sync", root);
    ok(bad.fail.length === 1 && /git fetch origin failed .*last successful fetch/.test(bad.fail[0]), "a fetch that fails is a failure", bad);
    ok(bad.note.some((n) => /0 ahead and 0 behind/.test(n)), "the counts are still taken after a failed fetch", bad);
  }

  // The family-votes stamp, in a repository holding the Worker's own source and hash script.
  {
    const root = join(scratch, "votes"), folder = join(root, "workers", "family-votes");
    const inRepo = (...a) => git("-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...a);
    mkdirSync(join(folder, "src"), { recursive: true });
    for (const f of ["build-hash.mjs", "wrangler.jsonc", "src/worker.js"]) copyFileSync(join(here, "..", "workers", "family-votes", f), join(folder, f));
    git("init", "-q", "-b", "main", root);
    inRepo("add", "workers");
    inRepo("commit", "-q", "-m", "first");
    const said = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8", env }).stdout.trim();
    const hash = said("node", [join(folder, "build-hash.mjs")]), commit = said("git", ["-C", root, "rev-parse", "--short", "HEAD"]);
    // What a deploy stamps: deploy.ps1's own lines from the hash to the line that prints it, run in
    // the folder it would upload. The cut cannot reach npx, so nothing here deploys.
    const lines = /^\$build = (?:(?!npx)[\s\S])*?^Write-Host "build \$build"/m.exec(readFileSync(join(here, "..", "workers", "family-votes", "deploy.ps1"), "utf8"));
    writeFileSync(join(root, "stamp.ps1"), `Set-Location (Join-Path $PSScriptRoot "workers/family-votes")\n${lines}\n`);
    const deploy = () => spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, "stamp.ps1")], { encoding: "utf8", env });
    const stamped = (live) => block("votes", root, [`$live = '${live}'`]);
    const passes = (r) => r.fail.length === 0 && r.note.some((n) => /matches the source/.test(n));
    const fails = (r, why) => r.fail.length === 1 && why.test(r.fail[0]) && /family-votes\\deploy\.ps1/.test(r.fail[0]);

    let r = stamped(hash);
    ok(passes(r), "a vote Worker stamped with the source's hash matches", r);
    r = stamped(commit);
    ok(passes(r), "one stamped with a commit name, before the hash, still matches when nothing changed since", r);
    r = stamped("dev");
    ok(fails(r, /no build stamp/), "one with no stamp is a failure", r);

    // A test alone leaves the hash as it was. An edit that never reached a commit does not.
    writeFileSync(join(folder, "src", "worker.selftest.mjs"), "// a test\n");
    inRepo("add", "workers");
    inRepo("commit", "-q", "-m", "a test");
    r = stamped(hash);
    ok(passes(r), "a change to its test alone does not call the live Worker behind", r);
    r = stamped(commit);
    ok(fails(r, /behind the source/), "a commit name is still held to every file in the folder", r);
    writeFileSync(join(folder, "src", "worker.js"), readFileSync(join(folder, "src", "worker.js"), "utf8") + "// not committed\n");
    const loose = deploy().stdout.trim().replace(/^build /, "");
    inRepo("restore", "workers");
    r = stamped(loose);
    ok(loose !== hash && fails(r, /does not match the source/), "live code from an edit that was never committed and then dropped is a failure", r);
    rmSync(join(folder, "wrangler.jsonc"));
    r = stamped(hash);
    ok(r.fail.length === 1 && /could not compute/.test(r.fail[0]), "a source that cannot be hashed is a failure", r);
    const halted = deploy();
    ok(halted.status === 1 && /nothing deployed/.test(halted.stdout), "and a deploy stops on it", { status: halted.status, said: halted.stdout + halted.stderr });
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

  // Private rows in the live usage feed: the block is handed the payload and reads the roster from
  // the guard beside it. Donut is private by the payload's own list, Skylight by the roster, and
  // Quilts by the registry alone. Scheduler is usageOnly too, but the guard names its rows public.
  {
    const day = { d: "2026-12-30", input: 5 };
    const listed = { projects: [{ id: "Jars" }, { id: "Donut" }, ...["Skylight", "Quilts", "Scheduler"].map((id) => ({ id, usageOnly: true }))] };
    const guard = readFileSync(join(here, "check-status-json.ps1"), "utf8");
    let n = 0;
    const feed = (usage, guardText = guard, registry = listed) => {
      const root = join(scratch, "private" + ++n);
      mkdirSync(join(root, "scripts"), { recursive: true });
      mkdirSync(join(root, "data"), { recursive: true });
      if (guardText) writeFileSync(join(root, "scripts", "check-status-json.ps1"), guardText);
      if (registry) writeFileSync(join(root, "data", "projects.json"), JSON.stringify(registry));
      return block("private", root, [`$usage = ConvertFrom-Json '${JSON.stringify({ dailyCurvesWithheld: ["Donut"], ...usage })}'`]);
    };
    const clean = { Jars: { daily: [day, day] }, Donut: { asOf: "2026-12-01", allTime: { input: 5 } }, Skylight: { daily: [] } };

    let r = feed({ projects: { ...clean, Quilts: { asOf: "2026-12-01", allTime: { input: 5 } }, Scheduler: { daily: [day] } } });
    ok(r.fail.length === 0 && r.note.some((x) => /serves no private project's rows/.test(x)), "a feed with no private rows adds a note and no failure, and a stopped project's public rows pass", r);
    r = feed({ projects: { ...clean, Quilts: { daily: [day] } } });
    ok(r.fail.length === 1 && /serves 1 day row\(s\) of Quilts, /.test(r.fail[0]) && r.note.length === 0, "the rows of a project the registry alone calls private are a failure", r);
    r = feed({ projects: { ...clean, Donut: { daily: [day] } } });
    ok(r.fail.length === 1 && /serves 1 day row\(s\) of Donut, .*fix the collector and run it again/.test(r.fail[0]) && r.note.length === 0,
      "one day row of a project on the withheld list is a failure that says how to replace the payload", r);
    r = feed({ dailyCurvesWithheld: [], projects: { ...clean, Skylight: { daily: [day, day] } } });
    ok(r.fail.length === 1 && /serves 2 day row\(s\) of Skylight, /.test(r.fail[0]), "so are the rows of a project on the guard's roster that the list leaves out", r);
    // The second differs from a registered name by case alone.
    for (const name of ["Ribbons", "jars"]) {
      r = feed({ projects: { [name]: { daily: [day] }, Donut: clean.Donut } });
      ok(r.fail.length === 1 && r.fail[0].includes(`names ${name}, which data/projects.json does not hold`) && /usageOnly/.test(r.fail[0]) && r.note.length === 0,
        `a project the registry does not hold, ${name}, is a failure that says to register it`, r);
    }
    for (const [what, entry] of Object.entries({
      "lifetime figures with no date": { allTime: { input: 5 } }, "a session count with no date": { sessions: 3 },
      "models with no date": { models: { big: 1 } }, "a date that is no day": { asOf: "2026-13-01", allTime: { input: 5 } },
    })) {
      r = feed({ projects: { ...clean, Donut: entry } });
      ok(r.fail.length === 1 && /serves lifetime figures of Donut, .*no readable asOf date/.test(r.fail[0]) && r.note.length === 0, `a private project with ${what} is a failure`, r);
    }
    r = feed({ projects: { ...clean, Jars: { daily: [day], allTime: { input: 5 } } } });
    ok(r.fail.length === 0 && r.note.length === 1, "a public project's lifetime figures need no date", r);
    r = feed({ projects: clean, spendAnomalies: [{ project: "Skylight" }], tasks: [{ name: "jar count" }] });
    ok(r.fail.length === 1 && /carries spendAnomalies, tasks at the top level/.test(r.fail[0]) && r.note.length === 0, "top-level keys the guard does not name are a failure that names them", r);
    const lists = ["PrivateRoster", "PublicUsageOnly", "FeedKeys"];
    r = feed({ projects: { ...clean, Donut: { daily: [day] } } }, null);
    ok(r.fail.length === 4 && lists.every((l, i) => r.fail[i].includes(`no $${l} list could be read`)) && /of Donut/.test(r.fail[3]),
      "a guard that cannot be read is a failure for each list, and the payload's own list still counts", r);
    for (const list of lists) {
      r = feed({ projects: { ...clean, Scheduler: { daily: [day] } } }, guard.replace(`$${list} = @(`, () => `$${list}Gone = @(`));
      ok(r.fail.length === 1 && r.fail[0].includes(`no $${list} list could be read`) && r.note.length === 0, `a guard without its ${list} list is one failure and no clean note`, r);
    }
    r = feed({ projects: clean }, guard, null);
    ok(r.fail.length === 1 && /data\/projects\.json could not be read/.test(r.fail[0]) && r.note.length === 0, "a registry that is missing is a failure and no clean note", r);
    r = feed({ projects: clean }, guard, { projects: [] });
    ok(r.fail.length === 1 && /data\/projects\.json could not be read.*lists no project/.test(r.fail[0]) && r.note.length === 0, "so is one that lists no project", r);

    const sync = readFileSync(join(here, "..", ".github", "workflows", "sync-dashboard-data.yml"), "utf8");
    const errors = sync.split(/\r?\n/).filter((l) => /::error::.*(data guard refused|live usage payload was refused)/.test(l));
    ok(errors.length === 2 && errors.every((l) => /live feed still serves/.test(l)) && /collector must be fixed and run again/.test(errors[0]) && /names data\/projects\.json, mend that file on main/.test(errors[0])
      && /private: then mark it usageOnly there, and fix the collector and run it again as well/.test(errors[0]),
      "both errors of a refused sync say the live feed still serves the payload, and the first sends a registry fault to the registry, and a private project to the collector too", errors);
  }

  // The live status feed: the block is handed the feed, the registry, and the site's own cards.
  {
    const now = Date.now(), ago = (h) => new Date(now - h * 3600000);
    const card = (h) => ({ version: "1.0.0", lastReleaseAt: ago(h).toISOString() });
    // The same moment as a card would be stamped five hours west of universal time.
    const west = (h) => ({ version: "1.0.0", lastReleaseAt: ago(h + 5).toISOString().slice(0, 19) + "-05:00" });
    const registry = { projects: [{ id: "Jars" }, { id: "Lids", retired: "2026-01-01" }, { id: "Donut", usageOnly: true }] };
    let n = 0;
    const json = (v) => `ConvertFrom-Json '${JSON.stringify(v)}'`;
    const feed = (live, site = { Jars: card(48), Lids: card(900) }, older = { Jars: card(48), Lids: card(900) }) => block("statuses", join(scratch, "feed" + ++n), [
      "$MaxAgeHours = 5.5", `$statuses = ${typeof live === "string" ? `'${live}'` : json(live)}`, `$registry = ${json(registry)}`, "$siteCards = @{}",
      ...Object.entries(site).map(([id, c]) => `$siteCards['${id}'] = ${json(c)}`), "$olderStamps = @{}",
      ...Object.entries(older).map(([id, c]) => `$olderStamps['${id}'] = [DateTimeOffset]::Parse('${c.lastReleaseAt}', [Globalization.CultureInfo]::InvariantCulture)`),
    ]);

    let r = feed({ Jars: card(48), Lids: card(900) });
    ok(r.fail.length === 0 && r.note.some((x) => /carries 2 projects, 2 expected/.test(x)), "a feed holding each public card, as the site has it, adds a note and no failure", r);
    r = feed({ Jars: card(48) });
    ok(r.fail.length === 1 && /lacks the card of Lids$/.test(r.fail[0]), "a card the feed dropped is a failure that names it", r);
    r = feed({ Jars: card(48), Lids: card(900), Donut: card(1) });
    ok(r.fail.length === 1 && /does not call public: Donut$/.test(r.fail[0]), "a card of a project with no public card is a failure that names it", r);
    r = feed({ Jars: card(90), Lids: card(900) });
    ok(r.fail.length === 1 && /the Jars card .* is old: .*48\.0h ago \(limit 5\.5h\)/.test(r.fail[0]), "a card older than the site's own, two days after the release, is a failure", r);
    r = feed({ Jars: card(90), Lids: card(900) }, { Jars: card(2), Lids: card(900) }, { Jars: card(90), Lids: card(900) });
    ok(r.fail.length === 0, "a release two hours old may still be waiting for the next upload", r);
    r = feed({ Jars: card(12), Lids: card(900) }, { Jars: card(2), Lids: card(900) }, { Jars: card(6), Lids: card(900) });
    ok(r.fail.length === 1 && /the Jars card .* is old: .*already named one of .* more than 5\.5h ago$/.test(r.fail[0]),
      "a release two hours old does not hide an earlier one the feed also lacks", r);
    r = feed({ Jars: card(12), Lids: card(900) }, { Jars: card(12), Lids: card(900) }, { Jars: card(6), Lids: card(900) });
    ok(r.fail.length === 0, "a stamp the site has since corrected backwards is no failure", r);
    r = feed({ Jars: card(90), Lids: card(900) }, { Jars: card(2), Lids: card(900) }, { Lids: card(900) });
    ok(r.fail.length === 0, "a card with no older copy is held to the site's own alone", r);
    r = feed({ Jars: { version: "1.0.0" }, Lids: card(900) }, { Jars: card(2), Lids: card(900) }, { Jars: card(6), Lids: card(900) });
    ok(r.fail.length === 1 && /Jars card .* no readable lastReleaseAt/.test(r.fail[0]), "nor does it hide a live card with no release time", r);
    r = feed({ Jars: card(48), Lids: card(900) }, { Jars: west(50), Lids: card(900) });
    ok(r.fail.length === 0, "a newer card passes when the site's stamp has another offset", r);
    r = feed({ Jars: west(48), Lids: card(900) }, { Jars: card(50), Lids: card(900) });
    ok(r.fail.length === 0, "and when its own stamp has one that reads as an earlier hour", r);
    r = feed({ Jars: { version: "1.0.0" }, Lids: card(900) });
    ok(r.fail.length === 1 && /Jars card .* no readable lastReleaseAt/.test(r.fail[0]), "a card with no release time, where the site's own has one, is a failure", r);
    r = feed("not a feed");
    ok(r.fail.length === 1 && /did not parse into cards/.test(r.fail[0]), "an answer that is not a set of cards is a failure", r);
  }

  // The release each card named some hours ago, read from a scratch repository's own origin/main.
  {
    const root = join(scratch, "older"), cards = join(root, "status", "data");
    const ago = (h) => new Date(Date.now() - h * 3600000).toISOString().slice(0, 19) + "Z";
    const commit = (h, files) => {
      for (const [id, text] of Object.entries(files)) writeFileSync(join(cards, id + ".json"), text);
      git("-C", root, "add", "status");
      const when = { ...env, GIT_AUTHOR_DATE: ago(h), GIT_COMMITTER_DATE: ago(h) };
      const r = spawnSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "cards"], { encoding: "utf8", env: when });
      if (r.status !== 0) throw new Error("git commit: " + r.stderr);
      git("-C", root, "update-ref", "refs/remotes/origin/main", "HEAD");
    };
    const named = (stamp) => JSON.stringify({ lastReleaseAt: stamp, lastReleaseMessage: "Jos\u00e9\u2019s jars" });
    const read = (...ids) => block("older", root, ["$MaxAgeHours = 5.5", "$olderStamps = @{}", "$siteCards = @{}", ...ids.map((id) => `$siteCards['${id}'] = 1`)],
      ['foreach ($k in $olderStamps.Keys) { $note += "$k=" + $olderStamps[$k].UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ssZ") }']);
    mkdirSync(cards, { recursive: true });
    git("init", "-q", "-b", "main", root);
    const [first, second, third] = [ago(12), ago(6.5), ago(2)];
    commit(3, { Jars: named(first) });
    let r = read("Jars");
    ok(r.fail.length === 1 && /no commit on origin\/main from before/.test(r.fail[0]), "a history too short to hold an older card is a failure", r);
    git("-C", root, "update-ref", "-d", "HEAD");
    commit(12, { Jars: named(first), Lids: named("soon") });
    commit(6, { Jars: named(second) });
    commit(2, { Jars: named(third), Donut: named(third) });
    r = read("Jars");
    ok(r.fail.length === 0 && r.note.includes(`Jars=${second}`), "the older card is the one origin/main held 5.5 hours ago", r);
    r = read("Jars", "Donut");
    ok(r.fail.length === 0 && r.note.some((x) => /the Donut card is newer than/.test(x)) && r.note.includes(`Jars=${second}`), "a card added since has no older copy, and says so", r);
    r = read("Jars", "Lids");
    ok(r.fail.length === 1 && /the Lids card in commit \w{8} has no readable lastReleaseAt/.test(r.fail[0]) && r.note.includes(`Jars=${second}`), "an older card with no readable release time is a failure that names it", r);
  }

  // The health history: the block is handed the file the live read would return.
  {
    const day = (back) => new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
    const row = (d) => ({ d, projects: { Everything: { health: 80 } } });
    let n = 0;
    const trend = (rows, limit = 1) => block("trend", join(scratch, "trend" + ++n),
      [`$MaxTrendAgeDays = ${limit}`, `$trend = ConvertFrom-Json '${JSON.stringify({ generatedAt: new Date().toISOString(), days: 90, rows })}'`]);

    let r = trend([row(day(3)), row(day(1)), row(day(0))]);
    ok(r.fail.length === 0 && r.note.some((x) => x.includes(day(0)) && /0 days old/.test(x)), "a health history with today's row adds a note and no failure", r);
    r = trend([row(day(2)), row(day(1))]);
    ok(r.fail.length === 0, "yesterday's row is still fresh, since the rows are dated in Central time", r);
    r = trend([row(day(1)), row(day(9)), row(day(4))]);
    ok(r.fail.length === 0, "the newest row counts wherever it sits in the file", r);
    r = trend([row(day(40)), row(day(3))]);
    ok(r.fail.length === 1 && r.fail[0].includes(day(3)) && /3 days old \(limit 1\)/.test(r.fail[0]) && /sync-dashboard-data/.test(r.fail[0]),
      "a newest row three days old is a failure that names the day and the workflow", r);
    r = trend([row(day(3))], 5);
    ok(r.fail.length === 0, "the limit is the script's parameter", r);
    r = trend([]);
    ok(r.fail.length === 1 && /no dated row/.test(r.fail[0]), "a file with no rows is a failure", r);
    r = trend([{ d: "soon", projects: {} }, { projects: {} }]);
    ok(r.fail.length === 1 && /no dated row/.test(r.fail[0]), "rows with no readable date are a failure", r);
  }

  // The beer board's copy: the block is handed the two times the live reads would return.
  {
    const HOUR = 3600000, now = Date.now();
    let n = 0;
    const beer = ({ at = null, snap = null, keys = ["day:2026-11-26", "latest"], read = true }) => block("beer", join(scratch, "beer" + ++n), [
      "$MaxBeerCopyLagHours = 26", `$beerRead = $${read}`,
      `$beerAt = ${at === null ? "$null" : at}`, `$beerSnapAt = ${snap === null ? "$null" : snap}`,
      `$beerKeys = @(${keys.map((k) => `'${k}'`).join(", ")})`,
    ]);

    let r = beer({ at: now - 700 * HOUR, snap: now - 700 * HOUR + 300000 });
    ok(r.fail.length === 0 && r.note.some((x) => /newest beer board copy: .* days old/.test(x)) && r.note.some((x) => /newer than its last change/.test(x)),
      "an old copy taken after the board's last change is a note, however old", r);
    r = beer({ at: now - 2 * HOUR, snap: now - 700 * HOUR });
    ok(r.fail.length === 0 && r.note.some((x) => /still to come/.test(x)), "a change two hours old may still be waiting for its copy", r);
    r = beer({ at: now - 30 * HOUR, snap: now - 700 * HOUR });
    ok(r.fail.length === 1 && /last changed at .*30\.0 hours ago \(limit 26\).*older than that change.*snapshot change/.test(r.fail[0]),
      "a change thirty hours old with no copy since is a failure that says how to take one", r);
    r = beer({ at: now - 30 * HOUR, keys: [] });
    ok(r.fail.length === 1 && /no copy exists/.test(r.fail[0]), "a changed board that never had a copy is a failure", r);
    r = beer({ at: now - 700 * HOUR, snap: now - 699 * HOUR, keys: ["day:2026-11-26"] });
    ok(r.fail.length === 1 && /holds none under 'latest'/.test(r.fail[0]), "a copy the store no longer holds is a failure", r);
    r = beer({ keys: [] });
    ok(r.fail.length === 0 && r.note.some((x) => /no change and no copy yet/.test(x)), "a board nobody has touched owes no copy", r);
    r = beer({ at: now - 30 * HOUR, read: false });
    ok(r.fail.length === 0 && r.note.length === 0, "a board that could not be read is judged by the read's own failure, not here", r);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(failed ? `\nselftest FAILED: ${failed}` : "\nselftest passed");
process.exit(failed ? 1 : 0);
