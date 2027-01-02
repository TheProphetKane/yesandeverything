// worker.selftest.mjs -- proves which page each kind of reader is served, the print edition
// first among them, because a route added is a route proved. Run: node src/worker.selftest.mjs
//
// It drives the real fetch handler with a stand-in store, so the session check, the reader's
// span and the page key are exercised together, the way a request meets them. What it holds
// down:
//   a stranger asking for the print page gets the password form and no page
//   the author and an all-true reader get the full print page
//   a bounded reader gets the print page written for their span and never the full one
//   a span with no print page published refuses rather than falling back to the full one
//   the share link reader is bounded the same way
//   the chapter bound still holds beside the new route
//   the author and the readers never share a cookie, the link never writes over the author,
//     the author wins whenever both are present, his notes stay his, and a chapter past a
//     bounded span is the plain password form, the same for a chapter written or not
//   the author-only paths reach the author's session and no other: a reader's chapter page is the
//     stored page byte for byte, and those paths answer a reader exactly as a path that was never
//     there
//   a page nothing has been published for shows its store key to the author and to no reader
//   a link reader who comes back after the session has run out keeps the slug they had
//   the first write of a day to the author's notes or answers keeps a copy of what was there
//   signing out clears each cookie on the path it was set for
//   the comments in this folder state what a rule is and no private fact behind it
//   a page, script or marks read that fails answers 503 and never throws or reads as empty
//   a write that fails answers 503 the same way, and changes nothing in the store
//   a full store of ordinary notes fits in one post, and a note refused is named in the answer
//   a note's id, kind, stamps, and place hold the shape the page writes, on either session, so
//     none of them can write a line of its own into the author's ledger or stop his sort
//   a reader's note keeps the page's fields alone, a post that changes nothing is not written,
//     and a flood of a reader's posts is slowed, by count and by size, while the author's
//     still land
//   the form ties its message to the field, and marks the field wrong only for a refused phrase

import { readdirSync, readFileSync } from "node:fs";
import worker from "./worker.js";
import { issueCookie } from "./auth.js";
import { ATTEMPT_MAX } from "./attempts.mjs";

const store = new Map(Object.entries({
  "cg:index": "INDEX-FULL",
  "cg:index-r30": "INDEX-R30",
  "cg:print": "PRINT-FULL",
  "cg:print-r30": "PRINT-R30",
  "cg:ch-1": "CH-1",
  "cg:ch-30": "CH-30",
  "cg:ch-31": "CH-31",
  "cg:ch-92": "CH-92",
  "cg:two:index": "TWO-INDEX",
  "cg:two:ch-1": "TWO-CH-1",
  "cg:two:print": "TWO-PRINT",
  // The address table the publish step writes. Stand-in slugs: the real titles stay out of this
  // repository, which is public.
  "cg:books": JSON.stringify({ home: "book-a", books: [
    { slug: "book-a", keys: "cg:" }, { slug: "book-b", keys: "cg:two:" }] }),
}));

const TOKEN = "TvQ2m8Lx4Kd9Rb7Nw3Yc6Hf1";
const env = {
  // Put together from pieces, so the scan of tracked files never takes it for a real key.
  SESSION_SECRET: ["test", "session", "secret", "not", "the", "real", "one"].join("-"),
  COILED_PASSWORD: "the-author-phrase",
  REVIEWERS: JSON.stringify({
    "nell": "nell-reader-phrase",
    "ari-b": { "phrase": "ari-reader-phrase", "through": 45 },
    "whole": { "phrase": "whole-book-phrase", "all": true },
    "donut": { "phrase": "donut-reader-phrase", "through": 12 },
    "thirty": { "phrase": "thirty-reader-phrase", "through": 30 },
  }),
  SHARE: JSON.stringify({ token: TOKEN, through: 30 }),
  GATED_DOCS: {
    get: async (k) => (store.has(k) ? store.get(k) : null),
    put: async (k, v) => { store.set(k, v); },
  },
};

const BASE = "https://yesandeverything.com/coiledguardian";

let failed = 0;
const is = (got, want, what) => {
  if (got === want) { console.log("  ok    " + what); return; }
  failed++;
  console.log("  FAIL  " + what + "\n        got " + JSON.stringify(got) +
              ", want " + JSON.stringify(want));
};

const cookieOf = (r) => (r.headers.get("set-cookie") || "").split(";")[0];

async function signIn(phrase) {
  const r = await worker.fetch(new Request(BASE + "/login", {
    method: "POST", body: new URLSearchParams({ password: phrase }),
  }), env);
  return cookieOf(r);
}

const raw = (path, cookie, init = {}) => worker.fetch(new Request(BASE + path, {
  ...init, headers: { ...(cookie ? { cookie } : {}), ...(init.headers || {}) },
}), env);

async function get(path, cookie, method = "GET") {
  const r = await worker.fetch(new Request(BASE + path, {
    method, headers: cookie ? { cookie } : {},
  }), env);
  return { status: r.status, body: await r.text(), location: r.headers.get("location"),
           cache: r.headers.get("cache-control") };
}

// The 503 page logs the missing key to the console on purpose; keep it out of the report.
console.error = () => {};

// What a screen reader is told about the password field: the text of the element its
// aria-describedby names, and whether the field is marked wrong.
function fieldOf(body) {
  const tag = (body.match(/<input id="p"[^>]*>/) || [""])[0];
  const by = (tag.match(/ aria-describedby="([^"]*)"/) || [])[1];
  const said = by && body.match(new RegExp(`<div [^>]*id="${by}"[^>]*>([^<]*)</div>`));
  return { by: by || null, said: said ? said[1] : null, wrong: tag.includes(' aria-invalid="true"') };
}

console.log("a stranger");
const bare = await get("/book-a/print");
is(bare.status, 200, "the print page answers a stranger with the password form");
is(bare.body.includes("Access password"), true, "and that form is all it sends");
is(bare.body.includes("PRINT"), false, "no print page reaches a stranger");

console.log("the author");
const author = await signIn("the-author-phrase");
is((await get("/book-a/print", author)).body, "PRINT-FULL", "the author gets the whole book to print");
is((await get("/book-a/print/", author)).body, "PRINT-FULL", "a trailing slash is the same page");
is((await get("/book-a/", author)).body, "INDEX-FULL", "the author's contents page is unchanged");
is((await get("/book-a/ch-92", author)).body, "CH-92", "and every chapter still serves");
is((await get("/book-a/printx", author)).status, 404, "a path that only starts like the print page is nothing");
is((await get("/book-a/print/2", author)).status, 404, "nor is anything under it");
is((await get("/book-a/print", author, "POST")).status, 405, "the print page is read, never written");

console.log("a bounded reader");
const nell = await signIn("nell-reader-phrase");
const nellPrint = await get("/book-a/print", nell);
is(nellPrint.body, "PRINT-R30", "a reader bounded to thirty gets the thirty-chapter print page");
is(nellPrint.body.includes("FULL"), false, "and never the full one");
is((await get("/book-a/", nell)).body, "INDEX-R30", "their contents page is their span's, exactly as published");
is((await get("/book-a/ch-30", nell)).body, "CH-30", "chapter thirty serves");
is((await get("/book-a/ch-31", nell)).body.includes("CH-31"), false, "chapter thirty-one does not");

console.log("a span with no print page published");
const ari = await signIn("ari-reader-phrase");
const ariPrint = await get("/book-a/print", ari);
is(ariPrint.status, 503, "a reader whose span has no print page gets the not-published page");
is(ariPrint.body.includes("PRINT-FULL"), false, "with no fallback to the full book");
{
  // The missing key ends in the reader's span, and nothing else tells a reader that one exists.
  const says = (r) => r.status + "|" + r.body.includes("This page is not ready yet. Try again later.")
    + "|" + /cg:|45/.test(r.body);
  is(says(ariPrint), "503|true|false", "and it names neither the store key nor the reader's span");
  is(says(await get("/book-a/", ari)), "503|true|false", "the contents page says the same");
  is(says(await get("/book-a/ch-29", ari)), "503|true|false", "and so does a chapter inside the span");
  const author = await signIn("the-author-phrase");
  const his = await get("/book-a/ch-77", author);
  is(his.status + "|" + his.body.includes("<code>cg:ch-77</code>"), "503|true", "the author is still shown the key");
  const table = store.get("cg:books");
  store.delete("cg:books");
  is(says(await get("/print", ari)), "503|true|false", "with no address table a reader is told no more");
  is((await get("/ch-77", author)).body.includes("<code>cg:ch-77</code>"), true, "and the author no less");
  store.set("cg:books", table);
}

console.log("the whole-book invitation");
const whole = await signIn("whole-book-phrase");
is((await get("/book-a/print", whole)).body, "PRINT-FULL", "all true prints the whole book");

console.log("the share link");
const open = await worker.fetch(new Request(BASE + "/r/" + TOKEN), env);
is(open.status, 303, "the link signs its reader in");
const link = cookieOf(open);
is((await get("/book-a/print", link)).body, "PRINT-R30", "a link reader gets the link's span to print");
const past = await get("/book-a/ch-31", link);
is(past.body.includes("CH-31"), false, "and the chapter bound holds for them too");
is(past.body.includes("Access password"), true, "next on chapter thirty lands on the password form");
is(past.body, (await get("/book-a/ch-31")).body, "the very form a stranger gets, with nothing added");
is(past.body, (await get("/book-a/ch-999", link)).body,
   "and the same answer as a chapter that was never written, so nothing past the span can be counted");
is(/30|past|more chapters|further/i.test(past.body), false, "it says nothing about any span or what lies past it");
is((await get("/book-a/ch-92", link)).body.includes("CH-92"), false, "a later chapter stays shut to the link");
is((await get("/book-a/print", link)).body.includes("FULL"), false, "the link never gets the full print page");

// Opening the share link once replaced the author's session with the link's, and bounded him.
// Everything below holds that shut for good: the author and the readers never share a cookie, and
// the author wins whenever both are present.
console.log("the author and the readers never share a cookie");
const setCookies = (r) => (r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get("set-cookie")])
  .filter(Boolean);
const nameOf = (c) => c.split("=")[0];
is(nameOf(cookieOf(open)), "cg_coiled_r", "the share link writes the reader cookie");
is(nameOf(author), "cg_coiled", "the author's password writes the author cookie");
is(nameOf(nell), "cg_coiled_r", "a reviewer's phrase writes the reader cookie, never the author's");
const authorIssue = await worker.fetch(new Request(BASE + "/login", {
  method: "POST", body: new URLSearchParams({ password: "the-author-phrase" }),
}), env);
is(/Max-Age=2592000/.test(authorIssue.headers.get("set-cookie") || ""), true,
   "the author's session lasts thirty days, so it does not lapse under a reader session");

console.log("the author opening his own link stays the author");
const reopen = await worker.fetch(new Request(BASE + "/r/" + TOKEN, { headers: { cookie: author } }), env);
is(reopen.status, 303, "the link still redirects him to the contents page");
is(setCookies(reopen).length, 0, "and sets no cookie at all over his session");
const both = author + "; " + link;
is((await get("/book-a/ch-31", both)).body, "CH-31", "with both cookies he reads chapter thirty-one");
is((await get("/book-a/ch-92", both)).body, "CH-92", "and a later one");
is((await get("/book-a/", both)).body, "INDEX-FULL", "and his own contents page, not the link's");
is((await get("/book-a/print", both)).body, "PRINT-FULL", "and the whole book to print");
is((await get("/book-a/ch-92", link + "; " + author)).body, "CH-92", "whichever order the browser sends them in");

console.log("a named reader opening the link keeps the session they signed in with");
{
  const openLink = async (cookie) => setCookies(await worker.fetch(
    new Request(BASE + "/r/" + TOKEN, { headers: { cookie } }), env));
  is((await openLink(ari)).length, 0, "a reader invited past the link's span is sent no cookie");
  is((await get("/book-a/ch-31", ari)).body, "CH-31", "and still reads past the link's span");
  is((await openLink(whole)).length, 0, "nor is the whole-book reader");
  is((await openLink(await signIn("thirty-reader-phrase"))).length, 0, "nor one invited exactly as far as the link");
  const short = await openLink(await signIn("donut-reader-phrase"));
  is(/^cg_coiled_r=[0-9]+\.r:link-[a-z0-9]{10}\./.test(short[0] || ""), true,
     "a reader invited to fewer chapters than the link gets the link's session");
}

console.log("his notes stay his, a reader's stay theirs");
store.set("cg:notes", JSON.stringify({ v: 1, notes: [{ id: "k1", text: "the author's note" }] }));
store.set("cg:review:link", JSON.stringify({ v: 1, notes: [{ id: "r1", text: "a reader's note" }] }));
is((await get("/api/notes", both)).body.includes("the author's note"), true,
   "with both cookies the notes store is the author's");
is((await get("/api/notes", both)).body.includes("a reader's note"), false,
   "and no reader's note reaches him through it");
is((await get("/api/notes", link)).body.includes("the author's note"), false,
   "a link reader never reads the author's notes");
await worker.fetch(new Request(BASE + "/api/notes", {
  method: "POST", headers: { cookie: both }, body: JSON.stringify([{ id: "k2", text: "written with both" }]),
}), env);
is(store.get("cg:notes").includes("written with both"), true, "a note he writes lands in his own store");
is(store.get("cg:review:link").includes("written with both"), false, "and never in the link's");

// A tab that has taken the store's later stamp and kept its own old chapter number ties with the
// store's copy, and the incoming copy once won a tie, which put a moved note back.
console.log("a moved note stays moved");
const postNotes = (notes) => worker.fetch(new Request(BASE + "/api/notes", {
  method: "POST", headers: { cookie: author }, body: JSON.stringify(notes),
}), env);
const noteNow = (id) => JSON.parse(store.get("cg:notes")).notes.find((n) => n.id === id);
const heldNotes = JSON.parse(store.get("cg:notes"));
store.set("cg:notes", JSON.stringify({ v: heldNotes.v, notes: heldNotes.notes.concat([
  { id: "m1", ch: 94, para: 14, off: 3, anchor: "stater", text: "a note that was moved",
    at: "2026-10-01T00:00:00Z", ed: "2026-10-07T17:00:00Z" },
  { id: "m2", ch: 92, para: 5, anchor: "the bar", text: "a note with no stamp", at: "2026-10-02T00:00:00Z" },
]) }));
await postNotes([
  { id: "m1", ch: 89, para: 12, off: 9, anchor: "stater", text: "a note that was moved",
    at: "2026-10-01T00:00:00Z", ed: "2026-10-07T17:00:00Z" },
  { id: "m2", ch: 88, para: 7, anchor: "the bar", text: "a note with no stamp", at: "2026-10-02T00:00:00Z" },
]);
is(noteNow("m1").ch, 94, "when the stamps tie, the store keeps the chapter it holds");
is(noteNow("m1").para + ":" + noteNow("m1").off, "14:3", "and the paragraph and the offset with it");
is(noteNow("m2").ch, 92, "with no stamp on either copy, the store keeps its own as well");
await postNotes([{ id: "m1", ch: 95, para: 2, anchor: "stater", text: "moved again",
                   at: "2026-10-01T00:00:00Z", ed: "2026-10-08T09:00:00Z" }]);
is(noteNow("m1").text + "|" + noteNow("m1").ch + "|" + noteNow("m1").para, "moved again|95|2",
   "a later stamp still wins, and brings its chapter and paragraph with its words");
is("off" in noteNow("m1"), false, "an offset the later copy does not carry is not left over from the old place");
await postNotes([{ id: "m1", ch: 89, para: 12, off: 9, anchor: "stater", text: "the old words",
                   at: "2026-10-01T00:00:00Z", ed: "2026-10-06T08:00:00Z" }]);
is(noteNow("m1").text + "|" + noteNow("m1").ch, "moved again|95", "an earlier stamp changes nothing");
await postNotes([{ id: "m1", ch: 89, del: 1, at: "2026-10-01T00:00:00Z" }]);
is(noteNow("m1").del + "|" + noteNow("m1").ch + "|" + noteNow("m1").text, "1|95|moved again",
   "a delete from a stale tab still wins, and the note keeps its place and its words");

console.log("sessions written before the split");
const legacyLink = link.replace(/^cg_coiled_r=/, "cg_coiled=");
is((await get("/book-a/ch-30", legacyLink)).body, "CH-30", "a link session from before the split still reads its span");
is((await get("/book-a/ch-31", legacyLink)).body.includes("CH-31"), false, "and is still bounded");
is((await get("/book-a/ch-31", legacyLink + "; " + author)).body, "CH-31",
   "if an old link cookie and the author cookie ever arrive together, the author still wins");
const signBack = await worker.fetch(new Request(BASE + "/login", {
  method: "POST", headers: { cookie: legacyLink }, body: new URLSearchParams({ password: "the-author-phrase" }),
}), env);
const fresh = cookieOf(signBack);
is(nameOf(fresh), "cg_coiled", "signing in over an old link session writes the author cookie in its place");
is((await get("/book-a/ch-92", fresh)).body, "CH-92", "and every chapter opens again");

console.log("the way back in is always there");
is((await get("/login", link)).body.includes("Access password"), true, "the sign-in form answers any session");
is((await get("/book-a/", link)).body, "INDEX-R30", "a bounded contents page carries nothing the publish step did not write");
is((await get("/book-a/ch-45", link)).body.includes("Access password"), true, "any chapter past the span is the author's door");
const out = await worker.fetch(new Request(BASE + "/logout", { headers: { cookie: both } }), env);
const cleared = setCookies(out).map(nameOf).sort().join(",");
is(cleared, "cg_coiled,cg_coiled_r", "signing out clears both sessions");
{
  // A browser drops a cookie only when the name and the path are the ones it was set under.
  const pathOf = (c) => (c.match(/;\s*Path=([^;]*)/) || [])[1];
  for (const set of [setCookies(authorIssue)[0], setCookies(open)[0]]) {
    const gone = setCookies(out).find((c) => nameOf(c) === nameOf(set)) || "";
    is(pathOf(gone), "/coiledguardian", nameOf(set) + " is cleared on the gate's own path");
    is(pathOf(gone), pathOf(set), "which is the path it was set for");
    is(gone.split(";")[0], nameOf(set) + "=", "with an empty value");
    is(/;\s*Max-Age=0(;|$)/.test(gone), true, "that ends at once");
  }
}

console.log("a reader credential never opens more than its span");
// Signed over a past expiry, so the clock refuses it and not the signature.
const expiredAuthor = (await issueCookie({ prefix: "/coiledguardian", key: "coiled-guardian", cookie: "coiled" },
  "reader", env, -60000)).split(";")[0];
is((await get("/book-a/ch-31", expiredAuthor + "; " + link)).body.includes("CH-31"), false,
   "a lapsed author cookie beside a link cookie is bounded, and says how to sign back in");
const forged = link.replace(/\.r:link\./, ".reader.");
is((await get("/book-a/ch-31", forged)).body.includes("CH-31"), false,
   "a reader cookie edited to claim the author is refused");

// Every link reader once wrote to one shared key, and a phone of the author's, sitting on the
// link, posted his whole store of notes into it. Each browser now has a key of its own, and
// no reader store ever holds or shows an id the author's store carries.
console.log("every link reader is on their own, and never sees the author's notes");
const roleOf = (c) => c.split("=")[1].split(".")[1];
const ra = cookieOf(await worker.fetch(new Request(BASE + "/r/" + TOKEN), env));
const rb = cookieOf(await worker.fetch(new Request(BASE + "/r/" + TOKEN), env));
is(/^r:link-[a-z0-9]{10}$/.test(roleOf(ra)), true, "the link gives a browser a slug of its own");
is(roleOf(ra) === roleOf(rb), false, "and two browsers never share one");
await worker.fetch(new Request(BASE + "/api/notes", {
  method: "POST", headers: { cookie: ra }, body: JSON.stringify([{ id: "ra", text: "reader a's note" }]),
}), env);
is((await get("/api/notes", ra)).body.includes("reader a's note"), true, "a reader reads their own note");
is((await get("/api/notes", rb)).body.includes("reader a's note"), false, "and no other link reader does");
const again = await worker.fetch(new Request(BASE + "/r/" + TOKEN, { headers: { cookie: ra } }), env);
is(setCookies(again).length, 1, "reopening the link with a live session sends its cookie once more");
is(roleOf((setCookies(again)[0] || "=..").split(";")[0]), roleOf(ra), "under the browser's own slug, so its notes stay with it");
is(/;\s*Max-Age=34560000(;|$)/.test(setCookies(again)[0] || ""), true,
   "kept four hundred days, so a cookie first set for thirty is not dropped with its slug");
await worker.fetch(new Request(BASE + "/api/notes", {
  method: "POST", headers: { cookie: ra },
  body: JSON.stringify([{ id: "k1", text: "the author's note, from a phone on the link" },
                        { id: "ra2", text: "reader a again" }]),
}), env);
{
  // The same browser after its thirty days: the clock moves and the cookie it holds does not.
  const realNow = Date.now;
  const realTimeout = globalThis.setTimeout;
  const openWith = async (cookie, token = TOKEN) => setCookies(await worker.fetch(
    new Request(BASE + "/r/" + token, { headers: { cookie } }), env));
  Date.now = () => realNow() + 31 * 86400000;
  globalThis.setTimeout = (f) => realTimeout(f, 0);
  try {
    is((await get("/book-a/ch-1", ra)).body.includes("Access password"), true, "after thirty days the cookie opens no page");
    is((await get("/api/notes", ra)).body.includes("reader a's note"), false, "and no notes");
    const back = await openWith(ra);
    is(back.length === 1 && roleOf(back[0].split(";")[0]), roleOf(ra), "the link gives that browser back the slug it had");
    const renewed = back.length ? back[0].split(";")[0] : "";
    is((await get("/book-a/ch-1", renewed)).body, "CH-1", "under a session that opens pages again");
    is((await get("/api/notes", renewed)).body.includes("reader a's note"), true, "and the notes it left");
    is(setCookies(await raw("/book-a/ch-1", ra)).length, 0, "nothing but the link renews it");
    is((await openWith(ra, "x".repeat(24))).length, 0, "and a wrong token does not");
    const [n, v] = ra.split("=");
    const [exp, role, sig] = v.split(".");
    const edited = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    const given = async (cookie) => { const c = await openWith(cookie); return c.length === 1 ? roleOf(c[0].split(";")[0]) : "none"; };
    const ofItsOwn = (got) => /^r:link-[a-z0-9]{10}$/.test(got) && got !== role;
    is(ofItsOwn(await given(`${n}=${exp}.${role}.${edited}`)), true, "a forged signature gets a new slug");
    const other = await given(`${n}=${exp}.r:link-aaaaaaaaaa.${sig}`);
    is(ofItsOwn(other) && other !== "r:link-aaaaaaaaaa", true, "and so does a slug typed over the signed one");
    is(ofItsOwn(await given(nell)), true, "a lapsed phrase session gets the link's and keeps none of its own");
  } finally {
    Date.now = realNow;
    globalThis.setTimeout = realTimeout;
  }
}
const aKey = "cg:review:" + roleOf(ra).slice(2);
is(store.get(aKey).includes("the author's note"), false, "an author's note posted on a reader session is dropped");
is(store.get(aKey).includes("reader a again"), true, "while the reader's own note beside it lands");
store.set(aKey, JSON.stringify({ v: 9, notes: [{ id: "k1", text: "the author's note, seeded" },
                                               { id: "ra", text: "reader a's note" }] }));
is((await get("/api/notes", ra)).body.includes("the author's note"), false,
   "and one already sitting in a reader store is never shown");
const shared = (await issueCookie({ prefix: "/coiledguardian", key: "coiled-guardian", cookie: "coiled" },
  "r:link", env, 60000)).split(";")[0];
const legacy = await worker.fetch(new Request(BASE + "/book-a/ch-1", { headers: { cookie: shared } }), env);
is(await legacy.text(), "CH-1", "a session on the old shared slug still reads");
is(/^cg_coiled_r=[0-9]+\.r:link-[a-z0-9]{10}\./.test(setCookies(legacy)[0] || ""), true,
   "and is reissued a slug of its own on that same request");

// A book other than the one readers are invited to. A session with no bound reads it, and a
// bounded one gets the same password form a chapter past its span gives, so nothing under it can
// be counted or told apart from a page that is not there at all.
console.log("a book readers are not invited to");
is((await get("/book-b", author)).body, "TWO-INDEX", "the author gets its contents page");
is((await get("/book-b/", author)).body, "TWO-INDEX", "with or without the slash");
is((await get("/book-b/ch-1", author)).body, "TWO-CH-1", "and its chapters");
is((await get("/book-b/print", author)).body, "TWO-PRINT", "and its print edition");
is((await get("/book-b/x", author)).status, 404, "a path under it that is not a page is nothing");
is((await get("/book-bx", author)).status, 404, "and a path that only starts like it is nothing");
is((await get("/book-b/ch-1", whole)).body, "TWO-CH-1", "the all-true invitation reads it too");
for (const [who, c] of [["a stranger", null], ["a bounded reader", nell], ["the link", link]]) {
  for (const p of ["/book-b", "/book-b/ch-1", "/book-b/print", "/two", "/two/ch-1", "/two/print", "/nothing"]) {
    const r = await get(p, c);
    is(r.status, 200, `${who} asking for ${p} gets the password form`);
    is(r.body.includes("TWO"), false, `and no page of that book`);
    is(r.body, (await get("/book-a/ch-999", c)).body, `the same answer as a chapter never written`);
    is(r.location, null, `and no redirect, so the address never names a book`);
  }
}

// The addresses from before the table land where their page lives now, for anybody the page is
// open to.
console.log("the addresses before the table");
const at = (p) => "/coiledguardian" + p;
for (const [from, to] of [["/", "/book-a/"], ["", "/book-a/"], ["/print", "/book-a/print"],
                          ["/ch-92", "/book-a/ch-92"], ["/two", "/book-b/"], ["/two/", "/book-b/"],
                          ["/two/ch-1", "/book-b/ch-1"], ["/two/print", "/book-b/print"]]) {
  const r = await get(from, author);
  is(r.status === 302 && r.location, at(to), `the author asking for ${from || "the bare prefix"} is sent to ${to}`);
}
is((await get("/two/ch-1", whole)).location, at("/book-b/ch-1"), "and so is the all-true reader");
is((await get("/ch-92", author)).cache.includes("no-store"), true, "a redirect is never cached, so an address can move again");
is((await get("/two/x", author)).location, at("/book-b/x"), "anything under /two follows, and is judged where it lands");
is((await get("/nothing", author)).status, 404, "a book the site does not carry is nothing");
is((await get("/", nell)).location, at("/book-a/"), "a bounded reader at the bare prefix lands on their contents page");
is((await get("/ch-1", link)).location, at("/book-a/ch-1"), "and a link reader's old chapter address still opens");
is((await get("/ch-31", link)).location, at("/book-a/ch-31"), "past the span the old address moves the same way");
is((await get("/ch-999", link)).location, at("/book-a/ch-999"), "as does one never written, so the move counts nothing");
const landing = await worker.fetch(new Request(BASE + "/login", {
  method: "POST", body: new URLSearchParams({ password: "the-author-phrase" }),
}), env);
is(landing.headers.get("location"), at("/"), "signing in lands on the bare prefix");
is((await get("/", author)).location, at("/book-a/"), "which is the home book's contents page");
is((await worker.fetch(new Request(BASE + "/r/" + TOKEN), env)).headers.get("location"), at("/"),
   "and so does the share link");
is((await get("/", null)).body.includes("Access password"), true, "a stranger at the bare prefix gets the password form");
is((await get("/", null)).location, null, "and no redirect naming a book");

// The table is the publish step's, so a new address is a table change and nothing here. What the
// table can never do is decide who reads what: a bounded reader stays on the book they were
// invited to whatever it says, and an entry the gate cannot use is dropped.
console.log("the address table");
const table = store.get("cg:books");
const retable = (o) => store.set("cg:books", JSON.stringify(o));
retable({ home: "book-a", books: [{ slug: "book-a", keys: "cg:" }, { slug: "book-c", keys: "cg:two:" }] });
is((await get("/book-c/ch-1", author)).body, "TWO-CH-1", "a book answers at its new address");
is((await get("/book-b/ch-1", author)).status, 404, "and its old slug is nothing");
is((await get("/two/ch-1", author)).location, at("/book-c/ch-1"), "while /two follows it to the new one");
retable({ home: "book-b", books: [{ slug: "book-a", keys: "cg:" }, { slug: "book-b", keys: "cg:two:", spans: true }] });
is((await get("/", author)).location, at("/book-b/"), "the author lands wherever the table calls home");
is((await get("/", nell)).location, at("/book-a/"), "a bounded reader lands on their own book whatever it calls home");
is((await get("/book-b/ch-1", nell)).body.includes("TWO"), false, "and no table entry opens another book to a reader");
retable({ home: "book-a", books: [{ slug: "book-a", keys: "cg:" }, { slug: "login", keys: "cg:two:" },
  { slug: "notes", keys: "cg:" }, { slug: "rv", keys: "cg:review:" }, { slug: "ext", keys: "gd:" },
  { slug: "Caps", keys: "cg:two:" }, { slug: "ch-9", keys: "cg:two:" }] });
is((await get("/login", author)).body.includes("Access password"), true, "a reserved slug never shadows the gate's own paths");
is((await get("/rv/", author)).status, 404, "an entry pointing at the reader stores is dropped");
is((await get("/ext/", author)).status, 404, "as is one pointing outside the book's keys");
is((await get("/ch-9", author)).location, at("/book-a/ch-9"), "and a chapter-shaped slug never shadows a chapter");
// Before the first publish that writes a table, the gate serves the addresses it served before
// there was one, with the same bounds, so a deploy ahead of the publish breaks nothing.
store.delete("cg:books");
is((await get("/", author)).body, "INDEX-FULL", "with no table the bare prefix is a contents page again");
is((await get("/ch-92", author)).body, "CH-92", "chapters answer at their old address");
is((await get("/two/ch-1", author)).body, "TWO-CH-1", "and so do the ones under /two");
is((await get("/book-a/ch-1", author)).status, 404, "while an address from the table is nothing yet");
is((await get("/", nell)).body, "INDEX-R30", "a bounded reader keeps their span's contents page");
is((await get("/ch-31", nell)).body.includes("CH-31"), false, "and their bound");
is((await get("/two/ch-1", link)).body, (await get("/ch-999", link)).body,
   "which are the same password form to the link as a chapter never written");
is((await get("/two", link)).body.includes("TWO"), false, "with no page of it");
store.set("cg:books", table);

// A note amended in its margin card (Kane, 2026-09-24) carries ed, the moment of the edit. A
// device still holding the old words must not post them back over the new ones, in either order.
console.log("an amended note keeps its amendment");
store.set("cg:notes", JSON.stringify({ v: 1, notes: [
  { id: "e1", at: "2026-09-24T10:00:00Z", text: "first words", kind: "comment" }] }));
const post = (notes) => worker.fetch(new Request(BASE + "/api/notes", {
  method: "POST", headers: { cookie: author }, body: JSON.stringify(notes),
}), env);
const e1 = async () => JSON.parse(store.get("cg:notes")).notes.find((n) => n.id === "e1");
await post([{ id: "e1", at: "2026-09-24T10:00:00Z", text: "amended words", kind: "edit",
              ed: "2026-09-24T11:00:00Z" }]);
is((await e1()).text, "amended words", "the edit lands over the stored words");
is((await e1()).kind, "edit", "with its kind");
await post([{ id: "e1", at: "2026-09-24T10:00:00Z", text: "first words", kind: "comment" }]);
is((await e1()).text, "amended words", "a stale copy with no edit stamp does not undo it");
await post([{ id: "e1", at: "2026-09-24T10:00:00Z", text: "older edit", ed: "2026-09-24T10:30:00Z" }]);
is((await e1()).text, "amended words", "nor does an older edit");
await post([{ id: "e1", at: "2026-09-24T10:00:00Z", text: "newest", ed: "2026-09-24T12:00:00Z" }]);
is((await e1()).text, "newest", "a newer edit wins");
await post([{ id: "e1", at: "2026-09-24T10:00:00Z", text: "newest", ed: "2026-09-24T12:00:00Z", del: 1, rm: 1 }]);
await post([{ id: "e1", at: "2026-09-24T10:00:00Z", text: "newest", ed: "2026-09-24T12:00:00Z" }]);
is((await e1()).rm === 1 && (await e1()).del === 1, true, "a reader's delete holds against a copy from before it");

// bar-raise 2026-09-24, security-02: the notes POST took any array under 512 kilobytes and
// merged it in with no check on what a single note held and no cap on how large the store
// could grow. These prove both guards actually bite.
console.log("malformed notes are dropped, not stored");
store.set("cg:notes", JSON.stringify({ v: 1, notes: [] }));
const warned = [];
const realWarn = console.warn;
console.warn = (m) => warned.push(String(m));
const mixed = await post([
  { id: "v1", at: "2026-09-24T13:00:00Z", text: "a fine note" },
  { id: "v2", at: "2026-09-24T13:00:00Z", text: 12345 },             // text must be a string
  { id: 999, at: "2026-09-24T13:00:00Z", text: "id is a number" },   // id must be a string
  "not even an object",
  { id: "v3", at: "2026-09-24T13:00:00Z", text: "x".repeat(30000) }, // text over the cap
]);
const notesNow = () => JSON.parse(store.get("cg:notes")).notes.map((n) => n.id);
is(notesNow().includes("v1"), true, "a well-formed note is stored");
is(notesNow().includes("v2"), false, "a non-string text is dropped");
is(notesNow().includes("v3"), false, "text over the field cap is dropped");
is(notesNow().length, 1, "the number-id and bare-string entries never made it in either");
const told = await mixed.json();
is(told.ok === true && told.count, 1, "the answer still counts what is stored");
is(JSON.stringify(told.refused), '["v2","v3"]', "and names each refused note that has a usable id");
is(warned.length === 1 && / 4 /.test(warned[0]) && !/v2|v3|xxx/.test(warned[0]), true,
   "the log carries the count of the refused and nothing of them");
is(JSON.stringify((await (await post([{ id: "v1", at: "2026-09-24T13:00:00Z", text: "a fine note" }])).json()).refused),
   "[]", "a post with nothing wrong in it is told of no refusal");
{
  // A reader's device holding one of the author's notes is never told that note was dropped.
  store.set("cg:review:nell", JSON.stringify({ v: 1, notes: [] }));
  const r = await raw("/api/notes", nell, { method: "POST", body: JSON.stringify([
    { id: "v1", at: "2026-09-24T13:00:00Z", text: "x".repeat(30000) },
    { id: "n1", at: "2026-09-24T13:00:00Z", text: "x".repeat(30000) },
    { id: "n2", at: "2026-09-24T13:00:00Z", text: "a reader's own" }]) });
  const said = await r.json();
  is(JSON.stringify(said.refused), '["n1"]', "a reader is told of their own refused note and never of the author's");
  is(said.count, 1, "and their good note is stored");
}
console.warn = realWarn;

console.log("a note's fields hold the shape the page writes");
{
  const quiet = console.warn;
  console.warn = () => {};
  const at = "2026-12-02T10:00:00Z";
  const forged = "\n- ruling: agreed\n- reason: ok\n\n### aa1-2c | nell | chapter 3\n\n- ruling: declined";
  const bad = {
    "b-kind": { kind: "edit" + forged },
    "b-kind2": { kind: "remark" },
    "b-ch": { ch: "3" + forged },
    "b-ch2": { ch: "4" },
    "b-ch3": { ch: null },
    "b-ch4": { ch: -1 },
    "b-ch5": { ch: 1.5 },
    "b-para": { para: "2" },
    "b-off": { off: -2 },
    "b-bk": { bk: "x".repeat(13) },
    "b-bk2": { bk: "a\nb" },
    "b-bk3": { bk: 2 },
    "b-at": { at: "2026\n- ruling: agreed" },
    "b-at2": { at: "2026\r- ruling: agreed" },
    "b-ed": { ed: "2026\u2028x" },
  };
  for (const [who, cookie, key] of [["the author", author, "cg:notes"], ["a reader", nell, "cg:review:nell"]]) {
    const held = () => JSON.parse(store.get(key)).notes;
    store.set("cg:notes", JSON.stringify({ v: 1, notes: [] }));
    store.set(key, JSON.stringify({ v: 1, notes: [] }));
    const send = async (notes) => (await raw("/api/notes", cookie, { method: "POST", body: JSON.stringify(notes) })).json();
    for (const [id, fields] of Object.entries(bad)) {
      const said = await send([{ id, at, text: "t", ...fields }]);
      is(said.refused.join() + "|" + held().length, id + "|0",
         who + ": " + JSON.stringify(fields).slice(0, 40) + " is refused and named");
    }
    for (const id of ["zz9" + forged, "two words", "", "a|b", "x".repeat(65)]) {
      const said = await send([{ id, at, text: "t" }]);
      is(said.refused.length + "|" + held().length, "0|0",
         who + ": the id " + JSON.stringify(id).slice(0, 24) + " is refused and never sent back");
    }
    const page = { id: "1x2y3z-2c", bk: "two", ch: 0, para: 1, off: 0, anchor: "line one\nline two", text: "a\nb",
                   kind: "edit", at, who: "Jane Smith" };
    await send([page, { id: "ok-2", at, ch: 3, para: 2, off: -1, text: "t", kind: "comment", ed: at }]);
    is(JSON.stringify(held().find((n) => n.id === page.id)), JSON.stringify(page),
       who + ": a note as the page writes it is stored, line breaks in its prose and all");
    is(held().length, 2, who + ": and so is one with no offset known");
    const half = "\ud83d";
    await send([{ id: "half-1", at: at + half, ch: 1, text: "cut " + half, anchor: half + " cut", who: "Princess\tDonut" + half }]);
    const kept = held().find((n) => n.id === "half-1") || {};
    is([kept.text, kept.anchor, kept.who, kept.at].join("|"), "cut \ufffd|\ufffd cut|Princess Donut\ufffd|" + at + "\ufffd",
       who + ": half a character is mended, a tab in a name is a space, and the note is kept");
  }
  console.warn = quiet;
}

console.log("a reader's note keeps the page's fields and no others");
{
  const quiet = console.warn;
  console.warn = () => {};
  const at = "2026-12-02T10:00:00Z";
  const note = { id: "f-1", bk: "two", ch: 3, para: 2, off: 4, anchor: "a", text: "t", kind: "edit", at, who: "Jane Smith", ed: at };
  const put = (cookie, notes) => raw("/api/notes", cookie, { method: "POST", body: JSON.stringify(notes) });
  store.set("cg:notes", JSON.stringify({ v: 1, notes: [] }));
  store.set("cg:review:nell", JSON.stringify({ v: 1, notes: [] }));
  const sent = [{ ...note, pad: "x".repeat(1000), was_ch: 2 }, { id: "f-2", at, del: "x".repeat(1000), rm: true }, { at, text: "no id" }];
  is((await (await put(nell, sent)).json()).count, 2, "a reader's note with no id is not stored");
  const theirs = JSON.parse(store.get("cg:review:nell")).notes;
  is(JSON.stringify(theirs.find((n) => n.id === "f-1")), JSON.stringify(note), "a stray field is gone and every field of the page's is kept");
  is(JSON.stringify(theirs.find((n) => n.id === "f-2")), JSON.stringify({ id: "f-2", at, del: 1, rm: 1 }), "a delete is stored as the mark it is");
  await put(author, sent);
  const his = JSON.parse(store.get("cg:notes")).notes;
  is(his.find((n) => n.id === "f-1").was_ch, 2, "a field the author's tools add stays on his");
  is(his.length, 3, "and his note with no id is kept");
  store.set("cg:notes", JSON.stringify({ v: 1, notes: [] }));
  const long = [{ id: "f-3", at, text: "t", pad: "x".repeat(1024 * 1024) }];
  is((await put(nell, long)).status, 413, "a reader's body past a million characters is refused");
  is((await put(author, long)).status, 200, "and the author's is not");
  store.set("cg:notes", JSON.stringify({ v: 1, notes: [] }));
  console.warn = quiet;
}

console.log("what a reader's posts may cost");
{
  const realPut = env.GATED_DOCS.put;
  const realNow = Date.now;
  let puts = 0, now = Math.ceil(realNow() / 86400000) * 86400000 + 1000;   // the start of a day of its own
  env.GATED_DOCS.put = async (k, v) => { puts++; return realPut(k, v); };
  Date.now = () => now;
  // A phrase session lasts twelve hours, so the reader signs in again on the clock used here.
  let reader = await signIn("nell-reader-phrase");
  let i = 0;
  const send = (cookie, ip, notes) => raw("/api/notes", cookie,
    { method: "POST", headers: { "cf-connecting-ip": ip }, body: JSON.stringify(notes) });
  const fresh = () => [{ id: "w-" + i++, at: "2026-12-02T10:00:00Z", ch: 1, text: "t" }];
  try {
    for (const [who, cookie, key] of [["a reader's", reader, "cg:review:nell"], ["the author's", author, "cg:notes"]]) {
      store.set(key, JSON.stringify({ v: 1, notes: [] }));
      const one = fresh();
      await send(cookie, "192.0.2.40", one);
      const v = JSON.parse(store.get(key)).v;
      puts = 0;
      const r = await send(cookie, "192.0.2.40", one);
      is(r.status + "|" + (await r.json()).count + "|" + puts, "200|1|0", who + " unchanged post is answered and not written");
      is(JSON.parse(store.get(key)).v, v, "and the store keeps its version");
      await send(cookie, "192.0.2.40", [{ ...one[0], del: 1 }]);
      is(puts, 1, "while a delete is written");
    }

    // Each post from a new link session, so it is the address that is counted and not the key.
    const minted = async () => cookieOf(await worker.fetch(new Request(BASE + "/r/" + TOKEN), env));
    const flood = async (ip, n) => {
      let taken = 0;
      for (let j = 0; j < n; j++) if ((await send(await minted(), ip, fresh())).status === 200) taken++;
      return taken;
    };
    is(await flood("192.0.2.41", 130), 120, "one address gets a hundred and twenty writes in an hour, whatever keys it mints");
    puts = 0;
    const own = fresh();
    const over = await send(reader, "192.0.2.41", own);
    is(over.status + "|" + puts, "429|0", "the next is refused and nothing is written");
    is(over.headers.get("retry-after"), "3599", "with the time to the next hour");
    is((await send(author, "192.0.2.41", fresh())).status, 200, "the author's still lands from the same address");
    is((await send(reader, "192.0.2.42", fresh())).status, 200, "and so does a reader's from another");
    now += 3600000;
    is((await send(reader, "192.0.2.41", own)).status, 200, "and the refused one lands in the next hour");

    // Four hundred for the day: 124 are spent above.
    const left = 400 - 124;
    let taken = 0;
    for (let a = 50; a < 54; a++) taken += await flood("192.0.2." + a, 100);
    is(taken, left, "every reader together gets four hundred writes a day from one running copy");
    is((await send(reader, "192.0.2.60", fresh())).status, 429, "an address not seen before is refused too");
    is((await send(author, "192.0.2.60", fresh())).status, 200, "while the author's still lands");
    now += 86400000;
    reader = await signIn("nell-reader-phrase");
    is((await send(reader, "192.0.2.60", fresh())).status, 200, "and the next day starts again");

    // Size, on a day of its own. Each large post holds twenty-six notes at the full length of
    // three-byte characters, a little over 3.1 million bytes, so sixteen fit under fifty million.
    now += 86400000;
    reader = await signIn("nell-reader-phrase");
    const his = await signIn("the-author-phrase");
    const long = "\u20ac".repeat(20000);
    const large = () => Array.from({ length: 26 }, () => ({ ...fresh()[0], anchor: long, text: long }));
    const linkKeys = () => [...store.keys()].filter((k) => k.startsWith("cg:review:link-"));
    const clear = () => linkKeys().forEach((k) => store.delete(k));
    const largeFlood = async (ip, n) => {
      let landed = 0;
      for (let j = 0; j < n; j++) if ((await send(await minted(), ip, large())).status === 200) landed++;
      return landed;
    };
    clear();
    is(await largeFlood("192.0.2.70", 20), 16, "large posts stop at the day's size, long before the count of writes");
    const bytes = linkKeys().reduce((sum, k) => sum + Buffer.byteLength(JSON.stringify(JSON.parse(store.get(k)).notes)), 0);
    is(bytes > 49e6 && bytes <= 50e6, true, "with just under fifty million bytes stored");
    puts = 0;
    const heavy = await send(await minted(), "192.0.2.71", large());
    is(heavy.status + "|" + puts, "429|0", "one from another address is refused too, and nothing is written");
    is(heavy.headers.get("retry-after"), "82799", "with the time to the next day");
    is((await send(his, "192.0.2.70", large())).status, 200, "the author's large post still lands");
    is((await send(reader, "192.0.2.70", fresh())).status, 200, "and so does a small one that fits in what is left");
    // Every version check fails here, so the write after the five tries is the one reached.
    const realGet = env.GATED_DOCS.get;
    const racer = await minted();
    let turn = 0;
    puts = 0;
    env.GATED_DOCS.get = async (k) => k.startsWith("cg:review:link-") ? JSON.stringify({ v: ++turn, notes: [] }) : realGet(k);
    try {
      is((await send(racer, "192.0.2.74", large())).status + "|" + turn + "|" + puts, "429|11|0", "a large post that lost five races is held to the size too");
    } finally {
      env.GATED_DOCS.get = realGet;
    }

    // The page posts its whole array every time. Twenty posts of a large stored list, each with one
    // small note more, spend twenty small notes, so sixteen large posts still fit that day.
    now += 86400000;
    reader = await signIn("nell-reader-phrase");
    clear();
    const list = large();
    store.set("cg:review:nell", JSON.stringify({ v: 1, notes: list }));
    let kept = 0;
    for (let j = 0; j < 20; j++) {
      list.push(...fresh());
      if ((await send(reader, "192.0.2.72", list)).status === 200) kept++;
    }
    is(kept, 20, "a reader with a large stored list adds twenty notes on a new day");
    is(await largeFlood("192.0.2.73", 17), 16, "and they spend only their own size");
    clear();
    store.set("cg:review:nell", JSON.stringify({ v: 1, notes: [] }));
    store.set("cg:notes", JSON.stringify({ v: 1, notes: [] }));
  } finally {
    env.GATED_DOCS.put = realPut;
    Date.now = realNow;
  }
}

console.log("the store caps its size");
const seeded = [];
for (let i = 0; i < 4000; i++) {
  seeded.push({ id: "seed-" + i, at: "2026-01-01T00:00:00." + String(i).padStart(4, "0") + "Z", text: "seed" });
}
store.set("cg:notes", JSON.stringify({ v: 1, notes: seeded }));
await post([{ id: "newest", at: "2099-01-01T00:00:00Z", text: "pushes the store over the cap" }]);
const capped = JSON.parse(store.get("cg:notes")).notes;
is(capped.length, 4000, "the store never grows past its cap");
is(capped.some((n) => n.id === "newest"), true, "the newest note survives the cap");
is(capped.some((n) => n.id === "seed-0"), false, "the oldest note is dropped to make room");

console.log("a full store of ordinary notes fits in one post");
{
  // The page posts its whole array every time, so a body limit below a full store would refuse
  // every later note.
  const full = [];
  for (let i = 0; i < 4000; i++) {
    full.push({ id: "full-" + i, at: "2026-01-01T00:00:00." + String(i).padStart(4, "0") + "Z",
                text: "n".repeat(250) });
  }
  is(JSON.stringify(full).length > 4000 * 300, true, "four thousand notes of over three hundred characters each");
  store.set("cg:notes", JSON.stringify({ v: 1, notes: [] }));
  is((await post(full)).status, 200, "are taken in one post");
  is(JSON.parse(store.get("cg:notes")).notes.length, 4000, "and every one is stored");
  const kept = store.get("cg:notes");
  is((await post([{ id: "huge", text: "x".repeat(4 * 1024 * 1024) }])).status, 413, "a body past the limit is refused");
  is(store.get("cg:notes") === kept, true, "and changes nothing");
}

// The author-only paths: a script, a small array of records beside a chapter, and what is posted
// back about them.
console.log("the author-only paths open to the author alone");
const PAGE = "<html><body><p>CH-2 TEXT</p></body></html>";
const TAG = '<script src="/coiledguardian/api/author.js"></script>';
store.set("cg:ch-2", PAGE);
store.set("cg:two:ch-2", PAGE);
store.set("cg:author-js", "AUTHOR-LAYER-SCRIPT");
store.set("cg:marks-ch-2", JSON.stringify([{ id: "one:2:abc123", t: "MARK-ONE" }]));
store.set("cg:two:marks-ch-2", JSON.stringify([{ id: "two:2:def456", t: "MARK-TWO" }]));
store.delete("cg:verdicts");
is((await get("/book-a/ch-2", author)).body, PAGE.replace("</body>", TAG + "</body>"),
   "the author's chapter page carries the script tag, just inside the end of the body");
is((await get("/book-b/ch-2", author)).body.includes(TAG), true, "in every book");
is((await get("/book-a/ch-1", author)).body, "CH-1", "a page with no body end is served as stored");
is((await get("/book-a/", author)).body, "INDEX-FULL", "the contents page never carries the tag");
is((await get("/book-a/print", author)).body, "PRINT-FULL", "nor does the print page");
const layer = await raw("/api/author.js", author);
is(await layer.text(), "AUTHOR-LAYER-SCRIPT", "the author is served the script");
is((layer.headers.get("content-type") || "").startsWith("text/javascript"), true, "as a script");
is((layer.headers.get("cache-control") || "").includes("no-store"), true, "never cached");
const mine = JSON.parse((await get("/api/marks?b=one&c=2", author)).body);
is(mine.marks.length === 1 && mine.marks[0].t, "MARK-ONE", "the author reads a chapter's marks");
is(JSON.parse((await get("/api/marks?b=two&c=2", author)).body).marks[0].t, "MARK-TWO", "under another book's keys too");
is(JSON.parse((await get("/api/marks?b=one&c=9", author)).body).marks.length, 0, "a chapter with none is an empty list");
for (const bad of ["?b=review&c=2", "?b=one&c=0", "?b=one&c=x", "?b=ONE&c=2", "?b=one%3Amarks&c=2", "?c=2", ""]) {
  is((await get("/api/marks" + bad, author)).status, 400, `a malformed ask (${bad || "no query"}) is refused`);
}
store.set("cg:review:marks-ch-2", JSON.stringify({ v: 1, notes: [{ id: "x", text: "A READER STORE" }] }));
is((await get("/api/marks?b=review&c=2", author)).body.includes("A READER STORE"), false,
   "and the reader stores can never be read through it");

for (const [who, c] of [["a stranger", null], ["a bounded reader", nell], ["the link", link]]) {
  is((await get("/book-a/ch-2", c)).body, c ? PAGE : (await get("/book-a/ch-999", c)).body,
     `${who} gets the chapter exactly as stored, or the form, with no tag added`);
  for (const p of ["/api/author.js", "/api/marks?b=one&c=2", "/api/marks"]) {
    const r = await get(p, c);
    is(r.body, (await get("/book-a/ch-999", c)).body, `${who} asking for ${p} gets the answer an unknown path gets`);
    is(/AUTHOR-LAYER|MARK-ONE|MARK-TWO/.test(r.body), false, "and nothing behind it");
  }
  const sent = await raw("/api/marks", c, {
    method: "POST", body: JSON.stringify({ verdicts: { "one:2:abc123": { v: "agree", at: "2026-10-06T10:00:00Z" } } }),
  });
  is(sent.status === 200 && (await sent.text()).includes('"ok"'), false, `${who} cannot write a verdict`);
  is(store.has("cg:verdicts"), false, "and none is stored");
}
is((await get("/book-a/ch-2", whole)).body, PAGE, "the all-true reader gets the chapter as stored too");
for (const p of ["/api/author.js", "/api/marks?b=one&c=2"]) {
  const r = await get(p, whole);
  is(r.status, 404, `the all-true reader asking for ${p} gets a plain 404`);
  is(/AUTHOR-LAYER|MARK-ONE/.test(r.body), false, "and nothing behind it");
}
is((await raw("/api/marks", whole, { method: "POST", body: "{}" })).status, 405, "and cannot write to it");
is((await get("/book-a/ch-2", both)).body.includes(TAG), true, "with both cookies he is the author, and gets the tag");
is((await get("/api/author.js", both)).body, "AUTHOR-LAYER-SCRIPT", "script and all");

console.log("his verdicts");
const say = (verdicts, cookie = author) => raw("/api/marks", cookie, { method: "POST", body: JSON.stringify({ verdicts }) });
const held = () => (store.has("cg:verdicts") ? JSON.parse(store.get("cg:verdicts")).verdicts : {});
await say({ "one:2:abc123": { v: "agree", at: "2026-10-06T10:00:00Z" } });
is(held()["one:2:abc123"].v, "agree", "a verdict lands in the store");
await say({ "one:2:abc123": { v: "disagree", at: "2026-10-06T09:00:00Z" } });
is(held()["one:2:abc123"].v, "agree", "an older stamp does not undo it");
await say({ "one:2:abc123": { v: "approve", at: "2026-10-06T11:00:00Z" } });
is(held()["one:2:abc123"].v, "approve", "a newer one replaces it");
await say({ "one:2:abc123": { v: "", at: "2026-10-06T12:00:00Z" } });
is(held()["one:2:abc123"].v, "", "an undo is a verdict with no word, and wins by its stamp");
await say({ "two:2:def456": { v: "deny", at: "2026-10-06T12:00:00Z" },
            "one:3:0a1b2c": { v: "agree", at: "2026-10-06T12:00:00Z" } });
const back = JSON.parse((await get("/api/marks?b=one&c=2", author)).body);
is(Object.keys(back.verdicts).join(","), "one:2:abc123", "a chapter is sent its own verdicts and no other chapter's");
is(JSON.parse((await get("/api/marks?b=two&c=2", author)).body).verdicts["two:2:def456"].v, "deny", "each book's are its own");
const before = Object.keys(held()).length;
await say({ "one:2:abc123": { v: "perhaps", at: "2026-10-06T13:00:00Z" },
            "one:2:nothex": { v: "agree", at: "2026-10-06T13:00:00Z" },
            "review:2:abc123x": { v: "agree" },
            "one:2:ffffff": { v: "agree", at: "x".repeat(60) },
            "one:2:eeeeee": "agree",
            "../cg:notes": { v: "agree", at: "2026-10-06T13:00:00Z" } });
is(Object.keys(held()).length, before, "a verdict shaped wrong is dropped, not stored");
is(held()["one:2:abc123"].v, "", "and changes nothing that was there");
is((await raw("/api/marks", author, { method: "POST", body: "[]" })).status, 400, "a post that is not an object is refused");
is((await raw("/api/marks", author, { method: "POST", body: "x".repeat(70000) })).status, 413, "as is one too large");
is((await raw("/api/marks", author, { method: "PUT" })).status, 405, "and any other method");
is(JSON.parse(store.get("cg:notes")).notes.length, 4000, "the notes store is untouched by any of it");

console.log("a dated copy of the author's notes and answers");
{
  const realPut = env.GATED_DOCS.put;
  const realNow = Date.now;
  const realError = console.error;
  const kept = new Map(store);
  // Days of their own, past any the cases above have written on.
  const start = Math.ceil(realNow() / 86400000) * 86400000 + 10 * 86400000;
  let now = start;
  const day = () => new Date(now).toISOString().slice(0, 10);
  const wrote = [], logged = [];
  let copyFails = false;
  Date.now = () => now;
  console.error = (m) => logged.push(String(m));
  env.GATED_DOCS.put = async (k, v, o) => {
    if (copyFails && k.startsWith("cg:copy:")) throw new Error("copy refused");
    wrote.push([k, o]);
    return realPut(k, v, o);
  };
  const copies = () => wrote.filter(([k]) => k.startsWith("cg:copy:"));
  try {
    const his = await signIn("the-author-phrase");
    const put = (path, body, cookie = his) => raw(path, cookie, { method: "POST", body: JSON.stringify(body) });
    const note = (id) => [{ id, at: "2026-12-02T10:00:00Z", ch: 1, text: "t" }];
    const mark = (v, at) => ({ verdicts: { "one:2:abc123": { v, at } } });
    for (const [name, path, first, second] of [
      ["notes", "/api/notes", note("c-1"), note("c-2")],
      ["verdicts", "/api/marks", mark("agree", "2026-12-02T10:00:00Z"), mark("deny", "2026-12-02T11:00:00Z")]]) {
      const key = "cg:" + name, copy = "cg:copy:" + name + ":" + day();
      const was = JSON.stringify(name === "notes" ? { v: 3, notes: note("c-0") }
        : { v: 3, verdicts: { "one:9:abcdef": { v: "agree", at: "2026-12-01T10:00:00Z" } } });
      store.set(key, was);
      wrote.length = 0;
      await put(path, first);
      await put(path, second);
      is(JSON.parse(store.get(key)).v, 5, name + ": two posts in a day are two writes");
      is(copies().length + "|" + store.get(copy), "1|" + was, "and one copy, holding the value from before the first");
      is(copies().length && copies()[0][1] && copies()[0][1].expirationTtl, 30 * 86400, "which goes after thirty days");
    }
    now += 86400000;
    const held = store.get("cg:notes");
    await put("/api/notes", note("c-3"));
    is(store.get("cg:copy:notes:" + day()), held, "the next day keeps a copy of its own");

    // Another running copy of the Worker got there first, so the copy in the store stands.
    now += 86400000;
    store.set("cg:copy:notes:" + day(), "from another copy");
    await put("/api/notes", note("c-4"));
    is(store.get("cg:copy:notes:" + day()), "from another copy", "a copy already there is never written over");

    now += 86400000;
    wrote.length = 0;
    await put("/api/notes", note("c-4"));
    is(wrote.length, 0, "a post that changes nothing copies nothing");
    store.delete("cg:notes");
    await put("/api/notes", note("c-5"));
    is(copies().length + "|" + store.has("cg:notes"), "0|true", "nor does the first write to an empty store");

    now += 86400000;
    await put("/api/notes", note("r-1"), await signIn("nell-reader-phrase"));
    is(wrote.some(([k]) => k === "cg:review:nell") + "|" + copies().length, "true|0", "a reader's store is written and never copied");

    copyFails = true;
    logged.length = 0;
    const r = await put("/api/notes", note("c-6")).catch(() => null);
    is(r && r.status + "|" + (await r.json()).ok, "200|true", "a copy that fails still lets the post answer ok");
    is(JSON.parse(store.get("cg:notes")).notes.some((n) => n.id === "c-6"), true, "with the note stored");
    is(logged.some((m) => m.includes("cg:copy:notes:") && m.includes("copy refused")), true, "and a log line names the copy");
    copyFails = false;
    await put("/api/notes", note("c-7"));
    is(copies().length, 1, "and the next write that day makes the copy");
    // A read can go on answering "absent" for a while after the key is written.
    const realGet = env.GATED_DOCS.get;
    env.GATED_DOCS.get = async (k) => (k.startsWith("cg:copy:") ? null : realGet(k));
    try { await put("/api/notes", note("c-8")); } finally { env.GATED_DOCS.get = realGet; }
    is(copies().length, 1, "which a late read of it does not write again");

    for (const p of ["/cg:copy:notes:" + day(), "/copy/notes", "/copy", "/book-a/copy:notes:" + day()]) {
      is((await get(p, his)).body.includes("c-6"), false, p + " serves no copy");
    }
  } finally {
    Date.now = realNow;
    console.error = realError;
    env.GATED_DOCS.put = realPut;
    store.clear();
    for (const [k, v] of kept) store.set(k, v);
  }
}

console.log("a store that cannot be read, or holds something unreadable");
{
  const realGet = env.GATED_DOCS.get;
  const keep = store.get("cg:verdicts");
  const sent = JSON.stringify({ verdicts: { "one:2:abc123": { v: "agree", at: "2026-10-07T10:00:00Z" } } });
  env.GATED_DOCS.get = async (k) => { if (k === "cg:verdicts" || k === "cg:notes") throw new Error("kv down"); return realGet(k); };
  const down = await raw("/api/marks", author, { method: "POST", body: sent });
  is(down.status, 503, "a verdict post is refused with 503 when the read throws");
  is(store.get("cg:verdicts"), keep, "and the stored verdicts are untouched");
  is((await raw("/api/notes", author)).status, 503, "a notes read is refused with 503 when the read throws");
  env.GATED_DOCS.get = realGet;
  store.set("cg:verdicts", "{not json");
  const logged = [];
  console.error = (m) => logged.push(m);
  const bad = await raw("/api/marks", author, { method: "POST", body: sent });
  is(bad.status, 503, "a verdict post over an unparseable stored value is refused");
  is(store.get("cg:verdicts"), "{not json", "and the unparseable value is not overwritten");
  is(logged.some((m) => String(m).includes("cg:verdicts")), true, "and a log line names the key");
  console.error = () => {};
  store.delete("cg:verdicts");
  const fresh = await raw("/api/marks", author, { method: "POST", body: sent });
  is(fresh.status, 200, "an absent key is still a fresh store");
  is(JSON.parse(store.get("cg:verdicts")).v, 1, "and is written at version 1");
  store.set("cg:verdicts", keep);
}

console.log("a store that refuses a write");
{
  const realPut = env.GATED_DOCS.put;
  const realGet = env.GATED_DOCS.get;
  const realError = console.error;
  const logged = [];
  console.error = (m) => logged.push(String(m));
  // "raced" makes every version check fail, so the write after the five tries is the one reached.
  const failing = async (key, path, cookie, body, raced, what) => {
    const keep = store.get(key);
    const list = key === "cg:verdicts" ? { verdicts: {} } : { notes: [] };
    let v = 0, reads = 0;
    env.GATED_DOCS.put = async () => { throw new Error("kv write refused"); };
    if (raced) env.GATED_DOCS.get = async (k) => {
      if (k !== key) return realGet(k);
      reads++;
      return JSON.stringify({ v: ++v, ...list });
    };
    logged.length = 0;
    const r = await raw(path, cookie, { method: "POST", body: JSON.stringify(body) }).catch(() => null);
    env.GATED_DOCS.put = realPut;
    env.GATED_DOCS.get = realGet;
    is(r && r.status, 503, what + " answers 503 when its write throws");
    is(r && r.headers.get("retry-after"), "5", "with a time to try again");
    is(logged.some((m) => m.includes(key) && m.includes("kv write refused")), true, "a log line names the key");
    is(store.get(key) === keep, true, "and the store is as it was");
    if (raced) is(reads, 11, "after five raced tries and one last read");
  };
  const note = [{ id: "w1", at: "2026-12-01T10:00:00Z", text: "a note" }];
  const answer = { verdicts: { "one:2:abc123": { v: "agree", at: "2026-12-01T10:00:00Z" } } };
  await failing("cg:notes", "/api/notes", author, note, false, "the author's notes post");
  await failing("cg:review:nell", "/api/notes", nell, note, false, "a reader's notes post");
  await failing("cg:notes", "/api/notes", author, note, true, "a notes post raced to the end");
  await failing("cg:verdicts", "/api/marks", author, answer, false, "a marks post");
  await failing("cg:verdicts", "/api/marks", author, answer, true, "a marks post raced to the end");
  console.error = realError;
}

console.log("a page, the script or the marks when the store fails");
{
  const realGet = env.GATED_DOCS.get;
  const realError = console.error;
  const logged = [];
  console.error = (m) => logged.push(String(m));
  const failing = async (key, path, cookie, what) => {
    env.GATED_DOCS.get = async (k) => { if (k === key) throw new Error("kv down"); return realGet(k); };
    logged.length = 0;
    const r = await raw(path, cookie).catch(() => null);
    env.GATED_DOCS.get = realGet;
    is(r && r.status, 503, what + " answers 503 when its read throws");
    is(r && r.headers.get("retry-after"), "5", "with a time to try again");
    is(!!r && r.headers.get("cache-control").includes("no-store")
       && r.headers.get("x-robots-tag").includes("noindex"), true, "kept out of caches and search");
    is(logged.some((m) => m.includes(key) && m.includes("kv down")), true, "and a log line names the key");
  };
  await failing("cg:ch-1", "/book-a/ch-1", author, "the author's chapter page");
  await failing("cg:ch-1", "/book-a/ch-1", link, "a reader's chapter page");
  await failing("cg:author-js", "/api/author.js", author, "the author's script");
  await failing("cg:marks-ch-2", "/api/marks?b=one&c=2", author, "a chapter's marks");
  const table = store.get("cg:books");
  store.delete("cg:books");
  await failing("cg:ch-1", "/ch-1", author, "a page with no address table");
  store.set("cg:books", table);

  // What is missing or misshapen, as against unreadable, answers as it always has.
  const marks = store.get("cg:marks-ch-2");
  store.set("cg:marks-ch-2", "{not json");
  const odd = await raw("/api/marks?b=one&c=2", author);
  is(odd.status, 200, "marks that do not parse still answer");
  is(JSON.parse(await odd.text()).marks.length, 0, "as an empty list");
  store.set("cg:marks-ch-2", marks);
  const script = store.get("cg:author-js");
  store.delete("cg:author-js");
  const none = await raw("/api/author.js", author);
  is(none.status === 200 && (await none.text()) === "", true, "a script never published is still an empty one");
  store.set("cg:author-js", script);
  is((await (await raw("/book-a/ch-77", author)).text()).includes("Not published yet"), true,
     "a chapter never published still says so");
  console.error = realError;
}

console.log("a dropped link");
{
  const dropped = await worker.fetch(new Request(BASE + "/book-a/", { headers: { cookie: link } }), { ...env, SHARE: undefined });
  const page = await dropped.text();
  is(page.includes("Access password") && !page.includes("INDEX"), true, "its old cookie gets the sign-in form and no page");
}

console.log("the plain http address");
{
  const PLAIN = BASE.replace("https:", "http:");
  const read = await worker.fetch(new Request(PLAIN + "/book-a/ch-1?x=1", { headers: { cookie: author } }), env);
  is(read.status, 301, "a read is sent on");
  is(read.headers.get("location"), BASE + "/book-a/ch-1?x=1", "to the same address on https");
  is(await read.text(), "", "with nothing in the answer");
  const shared = await worker.fetch(new Request(PLAIN + "/r/" + TOKEN), env);
  is(shared.status === 301 && !shared.headers.get("set-cookie"), true, "a share link signs nobody in there");
  const typed = await worker.fetch(new Request(PLAIN + "/login", {
    method: "POST", body: new URLSearchParams({ password: "the-author-phrase" }) }), env);
  is(typed.status, 403, "a phrase posted in the clear is refused, the right one included");
  is(typed.headers.get("set-cookie"), null, "and opens no session");
  const local = await worker.fetch(new Request("http://localhost:8787/coiledguardian/"), env);
  is(local.status, 200, "a test server on this machine still answers over http");
}

console.log("only the author's phrase clears the wrong tries");
{
  const kept = new Map();
  const e = { ...env, GATED_DOCS: {
    get: async (k) => (kept.has(k) ? kept.get(k) : null),
    put: async (k, v) => { kept.set(k, v); },
    delete: async (k) => { kept.delete(k); },
  } };
  const attempt = async (ip, password) => (await worker.fetch(new Request(BASE + "/login", {
    method: "POST", headers: { "cf-connecting-ip": ip }, body: new URLSearchParams({ password }),
  }), e)).status;
  const wrong = async (ip, n) => { for (let i = 0; i < n; i++) await attempt(ip, "guess " + i); };

  // The delay each refusal costs is not what is measured here, and the clock is held so that no
  // attempt window can turn over halfway.
  const realTimeout = globalThis.setTimeout;
  const realNow = Date.now;
  const at = realNow();
  globalThis.setTimeout = (f) => realTimeout(f, 0);
  Date.now = () => at;
  try {
    await wrong("192.0.2.20", ATTEMPT_MAX - 1);
    is(await attempt("192.0.2.20", "nell-reader-phrase"), 303, "a reader signs in after wrong tries");
    is(await attempt("192.0.2.20", "one more guess"), 401, "the last try of the allowance is compared");
    is(await attempt("192.0.2.20", "the-author-phrase"), 429, "and the next is locked out, the sign-in between them or not");

    await wrong("192.0.2.21", ATTEMPT_MAX - 1);
    is(await attempt("192.0.2.21", "the-author-phrase"), 303, "the author signs in after wrong tries");
    await wrong("192.0.2.21", ATTEMPT_MAX - 1);
    is(await attempt("192.0.2.21", "the-author-phrase"), 303, "and his sign-in cleared the ones before it");
  } finally {
    globalThis.setTimeout = realTimeout;
    Date.now = realNow;
  }
}

console.log("the deploy script runs every self-test beside this one");
{
  const script = readFileSync(new URL("../deploy.ps1", import.meta.url), "utf8");
  for (const f of readdirSync(new URL(".", import.meta.url)).filter((n) => n.endsWith(".selftest.mjs"))) {
    is(script.includes("& node src/" + f + "\n"), true, f + " is run before a deploy");
  }
}

console.log("the comments carry no private fact");
{
  // This repository is public, so a comment states a rule and not the story behind it. The patterns
  // are general on purpose: naming what was once written here would write it here again. Each
  // comment is read as a whole, because a fact and its date can stand on different lines.
  const kin = new RegExp("\\b(?:" + ["mother", "mom", "mum", "father", "dad", "parents?", "grand[a-z]+", "sisters?",
    "brothers?", "wife", "husband", "sons?", "daughters?", "aunts?", "uncles?", "cousins?"].join("|") + ")\\b", "i");
  const numbered = /\b(?:book (?:one|two|three|four|five|six|seven|[0-9]+)|(?:first|second|third|fourth|next|later) book)\b/i;
  const dated = /\b20[0-9]{2}-[0-9]{2}-[0-9]{2}\b/;
  const commentsOf = (text, mark) => {
    const blocks = [];
    let open = false;
    for (const line of text.split(/\r?\n/)) {
      const own = line.match(mark === "#" ? /^\s*#\s?(.*)/ : /^\s*(?:\/\/|\/?\*+\/?)\s?(.*)/);
      const after = own ? null : line.match(mark === "#" ? /\s#\s(.*)/ : /\s\/\/\s(.*)/);
      if (own && open) blocks[blocks.length - 1] += " " + own[1];
      else if (own || after) blocks.push((own || after)[1]);
      open = !!(own || after);
    }
    return blocks;
  };
  const faults = (text, mark) => commentsOf(text, mark).filter((b) => kin.test(b) || (numbered.test(b) && dated.test(b)));
  is(faults("// a link his\n// cousin opened\ncode();", "//").length, 1, "a relation in a comment is caught");
  is(faults(["x(); ", " book three\n", " opened 2020-01-02"].join("//"), "//").length, 1, "as is a numbered book beside a date, across lines");
  is(faults("# book three\n$x = 1\n# 2020-01-02", "#").length, 0, "two comments with code between them are two");
  const here = new URL(".", import.meta.url);
  const sources = readdirSync(here).filter((n) => /\.m?js$/.test(n)).map((n) => [n, new URL(n, here), "//"]);
  for (const [name, url, mark] of [...sources, ["deploy.ps1", new URL("../deploy.ps1", here), "#"]]) {
    const text = readFileSync(url, "utf8");
    is(commentsOf(text, mark).length > 0, true, name + " has comments to read");
    is(faults(text, mark).length, 0, "and none names a relation, or a numbered book beside a date");
  }
}

console.log("what the sign-in form tells a screen reader");
{
  const post = async (e, ip) => {
    const r = await worker.fetch(new Request(BASE + "/login", {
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
  const out = (await get("/logout")).body;
  is(fieldOf(out).said, "Signed out.", "the field is described by the sign-out");
  is(fieldOf(out).wrong, false, "which says nothing against the phrase either");
  const plain = (await get("/")).body;
  is(fieldOf(plain).by, null, "with no message the field names none");
  is(fieldOf(plain).wrong, false, "and is not marked wrong");
  is(/<main>\s*<form [\s\S]*<\/form>\s*<\/main>/.test(plain), true, "the form sits in the page's main landmark");
  is((plain.match(/<h1[^>]*>([^<]*)<\/h1>/) || [])[1], "The Coiled Guardian", "and the page has a heading");
}

console.log(failed ? `\n${failed} failure(s)` : "\nselftest passed");
process.exit(failed ? 1 : 0);
