// Self-test: the beer board page keeps every vote through a dropped connection, a second phone, and
// a second copy of itself, and its offline worker opens the page when the site cannot.
//
//   node scripts/family-pages.selftest.mjs
//
// The page's own script runs here against a fake page and a fake clock. The board behind it is the
// Worker's own beerApply, so the two are held to the same rules, and nothing touches the network.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { beerApply, beerFresh } from "../workers/family-votes/src/worker.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "goldens-guzzlers/index.html"), "utf8");
const swSource = readFileSync(join(root, "goldens-guzzlers/sw.js"), "utf8");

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
  globalThis.gg = { UI, LOG, ROSTER, adopt, doVote, newPour, startEdit, saveEdit, saveLogEdit, loadLibrary, poll, renderLog, toggleBringBack, send,
    get S() { return S; }, get outbox() { return outbox; } };
})();`;

const pour = (id, n, more = {}) => ({ id, n, puller: "Mike", votes: {}, guesses: {}, revealed: false, name: "", brewery: "", style: "", provider: "", ...more });
const beer = (id, n, more = {}) => pour(id, n, { revealed: true, name: "Beer " + n, brewery: "Maker", style: "Pilsner", provider: "Bill", ...more });
const night = (pours, more = {}) => ({ ...beerFresh(), year: 2026, rev: 1, pours, ...more });

// The board every phone shares: beerApply behind the same answers the Worker gives.
const makeBoard = (board, library = null) => {
  const server = {
    board, library, seen: new Set(), posts: [], reads: 0, now: Date.parse("2026-11-26T20:00:00Z"),
    state: () => ({ board: plain(server.board), year: server.board.year, years: [2026, server.board.year], libRev: 0 }),
    apply(op) { const out = beerApply(server.board, op, server.now); if (out.error) throw new Error(out.error); server.board = out.board; },
    post(op) {
      server.posts.push(op);
      if (server.seen.has(op.opId)) return [200, { ...server.state(), changed: false, repeat: true }];
      if (op.op === "bringback") { server.seen.add(op.opId); return [200, { ...server.state(), changed: true }]; }
      if (op.y !== undefined && op.y !== server.board.year) return [409, { error: "The board has moved on.", ...server.state() }];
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
const openPage = async (server, { storage = new Map(), search = "", online = true } = {}) => {
  const els = new Map(), events = {}, toasts = [];
  const page = { online, toasts, storage, events, active: null };
  const on = (type, fn) => { (events[type] = events[type] || []).push(fn); };
  const logBody = element();
  const toastEl = element();
  Object.defineProperty(toastEl, "textContent", { get: () => toasts[toasts.length - 1] || "", set: v => toasts.push(v) });
  els.set("#log-body", logBody);
  els.set("#toast", toastEl);
  const document = {
    hidden: false, title: "", body: element(), documentElement: element(), fullscreenElement: null,
    get activeElement() { return page.active; },
    addEventListener: on,
    getElementById: () => null, querySelectorAll: () => [],
    createElement: () => ({ ...element(), content: { firstElementChild: element() } }),
    querySelector(sel) {
      if (sel.includes(".log-edit") || sel.includes(".stash-form")) {
        return /class="(log-edit|stash-form)"/.test(logBody.innerHTML) ? element() : null;
      }
      if (/^#(gate|update-bar)|^meta|^#now \.|pending-row/.test(sel)) return null;
      if (!els.has(sel)) els.set(sel, element());
      return els.get(sel);
    },
  };
  const store = map => ({ getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k) });
  class Clock extends Date {
    constructor(...a) { if (a.length) super(...a); else super(server.now); }
    static now() { return server.now; }
  }
  const window = { addEventListener: on, innerWidth: 400, confirm: () => true, alert() {}, prompt: () => null, matchMedia: () => ({ matches: false }) };
  const ctx = {
    window, document, Date: Clock, console,
    location: { search, protocol: "https:", host: "test.invalid", href: "https://test.invalid/goldens-guzzlers/", pathname: "/goldens-guzzlers/", replace() {} },
    navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
    localStorage: store(storage), sessionStorage: store(new Map([["goldens-guzzlers-who", "Nick"]])),
    crypto: globalThis.crypto, URL, URLSearchParams, Blob,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    FormData: class { constructor(form) { this.f = form.fields; } get(k) { return this.f[k]; } },
    fetch: async (url, init = {}) => {
      if (!page.online) throw new TypeError("Failed to fetch");
      let status = 200, body;
      if (init.method === "POST") [status, body] = server.post(JSON.parse(init.body));
      else if (String(url).includes("view=library")) body = server.library || { boards: {}, marks: { bringBack: {} }, stash: [], years: [2026, server.board.year], libRev: 0 };
      else { server.reads++; body = server.state(); }
      const text = JSON.stringify(body);
      return { ok: status < 400, status, json: async () => JSON.parse(text), text: async () => text };
    },
  };
  vm.createContext(ctx);
  vm.runInContext(SCRIPT, ctx);
  await settle();
  page.gg = ctx.gg;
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

// A late read from the old year is ignored on the real board and taken on the test board.
for (const [search, want] of [["", 2027], ["?board=test", 2026]]) {
  const server = makeBoard(night([], { year: 2027, rev: 3 }));
  const page = await openPage(server, { search });
  check(page.gg.S.year === 2027, "year: the page did not take the 2027 board");
  page.gg.adopt(night([beer("aaaa", 1)], { rev: 90 }));
  await settle();
  check(page.gg.S.year === want, `year: the ${search ? "test" : "real"} board shows ${page.gg.S.year} after an answer from 2026`);
}

// The offline worker.
{
  const cacheStore = new Map([["./", "KEPT PAGE"]]);
  const timers = [];
  let handler, net;
  const cache = { put: async (k, r) => { cacheStore.set(k, await r.text()); }, addAll: async () => {} };
  vm.runInNewContext(swSource, {
    self: { addEventListener: (t, f) => { if (t === "fetch") handler = f; }, location: { origin: "https://h" } },
    caches: { open: async () => cache, match: async k => (cacheStore.has(k) ? new Response(cacheStore.get(k)) : undefined) },
    fetch: (...a) => net(...a), setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {},
    URL, Date, Response, Promise,
  });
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
  net = async () => new Response("PNG BYTES");
  check((await open(PAGE + "icon-512.png")).shown === "200 PNG BYTES", "offline: an icon did not open by its address");
  check(cacheStore.get("./") === "LATE PAGE", "offline: an icon opened by its address replaced the kept page");
  net = async () => new Response("NEW PAGE");
  check((await open(PAGE + "index.html?fresh=1")).shown === "200 NEW PAGE" && cacheStore.get("./") === "NEW PAGE", "offline: the newest page was not shown and kept");
  cacheStore.clear();
  net = async () => new Response("unavailable", { status: 503 });
  check((await open(PAGE)).shown === "503 unavailable", "offline: with nothing kept, the site's own answer was hidden");
}

if (failed) { console.log(`family pages: ${failed} of ${checks} checks failed`); process.exit(1); }
console.log(`family pages: ${checks} checks passed`);
