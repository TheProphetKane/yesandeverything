// Self-test: the beer board page keeps every vote through a dropped connection, a second phone, and
// a second copy of itself, and its offline worker opens the page when the site cannot.
//
//   node scripts/family-pages.selftest.mjs
//
// The page's own script runs here against a fake page and a fake clock. The board behind it is the
// Worker's own beerApply and beerLibApply, so the two are held to the same rules, and nothing touches
// the network.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { beerApply, beerFresh, beerLibApply, BEER_ADMIN_OPS, BEER_DELETE_OPS, BEER_LIB_OPS } from "../workers/family-votes/src/worker.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "goldens-guzzlers/index.html"), "utf8");
const swSource = readFileSync(join(root, "goldens-guzzlers/sw.js"), "utf8");
// The Worker's own pattern for a change's id, read from its source because the Worker does not export it.
const workerSource = readFileSync(join(root, "workers/family-votes/src/worker.js"), "utf8");
const opIdPattern = /^(?:export )?const BEER_OP_ID = \/(.+)\/;$/m.exec(workerSource);
if (!opIdPattern) throw new Error("the Worker no longer names its pattern for a change's id the way this test expects");
const BEER_OP_ID = new RegExp(opIdPattern[1]);

let failed = 0, checks = 0;
const check = (ok, what) => { checks++; if (!ok) { failed++; console.log("  FAIL  " + what); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r)); };
const plain = x => JSON.parse(JSON.stringify(x));

// The page's script, with a handle on the functions a tap would reach.
const start = html.lastIndexOf("<script>") + "<script>".length;
const script = html.slice(start, html.indexOf("</script>", start)).trimEnd();
if (!script.endsWith("})();")) throw new Error("the board's script no longer ends the way this test expects");
const SCRIPT = script.slice(0, -"})();".length) + `
  globalThis.gg = { UI, LOG, ROSTER, adopt, doVote, newPour, startEdit, saveEdit, saveLogEdit, loadLibrary, poll, renderLog, toggleBringBack, send, setFocus, checkBuild, dropAdmin, isAdmin, removeFromStash, addToStash, uploadPhoto, unlockAdmin, readLabel, searchByPicture,
    get S() { return S; }, get outbox() { return outbox; } };
})();`;

const pour = (id, n, more = {}) => ({ id, n, puller: "Mike", votes: {}, guesses: {}, revealed: false, name: "", brewery: "", style: "", provider: "", ...more });
const beer = (id, n, more = {}) => pour(id, n, { revealed: true, name: "Beer " + n, brewery: "Maker", style: "Pilsner", provider: "Bill", ...more });
const night = (pours, more = {}) => ({ ...beerFresh(), year: 2026, rev: 1, pours, ...more });

// The board every phone shares: beerApply and beerLibApply behind the same answers the Worker gives.
// The admin's key is only looked for, never checked, because the keys in these cases are made up.
const makeBoard = (board, library = null) => {
  const server = {
    board, library: library || { boards: {}, marks: { bringBack: {} }, stash: [] }, libRev: 0, seen: new Set(), posts: [], reads: 0, now: Date.parse("2026-11-26T20:00:00Z"),
    state: () => ({ board: plain(server.board), year: server.board.year, years: [...new Set([2026, server.board.year])], libRev: server.libRev }),
    lists: () => { const { year, years, libRev } = server.state(); return { ...plain(server.library), year, years, libRev }; },
    // What the Worker asks of a request before the board sees it.
    receive(init) {
      if (!(new Headers(init.headers).get("content-type") || "").includes("application/json")) return [415, { error: "Send the change as JSON." }];
      const op = JSON.parse(init.body);
      if (op.opId !== undefined && !(typeof op.opId === "string" && BEER_OP_ID.test(op.opId))) return [400, { error: "That change could not be read." }];
      return server.post(op);
    },
    apply(op) { const out = beerApply(server.board, op, server.now); if (out.error) throw new Error(out.error); server.board = out.board; },
    post(op) {
      server.posts.push(op);
      if (server.seen.has(op.opId)) return [200, { ...server.state(), changed: false, repeat: true }];
      if (BEER_ADMIN_OPS.has(op.op)) {
        if (!op.admin) return [403, { error: "Only the admin can do that.", ...server.state() }];
        if (BEER_DELETE_OPS.has(op.op) && op.confirm !== "DELETE") return [400, { error: "A delete takes the word DELETE.", ...server.state() }];
      }
      if (op.op === "newyear") {
        const was = server.board;
        if (op.confirm !== "new year" || !Number.isInteger(op.year) || op.year <= was.year || op.year > was.year + 5) return [400, { error: "A new year comes after " + was.year + ".", ...server.state() }];
        if (!was.final) return [400, { error: "Finalize " + was.year + " before starting " + op.year + ".", ...server.state() }];
        server.library = { ...server.library, boards: { ...server.library.boards, [was.year]: was } };
        server.board = { ...beerFresh(), year: op.year, nextPuller: was.nextPuller || "Mike" };
        server.libRev++;
        server.seen.add(op.opId);
        return [200, { ...server.state(), changed: true }];
      }
      if (BEER_LIB_OPS.has(op.op)) {
        const out = beerLibApply(server.library, op, server.now);
        if (out.error) return [400, { error: out.error, ...server.state() }];
        if (out.changed) { server.library = { ...server.library, ...out.lib }; server.libRev++; }
        server.seen.add(op.opId);
        return [200, { ...server.state(), changed: out.changed }];
      }
      // The board as it was before a fix named its rows: it reads only the whole lists.
      if (server.beforeRows) { op = { ...op }; delete op.voteRows; delete op.guessRows; }
      if (op.y !== undefined && op.y !== server.board.year) return [409, { error: "The board has moved on.", ...server.state() }];
      if (server.board.final && op.op === "edit" && !op.admin) return [409, { error: "This night is final. Only the admin can fix it now.", ...server.state() }];
      const out = beerApply(server.board, op, server.now);
      if (out.error) return [400, { error: out.error, ...server.state() }];
      server.board = out.board;
      server.seen.add(op.opId);
      return [200, { ...server.state(), changed: out.changed }];
    },
  };
  return server;
};

const element = () => {
  const el = {
    innerHTML: "", textContent: "", hidden: false, value: "", dataset: {}, style: {}, href: "", scrollTop: 0, inert: false,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    querySelector: () => element(), querySelectorAll: () => [], closest: () => null, matches: () => false,
    setAttribute() {}, getAttribute: () => null, removeAttribute() {}, addEventListener() {}, insertAdjacentHTML() {},
    appendChild() {}, append() {}, remove() {}, replaceWith() {}, focus() {}, click() {}, toggleAttribute() {},
  };
  return el;
};

// One open copy of the page. Two copies on one phone share a storage.
const openPage = async (server, { storage = new Map(), search = "", online = true, tree = null, tweak = null, trail = [null] } = {}) => {
  const els = new Map(), events = {}, toasts = [];
  // `asked` holds every address the page asks the board for, whether or not the line was up.
  const page = { online, toasts, storage, events, server, asked: [], document: null, active: null };
  const on = (type, fn) => { (events[type] = events[type] || []).push(fn); };
  const logBody = element();
  const toastEl = element();
  Object.defineProperty(toastEl, "textContent", { get: () => toasts[toasts.length - 1] || "", set: v => toasts.push(v) });
  els.set("#log-body", logBody);
  els.set("#toast", toastEl);
  els.set("body", element());
  const document = {
    hidden: false, title: "", body: els.get("body"), documentElement: element(), fullscreenElement: null,
    get activeElement() { return page.active; },
    addEventListener: on,
    getElementById: () => null, querySelectorAll: () => [],
    createElement: () => ({ ...element(), content: { firstElementChild: element() } }),
    querySelector(sel) {
      const found = page.find && page.find(sel);
      if (found !== undefined) return found;
      if (sel.includes(".log-edit") || sel.includes(".stash-form")) {
        return /class="(log-edit|stash-form)"/.test(els.get("#log-body").innerHTML) ? element() : null;
      }
      if (/^#(gate|update-bar)|^meta|^#now \.|pending-row/.test(sel)) return null;
      if (!els.has(sel)) els.set(sel, element());
      return els.get(sel);
    },
  };
  page.document = document;
  if (tree) tree(page, els);
  const store = map => ({ getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k) });
  class Clock extends Date {
    constructor(...a) { if (a.length) super(...a); else super(server.now); }
    static now() { return server.now; }
  }
  const window = { addEventListener: on, innerWidth: 400, confirm: () => true, alert() {}, prompt: () => null, matchMedia: () => ({ matches: false }) };
  // The browser's own history: the state of each entry, and the one the page stands on.
  trail = Object.assign([...trail], { at: trail.length - 1 });
  window.history = {
    trail,
    get state() { return trail[trail.at]; },
    pushState(state) { trail.length = ++trail.at; trail.push(state); },
    replaceState(state) { trail[trail.at] = state; },
    back() { setImmediate(() => { if (trail.at) { trail.at--; (events.popstate || []).forEach(fn => fn({ state: trail[trail.at] })); } }); },
  };
  const ctx = {
    window, document, Date: Clock, console,
    location: { search, protocol: "https:", host: "test.invalid", href: "https://test.invalid/goldens-guzzlers/", pathname: "/goldens-guzzlers/", replace() {} },
    navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
    localStorage: store(storage), sessionStorage: store(new Map([["goldens-guzzlers-who", "Nick"]])),
    crypto: globalThis.crypto, URL, URLSearchParams, Blob, File, AbortController,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    FormData: class { constructor(form) { this.f = form.fields; } get(k) { return this.f[k]; } },
    fetch: async (url, init = {}) => {
      if (String(url).includes("/api/")) page.asked.push({ url: String(url), method: init.method || "GET" });
      if (!page.online) throw new TypeError("Failed to fetch");
      if (page.site && !String(url).includes("/api/")) return page.site(String(url), init);
      let status = 200, body;
      if (init.method === "POST") [status, body] = server.receive(init);
      else if (String(url).includes("view=library")) body = server.lists();
      else { server.reads++; body = server.state(); }
      const text = JSON.stringify(body);
      return { ok: status < 400, status, json: async () => JSON.parse(text), text: async () => text };
    },
  };
  if (tweak) tweak(ctx);
  vm.createContext(ctx);
  vm.runInContext(SCRIPT, ctx);
  await settle();
  page.gg = ctx.gg;
  page.window = window;
  page.el = sel => document.querySelector(sel);
  page.logBody = logBody;
  page.vote = async (pid, name, v) => {
    const btn = element();
    btn.dataset = { pid, name, v };
    btn.closest = sel => (sel === ".editor" ? (page.inEditor ? element() : null) : element());
    ctx.gg.doVote(btn);
    await settle();
  };
  page.guess = async (pid, name, value) => {
    const t = element();
    t.dataset = { pid, name };
    t.value = value;
    t.matches = sel => sel.includes('"guess"');
    t.closest = sel => (sel === ".editor" ? (page.inEditor ? element() : null) : element());
    events.change.forEach(fn => fn({ target: t }));
    await settle();
  };
  page.reconnect = async () => { page.online = true; events.online.forEach(fn => fn({})); await settle(); };
  page.stored = () => JSON.parse(storage.get("goldens-guzzlers-outbox") || "[]");
  return page;
};
// Types DELETE in the dialog a delete opens. The function it returns answers the dialog.
const typeDelete = page => {
  let form;
  const make = page.document.createElement;
  page.document.createElement = tag => {
    const el = make(tag), fake = element();
    const input = Object.assign(element(), { value: "DELETE", select() {} });
    fake.querySelector = () => input;
    fake.addEventListener = (type, fn) => { if (type === "submit") form = fn; };
    el.querySelector = () => fake;
    return el;
  };
  return async () => { await settle(); page.document.createElement = make; if (form) await form({ preventDefault() {}, stopPropagation() {} }); await settle(); };
};
// What a page needs to shrink a picture. `files` holds every one it opened.
const camera = (ctx, files = []) => {
  ctx.URL = class extends URL { static createObjectURL(file) { files.push(file); return "blob:x"; } static revokeObjectURL() {} };
  ctx.Image = class { constructor() { this.naturalWidth = this.naturalHeight = 10; } set src(v) { queueMicrotask(() => this.onload()); } };
  const make = ctx.document.createElement;
  ctx.document.createElement = tag => (tag === "canvas" ? { getContext: () => ({ drawImage() {} }), toBlob: done => done(new Blob(["x"])) } : make(tag));
};
// The board takes every photo. `sent` holds the pour each one was for.
const takesPhotos = (ctx, server, sent) => {
  const real = ctx.fetch;
  ctx.fetch = async (url, init = {}) => {
    const res = real(url, init);
    if (!String(url).includes("photo=")) return res;
    sent.push(new URL(String(url), "https://test.invalid").searchParams.get("photo"));
    await res;
    return { ok: true, status: 200, json: async () => server.state() };
  };
};
const fields = (p, more = {}) => ({ name: p.name, brewery: p.brewery, style: p.style, provider: p.provider, ...more });

// Fixing a pour leaves alone what landed while the editor was open.
{
  const server = makeBoard(night([beer("aaaa", 1, { votes: { Nick: "up" } })]));
  const page = await openPage(server);
  page.gg.startEdit("aaaa");
  server.apply({ op: "vote", pid: "aaaa", name: "Bill", v: "down" });
  server.apply({ op: "guess", pid: "aaaa", name: "AJ", who: "Mike" });
  await page.gg.poll();
  page.gg.saveEdit({ dataset: { pid: "aaaa" }, fields: fields(page.gg.S.pours[0], { brewery: "Fixed" }) });
  check(page.gg.S.pours[0].votes.Bill === "down", "edit: the page drops the vote that landed while the editor was open");
  await settle();
  const p = server.board.pours[0];
  check(p.brewery === "Fixed", "edit: the brewery fix did not land");
  check(same(p.votes, { Nick: "up", Bill: "down" }), "edit: a vote from another phone was erased, left " + JSON.stringify(p.votes));
  check(same(p.guesses, { AJ: "Mike" }), "edit: a guess from another phone was erased, left " + JSON.stringify(p.guesses));
}
{
  const server = makeBoard(night([beer("aaaa", 1, { votes: { Nick: "up", AJ: "up" }, guesses: { Nick: "Bill" } })]));
  const page = await openPage(server);
  page.gg.startEdit("aaaa");
  page.inEditor = true;
  await page.vote("aaaa", "Nick", "side");
  await page.vote("aaaa", "AJ", "up"); // the same thumb again clears it
  server.apply({ op: "vote", pid: "aaaa", name: "Bill", v: "down" });
  await page.gg.poll();
  page.gg.saveEdit({ dataset: { pid: "aaaa" }, fields: fields(page.gg.S.pours[0]) });
  await settle();
  const p = server.board.pours[0];
  check(p.votes.Nick === "side" && !p.votes.AJ && p.votes.Bill === "down", "edit: rows changed in the editor moved wrongly, left " + JSON.stringify(p.votes));
  check(same(p.guesses, { Nick: "Bill" }), "edit: untouched guesses moved");
}

// An open form in the beer log outlives another phone's change with no field in focus.
for (const kind of ["log-edit", "stash-form"]) {
  const server = makeBoard(night([beer("aaaa", 1), pour("bbbb", 2)]));
  const page = await openPage(server);
  if (kind === "log-edit") page.gg.LOG.editing = "aaaa"; else { page.gg.LOG.tab = "stash"; page.gg.LOG.adding = true; }
  page.gg.renderLog();
  check(page.logBody.innerHTML.includes(`class="${kind}"`), kind + ": the test could not open the form");
  page.logBody.innerHTML += "<!--typed-->";
  server.apply({ op: "reveal", pid: "bbbb", name: "Newcomer", brewery: "", style: "", provider: "" });
  await page.gg.poll();
  check(page.logBody.innerHTML.endsWith("<!--typed-->"), kind + ": a live change wiped the open form");
  await page.gg.loadLibrary();
  check(page.logBody.innerHTML.endsWith("<!--typed-->"), kind + ": reading the lists wiped the open form");
}
{
  const server = makeBoard(night([beer("aaaa", 1), pour("bbbb", 2)]));
  const page = await openPage(server);
  page.gg.LOG.editing = "aaaa";
  page.gg.LOG.tab = "repeat";
  page.gg.renderLog();
  page.gg.LOG.tab = "all";
  page.gg.LOG.editing = "gone";
  server.apply({ op: "reveal", pid: "bbbb", name: "Newcomer", brewery: "", style: "", provider: "" });
  await page.gg.poll();
  check(page.logBody.innerHTML.includes("Newcomer"), "log: an edit left behind with no form on screen stopped the log updating");
}

// A pour started offline while another phone pulled the same beer.
const VOTES = { Mike: "up", Bill: "down", Brennan: "side", Nick: "up", AJ: "up", Gannan: "down" };
const offlinePour = async page => {
  page.online = false;
  page.gg.newPour();
  await settle();
  const id = page.gg.S.pours.at(-1).id;
  for (const [n, v] of Object.entries(VOTES)) await page.vote(id, n, v);
  return id;
};
{
  const server = makeBoard(night([beer("aaaa", 1)]));
  const page = await openPage(server);
  await offlinePour(page);
  server.apply({ op: "pour", pid: "bbbb" });
  server.now += 60000;
  await page.reconnect();
  const last = server.board.pours.at(-1);
  check(server.board.pours.length === 2 && last.id === "bbbb", "pull: two pulls of one beer made two pours");
  check(same(last.votes, VOTES), "pull: the votes did not move to the pour the board kept, left " + JSON.stringify(last.votes));
  check(!page.gg.outbox.length && !page.stored().length, "pull: changes are still waiting");
  check(page.toasts.length === 0, "pull: a message showed though nothing was lost: " + page.toasts.join(" | "));
}
{
  // The phone was away for longer: the beer in the coozie now is a later one.
  const server = makeBoard(night([beer("aaaa", 1)]));
  const page = await openPage(server);
  await offlinePour(page);
  server.apply({ op: "pour", pid: "bbbb" });
  server.apply({ op: "reveal", pid: "bbbb", name: "Second", brewery: "", style: "", provider: "" });
  server.apply({ op: "pour", pid: "cccc" });
  server.now += 60000;
  await page.reconnect();
  check(server.board.pours.every(p => !Object.keys(p.votes).length), "pull: votes landed on a different beer");
  check(page.toasts.length === 1 && /pour 2/.test(page.toasts[0]) && /not saved/.test(page.toasts[0]), "pull: the lost votes were not named in one message: " + page.toasts.join(" | "));
  check(!page.gg.outbox.length, "pull: refused changes are still waiting");
}
{
  // Put back in the bucket here: the other phone's pour is not this phone's to put back.
  const server = makeBoard(night([beer("aaaa", 1)]));
  const page = await openPage(server, { online: true });
  page.online = false;
  page.gg.newPour();
  page.gg.send({ op: "unpour", pid: page.gg.S.pours.at(-1).id });
  await settle();
  server.apply({ op: "pour", pid: "bbbb" });
  await page.reconnect();
  check(server.board.pours.at(-1).id === "bbbb", "pull: undoing a pull here took back another phone's pour");
}

// A pull the board refuses in words takes the votes behind it along, and one message gives its reason and names them.
{
  const why = "Too many beers pulled from this address today. The admin can still pull one.";
  const server = makeBoard(night([beer("aaaa", 1)]));
  const waits = [];
  let page = null;
  page = await openPage(server, { tweak: ctx => { ctx.setTimeout = (fn, ms) => { waits.push([page?.toasts.at(-1), ms]); return 0; }; } });
  const real = server.post;
  let refuse = true;
  server.post = op => {
    if (!refuse || op.op !== "pour") return real(op);
    server.posts.push(op);
    return [400, { error: why, ...server.state() }];
  };
  page.online = false;
  page.gg.newPour();
  await settle();
  const id = page.gg.S.pours.at(-1).id;
  await page.vote(id, "Nick", "up");
  await page.vote(id, "Bill", "down");
  check(page.gg.outbox.length === 3 && !page.toasts.length, "refused pull: the test could not leave a pull and two votes waiting");
  await page.reconnect();
  check(!page.gg.outbox.length && !page.stored().length, "refused pull: changes are still waiting");
  check(same(page.toasts, [why + " The entries for that beer were not saved."]), "refused pull: one message does not give its reason and name the lost entries: " + page.toasts.join(" | "));
  // The first wait set after a message is the message's own.
  const stays = (waits.find(([said]) => said === page.toasts[0]) || [])[1];
  check(stays >= 70 * page.toasts[0].length, `refused pull: a message of ${page.toasts[0].length} letters stays up ${stays} milliseconds, under 70 a letter`);
  check(server.board.pours.length === 1 && page.gg.S.pours.length === 1, "refused pull: the pour is still on a board");
  // The next pull has an id of its own, so a change refused behind it still says why.
  refuse = false;
  page.gg.newPour();
  await settle();
  page.gg.send({ op: "vote", pid: page.gg.S.pours.at(-1).id, name: "Nick", v: "sideways" });
  await settle();
  check(server.board.pours.length === 2 && page.toasts.length === 2 && /A vote is up/.test(page.toasts[1]), "refused pull: a later refusal was silenced: " + page.toasts.join(" | "));
}
// A photo waiting behind a lost pull is named in the one message that says why, and goes without one of its own.
for (const folded of [false, true]) {
  const why = "This night is final. The admin can reopen it to change it.";
  const server = makeBoard(night([beer("aaaa", 1)]));
  const sent = [], shown = new Set();
  const page = await openPage(server, { tweak: ctx => { camera(ctx); takesPhotos(ctx, server, sent); } });
  const line = Object.assign(element(), { classList: { add: c => shown.add(c), remove: c => shown.delete(c) } });
  page.find = sel => (sel === "#photo-wait" ? line : undefined);
  const id = await offlinePour(page);
  await page.gg.uploadPhoto(id, {});
  check(shown.has("show") && !page.toasts.length, "lost photo: the test could not leave a photo waiting behind its pull");
  if (folded) {
    server.apply({ op: "pour", pid: "bbbb" });
    server.apply({ op: "reveal", pid: "bbbb", name: "Second", brewery: "", style: "", provider: "" });
    server.apply({ op: "pour", pid: "cccc" });
  } else {
    const real = server.post;
    server.post = op => (op.op === "pour" ? [400, { error: why, ...server.state() }] : real(op));
  }
  sent.length = 0;
  await page.reconnect();
  await page.gg.poll();
  const want = folded ? "Another phone had already pulled a different beer, so the entries and the photo for pour 2 were not saved." : why + " The entries and the photo for that beer were not saved.";
  check(same(page.toasts, [want]), `lost photo: ${folded ? "another phone's beer" : "a refused pull"} was not told in one message: ` + page.toasts.join(" | "));
  check(!shown.has("show") && !sent.length && !page.gg.outbox.length, "lost photo: it is still waiting, or was sent again");
}
// The signal drops again right after the pull is refused, so the card still shows the pour, and what is
// entered then is named in one message of its own.
{
  const why = "Too many beers pulled from this address today. The admin can still pull one.";
  const LATER = "The entries for that beer were not saved, because its pour is not on the board.";
  const reveal = (page, pid) => {
    page.gg.S.pours.at(-1).revealed = true;
    page.gg.send({ op: "reveal", pid, name: "Lake Fog", brewery: "", style: "", provider: "" });
  };
  const start = async ({ voted = false, folded = false } = {}) => {
    const server = makeBoard(night([beer("aaaa", 1)])), sent = [];
    const page = await openPage(server, { tweak: ctx => { camera(ctx); takesPhotos(ctx, server, sent); } });
    page.online = false;
    page.gg.newPour();
    await settle();
    const pid = page.gg.S.pours.at(-1).id;
    if (voted) await page.vote(pid, "Nick", "up");
    page.gg.send({ op: "puller", name: "AJ" });
    await settle();
    if (folded) {
      server.apply({ op: "pour", pid: "bbbb" });
      server.apply({ op: "reveal", pid: "bbbb", name: "Second", brewery: "", style: "", provider: "" });
      server.apply({ op: "pour", pid: "cccc" });
    }
    const real = server.post;
    server.post = op => {
      if (op.op !== "pour") return real(op);
      page.online = false;
      return folded ? real(op) : [400, { error: why, ...server.state() }];
    };
    await page.reconnect();
    check(!page.online && page.gg.outbox.length === (voted ? 2 : 1) && page.gg.S.pours.at(-1).id === pid, "late entries: the test could not drop the signal behind the pull");
    return { page, pid, sent };
  };
  const ends = async (page, want, what) => {
    await page.reconnect();
    await page.gg.poll();
    check(!page.gg.outbox.length && same(page.toasts, want), `late entries: ${what} ended with: ` + page.toasts.join(" | "));
  };
  for (const voted of [false, true]) {
    const { page, pid } = await start({ voted });
    await page.vote(pid, "Bill", "down");
    reveal(page, pid);
    await settle();
    await ends(page, [voted ? why + " The entries for that beer were not saved." : why, LATER], "thumbs and a reveal " + (voted ? "behind a named vote" : "after the bare reason"));
  }
  {
    // Only what the first message named: nothing more is said.
    const { page } = await start({ voted: true });
    await ends(page, [why + " The entries for that beer were not saved."], "a vote already named");
  }
  {
    // The photo goes with the entries in the one message.
    const { page, pid, sent } = await start();
    reveal(page, pid);
    await page.gg.uploadPhoto(pid, {});
    sent.length = 0;
    await ends(page, [why, LATER.replace("entries", "entries and the photo")], "a reveal with a photo");
    check(!sent.length, "late entries: the photo of a lost pour was sent again");
  }
  {
    // A photo added after the message with no entry beside it has a message of its own.
    const { page, pid } = await start({ voted: true });
    await page.gg.uploadPhoto(pid, {});
    await ends(page, [why + " The entries for that beer were not saved.", "The photo was not saved, because its pour is no longer on the board."], "a photo alone");
  }
  for (const op of ["unpour", "remove"]) {
    // A pour put back or deleted here has nothing to lose, its photo included.
    const { page, pid } = await start();
    await page.vote(pid, "Bill", "down");
    await page.gg.uploadPhoto(pid, {});
    page.gg.send({ op, pid });
    await settle();
    await ends(page, [why], `a vote and a photo before an ${op}`);
  }
  {
    // Another phone's different beer took the place, with nothing waiting to name then.
    const { page, pid } = await start({ folded: true });
    await page.vote(pid, "Bill", "down");
    await ends(page, [LATER], "a vote after another phone's beer took the place");
  }
}
// With no entries to lose, the reason stands alone.
for (const [behind, op] of [["nothing", ""], ["an unpour", "unpour"], ["a vote and a delete", "remove"]]) {
  const why = "Too many beers pulled from this address today. The admin can still pull one.";
  const server = makeBoard(night([beer("aaaa", 1)]));
  const page = await openPage(server);
  const real = server.post;
  server.post = sent => (sent.op === "pour" ? [400, { error: why, ...server.state() }] : real(sent));
  page.online = false;
  page.gg.newPour();
  await settle();
  const pid = page.gg.S.pours.at(-1).id;
  if (op === "remove") await page.vote(pid, "Nick", "up");
  if (op) page.gg.send({ op, pid });
  await settle();
  check(page.gg.outbox.length === (op === "remove" ? 3 : op ? 2 : 1) && !page.toasts.length, `refused pull: the test could not leave a pull with ${behind} behind it`);
  await page.reconnect();
  check(!page.gg.outbox.length && same(page.toasts, [why]), `refused pull: with ${behind} behind it, the reason does not stand alone: ` + page.toasts.join(" | "));
}

// The answer to a pour is lost once, so the board marks the second answer as a repeat.
for (const folded of [true, false]) {
  const which = folded ? "a folded pour" : "a pour that landed";
  const server = makeBoard(night([beer("aaaa", 1)]));
  let lose = true;
  const page = await openPage(server, { tweak: ctx => {
    const real = ctx.fetch;
    ctx.fetch = async (url, init = {}) => {
      const res = await real(url, init);
      if (lose && init.method === "POST" && JSON.parse(init.body).op === "pour") { lose = false; throw new TypeError("Failed to fetch"); }
      return res;
    };
  } });
  const id = await offlinePour(page);
  if (folded) server.apply({ op: "pour", pid: "bbbb" });
  await page.reconnect();
  check(!lose && page.gg.outbox.length === 7, `lost answer: ${which} is not waiting for its second try`);
  await page.reconnect();
  const last = server.board.pours.at(-1);
  check(server.posts.filter(o => o.op === "pour").length === 2, `lost answer: ${which} was not sent twice`);
  check(server.board.pours.length === 2 && last.id === (folded ? "bbbb" : id), `lost answer: ${which} left the wrong pour on the board`);
  check(same(last.votes, VOTES), `lost answer: ${which} lost its votes, left ${JSON.stringify(last.votes)}`);
  check(!page.gg.outbox.length && !page.toasts.length, `lost answer: ${which} left changes waiting or showed a message: ${page.toasts.join(" | ")}`);
}

// A vote or guess that waited does not replay over a newer correction.
{
  const server = makeBoard(night([pour("aaaa", 1, { votes: { Bill: "side" } })]));
  const page = await openPage(server);
  page.online = false;
  await page.vote("aaaa", "Nick", "down");
  await page.guess("aaaa", "AJ", "Bill");
  await page.vote("aaaa", "Bill", "up"); // nobody touches this row
  server.apply({ op: "vote", pid: "aaaa", name: "Nick", v: "up" });
  server.apply({ op: "guess", pid: "aaaa", name: "AJ", who: "Mike" });
  server.now += 60000;
  await page.reconnect();
  const p = server.board.pours[0];
  check(p.votes.Nick === "up", "replay: an old vote replaced a newer correction");
  check(p.guesses.AJ === "Mike", "replay: an old guess replaced a newer correction");
  check(p.votes.Bill === "up", "replay: a late vote on an untouched row did not land");
  check(/Nick on pour 1/.test(page.toasts.at(-1) || "") && /AJ on pour 1/.test(page.toasts.at(-1) || ""), "replay: the dropped changes were not named: " + page.toasts.join(" | "));
  check(!page.gg.outbox.length && !page.stored().length, "replay: a dropped change is still waiting");
  check(page.gg.S.pours[0].votes.Nick === "up", "replay: the page still shows the dropped vote");
}
{
  // Several taps on one row, sent late with nobody else touching it, end on the last tap.
  const server = makeBoard(night([pour("aaaa", 1)]));
  const page = await openPage(server);
  page.online = false;
  for (const v of ["up", "side", "down"]) await page.vote("aaaa", "Nick", v);
  server.now += 60000;
  await page.reconnect();
  check(server.board.pours[0].votes.Nick === "down" && !page.toasts.length, "replay: a phone's own later taps were taken for a correction");
}
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const page = await openPage(server);
  const reads = server.reads;
  await page.vote("aaaa", "Nick", "up");
  check(server.reads === reads, "replay: a vote sent at once read the board first");
  check(server.posts.length === 1 && server.posts.every(o => !("held" in o)), "replay: what the phone keeps for itself was posted");
}

// Two copies of the page on one phone share the stored outbox.
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const storage = new Map();
  const one = await openPage(server, { storage }), two = await openPage(server, { storage });
  one.online = two.online = false;
  await one.vote("aaaa", "Nick", "up");
  await two.vote("aaaa", "Bill", "down");
  check(same(one.stored().map(o => o.name), ["Nick", "Bill"]), "two copies: one overwrote the other's waiting change");
  await two.reconnect();
  check(same(one.stored().map(o => o.name), ["Nick"]), "two copies: an answer to one change did not leave exactly the other");
  // The first copy closes before it reconnects, and the next opening sends what it left.
  await openPage(server, { storage });
  check(same(server.board.pours[0].votes, { Bill: "down", Nick: "up" }), "two copies: the change left by a closed copy was lost");
}

// A copy that stays open sends what a closed copy left, once the list has stood since an earlier poll.
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const storage = new Map();
  const closed = await openPage(server, { storage }), open = await openPage(server, { storage });
  const poll = async () => { await open.gg.poll(); await settle(); };
  closed.online = false;
  await closed.vote("aaaa", "Nick", "up");
  await poll();
  await poll();
  check(server.posts.length === 0, "closed copy: its change was taken by two polls in the same moment, before it could send its own");
  // Another change from the copy that is still open starts the wait again.
  server.now += 21000;
  await closed.vote("aaaa", "AJ", "side");
  await poll();
  check(server.posts.length === 0, "closed copy: changes were taken while the other copy was still making them");
  server.now += 21000;
  await poll();
  check(same(server.board.pours[0].votes, { Nick: "up", AJ: "side" }), "closed copy: the open copy did not send what it left: " + JSON.stringify(server.board.pours[0].votes));
  check(server.posts.length === 2 && closed.stored().length === 0, `closed copy: ${server.posts.length} posts, and ${closed.stored().length} changes still stored`);
  check(open.el("#sync").dataset.state === "live" && same(open.gg.S.pours[0].votes, { Nick: "up", AJ: "side" }), "closed copy: the open copy does not show what it sent");
  server.now += 21000;
  await poll();
  await poll();
  check(server.posts.length === 2, "closed copy: a change already sent was sent again");
  // The copy was only asleep: its own late send is a repeat and changes nothing.
  await closed.reconnect();
  check(same(server.board.pours[0].votes, { Nick: "up", AJ: "side" }) && closed.gg.outbox.length === 0, "closed copy: waking it changed the board or left its list full");
}

// A storage that refuses writes keeps a change after it was sent or turned away, and the page sends it once.
for (const pid of ["aaaa", "gone"]) {
  const server = makeBoard(night([pour("aaaa", 1)]));
  const storage = new Map();
  const page = await openPage(server, { storage, tweak: ctx => { ctx.localStorage.setItem = () => { throw new Error("QuotaExceededError"); }; } });
  storage.set("goldens-guzzlers-outbox", JSON.stringify([{ op: "vote", pid, name: "Nick", v: "up", y: 2026, opId: "LEFTBEHIND" }]));
  for (let i = 0; i < 6; i++) { server.now += 21000; await page.gg.poll(); await settle(); }
  check(server.posts.length === 1 && page.toasts.length === (pid === "gone" ? 1 : 0), `closed copy: a change storage kept was sent ${server.posts.length} times, with ${page.toasts.length} messages`);
}

// What a closed copy left goes out in the order it was made, a pour before the votes on it.
{
  const server = makeBoard(night([]));
  const storage = new Map();
  const closed = await openPage(server, { storage }), open = await openPage(server, { storage });
  closed.online = open.online = false;
  closed.gg.newPour("Mike");
  await settle();
  await closed.vote(closed.gg.S.pours[0].id, "Nick", "up");
  await open.gg.poll();
  open.online = true;
  for (let i = 0; i < 2; i++) { server.now += 21000; await open.gg.poll(); await settle(); }
  check(same(server.posts.map(o => o.op), ["pour", "vote"]) && server.board.pours.length === 1 && server.board.pours[0].votes.Nick === "up", "closed copy: the pour and its vote did not both land: " + JSON.stringify(server.board.pours));
}

// Both copies are open and offline, and another phone pulls the same beer. When the phone reconnects, the
// copy that made the changes still sends them, so its vote moves to the pour the board kept.
{
  const server = makeBoard(night([]));
  const storage = new Map();
  const one = await openPage(server, { storage }), two = await openPage(server, { storage });
  one.online = two.online = false;
  one.gg.newPour("Mike");
  await settle();
  await one.vote(one.gg.S.pours[0].id, "Nick", "up");
  server.apply({ op: "pour", pid: "bbbb" });
  for (let i = 0; i < 4; i++) { server.now += 21000; await two.gg.poll(); await settle(); }
  await two.reconnect();
  check(server.posts.length === 0 && two.gg.outbox.length === 0, "both offline: the second copy took the first one's changes as soon as it reconnected");
  await one.reconnect();
  check(server.board.pours.length === 1 && server.board.pours[0].votes.Nick === "up", "both offline: the vote did not follow its pour: " + JSON.stringify(server.board.pours));
}

// With storage full, an offline change lasts only as long as the page, and the page says so.
{
  const full = ctx => { ctx.localStorage.setItem = () => { throw new Error("QuotaExceededError"); }; };
  for (const [name, tweak, want] of [["full", full, /Keep this page open/], ["working", null, /Changes stay on this phone/]]) {
    const line = element(), says = element();
    line.querySelector = () => says;
    const server = makeBoard(night([pour("aaaa", 1)]));
    const page = await openPage(server, { tweak, tree(page, els) { els.set("#sync", line); } });
    page.online = false;
    await page.gg.poll();
    check(/Changes stay on this phone/.test(says.textContent), `storage ${name}: with nothing waiting the offline line is: ${says.textContent}`);
    await page.vote("aaaa", "Nick", "up");
    check(want.test(says.textContent), `storage ${name}: with a change waiting the offline line is: ${says.textContent}`);
    // Every rule that colours the offline line colours this one too.
    const state = line.dataset.state;
    const rules = html.match(/^\.sync\[data-state="offline"\].*$/gm) || [];
    check(rules.length === 2 && rules.every(r => r.split("{")[0].includes(`[data-state="${state}"]`)), `storage ${name}: a rule for the offline line leaves out ${state}`);
    await page.reconnect();
    check(line.dataset.state === "live" && server.board.pours[0].votes.Nick === "up", `storage ${name}: the change did not land after reconnecting`);
  }
}

// A browser that refuses storage throws at the name itself. The board still opens and asks who is here.
{
  const refuse = ctx => {
    for (const name of ["localStorage", "sessionStorage"]) {
      Object.defineProperty(ctx, name, { configurable: true, get() { throw new Error("SecurityError"); } });
    }
  };
  const server = makeBoard(night([beer("aaaa", 1)]));
  const added = [];
  let page = null, problem = "";
  try {
    page = await openPage(server, { tweak: refuse, tree(page, els) { els.get("body").appendChild = el => added.push(el.id); } });
  } catch (e) { problem = e.message; }
  check(!!page && server.reads > 0, "storage refused: the page did not read the board: " + problem);
  check(!!page && page.gg.S.pours.length === 1 && page.el("#board-list").innerHTML.includes("Beer 1"), "storage refused: the pours are not drawn");
  check(added.includes("gate"), "storage refused: the name dialog did not open");
}

// Locking the admin in one copy locks the other copy on the phone.
{
  const KEY = "goldens-guzzlers-admin";
  const key = "1900000000000." + "a".repeat(64);
  const wake = async page => { page.events.visibilitychange.forEach(fn => fn({})); await settle(); };
  const event = async (page, k) => { (page.events.storage || []).forEach(fn => fn({ key: k })); await settle(); };
  for (const [how, tell] of [["the event", p => event(p, KEY)], ["a full clear", p => event(p, null)], ["coming to the front", wake]]) {
    const storage = new Map([[KEY, key]]);
    const server = makeBoard(night([beer("aaaa", 1)]));
    const one = await openPage(server, { storage }), two = await openPage(server, { storage });
    await event(two, "goldens-guzzlers-outbox");
    await wake(two);
    check(one.gg.isAdmin() && two.gg.isAdmin(), "admin: a copy was locked with the key still stored");
    one.gg.dropAdmin();
    await tell(two);
    check(!two.gg.isAdmin() && two.el("#admin-btn").textContent === "Admin", `admin: the other copy stayed unlocked after ${how}`);
  }
  // A key this phone would not store lasts for the visit.
  const page = await openPage(makeBoard(night([])), { tweak: ctx => {
    ctx.localStorage.setItem = () => { throw new Error("QuotaExceededError"); };
    const answer = ctx.fetch;
    ctx.fetch = async (url, init = {}) => (String(init.body).includes("admin-login") ? { ok: true, status: 200, json: async () => ({ ok: true, admin: key }) } : answer(url, init));
  } });
  let form;
  const make = page.document.createElement;
  page.document.createElement = tag => {
    const el = make(tag), parts = new Map();
    const fake = element();
    fake.value = "stand-in";
    fake.querySelector = sel => { if (!parts.has(sel)) parts.set(sel, Object.assign(element(), { value: "stand-in", select() {} })); return parts.get(sel); };
    fake.addEventListener = (type, fn) => { if (type === "submit") form = fn; };
    el.querySelector = () => fake;
    return el;
  };
  const tap = element();
  tap.dataset = { act: "admin" };
  tap.closest = sel => (sel.includes("data-act") ? tap : null);
  page.events.click.forEach(fn => fn({ target: tap, preventDefault() {}, stopPropagation() {} }));
  await settle();
  if (form) await form({ preventDefault() {}, stopPropagation() {} });
  await settle();
  check(page.gg.isAdmin(), "admin: the stand-in password did not unlock the page");
  await wake(page);
  check(page.gg.isAdmin(), "admin: a key that could not be stored was dropped when the page came to the front");
}

// The tasters count past nights as soon as the lists load.
{
  const past = night([beer("aaaa", 1, { votes: { Nick: "up", Bill: "down" } })]);
  const server = makeBoard(night([], { year: 2027 }), { boards: { 2026: past }, marks: { bringBack: {} }, stash: [], years: [2026, 2027], libRev: 0 });
  const page = await openPage(server);
  await page.gg.loadLibrary();
  await settle();
  const votes = [...page.el("#tasters-body").innerHTML.matchAll(/<h3>(\w+)<i>(\d+) votes?<\/i>/g)].map(m => m[1] + m[2]);
  check(votes.includes("Nick1") && votes.includes("Bill1") && votes.includes("AJ0"), "tasters: the 2026 votes are not counted on a 2027 board: " + votes.join(" "));
}

// A new year opens with no beers, so nobody has a share of the night until one is revealed.
{
  const past = night([beer("aaaa", 1, { votes: { Nick: "up", AJ: "down" } })]);
  const server = makeBoard(night([], { year: 2027 }), { boards: { 2026: past }, marks: { bringBack: {} }, stash: [], years: [2026, 2027], libRev: 0 });
  const page = await openPage(server);
  await page.gg.loadLibrary();
  await settle();
  const text = () => page.el("#tasters-body").innerHTML;
  check(!text().includes("tonight's beers earned"), "tasters: a night with no beers gives out shares of it");
  check(text().includes("Their beers drew 1 thumbs up, 0 sideways and 1 thumbs down."), "tasters: the thumbs a past beer drew went missing on an empty board");
  server.apply({ op: "pour", pid: "bbbb" });
  server.apply({ op: "vote", pid: "bbbb", name: "Nick", v: "up" });
  server.apply({ op: "reveal", pid: "bbbb", name: "Newcomer", brewery: "", style: "", provider: "Bill" });
  await page.gg.poll();
  check(text().includes("100% of tonight's beers earned <b>100%</b> of tonight's points, right at their share. Their beers drew 2 thumbs up"), "tasters: the share of the night did not come back with the first beer");
}

// The page asks for its own address, so an unchanged copy costs no download, and offers only a later
// one: a copy kept at the edge of the network can be older than the page that is open.
{
  const own = "2027-11-25-1800";
  for (const [served, want] of [["2027-11-25-1801", 1], [own, 0], ["2027-11-24-2359", 0], [null, 0]]) {
    const asked = [], bars = [];
    const page = await openPage(makeBoard(night([])), { tree(page, els) {
      page.find = sel => (sel === 'meta[name="gg-build"]' ? { content: own } : undefined);
      page.site = async (url, init) => { asked.push([url, init.cache]); return { ok: true, status: 200, text: async () => (served ? `<meta name="gg-build" content="${served}">` : "<p>Not the board</p>") }; };
      els.get("body").insertAdjacentHTML = (where, markup) => { if (markup.includes('id="update-bar"')) bars.push(markup); };
    } });
    await page.gg.checkBuild();
    check(bars.length === want, `newer page: a page stamped ${own} that read ${served} showed ${bars.length} bars, not ${want}`);
    check(same(asked, [["./index.html", "no-cache"]]), "newer page: the check asked for " + JSON.stringify(asked));
  }
  const stamps = [...html.matchAll(/<meta name="gg-build" content="([^"]*)">/g)].map(m => m[1]);
  check(stamps.length === 1 && /^\d{4}-\d{2}-\d{2}-\d{4}$/.test(stamps[0]), "newer page: the stamp is not one date and time written year first: " + stamps);
}

// The title's shimmer ends, so a phone left open is not redrawing it all night.
{
  const style = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
  const rule = (/^\.title \.shine \{([^}]*)\}/m.exec(style) || [])[1] || "";
  const runs = (/animation:([^;]*);/.exec(rule) || [])[1] || "";
  check(/\bshine\b/.test(runs) && /\s[1-9]\d*\s*$/.test(runs) && !/infinite/.test(rule), "title: the shimmer has no end: " + runs.trim());
}

// The page draws before the font sheet answers, and still gets it with scripts turned off.
{
  const sheets = part => (part.match(/<link\b[^>]*>/g) || []).filter(l => l.includes("fonts.googleapis.com/") && /rel="stylesheet"/.test(l));
  const outside = sheets(html.replace(/<noscript>[\s\S]*?<\/noscript>/g, ""));
  const inside = (html.match(/<noscript>[\s\S]*?<\/noscript>/g) || []).flatMap(sheets);
  const address = l => /href="([^"]*)"/.exec(l)[1];
  check(outside.length === 1 && outside.every(l => /media="print"/.test(l) && /onload="this\.media='all'"/.test(l)), "fonts: a slow font sheet holds the page blank: " + outside);
  check(inside.length === 1 && !/media=/.test(inside[0]) && address(inside[0]) === address(outside[0]), "fonts: a page with scripts turned off does not get the same sheet");
}

// A late read from the old year is ignored on the real board and taken on the test board.
for (const [search, want] of [["", 2027], ["?board=test", 2026]]) {
  const server = makeBoard(night([], { year: 2027, rev: 3 }));
  const page = await openPage(server, { search });
  check(page.gg.S.year === 2027, "year: the page did not take the 2027 board");
  page.gg.adopt(night([beer("aaaa", 1)], { rev: 90 }));
  await settle();
  check(page.gg.S.year === want, `year: the ${search ? "test" : "real"} board shows ${page.gg.S.year} after an answer from 2026`);
}

// Wiping the test board starts its count again from 0, and an open page follows. The real board still
// refuses an answer older than the one it shows.
for (const [search, want] of [["", 1], ["?board=test", 0]]) {
  const server = makeBoard(night([beer("aaaa", 1)], { rev: 40 }));
  const page = await openPage(server, { search });
  check(page.gg.S.pours.length === 1, "wipe: the page did not take the board at 40");
  server.board = night([], { rev: 0 });
  await page.gg.poll();
  await settle();
  check(page.gg.S.pours.length === want, `wipe: the ${search ? "test" : "real"} board shows ${page.gg.S.pours.length} pours after an answer at 0`);
}

// Keyboard focus. These checks need a page whose buttons are really replaced by a redraw, so this one
// keeps a small tree: a section's body reads its controls out of the markup the page writes, and a
// control in focus that a redraw takes away drops focus to the body, as a browser does.
const TAGS = /<(button|input|select|textarea|summary|form|a)\b([^>]*)>/g;
const node = (tag, more = {}, kids = []) => {
  const n = { ...element(), tagName: tag.toUpperCase(), id: "", name: "", type: "", className: "", isConnected: true, parentElement: null, children: kids, attrs: {}, ...more };
  n.setAttribute = (k, v) => { n.attrs[k] = v; };
  n.contains = o => { for (; o; o = o.parentElement) if (o === n) return true; return false; };
  n.closest = sel => {
    for (let e = n; e; e = e.parentElement) {
      if (sel === "[hidden], [inert]") { if (e.hidden || e.inert) return e; }
      else if (sel.startsWith("section") && ["SECTION", "HEADER", "FOOTER"].includes(e.tagName)) return e;
      else if (sel[0] === "#" && e.id === sel.slice(1)) return e;
      else if (sel === "[data-act]" && e.dataset.act) return e;
      else if (sel === "[data-pid]" && e.dataset.pid) return e;
      else if (sel === ".editor" && e.className === "editor") return e;
      else if ([".voter", ".votes", ".guesses", "form"].includes(sel)) return element();
    }
    return null;
  };
  kids.forEach(k => { k.parentElement = n; });
  return n;
};
const treePage = async (server, opts) => {
  const page = await openPage(server, { ...opts, tree(page, els) {
    const body = els.get("body");
    const focusable = n => { n.focus = () => { if (n.isConnected && !n.closest("[hidden], [inert]")) page.active = n; }; return n; };
    // A node whose controls come from its markup.
    const drawn = id => {
      const n = node("div", { id });
      let markup = "", controls = [];
      Object.defineProperty(n, "innerHTML", { get: () => markup, set(v) {
        controls.forEach(c => { c.isConnected = false; });
        if (controls.includes(page.active)) page.active = body;
        markup = v; controls = []; let form = null;
        for (const [, tag, rest] of v.replace(/<\/form>/g, "<a data-end>").matchAll(TAGS)) {
          if (rest === " data-end") { form = null; continue; }
          const at = {};
          for (const [, k, val] of rest.matchAll(/([\w-]+)="([^"]*)"/g)) at[k] = val;
          const c = focusable(node(tag, { id: at.id || "", name: at.name || "", type: at.type || "", value: at.value || "", className: at.class || "", parentElement: form || n }));
          for (const k in at) if (k.startsWith("data-")) c.dataset[k.slice(5)] = at[k];
          if (tag === "form") {
            form = c; c.within = [];
            // The note and the buttons under the camera are no controls of this tree, so each form holds stand-ins.
            const parts = { ".snap-note": element(), ".snap-more": Object.assign(element(), { hidden: true }), ".photo-btn": element(), '[data-act="lens"]': element() };
            parts[".snap-more"].querySelector = sel => parts[sel];
            const named = k => c.within.find(i => i.tagName === "INPUT" && i.name === k && i.type !== "radio");
            c.querySelector = sel => parts[sel] || (/^input\[name=/.test(sel) ? named(/"(.*)"/.exec(sel)[1]) : c.within[0]) || null;
            c.matches = sel => sel === "." + c.className;
            c.fields = Object.defineProperties({}, Object.fromEntries(["name", "brewery", "style"].map(k => [k, { get: () => named(k)?.value, enumerable: true }])));
          } else if (form) form.within.push(c);
          controls.push(c);
        }
      } });
      n.controls = () => controls;
      els.set("#" + id, n);
      return n;
    };
    const section = (name, bodyId, extra = []) => {
      const h = focusable(node("h2", { id: name + "-h" })), b = drawn(bodyId);
      els.set("#" + h.id, h);
      const sec = node("section", { id: name }, [h, ...extra, b]);
      sec.querySelectorAll = () => [...extra, ...b.controls()];
      sec.querySelector = () => h;
      els.set("#" + name, sec);
      return sec;
    };
    const focusBtn = focusable(node("button", { id: "focus-btn" }));
    focusBtn.dataset = { act: "focus" };
    els.set("#focus-btn", focusBtn);
    const now = section("now", "now-body", [focusBtn]), board = section("board", "board-list"), awards = section("awards", "awards-body");
    const grid = node("div", { id: "main-grid" }, [now, board]);
    const header = node("header"), footer = node("footer"), log = section("log", "log-body");
    const main = node("main", {}, [header, grid, awards, log, footer]);
    const ribbon = node("div", { id: "ribbon" }), toast = els.get("#toast");
    node("body", {}, [ribbon, main]);
    els.set("main", main);
    els.set("body > .ribbon", ribbon);
    Object.assign(page, { header, footer, now, board, log, main, ribbon, toastEl: toast, grid });
    page.find = sel => {
      const m = /^#([\w-]+) (?:\.([\w-]+)|((?:\[data-[\w-]+="[^"]*"\])+))$/.exec(sel);
      if (!m) return undefined;
      const host = { now: "now-body", "board-list": "board-list", "log-body": "log-body" }[m[1]];
      if (!host) return null;
      const want = [...(m[3] || "").matchAll(/data-([\w-]+)="([^"]*)"/g)];
      return els.get("#" + host).controls().find(c => (m[2] ? c.className === m[2] : want.every(([, k, v]) => c.dataset[k] === v))) || null;
    };
    page.active = body;
  } });
  // Enter on a button that has the focus.
  page.press = async sel => {
    const b = page.find(sel);
    if (!b) throw new Error("no button " + sel);
    b.focus();
    page.events.click.forEach(fn => fn({ target: b }));
    await settle();
  };
  page.at = () => { const a = page.active; return a === page.el("body") || !a ? "BODY" : a.dataset.act || a.name || a.id || a.className; };
  return page;
};

// The pour view covers the page, so nothing behind it takes the focus.
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const page = await treePage(server, { search: "?board=test" });
  const behind = () => [page.header, page.board, page.log, page.footer, page.ribbon].map(n => n.inert);
  page.gg.setFocus(true);
  check(behind().every(Boolean), "pour view: part of the page behind it can still take the focus: " + behind());
  check(!page.main.inert && !page.grid.inert && !page.now.inert && !page.toastEl.inert, "pour view: the card itself, or the message line, was put out of reach");
  page.gg.setFocus(true);
  page.gg.setFocus(false);
  check(!behind().some(Boolean), "pour view: closing it left part of the page out of reach: " + behind());
  // A section something else put out of reach stays that way.
  page.log.inert = true;
  page.gg.setFocus(true);
  page.gg.setFocus(false);
  check(page.log.inert && !page.board.inert, "pour view: closing it opened a section it had not covered");
  page.log.inert = false;
  // Another phone calls the night final.
  page.gg.setFocus(true);
  page.find('#now [data-act="vote"]').focus();
  server.board.pours = [beer("aaaa", 1)];
  server.board.final = server.now;
  server.board.rev += 1;
  await page.gg.poll();
  check(page.gg.S.final && !behind().some(Boolean), "pour view: a final night closed it and left the page out of reach");
  check(page.at() === "now-h", "focus: a final night from another phone dropped the focus, now on " + page.at());
}

// A press that redraws its own section keeps the focus in it.
{
  const server = makeBoard(night([beer("aaaa", 1)]));
  const page = await treePage(server);
  const steps = [
    ['#log-body [data-act="tab"][data-tab="stash"]', "tab"],
    ['#log-body [data-act="stash-open"]', "snap"],
    ['#log-body [data-act="stash-close"]', "stash-open"],
    ['#board-list [data-act="toggle-row"]', "toggle-row"],
    ['#board-list [data-act="edit"]', "vote"],
    ['#board-list [data-act="cancel-edit"]', "edit"],
    ['#now [data-act="cycle-puller"]', "cycle-puller"],
    ['#now [data-act="new-pour"]', "now-h"],
    ['#now [data-act="open-reveal"]', "snap"],
    ['#now [data-act="close-reveal"]', "open-reveal"],
  ];
  for (const [sel, want] of steps) {
    await page.press(sel);
    check(page.at() === want, `focus: ${sel} left it on ${page.at()}, not ${want}`);
  }
  // The vote that opens every ballot draws the whole card again.
  for (const n of ["Mike", "Bill", "Brennan", "Nick", "AJ", "Gannan"]) {
    await page.press(`#now [data-act="vote"][data-name="${n}"][data-v="up"]`);
    check(page.at() === "vote" && page.active.dataset.name === n && page.active.dataset.v === "up", `focus: ${n}'s vote left it on ${page.at()}`);
  }
  // Putting the beer on the board takes the form away.
  await page.press('#now [data-act="open-reveal"]');
  const form = page.find("#now .reveal-form");
  form.fields = { name: "Newcomer", brewery: "", style: "", provider: "" };
  form.matches = sel => sel === ".reveal-form";
  page.events.submit.forEach(fn => fn({ target: form, preventDefault() {} }));
  await settle();
  check(page.at() === "now-h", "focus: putting a beer on the board left it on " + page.at());
}

// A page that can draw the recap card. `cards` takes each dialog it opens, newest last.
const recapPage = async (server, cards, { open = treePage, tweak = null } = {}) => {
  let page = null;
  const brush = new Proxy({}, { get: (_, k) => (k === "measureText" ? () => ({ width: 1 }) : () => brush), set: () => true });
  page = await open(server, { open: treePage, tweak: ctx => {
    if (tweak) tweak(ctx);
    ctx.Path2D = class {};
    const make = ctx.document.createElement;
    ctx.document.createElement = tag => {
      if (tag === "canvas") return { getContext: () => brush, toBlob: done => done(new Blob(["x"])) };
      if (tag !== "div") return make(tag);
      const button = node("button"), box = node("div", {}, [button]), on = {};
      button.focus = () => { page.active = button; };
      box.addEventListener = (type, fn) => { on[type] = fn; };
      box.querySelector = () => button;
      box.remove = () => { box.isConnected = button.isConnected = false; page.active = page.el("body"); };
      cards.push({ box, button, on });
      return box;
    };
  } });
  return page;
};
const closeRecap = card => card.on.click({ target: { closest: () => ({ dataset: { recap: "close" } }) } });

// Closing the recap card gives the focus back to the button that opened it.
{
  const server = makeBoard(night([beer("aaaa", 1)], { final: 5 }));
  const cards = [];
  const page = await recapPage(server, cards);
  for (const how of ["Escape", "Close"]) {
    cards.length = 0;
    await page.press('#now [data-act="recap"]');
    const card = cards[0];
    check(card && page.active === card.button && page.main.inert, "recap: the card did not open and take the focus: " + page.toasts.join(" | "));
    if (!card) break;
    if (how === "Escape") card.on.keydown({ key: "Escape" });
    else closeRecap(card);
    check(!page.main.inert && page.at() === "recap", `recap: closing the card with ${how} left the focus on ${page.at()}`);
  }
}

// The install button goes away once the browser's question is answered, and the focus stays near it.
{
  const page = await treePage(makeBoard(night([beer("aaaa", 1)])));
  const control = (tag, more) => { const n = node(tag, { parentElement: page.footer, ...more }); n.focus = () => { page.active = n; }; return n; };
  const install = control("button", { id: "install-btn", dataset: { act: "install" } }), next = control("button", { id: "next-btn" });
  page.footer.querySelectorAll = () => [install, next];
  page.footer.querySelector = () => null;
  const find = page.find;
  page.find = sel => (sel === "#install-btn" ? install : find(sel));
  let answer;
  page.events.beforeinstallprompt.forEach(fn => fn({ preventDefault() {}, prompt() {}, userChoice: new Promise(r => { answer = r; }) }));
  await page.press("#install-btn");
  check(!install.hidden && page.active === install, "install: the button went away before the question was answered");
  answer({ outcome: "accepted" });
  await settle();
  check(install.hidden && page.active === next, "install: the button that went away left the focus on " + page.at());
  // The browser can say it is installed before it answers the question.
  page.events.beforeinstallprompt.forEach(fn => fn({ preventDefault() {} }));
  install.focus();
  page.events.appinstalled.forEach(fn => fn({}));
  check(install.hidden && page.active === next, "install: an installed page left the focus on " + page.at());
}

// Another phone's change keeps the focus where it was, and never takes it when nothing had it.
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const page = await treePage(server);
  page.find('#now [data-act="vote"][data-name="AJ"][data-v="side"]').focus();
  const was = page.active;
  server.apply({ op: "vote", pid: "aaaa", name: "Bill", v: "down" });
  await page.gg.poll();
  check(page.active !== was && page.at() === "vote" && page.active.dataset.name === "AJ" && page.active.dataset.v === "side", "focus: another phone's vote moved it to " + page.at());
  page.active = page.el("body");
  server.apply({ op: "vote", pid: "aaaa", name: "Mike", v: "up" });
  await page.gg.poll();
  check(page.gg.S.pours[0].votes.Mike === "up" && page.at() === "BODY", "focus: another phone's vote took it with nothing in focus, now on " + page.at());
}

// Picking the biggest surprise draws its list again. The focus goes to the heading, never back into the list,
// because the awards wait on another phone's change while a list in them has the focus.
{
  const server = makeBoard(night([beer("aaaa", 1), beer("bbbb", 2)]));
  const page = await treePage(server);
  const list = page.el("#awards-body").controls().find(c => c.tagName === "SELECT");
  list.matches = sel => sel === 'select[data-act="surprise"]';
  list.value = "aaaa";
  list.focus();
  page.events.change.forEach(fn => fn({ target: list }));
  await settle();
  check(page.gg.S.surprise === "aaaa" && page.at() === "awards-h", "focus: picking the biggest surprise left it on " + page.at());
  server.apply({ op: "surprise", pid: "bbbb" });
  await page.gg.poll();
  check(/<p class="win">Beer 2<\/p>/.test(page.el("#awards-body").innerHTML), "awards: a pick on this phone held back the pick another phone made");
}

// Everyone's thumbs on one pour, in the order of the names: u up, s sideways, d down, a dash for none.
const NAMES = ["Mike", "Bill", "Brennan", "Nick", "AJ", "Gannan"];
const thumbs = marks => Object.fromEntries(NAMES.map((n, i) => [n, { u: "up", s: "side", d: "down" }[marks[i]]]).filter(([, v]) => v));
// One award's card, as the page wrote it.
const award = (page, title) => (page.el("#awards-body").innerHTML.split("<article").find(c => c.includes(`<h3>${title}</h3>`)) || "").replace(/\s+/g, " ");
// A pick made in one of the lists on the card.
const pick = async (page, name, value) => {
  const list = page.find(`#now [data-act="guess"][data-name="${name}"]`);
  list.matches = sel => sel === 'select[data-act="guess"]';
  list.value = value;
  list.focus();
  page.events.change.forEach(fn => fn({ target: list }));
  await settle();
};

// A guess list keeps the focus after a pick. The card still follows the other phones.
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const page = await treePage(server);
  const card = () => page.el("#now-body").innerHTML;
  await pick(page, "Nick", "Bill");
  check(server.board.pours[0].guesses.Nick === "Bill", "card: the guess did not land");
  server.apply({ op: "vote", pid: "aaaa", name: "Bill", v: "down" });
  await page.gg.poll();
  check(card().includes("<b>1</b> of 6 in"), "card: a pick here held back another phone's vote");
  server.apply({ op: "reveal", pid: "aaaa", name: "Newcomer", brewery: "", style: "", provider: "" });
  server.apply({ op: "pour", pid: "bbbb" });
  await page.gg.poll();
  check(card().includes("Pour 2 ") && !card().includes('data-pid="aaaa"'), "card: a pick here held the card on the earlier pour");
  // A list being read waits out a vote on its own pour, and never a reveal.
  const list = page.find('#now [data-act="guess"][data-name="AJ"]');
  list.focus();
  server.apply({ op: "vote", pid: "bbbb", name: "Bill", v: "up" });
  await page.gg.poll();
  check(list.isConnected && page.active === list, "card: another phone's vote took away a list in use");
  server.apply({ op: "reveal", pid: "bbbb", name: "Second", brewery: "", style: "", provider: "" });
  await page.gg.poll();
  check(card().includes("Pour 3 is next"), "card: a list in use held back a reveal");
}

// The first reveal of a pour stands: a form left open on a second phone sends nothing.
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const page = await treePage(server);
  const first = { name: "Newcomer", brewery: "Maker", style: "Pilsner", provider: "Bill" };
  await page.press('#now [data-act="open-reveal"]');
  const form = page.find("#now .reveal-form");
  form.fields = { name: "Newcomer", brewery: "", style: "", provider: "" };
  form.matches = sel => sel === ".reveal-form";
  form.within.find(c => c.name === "name").focus();
  server.apply({ op: "reveal", pid: "aaaa", ...first });
  await page.gg.poll();
  page.events.submit.forEach(fn => fn({ target: form, preventDefault() {} }));
  await settle();
  check(same(fields(server.board.pours[0]), first) && same(fields(page.gg.S.pours[0]), first), "reveal: a form left open replaced the reveal another phone made: " + JSON.stringify(fields(server.board.pours[0])));
  check(server.posts.length === 0 && /already/.test(page.toasts.at(-1) || "") && page.gg.UI.mode === "vote", "reveal: the open form was sent, or nothing said why it was not");
}
{
  // A reveal made here while not connected, after another phone's.
  const server = makeBoard(night([pour("aaaa", 1)]));
  const page = await treePage(server);
  await page.press('#now [data-act="open-reveal"]');
  const form = page.find("#now .reveal-form");
  form.fields = { name: "Newcomer", brewery: "", style: "", provider: "" };
  form.matches = sel => sel === ".reveal-form";
  page.online = false;
  page.events.submit.forEach(fn => fn({ target: form, preventDefault() {} }));
  await settle();
  server.apply({ op: "reveal", pid: "aaaa", name: "Newcomer", brewery: "Maker", style: "Pilsner", provider: "Bill" });
  await page.reconnect();
  check(server.board.pours[0].brewery === "Maker" && page.gg.S.pours[0].provider === "Bill" && !page.gg.outbox.length, "reveal: a reveal sent late replaced the first one");
}

// The answer to a change made here arrives after the live message for a later one. The later board stays.
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  let sock = null, hold = null;
  const page = await openPage(server, { tweak: ctx => {
    ctx.WebSocket = ctx.window.WebSocket = class { constructor() { this.readyState = 1; sock = this; } send() {} close() {} };
    const answer = ctx.fetch;
    ctx.fetch = async (url, init = {}) => {
      const res = await answer(url, init);
      if (init.method === "POST") await new Promise(go => { hold = go; });
      return res;
    };
  } });
  await page.vote("aaaa", "Nick", "up");
  server.apply({ op: "vote", pid: "aaaa", name: "Bill", v: "down" });
  sock.onmessage({ data: JSON.stringify({ type: "state", ...server.state() }) });
  hold();
  await settle();
  check(same(page.gg.S.pours[0].votes, { Nick: "up", Bill: "down" }), "order: a late answer put the older board back: " + JSON.stringify(page.gg.S.pours[0].votes));
}

// The set awards take the night's average over every beer, one with no bringer named included.
{
  const set = (provider, ...marks) => marks.map(m => ({ provider, votes: thumbs(m) }));
  const board = (...sets) => night(sets.flat().map((x, i) => beer("beer" + i, i + 1, x)));
  let page = await openPage(makeBoard(board(set("Mike", "uuuuuu", "uuuuud"), set("Bill", "uuuuuu", "uuuuuu", "uuuudd"), set("", "dddddd"))));
  check(award(page, "Top Shelf").includes("Mike and Bill") && award(page, "Bottom Shelf").includes("Every set is tied so far."), "awards: a beer with no bringer is left out of the night's average: " + award(page, "Top Shelf"));
  check(award(page, "Top Shelf").includes("Mike: 5.5 points a beer over 2 beers") && award(page, "Top Shelf").includes("Bill: 5.3 points a beer over 3 beers"), "awards: a tie for Top Shelf prints one winner's figures for both: " + award(page, "Top Shelf"));
  page = await openPage(makeBoard(board(set("Mike", "uuuddd", "uudddd"), set("Bill", "uuuddd", "uuuddd", "uuuuud"), set("", "uuuuuu", "uuuuuu", "uuuuuu"))));
  const feud = award(page, "Family Feud");
  check(feud.includes("Mike and Bill"), "awards: a beer with no bringer is left out of the night's split: " + feud);
  check(feud.includes("Mike: 2.5 up and 3.5 down") && feud.includes("Bill: 3.7 up and 2.3 down"), "awards: a tie for Family Feud prints one winner's figures for both: " + feud);
}

// Tied tasters each show their own figures, and share one line when the figures match.
{
  const at = marks => makeBoard(night(marks.map((m, i) => beer("beer" + i, i + 1, { votes: thumbs(m) }))));
  let page = await openPage(at(["---ud-", "---du-", "---s--"]));
  const critic = award(page, "Toughest Critic"), easy = award(page, "Easiest to Please");
  check(critic.includes("Nick and AJ") && critic.includes("Nick: 1 thumbs down out of 3 votes") && critic.includes("AJ: 1 thumbs down out of 2 votes"), "awards: a tie for Toughest Critic prints one winner's figures for both: " + critic);
  check(easy.includes("Nick: 1 thumbs up out of 3 votes") && easy.includes("AJ: 1 thumbs up out of 2 votes"), "awards: a tie for Easiest to Please prints one winner's figures for both: " + easy);
  page = await openPage(at(["---ud-", "---du-"]));
  check(award(page, "Toughest Critic").split("win-sub").length === 2 && award(page, "Toughest Critic").includes('win-sub">1 thumbs down out of 2 votes'), "awards: tied tasters with the same figures no longer share one line: " + award(page, "Toughest Critic"));
}

// The lagers are compared with the other beers only once there is another beer.
{
  const server = makeBoard(night([beer("aaaa", 1, { style: "Pilsner", votes: thumbs("uuuudd") }), pour("bbbb", 2)]));
  const page = await openPage(server);
  const text = () => page.el("#styles-body").innerHTML;
  check(text().includes("of 6 points a lager") && !text().includes("for everything else"), "lagers: a night of nothing but lagers is compared with beers it does not have");
  server.apply({ op: "reveal", pid: "bbbb", name: "Newcomer", brewery: "", style: "Stout", provider: "" });
  await page.gg.poll();
  check(text().includes("against <b>0</b> for everything else"), "lagers: the other beers' figure is missing");
}

// A tap that draws the whole page again keeps a form half filled in on this phone.
{
  const KEY = "goldens-guzzlers-admin";
  const stash = Array.from({ length: 11 }, (_, i) => ({ id: "stash" + i, name: "Kept " + i, brewery: "", style: "", at: 1 }));
  const library = { boards: {}, marks: { bringBack: {} }, stash, years: [2026], libRev: 0 };
  const server = makeBoard(night([beer("aaaa", 1), beer("bbbb", 2), pour("cccc", 3)]), library);
  const page = await treePage(server, { storage: new Map([[KEY, "1900000000000." + "a".repeat(64)]]) });
  await page.gg.loadLibrary();
  await page.press('#now [data-act="open-reveal"]');
  let form = page.find("#now .reveal-form");
  await page.press('#board-list [data-act="toggle-row"][data-pid="aaaa"]');
  check(form.isConnected && page.gg.UI.mode === "reveal" && page.find('#board-list [data-act="edit"]'), "form: opening a row emptied the reveal form");
  await page.press('#log-body [data-act="tab"][data-tab="stash"]');
  await page.press('#log-body [data-act="stash-open"]');
  form = page.find("#log-body .stash-form");
  await page.press('#log-body [data-act="log-all"]');
  check(form.isConnected && /Save or cancel/.test(page.toasts.at(-1) || ""), "form: asking for the whole list emptied the stash form");
  await page.press('#board-list [data-act="toggle-row"][data-pid="bbbb"]');
  check(form.isConnected, "form: opening a row emptied the stash form");
  await page.press('#log-body [data-act="stash-close"]');
  await page.press('#log-body [data-act="log-all"]');
  check(page.el("#log-body").innerHTML.includes("Show the first ten"), "form: the whole list does not open with no form on screen");
  await page.press('#log-body [data-act="tab"][data-tab="all"]');
  await page.press('#log-body [data-act="log-edit"][data-id="aaaa"]');
  form = page.find("#log-body .log-edit");
  const star = page.find('#log-body [data-act="bring-back"][data-name="Beer 2"]');
  await page.press('#log-body [data-act="bring-back"][data-name="Beer 2"]');
  check(form.isConnected && /Bringing it back/.test(star.outerHTML || ""), "form: bringing a beer back emptied the beer log fix, or left the button as it was");
  check(server.library.marks.bringBack["beer 2|maker"]?.name === "Beer 2", "marks: a beer to bring back was not saved on the board: " + page.toasts.join(" | "));
  const ban = page.find('#log-body [data-act="ban"][data-name="Beer 2"]');
  await page.press('#log-body [data-act="ban"][data-name="Beer 2"]');
  check(form.isConnected && /Unban/.test(ban.outerHTML || ""), "form: banning a beer emptied the beer log fix, or left the button as it was");
  check(server.library.marks.banned?.["beer 2|maker"]?.name === "Beer 2" && !server.library.marks.bringBack["beer 2|maker"], "marks: a ban was not saved on the board: " + page.toasts.join(" | "));
  // Saving still closes its own form.
  form.fields = { name: "Fixed", brewery: "Maker", style: "Pilsner", provider: "Bill" };
  page.gg.saveLogEdit(form);
  await settle();
  check(!page.find("#log-body .log-edit") && page.el("#log-body").innerHTML.includes("Fixed"), "form: saving the beer log fix left its form open");
}

// On a blind pour still short of six votes the card is not drawn again, so the pressed row changes by hand.
{
  const server = makeBoard(night([pour("aaaa", 1, { votes: thumbs("uu----") })]));
  const page = await openPage(server);
  const lit = () => {
    const has = new Set(), el = element();
    el.attrs = {};
    el.classList = { add: c => has.add(c), remove: c => has.delete(c), toggle(c, on = !has.has(c)) { if (on) has.add(c); else has.delete(c); }, contains: c => has.has(c) };
    el.setAttribute = (k, v) => { el.attrs[k] = v; };
    return el;
  };
  const row = lit(), box = element(), count = element();
  const three = ["up", "side", "down"].map(v => Object.assign(lit(), { dataset: { pid: "aaaa", name: "Nick", v } }));
  three.forEach(b => { b.closest = sel => ({ ".voter": row, ".votes": box })[sel] || null; });
  row.querySelectorAll = sel => (sel === ".t" ? three : []);
  row.querySelector = () => null;
  box.querySelector = sel => (sel === ".count" ? count : null);
  let at = 0;
  for (const [v, on, cast, what] of [["up", "up", 3, "a first thumb"], ["down", "down", 3, "a change of thumb"], ["down", "", 2, "a thumb taken back"]]) {
    page.gg.doVote(three.find(b => b.dataset.v === v), at += 5000);
    await settle();
    const shows = three.filter(b => b.classList.contains("on")).map(b => b.dataset.v).join();
    check(shows === on, `thumb: after ${what} the lit thumb is "${shows}", not "${on}"`);
    check(three.every(b => b.attrs["aria-pressed"] === String(b.dataset.v === on)), `thumb: after ${what} a screen reader is told ` + JSON.stringify(three.map(b => b.attrs["aria-pressed"])));
    check(row.classList.contains("has") === !!on && count.innerHTML === `<b>${cast}</b> of 6 in`, `thumb: after ${what} the row or its count is wrong: ${count.innerHTML}`);
    check((server.board.pours[0].votes.Nick || "") === on, `thumb: ${what} did not reach the board`);
  }
}

// A thumb or a guess on the card shows at once everywhere this phone counts it.
{
  const server = makeBoard(night([pour("aaaa", 1, { votes: thumbs("uuuuu-") })]));
  const page = await openPage(server);
  const rows = [];
  page.find = sel => (sel === "#board-list .pending-row" ? { replaceWith: el => rows.push(el.markup) } : undefined);
  const make = page.document.createElement;
  page.document.createElement = tag => {
    const t = make(tag);
    t.content = { get firstElementChild() { return { markup: t.innerHTML }; } };
    return t;
  };
  await page.vote("aaaa", "Gannan", "down");
  check(/6 of 6 thumbs in/.test(rows[0] || ""), "counts: the sixth thumb left the pending row at the old count: " + rows);
}
{
  const server = makeBoard(night([pour("aaaa", 1, { votes: thumbs("uuuuu-") })]));
  const page = await treePage(server);
  await page.press('#now [data-act="open-reveal"]');
  const form = page.find("#now .reveal-form");
  form.fields = { name: "Newcomer", brewery: "", style: "", provider: "Bill" };
  form.matches = sel => sel === ".reveal-form";
  page.events.submit.forEach(fn => fn({ target: form, preventDefault() {} }));
  await settle();
  await page.press('#now [data-act="vote"][data-name="Gannan"][data-v="up"]');
  check(/<h3>Gannan<i>1 vote<\/i>/.test(page.el("#tasters-body").innerHTML), "counts: a thumb on a revealed pour is missing from the tasters");
  check(page.el("#log-body").innerHTML.includes("6 of 6 points"), "counts: a thumb on a revealed pour is missing from the beer log");
  await pick(page, "Nick", "Bill");
  check(page.el("#now-body").innerHTML.includes("Guessed right: <b>Nick</b>, 1 of 1."), "counts: a guess on a revealed pour is missing from the verdict");
  check(award(page, "Beer Detective").includes("1 of 1 guesses right"), "counts: a guess on a revealed pour is missing from the awards: " + award(page, "Beer Detective"));
  check(page.el("#tasters-body").innerHTML.includes("Guessed who brought it: 1 of 1 right."), "counts: a guess on a revealed pour is missing from the tasters");
}

// The offline worker.
{
  const cacheStore = new Map([["./", "KEPT PAGE"]]);
  const timers = [];
  let handler, install, net;
  const asked = [];
  const cache = { put: async (k, r) => { cacheStore.set(k, await r.text()); }, addAll: async list => { asked.push(...list); } };
  vm.runInNewContext(swSource, {
    self: { addEventListener: (t, f) => { if (t === "fetch") handler = f; if (t === "install") install = f; }, skipWaiting: async () => {}, location: { origin: "https://h" } },
    caches: { open: async () => cache, match: async k => (cacheStore.has(k) ? new Response(cacheStore.get(k)) : undefined) },
    fetch: (...a) => net(...a), setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {},
    URL, Date, Response, Promise,
    // Node's own Request refuses an address with no site in front.
    Request: class { constructor(url, init = {}) { this.url = url; this.cache = init.cache; } },
  });
  // The store fills from the site itself, never from the browser's own copy.
  const ICONS = ["manifest.json", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png"];
  let filled = Promise.reject(new Error("no install"));
  filled.catch(() => {});
  install({ waitUntil: p => { filled = p; } });
  await filled;
  check(same(asked.map(r => r.url), ["./", ...ICONS]), "offline store: it is filled with " + JSON.stringify(asked));
  check(asked.length > 0 && asked.every(r => r.cache === "reload"), "offline store: a file can come from the browser's own copy");
  // The icons are served from the store first, so new ones need a new SHELL name. When this fails,
  // raise SHELL in sw.js and write both values here.
  const bytes = createHash("sha256");
  ICONS.forEach(f => bytes.update(readFileSync(join(root, "goldens-guzzlers", f))));
  const shell = (/^const SHELL = '([^']+)';$/m.exec(swSource) || [])[1];
  const pinned = [shell, bytes.digest("hex").slice(0, 16)];
  check(same(pinned, ["goldens-guzzlers-shell-v4", "867fa0f607cbe0bc"]), "offline store: the icons and the SHELL name did not change together: " + pinned.join(" "));
  const PAGE = "https://h/goldens-guzzlers/";
  // Opens an address. `wait` runs the timers, as if the seconds had passed.
  const open = async (url, wait) => {
    timers.length = 0;
    let shown = "nothing", keep = Promise.resolve();
    handler({
      request: { method: "GET", mode: "navigate", url },
      respondWith: p => p.then(async r => { shown = r.status + " " + (await r.text()); }, () => { shown = "error"; }),
      waitUntil: p => { keep = p; },
    });
    await settle();
    if (wait) { timers.forEach(t => t.fn()); await settle(); }
    return { shown, keep };
  };
  net = async () => { throw new TypeError("offline"); };
  check((await open(PAGE)).shown === "200 KEPT PAGE", "offline: no network did not open the kept page");
  net = async () => new Response("unavailable", { status: 503 });
  check((await open(PAGE)).shown === "200 KEPT PAGE", "offline: a 503 was shown in place of the kept page");
  for (const status of [429, 408]) {
    let asks = 0;
    net = async () => { asks++; return new Response("too busy", { status }); };
    const busy = await open(PAGE);
    check(busy.shown === "200 KEPT PAGE" && asks === 1, `offline: a ${status} showed ${busy.shown} after ${asks} requests`);
  }
  net = async () => new Response("gone", { status: 404 });
  check((await open(PAGE)).shown === "404 gone", "offline: a page that is gone was hidden by the kept one");
  let answer;
  net = () => new Promise(r => { answer = r; });
  const slow = await open(PAGE, true);
  check(slow.shown === "200 KEPT PAGE", "offline: a site that never answers showed " + slow.shown);
  check(timers.length === 1 && timers[0].ms >= 3000 && timers[0].ms <= 5000, "offline: the wait is not about four seconds");
  answer(new Response("LATE PAGE"));
  await slow.keep;
  check(cacheStore.get("./") === "LATE PAGE", "offline: a slow answer was not kept for the next opening");
  // The button for a newer page waits for the network, and opens the kept page only when it fails.
  net = () => new Promise(r => { answer = r; });
  let newer = "nothing";
  timers.length = 0;
  handler({ request: { method: "GET", mode: "navigate", url: PAGE + "?fresh=1" }, respondWith: p => p.then(async r => { newer = await r.text(); }), waitUntil() {} });
  await settle();
  timers.forEach(t => t.fn());
  await settle();
  check(newer === "nothing", "offline: the button for a newer page opened the kept one after four seconds");
  answer(new Response("LATE PAGE"));
  await settle();
  check(newer === "LATE PAGE", "offline: the button for a newer page showed " + newer);
  net = async () => { throw new TypeError("offline"); };
  check((await open(PAGE + "?fresh=1")).shown === "200 LATE PAGE", "offline: the button for a newer page opened nothing with no network");
  net = async () => new Response("PNG BYTES");
  check((await open(PAGE + "icon-512.png")).shown === "200 PNG BYTES", "offline: an icon did not open by its address");
  check(cacheStore.get("./") === "LATE PAGE", "offline: an icon opened by its address replaced the kept page");
  net = async () => new Response("NEW PAGE");
  check((await open(PAGE + "index.html?fresh=1")).shown === "200 NEW PAGE" && cacheStore.get("./") === "NEW PAGE", "offline: the newest page was not shown and kept");
  cacheStore.clear();
  net = async () => new Response("unavailable", { status: 503 });
  check((await open(PAGE)).shown === "503 unavailable", "offline: with nothing kept, the site's own answer was hidden");
}

// A change stays in the outbox until the board itself settles it. A page from the network in between
// (a sign-in page, a block, a timeout) is not the board's answer, and the board's own word that one
// address sent too many changes only puts the change off.
{
  const notJSON = async () => { throw new SyntaxError("Unexpected token <"); };
  const between = [
    ["a 403 page that is not the board's", { ok: false, status: 403, json: notJSON }],
    ["a 429 from the board", { ok: false, status: 429, json: async () => ({ error: "Too many changes from this address. Try again later." }) }],
    ["a 408", { ok: false, status: 408, json: async () => ({ error: "Request Timeout" }) }],
    ["a 200 page that cannot be read", { ok: true, status: 200, json: notJSON }],
    ["a 200 with no board in it", { ok: true, status: 200, json: async () => ({ ok: true }) }],
    ["a 404 with no error in words", { ok: false, status: 404, json: async () => ({}) }],
  ];
  for (const [what, answer] of between) {
    const server = makeBoard(night([pour("aaaa", 1)]));
    let inTheWay = answer;
    const page = await openPage(server, { tweak: ctx => {
      const real = ctx.fetch;
      ctx.fetch = async (url, init = {}) => (init.method === "POST" && inTheWay ? { text: async () => "", ...inTheWay } : real(url, init));
    } });
    await page.vote("aaaa", "Nick", "up");
    check(page.gg.outbox.length === 1 && page.stored().length === 1, `kept: ${what} dropped the vote from the outbox`);
    check(page.el("#sync").dataset.state === "offline", `kept: after ${what} the line reads ${page.el("#sync").dataset.state}`);
    check(page.toasts.length === 0, `kept: ${what} was shown as the board's refusal: ${page.toasts.join(" | ")}`);
    inTheWay = null;
    await page.reconnect();
    check(server.board.pours[0].votes.Nick === "up" && page.gg.outbox.length === 0 && page.stored().length === 0, `kept: the vote did not land once ${what} was out of the way`);
  }
  // The board's own no still settles the change, with the board's words.
  const server = makeBoard(night([pour("aaaa", 1)]));
  const page = await openPage(server);
  page.gg.send({ op: "vote", pid: "gone", name: "Nick", v: "up" });
  await settle();
  check(page.gg.outbox.length === 0 && page.stored().length === 0 && /not on the board/.test(page.toasts.join(" ")), "kept: a change the board refused stayed in the outbox: " + page.toasts.join(" | "));
}

// A fix names the rows it changed. One that waited offline is set against the board before it goes.
{
  // The same rows, in whatever order the board keeps them.
  const rowsSame = (a, b) => same(Object.entries(a || {}).sort(), Object.entries(b || {}).sort());
  const open = async (more = {}) => {
    const server = makeBoard(night([beer("aaaa", 1, { votes: { Nick: "up", AJ: "up" }, guesses: { Nick: "Bill" } })]));
    Object.assign(server, more);
    const page = await openPage(server);
    return { server, page };
  };
  // The editor moves Nick's thumb to sideways, clears AJ's, and fixes the brewery.
  const fix = async page => {
    page.gg.startEdit("aaaa");
    page.inEditor = true;
    await page.vote("aaaa", "Nick", "side");
    await page.vote("aaaa", "AJ", "up");
    page.gg.saveEdit({ dataset: { pid: "aaaa" }, fields: fields(page.gg.S.pours[0], { brewery: "Fixed" }) });
    page.inEditor = false;
    await settle();
  };
  {
    const { server, page } = await open();
    await fix(page);
    const sent = server.posts[server.posts.length - 1];
    check(same(sent.voteRows, { Nick: "side", AJ: "" }) && sent.guessRows === undefined && sent.guesses === undefined, "rows: the fix does not name just the rows it changed: " + JSON.stringify(sent));
    check(same(sent.votes, { Nick: "side" }), "rows: the fix no longer carries the whole list for a board from before rows");
    check(!("held" in sent), "rows: what the fix replaced was posted");
    check(same(server.board.pours[0].votes, { Nick: "side" }) && server.board.pours[0].brewery === "Fixed", "rows: the fix did not land");
  }
  // While the fix waits, another phone enters Bill's vote and AJ's guess. Both boards keep them.
  for (const beforeRows of [false, true]) {
    const which = beforeRows ? "a board from before rows" : "the board";
    const { server, page } = await open({ beforeRows });
    page.online = false;
    await fix(page);
    check(page.gg.outbox.length === 1 && server.posts.length === 0, `waited: the fix did not wait offline on ${which}`);
    server.apply({ op: "vote", pid: "aaaa", name: "Bill", v: "down" });
    server.apply({ op: "guess", pid: "aaaa", name: "AJ", who: "Mike" });
    server.now += 60000;
    await page.reconnect();
    const p = server.board.pours[0], sent = server.posts[server.posts.length - 1];
    check(rowsSame(p.votes, { Nick: "side", Bill: "down" }), `waited: on ${which} a vote entered while the fix waited was erased, left ${JSON.stringify(p.votes)}`);
    check(rowsSame(p.guesses, { Nick: "Bill", AJ: "Mike" }), `waited: on ${which} a guess entered while the fix waited was erased, left ${JSON.stringify(p.guesses)}`);
    check(p.brewery === "Fixed" && page.gg.outbox.length === 0, `waited: the fix did not land on ${which}`);
    check(rowsSame(sent.votes, { Nick: "side", Bill: "down" }), `waited: the whole list sent to ${which} was not built from the board as it stood: ${JSON.stringify(sent.votes)}`);
    check(page.toasts.every(t => !/another phone/.test(t)), `waited: a fix nobody overtook was reported as late on ${which}`);
  }
  // While the fix waits, another phone moves the very row it changed. The newer thumb stays.
  for (const beforeRows of [false, true]) {
    const which = beforeRows ? "a board from before rows" : "the board";
    const { server, page } = await open({ beforeRows });
    page.online = false;
    await fix(page);
    server.apply({ op: "vote", pid: "aaaa", name: "Nick", v: "down" });
    server.now += 60000;
    await page.reconnect();
    const p = server.board.pours[0], sent = server.posts[server.posts.length - 1];
    check(same(p.votes, { Nick: "down" }), `late: on ${which} the fix that waited put back an older thumb, left ${JSON.stringify(p.votes)}`);
    check(same(sent.voteRows, { AJ: "" }), `late: the overtaken row was still sent to ${which}: ${JSON.stringify(sent.voteRows)}`);
    check(p.brewery === "Fixed", `late: the rest of the fix did not land on ${which}`);
    check(/another phone/.test(page.toasts.join(" ")) && /Nick on pour 1/.test(page.toasts.join(" ")), `late: the page did not say whose row was left alone on ${which}: ${page.toasts.join(" | ")}`);
  }
  // Every row of the fix overtaken: its words still go, and it carries no list at all.
  {
    const { server, page } = await open();
    page.online = false;
    await fix(page);
    server.apply({ op: "vote", pid: "aaaa", name: "Nick", v: "down" });
    server.apply({ op: "vote", pid: "aaaa", name: "AJ", v: "side" });
    server.apply({ op: "vote", pid: "aaaa", name: "Bill", v: "up" });
    server.now += 60000;
    await page.reconnect();
    const p = server.board.pours[0], sent = server.posts[server.posts.length - 1];
    check(sent.votes === undefined && sent.voteRows === undefined, "late: a fix with every row overtaken still sent a list: " + JSON.stringify(sent));
    check(rowsSame(p.votes, { Nick: "down", AJ: "side", Bill: "up" }) && p.brewery === "Fixed", "late: a fix with every row overtaken moved a vote, left " + JSON.stringify(p.votes));
  }
  // A fix sent at once is not checked against a second read of the board.
  {
    const { server, page } = await open();
    const reads = server.reads;
    await fix(page);
    check(server.reads === reads, "rows: a fix sent at once read the board first");
  }
}

// A fix sends the words changed in its form. A word another phone corrected while the form was open stays.
for (const where of ["editor", "log"]) {
  const openForm = async () => {
    const server = makeBoard(night([beer("aaaa", 1)]));
    const page = await openPage(server);
    if (where === "editor") page.gg.startEdit("aaaa");
    else { page.gg.LOG.editing = "aaaa"; page.gg.renderLog(); }
    const shown = fields(page.gg.S.pours[0]);
    const save = async more => {
      page.gg[where === "editor" ? "saveEdit" : "saveLogEdit"]({ dataset: { pid: "aaaa" }, fields: { ...shown, ...more } });
      const local = plain(page.gg.S.pours[0]);
      await settle();
      return local;
    };
    const correct = more => server.apply({ op: "edit", pid: "aaaa", ...more });
    return { server, page, save, correct };
  };
  {
    const { server, page, save, correct } = await openForm();
    correct({ name: "Right Name", style: "Helles", provider: "AJ" });
    await page.gg.poll();
    const local = await save({ brewery: "Fixed" });
    const want = { name: "Right Name", brewery: "Fixed", style: "Helles", provider: "AJ" };
    check(same(fields(server.board.pours[0]), want), `words: the ${where} put back a word another phone corrected, left ${JSON.stringify(fields(server.board.pours[0]))}`);
    check(same(fields(local), want), `words: after a save in the ${where} the page shows ${JSON.stringify(fields(local))}`);
    const sent = server.posts.at(-1);
    check(sent.name === "Right Name" && sent.brewery === "Fixed" && !("style" in sent) && !("provider" in sent) && !("held" in sent), `words: the ${where} sent more than it changed: ${JSON.stringify(sent)}`);
  }
  {
    // A word cleared in the form is a change like any other.
    const { server, save } = await openForm();
    await save({ name: "New Name", style: "" });
    check(same(fields(server.board.pours[0]), { name: "New Name", brewery: "Maker", style: "", provider: "Bill" }), `words: a new name and a cleared style from the ${where} did not land`);
  }
  {
    // The fix changes the style and the brewery and waits offline behind a newer name and a newer style.
    const { server, page, save, correct } = await openForm();
    page.online = false;
    await save({ brewery: "Fixed", style: "Bock" });
    correct({ name: "Right Name", style: "Helles" });
    server.now += 60000;
    await page.reconnect();
    check(same(fields(server.board.pours[0]), { name: "Right Name", brewery: "Fixed", style: "Helles", provider: "Bill" }), `words late: a fix from the ${where} left ${JSON.stringify(fields(server.board.pours[0]))}`);
    check(page.toasts.some(t => /another phone/.test(t) && /the style of pour 1/.test(t) && !/name|brewery/.test(t)), `words late: the ${where} did not name just the style: ${page.toasts.join(" | ")}`);
    check(page.gg.outbox.length === 0 && same(fields(page.gg.S.pours[0]), fields(server.board.pours[0])), `words late: the page does not show the board after a fix from the ${where}`);
  }
  {
    // The fix changes the name, and another phone changes it too.
    const { server, page, save, correct } = await openForm();
    page.online = false;
    await save({ name: "Older Name", brewery: "Fixed" });
    correct({ name: "Right Name" });
    server.now += 60000;
    await page.reconnect();
    check(server.board.pours[0].name === "Right Name" && server.board.pours[0].brewery === "Fixed", `words late: an older name from the ${where} replaced a newer one`);
    check(/the name of pour 1/.test(page.toasts.join(" ")), `words late: the ${where} did not name the name: ${page.toasts.join(" | ")}`);
  }
  {
    // Nobody else touched the pour. The doubled space is one the board takes out.
    const { server, page, save } = await openForm();
    page.online = false;
    await save({ brewery: "Twin  Oaks" });
    if (where === "editor") page.gg.startEdit("aaaa"); else { page.gg.LOG.editing = "aaaa"; page.gg.renderLog(); }
    await save({ brewery: "Third Oaks" });
    server.now += 60000;
    await page.reconnect();
    check(server.board.pours[0].brewery === "Third Oaks" && !page.toasts.some(t => /another phone/.test(t)), `words late: two fixes of one word from the ${where} were taken for another phone's: ${page.toasts.join(" | ")}`);
  }
}

// A request that never answers is given up on, and what waited behind it goes out.
for (const stalls of ["the post", "its answer", "the read before a late vote"]) {
  const server = makeBoard(night([pour("aaaa", 1)]));
  const timers = new Map();
  let ids = 0, stall = false;
  const page = await openPage(server, { tweak: ctx => {
    const real = ctx.fetch;
    ctx.setTimeout = (fn, ms) => { timers.set(++ids, { fn, at: server.now + (ms || 0) }); return ids; };
    ctx.clearTimeout = id => { timers.delete(id); };
    // Ends only on its signal, as a request with nobody at the other end does.
    const never = init => new Promise((_, no) => { if (init.signal) init.signal.addEventListener("abort", () => no(new Error("aborted"))); });
    ctx.fetch = async (url, init = {}) => {
      if (!stall || (init.method === "POST") !== (stalls !== "the read before a late vote")) return real(url, init);
      stall = false;
      return stalls === "its answer" ? { ok: true, status: 200, json: () => never(init), text: async () => "" } : never(init);
    };
  } });
  const pass = async ms => {
    server.now += ms;
    for (const [id, t] of [...timers]) if (t.at <= server.now) { timers.delete(id); t.fn(); }
    await settle();
  };
  if (stalls === "the read before a late vote") {
    page.online = false;
    await page.vote("aaaa", "Nick", "up");
    server.now += 60000;
    stall = true;
    await page.reconnect();
  } else {
    stall = true;
    await page.vote("aaaa", "Nick", "up");
  }
  await page.vote("aaaa", "AJ", "side");
  check(!stall && page.gg.outbox.length === 2 && server.posts.length === 0, `stalled: ${stalls} did not hold the votes, so this case tests nothing`);
  await pass(19000);
  check(page.gg.outbox.length === 2 && page.el("#sync").dataset.state === "saving", `stalled: ${stalls} was given up on too soon`);
  await pass(2000);
  check(page.el("#sync").dataset.state === "offline", `stalled: ${stalls} was never given up on, and the line reads ${page.el("#sync").dataset.state}`);
  await pass(20000);
  check(same(server.board.pours[0].votes, { Nick: "up", AJ: "side" }) && page.gg.outbox.length === 0, `stalled: after ${stalls} the votes did not land, left ${JSON.stringify(server.board.pours[0].votes)}`);
  server.apply({ op: "vote", pid: "aaaa", name: "Bill", v: "down" });
  await page.gg.poll();
  check(page.gg.S.pours[0].votes.Bill === "down" && page.el("#sync").dataset.state === "live", `stalled: after ${stalls} another phone's vote was not drawn`);
}

// A drawing fault is logged as one. Only a board that did not answer reads as a lost connection.
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const logged = [];
  const page = await openPage(server, { tweak: ctx => { ctx.console = { ...console, error: (...a) => logged.push(a) }; } });
  server.apply({ op: "vote", pid: "aaaa", name: "Bill", v: "down" });
  page.find = sel => { if (sel.startsWith("#log-body")) throw new Error("a drawing fault"); };
  let thrown = null;
  try { await page.gg.poll(); } catch (e) { thrown = e; }
  delete page.find;
  check(!thrown && page.el("#sync").dataset.state === "live", "drawing: a drawing fault reads as " + page.el("#sync").dataset.state + (thrown ? ", and it escaped the poll" : ""));
  check(logged.length === 1 && /drawing it failed/.test(logged[0][0]) && logged[0][1] && logged[0][1].message === "a drawing fault", "drawing: the fault was not logged: " + JSON.stringify(logged.map(l => String(l[0]))));
  page.online = false;
  await page.gg.poll();
  check(page.el("#sync").dataset.state === "offline" && logged.length === 1, "drawing: a board that did not answer is not shown as offline, or was logged as a drawing fault");
}

// The beer log with a form open: locking the admin takes the admin's buttons out of it, and deleting a
// stash entry takes out only that row. What was typed in the form stays.
{
  const KEY = "goldens-guzzlers-admin";
  const key = "1900000000000." + "a".repeat(64);
  const library = () => ({ boards: {}, marks: { bringBack: {} }, years: [2026], libRev: 0, stash: [
    { id: "stash001", name: "Lake Fog Pils", brewery: "", style: "", who: "", at: 1 },
    { id: "stash002", name: "Hop Goblin", brewery: "", style: "", who: "", at: 2 },
  ] });
  const ADMIN_ONLY = '#log-body [data-act="stash-remove"], #log-body [data-act="ban"]';
  const open = async (more = {}) => {
    const page = await openPage(makeBoard(night([beer("aaaa", 1)], more), library()), { storage: new Map([[KEY, key]]) });
    const asked = [];
    page.document.querySelectorAll = sel => { asked.push(sel); return page.rows ? page.rows(sel) : []; };
    return { page, asked };
  };
  const openForm = page => {
    page.gg.LOG.tab = "stash"; page.gg.LOG.adding = true;
    page.gg.renderLog();
    page.logBody.innerHTML += "<!--typed-->";
  };
  for (const final of [0, 5]) {
    const { page } = await open(final ? { final } : {});
    openForm(page);
    check(page.gg.isAdmin() && page.logBody.innerHTML.includes('data-act="stash-remove"') && page.logBody.innerHTML.includes('class="stash-form"'), "lock: the test could not open the stash form beside a delete button");
    const taken = [];
    page.rows = sel => (sel.startsWith(ADMIN_ONLY) ? [{ remove() { taken.push(sel); } }, { remove() { taken.push(sel); } }] : []);
    page.gg.dropAdmin();
    check(!page.gg.isAdmin() && page.logBody.innerHTML.endsWith("<!--typed-->"), "lock: locking the admin wiped the open form");
    check(taken.length === 2, "lock: with a form open, the admin's buttons were left in the log");
    check(taken.every(sel => sel.includes('.star[data-act="log-edit"]') === !!final), `lock: on a ${final ? "final" : "open"} night the edit buttons were ${final ? "left" : "taken"}`);
  }
  {
    // With no form open the log is drawn again, so nothing is taken out by hand.
    const { page, asked } = await open();
    page.gg.LOG.tab = "stash";
    page.gg.renderLog();
    page.gg.dropAdmin();
    check(!page.logBody.innerHTML.includes('data-act="stash-remove"') && !asked.some(sel => sel.startsWith(ADMIN_ONLY)), "lock: with no form open the log was not simply drawn again");
  }
  // Deleting a stash entry. The dialog's answer is typed by a stand-in.
  const deleted = (page, where) => {
    const sent = page.server.posts.find(o => o.op === "stash-remove");
    check(sent?.admin === key && sent.confirm === "DELETE", `stash: ${where}, the delete went out without the admin's key or the word DELETE`);
    check(same(page.server.library.stash.map(s => s.id), ["stash001"]), `stash: ${where}, the board kept ` + JSON.stringify(page.server.library.stash.map(s => s.id)));
  };
  {
    const { page } = await open();
    openForm(page);
    const gone = [];
    const row = sid => ({ dataset: { sid }, closest: sel => (sel === ".log-item" ? { remove() { gone.push(sid); } } : null) });
    page.rows = sel => (sel === '#log-body [data-act="stash-remove"]' ? [row("stash001"), row("stash002")] : []);
    const answer = typeDelete(page);
    const done = page.gg.removeFromStash("stash002");
    await answer();
    await done;
    await settle();
    check(page.logBody.innerHTML.endsWith("<!--typed-->"), "stash: deleting an entry wiped the open form");
    check(same(gone, ["stash002"]), "stash: with a form open, the deleted entry's row was not the one taken out: " + JSON.stringify(gone));
    deleted(page, "with a form open");
  }
  {
    const { page, asked } = await open();
    page.gg.LOG.tab = "stash";
    page.gg.renderLog();
    const answer = typeDelete(page);
    const done = page.gg.removeFromStash("stash002");
    await answer();
    await done;
    check(!page.logBody.innerHTML.includes("Hop Goblin") && page.logBody.innerHTML.includes("Lake Fog Pils") && !asked.includes('#log-body [data-act="stash-remove"]'), "stash: with no form open, the log was not drawn again without the deleted entry");
    deleted(page, "with no form open");
  }
}

// The pour view covers the header, so its own card says when the phone is not connected.
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const storage = new Map();
  const page = await openPage(server, { storage });
  const line = () => page.el("#now-sync").textContent;
  page.gg.setFocus(true);
  check(line() === "", "pour line: a connected board shows a line on the card: " + line());
  page.online = false;
  await page.vote("aaaa", "Nick", "up");
  check(page.gg.outbox.length === 1 && line().startsWith("Not connected. Changes stay on this phone"), "pour line: a vote that never left this phone shows no word of it on the card: " + line());
  await page.reconnect();
  check(page.gg.outbox.length === 0 && line() === "", "pour line: the card still says it is not connected after it reconnects: " + line());
  storage.set = () => { throw new Error("full"); };
  page.online = false;
  await page.vote("aaaa", "AJ", "up");
  check(/Keep this page open/.test(line()), "pour line: with storage full the card does not say to keep the page open: " + line());
  const card = html.slice(html.indexOf('id="now"'), html.indexOf('id="now-body"'));
  check(card.includes('id="now-sync"') && /^\.now-sync \{ display: none; \}$/m.test(html) && /^#now\.focus \.now-sync \{ display: block;/m.test(html), "pour line: the line is not on the card, or does not show in the pour view alone");
}

// The television view hides the header, so it has a line of its own.
{
  const server = makeBoard(night([beer("aaaa", 1)]));
  const page = await openPage(server, { search: "?tv" });
  const line = () => page.el("#tv-sync").textContent;
  check(line() === "", "television: a connected board shows a line: " + line());
  page.online = false;
  await page.gg.poll();
  check(line() === "Not connected. These standings may be old.", "television: a lost connection is not shown: " + line());
  page.online = true;
  await page.gg.poll();
  check(line() === "", "television: the line stays after the board answers: " + line());
  const cold = await openPage(server, { search: "?tv", online: false });
  const words = () => cold.el("#tv-now").innerHTML + cold.el("#tv-board").innerHTML;
  check(/has not loaded/.test(words()) && !/starts soon|Pour 1 is next|first reveal lands/.test(words()), "television: a board never read is drawn as a night about to start: " + words());
  check(cold.el("#tv-sync").textContent === "Not connected.", "television: with no board read the line says " + cold.el("#tv-sync").textContent);
  cold.online = true;
  await cold.gg.poll();
  check(/Beer 1/.test(words()), "television: the board was not drawn once it was read");
}

// A phone that kept no board says so, and starts nothing on the empty one made up in its place.
for (const kind of ["an empty board", "a beer in its coozie"]) {
  const server = makeBoard(night(kind === "an empty board" ? [] : [pour("aaaa", 1, { votes: { Bill: "up" } })]));
  const storage = new Map();
  const copied = [];
  const clipboard = ctx => { ctx.navigator.clipboard = { writeText: async text => { copied.push(text); } }; };
  const page = await openPage(server, { storage, online: false, tweak: clipboard });
  const press = (p, data) => {
    const b = element();
    b.dataset = data;
    b.closest = sel => (sel === "[data-act]" ? b : null);
    p.events.click.forEach(fn => fn({ target: b, preventDefault() {}, stopPropagation() {} }));
  };
  const now = () => page.el("#now-body").innerHTML;
  const unread = (p, when) => {
    const body = p.el("#now-body").innerHTML;
    check(/has not loaded/.test(body) && !body.includes("data-act"), `not read: ${when} the card offers a pull on a board nobody has read`);
    check(["pours", "up", "side", "down", "pct"].every(k => p.el("#st-" + k).textContent === "--"), `not read: ${when} the counts read as real ones`);
    check(/has not loaded/.test(p.el("#board-list").innerHTML), `not read: ${when} the standings read as empty`);
  };
  unread(page, "at the start");
  page.gg.newPour();
  ["cycle-puller", "random-puller"].forEach(act => press(page, { act }));
  await settle();
  check(page.gg.S.pours.length === 0 && page.gg.outbox.length === 0 && page.gg.S.nextPuller === beerFresh().nextPuller && page.toasts.filter(t => /has not loaded/.test(t)).length === 3, "not read: a pull or a puller was taken: " + JSON.stringify(page.gg.outbox));
  // The copy, the recap, and the final standings have nothing to say about a board nobody has read.
  const admin = new Map([["goldens-guzzlers-admin", "1900000000000." + "a".repeat(64)]]);
  const keeper = await openPage(server, { storage: admin, online: false, tweak: clipboard });
  check(keeper.gg.isAdmin(), "not read: the test could not sign the admin in");
  for (const act of ["copy", "recap", "final"]) {
    keeper.toasts.length = 0;
    press(keeper, { act });
    await settle();
    check(same(keeper.toasts, ["The board has not loaded yet."]), `not read: ${act} answered from the made-up board: ` + keeper.toasts.join(" | "));
  }
  check(!copied.length && !keeper.gg.outbox.length && !keeper.gg.S.final, "not read: the made-up standings were copied or made final: " + copied.join(" | "));
  // A past year kept on this phone is a real board, so its copy and its recap still work.
  const kept = new Map([["goldens-guzzlers-library", JSON.stringify({ boards: { 2025: night([beer("aaaa", 1, { votes: { Bill: "up" } })], { year: 2025 }) }, marks: { bringBack: {}, banned: {} }, stash: [] })]]);
  const past = await openPage(server, { storage: kept, online: false, tweak: clipboard });
  press(past, { act: "view-year", year: "2025" });
  press(past, { act: "copy" });
  await settle();
  check(copied.length === 1 && /Beer 1/.test(copied[0]) && /copied/.test(past.toasts.at(-1) || ""), "not read: a past year could not be copied: " + past.toasts.join(" | "));
  press(past, { act: "recap" });
  await settle();
  check(past.toasts.some(t => /Making the recap/.test(t)) && !past.toasts.some(t => /has not loaded/.test(t)), "not read: a past year's recap was turned away: " + past.toasts.join(" | "));
  // A list change still goes in the outbox, and never stores the made-up board.
  page.gg.send({ op: "bringback", name: "Beer 1", brewery: "Maker", style: "", on: true });
  await settle();
  check(page.gg.outbox.length === 1 && !storage.has("goldens-guzzlers-board"), "not read: the made-up board was kept on the phone");
  unread(await openPage(server, { storage, online: false }), "opened again");
  await page.reconnect();
  check(page.gg.outbox.length === 0 && storage.has("goldens-guzzlers-board"), "not read: the board was not kept once it was read");
  check(kind === "an empty board" ? now().includes('data-act="new-pour"') && String(page.el("#st-pours").textContent) === "0" : now().includes('data-act="vote"') && page.gg.S.pours[0].votes.Bill === "up", `not read: ${kind} was not drawn once it was read`);
}

// A page with a clock that moves, and requests that can be left with no answer.
const clockPage = async (server, opts = {}) => {
  const timers = new Map(), beats = new Map();
  let ids = 0;
  const line = { stall: () => false };
  const page = await (opts.open || openPage)(server, { ...opts, tweak: ctx => {
    if (opts.tweak) opts.tweak(ctx);
    const real = ctx.fetch;
    ctx.setTimeout = (fn, ms) => { timers.set(++ids, { fn, at: server.now + (ms || 0) }); return ids; };
    ctx.clearTimeout = id => { timers.delete(id); };
    ctx.setInterval = (fn, ms) => { beats.set(++ids, { fn, ms }); return ids; };
    ctx.clearInterval = id => { beats.delete(id); };
    ctx.fetch = (url, init = {}) => (line.stall(String(url), init)
      ? new Promise((_, no) => { if (init.signal) init.signal.addEventListener("abort", () => no(new Error("aborted"))); })
      : real(url, init));
  } });
  page.line = line;
  page.beat = ms => { [...beats.values()].filter(b => b.ms === ms).forEach(b => b.fn()); };
  page.pass = async ms => {
    server.now += ms;
    for (const [id, t] of [...timers]) if (t.at <= server.now) { timers.delete(id); t.fn(); }
    await settle();
  };
  return page;
};

// The regular read is given up on too, and an old one that fails late says nothing about a board that
// has answered since.
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const page = await clockPage(server);
  const state = () => page.el("#sync").dataset.state;
  page.line.stall = () => true;
  page.gg.poll();
  await page.pass(19000);
  check(state() === "live", "silent read: it was given up on too soon, and the line reads " + state());
  await page.pass(2000);
  check(state() === "offline", "silent read: it was never given up on, and the line reads " + state());
  page.line.stall = () => false;
  await page.gg.poll();
  check(state() === "live", "silent read: the next answer left the line at " + state());
  page.line.stall = () => true;
  page.gg.poll();
  await page.pass(5000);
  page.line.stall = () => false;
  await page.gg.poll();
  await page.pass(16000);
  check(state() === "live", "silent read: an old read that failed after a newer answer turned the line to " + state());
}

// On a line that goes silent, a tap in the pour view leaves the card's line up while it waits for an answer.
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const page = await clockPage(server);
  const line = () => page.el("#now-sync").textContent;
  page.gg.setFocus(true);
  page.line.stall = () => true;
  await page.vote("aaaa", "Nick", "up");
  check(line() === "", "silent tap: a page that was connected shows a line while it saves: " + line());
  await page.pass(21000);
  check(line().startsWith("Not connected"), "silent tap: a vote with no answer is not named on the card: " + line());
  await page.vote("aaaa", "Bill", "down");
  check(page.el("#sync").dataset.state === "saving" && line().startsWith("Not connected"), "silent tap: a second vote took the line away: " + line());
  page.line.stall = () => false;
  await page.pass(21000);
  await page.pass(16000);
  check(page.gg.outbox.length === 0 && line() === "", "silent tap: the line stays after the board answers: " + line());
  check(same(server.board.pours[0].votes, { Nick: "up", Bill: "down" }), "silent tap: a vote was lost, left " + JSON.stringify(server.board.pours[0].votes));
}

// A tap the phone's storage would not take is never said to stay on this phone, even before it is given up on.
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const storage = new Map();
  const page = await clockPage(server, { storage });
  const line = () => page.el("#now-sync").textContent;
  page.gg.setFocus(true);
  page.line.stall = () => true;
  page.gg.poll();
  await page.pass(21000);
  check(/Changes stay on this phone/.test(line()), "unstored tap: a read given up on did not leave its line on the card: " + line());
  await page.vote("aaaa", "Nick", "up");
  check(/Changes stay on this phone/.test(line()), "unstored tap: a vote the phone did keep changed the line: " + line());
  // The page is saving already, so the next tap changes nothing but the line.
  storage.set = () => { throw new Error("full"); };
  await page.vote("aaaa", "Bill", "down");
  check(page.el("#sync").dataset.state === "saving" && /Keep this page open/.test(line()), "unstored tap: the card still says the change stays on this phone: " + line());
  page.line.stall = () => false;
  await page.pass(21000);
  await page.pass(16000);
  check(page.gg.outbox.length === 0 && line() === "", "unstored tap: the line stays after the board answers: " + line());
}
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const storage = new Map();
  const page = await clockPage(server, { storage });
  const line = () => page.el("#now-sync").textContent;
  page.gg.setFocus(true);
  storage.set = () => { throw new Error("full"); };
  page.line.stall = () => true;
  await page.vote("aaaa", "Nick", "up");
  check(line() === "", "unstored tap: a page that was connected shows a line while it saves: " + line());
  page.line.stall = () => false;
  await page.pass(21000);
  await page.pass(16000);
  page.line.stall = () => true;
  page.gg.poll();
  await page.pass(21000);
  check(page.gg.outbox.length === 0 && /Changes stay on this phone/.test(line()), "unstored tap: a read given up on with nothing waiting did not leave its line: " + line());
  await page.vote("aaaa", "Bill", "down");
  check(page.el("#sync").dataset.state === "saving" && /Keep this page open/.test(line()), "unstored tap: the first tap after a failed read still says it stays on this phone: " + line());
}

// A live connection that sends nothing back for two pings is let go and opened again.
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const socks = [];
  const page = await clockPage(server, { tweak: ctx => {
    ctx.WebSocket = ctx.window.WebSocket = class {
      constructor() { this.readyState = 0; this.sent = 0; this.closed = false; socks.push(this); }
      send() { this.sent++; }
      close() { this.closed = true; }
    };
  } });
  const [first] = socks;
  first.readyState = 1;
  first.onopen();
  await settle();
  for (let i = 0; i < 4; i++) { page.beat(25000); first.onmessage({ data: "pong" }); }
  check(first.sent === 4 && !first.closed, "live line: a connection that answers its pings was let go");
  page.beat(25000);
  page.beat(25000);
  check(first.sent === 6 && !first.closed, "live line: a connection was let go before two pings went by");
  page.beat(25000);
  check(first.closed && socks.length === 1, "live line: a connection that stopped answering was kept");
  await page.pass(31000);
  check(socks.length === 2, "live line: no new connection was opened in its place");
}

// The beer log says when its lists have never loaded, and asks before a beer goes in the stash unseen.
{
  const stash = [{ id: "stash001", name: "Lake Fog Pils", brewery: "", style: "", who: "", at: 1 }];
  const server = makeBoard(night([beer("aaaa", 1)]), { boards: {}, marks: { bringBack: {} }, stash, years: [2026], libRev: 0 });
  const storage = new Map(), asked = [];
  let down = true, say = false;
  const tweak = ctx => {
    const real = ctx.fetch;
    ctx.window.confirm = q => { asked.push(q); return say; };
    ctx.fetch = async (url, init) => (down && String(url).includes("view=library") ? { ok: false, status: 500, json: async () => ({ error: "down" }), text: async () => "" } : real(url, init));
  };
  const page = await openPage(server, { storage, tweak });
  await page.gg.loadLibrary();
  const log = p => p.logBody.innerHTML;
  const show = (p, tab, q = "") => { p.gg.LOG.tab = tab; p.gg.LOG.q = q; p.gg.renderLog(); return log(p); };
  const unread = p => {
    for (const tab of ["stash", "banned", "back", "repeat"]) {
      const text = show(p, tab);
      check(/have not loaded yet/.test(text) && /<b>--<\/b>/.test(text) && !/No beers waiting|No beer is banned|<b>0<\/b>/.test(text), `lists: with nothing loaded the ${tab} list reads as empty`);
    }
    const text = show(p, "all", "Hop Goblin");
    check(/have not loaded yet/.test(text) && !/Nobody has poured/.test(text) && text.includes('data-act="stash-open"'), "lists: with nothing loaded a search says nobody has poured it");
  };
  unread(page);
  const form = { fields: { name: "Lake Fog Pils", brewery: "", style: "", provider: "" } };
  page.gg.addToStash(form);
  check(asked.length === 1 && /has not loaded/.test(asked[0]) && page.gg.outbox.length === 0, "lists: a beer went in the stash with no word that the stash was never read: " + asked);
  // Said yes on a phone that is offline, the beer waits, and the made-up lists stay marked when kept.
  say = true;
  page.online = false;
  page.gg.addToStash(form);
  await settle();
  check(page.gg.outbox.length === 1 && storage.has("goldens-guzzlers-library"), "lists: a phone that is offline cannot add to the stash");
  storage.delete("goldens-guzzlers-outbox");
  const again = await openPage(server, { storage, tweak });
  unread(again);
  down = false;
  await again.gg.loadLibrary();
  asked.length = 0;
  say = false;
  check(show(again, "stash").includes("Lake Fog Pils") && !/have not loaded/.test(log(again)) && /No beer is banned/.test(show(again, "banned")), "lists: the real lists were not drawn once they loaded");
  again.gg.addToStash(form);
  check(asked.length === 1 && /already has/.test(asked[0]), "lists: a second copy of a stashed beer was not asked about: " + asked);
}
{
  // Lists that never answer are asked for again.
  const server = makeBoard(night([beer("aaaa", 1)]));
  const page = await clockPage(server);
  let tries = 0;
  page.line.stall = url => url.includes("view=library") && ++tries === 1;
  page.gg.loadLibrary();
  await page.pass(21000);
  await page.gg.poll();
  check(tries === 2, `lists: a read that never answered was asked for ${tries} times, not twice`);
}

// A photo on its way says so until the board answers. One that gets no answer is kept and sent again
// once the board answers, and one the board turns away is not.
{
  const server = makeBoard(night([beer("aaaa", 1), beer("bbbb", 2)]));
  const sent = [];
  let reply = null;
  const page = await clockPage(server, { tweak: ctx => {
    camera(ctx);
    const real = ctx.fetch;
    ctx.fetch = async (url, init = {}) => {
      if (!String(url).includes("photo=")) return real(url, init);
      sent.push(new URL(String(url), "https://test.invalid").searchParams.get("photo"));
      if (!page.online) throw new TypeError("Failed to fetch");
      return reply || { ok: true, status: 200, json: async () => server.state() };
    };
  } });
  const shown = new Set();
  const line = Object.assign(element(), { classList: { add: c => shown.add(c), remove: c => shown.delete(c) } });
  page.find = sel => (sel === "#photo-wait" ? line : undefined);
  const up = () => shown.has("show") && line.textContent === "Saving the photo\u2026";
  const waits = () => shown.has("show") && line.textContent === "The photo is waiting for the connection. Keep this page open.";
  const poll = async () => { await page.gg.poll(); await settle(); };
  page.line.stall = url => url.includes("photo=");
  const first = page.gg.uploadPhoto("aaaa", {});
  await settle();
  check(up(), "photo: nothing says the photo is being saved");
  await page.vote("aaaa", "Nick", "up");
  await page.pass(50000);
  check(up() && !page.toasts.some(t => /photo/i.test(t)), "photo: the line went away while the photo was still on its way");
  await page.pass(11000);
  await Promise.race([first, settle()]);
  check(waits(), "photo: an upload with no answer left the line at: " + line.textContent);
  page.line.stall = () => false;
  await poll();
  check(same(sent, ["aaaa"]) && !shown.has("show") && page.toasts.at(-1) === "Photo saved.", `photo: one that got no answer was sent ${sent.length} times after the board answered, and ended with: ${page.toasts.at(-1)}`);
  await poll();
  check(sent.length === 1, "photo: a saved photo was sent again");

  // No signal: the reveal and the photo wait together, and the pour lands before the photo is tried again.
  sent.length = 0;
  page.online = false;
  await page.vote("bbbb", "Nick", "up");
  await page.gg.uploadPhoto("bbbb", {});
  check(waits() && same(sent, ["bbbb"]), "photo: with no signal the photo was let go");
  await page.reconnect();
  check(same(sent, ["bbbb", "bbbb"]) && server.board.pours[1].votes.Nick === "up" && !shown.has("show"), "photo: it was not sent again once the waiting changes landed: " + sent);

  // A newer photo of the same pour takes the place of the one waiting.
  sent.length = 0;
  page.online = false;
  await page.gg.uploadPhoto("aaaa", {});
  await page.gg.uploadPhoto("aaaa", {});
  page.online = true;
  await poll();
  check(sent.length === 3, `photo: with one photo waiting and a newer one picked, ${sent.length - 2} went up afterwards`);

  // A page from the network in between is no answer, and a fault that stays is asked again half a minute apart.
  sent.length = 0;
  reply = { ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token <"); } };
  await page.gg.uploadPhoto("aaaa", {});
  check(waits(), "photo: a sign-in page was taken for the board's yes");
  await poll(); await poll(); await poll();
  check(sent.length === 2, `photo: a fault that stayed was asked ${sent.length} times at once`);
  reply = null;
  await page.pass(30000);
  await poll();
  check(sent.length === 3 && !shown.has("show"), "photo: after the wait it was not sent again");

  // The board's own no ends it, in the board's words.
  sent.length = 0;
  reply = { ok: false, status: 429, json: async () => ({ error: "Too many photos from this address. Try again later." }) };
  await page.gg.uploadPhoto("aaaa", {});
  await poll();
  check(sent.length === 1 && !shown.has("show") && /^Too many photos/.test(page.toasts.at(-1)), `photo: one the board turned away was sent ${sent.length} times and ended with: ${page.toasts.at(-1)}`);

  // A photo whose pour was deleted on another phone is let go.
  sent.length = 0;
  reply = null;
  page.online = false;
  await page.gg.uploadPhoto("bbbb", {});
  page.online = true;
  server.board.pours.pop();
  server.board.rev++;
  await poll();
  check(sent.length === 1 && !shown.has("show") && /no longer on the board/.test(page.toasts.at(-1)), "photo: one for a deleted pour went on waiting");

  // A photo that gets ahead of its own pull is turned away, and goes up once the pull has landed.
  sent.length = 0;
  page.online = false;
  page.gg.newPour();
  await settle();
  const pid = page.gg.S.pours.at(-1).id;
  page.online = true;
  reply = { ok: false, status: 400, json: async () => ({ error: "That pour is not on the board." }) };
  await page.gg.uploadPhoto(pid, {});
  check(waits() && page.gg.outbox.length === 1, "photo: one sent ahead of its pull was let go");
  reply = null;
  await page.reconnect();
  check(same(sent, [pid, pid]) && !shown.has("show"), "photo: one sent ahead of its pull was not sent again: " + sent);
}

// A photo taken without signal goes up under the pour the board kept, when another phone pulled the same beer.
{
  const server = makeBoard(night([beer("aaaa", 1)])), sent = [];
  const page = await clockPage(server, { tweak: ctx => { camera(ctx); takesPhotos(ctx, server, sent); } });
  const pid = await offlinePour(page);
  await page.gg.uploadPhoto(pid, {});
  server.apply({ op: "pour", pid: "other" });
  await page.reconnect();
  check(same(sent, [pid, "other"]) && same(page.toasts, ["Photo saved."]), `photo: on a folded pour it was sent for ${sent} and ended with: ${page.toasts.join(" | ")}`);
}

// A label read ends by itself, belongs to the can it was asked for, and offers the picture search only
// when the board holds that can's picture.
{
  // Each read is answered by hand: answers[n] holds the resolver of the nth.
  const answers = [];
  const page = await clockPage(makeBoard(night([])), { tweak: ctx => {
    camera(ctx);
    const real = ctx.fetch;
    ctx.fetch = (url, init = {}) => (String(url).includes("read=label") ? new Promise((yes, no) => { answers.push({ yes, no }); }) : real(url, init));
  } });
  const opened = [];
  page.window.open = url => { opened.push(decodeURIComponent(url)); };
  const openForm = () => {
    const parts = {
      ".snap-note": element(), ".snap-preview": element(), ".snap-more": Object.assign(element(), { hidden: true }),
      ".photo-btn": element(), '[data-act="lens"]': element(), '[data-act="web-search"]': element(),
    };
    for (const n of ["name", "brewery", "style"]) parts[`input[name="${n}"]`] = element();
    parts[".snap-more"].querySelector = sel => parts[sel];
    const form = Object.assign(element(), { isConnected: true, querySelector: sel => parts[sel] || null });
    const shown = sel => !parts[".snap-more"].hidden && !parts[sel].hidden;
    return { form, value: n => parts[`input[name="${n}"]`].value, note: () => parts[".snap-note"].textContent,
      buttons: () => [".photo-btn", '[data-act="lens"]', '[data-act="web-search"]'].map(sel => (shown(sel) ? "1" : "0")).join("") };
  };
  const answer = async (n, status, body) => { answers[n].yes({ ok: status < 400, status, json: async () => body }); await settle(); };
  const snap = async (f, front = true) => { page.gg.readLabel(f.form, {}, front); await settle(); };
  const GOOD = { ok: true, snap: "first", label: {}, known: {} };

  // No answer: only the web search is there until the limit, then the form says so.
  const slow = openForm();
  page.line.stall = url => url.includes("read=label");
  await snap(slow);
  check(slow.note() === "Reading the can\u2026" && slow.buttons() === "001", `label: while the can is read the form shows buttons ${slow.buttons()} and says ${slow.note()}`);
  await page.pass(40000);
  check(slow.note() === "Reading the can\u2026", "label: a slow read was given up on too soon");
  await page.pass(6000);
  check(/^The label could not be read\. Snap the can again, or type it in\./.test(slow.note()) && slow.buttons() === "101", `label: a read with no answer left buttons ${slow.buttons()} and: ${slow.note()}`);
  page.line.stall = () => false;

  // A good read, then failed ones: the first can is not searched again, and no note offers it.
  for (const [status, body, says] of [
    [502, null, /could not be read\. Snap the can again, or type it in\./],
    [429, { error: "Too many labels read from this address. Type this one in." }, /^Too many labels read from this address\. Type this one in\. Still blank/],
  ]) {
    const f = openForm();
    answers.length = opened.length = 0;
    await snap(f);
    await answer(0, 200, GOOD);
    check(f.buttons() === "111" && /Snap the back, or search by picture\./.test(f.note()), `label: a kept picture showed buttons ${f.buttons()} and: ${f.note()}`);
    page.gg.searchByPicture(f.form);
    check(opened.length === 1 && opened[0].includes("snap=first"), "label: the picture search did not open the can: " + opened);
    await snap(f);
    await answer(1, status, body);
    page.gg.searchByPicture(f.form);
    check(opened.length === 1, "label: after a failed read the picture search opened the can before: " + opened[1]);
    check(f.buttons() === "101" && says.test(f.note()) && !/search by picture/.test(f.note()), `label: a failed read with no picture showed buttons ${f.buttons()} and: ${f.note()}`);
  }

  // The first can answers after the second was snapped, once before the second's answer and once after it.
  for (const order of [[0, 1], [1, 0]]) {
    const f = openForm();
    answers.length = opened.length = 0;
    await snap(f);
    await snap(f);
    const bodies = [{ ok: true, snap: "first", label: { name: "Old Can", brewery: "Old Maker" } }, { ok: true, snap: "second", label: { name: "New Can" } }];
    for (const n of order) await answer(n, 200, bodies[n]);
    page.gg.searchByPicture(f.form);
    check(f.value("name") === "New Can" && f.value("brewery") === "" && opened[0].includes("snap=second"), `label: answers in the order ${order} left ${f.value("name")}, ${f.value("brewery")}, ${opened[0]}`);
  }

  // The back still fills in what the front left out, and the search keeps the front's picture.
  const both = openForm();
  answers.length = opened.length = 0;
  await snap(both);
  await answer(0, 200, { ...GOOD, label: { name: "New Can" } });
  await snap(both, false);
  check(both.buttons() === "111", "label: reading the back hid buttons: " + both.buttons());
  await answer(1, 200, { ok: true, snap: "back", label: { brewery: "Maker" } });
  page.gg.searchByPicture(both.form);
  check(both.value("name") === "New Can" && both.value("brewery") === "Maker" && opened[0].includes("snap=first"), "label: the back of the can was not added to the front");

  // What the reader fills in is kept as typed words are, with no key pressed after it.
  const reveal = openForm();
  Object.assign(reveal.form, { dataset: { pid: "aaaa" }, matches: sel => sel === ".reveal-form" });
  Object.defineProperty(reveal.form, "fields", { get: () => ({ name: reveal.value("name"), brewery: reveal.value("brewery"), style: reveal.value("style"), provider: "" }) });
  answers.length = 0;
  await snap(reveal);
  await answer(0, 200, { ...GOOD, label: { name: "New Can", brewery: "Maker" } });
  const kept = JSON.parse(page.storage.get("goldens-guzzlers-words") || "{}").reveal;
  check(kept?.name === "New Can" && kept.brewery === "Maker" && kept.pid === "aaaa", "label: what it read was not kept: " + JSON.stringify(kept));
}

// The admin password form gives its button back when nobody answers, and Cancel means the phone stays locked.
{
  const KEY = "goldens-guzzlers-admin";
  const key = "1900000000000." + "a".repeat(64);
  const open = async () => {
    const storage = new Map(), logins = [];
    const page = await clockPage(makeBoard(night([])), { storage, tweak: ctx => {
      const real = ctx.fetch;
      // An answer already on its way when the form closes ignores the signal.
      ctx.fetch = (url, init = {}) => (String(init.body).includes("admin-login") ? new Promise(yes => { logins.push(yes); }) : real(url, init));
    } });
    const parts = new Map(), on = {}, form = element(), dialog = element();
    let closes = 0;
    form.querySelector = sel => { if (!parts.has(sel)) parts.set(sel, Object.assign(element(), { select() {} })); return parts.get(sel); };
    form.addEventListener = (type, fn) => { on[type] = fn; };
    Object.assign(dialog, { querySelector: () => form, addEventListener: (type, fn) => { on[type] = fn; }, remove() { closes++; } });
    page.document.createElement = () => dialog;
    const done = page.gg.unlockAdmin();
    form.querySelector("input").value = "stand-in";
    return { page, storage, logins, done, closes: () => closes,
      button: form.querySelector('[type="submit"]'), error: form.querySelector(".dlg-err"),
      submit: async () => { on.submit({ preventDefault() {}, stopPropagation() {} }); await settle(); },
      cancel: async () => { on.click({ target: dialog }); await settle(); } };
  };
  const YES = { ok: true, status: 200, json: async () => ({ ok: true, admin: key }) };
  {
    const d = await open();
    d.page.line.stall = (url, init) => String(init.body).includes("admin-login");
    await d.submit();
    await d.page.pass(19000);
    check(d.button.disabled === true && d.error.textContent === "", "password: a slow login was given up on too soon");
    await d.page.pass(2000);
    check(d.button.disabled === false && /^No answer came from the board\./.test(d.error.textContent), `password: a login with no answer left the button ${d.button.disabled ? "off" : "on"} and said: ${d.error.textContent}`);
    // The second try goes through.
    d.page.line.stall = () => false;
    await d.submit();
    d.logins[0](YES);
    await d.done;
    check(d.page.gg.isAdmin() && d.storage.get(KEY) === key && d.closes() === 1 && d.page.el("#admin-btn").textContent === "Lock admin", "password: a login tried again did not unlock the phone");
  }
  {
    const d = await open();
    await d.submit();
    await d.cancel();
    d.logins[0](YES);
    await settle();
    check(!d.page.gg.isAdmin() && !d.storage.has(KEY), "password: an answer after Cancel unlocked the phone");
    check(d.closes() === 1, `password: the form was closed ${d.closes()} times, not once`);
  }
  {
    // Cancel also ends a request nobody is answering.
    const d = await open();
    let signal;
    d.page.line.stall = (url, init) => { if (!String(init.body).includes("admin-login")) return false; signal = init.signal; return true; };
    await d.submit();
    await d.cancel();
    check(!!signal && signal.aborted && d.closes() === 1, "password: Cancel left the request running");
  }
}

// A pour being fixed keeps what was typed through a tap that draws the whole page again.
{
  const KEY = "goldens-guzzlers-admin";
  const page = await treePage(makeBoard(night([beer("aaaa", 1), beer("bbbb", 2)])), { storage: new Map([[KEY, "1900000000000." + "a".repeat(64)]]) });
  const taken = [];
  page.document.querySelectorAll = sel => (sel === '#board-list .editor [data-act="remove"]'
    ? page.el("#board-list").controls().filter(c => c.dataset.act === "remove" && c.closest(".editor")).map(c => ({ remove() { taken.push(c.dataset.pid); } })) : []);
  await page.press('#board-list [data-act="toggle-row"][data-pid="aaaa"]');
  await page.press('#board-list [data-act="edit"]');
  const form = page.find("#board-list .editor");
  await page.press('#now [data-act="new-pour"]');
  check(form.isConnected && page.gg.S.pours.length === 3, "fix: pulling the next beer emptied the open fix");
  page.gg.dropAdmin();
  check(form.isConnected && !page.gg.isAdmin(), "fix: locking the admin emptied the open fix");
  check(same(taken, ["aaaa"]), "fix: locking the admin left the delete button in the open fix");
  await page.press('#board-list [data-act="cancel-edit"]');
  check(!form.isConnected && !page.find("#board-list .editor") && /still in the coozie/.test(page.el("#board-list").innerHTML), "fix: closing it did not draw the standings again");
}

// A thumb changed with all six in and the beer still blind moves the awards with the counts.
{
  const page = await openPage(makeBoard(night([pour("aaaa", 1, { votes: thumbs("uuuuuu") })])));
  check(!award(page, "Toughest Critic").includes("AJ"), "blind: the test's own start is wrong");
  await page.vote("aaaa", "AJ", "down");
  check(award(page, "Toughest Critic").includes("AJ") && award(page, "Toughest Critic").includes("1 thumbs down out of 1 votes"), "blind: a changed thumb left the awards on the old vote: " + award(page, "Toughest Critic"));
  // Before all six are in, a thumb gives nothing away.
  const early = await openPage(makeBoard(night([pour("aaaa", 1, { votes: thumbs("uuu---") })])));
  const was = early.el("#awards-body").innerHTML;
  await early.vote("aaaa", "Mike", "down");
  check(early.el("#awards-body").innerHTML === was, "blind: a thumb showed in the awards before all six were in");
}

// The page takes `fresh` out of its own address and leaves the rest.
{
  const at = [];
  await openPage(makeBoard(night([])), { search: "?board=test&fresh=5", tweak: ctx => { ctx.location.hash = ""; ctx.window.history = { replaceState: (a, b, url) => at.push(url) }; } });
  check(same(at, ["/goldens-guzzlers/?board=test"]), "fresh: the page's address became " + JSON.stringify(at));
}

// The spreadsheet of every year: words that open like a formula are kept as words, and numbers stay numbers.
{
  const files = [];
  const server = makeBoard(night([
    beer("aaaa", 1, { name: '=HYPERLINK("https://test.invalid","Princess Donut")', brewery: "+Maker", style: "-Pils", votes: { Nick: "up", Bill: "side" } }),
    beer("bbbb", 2, { name: "@Home", brewery: "A=B Brewing" }),
  ]));
  const page = await openPage(server, { tweak: ctx => {
    ctx.URL = class extends URL { static createObjectURL(blob) { files.push(blob); return "blob:x"; } static revokeObjectURL() {} };
  } });
  const btn = { ...element(), dataset: { act: "download" } };
  btn.closest = sel => (sel === "[data-act]" ? btn : null);
  for (const fn of page.events.click) await fn({ target: btn, preventDefault() {}, stopPropagation() {} });
  await settle();
  const text = files.length === 1 ? await files[0].text() : "";
  const row = n => text.split("\r\n").find(r => r.startsWith(`"2026","${n}",`)) || "";
  check(row(1).startsWith(`"2026","1","'=HYPERLINK(""https://test.invalid"",""Princess Donut"")","'+Maker","'-Pils","Bill",`), "download: a beer that opens like a formula went out as one: " + (row(1) || text));
  check(row(2).startsWith(`"2026","2","'@Home","A=B Brewing","Pilsner","Bill",`), "download: a plain cell was changed, or an at sign was not guarded: " + row(2));
  check(row(1).includes(`"Bill","1","1","0","1.5",`), "download: the thumbs and the points moved: " + row(1));
  check(server.board.pours[0].name.startsWith("=HYPERLINK"), "download: the board's own name changed");
}

// The admin's pull carries the key, which takes it past the share of pours the board gives an address.
for (const admin of [true, false]) {
  const server = makeBoard(night([]));
  const page = await openPage(server, { storage: new Map(admin ? [["goldens-guzzlers-admin", "1900000000000." + "a".repeat(64)]] : []) });
  page.gg.newPour();
  await settle();
  const sent = server.posts.find(o => o.op === "pour");
  check(!!sent && ("admin" in sent) === admin, `pull: a pull ${admin ? "from the admin's phone went out without the key" : "from any other phone carried a key"}`);
}

// What is typed in the reveal form and the stash form outlives the page, as when a phone drops it behind the camera.
const typed = async (page, form, words, type = "input") => {
  form.fields = { name: "", brewery: "", style: "", provider: "", ...words };
  form.matches = sel => sel === "." + form.className;
  const t = { ...element(), closest: sel => (sel === "form" ? form : null) };
  page.events[type].forEach(fn => fn({ target: t }));
  await settle();
};
const shows = (page, id, name) => page.el(id).controls().find(c => c.tagName === "INPUT" && c.name === name)?.value;
{
  const KEY = "goldens-guzzlers-words", WORDS = { name: "Lake Fog Pils", brewery: "Bramblewood", style: "Pilsner", provider: "Bill" };
  const server = makeBoard(night([beer("aaaa", 1), pour("bbbb", 2)])), storage = new Map();
  const kept = () => JSON.parse(storage.get(KEY) || "{}");
  const first = await treePage(server, { storage });
  check(!first.find("#now .reveal-form"), "typed: a page with nothing kept opened the reveal form");
  await first.press('#now [data-act="open-reveal"]');
  await typed(first, first.find("#now .reveal-form"), WORDS);
  const again = await treePage(server, { storage });
  check(!!again.find("#now .reveal-form") && again.gg.UI.mode === "reveal", "typed: a dropped page came back without the reveal form");
  check(["name", "brewery", "style"].every(n => shows(again, "#now-body", n) === WORDS[n]) && /value="Bill" checked/.test(again.el("#now-body").innerHTML),
    "typed: the reveal form came back without its words: " + ["name", "brewery", "style"].map(n => shows(again, "#now-body", n)));
  await again.gg.poll();
  check(!!again.find("#now .reveal-form"), "typed: the next read closed the reveal form");
  // Back to the votes keeps the words, and a page opened after it does not show the blind beer's name.
  await again.press('#now [data-act="close-reveal"]');
  check(!again.find("#now .reveal-form"), "typed: Back to the votes left the form open");
  const third = await treePage(server, { storage });
  check(!third.find("#now .reveal-form") && !third.el("#now-body").innerHTML.includes(WORDS.name), "typed: a page opened after Back to the votes showed the beer");
  await third.press('#now [data-act="open-reveal"]');
  check(shows(third, "#now-body", "name") === WORDS.name, "typed: Back to the votes emptied the reveal form");
  const fourth = await treePage(server, { storage });
  check(!!fourth.find("#now .reveal-form"), "typed: a form opened again was not kept open");
  // A form emptied by hand is not kept, and neither is one that was saved.
  await typed(fourth, fourth.find("#now .reveal-form"), {}, "change");
  check(!kept().reveal, "typed: an emptied form was kept");
  const form = fourth.find("#now .reveal-form");
  await typed(fourth, form, WORDS);
  check(kept().reveal?.name === WORDS.name, "typed: a change after an emptied form was not kept");
  fourth.events.submit.forEach(fn => fn({ target: form, preventDefault() {} }));
  await settle();
  check(server.board.pours[1].name === WORDS.name && !kept().reveal, "typed: words that reached the board are still kept");
}
{
  // Another phone reveals the beer, or its pour is deleted: the words kept here go.
  for (const op of [{ op: "reveal", pid: "bbbb", name: "Theirs", brewery: "", style: "", provider: "" }, { op: "remove", pid: "bbbb", confirm: "DELETE" }]) {
    const server = makeBoard(night([beer("aaaa", 1), pour("bbbb", 2)])), storage = new Map();
    const page = await treePage(server, { storage });
    await page.press('#now [data-act="open-reveal"]');
    await typed(page, page.find("#now .reveal-form"), { name: "Ours" });
    check(/Ours/.test(storage.get("goldens-guzzlers-words")), "typed: the test could not keep a word");
    server.apply(op);
    await page.gg.poll();
    check(!/Ours/.test(storage.get("goldens-guzzlers-words")), `typed: after a ${op.op} on another phone the words are still kept`);
  }
}
{
  const storage = new Map(), server = makeBoard(night([beer("aaaa", 1)]));
  const first = await treePage(server, { storage });
  await first.press('#log-body [data-act="tab"][data-tab="stash"]');
  await first.press('#log-body [data-act="stash-open"]');
  await typed(first, first.find("#log-body .stash-form"), { name: "Lake Fog Pils", brewery: "Bramblewood", style: "Pilsner" });
  const again = await treePage(server, { storage });
  check(!!again.find("#log-body .stash-form") && shows(again, "#log-body", "name") === "Lake Fog Pils" && shows(again, "#log-body", "brewery") === "Bramblewood" && shows(again, "#log-body", "style") === "Pilsner",
    "typed: a dropped page came back without the stash form's words");
  await again.press('#log-body [data-act="stash-close"]');
  await again.press('#log-body [data-act="stash-open"]');
  check(shows(again, "#log-body", "name") === "", "typed: Cancel left the stash form's words behind");
  await typed(again, again.find("#log-body .stash-form"), { name: "Lake Fog Pils" });
  again.gg.addToStash(again.find("#log-body .stash-form"));
  await settle();
  const third = await treePage(server, { storage });
  check(!third.find("#log-body .stash-form"), "typed: a beer added to the stash opened the form again");
}
{
  // A style picked from the list is kept, with no key pressed after it.
  const storage = new Map();
  const page = await treePage(makeBoard(night([pour("bbbb", 1)])), { storage });
  await page.press('#now [data-act="open-reveal"]');
  const form = page.find("#now .reveal-form");
  await typed(page, form, { name: "Lake Fog", style: "pil" });
  const input = { ...element(), value: "pil", closest: sel => (sel === "form" ? form : null) };
  Object.defineProperty(form.fields, "style", { get: () => input.value });
  const row = { ...element(), dataset: { style: "German Pilsner" } };
  row.closest = sel => (sel === ".sugs li[data-style]" ? row : sel === ".combo" ? { querySelector: () => input } : null);
  page.events.click.forEach(fn => fn({ target: row }));
  await settle();
  check(JSON.parse(storage.get("goldens-guzzlers-words")).reveal?.style === "German Pilsner", "typed: a style picked from the list was not kept: " + storage.get("goldens-guzzlers-words"));
}
// Snaps the can in the reveal form: the front, or the back as "snap2".
const snapCan = async (page, file, name = "photo") => {
  const form = page.find("#now .reveal-form");
  const t = { ...element(), name, files: [file], matches: sel => sel === 'input[data-act="snap"]', closest: sel => (sel === "form" ? form : null) };
  page.events.change.forEach(fn => fn({ target: t }));
  await settle();
};
const submitted = async (page, words) => {
  const form = page.find("#now .reveal-form");
  await typed(page, form, words);
  page.events.submit.forEach(fn => fn({ target: form, preventDefault() {} }));
  await settle();
};
{
  // The can snapped in the reveal form comes back with the words, and a page opened again asks for a new snap.
  const PLAIN = "The photo is kept in the beer log, and the label fills in the beer.", AGAIN = "Snap the can again to keep one in the beer log.";
  const server = makeBoard(night([beer("aaaa", 1), pour("bbbb", 2)])), storage = new Map(), sent = [], files = [];
  const open = () => treePage(server, { storage, tweak: ctx => { camera(ctx, files); takesPhotos(ctx, server, sent); } });
  const now = page => page.el("#now-body").innerHTML;
  const page = await open();
  await page.press('#now [data-act="open-reveal"]');
  await typed(page, page.find("#now .reveal-form"), { name: "Lake Fog" });
  await page.press('#now [data-act="close-reveal"]');
  await page.press('#now [data-act="open-reveal"]');
  check(now(page).includes(PLAIN) && !now(page).includes("blob:"), "can: a form with no photo speaks of one");
  const can = { name: "can.jpg" };
  await snapCan(page, can);
  // The back is read for its label only. The front stays the beer's photo.
  await snapCan(page, { name: "back.jpg" }, "snap2");
  await typed(page, page.find("#now .reveal-form"), { name: "Lake Fog" });
  await page.press('#now [data-act="close-reveal"]');
  check(!now(page).includes("blob:"), "can: Back to the votes left the blind beer's can on screen");
  await page.press('#now [data-act="open-reveal"]');
  check(/class="snap-preview" alt="" src="blob:x">/.test(now(page)) && now(page).includes("The photo of the can is still here."), "can: the form came back without its photo");

  const again = await open();
  check(shows(again, "#now-body", "name") === "Lake Fog" && now(again).includes(AGAIN) && !now(again).includes("blob:"), "can: a page opened again does not say the photo is gone");

  files.length = 0;
  await submitted(page, { name: "Lake Fog" });
  check(server.board.pours[1].revealed && same(sent, ["bbbb"]) && files.length === 1 && files[0] === can, `can: the beer was revealed with ${sent.length} photos, not the one snapped`);
  await page.press('#now [data-act="new-pour"]');
  await page.press('#now [data-act="open-reveal"]');
  check(now(page).includes(PLAIN) && !now(page).includes("blob:"), "can: the next beer's form shows the last can");
}
{
  // The label's answer reaches the form however it was drawn since the snap, for one read of the can.
  const SNAPS = { photo: { ok: true, snap: "front", label: { name: "Lake Fog", brewery: "Bramblewood", style: "Pilsner" } }, snap2: { ok: true, snap: "back", label: { brewery: "Bramblewood" } } };
  const open = async () => {
    const server = makeBoard(night([beer("aaaa", 1), pour("bbbb", 2)])), answers = [];
    const page = await treePage(server, { tweak: ctx => {
      camera(ctx);
      const real = ctx.fetch;
      ctx.fetch = (url, init = {}) => (String(url).includes("read=label") ? new Promise(yes => { answers.push(yes); }) : real(url, init));
    } });
    await page.press('#now [data-act="open-reveal"]');
    const answer = async (n, body, status = 200) => { answers[n]({ ok: status < 400, status, json: async () => body }); await settle(); };
    const form = () => page.find("#now .reveal-form");
    const note = () => form().querySelector(".snap-note").textContent;
    const words = () => ["name", "brewery", "style"].map(n => shows(page, "#now-body", n)).join("/");
    const redraw = () => page.press('#now [data-act="cycle-puller"]');
    return { page, server, answers, answer, form, note, words, redraw };
  };
  const ALL = "Lake Fog/Bramblewood/Pilsner", READING = "Reading the can\u2026";
  for (const when of ["while the form is closed", "after it is opened again", "after the form is drawn again in place"]) {
    const d = await open();
    await snapCan(d.page, {});
    check(d.answers.length === 1 && d.note() === READING, "can: the test could not hold a read open: " + d.note());
    const first = d.form();
    if (when.endsWith("in place")) await d.redraw();
    else await d.page.press('#now [data-act="close-reveal"]');
    if (when.endsWith("closed")) {
      await d.answer(0, SNAPS.photo);
      check(!d.form() && !d.page.el("#now-body").innerHTML.includes("Lake Fog"), "can: a label read after Back to the votes showed the blind beer");
    }
    if (!when.endsWith("in place")) await d.page.press('#now [data-act="open-reveal"]');
    check(d.form() !== first, "can: the form was not drawn again, so the test shows nothing");
    if (!when.endsWith("closed")) {
      check(d.note() === READING && d.words() === "//", `can: with the answer still out, ${when}, the form says: ${d.note()}`);
      await d.answer(0, SNAPS.photo);
    }
    check(d.words() === ALL && /^Read from the can\./.test(d.note()) && d.answers.length === 1, `can: a label read ${when} left ${d.words()} after ${d.answers.length} reads and said: ${d.note()}`);
    const more = d.form().querySelector(".snap-more"), lens = d.form().querySelector('[data-act="lens"]');
    check(!more.hidden && !lens.hidden && d.form()._snap === "front", `can: a label read ${when} left the picture search out`);
  }
  {
    // A read that failed while the form was closed says so, and a word typed first is kept.
    const d = await open();
    await snapCan(d.page, {});
    await d.page.press('#now [data-act="close-reveal"]');
    await d.answer(0, null, 502);
    await d.page.press('#now [data-act="open-reveal"]');
    check(/^The label could not be read\./.test(d.note()), "can: a label that was not read while the form was closed is not named: " + d.note());
    await snapCan(d.page, {});
    await d.page.press('#now [data-act="close-reveal"]');
    await d.page.press('#now [data-act="open-reveal"]');
    d.form().querySelector('input[name="name"]').value = "Typed";
    await d.answer(1, SNAPS.photo);
    check(d.words() === "Typed/Bramblewood/Pilsner", "can: a late answer replaced a typed word: " + d.words());
  }
  {
    // The back's answer waits too, and the picture search keeps the front's picture.
    const d = await open();
    await snapCan(d.page, {});
    await d.answer(0, { ok: true, snap: "front", label: { name: "Lake Fog" } });
    await snapCan(d.page, {}, "snap2");
    await d.page.press('#now [data-act="close-reveal"]');
    await d.answer(1, SNAPS.snap2);
    await d.page.press('#now [data-act="open-reveal"]');
    check(d.words() === "Lake Fog/Bramblewood/" && /^Read from the back\./.test(d.note()) && d.form()._snap === "front", `can: the back read while the form was closed left ${d.words()}, ${d.form()._snap}, and said: ${d.note()}`);
  }
  {
    // A can snapped after the form came back takes the place of the one before, whose answer is let go.
    const d = await open();
    await snapCan(d.page, {});
    await d.page.press('#now [data-act="close-reveal"]');
    await d.page.press('#now [data-act="open-reveal"]');
    await snapCan(d.page, {});
    await d.answer(0, { ok: true, snap: "old", label: { name: "Old Can" } });
    check(d.words() === "//" && d.note() === READING, "can: the answer for an older can filled the form: " + d.words());
    await d.answer(1, SNAPS.photo);
    check(d.words() === ALL, "can: the newer can's answer did not fill the form: " + d.words());
  }
  {
    // Another phone's reveal while the read is out: the answer stays off the next beer's form.
    const d = await open();
    await snapCan(d.page, {});
    d.server.apply({ op: "reveal", pid: "bbbb", name: "Theirs", brewery: "", style: "", provider: "" });
    d.server.apply({ op: "pour", pid: "cccc" });
    await d.page.gg.poll();
    await d.page.press('#now [data-act="open-reveal"]');
    await d.answer(0, SNAPS.photo);
    check(d.form()?.dataset.pid === "cccc" && d.words() === "//", "can: the last beer's label filled the next beer's form: " + d.words());
  }
}
{
  // A pull put back with no signal keeps its can to itself: the next beer's form does not show it.
  const page = await treePage(makeBoard(night([])), { tweak: ctx => camera(ctx) });
  page.online = false;
  await page.press('#now [data-act="new-pour"]');
  await page.press('#now [data-act="open-reveal"]');
  await snapCan(page, {});
  await page.press('#now [data-act="close-reveal"]');
  await page.press('#now [data-act="undo-pull"]');
  await page.press('#now [data-act="new-pour"]');
  await page.press('#now [data-act="open-reveal"]');
  check(!!page.find("#now .reveal-form") && !page.el("#now-body").innerHTML.includes("blob:"), "can: a pull put back left its can in the next beer's form");
}
{
  // The words and the can follow the pour when the board folds it into another phone's.
  const server = makeBoard(night([beer("aaaa", 1)])), storage = new Map(), sent = [];
  const page = await treePage(server, { storage, tweak: ctx => { camera(ctx); takesPhotos(ctx, server, sent); } });
  page.online = false;
  await page.press('#now [data-act="new-pour"]');
  await page.press('#now [data-act="open-reveal"]');
  await snapCan(page, {});
  await typed(page, page.find("#now .reveal-form"), { name: "Lake Fog" });
  server.apply({ op: "pour", pid: "other" });
  await page.reconnect();
  const kept = JSON.parse(storage.get("goldens-guzzlers-words")).reveal;
  check(page.gg.S.pours.at(-1).id === "other" && kept?.pid === "other" && kept.name === "Lake Fog", "typed: the words did not follow a folded pour: " + JSON.stringify(kept));
  await page.press('#now [data-act="open-reveal"]');
  check(shows(page, "#now-body", "name") === "Lake Fog" && page.el("#now-body").innerHTML.includes('src="blob:x"'), "can: the photo did not follow a folded pour");
  await submitted(page, { name: "Lake Fog" });
  check(same(sent, ["other"]), "can: on a folded pour the photo was sent for " + sent);
}
{
  // A stash form the page opens by itself does not hold the list back until somebody touches it.
  const KEY = "goldens-guzzlers-words";
  const server = makeBoard(night([beer("aaaa", 1)])), storage = new Map();
  const add = name => { const { lib } = beerLibApply(server.library, { op: "stash-add", sid: name.toLowerCase(), name, brewery: "", style: "", who: "" }, server.now); server.library = { ...server.library, ...lib }; server.libRev++; };
  const first = await treePage(server, { storage });
  await first.press('#log-body [data-act="tab"][data-tab="stash"]');
  await first.press('#log-body [data-act="stash-open"]');
  await typed(first, first.find("#log-body .stash-form"), { name: "Lake Fog" });
  add("Newcomer");
  server.now += 50 * 60000;
  const page = await treePage(server, { storage });
  const log = () => page.el("#log-body").innerHTML;
  check(shows(page, "#log-body", "name") === "Lake Fog" && log().includes("Newcomer"), "stash form: one opened by the page holds the list at what the phone last kept");
  // Words waiting in the search box are not drawn over the form.
  page.events.input.forEach(fn => fn({ target: { ...element(), id: "log-q", value: "Beer" } }));
  await page.gg.loadLibrary();
  check(!!page.find("#log-body .stash-form"), "stash form: a search typed beside it took it away");
  page.events.input.forEach(fn => fn({ target: { ...element(), id: "log-q", value: "" } }));
  add("Second");
  await page.gg.loadLibrary();
  check(log().includes("Second"), "stash form: the list stopped following the board before anybody touched the form");
  const form = page.find("#log-body .stash-form");
  page.events.pointerdown.forEach(fn => fn({ target: { ...element(), closest: sel => (sel === ".stash-form" ? form : null) } }));
  add("Third");
  await page.gg.loadLibrary();
  check(form.isConnected && !log().includes("Third"), "stash form: one somebody had touched was drawn over");

  // Words from an earlier day, or with no time, wait for the press that opens the form.
  const words = JSON.parse(storage.get(KEY));
  for (const at of [words.stash.at, undefined]) {
    server.now += 11 * 60000;
    storage.set(KEY, JSON.stringify({ stash: { ...words.stash, at } }));
    const late = await treePage(server, { storage });
    check(!late.find("#log-body .stash-form") && late.gg.LOG.tab === "all", `stash form: words ${at ? "over an hour old" : "with no time"} opened it`);
    await late.press('#log-body [data-act="tab"][data-tab="stash"]');
    await late.press('#log-body [data-act="stash-open"]');
    check(shows(late, "#log-body", "name") === "Lake Fog", "stash form: older words were lost");
  }
  // A name brought from the search box wins over them.
  const late = await treePage(server, { storage });
  late.events.input.forEach(fn => fn({ target: { ...element(), id: "log-q", value: "Nothing like it" } }));
  await late.press('#log-body [data-act="stash-open"]');
  check(shows(late, "#log-body", "name") === "Nothing like it", "stash form: older words took the place of a searched name: " + shows(late, "#log-body", "name"));
}
// Words kept in a shape this page does not know, or for a pour that is gone, do not stop the board opening.
for (const junk of ["[1]", "7", '"x"', "{", '{"reveal":{"pid":"gone","name":"Old"}}']) {
  const page = await treePage(makeBoard(night([pour("bbbb", 1)])), { storage: new Map([["goldens-guzzlers-words", junk]]) });
  check(!!page.find('#now [data-act="open-reveal"]'), "typed: the board did not open over " + junk);
}

// A press beside an open form says to save or cancel it, and leaves it alone.
{
  const server = makeBoard(night([beer("aaaa", 1), beer("bbbb", 2)]));
  const page = await treePage(server);
  const said = re => re.test(page.toasts.at(-1) || "");
  await page.press('#board-list [data-act="toggle-row"][data-pid="aaaa"]');
  await page.press('#board-list [data-act="edit"]');
  let form = page.find("#board-list .editor");
  page.gg.UI.draft.votes.Nick = "up";
  for (const pid of ["bbbb", "aaaa"]) {
    page.toasts.length = 0;
    await page.press(`#board-list [data-act="toggle-row"][data-pid="${pid}"]`);
    check(form.isConnected && page.gg.UI.draft?.votes.Nick === "up" && said(/^Save or cancel the fix first\.$/), `beside a form: a tap on ${pid === "aaaa" ? "its own" : "another"} row threw the fix away`);
  }
  await page.press('#board-list [data-act="cancel-edit"]');
  await page.press('#board-list [data-act="toggle-row"][data-pid="bbbb"]');
  check(page.gg.UI.open === "bbbb", "beside a form: with the fix closed a row does not open");

  await page.press('#log-body [data-act="log-edit"][data-id="aaaa"]');
  form = page.find("#log-body .log-edit");
  for (const sel of ['[data-act="tab"][data-tab="stash"]', '[data-act="log-edit"][data-id="bbbb"]']) {
    page.toasts.length = 0;
    await page.press("#log-body " + sel);
    check(form.isConnected && page.gg.LOG.tab === "all" && page.gg.LOG.editing === "aaaa" && said(/^Save or cancel the open form first\.$/), `beside a form: ${sel} threw the log fix away`);
  }
  // The search box keeps its words, says so once, and shows what it found when the form closes.
  const search = async q => {
    page.events.input.forEach(fn => fn({ target: { ...element(), id: "log-q", value: q } }));
    await settle();
  };
  page.toasts.length = 0;
  for (const q of ["B", "Be", "Beer 2"]) await search(q);
  check(form.isConnected && page.toasts.length === 1 && said(/^Save or cancel the open form first\.$/), "beside a form: a search threw the log fix away, or said so more than once: " + page.toasts.join(" | "));
  await page.press('#log-body [data-act="log-edit-cancel"]');
  const found = page.el("#log-body").innerHTML;
  check(!page.find("#log-body .log-edit") && found.includes("Poured before") && found.includes("Beer 2"), "beside a form: closing it did not show what the search found");
  await search("Nothing like it");
  const offer = '#log-body [data-act="stash-open"]';
  check(!!page.find(offer), "beside a form: with no form open the search does not draw");
  await page.press(offer);
  check(page.gg.LOG.adding && shows(page, "#log-body", "name") === "Nothing like it", "beside a form: a beer nobody poured does not start the stash form");
  await page.press('#log-body [data-act="stash-close"]');
}
// The add button of the stash, pressed while a stash entry is being fixed.
{
  const stash = [{ id: "stash001", name: "Lake Fog Pils", brewery: "", style: "", at: 1 }];
  const page = await treePage(makeBoard(night([beer("aaaa", 1)]), { boards: {}, marks: { bringBack: {} }, stash, years: [2026], libRev: 0 }));
  await page.gg.loadLibrary();
  await page.press('#log-body [data-act="tab"][data-tab="stash"]');
  await page.press('#log-body [data-act="log-edit"][data-id="stash001"]');
  const form = page.find("#log-body .log-edit");
  await page.press('#log-body [data-act="stash-open"]');
  check(form?.isConnected && !page.gg.LOG.adding && /Save or cancel/.test(page.toasts.at(-1) || ""), "beside a form: Add a beer to the stash threw an open stash fix away");
}

// A beer added to the stash and a stash entry fixed on a connected phone are both saved on the board.
{
  const server = makeBoard(night([beer("aaaa", 1)]));
  const page = await openPage(server);
  await page.gg.loadLibrary();
  page.gg.addToStash({ fields: { name: "Lake Fog Pils", brewery: "Bramblewood", style: "Pilsner", provider: "" } });
  await settle();
  const [kept] = server.library.stash;
  check(server.library.stash.length === 1 && kept.name === "Lake Fog Pils" && kept.brewery === "Bramblewood" && kept.style === "Pilsner", "stash: a beer added on a connected phone was not saved: " + page.toasts.join(" | "));
  page.gg.saveLogEdit({ dataset: { sid: kept?.id }, fields: { name: "Lake Fog Lager", brewery: "Bramblewood", style: "Lager", provider: "" } });
  await settle();
  const [fixed] = server.library.stash;
  check(server.library.stash.length === 1 && fixed.id === kept.id && fixed.name === "Lake Fog Lager" && fixed.style === "Lager", "stash: a fix made on a connected phone was not saved: " + page.toasts.join(" | "));
  page.gg.LOG.tab = "stash";
  page.gg.renderLog();
  check(page.logBody.innerHTML.includes("Lake Fog Lager") && !page.logBody.innerHTML.includes("Lake Fog Pils") && !page.gg.outbox.length, "stash: the phone does not show the entry as the board holds it");
}

// The admin deletes a pour, calls the night final, and starts the next year, each with the key the board asks for.
{
  const key = "1900000000000." + "a".repeat(64);
  const server = makeBoard(night([beer("aaaa", 1), beer("bbbb", 2)]));
  const page = await treePage(server, { storage: new Map([["goldens-guzzlers-admin", key]]) });
  const sent = op => server.posts.find(o => o.op === op) || {};
  await page.press('#board-list [data-act="toggle-row"][data-pid="aaaa"]');
  await page.press('#board-list [data-act="edit"]');
  const answer = typeDelete(page);
  await page.press('#board-list [data-act="remove"]');
  await answer();
  check(sent("remove").admin === key && sent("remove").confirm === "DELETE", "admin: a deleted pour went out without the key or the word DELETE");
  check(same(server.board.pours.map(p => p.id), ["bbbb"]), "admin: the board kept a deleted pour: " + page.toasts.join(" | "));
  await page.press('#now [data-act="final"]');
  check(sent("final").admin === key && !!server.board.final && page.gg.S.final, "admin: the night was not called final: " + page.toasts.join(" | "));
  page.window.prompt = () => "2027";
  const start = node("button", { dataset: { act: "new-year" } });
  page.events.click.forEach(fn => fn({ target: start }));
  await settle();
  check(sent("newyear").admin === key && server.board.year === 2027 && page.gg.S.year === 2027, "admin: the next year did not start: " + page.toasts.join(" | "));
  check(server.library.boards[2026]?.pours.length === 1 && page.gg.isAdmin() && !page.gg.outbox.length, "admin: the year before was lost, or the page took a refusal");
}

// On a final night a fix from the admin's phone carries the key, and the board refuses one without it.
for (const admin of [true, false]) {
  const server = makeBoard(night([beer("aaaa", 1)], { final: 1 }));
  const page = await openPage(server, { storage: new Map(admin ? [["goldens-guzzlers-admin", "1900000000000." + "a".repeat(64)]] : []) });
  page.gg.saveLogEdit({ dataset: { pid: "aaaa" }, fields: fields(page.gg.S.pours[0], { name: "Fixed" }) });
  await settle();
  const sent = server.posts.find(o => o.op === "edit") || {};
  check(("admin" in sent) === admin && server.board.pours[0].name === (admin ? "Fixed" : "Beer 1") && !page.gg.outbox.length,
    `final night: a fix ${admin ? "from the admin's phone" : "without the key"} left the board at ${server.board.pours[0].name}: ` + page.toasts.join(" | "));
}

// A double tap on a thumb is one vote. A later tap on it still clears the vote.
for (const where of ["card", "editor"]) {
  const server = makeBoard(night([where === "card" ? pour("aaaa", 1) : beer("aaaa", 1)]));
  const page = await treePage(server);
  const host = where === "card" ? "#now" : "#board-list";
  if (where === "editor") {
    await page.press('#board-list [data-act="toggle-row"]');
    await page.press('#board-list [data-act="edit"]');
  }
  const tap = async (v, timeStamp) => {
    const b = page.find(`${host} [data-act="vote"][data-name="Nick"][data-v="${v}"]`);
    page.events.click.forEach(fn => fn({ target: b, timeStamp }));
    await settle();
  };
  const vote = () => (where === "card" ? server.board.pours[0] : page.gg.UI.draft).votes.Nick;
  await tap("up", 1000);
  await tap("up", 1100);
  check(vote() === "up", `double tap: on the ${where} the second tap took the vote back`);
  await tap("up", 2000);
  check(!vote(), `double tap: on the ${where} a later tap no longer clears the vote`);
  await tap("down", 3000);
  await tap("side", 3100);
  check(vote() === "side", `double tap: on the ${where} a quick change to another thumb was dropped`);
}

// The return key in the reveal form moves on, and only the button puts the beer on the board.
{
  const server = makeBoard(night([pour("aaaa", 1)]));
  const page = await treePage(server);
  await page.press('#now [data-act="open-reveal"]');
  const form = page.find("#now .reveal-form");
  const moved = [], boxes = {};
  const box = (name, type) => Object.assign(element(), { name, type, focus: () => moved.push(name), blur: () => moved.push("left " + name),
    matches: sel => sel === '.reveal-form input:not([type="file"])' ? type !== "file" : sel === 'input[name="style"]' && name === "style",
    closest: sel => (sel === ".reveal-form" || sel === "form" ? form : null), getAttribute: () => "sg-r" });
  for (const n of ["name", "brewery", "style"]) boxes[n] = box(n, "text");
  form.querySelector = sel => boxes[(/name="(\w+)"/.exec(sel) || [])[1]] || null;
  const press = (target, more = {}) => {
    const e = { target, key: "Enter", defaultPrevented: false, preventDefault() { e.defaultPrevented = true; }, ...more };
    page.events.keydown.forEach(fn => fn(e));
    return e.defaultPrevented;
  };
  check(["name", "brewery", "style"].every(n => press(boxes[n])) && press(box("provider", "radio")), "return key: a field of the reveal form still submits it");
  check(same(moved, ["brewery", "style", "left style"]), "return key: it went to " + moved.join(", "));
  check(!press(box("photo", "file")) && !press(boxes.name, { isComposing: true }) && !press(boxes.name, { key: "a" }), "return key: the camera button or an ordinary key was stopped");
  check(!press(Object.assign(element(), { name: "name", matches: () => false })), "return key: another form's field no longer submits it");
  check(!page.gg.S.pours[0].revealed && form.isConnected, "return key: the pour is no longer blind");
  const markup = page.el("#now-body").innerHTML;
  check((markup.match(/enterkeyhint="next"/g) || []).length === 2, "return key: the name and the brewery do not say next");
}

// The bar for a newer page waits for an open form, and for the pour view to close.
{
  const at = [];
  const page = await treePage(makeBoard(night([beer("aaaa", 1), pour("bbbb", 2)])), { tweak: ctx => { ctx.location.replace = url => at.push(url); } });
  const reload = async () => {
    const b = { ...element(), dataset: { act: "reload-page" } };
    b.closest = sel => (sel === "[data-act]" ? b : null);
    page.toasts.length = 0;
    page.events.click.forEach(fn => fn({ target: b }));
    await settle();
  };
  const held = () => at.length === 0 && /^Save or cancel the open form first\.$/.test(page.toasts.at(-1) || "");
  await page.press('#now [data-act="open-reveal"]');
  await reload();
  check(held(), "newer page: the bar threw an open reveal away");
  await page.press('#now [data-act="close-reveal"]');
  await page.press('#board-list [data-act="toggle-row"]');
  await page.press('#board-list [data-act="edit"]');
  await reload();
  check(held(), "newer page: the bar threw an open fix away");
  await page.press('#board-list [data-act="cancel-edit"]');
  await page.press('#log-body [data-act="log-edit"][data-id="aaaa"]');
  await reload();
  check(held(), "newer page: the bar threw an open log fix away");
  await page.press('#log-body [data-act="log-edit-cancel"]');
  await reload();
  check(at.length === 1 && /^\/goldens-guzzlers\/\?fresh=\d+$/.test(at[0]), "newer page: with no form open the bar did not load it: " + at);
  const style = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
  check(/^body\.pour-mode \.update-bar \{ display: none; \}/m.test(style), "newer page: the bar lies over Back to the board in the pour view");
  check(/^\.update-bar \{[^}]*width: max-content; max-width: calc\(100vw - 32px\);/m.test(style), "newer page: the bar is squeezed to half the screen");
}

// A test board page names the test board in every address it asks for and every name it stores under. A
// page without one names it nowhere, so a practice pour never reaches the real standings.
for (const [search, test] of [["", false], ["?board=test", true]]) {
  const storage = new Map(), lines = [], which = test ? "test" : "real";
  const page = await openPage(makeBoard(night([beer("bbbb", 1, { photo: 5 }), pour("aaaa", 2)])), { search, storage, tweak: ctx => {
    camera(ctx);
    ctx.WebSocket = ctx.window.WebSocket = class { constructor(url) { this.readyState = 1; lines.push(String(url)); } send() {} close() {} };
  } });
  const ask = async (what, go) => {
    const from = page.asked.length;
    await go();
    await settle();
    const got = page.asked.slice(from);
    check(got.length > 0, `which board: the ${which} board's ${what} asked for nothing`);
    return got;
  };
  check((await ask("vote", () => page.vote("aaaa", "Nick", "up"))).some(a => a.method === "POST"), `which board: the ${which} board's vote was not posted`);
  await ask("poll", () => page.gg.poll());
  check((await ask("library read", () => page.gg.loadLibrary())).some(a => a.url.includes("view=library")), `which board: the ${which} board's library was not read`);
  check((await ask("photo", () => page.gg.uploadPhoto("bbbb", {}))).some(a => a.url.includes("photo=bbbb")), `which board: the ${which} board's photo was not sent`);
  // The pictures the page shows, and the one the picture search is handed.
  const pictures = [...page.logBody.innerHTML.matchAll(/<img[^>]* src="([^"]*photo=[^"]*)"/g)].map(m => m[1].replace(/&amp;/g, "&"));
  check(pictures.length > 0, `which board: the ${which} board drew no photo`);
  page.window.open = url => { pictures.push(new URL(url).searchParams.get("url")); };
  page.gg.searchByPicture({ _snap: "first" });
  check(/snap=first/.test(pictures.at(-1)), `which board: the ${which} board's picture search opened ${pictures.at(-1)}`);
  const all = [...page.asked.map(a => a.url), ...lines, ...pictures];
  check(lines.length > 0, `which board: the ${which} board opened no live connection`);
  const wrong = all.filter(u => new URL(u, "https://test.invalid").searchParams.get("board") !== (test ? "test" : null));
  check(!wrong.length, `which board: the ${which} board asked for ${wrong.join(" | ")}`);
  await typed(page, { className: "stash-form", dataset: {} }, { name: "Lake Fog" });
  // With the line down a vote waits in storage.
  page.online = false;
  await page.vote("aaaa", "Bill", "down");
  const names = ["board", "outbox", "library", "words"].map(n => "goldens-guzzlers-" + n);
  check(names.every(n => storage.has(n + (test ? "-test" : "")) && !storage.has(n + (test ? "" : "-test"))), `which board: the ${which} board stored under ${[...storage.keys()].join(", ")}`);
}

// The second half of a double tap on a pull or a reveal lands on the card just drawn, and does nothing.
{
  const server = makeBoard(night([beer("aaaa", 1)]));
  const page = await treePage(server);
  const tap = async (sel, timeStamp) => {
    const b = page.find(sel);
    if (!b) throw new Error("no button " + sel);
    page.events.click.forEach(fn => fn({ target: b, timeStamp }));
    await settle();
  };
  const thumb = '#now [data-act="vote"][data-name="Nick"][data-v="down"]';
  await tap('#now [data-act="new-pour"]', 5000);
  check(server.board.pours.length === 2, "second tap: the test could not pull a beer");
  await tap(thumb, 5100);
  check(!server.board.pours[1].votes.Nick && !page.gg.outbox.length, "second tap: a double tap on the pull saved a thumb");
  // The guard is for the card alone.
  await tap('#board-list [data-act="toggle-row"]', 5150);
  check(page.gg.UI.open === "aaaa", "second tap: a button outside the card was held back too");
  await tap(thumb, 6000);
  check(server.board.pours[1].votes.Nick === "down", "second tap: a later thumb was dropped");

  const reveal = async timeStamp => {
    await tap('#now [data-act="open-reveal"]', timeStamp - 2000);
    const form = page.find("#now .reveal-form");
    form.fields = { name: "Newcomer", brewery: "", style: "", provider: "" };
    form.matches = sel => sel === ".reveal-form";
    page.events.submit.forEach(fn => fn({ target: form, timeStamp, preventDefault() {} }));
    await settle();
  };
  await reveal(10000);
  check(server.board.pours[1].revealed, "second tap: the test could not reveal the beer");
  await tap('#now [data-act="new-pour"]', 10100);
  check(server.board.pours.length === 2, "second tap: a double tap on the reveal pulled the next beer");
  await tap('#now [data-act="vote"][data-name="Nick"][data-v="up"]', 10200);
  check(server.board.pours[1].votes.Nick === "down", "second tap: a double tap on the reveal changed a thumb");
  await tap('#now [data-act="new-pour"]', 11000);
  check(server.board.pours.length === 3, "second tap: a later pull was dropped");
}

// Another phone's vote on a blind beer leaves the styles, the awards, and the tasters as they stand, and a
// reveal draws them once with a table pushed sideways still where it was.
{
  const server = makeBoard(night([beer("aaaa", 1, { votes: { Nick: "up" } }), pour("bbbb", 2)]));
  const ids = ["styles-body", "awards-body", "tasters-body"], wrote = {}, tables = {};
  const page = await openPage(server, { tree: (p, els) => ids.forEach(id => {
    const el = element();
    let markup = "";
    wrote[id] = 0;
    Object.defineProperty(el, "innerHTML", { get: () => markup, set: v => { markup = v; wrote[id]++; tables[id] = (v.match(/class="table-scroll"/g) || []).map(() => ({ scrollLeft: 0 })); } });
    el.querySelectorAll = sel => (sel === ".table-scroll" ? tables[id] || [] : []);
    els.set("#" + id, el);
  }) });
  check(ids.every(id => wrote[id] > 0) && tables["styles-body"].length === 1 && tables["awards-body"].length === 1, "sideways: the test's own start is wrong");
  const pushed = { styles: tables["styles-body"][0], awards: tables["awards-body"][0] };
  pushed.styles.scrollLeft = 120;
  pushed.awards.scrollLeft = 80;
  ids.forEach(id => { wrote[id] = 0; });
  server.apply({ op: "vote", pid: "bbbb", name: "Bill", v: "down" });
  await page.gg.poll();
  check(page.gg.S.pours[1].votes.Bill === "down", "sideways: the other phone's vote did not arrive");
  check(ids.every(id => wrote[id] === 0), "sideways: a vote on a blind beer wrote the sections again: " + JSON.stringify(wrote));
  server.apply({ op: "reveal", pid: "bbbb", name: "Newcomer", brewery: "", style: "Stout", provider: "Mike" });
  await page.gg.poll();
  check(ids.every(id => wrote[id] === 1), "sideways: a reveal did not write each section once: " + JSON.stringify(wrote));
  check(tables["styles-body"][0] !== pushed.styles && tables["styles-body"][0].scrollLeft === 120 && tables["awards-body"][0].scrollLeft === 80, "sideways: a table jumped back to its first column when its section was drawn again");
}

// The phone's back press in the pour view closes the view. One entry stands for the view however it opened,
// and closing it any other way takes that entry off again.
{
  const server = makeBoard(night([beer("aaaa", 1)]));
  const page = await treePage(server);
  const trail = page.window.history.trail, UI = page.gg.UI;
  const back = async () => { page.window.history.back(); await settle(); };
  check(trail.length === 1, "back: a page just opened added an entry");
  await page.press('#now [data-act="new-pour"]');
  check(UI.focus && trail.length === 2, `back: a pull left ${trail.length} entries, not 2`);
  page.gg.setFocus(true);
  check(trail.length === 2, "back: opening a view already open added another entry");
  await back();
  check(!UI.focus && trail.at === 0 && page.find("#now [data-act=\"vote\"]"), "back: the back press did not close the pour view and stay on the board");
  check(!page.board.inert, "back: closing the view left the page behind it out of reach");
  page.gg.setFocus(true);
  page.gg.setFocus(false);
  await settle();
  check(!UI.focus && trail.at === 0 && trail.length === 2, "back: Back to the board left the view's entry on top");
  // The night is called final on another phone.
  page.gg.setFocus(true);
  server.board.pours = [beer("aaaa", 1)];
  server.board.final = server.now;
  server.board.rev += 1;
  await page.gg.poll();
  await settle();
  check(page.gg.S.final && !UI.focus && trail.at === 0, "back: a final night left the view's entry on top");
}
{
  // A page loaded again on the view's entry starts with the view closed, and the next one uses that entry.
  const page = await treePage(makeBoard(night([pour("aaaa", 1)])), { trail: [null, { pour: true }] });
  const trail = page.window.history.trail;
  check(!page.gg.UI.focus && trail.at === 1, "back: a page loaded again did not start as the test expects");
  page.gg.setFocus(true);
  check(page.gg.UI.focus && trail.length === 2, "back: a page loaded again stacked a second entry");
  page.window.history.back();
  await settle();
  check(!page.gg.UI.focus && trail.at === 0, "back: after a reload the back press did not close the view");
  // A browser that refuses the entry still opens the view.
  page.window.history.pushState = () => { throw new Error("too many"); };
  page.gg.setFocus(true);
  page.gg.setFocus(false);
  await settle();
  check(!page.gg.UI.focus && trail.at === 0, "back: a refused entry broke the pour view");
}

// A message stays up long enough to be read, and a short one goes as soon as it did.
{
  const shown = new Set();
  const page = await clockPage(makeBoard(night([pour("aaaa", 1)])), { tree: (p, els) => {
    els.get("#toast").classList = { add: c => shown.add(c), remove: c => shown.delete(c), toggle() {}, contains: c => shown.has(c) };
  } });
  const server = page.server;
  page.online = false;
  await page.vote("aaaa", "Nick", "down");
  server.apply({ op: "vote", pid: "aaaa", name: "Nick", v: "up" });
  server.now += 60000;
  await page.reconnect();
  check(/not saved/.test(page.toasts.at(-1) || "") && shown.has("show"), "message: the test could not lose a vote to another phone: " + page.toasts.join(" | "));
  await page.pass(5000);
  check(shown.has("show"), "message: the line naming a lost vote is gone within 5 seconds");
  await page.pass(5000);
  check(!shown.has("show"), "message: the line naming a lost vote is still up after 10 seconds");
  const b = { ...element(), dataset: { act: "lock-admin" } };
  b.closest = sel => (sel === "[data-act]" ? b : null);
  page.events.click.forEach(fn => fn({ target: b }));
  check(shown.has("show") && page.toasts.at(-1).length < 37, "message: the test's short message is missing: " + page.toasts.at(-1));
  await page.pass(2500);
  check(shown.has("show"), "message: a short message went early");
  await page.pass(100);
  check(!shown.has("show"), "message: a short message outstayed 2.6 seconds");
}

// The second half of a double tap in the beer log lands on the next beer's button, and does nothing.
{
  const KEY = "goldens-guzzlers-admin";
  const mark = (name, at) => ({ name, brewery: "Maker", style: "", at });
  for (const [tab, act, list] of [["back", "bring-back", "bringBack"], ["banned", "ban", "banned"]]) {
    const marks = { bringBack: {}, banned: {} };
    marks[list] = { "beer 1|maker": mark("Beer 1", 1), "beer 2|maker": mark("Beer 2", 2) };
    const library = { boards: {}, marks, stash: [], years: [2026], libRev: 0 };
    const server = makeBoard(night([beer("aaaa", 1), beer("bbbb", 2)]), library);
    const page = await treePage(server, { storage: new Map([[KEY, "1900000000000." + "a".repeat(64)]]) });
    await page.gg.loadLibrary();
    await page.press(`#log-body [data-act="tab"][data-tab="${tab}"]`);
    const sel = `#log-body [data-act="${act}"]`;
    const tap = async timeStamp => {
      const b = page.find(sel);
      page.events.click.forEach(fn => fn({ target: b, timeStamp }));
      await settle();
    };
    await tap(5000);
    check(server.posts.length === 1 && page.find(sel)?.dataset.name === "Beer 2", `marks: the test could not take a beer off the ${tab} list`);
    await tap(5150);
    check(server.posts.length === 1 && page.find(sel)?.dataset.name === "Beer 2", `marks: a double tap took the next beer off the ${tab} list too`);
    await tap(6000);
    check(server.posts.length === 2 && !page.find(sel), `marks: a later press on the ${tab} list was dropped`);
    check(!Object.keys(server.library.marks[list]).length, `marks: the board kept a beer taken off the ${tab} list: ` + Object.keys(server.library.marks[list]));
  }
}

// Opening a beer in the standings draws the standings alone.
{
  const page = await treePage(makeBoard(night([beer("aaaa", 1), beer("bbbb", 2)])));
  const kept = page.find('#log-body [data-act="bring-back"]');
  await page.press('#board-list [data-act="toggle-row"][data-pid="bbbb"]');
  check(page.find('#board-list [data-act="edit"][data-pid="bbbb"]'), "row: a press did not open the beer");
  check(kept.isConnected, "row: opening a beer drew the beer log again");
  await page.press('#board-list [data-act="toggle-row"][data-pid="bbbb"]');
  check(!page.find('#board-list [data-act="edit"]'), "row: a second press did not close the beer");
}

// The surprise list left open without a choice holds the awards back for 30 seconds, and no longer.
{
  const server = makeBoard(night([beer("aaaa", 1), pour("bbbb", 2), pour("cccc", 3)]));
  const page = await clockPage(server, { open: treePage });
  const list = page.el("#awards-body").controls().find(c => c.tagName === "SELECT");
  list.matches = sel => sel === 'select[data-act="surprise"]';
  const fire = type => (page.events[type] || []).forEach(fn => fn({ target: list }));
  const drawn = name => page.el("#awards-body").innerHTML.includes(name);
  list.focus();
  fire("focusin");
  server.apply({ op: "reveal", pid: "bbbb", name: "Newcomer", brewery: "", style: "", provider: "" });
  await page.gg.poll();
  check(page.gg.S.pours[1].revealed && !drawn("Newcomer") && page.active === list, "surprise: another phone's reveal closed a list just opened");
  // Opened again with the focus still on it, it gets its time again.
  await page.pass(20000);
  fire("pointerdown");
  await page.pass(20000);
  check(!drawn("Newcomer"), "surprise: a list opened again was drawn over");
  await page.pass(11000);
  check(drawn("Newcomer"), "surprise: a list left without a choice held the awards back for good");
  check(page.at() === "awards-h", "surprise: drawing the awards at last left the focus on " + page.at());
}

// A recap opens once however often it is tapped, and without a photo or a font that never comes.
{
  const server = makeBoard(night([beer("aaaa", 1, { photo: 5 })], { final: 5 }));
  const cards = [], shown = new Set();
  const page = await recapPage(server, cards, { open: clockPage, tweak: ctx => {
    ctx.document.fonts = { load: () => new Promise(() => {}) };
    ctx.Image = class { set src(v) {} };
  } });
  page.el("#toast").classList = { add: c => shown.add(c), remove: c => shown.delete(c) };
  const sel = '#now [data-act="recap"]';
  await page.press(sel);
  await page.press(sel);
  await page.pass(3000);
  check(!cards.length && shown.has("show") && page.toasts.at(-1) === "Making the recap\u2026", "recap: nothing says it is still being made");
  await page.pass(1000);
  await page.pass(7000);
  check(!cards.length && shown.has("show"), "recap: the photo was given up on too soon, or the message went away");
  await page.pass(1000);
  check(cards.length === 1, `recap: two taps and a photo that never came opened ${cards.length} cards, not 1`);
  check(!shown.has("show"), "recap: the message stayed up over the card");
  if (cards.length) closeRecap(cards[0]);
  await page.press(sel);
  await page.pass(4500);
  await page.pass(8500);
  check(cards.length === 2, "recap: a tap after closing the card did not open another");
}

// Every button in a beer log row sits in the row's own button group, which a phone puts under the words.
{
  const marks = { bringBack: { "gone|maker": { name: "Gone", brewery: "Maker", style: "", at: 1 } }, banned: {} };
  const library = { boards: {}, marks, stash: [{ id: "stash001", name: "Lake Fog Pils", brewery: "", style: "", who: "", at: 1 }], years: [2026], libRev: 0 };
  for (const admin of [false, true]) {
    const storage = new Map(admin ? [["goldens-guzzlers-admin", "1900000000000." + "a".repeat(64)]] : []);
    const page = await openPage(makeBoard(night([beer("aaaa", 1, { photo: 5 })]), library), { storage });
    await page.gg.loadLibrary();
    for (const [tab, want] of [["all", admin ? 3 : 2], ["back", 1], ["stash", admin ? 2 : 1]]) {
      page.gg.LOG.tab = tab;
      page.gg.renderLog();
      const row = page.logBody.innerHTML.split('<li class="log-item')[1] || "";
      const [words, group = ""] = row.split("</li>")[0].split('<div class="mark-btns">');
      const inside = (group.match(/<button/g) || []).length;
      check(!words.includes("<button") && inside === want, `log row: the ${tab} row for ${admin ? "the admin" : "a taster"} holds ${inside} grouped buttons, not ${want}`);
    }
  }
}

// The stylesheet's share of the same faults: text an iPhone does not zoom in on, a style list that wraps, a
// message as wide as the phone allows, and nothing moving or blurring behind the pour view.
{
  const style = html.slice(html.indexOf("<style>"), html.indexOf("</style>")).replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...style.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => [m[1].trim(), m[2]]);
  const rule = sel => rules.filter(([s]) => s === sel).map(r => r[1]).join(" ");
  const boxes = rules.filter(([s]) => s.split(",").some(one => /(^|[\s>+~])(select|input)([.:[][^\s]*)?$/.test(one.trim())));
  check(/font: inherit; font-size: 1rem;/.test((rules.find(([s]) => s === "select, input") || [])[1] || ""), "zoom: a field takes the small text of what it sits in");
  const small = boxes.filter(([, body]) => { const m = /font-size:\s*([^;]+)/.exec(body); return m && !(/^[\d.]+rem$/.test(m[1].trim()) && parseFloat(m[1]) >= 1); });
  check(boxes.length > 3 && !small.length, "zoom: a field has text under 1rem: " + small.map(r => r[0]).join(" | "));
  check(/flex-wrap: wrap/.test(rule(".sugs li")) && /flex: 1 1 9em/.test(rule(".sugs .sn")) && /flex: 0 1 auto; max-width: 100%/.test(rule(".sugs .sf")), "style list: the tags still squeeze a style's name");
  check(/width: max-content; max-width: calc\(100vw - 32px\)/.test(rule(".toast")) && /border-radius: 22px/.test(rule(".toast")), "message: it is squeezed to half the phone, or its corners cut its words");
  check(/(^|[^-])backdrop-filter: none/.test(rule("#now.focus")) && /-webkit-backdrop-filter: none/.test(rule("#now.focus")), "pour view: the card still blurs a page nobody can see");
  check(/display: none/.test(rule("body.pour-mode .bubbles")), "pour view: the bubbles still rise behind it");
  const wide = style.indexOf(".log-item.pic { grid-template-columns: 44px minmax(0, 1fr) auto; }");
  const narrow = style.search(/@media \(max-width: 560px\) \{\s*\.log-item:not\(\.pic\) \{ grid-template-columns: minmax\(0, 1fr\); \}\s*\.log-item\.pic \{ grid-template-columns: 44px minmax\(0, 1fr\); \}\s*\.log-item > \.mark-btns \{ grid-column: 1 \/ -1; flex-flow: row wrap;/);
  check(wide > 0 && narrow > wide, "log row: on a phone the buttons still take the width of the beer's words");
  check(/min-width: 44px; min-height: 40px/.test(rule(".x")), "log row: the stash's pencil and cross are too small to press");
}

if (failed) { console.log(`family pages: ${failed} of ${checks} checks failed`); process.exit(1); }
console.log(`family pages: ${checks} checks passed`);
