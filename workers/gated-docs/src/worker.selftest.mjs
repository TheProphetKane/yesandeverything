// worker.selftest.mjs: proves who the design document gate lets in, and as what.
// Run: node workers/gated-docs/src/worker.selftest.mjs
//
// It drives the real fetch handler with a stand-in store and made-up phrases, so the sign-in,
// the session cookie and the document read are exercised together. What it holds down:
//   no cookie, a forged signature, an expired cookie or a made-up role gets the sign-in form
//   a session for one document is not a session for the other, whatever its cookie is called
//   a viewer cannot become an editor by editing the cookie
//   the viewer and the editor phrase each open the document, stamped with their own access mode
//   a wrong phrase opens nothing, and a gate with no session secret lets nobody in
//   a document read that fails answers a page saying so, and never throws
//   the plain http address serves nothing and compares no phrase
//   the form ties its message to the field, and marks the field wrong only for a refused phrase

import worker from "./worker.js";
import { issueCookie } from "./auth.js";
import { ATTEMPT_MAX } from "./attempts.mjs";

const HORDES_BODY = "<!doctype html><html><head><title>H</title></head><body>HORDES-DOCUMENT</body></html>";
const RISING_BODY = "<!doctype html><html><head><title>R</title></head><body>RISING-DOCUMENT</body></html>";

function makeEnv() {
  const store = new Map([["hordes", HORDES_BODY], ["brackish-rising", RISING_BODY]]);
  return {
    SESSION_SECRET: "test-session-secret-not-the-real-one",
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
is((await get("/hordesx")).status, 404, "a path that only starts like a document is nothing");

console.log("the right phrase and a wrong one");
const viewer = await login("/hordes", "made-up hordes viewer");
is(viewer.status, 303, "the viewer phrase signs in");
is(viewer.location, "/hordes/", "and goes to the document");
is(/HttpOnly/.test(viewer.full) && /Secure/.test(viewer.full) && /SameSite=Strict/.test(viewer.full) && /Path=\/hordes(;|$)/.test(viewer.full), true,
   "with a cookie kept to that document, away from scripts and off plain http");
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
is((await get("/hordes/logout", viewer.cookie)).headers.get("set-cookie").includes("Max-Age=0"), true, "signing out clears the cookie");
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

console.log(failed ? `\n${failed} failure(s)` : "\nselftest passed");
process.exit(failed ? 1 : 0);
