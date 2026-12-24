// The one project registry, read (bar-raise architecture-01, 2026-09-22).
//
// data/projects.json is the source. This module is what the Node-side consumers
// import, and it derives the per-surface shapes those consumers used to keep as
// four separate hand-maintained literals:
//
//   SLUGS       slug -> dashboard id, for the two page scripts
//   PUBLIC_COPY slug -> {name, blurb, pair, retired, ld}, for the homepage enumerations
//
// The two browser pages cannot import this, because the site has no build step
// and every page is self-contained by convention, so stamp-project-registry.mjs
// writes their lists into them between markers, and that same script under
// --check is step 2.3 of release.ps1, which aborts when a stamped copy drifted.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export const REGISTRY = JSON.parse(readFileSync(join(ROOT, "data", "projects.json"), "utf8"));
export const PROJECTS = REGISTRY.projects;

/* Bar-raise 2026-09-24, data-integrity-01: SLUGS and PUBLIC_COPY below are built with
 * Object.fromEntries, which keeps whichever entry sharing a key comes last and throws the
 * rest away with no error. A duplicate id or slug in data/projects.json would silently drop
 * a project out of the sitemap and the homepage stamping rather than fail the release, and
 * nobody would learn why the project's card stopped updating. Checked once, right after the
 * registry loads, so a duplicate is a thrown error every consumer hits at import time. */
export function assertUnique(field, projects) {
  const seen = new Set();
  for (const p of projects) {
    const value = p[field];
    if (value === undefined) continue;
    if (seen.has(value)) {
      throw new Error(`data/projects.json: duplicate ${field} "${value}" (every project needs a unique ${field})`);
    }
    seen.add(value);
  }
}
assertUnique("id", PROJECTS);
assertUnique("slug", PROJECTS);

/* Every project with a public page, slug to dashboard id, in slug order so the
 * shape matches the literal this replaced. */
export const SLUGS = Object.fromEntries(
  PROJECTS.filter((p) => p.slug).sort((a, b) => a.slug.localeCompare(b.slug)).map((p) => [p.slug, p.id]),
);

/* The homepage's machine-readable enumerations: the meta description, the two
 * social descriptions and the JSON-LD hasPart list. Keyed by the same slugs that
 * gate the cards, so a new project cannot ship a card and miss every description
 * of the site the way cattery and gnosis once did. */
export const PUBLIC_COPY = Object.fromEntries(
  PROJECTS.filter((p) => p.slug && p.ld).map((p) => [p.slug, {
    name: p.displayName.replace(/^Yes& /, ""),
    blurb: p.blurb ?? null,
    ...(p.pair ? { pair: p.pair } : {}),
    ...(p.retired ? { retired: p.retired } : {}),
    ld: p.ld,
  }]),
);

/* What the dashboard needs, which is every project including the ones with no
 * public page, in id order. */
export const DASHBOARD_ROWS = PROJECTS
  .slice()
  .sort((a, b) => a.id.localeCompare(b.id))
  .map((p) => ({
    id: p.id,
    tag: p.id,
    displayName: p.displayName,
    hue: p.hue,
    ...(p.usageOnly ? { usageOnly: true } : {}),
    ...(p.retired ? { retired: p.retired } : {}),
    ...(p.stalled ? { stalled: p.stalled } : {}),
  }));

/* What the status page needs: the projects that publish a status card, which is
 * every one that is not usage-only. `short` is the lowercased id, which is what
 * that page was already using it for. */
export const STATUS_ROWS = PROJECTS
  .filter((p) => !p.usageOnly)
  .slice()
  .sort((a, b) => a.id.localeCompare(b.id))
  .map((p) => ({
    id: p.id,
    displayName: p.displayName,
    short: p.id.toLowerCase(),
    ...(p.retired ? { retired: p.retired } : {}),
    ...(p.stalled ? { stalled: p.stalled } : {}),
    ...(p.publicRepo ? { publicRepo: true } : {}),
  }));

/* Whether a project is running, stalled or retired is written twice: here, and in the status
 * file its own release publishes. Chains retired on 2026-10-12 and its status card said so for
 * nearly ten weeks while the homepage still called it stalled and "paused rather than abandoned",
 * because nothing compared the two. Returns one line per project that disagrees; a project
 * with no status file has nothing to compare. `statusOf` takes an id and returns the parsed
 * file, or null. */
export function stateMismatches(projects, statusOf) {
  const say = (retired, stalled) => (retired ? `retired ${retired}` : stalled ? `stalled ${stalled}` : "running");
  const out = [];
  for (const p of projects) {
    const s = statusOf(p.id);
    if (!s) continue;
    const here = say(p.retired, p.stalled);
    const there = say(s.retired && s.retired.on, s.paused && s.paused.since);
    if (here !== there) out.push(`${p.id}: data/projects.json says ${here}, status/data/${p.id}.json says ${there}`);
  }
  return out;
}
