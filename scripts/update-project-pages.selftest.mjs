// Self-test for update-project-pages.mjs (bar-raise 2026-11-19, maintainability-01).
//
//   node scripts/update-project-pages.selftest.mjs
//
// The updater rewrites the homepage cards and every project page on each Pages deploy and
// had no test of its own. This builds a two-project fixture site in a temp directory (a
// copy of the scripts it needs, a two-entry registry, status files, a homepage and
// two project pages), runs the copied updater there, and asserts the version and the
// milestone land in the cards and the pages, a second run changes nothing, and the real
// site files are never touched.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const REAL = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "yae-update-pages-"));
let failed = 0;
const ok = (cond, what, detail) => {
  if (cond) { console.log("  ok    " + what); return; }
  failed++;
  console.log("  FAIL  " + what + (detail ? "\n        " + detail : ""));
};
const w = (rel, text) => { const p = join(tmp, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text, "utf8"); };
const r = (rel) => readFileSync(join(tmp, rel), "utf8");

try {
  for (const f of ["update-project-pages.mjs", "registry.mjs", "atomic-write.mjs", "check-page-prose-staleness.mjs"]) {
    mkdirSync(join(tmp, "scripts"), { recursive: true });
    copyFileSync(join(REAL, "scripts", f), join(tmp, "scripts", f));
  }
  w("data/projects.json", JSON.stringify({ projects: [
    { id: "Alpha", slug: "alpha", displayName: "Yes& Alpha", blurb: "the first fixture", ld: { "@type": "WebApplication", applicationCategory: "Fixture" } },
    { id: "Beta", slug: "beta", displayName: "Beta", blurb: "the second fixture", ld: { "@type": "WebApplication", applicationCategory: "Fixture" } },
    { id: "Gone", slug: "gone", displayName: "Yes& Gone", retired: "2026-01-02", blurb: "a retired fixture", ld: { "@type": "WebApplication" } },
    { id: "Kept", slug: "kept", displayName: "Yes& Kept", retired: "2026-01-03", blurb: "a retired fixture still served", ld: { "@type": "WebApplication", url: "https://kept.example" } },
  ] }));
  w("status/data/Alpha.json", JSON.stringify({ version: "1.2.3", milestone: { id: "M4", label: "Fixture lock", status: "active" } }));
  w("status/data/Beta.json", JSON.stringify({ version: "v0.9.0", milestone: "Beta polish; a note for whoever keeps it (section 5, ruled 2026-09-22)" }));
  w("index.html", [
    "<!doctype html><html><head>",
    '<meta name="description" content="old"><meta property="og:description" content="old"><meta name="twitter:description" content="old">',
    '<script type="application/ld+json">',
    "{}",
    "</script></head><body>",
    "<p>Alpha <!--live:version:Alpha-->v0.0.1<!--/live--> <!--live:milestone:Alpha-->old<!--/live--></p>",
    "<p>Beta <!--live:version:Beta-->v0.0.1<!--/live--> <!--live:milestone:Beta-->old<!--/live--></p>",
    "</body></html>", "",
  ].join("\n"));
  for (const s of ["alpha", "beta"]) {
    const id = s === "alpha" ? "Alpha" : "Beta";
    w(`projects/${s}/index.html`, `<!doctype html><html><body><span><!--live:version:${id}-->v0.0.1<!--/live--></span> <em><!--live:milestone:${id}-->old<!--/live--></em></body></html>\n`);
  }

  // The sitemap's static pages: two carry a noindex robots meta, one does not.
  const robots = '<meta name="robots" content="noindex, nofollow, noarchive" />';
  // Nested project pages: one public, one deeper public, one noindex.
  w("projects/alpha/privacy/index.html", "<!doctype html><html><head></head><body></body></html>\n");
  w("projects/alpha/security/key/index.html", "<!doctype html><html><head></head><body></body></html>\n");
  w("projects/beta/draft/index.html", `<!doctype html><html><head>${robots}</head><body></body></html>\n`);
  w("budget/index.html", `<!doctype html><html><head>${robots}</head><body></body></html>\n`);
  w("terms/index.html", `<!doctype html><html><head>${robots}</head><body></body></html>\n`);
  w("apothecary/index.html", "<!doctype html><html><head></head><body></body></html>\n");

  const realBefore = readFileSync(join(REAL, "index.html"), "utf8");
  const run = (...args) => spawnSync(process.execPath, [join(tmp, "scripts", "update-project-pages.mjs"), ...args], { encoding: "utf8" });
  const first = run();
  ok(first.status === 0, "the updater exits 0 on the fixture", first.stderr);

  const home = r("index.html");
  ok(home.includes("<!--live:version:Alpha-->v1.2.3<!--/live-->"), "homepage card carries Alpha's version, with the v added");
  ok(home.includes("<!--live:version:Beta-->v0.9.0<!--/live-->"), "homepage card keeps Beta's version, no double v");
  ok(home.includes("<!--live:milestone:Alpha-->Fixture lock<!--/live-->"), "homepage card carries Alpha's milestone label");
  ok(home.includes("<!--live:milestone:Beta-->Beta polish<!--/live-->"), "homepage card carries Beta's plain-string milestone, without the note behind it");
  ok(/<meta name="description" content="Projects by Kane\. Alpha: the first fixture\./.test(home), "meta description regenerated from the registry");
  ok(home.includes("Gone (retired): a retired fixture.") && home.includes("Kept (retired): a retired fixture still served."), "the long description says which projects are retired", home);
  ok(!/(Alpha|Beta) \(retired\)/.test(home), "a running project is not called retired");
  const parts = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(home)[1]).hasPart || [];
  ok(parts.map((x) => x.name).join() === "Alpha,Beta,Kept", "a retired project with no address is left out of the structured data", parts.map((x) => x.name).join());

  const a = r("projects/alpha/index.html");
  ok(a.includes("<!--live:version:Alpha-->v1.2.3<!--/live-->"), "Alpha page carries the version");
  ok(a.includes("<!--live:milestone:Alpha-->M4, Fixture lock<!--/live-->"), "Alpha page carries the milestone with its id");
  const b = r("projects/beta/index.html");
  ok(b.includes("<!--live:version:Beta-->v0.9.0<!--/live-->"), "Beta page carries the version");
  ok(b.includes("<!--live:milestone:Beta-->Beta polish<!--/live-->"), "Beta page carries the milestone");

  const map = r("sitemap.xml");
  const has = (loc) => map.includes(`<loc>https://yesandeverything.com${loc}</loc>`);
  ok(has("/") && has("/apothecary/"), "sitemap lists the indexable static pages");
  ok(has("/projects/alpha/") && has("/projects/beta/"), "sitemap lists both project pages");
  ok(!has("/budget/") && !has("/terms/"), "sitemap leaves out the noindex pages", map);
  ok(has("/projects/alpha/privacy/") && has("/projects/alpha/security/key/"), "sitemap lists nested project pages", map);
  ok(!has("/projects/beta/draft/"), "sitemap leaves out a noindex nested project page", map);

  const second = run();
  ok(second.status === 0 && /0 file\(s\) rewritten/.test(second.stdout), "a second run rewrites nothing (idempotent)", second.stdout);
  ok(readFileSync(join(REAL, "index.html"), "utf8") === realBefore, "the real index.html was not touched");

  // A long label is cut between words: the homepage once read "launch rea...".
  w("status/data/Beta.json", JSON.stringify({ version: "v0.9.0", milestone: "Phase two built and waiting on its launch readiness review" }));
  const long = run();
  const cut = (r("index.html").match(/<!--live:milestone:Beta-->(.*?)<!--\/live-->/) || [, ""])[1];
  ok(long.status === 0 && cut === "Phase two built and waiting on its launch...", "a long milestone is cut between words", cut);
  w("status/data/Beta.json", JSON.stringify({ version: "v0.9.0", milestone: "v1.0 - first cut. Nothing after it" }));
  run();
  ok(r("index.html").includes("<!--live:milestone:Beta-->milestone v1.0 - first cut<!--/live-->"), "a full stop inside a version does not end the label, and the card says the number is a milestone", r("index.html"));
  ok(r("projects/beta/index.html").includes("<!--live:milestone:Beta-->milestone v1.0 - first cut<!--/live-->"), "the project page says the number is a milestone", r("projects/beta/index.html"));
  // Only a label that opens on a version number can be taken for the version beside it.
  for (const [label, printed] of [["1.0 shipped; paused", "milestone 1.0 shipped"], ["Beta polish", "Beta polish"], ["M4, Fixture lock", "M4, Fixture lock"], ["2 rounds of polish", "2 rounds of polish"]]) {
    w("status/data/Beta.json", JSON.stringify({ version: "v0.9.0", milestone: label }));
    run();
    ok(["index.html", "projects/beta/index.html"].every((p) => r(p).includes(`<!--live:milestone:Beta-->${printed}<!--/live-->`)), `the milestone "${label}" is printed as "${printed}"`, r("index.html"));
  }

  // A "what's new" heading is a hand-written promise about the section below it. The stamper
  // once put the new version into it before the prose guard read the page, so old prose passed.
  const plainAlpha = r("projects/alpha/index.html");
  w("projects/alpha/index.html", plainAlpha
    .replace("<html>", '<html><head><meta name="description" content="Alpha at v1.0.0."></head>')
    .replace("</body>", "<h2>v1.0.0 - what's new</h2><p>old story</p></body>"));
  const headed = run();
  const kept = r("projects/alpha/index.html");
  ok(headed.status === 0 && kept.includes("<h2>v1.0.0 - what's new</h2>"), "an older release heading is left as written", kept);
  ok(kept.includes('content="Alpha at v1.2.3."'), "the version in a description tag is still stamped", kept);
  const guard = spawnSync(process.execPath, [join(tmp, "scripts", "check-page-prose-staleness.mjs")], { encoding: "utf8" });
  ok(guard.status === 1 && /STALE alpha\/index\.html/.test(guard.stdout), "the prose guard fails on that heading after the stamper ran", guard.stdout + guard.stderr);
  w("projects/alpha/index.html", plainAlpha);

  // A status file whose milestone was cleared cannot blank the page, so the run names the pages
  // that still print the old one: a warning by default, a failure under --strict-milestones.
  const clearStrict = run("--strict-milestones");
  ok(clearStrict.status === 0 && clearStrict.stderr === "", "the strict switch passes when every project has a milestone", clearStrict.stderr);
  w("projects/alpha/index.html", plainAlpha.replace("</body>", "<i><!--live:milestone-status:Alpha-->in progress<!--/live--></i></body>"));
  const alphaStatus = r("status/data/Alpha.json");
  const named = (x) => /Alpha: the status file has no milestone and index\.html still prints "Fixture lock"/.test(x.stderr)
    && /projects\/alpha\/index\.html still prints "M4, Fixture lock", "in progress"/.test(x.stderr) && !/Beta/.test(x.stderr);
  w("status/data/Alpha.json", JSON.stringify({ version: "1.2.4", milestone: null }));
  const lax = run();
  ok(lax.status === 0 && named(lax) && /WARN/.test(lax.stderr), "a cleared milestone is a warning by default", `exit ${lax.status}: ${lax.stderr}`);
  ok(r("index.html").includes("<!--live:version:Alpha-->v1.2.4<!--/live-->"), "the version is still stamped beside a cleared milestone");
  const strict = run("--strict-milestones");
  ok(strict.status === 1 && named(strict) && /FAIL/.test(strict.stderr), "a cleared milestone fails under the strict switch", `exit ${strict.status}: ${strict.stderr}`);
  w("status/data/Alpha.json", alphaStatus);
  w("projects/alpha/index.html", plainAlpha);
  run();

  // A copy that lacks a static page (the status publisher once stamped one with no budget/
  // folder and its commit put /budget/ back) stops the run and leaves the sitemap alone.
  const mapBefore = r("sitemap.xml");
  rmSync(join(tmp, "budget"), { recursive: true, force: true });
  const short = run();
  ok(short.status !== 0 && /refusing to guess/.test(short.stderr), "a missing static page stops the run", short.stderr);
  ok(r("sitemap.xml") === mapBefore, "a stopped run leaves the sitemap as it was");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// The real pages this updater stamps, and the hand-kept pages beside them. These read the
// working tree and change nothing.
{
  const walk = (rel) => {
    const out = [];
    const abs = join(REAL, rel);
    if (!existsSync(abs)) return out;
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const r = rel + "/" + e.name;
      if (e.isDirectory()) out.push(...walk(r));
      else if (e.name === "index.html") out.push(r);
    }
    return out;
  };
  const pages = ["index.html", "budget/index.html", "terms/index.html", "status/index.html", ...walk("projects"),
    "projects/here-there-be-hordes/gdd.html", ...walk("house-plan"), "work/index.html"];
  const text = (rel) => readFileSync(join(REAL, rel), "utf8");

  // Without an icon link a browser asks for /favicon.ico, which the site does not serve.
  const noIcon = pages.filter((p) => !/<link\s+rel="icon"/.test(text(p)));
  ok(noIcon.length === 0, "every stamped or hand-kept page declares an icon", noIcon.join(", "));

  // A bare table wider than a phone makes the browser draw the whole page smaller. A table is
  // wrapped when the div just before it scrolls sideways, by its own style attribute or by a
  // class the page's stylesheet gives overflow-x: auto (the house plan's .table-wrap). A
  // noscript block between the div and the table is allowed.
  const bareTable = pages.filter((p) => {
    const t = text(p);
    const scrollers = new Set();
    for (const m of t.matchAll(/([^{}]+)\{[^}]*overflow-x:\s*auto[^}]*\}/g)) {
      for (const c of m[1].matchAll(/\.([\w-]+)\s*(?:,|$)/g)) scrollers.add(c[1]);
    }
    const scrolls = (tag) => /style="[^"]*overflow-x:\s*auto/.test(tag)
      || ((tag.match(/class="([^"]*)"/) || [, ""])[1].split(/\s+/).some((c) => scrollers.has(c)));
    return [...t.matchAll(/<table\b/g)].some((m) => {
      const before = t.slice(0, m.index).replace(/(?:\s*<noscript>[\s\S]*?<\/noscript>)*\s*$/, "");
      const tag = before.match(/<div\b[^>]*>$/);
      return !tag || !scrolls(tag[0]);
    });
  });
  ok(bareTable.length === 0, "every table sits in a sideways-scrolling block", bareTable.join(", "));

  // Every indexable project page is in the committed sitemap.
  const map = text("sitemap.xml");
  const missing = walk("projects")
    .filter((p) => !/<meta\s+name="robots"\s+content="[^"]*noindex/i.test(text(p)))
    .map((p) => "/" + p.replace(/index\.html$/, ""))
    .filter((loc) => !map.includes(`<loc>https://yesandeverything.com${loc}</loc>`));
  ok(missing.length === 0, "the committed sitemap lists every indexable project page", missing.join(", "));

  // Opacity dims a retired card's text below the contrast floor; the card is marked by
  // its border and background instead.
  const css = text("status/index.html");
  const dimmed = [...css.matchAll(/\.card\.(retired|missing)\s*\{[^}]*\}/g)].filter((m) => /opacity/.test(m[0])).map((m) => m[1]);
  ok(dimmed.length === 0, "retired and missing status cards keep full-strength text", dimmed.join(", "));
}

// Everything's version is the hub's own commit, but the hub's main also carries commits about
// other things: the status publisher's public copies (many a night), Apothecary's release
// mirror, and the data sync the Actions bot pushes. The writer names the newest commit whose
// subject starts with none of the prefixes in scripts/everything-version-skip.json, and the
// dashboard audit reads the same file through scripts/hub_version.py. The rule reads the
// subject only: a hand commit whose body has a line starting with a skipped prefix still
// counts. Each case runs on a scratch repo holding copies of both sides and the list, with the
// status folder pointed at scratch, so nothing real is written.
{
  // seed: the text of Everything.json before the writer runs; left out, there is no file.
  const writerCase = (name, skipText, build, check, seed) => {
    const repo = mkdtempSync(join(tmpdir(), "yae-version-writer-"));
    try {
      const git = (...a) => spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf8" });
      mkdirSync(join(repo, "scripts"));
      for (const f of ["write-dashboard-status.ps1", "everything-version-skip.json", "hub_version.py"]) {
        if (existsSync(join(REAL, "scripts", f))) copyFileSync(join(REAL, "scripts", f), join(repo, "scripts", f));
      }
      if (skipText !== null) writeFileSync(join(repo, "scripts", "everything-version-skip.json"), skipText);
      git("init", "-q");
      const commit = (file, ...msg) => {
        if (file) { writeFileSync(join(repo, file), file + "\n"); git("add", "--", file); }
        git("commit", "-q", "--allow-empty", ...msg.flatMap((m) => ["-m", m]));
        return git("log", "-1", "--format=%h").stdout.trim();
      };
      const made = build(commit, git);
      const out = join(repo, "out");
      if (seed !== undefined) { mkdirSync(out); writeFileSync(join(out, "Everything.json"), seed); }
      const run = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(repo, "scripts", "write-dashboard-status.ps1")],
        { encoding: "utf8", env: { ...process.env, EVERYTHING_STATUS_DIR: out } });
      const text = existsSync(join(out, "Everything.json")) ? readFileSync(join(out, "Everything.json"), "utf8") : null;
      // A case that seeds a damaged card reads the text; any other unreadable card is a fault.
      const doc = text !== null && (seed === undefined || run.status === 0) ? JSON.parse(text) : null;
      const hub = (...a) => spawnSync("python", ["-I", join(repo, "scripts", "hub_version.py"), repo, ...a], { encoding: "utf8" });
      check({ made, run, doc, text, hub, git, why: `exit ${run.status}, ${(run.stdout + run.stderr).trim().split(/\r?\n/).slice(-2).join(" / ")}` });
    } catch (e) {
      ok(false, name, String(e && e.stack || e));
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  };
  const stockList = null;
  // Hand commit B carries a subject with letters outside ASCII: Windows PowerShell decodes
  // git's output with the console code page unless the writer sets it to UTF-8 first.
  const subjectB = "Pages: hand commit B, Aldrgård café ☕";
  const handThenBots = (commit) => {
    commit("a.txt", "Pages: hand commit A");
    const hand = commit("b.txt", subjectB, "The release wraps a sentence about publishes onto a new line:\nstatus: public copies keep their own commits.");
    commit("c.txt", "apothecary: v9.9.9: x");
    commit("d.txt", "dashboard data sync: pick up the live KV payload");
    commit("e.txt", "status: public copies published from canonical (Rising; pills in 3 pages)");
    return hand;
  };

  writerCase("the base history", stockList, handThenBots, ({ made: hand, run, doc, hub, git, why }) => {
    ok(run.status === 0 && doc && doc.version === hand, "Everything's version is the newest hub hand commit", `${why}, version ${doc && doc.version}, hand commit ${hand}`);
    ok(doc && doc.lastReleaseMessage === subjectB, "Everything's release message is the hand commit's, letters outside ASCII included", JSON.stringify(doc && doc.lastReleaseMessage));
    const audit = hub();
    ok(audit.status === 0 && audit.stdout.trim() === `${hand} hand`, "the dashboard audit's rule names the same commit as a hand commit",
      `exit ${audit.status}, ${(audit.stdout + audit.stderr).trim()}`);
    const skipped = hub(git("log", "-1", "--format=%h", "HEAD~1").stdout.trim());
    ok(skipped.stdout.trim().endsWith(" skipped"), "the dashboard audit's rule counts the bot's data sync as skipped", (skipped.stdout + skipped.stderr).trim());
  });

  // The hub's history already holds a run of 103 skipped commits. A window of any fixed depth
  // shorter than such a run named no commit, and the writer wrote an empty version.
  writerCase("a long run of status publishes", stockList, (commit) => {
    const hand = handThenBots(commit);
    for (let i = 0; i < 61; i++) commit(null, `status: public copies published from canonical (run ${i})`);
    return hand;
  }, ({ made: hand, doc, run, hub, why }) => {
    ok(run.status === 0 && doc && doc.version === hand, "the writer names hand commit B under 61 status publishes", `${why}, version ${doc && doc.version}, hand commit ${hand}`);
    const audit = hub();
    ok(audit.status === 0 && audit.stdout.trim() === `${hand} hand`, "the audit's rule names hand commit B under 61 status publishes", `exit ${audit.status}, ${(audit.stdout + audit.stderr).trim()}`);
  });

  // The family's pages are unlisted, and the card's release line is public.
  for (const [subject, want] of [
    ["The dashboard loads faster, and the beer board keeps its votes", "Site update"],
    ["house-plan: the shelves are priced", "Site update"],
    ["Golden\u2019s Guzzlers fits a phone", "Site update"],
    ["x".repeat(170) + " Family Votes", "Site update"],
    ["house: the shelves are priced", "Site update"],
    ["Hub: the status board plans one house style for votes", "Hub: the status board plans one house style for votes"],
  ]) {
    writerCase("a release subject: " + subject.slice(0, 60), stockList, (commit) => { commit("a.txt", "Pages: hand commit A"); return commit("b.txt", subject); }, ({ made: hand, run, doc, hub, why }) => {
      ok(run.status === 0 && doc && doc.version === hand && doc.lastReleaseMessage === want && hub().stdout.trim() === `${hand} hand`,
        `the card reads "${want}" for the subject "${subject.slice(-50)}" and names the same commit`, `${why}, read ${JSON.stringify(doc && doc.lastReleaseMessage)}`);
    });
  }

  // The review and audit blocks live only in the file being rewritten. A damaged file once read
  // as no file, and the write that followed dropped both.
  // PowerShell writes a block nested past its depth as flat text, so the review block runs eight deep.
  let deep = "kept";
  for (let i = 0; i < 8; i++) deep = { in: deep };
  const card = JSON.stringify({ project: "Everything", audit: { lastRunAt: "2026-12-01T00:00:00Z" }, barRaise: { health: 80, deep } }, null, 2) + "\n";
  writerCase("a readable card", stockList, handThenBots, ({ made: hand, run, doc, why }) => {
    ok(run.status === 0 && doc && doc.version === hand && doc.audit.lastRunAt === "2026-12-01T00:00:00Z" && doc.barRaise.health === 80,
      "the writer keeps the review and audit blocks of a readable card", why);
    ok(doc && JSON.stringify(doc.barRaise.deep) === JSON.stringify(deep), "the writer keeps a review block nested eight levels deep",
      JSON.stringify(doc && doc.barRaise.deep));
  }, card);
  for (const [label, seed] of [["cut off", card.slice(0, 90)], ["empty", ""], ["an empty list", "[]\n"], ["a list of cards", `[${card}]`]]) {
    writerCase(`a card that is ${label}`, stockList, handThenBots, ({ run, text, why }) => {
      ok(run.status !== 0 && text === seed && /Everything\.json/.test((run.stdout + run.stderr).replace(/\s+/g, "")),
        `the writer stops on a card that is ${label} and leaves it as it was`, why);
    }, seed);
  }

  // The card's "tree clean" was a constant once, so it could never say dirty. The status folder of
  // a test run sits inside the scratch repository, so git is told to pass over it.
  const committed = (then) => (commit, git) => {
    writeFileSync(join(git("rev-parse", "--absolute-git-dir").stdout.trim(), "info", "exclude"), "out/\n");
    const repo = git("rev-parse", "--show-toplevel").stdout.trim();
    mkdirSync(join(repo, "status", "data"), { recursive: true });
    writeFileSync(join(repo, "status", "data", "Everything.json"), "{}\n");
    git("add", "-A");
    const hand = commit("a.txt", "Pages: hand commit A");
    then(repo, git);
    return hand;
  };
  for (const [what, then, want] of [
    ["nothing changed", () => {}, true],
    ["only its own public copy rewritten", (repo) => writeFileSync(join(repo, "status", "data", "Everything.json"), "{ }\n"), true],
    ["nothing changed, where git prints a warning", (repo, git) => git("config", "core.fsmonitor", ".git/no-such-hook"), true],
    ["a changed tracked file", (repo) => writeFileSync(join(repo, "a.txt"), "changed\n"), false],
    ["a new file nobody committed", (repo) => writeFileSync(join(repo, "new.txt"), "new\n"), false],
  ]) {
    writerCase(`a tree with ${what}`, stockList, committed(then), ({ run, doc, git, why }) => {
      ok(run.status === 0 && doc && doc.workTreeClean === want, `the card reads ${want ? "clean" : "dirty"} for a tree with ${what}`,
        `${why}, workTreeClean ${doc && doc.workTreeClean}, git says ${JSON.stringify(git("status", "--porcelain").stdout)}`);
    });
  }
  writerCase("an index git cannot read", stockList, committed((repo) => writeFileSync(join(repo, ".git", "index"), "damaged")), ({ run, doc, why }) => {
    ok(run.status !== 0 && doc === null, "the writer stops, and writes nothing, when git cannot read the tree", why);
  });

  // A history with no hand commit at all: the writer stops the release rather than write an
  // empty version over Everything's status, and the audit's rule exits 1.
  writerCase("no hand commit", stockList, (commit) => {
    commit("a.txt", "status: public copies published from canonical (only)");
    commit(null, "apothecary: v1.0.0: only");
  }, ({ run, doc, hub, why }) => {
    ok(run.status !== 0 && doc === null, "the writer refuses, and writes nothing, when no hub hand commit exists", `${why}, wrote ${JSON.stringify(doc && doc.version)}`);
    ok(hub().status === 1, "the audit's rule exits 1 when no hub hand commit exists");
  });

  // Windows PowerShell 5.1's Set-Content -Encoding utf8 saves the list with a byte order mark.
  const listText = readFileSync(join(REAL, "scripts", "everything-version-skip.json"), "utf8").replace(/^﻿/, "");
  writerCase("a skip list with a byte order mark", "﻿" + listText, handThenBots, ({ made: hand, run, doc, hub, why }) => {
    const audit = hub();
    ok(run.status === 0 && doc && doc.version === hand && audit.status === 0 && audit.stdout.trim() === `${hand} hand`,
      "both sides name hand commit B when the skip list starts with a byte order mark",
      `${why}, writer ${doc && doc.version}, audit exit ${audit.status} ${(audit.stdout + audit.stderr).trim().split(/\r?\n/).pop()}`);
  });

  // An empty prefix would skip every commit on the audit's side and none on the writer's.
  for (const [label, bad] of [["an empty prefix", '""'], ["a prefix that is not a string", "7"]]) {
    const list = JSON.parse(listText);
    writerCase(`a skip list holding ${label}`, listText.replace('"status: public copies"', `"status: public copies",\n    ${bad}`), handThenBots,
      ({ run, doc, hub, why }) => {
        const audit = hub();
        ok(list.skipSubjectsStartingWith.length > 0 && run.status !== 0 && doc === null && audit.status !== 0 && audit.status !== 1,
          `both sides refuse a skip list holding ${label}`,
          `${why}, writer wrote ${JSON.stringify(doc && doc.version)}, audit exit ${audit.status} ${(audit.stdout + audit.stderr).trim().split(/\r?\n/).pop()}`);
      });
  }

  // A list written as one bare string: Python's list() splits it into single letters and
  // PowerShell's @() wraps it as one prefix, so the two sides would name different commits.
  // An object or a null is no list either. Both sides refuse anything that is not a list.
  for (const [label, bad] of [["a bare string", '"status: public copies"'], ["an object", '{ "a": "status: public copies" }'], ["a null", "null"]]) {
    writerCase(`a skip list written as ${label}`, `{\n  "skipSubjectsStartingWith": ${bad}\n}\n`, handThenBots,
      ({ run, doc, hub, why }) => {
        const audit = hub();
        ok(run.status !== 0 && doc === null && audit.status === 2 && /refused/.test(audit.stdout),
          `both sides refuse a skip list written as ${label}`,
          `${why}, writer wrote ${JSON.stringify(doc && doc.version)}, audit exit ${audit.status} ${(audit.stdout + audit.stderr).trim().split(/\r?\n/).pop()}`);
      });
  }

  // A pull that cannot fast-forward leaves a merge whose subject git writes itself. The card
  // names the hand commit beneath it, on both sides, rather than a merge line.
  writerCase("a merge over a hand commit", stockList, (commit, git) => {
    handThenBots(commit);
    git("checkout", "-q", "-b", "side");
    commit("f.txt", "status: public copies published from canonical (side)");
    git("checkout", "-q", "-");
    const hand = commit("g.txt", "Pages: hand commit G");
    git("merge", "-q", "--no-ff", "--no-edit", "-m", "Merge remote-tracking branch 'origin/main'", "side");
    return hand;
  }, ({ made: hand, run, doc, hub, git, why }) => {
    const audit = hub();
    const merge = hub(git("log", "-1", "--format=%h", "HEAD").stdout.trim());
    ok(run.status === 0 && doc && doc.version === hand && audit.status === 0 && audit.stdout.trim() === `${hand} hand` && merge.stdout.trim().endsWith(" skipped"),
      "both sides pass over a merge and name the hand commit beneath it",
      `${why}, writer ${doc && doc.version}, audit ${(audit.stdout + audit.stderr).trim()}, merge ${merge.stdout.trim()}, expected ${hand}`);
  });

  // A hand commit may open on the word "Merge" with one parent. Only the subjects git writes
  // for a merge are skipped, so the card names that hand commit, and a real merge on top of it
  // still passes over to it.
  writerCase("a hand subject opening on Merge", stockList, (commit, git) => {
    handThenBots(commit);
    git("checkout", "-q", "-b", "side");
    commit("f.txt", "status: public copies published from canonical (side)");
    git("checkout", "-q", "-");
    const hand = commit("g.txt", "Merge the two status writers into one script");
    git("merge", "-q", "--no-ff", "--no-edit", "-m", "Merge branch 'side'", "side");
    return hand;
  }, ({ made: hand, run, doc, hub, git, why }) => {
    const audit = hub();
    const merge = hub(git("log", "-1", "--format=%h", "HEAD").stdout.trim());
    ok(run.status === 0 && doc && doc.version === hand && audit.status === 0 && audit.stdout.trim() === `${hand} hand` && merge.stdout.trim().endsWith(" skipped"),
      "both sides name a one-parent hand commit whose subject opens on Merge, and still pass over the merge above it",
      `${why}, writer ${doc && doc.version}, audit ${(audit.stdout + audit.stderr).trim()}, merge ${merge.stdout.trim()}, expected ${hand}`);
  });

  // Windows PowerShell 5.1 can hand back a one-element array as a bare value, so the list check
  // must still pass a list holding one prefix. With only the status prefix skipped, the newest
  // hand commit is the data sync, and both sides name it.
  writerCase("a skip list holding one prefix", '{\n  "skipSubjectsStartingWith": [ "status: public copies" ]\n}\n', handThenBots,
    ({ run, doc, hub, git, why }) => {
      const sync = git("log", "-1", "--format=%h", "HEAD~1").stdout.trim();
      const audit = hub();
      ok(run.status === 0 && doc && doc.version === sync && audit.status === 0 && audit.stdout.trim() === `${sync} hand`,
        "both sides accept a skip list holding one prefix and name the same commit",
        `${why}, writer ${doc && doc.version}, audit exit ${audit.status} ${(audit.stdout + audit.stderr).trim().split(/\r?\n/).pop()}, expected ${sync}`);
    });
}

if (failed) { console.log("\nselftest FAILED: " + failed); process.exit(1); }
console.log("\nselftest passed");
