// worker.js: the gate in front of a private page set at /coiledguardian.
//
// The pages behind this gate are private and none of their content may reach this
// repository, which is public. Their bodies live in the GATED_DOCS key-value namespace,
// written by the owning project's own publish step, and are read back only after a session
// cookie validates. This file holds no phrase and no page.
//
// Same shape as workers/gated-docs, with one difference that matters: that Worker serves one
// document per prefix, and this one serves many pages under a single prefix. So the page is
// resolved from the rest of the path AFTER the session check rather than before it, and an
// unknown page under a valid session is a 404 rather than a hint that something is there.
//
// There is deliberately no assets binding. An assets binding serves static files before fetch()
// runs, and a gate that can be skipped by a path is not a gate.

import { ATTEMPT_MAX, callerOf, clearFailures, forgiveTry, lockedOut, recordFailure } from "./attempts.mjs";
import {
  roleFor, issueCookie, sessionRole, clearCookies, isAuthor, reviewerOf, reviewerThrough,
  matchesShare, shareLink, LINK_SLUG, LINK_TTL, isLinkSlug, newLinkRole, returningLink,
  loginPage, loginHeaders, docHeaders,
} from "./auth.js";

const BOOK = {
  prefix: "/coiledguardian",
  key: "coiled-guardian",          // signed into the cookie, so a session is book-scoped
  cookie: "coiled",
  title: "The Coiled Guardian",
  viewerSecret: "COILED_PASSWORD",
};

// One book-wide array of reading notes (comments and suggested edits), written by the
// annotation layer on the chapter pages. Manuscript-adjacent, so it lives beside the
// chapter bodies and never in this repository.
//
// The author's notes live under cg:notes. Since 2026-09-20 an invited outside reviewer writes
// to a key of their own, cg:review:<slug>, resolved from the signed session role and never
// from anything the client sends. Two properties follow from that and both are the point.
// Attribution cannot be wrong, because the key is the identity. And one reviewer never reads
// another, nor the author's own notes, so the readings stay independent: the value of an
// outside perspective is that it was not anchored on somebody else's.
const NOTES_KEY = "cg:notes";
const notesKeyFor = (role) => {
  const slug = reviewerOf(role);
  return slug ? "cg:review:" + slug : NOTES_KEY;
};

// Bar-raise 2026-09-24, security-02: the POST body was capped at 512 kilobytes on the wire,
// but nothing checked what was inside it, and nothing capped how many notes could pile up in
// the store across repeated posts. A note is small by nature: an id, the text or anchor it
// quotes, who wrote it, and the stamps around it. Anything shaped wrong is dropped before the
// merge rather than stored, the same way a note from the author's own store is already
// dropped on a reader session. NOTES_STORE_MAX bounds the store itself, per key, so an
// unbounded stream of posts cannot grow one key forever even where every single note is valid.
const NOTE_TEXT_MAX = 20000;   // one margin comment or quoted anchor, generous for anything typed by hand
const NOTE_FIELD_MAX = 300;    // who, at, ed: a name and stamps, never prose
const NOTES_STORE_MAX = 4000;  // notes per key; oldest by "at" are dropped first past this
// A chapter page posts its whole array, so the body has to hold a full store of ordinary notes:
// 4,000 at about 320 characters each is near 1.3 million. At 512 * 1024 the body would have been
// refused long before the count above was reached, with every later note left on its one device.
const NOTES_BODY_MAX = 4 * 1024 * 1024;  // characters

// What a note may hold (2026-12-31). The author's tools print a note's id, kind, chapter, and
// stamps into a line of a ledger he rules from, and sort every reader's notes by chapter and
// paragraph. A line break in one of those fields wrote a ruling nobody made, and a chapter that
// was not a number stopped the sort, so each field is held to the shape the page writes.
const NOTE_ID = /^[A-Za-z0-9-]{1,64}$/;
const NOTE_KINDS = new Set(["comment", "edit"]);
const NOTE_BOOK_MAX = 12;      // characters in bk, the book's segment, as MARK_BOOK has it
const CONTROL = /[\p{Cc}\u2028\u2029]/u;
const CONTROL_RUN = /[\p{Cc}\u2028\u2029]+/gu;

function isValidNote(n) {
  if (!n || typeof n !== "object" || Array.isArray(n)) return false;
  const str = (v, max) => v === undefined || (typeof v === "string" && v.length <= max);
  const plain = (v, max) => str(v, max) && !(v && CONTROL.test(v));
  const whole = (v, min) => v === undefined || (Number.isSafeInteger(v) && v >= min);
  return (n.id === undefined || (typeof n.id === "string" && NOTE_ID.test(n.id)))
    && (n.kind === undefined || NOTE_KINDS.has(n.kind))
    && plain(n.at, NOTE_FIELD_MAX) && plain(n.ed, NOTE_FIELD_MAX) && plain(n.bk, NOTE_BOOK_MAX)
    && whole(n.ch, 0) && whole(n.para, 0) && whole(n.off, -1)
    && str(n.who, NOTE_FIELD_MAX) && str(n.text, NOTE_TEXT_MAX) && str(n.anchor, NOTE_TEXT_MAX);
}

// Two things an honest reader can type by accident are mended here and never refused. The page
// cuts a name at forty characters, which can leave half an emoji, and half a character cannot be
// written to a file. A name pasted with a tab in it is still that reader's name.
const NOTE_STRINGS = ["who", "text", "anchor", "at", "ed", "bk"];
function mended(n) {
  const out = { ...n };
  for (const k of NOTE_STRINGS) if (out[k]) out[k] = out[k].toWellFormed();
  if (out.who) out.who = out.who.replace(CONTROL_RUN, " ");
  return out;
}

// A share link is made to be passed around, and whoever holds it can post (2026-12-31). A
// reader's note keeps the fields the page writes and no others, so nothing unread is stored. The
// author's session is left alone, because his tools add fields of their own to his notes.
const NOTE_KEPT = ["id", "bk", "ch", "para", "off", "anchor", "text", "kind", "at", "who", "ed"];
function readersNote(n) {
  const out = {};
  for (const k of NOTE_KEPT) if (n[k] !== undefined) out[k] = n[k];
  if (n.del) out.del = 1;
  if (n.rm) out.rm = 1;
  return out;
}

// A reader's post is far smaller than the author's full store: this holds about three thousand
// ordinary notes.
const READER_BODY_MAX = 1024 * 1024;     // characters
// Writes a reader's posts may cost, counted in memory by address and for this running copy of
// the Worker as a whole. The free plan stops at 1,000 writes a day for the account, which the
// author's own notes and the publish steps share. Each copy counts alone, so this slows a flood
// and does not end one: dropping the share link does that. The count is kept in this file and
// not in attempts.mjs, which is held byte for byte the same as the other gate's.
const READER_WRITES_AN_HOUR = 120;       // one address
const READER_WRITES_A_DAY = 400;         // one running copy, every reader together
// Space the same posts may take up (2026-12-31). A post of three-byte characters runs to three
// million bytes, and each new visit to the share link opens a key of its own, so the counts above
// alone let one copy store over a gigabyte in a day, the free plan's whole allowance. One copy now
// stores at most this many bytes of readers' notes in a day. What counts is how much a write makes
// the store grow: the page posts its whole array every time, and what is already stored costs
// nothing to send again.
const READER_BYTES_A_DAY = 50 * 1000 * 1000;   // one running copy, every reader together
const readerWrites = new Map();          // address to count; the day's limit keeps it small
let readerHour = 0, readerDay = 0, readerDayCount = 0, readerDayBytes = 0;

const storedBytes = (notes) => new TextEncoder().encode(JSON.stringify(notes)).length;

/* Count one write against this caller, and the bytes it adds to the store. Returns 0 when it may
 * go ahead, or the seconds until the count that stopped it starts again. Nothing here awaits, so
 * posts sent together each see the ones before them. */
function readerMustWait(req, grown) {
  const now = Math.floor(Date.now() / 1000);
  const hour = Math.floor(now / 3600), day = Math.floor(now / 86400);
  if (day !== readerDay) { readerDay = day; readerDayCount = 0; readerDayBytes = 0; }
  if (hour !== readerHour) { readerHour = hour; readerWrites.clear(); }
  const caller = callerOf(req.headers.get("cf-connecting-ip"));
  const n = readerWrites.get(caller) || 0;
  if (n >= READER_WRITES_AN_HOUR) return (hour + 1) * 3600 - now;
  if (readerDayCount >= READER_WRITES_A_DAY || readerDayBytes + grown > READER_BYTES_A_DAY) {
    return (day + 1) * 86400 - now;
  }
  readerWrites.set(caller, n + 1);
  readerDayCount++;
  readerDayBytes += grown;
  return 0;
}

// One read of a stored key, with the get and the parse told apart (bar-raise 2026-10-08,
// reliability-01 and data-integrity-02). A get that throws is a store outage, not an empty
// store: it fails the request with 503 and nothing is written. A key that is absent is a fresh
// store (null). A value that is there but does not parse is never read as empty either, because
// the next put would overwrite it; it logs the key and fails the request the same way.
class StoreUnavailable extends Error {}

// The get alone, for the pages and the author's script, which are not JSON, and for the marks,
// where a value that does not parse reads as an empty list because nothing here writes them back.
async function readRaw(env, key) {
  try { return await env.GATED_DOCS.get(key); } catch (err) {
    console.error(`[gate] coiled-guardian: read of ${key} failed: ${err && err.message}`);
    throw new StoreUnavailable(key);
  }
}

async function readStored(env, key) {
  const text = await readRaw(env, key);
  if (text === null || text === undefined) return null;
  try { return JSON.parse(text); } catch {
    console.error(`[gate] coiled-guardian: stored value at ${key} does not parse; refusing to overwrite it`);
    throw new StoreUnavailable(key);
  }
}

// Every write of the notes and the verdicts. A put that throws (the day's write allowance spent,
// or one key written twice within a second) is the same outage as a get that throws, so it logs
// the key and answers 503 with a time to try again. The sender keeps its copy until a post is
// answered ok.
async function putStored(env, key, value) {
  try { await env.GATED_DOCS.put(key, JSON.stringify(value)); } catch (err) {
    console.error(`[gate] coiled-guardian: write of ${key} failed: ${err && err.message}`);
    throw new StoreUnavailable(key);
  }
}

// A dated copy of the author's notes and answers, so a wrong write can be put back by hand. The
// first write of a day, in universal time, keeps the value it is about to replace under
// cg:copy:<notes or verdicts>:<date> for thirty days, and every later write that day leaves that
// copy alone. It is taken before the second read of a post, so the gap between that read and the
// write is no wider for it. No route serves such a key. Readers' stores are not copied, because a
// visitor can make any number of them. A copy that fails is logged, and the post goes on without
// it.
const COPY_TTL = 30 * 24 * 60 * 60;      // seconds
const copied = new Map();                // the last copy this running copy of the Worker knows of
async function keepCopy(env, name, was) {
  if (was === null || was === undefined) return;
  const key = "cg:copy:" + name + ":" + new Date(Date.now()).toISOString().slice(0, 10);
  // Remembered here as well as read, because a read can go on answering "absent" for a minute
  // after the key is written, and a second copy would hold the value the first one guards against.
  if (copied.get(name) === key) return;
  try {
    if ((await env.GATED_DOCS.get(key)) === null) {
      await env.GATED_DOCS.put(key, JSON.stringify(was), { expirationTtl: COPY_TTL });
    }
    copied.set(name, key);
  } catch (err) {
    console.error(`[gate] coiled-guardian: copy to ${key} failed: ${err && err.message}`);
  }
}

// Stored as { v, notes } since the reliability-01 optimistic-concurrency fix
// (2026-09-03/04); a bare array is the pre-fix shape and reads as v 0 so an old
// stored value keeps working without a migration step. `was` is the value as it was stored, null
// when there was none, for the dated copy above.
async function readNotesStore(env, key = NOTES_KEY) {
  const raw = await readStored(env, key);
  if (Array.isArray(raw)) return { v: 0, notes: raw, was: raw };
  if (raw && typeof raw === "object" && Array.isArray(raw.notes)) {
    return { v: Number.isInteger(raw.v) ? raw.v : 0, notes: raw.notes, was: raw };
  }
  return { v: 0, notes: [], was: raw };
}

// Paths that answer the author's session alone. The publish step may write one script and, beside
// a chapter, a small array of records. The script tag is added to a chapter page only on its way
// to that session, so the page any reader is served is byte for byte the page the publish step
// wrote. For every other session these paths do not exist: a request for one falls through and is
// answered exactly as any unknown path is, the password form for a bounded reader and a plain 404
// for the all-true one.
//
// What the session posts back is kept as one small record per id, the later stamp winning, so the
// same answers stand on every device. An id is <book>:<chapter>:<hex>, where the book is the
// segment of its keys, and the bare prefix is written "one".
const AUTHOR_JS_KEY = "cg:author-js";
const AUTHOR_TAG = '<script src="' + BOOK.prefix + '/api/author.js"></script>';
const VERDICTS_KEY = "cg:verdicts";
const MARK_BOOK = /^[a-z0-9]{1,12}$/;
const MARK_CHAPTER = /^[1-9][0-9]{0,2}$/;
const MARK_ID = /^[a-z0-9]{1,12}:[1-9][0-9]{0,2}:[a-f0-9]{6,16}$/;
const VERDICT_WORDS = new Set(["", "agree", "disagree", "approve", "deny"]);
const VERDICT_STAMP_MAX = 40;
const VERDICTS_MAX = 20000;    // records in the store; oldest by "at" are dropped first past this
const CHAPTER_KEY = /(?:^|:)ch-[1-9][0-9]{0,2}$/;

// "one" stands for the bare prefix. The reader stores live under cg:review:, so that segment is
// never a book here.
const marksKey = (book, chapter) =>
  "cg:" + (book === "one" ? "" : book + ":") + "marks-ch-" + chapter;

async function readVerdicts(env) {
  const raw = await readStored(env, VERDICTS_KEY);
  const ok = raw && typeof raw === "object" && raw.verdicts && typeof raw.verdicts === "object"
    && !Array.isArray(raw.verdicts);
  return { v: ok && Number.isInteger(raw.v) ? raw.v : 0, verdicts: ok ? raw.verdicts : {}, was: raw };
}

// Only records shaped like a verdict are kept: a mark id, one of the five words, a stamp.
function cleanVerdicts(sent) {
  const out = {};
  if (!sent || typeof sent !== "object" || Array.isArray(sent)) return out;
  for (const [id, r] of Object.entries(sent)) {
    if (!MARK_ID.test(id) || !r || typeof r !== "object" || Array.isArray(r)) continue;
    if (typeof r.v !== "string" || !VERDICT_WORDS.has(r.v)) continue;
    if (typeof r.at !== "string" || !r.at || r.at.length > VERDICT_STAMP_MAX) continue;
    out[id] = { v: r.v, at: r.at };
  }
  return out;
}

// Every page this Worker will serve. The index maps by name; chapters map by a bounded numeric
// pattern, so a chapter needs no edit here to be served. Only chapter-shaped keys can ever be
// served, so nothing else sitting in the shared namespace is reachable, and a chapter link the
// index does not carry resolves to a key the publish step never wrote, which lands on the page
// that says so.
//
// `through` bounds a reader to the span they were invited to read: the index they get is the
// one the publish step wrote for that span, and a chapter past it resolves to nothing, exactly
// as a chapter that has not been published does. Null means no bound, which is the author and
// the one invitation that says `"all": true`. Everything else is bounded, including a mistyped
// invitation, because auth.js defaults the span closed. If the bounded index has not been
// published there is no fallback to the full one: the reader gets a page that says it is not ready
// yet and nothing more. The key that is missing ends in the reader's own span, so it goes to the
// log and to the author's page, never to a reader's.
//
// /print is a page set for paper. It carries every chapter's text, so it is bounded exactly as
// the contents page is: a bounded reader gets the print page written for their span,
// cg:print-r<through>, and never the full one, with the same no-fallback refusal.
//
// Every book lives at /coiledguardian/<its slug>. The slugs are not in this file, because this
// repository is public and the pages are not. The owning project's publish step writes the address
// table into the store beside the pages, under cg:books:
//
//   { "home": "<slug>", "books": [ { "slug": "<slug>", "keys": "cg:" }, ... ] }
//
// so an address moves with the next publish and needs no deploy. The keys never follow it, so a
// note, a reader span or a page already in the store stays where it is.
//
// The table names addresses and nothing more. Who reads what stays in this file: the reader
// spans and the share link belong to the pages at the bare cg: prefix, and any other entry opens
// only to a session with no bound. A path into a book other than the one readers are invited to
// answers a bounded reader the way a chapter past their span does: the plain password form, which
// says nothing about what stands behind it. An entry the gate cannot use, with a reserved slug or
// keys outside the page prefixes, is dropped rather than served.
const SITE_KEY = "cg:books";
const SPAN_KEYS = "cg:";
const SLUG_OK = /^[a-z0-9][a-z0-9-]{0,39}$/;
const KEYS_OK = /^cg:(?:[a-z0-9]+:)?$/;
const RESERVED = new Set(["login", "logout", "r", "api", "print", "review", "notes"]);

async function readSite(env) {
  const raw = await readStored(env, SITE_KEY);
  const books = (raw && Array.isArray(raw.books) ? raw.books : []).filter((b) =>
    b && typeof b.slug === "string" && typeof b.keys === "string" && SLUG_OK.test(b.slug)
    && !RESERVED.has(b.slug) && !/^ch-/.test(b.slug) && KEYS_OK.test(b.keys)
    && b.keys !== "cg:review:");
  const home = books.find((b) => b.slug === (raw && raw.home))
    || books.find((b) => b.keys === SPAN_KEYS) || null;
  return { books, home };
}

// The addresses served before the table. Anybody allowed the page is sent on to where it lives
// now. A bounded reader asking for a page that is not theirs gets the password form and never the
// redirect, whose Location would name an address they were not invited to.
const FORMER_ONE = /^\/(print|ch-[1-9][0-9]{0,2})$/;

// The addresses as they were before the table, kept for the one moment the store has no table:
// between this gate's deploy and the first publish that writes one. They hold the same bounds, so
// the order of the deploy and the publish costs nothing.
const formerKey = (rest, through) => {
  if (rest === "" || rest === "/") return through ? "cg:index-r" + through : "cg:index";
  if (rest === "/print") return through ? "cg:print-r" + through : "cg:print";
  const two = /^\/two(\/.*)?$/.exec(rest);
  if (two) {
    if (through) return null;
    const sub = two[1] || "";
    if (sub === "" || sub === "/") return "cg:two:index";
    if (sub === "/print") return "cg:two:print";
    const t = /^\/ch-([1-9][0-9]{0,2})$/.exec(sub);
    return t ? "cg:two:ch-" + t[1] : null;
  }
  const m = /^\/ch-([1-9][0-9]{0,2})$/.exec(rest);
  if (!m) return null;
  if (through && Number(m[1]) > through) return null;
  return "cg:ch-" + m[1];
};

const pageKey = (rest, through, books) => {
  const m = /^\/([a-z0-9-]+)(\/.*)?$/.exec(rest);
  const book = m && books.find((b) => b.slug === m[1]);
  if (!book) return null;
  if (through && book.keys !== SPAN_KEYS) return null;
  const sub = m[2] || "";
  if (sub === "" || sub === "/") return book.keys + (through ? "index-r" + through : "index");
  if (sub === "/print") return book.keys + (through ? "print-r" + through : "print");
  const c = /^\/ch-([1-9][0-9]{0,2})$/.exec(sub);
  if (!c) return null;
  if (through && Number(c[1]) > through) return null;
  return book.keys + "ch-" + c[1];
};

// A header given as an array is appended once per value, which is how a sign-out clears both
// session cookies in one response.
const html = (body, status = 200, headers = {}) => {
  const h = new Headers();
  for (const [k, v] of Object.entries(headers)) {
    if (Array.isArray(v)) v.forEach((x) => h.append(k, x));
    else h.set(k, v);
  }
  return new Response(body, { status, headers: h });
};

// A plain http address sends whatever is typed in the clear, so nothing is answered there. A read
// goes to the same address on https, and anything else is refused outright, so a phrase sent in
// the clear is never compared. A test server on this machine's own address is let through; one that
// carries the site's name (wrangler dev with these routes) needs --upstream-protocol https.
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
function plainHttp(request, url) {
  if (url.protocol !== "http:" || LOCAL_HOSTS.has(url.hostname)) return null;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return html("This address only answers over https.", 403, loginHeaders({ "content-type": "text/plain; charset=utf-8" }));
  }
  const to = new URL(url);
  to.protocol = "https:";
  to.port = "";
  return html("", 301, loginHeaders({ location: to.href }));
}

// A redirect inside the gate, never cached, so an address can move again.
const moved = (to) => html("", 302, docHeaders({ location: BOOK.prefix + to }));

// Signed in and there is nothing to serve: the publish step has not run, or it wrote under a
// different key. Said plainly rather than as a 404, because a 404 here would read as a wrong link
// and send somebody looking in the wrong place. Only the author is shown the key, because a bounded
// reader's key ends in their span and nothing else in the gate tells a reader that a span exists.
function notPublished(key, role) {
  console.error("GATED_DOCS has no body under key " + key);
  if (!isAuthor(role)) {
    return html(
      `<!doctype html><meta charset="utf-8"><title>Not ready yet</title>` +
      `<body style="font:16px/1.6 system-ui;padding:48px;max-width:60ch">` +
      `<h1>Not ready yet</h1><p>This page is not ready yet. Try again later.</p></body>`,
      503, docHeaders()
    );
  }
  return html(
    `<!doctype html><meta charset="utf-8"><title>Not published</title>` +
    `<body style="font:16px/1.6 system-ui;padding:48px;max-width:60ch">` +
    `<h1>Not published yet</h1><p>You are signed in, but nothing has been published under ` +
    `<code>${key}</code>. The book's publish step writes it; run that and reload.</p></body>`,
    503, docHeaders()
  );
}

// Two handlers on one object, named rather than reached through `this`, so the gate never
// depends on how the runtime binds a method call.
const handlers = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const plain = plainHttp(request, url);
    if (plain) return plain;
    const path = url.pathname.replace(/\/+$/, "") || "/";

    // The route should make this unreachable. If a route is ever widened by accident, refuse
    // rather than fall through to something that might serve content.
    if (path !== BOOK.prefix && !path.startsWith(BOOK.prefix + "/")) {
      return html("Not found", 404, docHeaders());
    }

    const rest = path.slice(BOOK.prefix.length);

    // Build stamp: deploy.ps1 passes BUILD_HASH, a hash of this source. No secret, no session,
    // so scripts/check-dashboard-live.ps1 can ask whether the deployed Worker carries the
    // current code.
    if (rest === "/version" && request.method === "GET") {
      return new Response(JSON.stringify({ build: env.BUILD_HASH || "unstamped" }), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }

    // The author's way back in from anywhere, whatever session the browser already holds: by
    // this address, or from any chapter past a bounded reader's span, which answers with the same
    // form.
    if (rest === "/login" && request.method === "GET") {
      return html(loginPage(BOOK), 200, loginHeaders());
    }

    if (rest === "/login" && request.method === "POST") {
      // security-03, same as the sibling gate: the delay below was the whole of
      // the defence, so a run from one address could keep guessing all day with
      // nothing recording it. A locked-out caller never reaches the comparison.
      if (await lockedOut(env.GATED_DOCS, "cg", request)) {
        await new Promise((r) => setTimeout(r, 600));
        return html(loginPage(BOOK, "Too many attempts. Try again shortly."), 429, loginHeaders());
      }
      const form = await request.formData().catch(() => null);
      const role = form ? await roleFor(form.get("password"), BOOK, env) : null;
      if (role) {
        // Only the author's phrase clears the count. A reader's takes back its own try and
        // leaves the wrong ones, or a reader could wipe the count between guesses at his.
        if (isAuthor(role)) await clearFailures(env.GATED_DOCS, "cg", request);
        else forgiveTry("cg", request);
        return html("", 303, {
          ...loginHeaders(),
          location: BOOK.prefix + "/",
          "set-cookie": await issueCookie(BOOK, role, env),
        });
      }
      // Blunt brute-force cost, the same as the other gate. The counter above is
      // the state; this is still the per-try price underneath it.
      const nAttempts = await recordFailure(env.GATED_DOCS, "cg", request);
      if (nAttempts >= ATTEMPT_MAX) {
        console.warn(`[gate] coiled-guardian: ${nAttempts} wrong passwords from one address; locked out`);
      }
      await new Promise((r) => setTimeout(r, 600));
      return html(loginPage(BOOK, "Incorrect password."), 401, loginHeaders());
    }

    // The share link, added 2026-09-20 on Kane's ask for something he can paste into a message
    // without also sending a phrase. The token in the path is the whole credential, so it is
    // long enough not to be guessed, compared through digests, and it buys the same bounded
    // reader session a phrase would. The reader is then an ordinary r:link session and every
    // rule below applies to them unchanged: the span, the notes key, the refusals.
    //
    // The session lasts thirty days rather than twelve hours, because a link reader has no
    // phrase to fall back on when one runs out. Landing them on a password form they cannot
    // answer is how a shared link gets reported as broken.
    const share = /^\/r\/([A-Za-z0-9_-]{24,128})$/.exec(rest);
    //
    // The link writes only the reader cookie, and never for a browser that already holds the
    // author's session (Kane, 2026-09-21): opening his own link to see what his readers see
    // used to replace his session with theirs and bound him as a reader.
    //
    // Each browser gets a link slug of its own, so one link reader never reads another's notes.
    // A browser that already holds one keeps it, so reopening the link keeps a reader's notes
    // where they were. A reader who signed in with a phrase of their own keeps that session
    // when it reaches as far as the link does, and their notes stay under their own key. One
    // invited to fewer chapters still gets the link's session.
    //
    // A browser whose link session has run out is given a new one under the slug it had, so its
    // notes stay one store however long the reader was away. One whose link session is still live
    // is sent its own slug again, because a cookie set before the gate asked browsers to keep it
    // longer is dropped on day thirty, and the slug goes with it. That starts the thirty days
    // over, which grants nothing new: the link has already matched, and it gives the same session
    // to anyone.
    if (share) {
      if (await matchesShare(share[1], env)) {
        const headers = { ...loginHeaders(), location: BOOK.prefix + "/" };
        const held = await sessionRole(request, BOOK, env);
        const slug = reviewerOf(held);
        const span = reviewerThrough(held, env);
        const ownLink = isLinkSlug(slug) && slug !== LINK_SLUG;
        const keeps = isAuthor(held) || (slug && !isLinkSlug(slug)
          && (span === null || span >= shareLink(env).through));
        if (!keeps) {
          const back = ownLink ? held : (held ? null : await returningLink(request, BOOK, env));
          headers["set-cookie"] = await issueCookie(BOOK, back || newLinkRole(), env, LINK_TTL);
        }
        return html("", 303, headers);
      }
      // The same delay a wrong phrase costs, and the same page, so a wrong token cannot be
      // told from a dropped one or from a path that was never a link at all.
      await new Promise((r) => setTimeout(r, 600));
      return html(loginPage(BOOK), 200, loginHeaders());
    }

    if (rest === "/logout") {
      return html(loginPage(BOOK, "Signed out."), 200, {
        ...loginHeaders(),
        "set-cookie": clearCookies(BOOK),
      });
    }

    // --- the gate: nothing below here runs without a valid session ---
    let role = await sessionRole(request, BOOK, env);
    if (!role) return html(loginPage(BOOK), 200, loginHeaders());

    // A link session minted before every browser had a slug of its own carries the bare shared
    // slug. It is reissued one of its own here, on whatever it asked for, so from this request on
    // it reads and writes only its own notes.
    let reissue = null;
    if (role === "r:" + LINK_SLUG) {
      role = newLinkRole();
      reissue = await issueCookie(BOOK, role, env, LINK_TTL);
    }
    let res;
    try { res = await handlers.serve(request, env, role, rest); } catch (err) {
      if (!(err instanceof StoreUnavailable)) throw err;
      return html("Temporarily unavailable", 503, docHeaders({ "retry-after": "5" }));
    }
    if (reissue) res.headers.append("set-cookie", reissue);
    return res;
  },

  async serve(request, env, role, rest) {

    // The author-only paths. Each branch opens only on the author's session, so for anyone else
    // these paths are unknown ones.
    if (rest === "/api/author.js" && isAuthor(role) && request.method === "GET") {
      const js = (await readRaw(env, AUTHOR_JS_KEY)) || "";
      return html(js, 200, docHeaders({ "content-type": "text/javascript; charset=utf-8" }));
    }
    if (rest === "/api/marks" && isAuthor(role)) {
      const jsonHeaders = docHeaders({ "content-type": "application/json; charset=utf-8" });
      if (request.method === "GET") {
        const q = new URL(request.url).searchParams;
        const book = q.get("b") || "", chapter = q.get("c") || "";
        if (!MARK_BOOK.test(book) || book === "review" || !MARK_CHAPTER.test(chapter)) {
          return html('{"error":"which chapter"}', 400, jsonHeaders);
        }
        const stored = await readRaw(env, marksKey(book, chapter));
        let marks;
        try { marks = JSON.parse(stored); } catch { marks = null; }
        if (!Array.isArray(marks)) marks = [];
        const all = (await readVerdicts(env)).verdicts;
        const mine = book + ":" + chapter + ":";
        const verdicts = {};
        for (const id of Object.keys(all)) if (id.startsWith(mine)) verdicts[id] = all[id];
        return html(JSON.stringify({ marks, verdicts }), 200, jsonHeaders);
      }
      if (request.method === "POST") {
        const text = await request.text();
        if (text.length > 64 * 1024) return html('{"error":"too large"}', 413, jsonHeaders);
        let sent;
        try { sent = JSON.parse(text); } catch { sent = null; }
        if (!sent || typeof sent !== "object" || Array.isArray(sent)) {
          return html('{"error":"expected an object"}', 400, jsonHeaders);
        }
        const incoming = cleanVerdicts(sent.verdicts);
        // The later stamp wins, per mark, whichever device sent it. The same read, fold, read
        // again and put as the notes store, for the same reason: no compare-and-swap here.
        const foldOnto = (cur) => {
          const out = { ...cur };
          for (const [id, r] of Object.entries(incoming)) {
            if (!out[id] || (out[id].at || "") < r.at) out[id] = r;
          }
          const ids = Object.keys(out);
          if (ids.length > VERDICTS_MAX) {
            ids.sort((a, b) => ((out[a].at || "") < (out[b].at || "") ? -1 : 1));
            for (const id of ids.slice(0, ids.length - VERDICTS_MAX)) delete out[id];
          }
          return out;
        };
        let result = null;
        for (let attempt = 0; attempt < 5 && !result; attempt++) {
          const before = await readVerdicts(env);
          const folded = foldOnto(before.verdicts);
          await keepCopy(env, "verdicts", before.was);
          const after = await readVerdicts(env);
          if (after.v !== before.v) continue;
          await putStored(env, VERDICTS_KEY, { v: after.v + 1, verdicts: folded });
          result = folded;
        }
        if (!result) {
          const before = await readVerdicts(env);
          result = foldOnto(before.verdicts);
          await putStored(env, VERDICTS_KEY, { v: before.v + 1, verdicts: result });
        }
        return html(JSON.stringify({ ok: true, count: Object.keys(result).length }), 200, jsonHeaders);
      }
      return html("Method Not Allowed", 405, docHeaders());
    }

    // The notes store, added 2026-08-29. The annotation layer used to keep its notes in each
    // device's localStorage alone, so a note made on the phone was invisible at the desk and
    // invisible to the sessions that apply the edits. The chapter pages now sync the whole
    // array through here (merge on the client, store whole). Behind the session on purpose:
    // the notes quote the manuscript. The cookie is SameSite=Lax, which a browser never sends
    // on a cross-site POST, so another site's form arrives bare and stops at the login wall.
    if (rest === "/api/notes") {
      const jsonHeaders = docHeaders({ "content-type": "application/json; charset=utf-8" });
      const notesKey = notesKeyFor(role);
      // A reader's store never holds or shows the author's notes (Kane, 2026-09-22). His own
      // phone, sitting on the share link, once posted its whole store of his notes into the
      // link's key, where every link reader's page would have listed them. So on a reader
      // session every note whose id the author's store carries is dropped on the way in and
      // filtered on the way out, whatever a device sends.
      const authorIds = reviewerOf(role)
        ? new Set((await readNotesStore(env, NOTES_KEY)).notes.map((n) => n && n.id).filter(Boolean))
        : null;
      const notTheAuthors = (n) => !authorIds || !(n && n.id && authorIds.has(n.id));
      if (request.method === "GET") {
        const stored = await readNotesStore(env, notesKey);
        return html(JSON.stringify(stored.notes.filter(notTheAuthors)), 200, jsonHeaders);
      }
      if (request.method === "POST") {
        const text = await request.text();
        if (text.length > (authorIds ? READER_BODY_MAX : NOTES_BODY_MAX)) return html('{"error":"too large"}', 413, jsonHeaders);
        let notes;
        try { notes = JSON.parse(text); } catch { notes = null; }
        if (!Array.isArray(notes)) return html('{"error":"expected an array"}', 400, jsonHeaders);
        notes = notes.filter(notTheAuthors);
        // A note dropped for its shape or its length is named in the answer, so a page can tell
        // that it was not saved. One dropped as the author's is not named. The log gets the count
        // alone, and an id that is itself misshapen is counted there and not sent back.
        // A reader's note has to have an id, because one without is stored again on every post.
        const good = (n) => isValidNote(n) && (!authorIds || n.id !== undefined);
        const bad = notes.filter((n) => !good(n));
        const refused = bad.map((n) => n && n.id)
          .filter((id) => typeof id === "string" && NOTE_ID.test(id));
        if (bad.length) console.warn(`[gate] coiled-guardian: ${bad.length} misshapen or over-long note(s) refused`);
        notes = notes.filter(good).map(mended);
        if (authorIds) notes = notes.map(readersNote);

        // Merge, never overwrite (2026-08-29, the night a refresh appeared to eat
        // annotations). A client posts its whole array, but another device or the
        // session tooling may have written since that client last read, so the store's
        // copy is folded in: union by id, a delete anywhere wins everywhere, and the
        // copy that still carries its text beats a stripped one. Notes without ids
        // (there should be none) are kept rather than dropped.
        const NOTE_PLACE = ["bk", "ch", "para", "off", "anchor"];
        const fold = (byId, loose, n) => {
          if (!n || typeof n !== "object") return;
          if (!n.id) { loose.push(n); return; }
          const prev = byId.get(n.id);
          if (!prev) { byId.set(n.id, n); return; }
          const del = prev.del || n.del ? 1 : 0;
          // A note amended in its margin card carries ed, the moment of its last edit (Kane,
          // 2026-09-24). The copy with the later ed wins the text, so a device still holding
          // the words from before the edit cannot post them back over it. When the stamps
          // tie, or neither copy has one, the store keeps the copy it holds. The incoming copy
          // used to win a tie, so a stale tab that had taken the later stamp from the store and
          // kept its own chapter number could post a moved note back to its old place.
          // The later copy also decides where the note stands, so a place field it does not carry
          // is dropped rather than left over from the loser.
          const texted = (x) => !!(x.text || x.anchor);
          const texty = !texted(n) ? prev : !texted(prev) ? n
            : (n.ed || "") > (prev.ed || "") ? n : prev;
          const kept = { ...prev, ...texty };
          for (const k of NOTE_PLACE) if (!(k in texty)) delete kept[k];
          // rm marks a note the reader deleted, as against one a session resolved; the margin
          // hides the first and shows the second as applied. Like del, it wins everywhere.
          if (prev.rm || n.rm) kept.rm = 1; else delete kept.rm;
          // A self-declared name survives the fold whichever copy carries it. Readers coming in
          // on one shared link have nothing else telling them apart, so losing it here would put
          // two people's notes into one anonymous pile.
          const who = prev.who || n.who;
          if (who) kept.who = who; else delete kept.who;
          if (del) kept.del = 1; else delete kept.del;
          byId.set(n.id, kept);
        };
        const mergeOnto = (cur) => {
          const byId = new Map();
          const loose = [];
          cur.filter(notTheAuthors).forEach((n) => fold(byId, loose, n));
          notes.forEach((n) => fold(byId, loose, n));
          const merged = [...byId.values()].concat(loose)
            .sort((a, b) => ((a.at || "") < (b.at || "") ? -1 : (a.at || "") > (b.at || "") ? 1 : 0));
          // Cap the store so it cannot grow forever across repeated posts. Sorted ascending
          // by "at" above, so the slice below keeps the newest NOTES_STORE_MAX and drops the
          // oldest first; a note with no "at" sorts first and is the first dropped too.
          return merged.length > NOTES_STORE_MAX ? merged.slice(merged.length - NOTES_STORE_MAX) : merged;
        };

        // Optimistic-concurrency check (bar-raise 2026-09-03, reliability-01). Workers KV
        // has no compare-and-swap, so this cannot be made airtight the way a database
        // transaction would be, but a bare get-then-put left the whole merge computation
        // as the race window: two interleaved writes could each read the same "cur" and
        // the second put would still silently drop whatever the first one added. Storing
        // a version alongside the notes and re-reading it right before the put narrows
        // that window to the read-put gap, and retries the merge against whatever landed
        // in between rather than clobbering it.
        //
        // A post that changes nothing is answered without a write, and a reader's first write is
        // counted before it is made. The count is once for a post, however often it is retried.
        const same = (merged, held) => JSON.stringify(merged) === JSON.stringify(held);
        let counted = !authorIds;
        const mustWait = (merged, held) => {
          if (counted) return 0;
          counted = true;
          return readerMustWait(request, Math.max(0, storedBytes(merged) - storedBytes(held)));
        };
        const tooMany = (wait) => html('{"error":"too many"}', 429, { ...jsonHeaders, "retry-after": String(wait) });
        let result = null;
        for (let attempt = 0; attempt < 5 && !result; attempt++) {
          const before = await readNotesStore(env, notesKey);
          const merged = mergeOnto(before.notes);
          if (same(merged, before.notes)) { result = merged; break; }
          if (isAuthor(role)) await keepCopy(env, "notes", before.was);
          const after = await readNotesStore(env, notesKey);
          if (after.v !== before.v) continue;   // something else wrote between our two reads; retry
          const wait = mustWait(merged, before.notes);
          if (wait) return tooMany(wait);
          const nextV = after.v + 1;
          await putStored(env, notesKey, { v: nextV, notes: merged });
          result = merged;
        }
        if (!result) {
          // Every attempt raced with another writer. Fold onto whatever is live now and
          // write it anyway rather than dropping the client's notes entirely; this is the
          // one case left where two truly simultaneous writes can still interleave.
          const before = await readNotesStore(env, notesKey);
          result = mergeOnto(before.notes);
          if (!same(result, before.notes)) {
            const wait = mustWait(result, before.notes);
            if (wait) return tooMany(wait);
            await putStored(env, notesKey, { v: before.v + 1, notes: result });
          }
        }
        return html(JSON.stringify({ ok: true, count: result.length, refused }), 200, jsonHeaders);
      }
      return html("Method Not Allowed", 405, docHeaders());
    }

    if (request.method !== "GET") return html("Method Not Allowed", 405, loginHeaders());

    const through = reviewerThrough(role, env);
    const site = await readSite(env);
    if (!site.home) {
      const key = formerKey(rest, through);
      if (!key) {
        return through ? html(loginPage(BOOK), 200, loginHeaders()) : html("Not found", 404, docHeaders());
      }
      const body = await readRaw(env, key);
      return body ? html(body, 200, docHeaders()) : notPublished(key, role);
    }

    // The bare prefix is the home book's contents page, and the addresses from before the table
    // land where their page lives now. A bounded reader always lands on the book they were invited
    // to, whatever the table calls home, so no redirect ever names another address to them.
    const one = site.books.find((b) => b.keys === SPAN_KEYS);
    if (rest === "" || rest === "/") {
      const land = through ? one : site.home;
      return land ? moved("/" + land.slug + "/") : html(loginPage(BOOK), 200, loginHeaders());
    }
    if (one && FORMER_ONE.test(rest)) return moved("/" + one.slug + rest);

    const key = pageKey(rest, through, site.books);
    if (!key) {
      // A chapter past a bounded reader's span answers with the plain password form and nothing
      // else. Every path a bounded reader may not have gets the same form, whether the page is
      // written or not, so the answer cannot be used to count what lies past the span or to find
      // a page by its name. It is also the author's door: signed in there, every chapter opens,
      // and no reader credential can take that away.
      if (through) return html(loginPage(BOOK), 200, loginHeaders());
      // An address from before the table is the segment of the book's keys.
      const m = /^\/([a-z0-9]+)(\/.*)?$/.exec(rest);
      const was = m && site.books.find((b) => b.keys === "cg:" + m[1] + ":");
      if (was) return moved("/" + was.slug + (m[2] || "/"));
      return html("Not found", 404, docHeaders());
    }

    const body = await readRaw(env, key);
    if (!body) return notPublished(key, role);

    // The author's chapter page carries the script tag, added here and nowhere else.
    // Every other session gets the stored page untouched.
    if (isAuthor(role) && CHAPTER_KEY.test(key)) {
      const at = body.lastIndexOf("</body>");
      if (at >= 0) return html(body.slice(0, at) + AUTHOR_TAG + body.slice(at), 200, docHeaders());
    }

    return html(body, 200, docHeaders());
  },
};

export default handlers;
