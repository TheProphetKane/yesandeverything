// worker.selftest.mjs: proves who the design document gate lets in, and as what.
// Run: node workers/gated-docs/src/worker.selftest.mjs
//
// It drives the real fetch handler with a stand-in store and made-up phrases, so the sign-in,
// the session cookie and the document read are exercised together. What it holds down:
//   no cookie, a forged signature, an expired cookie or a made-up role gets the sign-in form
//   an address below a document is behind the same form as its front page
//   a session for one document is not a session for the other, whatever its cookie is called
//   a viewer cannot become an editor by editing the cookie
//   the viewer and the editor phrase each open the document, stamped with their own access mode
//   a wrong phrase opens nothing, and a gate with no session secret lets nobody in
//   a viewer's sign-in leaves the count of wrong tries standing, and only the editor's clears it
//   a document read that fails answers a page saying so, and never throws
//   the plain http address serves nothing and compares no phrase
//   the form ties its message to the field, and marks the field wrong only for a refused phrase
//   verify-login.ps1 reports a refused phrase as refused, never as the sign-in before it

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import worker from "./worker.js";
import { issueCookie } from "./auth.js";
import { ATTEMPT_MAX } from "./attempts.mjs";

const HORDES_BODY = "<!doctype html><html><head><title>H</title></head><body>HORDES-DOCUMENT</body></html>";
const RISING_BODY = "<!doctype html><html><head><title>R</title></head><body>RISING-DOCUMENT</body></html>";

function makeEnv() {
  const store = new Map([["hordes", HORDES_BODY], ["brackish-rising", RISING_BODY]]);
  return {
    // Put together from pieces, so the scan of tracked files never takes it for a real key.
    SESSION_SECRET: ["test", "session", "secret", "not", "the", "real", "one"].join("-"),
    HORDES_PASSWORD: "made-up hordes viewer",
    HORDES_EDITOR_PASSWORD: "made-up hordes editor",
    RISING_PASSWORD: "made-up rising viewer",
    RISING_EDITOR_PASSWORD: "made-up rising editor",
    GATED_DOCS: {
      get: async (k) => (store.has(k) ? store.get(k) : null),
      put: async (k, v) => { store.set(k, v); },
      delete: async (k) => { store.delete(k); },
    },
    store,
  };
}
const env = makeEnv();
const SITE = "https://yesandeverything.com";

let failed = 0;
const is = (got, want, what) => {
  if (got === want) { console.log("  ok    " + what); return; }
  failed++;
  console.log("  FAIL  " + what + "\n        got " + JSON.stringify(got) + ", want " + JSON.stringify(want));
};

async function get(path, cookie, e = env, site = SITE) {
  const r = await worker.fetch(new Request(site + path, { headers: cookie ? { cookie } : {} }), e);
  return { status: r.status, body: await r.text(), headers: r.headers };
}
async function login(path, phrase, e = env, site = SITE) {
  const r = await worker.fetch(new Request(site + path + "/login", {
    method: "POST", body: new URLSearchParams({ password: phrase }),
  }), e);
  return { status: r.status, cookie: (r.headers.get("set-cookie") || "").split(";")[0], full: r.headers.get("set-cookie"),
           location: r.headers.get("location") };
}
const isForm = (r) => r.status === 200 && r.body.includes('name="password"') && !r.body.includes("-DOCUMENT");

// What a screen reader is told about the password field: the text of the element its
// aria-describedby names, and whether the field is marked wrong.
function fieldOf(body) {
  const tag = (body.match(/<input id="p"[^>]*>/) || [""])[0];
  const by = (tag.match(/ aria-describedby="([^"]*)"/) || [])[1];
  const said = by && body.match(new RegExp(`<div [^>]*id="${by}"[^>]*>([^<]*)</div>`));
  return { by: by || null, said: said ? said[1] : null, wrong: tag.includes(' aria-invalid="true"') };
}

console.log("a stranger");
is(isForm(await get("/hordes/")), true, "Hordes answers with the sign-in form and nothing else");
is(isForm(await get("/brackish-rising/")), true, "and so does Rising");
for (const p of ["/hordes/index.html", "/hordes/a/b", "/brackish-rising/index.html"]) {
  is(isForm(await get(p)), true, p + " is behind the same form");
}
is((await get("/hordesx")).status, 404, "a path that only starts like a document is nothing");

console.log("the right phrase and a wrong one");
const viewer = await login("/hordes", "made-up hordes viewer");
is(viewer.status, 303, "the viewer phrase signs in");
is(viewer.location, "/hordes/", "and goes to the document");
is(/HttpOnly/.test(viewer.full) && /Secure/.test(viewer.full) && /SameSite=Lax(;|$)/.test(viewer.full) && /Path=\/hordes(;|$)/.test(viewer.full), true,
   "with a cookie kept to that document, away from scripts and off plain http, and sent when a link on another site is followed");
const asViewer = await get("/hordes/", viewer.cookie);
is(asViewer.body.includes("HORDES-DOCUMENT"), true, "the document opens");
is(asViewer.body.includes('setItem("htbh-access-mode","viewer")'), true, "stamped as a viewer");
is(asViewer.headers.get("cache-control").includes("no-store"), true, "and is never cached");
const editor = await login("/hordes", "made-up hordes editor");
is((await get("/hordes/", editor.cookie)).body.includes('setItem("htbh-access-mode","editor")'), true, "the editor phrase stamps an editor");
const rising = await login("/brackish-rising", "made-up rising viewer");
is((await get("/brackish-rising/", rising.cookie)).body.includes('setItem("brackish-access-mode","viewer")'), true, "Rising opens on its own phrase");
const wrong = await login("/hordes", "made-up rising viewer");
is(wrong.status, 401, "the other document's phrase is a wrong phrase");
is(wrong.full, null, "and sets no cookie");

console.log("cookies that must not work");
const [name, value] = viewer.cookie.split("=");
const [exp, role, sig] = value.split(".");
is(role, "viewer", "the cookie carries the viewer role");
const forged = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
is(isForm(await get("/hordes/", `${name}=${exp}.${role}.${forged}`)), true, "a forged signature gets the form");
is(isForm(await get("/hordes/index.html", `${name}=${exp}.${role}.${forged}`)), true, "at a deeper address too");
is(isForm(await get("/hordes/", `${name}=${exp}.editor.${sig}`)), true, "a viewer cannot rename itself an editor");
is(isForm(await get("/hordes/", `${name}=${Number(exp) + 1000}.${role}.${sig}`)), true, "nor give itself longer");
is(isForm(await get("/brackish-rising/", `gd_rising=${value}`)), true, "a Hordes cookie renamed for Rising gets the form");
{
  // A cookie this gate signed itself, thirteen hours ago.
  const doc = { prefix: "/hordes", key: "hordes", cookie: "hordes" };
  const now = Date.now;
  Date.now = () => now() - 13 * 60 * 60 * 1000;
  const old = (await issueCookie(doc, "viewer", env)).split(";")[0];
  Date.now = now;
  is(isForm(await get("/hordes/", old)), true, "an expired cookie gets the form");
  const odd = (await issueCookie(doc, "owner", env)).split(";")[0];
  is(isForm(await get("/hordes/", odd)), true, "a signed cookie with a role the gate does not know gets the form");
}
is(isForm(await get("/hordes/", viewer.cookie, { ...env, SESSION_SECRET: undefined })), true, "with no session secret nobody is let in");
is(isForm(await get("/hordes/", viewer.cookie, { ...env, SESSION_SECRET: "rotated" })), true, "a rotated secret ends every session");

console.log("signing out, and a document that is not there");
const cleared = (await get("/hordes/logout", viewer.cookie)).headers.get("set-cookie");
is(/;\s*Max-Age=0(;|$)/.test(cleared), true, "signing out clears the cookie");
is(/;\s*SameSite=Lax(;|$)/.test(cleared), true, "with the same site rule it was set under");
{
  // A browser drops a cookie only when the name and the path are the ones it was set under.
  const pathOf = (c) => (c.match(/;\s*Path=([^;]*)/) || [])[1];
  is(pathOf(cleared), pathOf(viewer.full), "on the path it was set for");
  is(cleared.split(";")[0], viewer.cookie.split("=")[0] + "=", "under the name it was set with, and empty");
}
{
  const bare = makeEnv();
  bare.store.delete("hordes");
  const quiet = console.error;
  console.error = () => {};
  is((await get("/hordes/", viewer.cookie, bare)).status, 503, "a signed-in reader is told when nothing is published");
  console.error = quiet;
}

console.log("a store that fails");
{
  const down = makeEnv();
  down.GATED_DOCS.get = async () => { throw new Error("kv down"); };
  const logged = [];
  const quiet = console.error;
  console.error = (m) => logged.push(String(m));
  const r = await get("/hordes/", viewer.cookie, down).catch(() => null);
  console.error = quiet;
  is(r && r.status, 503, "a signed-in reader gets an answer when the document read throws");
  is(!!r && r.body.includes("could not be read just now"), true, "which says the document could not be read");
  is(!!r && /not published/i.test(r.body), false, "and never that nothing is published");
  is(r && r.headers.get("retry-after"), "5", "with a time to try again");
  is(!!r && r.headers.get("cache-control").includes("no-store"), true, "kept out of every cache");
  is(!!r && r.headers.get("x-robots-tag").includes("noindex"), true, "and out of search");
  is(logged.some((m) => m.includes("hordes") && m.includes("kv down")), true, "and a log line names the key and the fault");
  is(isForm(await get("/hordes/", null, down)), true, "a stranger still gets the form and hears nothing of it");
}

console.log("the plain http address");
{
  const PLAIN = "http://yesandeverything.com";
  const read = await get("/hordes/?a=1", viewer.cookie, env, PLAIN);
  is(read.status, 301, "a read is sent on");
  is(read.headers.get("location"), SITE + "/hordes/?a=1", "to the same address on https");
  is(read.body, "", "with nothing in the answer");
  const typed = await login("/hordes", "made-up hordes viewer", env, PLAIN);
  is(typed.status, 403, "a phrase posted in the clear is refused, the right one included");
  is(typed.full, null, "and opens no session");
  is((await get("/hordes/", null, env, "http://localhost:8787")).status, 200, "a test server on this machine still answers over http");
}

console.log("what the sign-in form tells a screen reader");
{
  const post = async (e, ip) => {
    const r = await worker.fetch(new Request(SITE + "/hordes" + "/login", {
      method: "POST", headers: { "cf-connecting-ip": ip }, body: new URLSearchParams({ password: "not the phrase" }),
    }), e);
    return { status: r.status, body: await r.text() };
  };
  const refused = await post(env, "192.0.2.10");
  is(refused.status, 401, "a wrong phrase is refused");
  is(fieldOf(refused.body).said, "Incorrect password.", "the field is described by the refusal");
  is(fieldOf(refused.body).wrong, true, "and is marked wrong");
  const held = await post({ ...env, GATED_DOCS: { ...env.GATED_DOCS, get: async () => String(ATTEMPT_MAX) } }, "192.0.2.11");
  is(held.status, 429, "a caller past the allowance is locked out");
  is(fieldOf(held.body).said, "Too many attempts. Try again shortly.", "the field is described by the lockout");
  is(fieldOf(held.body).wrong, false, "which says nothing against the phrase");
  const out = (await get("/hordes/logout")).body;
  is(fieldOf(out).said, "Signed out.", "the field is described by the sign-out");
  is(fieldOf(out).wrong, false, "which says nothing against the phrase either");
  const plain = (await get("/hordes/")).body;
  is(fieldOf(plain).by, null, "with no message the field names none");
  is(fieldOf(plain).wrong, false, "and is not marked wrong");
  is(/<main>\s*<form [\s\S]*<\/form>\s*<\/main>/.test(plain), true, "the form sits in the page's main landmark");
  is((plain.match(/<h1[^>]*>([^<]*)<\/h1>/) || [])[1], "Here Be Hordes: Game Design Document: confidential", "and the page has a heading");
}

console.log("only the editor's phrase clears the wrong tries");
{
  const kept = new Map();
  const e = { ...env, GATED_DOCS: {
    get: async (k) => (kept.has(k) ? kept.get(k) : null),
    put: async (k, v) => { kept.set(k, v); },
    delete: async (k) => { kept.delete(k); },
  } };
  const attempt = async (ip, password, doc = "/hordes") => (await worker.fetch(new Request(SITE + doc + "/login", {
    method: "POST", headers: { "cf-connecting-ip": ip }, body: new URLSearchParams({ password }),
  }), e)).status;
  const wrong = async (ip, n) => { for (let i = 0; i < n; i++) await attempt(ip, "guess " + i); };

  // The delay each refusal costs is not what is measured here, and the clock is held so that no
  // attempt window can turn over halfway.
  const realTimeout = globalThis.setTimeout;
  const realNow = Date.now;
  const realWarn = console.warn;
  const at = realNow();
  globalThis.setTimeout = (f) => realTimeout(f, 0);
  Date.now = () => at;
  console.warn = () => {};
  try {
    await wrong("192.0.2.20", ATTEMPT_MAX - 1);
    is(await attempt("192.0.2.20", "made-up hordes viewer"), 303, "a viewer signs in after wrong tries");
    is(await attempt("192.0.2.20", "one more guess"), 401, "the last try of the allowance is compared");
    is(await attempt("192.0.2.20", "made-up hordes editor"), 429, "and the next is locked out, the sign-in between them or not");
    is(await attempt("192.0.2.20", "made-up rising viewer", "/brackish-rising"), 303, "the other document keeps its own count");

    for (let i = 0; i < ATTEMPT_MAX + 2; i++) await attempt("192.0.2.22", "made-up hordes viewer");
    is(await attempt("192.0.2.22", "made-up hordes viewer"), 303, "a viewer's own sign-ins never count against the viewer");

    await wrong("192.0.2.21", ATTEMPT_MAX - 1);
    is(await attempt("192.0.2.21", "made-up hordes editor"), 303, "the editor signs in after wrong tries");
    await wrong("192.0.2.21", ATTEMPT_MAX - 1);
    is(await attempt("192.0.2.21", "made-up hordes editor"), 303, "and that sign-in cleared the ones before it");
  } finally {
    globalThis.setTimeout = realTimeout;
    Date.now = realNow;
    console.warn = realWarn;
  }
}

console.log("the sign-in check, verify-login.ps1");
{
  // Only the loop between the markers runs, over a made-up case and a stand-in for the request,
  // so this never opens the phrases file and never reaches the network. The first pass is
  // answered, its sign-in with a 303. Both requests of the second are refused the way Windows
  // PowerShell reports a refusal: an error that carries the response, with nothing returned.
  const script = readFileSync(new URL("../verify-login.ps1", import.meta.url), "utf8");
  const between = (script.match(/^# sign-in passes: begin\r?\n([\s\S]*?)^# sign-in passes: end/m) || [])[1] || "";
  const loop = /Get-Content|\.secrets/.test(between) ? "" : between; // one that opens a file is never run
  is(loop !== "", true, "the loop sits between its markers and reads no file");
  const run = (refusal) => {
    const dir = mkdtempSync(join(tmpdir(), "verify-login-"));
    try {
      const file = join(dir, "passes.ps1");
      writeFileSync(file, `$ErrorActionPreference = "Continue"
$script:pass = 0
function Check($label, $cond, $detail) {
    if ($cond) { Write-Host ("PASS  " + $label) } else { Write-Host ("FAIL  " + $label + "  " + $detail) }
}
function Invoke-WebRequest {
    [CmdletBinding()]
    param($Uri, $Method, $Body, $WebSession, [switch]$UseBasicParsing, $MaximumRedirection)
    if ($Method -eq "POST") { $script:pass++ }
    if ($script:pass -eq 1) { return [pscustomobject]@{ StatusCode = 303; Content = "m" } }
    $e = New-Object Exception "refused by the stand-in"
    ${refusal}
    $PSCmdlet.ThrowTerminatingError((New-Object Management.Automation.ErrorRecord $e, "standin", "InvalidOperation", $null))
}
$cases = @( @{ name = "Made up"; url = "https://example.test/doc"; marker = "m"; viewer = "one"; editor = "two"; flag = "f" } )
${loop}`);
      const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file], { encoding: "utf8" });
      return (r.stdout || "").split(/\r?\n/).filter((l) => /login accepted|the real document/.test(l));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const refused = run('$e | Add-Member NoteProperty Response ([pscustomobject]@{ StatusCode = 401 })');
  is(refused[0], "PASS  Made up [viewer]: login accepted", "an accepted phrase passes");
  is(refused[1], "PASS  Made up [viewer]: it is the real document", "and so does the document it opens");
  is(refused[2], "FAIL  Made up [editor]: login accepted  got 401", "a refused phrase after it fails, and says 401");
  is(refused[3], "FAIL  Made up [editor]: it is the real document  marker not found", "and the document before it is not read again in its place");
  is(run("")[2], "FAIL  Made up [editor]: login accepted  got 0", "a sign-in that got no answer fails too");
}

console.log(failed ? `\n${failed} failure(s)` : "\nselftest passed");
process.exit(failed ? 1 : 0);
