// Self-test: the Budget pages say what the application does, and name Budget.
//
//   node scripts/budget-pages.selftest.mjs
//
// Each block holds a fault found on 2026-12-23 or 2026-12-24 shut. One of them reads the page of
// every stalled or retired project, since a finished milestone can be called current on any of them.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { PROJECTS } from "./registry.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (page) => readFileSync(join(root, page), "utf8");

let failed = 0;
const fail = (page, what) => { failed++; console.log("  FAIL  " + page + ": " + what); };

const PRIVACY = "projects/budget/privacy/index.html";
const SECURITY = "projects/budget/security/index.html";
const PRE_INSTALL = "projects/budget/pre-install/index.html";
const NOTICES = "projects/budget/security-notices/index.html";
const KEY = "projects/budget/security/pgp-key/index.html";
const DESIGN = "projects/budget/design.html";
const PRODUCT = "projects/budget/index.html";
const LAUNCHER = "budget/index.html";

// A phrase can wrap in the source, so every run of white space reads as one space.
const flat = (text) => text.replace(/\s+/g, " ");
const refuse = (page, phrases) => {
  const text = flat(read(page)).toLowerCase();
  for (const p of phrases) if (text.includes(p.toLowerCase())) fail(page, `the page says "${p}"`);
};

// The webhook relay: the application calls it once a bank is linked, and it keeps three records.
for (const page of [PRIVACY, SECURITY, PRE_INSTALL]) {
  if (!read(page).includes("webhooks.yesandeverything.com")) fail(page, "the webhook relay's address is not named");
  refuse(page, ["stores nothing", "no operator side"]);
}
for (const page of [PRIVACY, SECURITY]) {
  const text = read(page);
  for (const [record, term] of [["registration", /one year/], ["queue", /one hour/], ["network address", /20 minutes/]])
    if (!text.includes(record) || !term.test(text)) fail(page, `the relay's ${record} record and how long it lasts are not stated`);
}
refuse(SECURITY, ["block the release script", "only outbound network traffic"]);

// The paragraph that says the data stays on the machine names the relay too (Budget decision D-014).
for (const [page, claim] of [[PRODUCT, "Your data stays on your machine"], [LAUNCHER, "The database lives on your machine"]]) {
  const passage = (flat(read(page)).match(/<p\b.*?<\/p>/g) || []).find((p) => p.includes(claim));
  if (!passage) fail(page, `no paragraph says "${claim}", so the relay check looked at nothing`);
  else if (!passage.includes("webhooks.yesandeverything.com")) fail(page, "the local-only paragraph does not name the webhook relay");
}
refuse(PRODUCT, ["one outbound path"]);

// The Plaid host follows the configured environment, and Sandbox is the default.
for (const page of [PRIVACY, SECURITY, PRE_INSTALL]) {
  const text = read(page);
  if (!text.includes("production.plaid.com")) fail(page, "Plaid's production host is not named");
  if (!text.includes("sandbox.plaid.com")) fail(page, "Plaid's Sandbox host, the default, is not named");
}
const egress = (flat(read(PRE_INSTALL)).match(/<li>.*?<\/li>/g) || []).find((li) => li.includes("Network egress filtering"));
for (const host of ["sandbox.plaid.com", "production.plaid.com", "webhooks.yesandeverything.com"])
  if (!egress || !egress.includes(host)) fail(PRE_INSTALL, `the firewall line does not allow ${host}`);

// Categorization is rules alone: no language model fallback was built.
// Whole word, because "installment" holds the same three letters.
for (const page of [PRODUCT, DESIGN])
  if (/\bLLMs?\b|\blanguage model/i.test(flat(read(page)))) fail(page, "the page describes a language model fallback");

// The insight addresses are not counted by hand, and the optional app lock is a sign-in of its own.
refuse(DESIGN, ["Ten /api/insights", "no auth beyond the laptop"]);

// The decision log keeps growing, so the policy gives no range.
refuse(SECURITY, ["through D-011"]);

// The design documents are gated on the server, so the launcher's soft gate is not the same pattern.
refuse(LAUNCHER, ["GDD mirror"]);

// The relay and the optional database encryption both shipped in v0.13.0.
for (const page of [DESIGN, SECURITY]) refuse(page, ["future hardening step", "Plaid Phase 2"]);

// Faults found on 2026-12-27. What unlinking, the factory reset, and a takeover do to the records.
refuse(PRIVACY, ["permanently deletes the Plaid-imported records", "Transactions, Accounts, and Categories pages", "No copy of your data survives"]);
const need = (page, phrases) => {
  const text = flat(read(page));
  for (const p of phrases) if (!text.includes(p)) fail(page, `the page no longer says "${p}"`);
};
need(PRIVACY, ["are archived: hidden from every total, but still in the database"]);
for (const page of [PRIVACY, SECURITY]) need(page, ["data/yesandbudget.db.plaintext-bak", "pre-sqlcipher"]);
refuse(SECURITY, ["exactly which prior records", "Default 30 days"]);
need(SECURITY, ["without asking again", "three newest"]);

// Opening the bank connection screen loads Plaid's window before anything is linked.
refuse(PRODUCT, ["you never link a bank, nothing leaves"]);
refuse(PRIVACY, ["unless you link a bank", "Only when you connect a bank"]);
refuse(SECURITY, ["only when the consumer links a bank"]);
for (const page of [PRIVACY, SECURITY, PRE_INSTALL]) need(page, ["cdn.plaid.com"]);

// Losing the database key loses the data, and Plaid bills the person who linked the bank.
need(PRE_INSTALL, ["--finalize", "without the key nobody can open the database", "your own Plaid account"]);

// The outlier rule is a multiple of the median with a floor, not the median absolute deviation.
for (const page of [PRODUCT, DESIGN]) refuse(page, ["MAD outlier"]);

// The launcher's one field has a name, and its two status lines are read aloud when they change.
const tagOf = (html, id) => (flat(html).match(/<[a-z][^>]*>/gi) || []).find((t) => t.includes(` id="${id}"`)) || "";
const launcher = read(LAUNCHER);
if (!/ aria-label="[^"]+"/.test(tagOf(launcher, "pw")) && !/<label\b[^>]* for="pw"/.test(launcher))
  fail(LAUNCHER, "the passphrase field has no label");
for (const id of ["gate-err", "api-status"])
  if (!/ aria-live="polite"/.test(tagOf(launcher, id))) fail(LAUNCHER, `#${id} is not a live region`);

// A browser can refuse this page the way to the local program, or hold the request while it asks.
// The page's own script runs here against a stand-in document, and the test answers its requests.
const settle = () => new Promise((done) => setImmediate(done));
const openLauncher = () => {
  const els = {}, requests = [], timers = [], opened = [];
  for (const [, id] of launcher.matchAll(/ id="([^"]+)"/g)) {
    const classes = new Set((/ class="([^"]*)"/.exec(tagOf(launcher, id)) || ["", ""])[1].split(" "));
    const on = {};
    els[id] = {
      textContent: "", value: "", classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) },
      hidden: () => classes.has("hidden"), addEventListener: (name, fn) => { on[name] = fn; }, click: () => on.click && on.click(),
    };
  }
  runInNewContext(launcher.slice(launcher.lastIndexOf("<script>") + 8, launcher.lastIndexOf("</script>")), {
    document: { getElementById: (id) => els[id] || null }, window: { open: (url) => opened.push(url) },
    sessionStorage: { getItem: () => "1", setItem() {} }, AbortController, TextEncoder,
    setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout() {},
    fetch: (url, { signal }) => new Promise((answer, refused) => {
      signal.addEventListener("abort", () => refused(new Error("aborted")));
      requests.push({ url, answer, refused });
    }),
  });
  return { els, requests, timers, opened };
};
const downPanel = (flat(launcher).match(/<div id="api-down".*?<\/div>/) || [""])[0];
if (!downPanel.includes("the browser may have blocked this page from reaching your computer"))
  fail(LAUNCHER, "the unreachable panel does not say the browser may have blocked the page");
if (!downPanel.includes("works only if the app is already running"))
  fail(LAUNCHER, "the unreachable panel does not say when its launch button works");
if (!downPanel.includes(' id="launch-anyway"')) fail(LAUNCHER, "the unreachable panel has no launch button");
else {
  const { els, requests, timers, opened } = openLauncher();
  if (!/may ask for permission/.test(els["api-status-text"].textContent))
    fail(LAUNCHER, "the page does not say, while it waits, that the browser may ask for permission");
  if (timers[0].ms < 15000) fail(LAUNCHER, `the check gives up after ${timers[0].ms} milliseconds, too soon to answer a permission prompt`);
  requests[0].refused(new TypeError("Failed to fetch"));
  await settle();
  if (els["api-down"].hidden() || !els["api-up"].hidden()) fail(LAUNCHER, "a refused request does not show the unreachable panel");
  els["launch-anyway"].click();
  if (opened.join() !== "http://localhost:5173") fail(LAUNCHER, "the unreachable panel's launch button does not open the app");

  // A second check replaces one still waiting, and the first one's end must not cover its answer.
  const again = openLauncher();
  again.els.recheck.click();
  again.requests[1].answer({ ok: true, json: async () => ({ version: "1.2.3" }) });
  await settle();
  again.timers[0].fn();
  again.requests[0].refused(new Error("aborted"));
  await settle();
  if (again.els["api-up"].hidden() || !again.els["api-down"].hidden() || again.els["api-status-text"].textContent !== "api up v1.2.3")
    fail(LAUNCHER, "an older check that ends late covers the answer of the newer one");
}

// The decision log is private, so a code from it means nothing to a reader of these two pages.
for (const page of [SECURITY, LAUNCHER]) {
  const code = /\bD-\d{3}\b|\bADR\b/.exec(read(page));
  if (code) fail(page, `the page prints the internal code "${code[0]}"`);
}

// The code goes directly to the people who run a copy, and no publication is planned.
refuse(PRODUCT, ["not yet published"]);

// No page sends a reporter to a key that is not there.
if (!read(KEY).includes("BEGIN PGP PUBLIC KEY BLOCK"))
  for (const page of [KEY, NOTICES]) {
    refuse(page, ["key below", "fingerprint and key block at"]);
    if (!/No PGP key is published yet/.test(read(page))) fail(page, "the page does not say that no key is published yet");
  }

// Every page under projects/budget/ names Budget in its title and both preview titles.
const budgetPages = readdirSync(join(root, "projects/budget"), { recursive: true })
  .map((p) => "projects/budget/" + String(p).replace(/\\/g, "/")).filter((p) => p.endsWith(".html"));
if (budgetPages.length < 7) fail("projects/budget", `only ${budgetPages.length} pages found, so the list is wrong`);
for (const page of budgetPages) {
  const html = read(page);
  // The pages are the published version, and their changes are not logged in the private repository.
  refuse(page, ["Mirrored from the source repository", "CHANGELOG of that repo"]);
  for (const [name, re] of [
    ["title", /<title>([^<]*)<\/title>/],
    ["og:title", /<meta property="og:title" content="([^"]*)"/],
    ["twitter:title", /<meta name="twitter:title" content="([^"]*)"/],
  ]) {
    const m = re.exec(html);
    if (!m || !m[1].includes("Budget")) fail(page, `the ${name} does not name Budget`);
  }
}
for (const re of [/<meta name="description" content="([^"]*)"/, /<meta property="og:description" content="([^"]*)"/, /<meta name="twitter:description" content="([^"]*)"/]) {
  const m = re.exec(read(KEY));
  if (!m || !m[1].includes("Budget")) fail(KEY, "a description does not name Budget");
}

// A stopped project whose milestone is finished has no current milestone.
const FINISHED = ["done", "complete", "completed", "shipped", "retired"];
let stopped = 0;
for (const p of PROJECTS.filter((x) => x.slug && (x.stalled || x.retired))) {
  const status = `status/data/${p.id}.json`;
  if (!existsSync(join(root, status))) continue;
  stopped++;
  const { milestone } = JSON.parse(read(status));
  if (!FINISHED.includes(String((milestone && milestone.status) || "").toLowerCase())) continue;
  for (const file of ["index.html", "design.html"]) {
    const page = `projects/${p.slug}/${file}`;
    if (existsSync(join(root, page)) && /the current milestone is/i.test(read(page)))
      fail(page, "the page calls a finished milestone current, and the project has stopped");
  }
}
if (!stopped) fail("data/projects.json", "no stalled or retired project was read, so the milestone check looked at nothing");

// The milestone list and the shipped pill agree, and the stamper can still find both spans.
const budget = read("projects/budget/index.html");
const done = [...budget.matchAll(/<li class="done">M(\d+)\b/g)].map((m) => Number(m[1]));
if (!done.length) fail("projects/budget/index.html", "the milestone list was not found");
else if (!budget.includes(`<span class="pill">M0-M${Math.max(...done)} shipped</span>`))
  fail("projects/budget/index.html", `the shipped pill does not reach M${Math.max(...done)}, which the list marks done`);
for (const key of ["milestone", "milestone-status"])
  if (!budget.includes(`<!--live:${key}:Budget-->`)) fail("projects/budget/index.html", `the live ${key} marker is gone`);

console.log(failed ? `${failed} fault(s) in the Budget pages` : `  ok    ${budgetPages.length} Budget pages and ${stopped} stopped projects read, no fault`);
process.exit(failed ? 1 : 0);
