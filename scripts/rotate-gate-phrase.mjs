#!/usr/bin/env node
// Rotate the shared gate phrase across every gated page, and stop storing it in cleartext.
//
// Bar-raise yae-shared-gate-password-reused-11-files. The same literal phrase gated twelve
// pages (eleven when the finding was written), sitting in plain view in each one's source,
// so reading it once from any page unlocked all twelve. Anyone who opened view-source on
// the most public of them had the private ones.
//
// Two things were wrong and only one of them is a decision.
//
// The cleartext is not a decision: a phrase compared as a literal can be read straight out
// of the page, which makes the gate worth nothing against anyone who looks. Comparing a
// SHA-256 hash instead costs nothing, changes nothing for the person typing the phrase,
// and removes the read-it-from-source path entirely. It is also what dashboard/index.html
// already does, so this makes the twelve pages consistent with the one that got it right.
//
// The reuse IS a decision: whether the design pages, the two game documents and the skill
// review should share one phrase or split by tier is Kane's call, and it needs him because
// he is the one who has to remember the result. Recorded as an open brief rather than
// guessed at here.
//
// What this script does is make either answer cheap. It rewrites every gated page to
// compare a hash, and it can rotate them all in one command. Without it, rotation means
// hand-editing twelve files and getting all twelve right.
//
// The gate remains client-side friction and nothing more: it is a hashed phrase compared
// in the browser, not a permission check. The two game design documents, /hordes/ and
// /brackish-rising/, moved off this pattern on 2026-08-25 - the gated-docs Worker now
// serves them from key-value storage only after a signed session cookie validates, so
// their content never reaches the page unauthenticated. The per-project design.html pages
// this script rewrites are what is left on the client-side pattern. This raises the floor
// on those; it does not turn the gate into access control, and no one should start
// treating it as one.
//
// Usage:
//   node scripts/rotate-gate-phrase.mjs --check           report what each page uses, and fail on
//                                                         a gate's phrase in clear text on any page,
//                                                         or when it finds no page to read
//   node scripts/rotate-gate-phrase.mjs --harden          hash the phrase already in use
//   node scripts/rotate-gate-phrase.mjs --set "<phrase>"  rotate every page to a new one
//
// --set never prints the phrase back, and the phrase never lands in a file.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { writeFileAtomic } from "./atomic-write.mjs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const args = process.argv.slice(2);
const mode = args.includes("--set") ? "set" : args.includes("--harden") ? "harden" : "check";
const newPhrase = mode === "set" ? args[args.indexOf("--set") + 1] : null;

if (mode === "set" && !newPhrase) {
  console.error("--set needs a phrase after it.");
  process.exit(2);
}

const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");

/** Every .html under the repo, skipping the places that are not ours to rewrite. */
function htmlFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git" || name.startsWith("_archive")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) htmlFiles(full, out);
    else if (name.endsWith(".html")) out.push(full);
  }
  return out;
}

// The cleartext form these pages ship today.
const LITERAL = /v\s*===\s*'([^']+)'/;
// The hashed form this script writes. Recognised so a second run is a no-op.
const HASHED = /GATE_SHA\s*=\s*"([a-f0-9]{64})"/;

/** The site's own pages: tracked, or new and not ignored. Local reports are ignored files,
 *  and outside a git folder every page counts. */
function sitePages() {
  const r = spawnSync("git", ["-C", ROOT, "ls-files", "-z", "-co", "--exclude-standard", "--", "*.html"], { encoding: "utf8" });
  if (r.status !== 0) return htmlFiles(ROOT);
  return r.stdout.split("\0").filter(Boolean).map((rel) => join(ROOT, rel)).filter((file) => existsSync(file));
}

/** How many site pages were read, and those that hold, between quotes, text whose digest is one a
 *  page here compares against. The Budget launcher kept the design pages' phrase in an array and
 *  has no gateForm, so the test for a gate below never read it. Text between any two quotes of one
 *  kind is tried, because an apostrophe in the prose shifts which quote opens and which one closes. */
function phraseInClear() {
  const sources = sitePages().map((file) => ({ rel: relative(ROOT, file), src: readFileSync(file, "utf8") }));
  const digests = new Set(sources.flatMap(({ src }) => [...src.matchAll(/["'`]([a-f0-9]{64})["'`]/g)].map((m) => m[1])));
  const holds = (src) => ["'", '"', "`"].some((q) =>
    src.split(q).slice(1, -1).some((text) => text && text.length <= 200 && digests.has(sha256(text))));
  return { read: sources.length, inClear: sources.filter(({ src }) => holds(src)).map(({ rel }) => rel) };
}

const pages = [];
for (const file of htmlFiles(ROOT)) {
  const src = readFileSync(file, "utf8");
  // Only a page with the gate form is a gate. The beer board compares v === 'up' for a vote,
  // and without this test --harden and --set rewrote that line and broke its script.
  if (!src.includes("gateForm")) continue;
  const lit = src.match(LITERAL);
  const hashed = src.match(HASHED);
  if (!lit && !hashed) continue;
  pages.push({ file, rel: relative(ROOT, file), src, literal: lit?.[1] ?? null, hash: hashed?.[1] ?? null });
}

if (mode === "check") {
  const byPhrase = new Map();
  for (const p of pages) {
    const key = p.literal ? `cleartext:${sha256(p.literal).slice(0, 12)}` : `hashed:${p.hash.slice(0, 12)}`;
    byPhrase.set(key, (byPhrase.get(key) ?? []).concat(p.rel));
  }
  for (const [key, files] of byPhrase) {
    // The phrase itself is never printed, only a fingerprint of it: this output is a
    // report about a secret and must not become a place the secret is written down.
    console.log(`\n${key}  (${files.length} page${files.length === 1 ? "" : "s"})`);
    for (const f of files) console.log(`    ${f}`);
  }
  const cleartext = pages.filter((p) => p.literal);
  console.log(
    `\n${pages.length} gated page${pages.length === 1 ? "" : "s"}, ${cleartext.length} still comparing a cleartext literal.`,
  );
  if (cleartext.length) {
    console.log("Run with --harden to hash the phrase already in use, changing nothing for the person typing it.");
  }
  const { read, inClear } = phraseInClear();
  console.log(`${read} site page${read === 1 ? "" : "s"} read for a gate's phrase in clear text.`);
  if (!read) console.log("That is a fault in the list of pages, so nothing was checked.");
  if (inClear.length) {
    console.log(`\n${inClear.length} page${inClear.length === 1 ? " holds" : "s hold"} a gate's phrase in clear text:`);
    for (const f of inClear) console.log(`    ${f}`);
    console.log("--harden does not reach these. Replace the phrase by hand with its digest.");
  }
  process.exit(cleartext.length || inClear.length || !read ? 1 : 0);
}

let changed = 0;
for (const p of pages) {
  const target = mode === "set" ? sha256(newPhrase) : p.literal ? sha256(p.literal) : p.hash;
  if (!target) continue;

  let out = p.src;
  if (p.hash) {
    if (p.hash === target) continue;
    out = out.replace(HASHED, `GATE_SHA = "${target}"`);
  } else {
    // Swap the literal comparison for a hash comparison, and inject the hash plus the
    // digest helper next to it. Async, because the platform digest API is.
    out = out.replace(
      LITERAL,
      `await sha256hex(v)===GATE_SHA`,
    );
    out = out.replace(
      /(document\.getElementById\('gateForm'\)\.addEventListener\('submit',\s*)function\s*\(e\)\s*\{/,
      `var GATE_SHA = "${target}";\n  async function sha256hex(s){\n` +
        `    // Comparing a hash rather than the phrase itself: a literal in the page source\n` +
        `    // is readable by anyone who opens view-source, which made the gate worth nothing.\n` +
        `    var b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));\n` +
        `    return Array.from(new Uint8Array(b)).map(function(x){return x.toString(16).padStart(2,'0')}).join('');\n` +
        `  }\n  $1async function(e){`,
    );
  }

  if (out !== p.src) {
    // reliability-03: this was a plain write on a mount that truncates a large
    // write mid-flight, and the file it truncates is the gate page itself. The
    // shared writer renames a temp file over the target and reads it back, so a
    // short write throws naming the path rather than shipping a broken gate.
    writeFileAtomic(p.file, out);
    console.log(`  rewrote ${p.rel}`);
    changed++;
  }
}

console.log(`\n${changed} page${changed === 1 ? "" : "s"} updated.`);
if (mode === "set") {
  console.log("The new phrase is not printed here and is not written to any file. Anyone who");
  console.log("needs it has to be told it.");
}
