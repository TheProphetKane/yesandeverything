#!/usr/bin/env node
// update-project-pages.mjs - stamp live project data into the public pages.
//
// Reads status/data/<Project>.json (which every project's release.ps1 pushes
// here) and rewrites the marked spans in:
//   - index.html project cards:      <!--live:version:Proj-->...<!--/live-->
//                                    <!--live:milestone:Proj-->...<!--/live-->
//   - projects/<slug>/index.html     <!--live:version:Proj-->...<!--/live--> (keyed preferred;
//   - projects/<slug>/design.html     bare <!--live:version--> still honored)
//                                    <!--live:milestone:Proj-->...<!--/live--> (optional, prose)
//
// Runs in the Pages deploy workflow before the artifact upload, so ANY project
// release (which pushes its status JSON to this repo) redeploys the site with
// fresh numbers. Also runnable locally: node scripts/update-project-pages.mjs
// Idempotent; skips cleanly when a marker or JSON is absent.
//
// A status file with no milestone cannot blank the page, so the old milestone stays printed.
// Each such page is named in a warning. With --strict-milestones the run exits 1 on one, after
// the other pages are stamped; the Pages deploy and the status publisher run without it, so a
// cleared milestone never blocks them.

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { writeFileAtomic } from "./atomic-write.mjs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PUBLIC_COPY, SLUGS } from "./registry.mjs";   // data/projects.json is the source (architecture-01)

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// The atomic writer moved to scripts/atomic-write.mjs on 2026-09-22
// (reliability-03), because rotate-gate-phrase.mjs was rewriting every design
// page with a plain write and needed the same function rather than a second
// copy of it.

// slug -> dashboard identifier (the status/data/<id>.json name).
// Agents is delisted from all public surfaces (2026-07-06); never add it here.

// Public-facing copy for the four machine-readable homepage enumerations
// (meta description, og:description, twitter:description, JSON-LD hasPart).
// Keyed by the same slugs that gate the cards so a new project cannot ship a
// card and miss every description of the site the way cattery and gnosis did.
for (const slug of Object.keys(SLUGS)) {
  if (!PUBLIC_COPY[slug]) throw new Error(`PUBLIC_COPY is missing ${slug}; add it before shipping the card`);
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const vfmt = (v) => { const s = String(v || "").trim(); return s ? (s.startsWith("v") ? s : "v" + s) : ""; };
// A milestone label opens with the milestone and often goes on to a note for whoever keeps the
// project: "1.0 shipped; paused under D81", "v0.5 shipped; no numbered milestone follows
// (spec section 5 ...". The page wants the first part. The rest was printed whole when it fitted and
// cut through the middle of a word when it did not ("launch rea...").
const mfmt = (m) => {
  const raw = (m && typeof m === "object") ? (m.label || m.name || m.title || m.id || "") : m;
  let s = String(raw || "").replace(/\s+/g, " ").trim().split(/;|\.(?= )| \(/)[0].trim().replace(/\.$/, "");
  if (s.length > 52) s = s.slice(0, 50).replace(/\s+\S*$/, "") + "...";
  return s;
};
// A label that opens on a number ("v0.5 shipped") stands beside the version pill, and a reader takes
// the two for one count that disagrees, so the word goes in front. Kept out of mfmt, which the
// status page's self-test compares with that page's own text.
const mword = (s) => (/^v?\d+\.\d/.test(s) ? `milestone ${s}` : s);
// Milestone STATUS as prose. A page that hand-writes "in progress" beside a
// milestone whose status field already reads done drifts the moment the project
// ships it; Budget carried that contradiction through eight review runs.
const sfmt = (m) => { const s = String((m && typeof m === "object") ? (m.status || "") : "").trim().toLowerCase(); if (!s) return ""; if (s === "done" || s === "complete" || s === "completed") return "done"; if (s === "active" || s === "in-progress" || s === "in progress") return "in progress"; return s.replace(/-/g, " "); };

function stamp(text, key, value) {
  if (!value) return { text, hit: false };
  const re = new RegExp(`(<!--live:${key}-->)([\\s\\S]*?)(<!--/live-->)`, "g");
  let hit = false;
  const out = text.replace(re, (_, a, _old, b) => { hit = true; return a + esc(value) + b; });
  return { text: out, hit };
}

const data = {};
for (const id of new Set(Object.values(SLUGS))) {
  const p = join(ROOT, "status", "data", `${id}.json`);
  if (existsSync(p)) {
    try { data[id] = JSON.parse(readFileSync(p, "utf8")); } catch (e) { console.error(`skip ${id}: bad JSON (${e.message})`); }
  }
}

let changed = 0, stamped = 0;

const STRICT_MILESTONES = process.argv.includes("--strict-milestones");
let leftover = 0;
// Name a page that still prints a milestone, or its status, for a project whose status file has none.
function checkCleared(text, id, d, page) {
  if (mfmt(d.milestone)) return;
  const spans = text.matchAll(new RegExp(`<!--live:milestone(?:-status)?:${id}-->([\\s\\S]*?)<!--/live-->`, "g"));
  const printed = [...spans].map((m) => m[1].trim()).filter(Boolean);
  if (!printed.length) return;
  leftover++;
  console.error(`${STRICT_MILESTONES ? "FAIL" : "WARN"} ${id}: the status file has no milestone and ${page} still prints "${printed.join('", "')}"`);
}

// 1. homepage cards
{
  const p = join(ROOT, "index.html");
  let t = readFileSync(p, "utf8");
  const before = t;
  for (const [id, d] of Object.entries(data)) {
    let r = stamp(t, `version:${id}`, vfmt(d.version)); t = r.text; if (r.hit) stamped++;
    r = stamp(t, `milestone:${id}`, mword(mfmt(d.milestone))); t = r.text; if (r.hit) stamped++;
    checkCleared(t, id, d, "index.html");
  }
  if (t !== before) {
    if (!t.trimEnd().endsWith("</html>")) throw new Error("index.html lost its tail; refusing to write");
    writeFileAtomic(p, t); changed++;
  }
}

// 2. per-project pages
for (const [slug, id] of Object.entries(SLUGS)) {
  const d = data[id];
  if (!d) continue;
  for (const page of ["index.html", "design.html"]) {
    const p = join(ROOT, "projects", slug, page);
    if (!existsSync(p)) continue;
    let t = readFileSync(p, "utf8");
    const before = t;
    // Keyed markers preferred (a copied page template cannot silently take
    // another project's numbers); bare version marker still honored.
    // Detail-page milestone prose carries the M-number too ("M4, Pre-Production
    // Lock"); homepage cards keep the bare label. Skip the prefix when the label
    // already says the id: several projects use the version or a slug as the
    // milestone id, and prefixing gave "v1.0, v1.0 - core label designer complete"
    // and "phase-2-built, Phase 2 built (...)". Compare with separators and case
    // stripped so "phase-2-built" matches "Phase 2 built".
    const flat = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const mlabel = mfmt(d.milestone);
    const midRaw = (d.milestone && typeof d.milestone === "object" && d.milestone.id) ? d.milestone.id : "";
    const mid = (midRaw && !flat(mlabel).startsWith(flat(midRaw))) ? `${midRaw}, ` : "";
    for (const [key, value] of [
      [`version:${id}`, vfmt(d.version)],
      ["version", vfmt(d.version)],
      [`milestone:${id}`, mword(mid + mlabel)],
      [`milestone-status:${id}`, sfmt(d.milestone)],
    ]) {
      const r = stamp(t, key, value); t = r.text; if (r.hit) stamped++;
    }
    checkCleared(t, id, d, `projects/${slug}/${page}`);
    // Meta/social description tags hand-embed the version as plain text
    // ("... at v0.7.1.") rather than a <!--live--> marker, because HTML
    // comments can't sit inside an attribute value. A version bump then stamps
    // the pill but leaves these frozen (Scheduler carried v0.7.1 in three meta
    // tags while its own pill read v0.7.3). Rewrite any bare vX.Y.Z run inside
    // the description/og/twitter content attributes so a release can't freeze
    // them again; skip entirely if the version string isn't already present so
    // an unrelated number elsewhere in the page is never touched.
    // A "vX.Y.Z - what's new" heading is left alone on purpose: it promises that
    // the hand-written section below describes that version, and
    // check-page-prose-staleness.mjs fails a release on an old one. Rewriting it
    // here put the new number over the old text before that check read the page.
    if (page === "index.html" && vfmt(d.version)) {
      const metaRe = /(<meta (?:name="(?:description|twitter:description)"|property="og:description") content="[^"]*?)v\d+(?:\.\d+){1,3}(?:\.x)?([^"]*")/g;
      t = t.replace(metaRe, (_, a, b) => { stamped++; return a + vfmt(d.version) + b; });
    }
    // A roadmap <li> carries its state in a class attribute, which no HTML
    // comment can sit inside, so the same freeze that hit the meta tags hits it.
    // Re-key the class of the li whose text opens with the current milestone id
    // off the live status, and leave every other row alone.
    if (page === "index.html" && midRaw && sfmt(d.milestone)) {
      const wanted = sfmt(d.milestone) === "done" ? "done" : "active";
      // Milestone ids are short tokens (M6, phase-2). Anything else is not
      // safe to splice into a pattern, so skip rather than escape.
      const safeId = /^[A-Za-z0-9_-]+$/.test(midRaw) ? midRaw : "";
      const liRe = safeId ? new RegExp('(<li class=")(done|active)(">\\s*' + safeId + '\\b)', "g") : null;
      if (liRe) t = t.replace(liRe, (m, a, cls, b) => { if (cls === wanted) return m; stamped++; return a + wanted + b; });
    }
    if (t !== before) {
      if (!t.trimEnd().endsWith("</html>")) throw new Error(`${slug}/${page} lost its tail; refusing to write`);
      writeFileAtomic(p, t); changed++;
    }
  }
}

// 3. sitemap.xml - regenerate from the same public-project source (SLUGS) that
// gates every card, so a new project can never silently miss the sitemap again
// (cattery/gnosis/ring shipped cards in c7231e8 and never reached it). Static
// top-level URLs are listed explicitly; each projects/<slug>/ entry is derived
// from SLUGS and emitted only when its directory actually exists on disk. Runs
// in the Pages deploy workflow, so it self-heals on every release. A page whose
// robots meta says noindex is left out (2026-12-10: /budget/ and /terms/ both carry it,
// and a sitemap asks a search engine to index what it lists). A static page whose file is
// absent stops the run instead of counting as indexable: the status publisher once stamped a
// scratch copy that held no budget/ or terms/ folder, and its commit put both back.
{
  const noindex = (loc) => {
    const f = join(ROOT, loc, "index.html");
    return /<meta\s+name="robots"\s+content="[^"]*noindex/i.test(readFileSync(f, "utf8"));
  };
  const STATIC = ["/", "/budget/", "/terms/", "/apothecary/"];
  const missing = STATIC.filter((l) => !existsSync(join(ROOT, l, "index.html")));
  if (missing.length) throw new Error(`sitemap: no index.html for ${missing.join(", ")}, so its robots meta cannot be read; refusing to guess`);
  const locs = STATIC.filter((l) => !noindex(l));
  // A project's nested pages (budget's privacy and security policies) are listed too
  // (2026-12-11): they were linked but absent, so only a crawler that followed links found them.
  const nested = (rel) => {
    const out = [];
    for (const e of readdirSync(join(ROOT, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory()) continue;
      const sub = `${rel}/${e.name}`;
      if (existsSync(join(ROOT, sub, "index.html"))) out.push(`/${sub}/`);
      out.push(...nested(sub));
    }
    return out;
  };
  for (const slug of Object.keys(SLUGS)) {
    if (!existsSync(join(ROOT, "projects", slug, "index.html"))) continue;
    for (const loc of [`/projects/${slug}/`, ...nested(`projects/${slug}`)]) {
      if (!noindex(loc)) locs.push(loc);
    }
  }
  const body = locs.map((l) => `  <url><loc>https://yesandeverything.com${l}</loc></url>`).join("\n");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
  const p = join(ROOT, "sitemap.xml");
  const before = existsSync(p) ? readFileSync(p, "utf8") : "";
  if (xml !== before) { writeFileAtomic(p, xml); changed++; console.log(`sitemap.xml: rewritten (${locs.length} urls)`); }
}

// 4. homepage machine-readable enumerations - meta description, og:description,
// twitter:description and the JSON-LD hasPart list, all regenerated from
// PUBLIC_COPY so they cannot drift from the card grid. They listed 7 of 9
// projects for ten review passes because each was hand-maintained.
{
  const p = join(ROOT, "index.html");
  let t = readFileSync(p, "utf8");
  const before = t;
  const slugs = Object.keys(SLUGS);

  // Long form: "Name: blurb." A paired entry (the two RTS games) shares one
  // sentence, so the second half of the pair carries a null blurb. A retired
  // project says so, because a search result shows this line and not the badge.
  const label = (c) => (c.retired ? `${c.name} (retired)` : c.name);
  const sentences = [];
  for (const slug of slugs) {
    const c = PUBLIC_COPY[slug];
    if (c.blurb === null) continue;
    const names = c.pair ? `${label(c)} and ${label(PUBLIC_COPY[c.pair])}` : label(c);
    sentences.push(`${names}: ${c.blurb}.`);
  }
  const longDesc = `Projects by Kane. ${sentences.join(" ")}`;

  // Short form: the plain name list, in card order.
  const listed = slugs.map((s) => PUBLIC_COPY[s].name);
  const shortDesc = `Projects by Kane: ${listed.join(", ")}.`;

  const setAttr = (attrRe, value) => {
    t = t.replace(attrRe, (m, a, _old, b) => a + value.replace(/"/g, "&quot;") + b);
  };
  setAttr(/(<meta name="description" content=")([^"]*)(")/,          longDesc);
  setAttr(/(<meta property="og:description" content=")([^"]*)(")/,   shortDesc);
  setAttr(/(<meta name="twitter:description" content=")([^"]*)(")/,  shortDesc);

  // A retired project with no address of its own has nothing left to open, so it is not
  // offered as an application. One whose service still answers keeps its entry.
  const current = slugs.filter((slug) => !PUBLIC_COPY[slug].retired || PUBLIC_COPY[slug].ld.url);
  const hasPart = current.map((slug) => {
    const c = PUBLIC_COPY[slug];
    return { ...c.ld, name: c.name };
  });
  const ld = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "yesandeverything",
    url: "https://yesandeverything.com/",
    author: { "@type": "Person", name: "Kane" },
    description: "Projects by Kane.",
    hasPart,
  };
  t = t.replace(
    /(<script type="application\/ld\+json">\s*\n\s*)([\s\S]*?)(\n\s*<\/script>)/,
    (m, a, _old, b) => a + JSON.stringify(ld) + b
  );

  if (t !== before) {
    if (!t.trimEnd().endsWith("</html>")) throw new Error("index.html lost its tail; refusing to write");
    writeFileAtomic(p, t); changed++; console.log(`index.html: regenerated the ${slugs.length}-project descriptions and JSON-LD`);
  }
}

console.log(`update-project-pages: ${stamped} span(s) current across ${Object.keys(data).length} project(s); ${changed} file(s) rewritten.`);
if (STRICT_MILESTONES && leftover) process.exit(1);
