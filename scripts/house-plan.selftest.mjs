// Self-test: the house plan shows what the shared state holds, and says so when it cannot.
//
//   node scripts/house-plan.selftest.mjs
//
// Three faults the page had. Two taps that both failed left the job showing Done, because the
// second one went back to the first unsaved tap. The page read the shared state once, so a failed
// read hid every control in silence and a page left open never caught up. An answer saying that
// somebody else's later change was kept put the box back with no message.
//
// Three more, checked at the end. Ticking a job in the list moved every row, so the ticked box lost
// keyboard focus. Every row of the closed work had a button named only More. And no source file's
// name may hold a digit, since the repository is public.
//
// Later checks cover the list of recent changes, the wording for a count of one, the font sheet, which
// stylesheet parts each page carries, and the labels on two drawings. After those come a newly set name,
// the rounding of the totals, the offer of a newer version, and the facts no page may print.
//
// Two later faults: a mark saved for a job built as When it fails put it in the live totals with no
// switch to take it out, and a source changed without a build shipped old pages with every check green.
// One more: the builder needs the markdown package and nothing recorded which version built the pages.
//
// The last checks cover the list holding every job, the names on the switch buttons, where a jump lands,
// the text of a finished job, the size of the Done boxes, and the shelf and permit figures.
//
// After those: a save or a read that never gets an answer, the drawings' spoken descriptions and their
// zoom, and the old plans, file numbers and promises the closed page carried.
//
// Then: where the page sends a change and exactly what it sends, every figure the script prints, each hidden
// control by itself, the strip at the foot, the reader's place when the controls arrive, a double tap on a
// switch, the pop-out's bar, and the room kept for each drawing.
//
// The script is cut out of the built page and run against a small fake document, with its job
// cards read from the page, so the test runs the code that ships.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const page = readFileSync(join(root, "house-plan", "index.html"), "utf8").replace(/\r\n/g, "\n");
const from = page.indexOf("(() => {\n  const cards = ");
const script = from < 0 ? "" : page.slice(from, page.indexOf("</script>", from));

const BUILD = (/<meta name="house-plan-build" content="([^"]*)">/.exec(page) || [])[1] || "";

let failed = 0, ran = 0;
const check = (ok, what) => { ran++; if (!ok) { failed++; console.log("  FAIL  " + what); } };
const LOAD = "The saved changes did not load, so finished jobs may show as open.";
const FIRST = LOAD + " The Done boxes and switches will show when they do, and this page keeps trying.";
// What a message calls a change: the job's name, then the control that was pressed.
const label = (id, field = "Done") => (/data-name="([^"]*)"/.exec(cardTags.find(t => t.includes(`data-job="${id}"`))) || [])[1] + ` (${field})`;
const STALE = id => `Somebody changed ${label(id)} more recently. Check it and tap again.`;
const LATE = (id, field) => `No answer came for ${label(id, field)}, so that change may not have saved. Check it, and tap again if it did not. This page sends it again the next time it opens, unless you press Close.`;
const FULL = { error: "The plan is full." };
const REFUSED = (id, field) => `Not saved: ${label(id, field)}. ${FULL.error} Try it again.`;
// The address the Worker answers for the plan, read from its source.
const ROUTE = (/^export const PLAN_ROUTE = "([^"]+)";/m.exec(readFileSync(join(root, "workers", "family-votes", "src", "worker.js"), "utf8")) || [])[1] || "";
// What the page built for every total: the three tiles, and each section's table.
const builtTiles = [...page.matchAll(/ data-g="([^"]*)">([^<]*)</g)].map(m => [m[1], m[2]]);
const builtTotals = [...page.matchAll(/<table class="t-total" data-sec="([^"]*)">(.*?)<\/table>/gs)]
  .map(([, sec, body]) => ({ sec, cells: [...body.matchAll(/ data-t="([^"]*)">([^<]*)</g)].map(m => [m[1], m[2]]) }));
const settle = () => new Promise(r => setTimeout(r, 5));

const element = () => {
  const on = {}, classes = new Set(), attrs = {};
  return {
    attrs, setAttribute: (k, v) => { attrs[k] = v; },
    dataset: {}, hidden: true, textContent: "", checked: false,
    classList: {
      add: c => classes.add(c), remove: (...cs) => cs.forEach(c => classes.delete(c)),
      toggle: (c, want) => (want ? classes.add(c) : classes.delete(c)),
    },
    addEventListener: (type, fn) => { (on[type] ||= []).push(fn); },
    fire: (type, event = {}) => (on[type] || []).forEach(fn => fn(event)),
  };
};
// The list of recent changes: setting its text empties it, as in a browser.
const listElement = () => {
  const el = element();
  let lines = [];
  el.appendChild = li => lines.push(li);
  el.lines = () => lines.map(li => li.textContent);
  Object.defineProperty(el, "textContent", { get: () => el.lines().join(""), set: () => { lines = []; } });
  return el;
};

// A small copy of the plan's list: the rows the built page holds, in a body that counts its moves
// and drops focus when the row holding it moves, as a browser does.
const listTags = [...page.matchAll(/<tr [^>]*data-(?:job|group)="[^>]*>/g)].map(m => m[0]);
const list = document => {
  const body = { rows: [], moves: 0 };
  const row = tag => {
    const r = element(), box = element();
    for (const [, k, v] of tag.matchAll(/data-([a-z]+)="([^"]*)"/g)) r.dataset[k] = v;
    r.parentElement = body;
    r.box = r.dataset.job ? box : null;
    r.querySelector = sel => (sel === "input.done-box" ? r.box : null);
    box.focus = () => { document.activeElement = box; };
    Object.defineProperty(r, "nextElementSibling", { get: () => body.rows[body.rows.indexOf(r) + 1] || null });
    body.rows.push(r);
    return r;
  };
  listTags.forEach(row);
  const total = row("<tr>");
  body.querySelector = () => total;
  body.contains = el => !!el && body.rows.some(r => r.box === el);
  body.insertBefore = (r, before) => {
    body.moves++;
    if (r.box && document.activeElement === r.box) document.activeElement = null;
    body.rows.splice(body.rows.indexOf(r), 1);
    body.rows.splice(body.rows.indexOf(before), 0, r);
  };
  return body;
};

const cardTags = [...page.matchAll(/<article [^>]*data-job="[^>]*>/g)].map(m => m[0]);

// Opens the page. Every request waits in `asked` until the test answers it.
// `store` is the phone's storage, so two pages opened on one store are the same phone.
// `view` is what a scrolled reader sees: the page's scroll and the things in it, each with its place.
const open = ({ storedName = "Jane", withList = false, typed = "Jane", store = new Map(), at = 1e12, view = null } = {}) => {
  const pages = [], clock = { now: at, reloads: 0 };
  const asked = [], cards = [], boxes = {}, switches = {}, tags = {}, timers = new Map();
  let timerId = 0;
  const tiles = builtTiles.map(([g, text]) => Object.assign(element(), { dataset: { g }, textContent: text }));
  const totals = builtTotals.map(({ sec, cells }) => {
    const tds = cells.map(([t, text]) => Object.assign(element(), { dataset: { t }, textContent: text }));
    return Object.assign(element(), { dataset: { sec }, tds, querySelectorAll: sel => (sel === "[data-t]" ? tds : []) });
  });
  for (const tag of cardTags) {
    const card = element();
    for (const [, k, v] of tag.matchAll(/data-([a-z]+)="([^"]*)"/g)) card.dataset[k] = v;
    const parts = { "input.done-box": element(), "button.switch": element(), ".tag.mark": element() };
    card.querySelector = sel => parts[sel] || null;
    boxes[card.dataset.job] = parts["input.done-box"];
    switches[card.dataset.job] = parts["button.switch"];
    tags[card.dataset.job] = parts[".tag.mark"];
    cards.push(card);
  }
  const note = element(), saving = element(), progress = element(), log = listElement(), controls = element(), doc = element(), win = element(), newer = element();
  const listDone = element(), changes = element(), noteClose = element();
  const wrap = Object.assign(element(), { style: {} }), foot = Object.assign(element(), { offsetHeight: 120 });
  let nameButton = null;
  const whoBar = Object.assign(element(), { appendChild: b => { nameButton = b; } });
  class Clock extends Date { static now() { return clock.now; } }
  const hiddenParts = { ".controls": controls, ".list-done": listDone, "#who-bar": whoBar, "#plan-progress": progress, "details.changes": changes };
  const document = Object.assign(doc, {
    visibilityState: "visible",
    getElementById: id => ({ "plan-note": note, "plan-note-close": noteClose, "plan-saving": saving, "plan-progress": progress, "plan-log": log, "who-bar": whoBar, "newer-build": newer })[id] || null,
    querySelectorAll: sel => (sel.startsWith("article.job") ? cards
      : sel.startsWith(".controls") ? sel.split(",").map(s => hiddenParts[s.trim()]).filter(Boolean)
      : sel.startsWith(".wrap > ") ? (view ? view.things : [])
      : sel === "table.t-total[data-sec]" ? totals
      : sel === "[data-g]" ? tiles
      : table && sel === "tr[data-job]" ? table.rows.filter(r => r.dataset.job)
      : table && sel === "tr[data-group]" ? table.rows.filter(r => r.dataset.group) : []),
    createElement: element,
    querySelector: sel => (sel === 'meta[name="house-plan-build"]' && BUILD ? { content: BUILD }
      : sel === ".wrap" ? wrap : sel === ".plan-foot" ? foot : sel === ".site-nav" && view ? view.menu : null),
  });
  const table = withList ? list(document) : null;
  const window = Object.assign(win, { prompt: () => typed, scrollY: view ? view.scrollY : 0, scrollBy: (x, y) => view.scrolls.push(y) });
  if (view) view.controls = controls;
  vm.runInNewContext(script, {
    document, window, console, Date: Clock, AbortController,
    setTimeout: (fn, ms) => { timers.set(++timerId, { fn, at: clock.now + ms }); return timerId; },
    clearTimeout: id => { timers.delete(id); },
    location: { pathname: "/house-plan/", reload: () => { clock.reloads++; } },
    localStorage: {
      getItem: k => (k === "house-search-name" ? storedName : store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
    },
    fetch: (url, opts = {}) => new Promise((resolve, reject) => {
      const cut = new Promise((_, no) => opts.signal?.addEventListener("abort", () => no(new Error("The user aborted a request."))));
      cut.catch(reject);
      (url === "/house-plan/" ? pages : asked).push({
      url, type: (opts.headers || {})["content-type"], cache: opts.cache, viewer: (opts.headers || {})["x-viewer-name"],
      page: async (html, status = 200) => { resolve({ ok: status < 400, status, text: async () => html }); await settle(); },
      post: opts.method === "POST", body: opts.body ? JSON.parse(opts.body) : null,
      answer: async (j, status = 200) => { resolve({ ok: status < 400, status, json: async () => j }); await settle(); },
      fail: async () => { reject(new Error("Failed to fetch")); await settle(); },
      // The answer starts and the line drops before its body is whole.
      tear: async () => { resolve({ ok: true, status: 200, json: async () => { throw new Error("network error"); } }); await settle(); },
      // The answer starts and its body never ends.
      stall: async () => { resolve({ ok: true, status: 200, json: () => cut }); await settle(); },
      });
    }),
  });
  return {
    asked, boxes, switches, tags, tiles, note, saving, progress, log, controls, hiddenParts, totals, noteClose, wrap, foot, table, document, pages, clock, newer, timers,
    wait: async seconds => {
      clock.now += seconds * 1000;
      for (const [id, t] of [...timers]) if (t.at <= clock.now) { timers.delete(id); t.fn(); }
      await settle();
    },
    setName: async () => { nameButton.fire("click"); await settle(); },
    tick: async (id, want) => { boxes[id].checked = want; boxes[id].fire("change"); await settle(); },
    flip: async id => { switches[id].fire("click"); await settle(); },
    show: async () => { document.visibilityState = "visible"; document.fire("visibilitychange"); await settle(); },
    hide: async () => { document.visibilityState = "hidden"; document.fire("visibilitychange"); await settle(); },
    close: async () => { noteClose.fire("click"); await settle(); },
    online: async () => { window.fire("online"); await settle(); },
    // True when closing the page asks first.
    leave: () => { let asks = false; window.fire("beforeunload", { preventDefault: () => { asks = true; } }); return asks; },
  };
};
const plan = (jobs = {}, extra = {}) => ({ jobs, at: 1, log: [], ...extra });

const marked = cardTags.map(t => ({ id: /data-job="([^"]*)"/.exec(t)[1], mark: (/data-mark="([^"]*)"/.exec(t) || [])[1] }))
  .filter(c => c.mark === "need");
check(script.length > 0, "the plan's script is in the built page");
check(marked.length > 1, "the built page has at least two needed jobs");
const [A, B] = marked.map(c => c.id);

// 1. Changes that fail go back to what the shared state holds.
{
  const p = open();
  await p.asked[0].answer(plan());
  await p.tick(A, true);
  await p.flip(A);
  check(p.boxes[A].checked && p.switches[A].textContent === "Move to Needed", "both taps show before their answers");
  const sent = { job: A, name: "Jane", set: p.clock.now };
  check(ROUTE.length > 1 && !p.asked[0].post && p.asked[0].url === ROUTE, "the plan is read at the address the Worker answers");
  check(p.asked[1].post && p.asked[1].url === ROUTE && p.asked[1].type === "application/json", "a change goes to that address as JSON");
  check(JSON.stringify(Object.entries(p.asked[1].body).sort()) === JSON.stringify(Object.entries({ ...sent, field: "done", value: true }).sort()), "a Done tap sends its job, field, value, name, and time");
  await p.asked[1].fail();
  check(!p.boxes[A].checked, "the failed tick comes off while the second change waits");
  check(p.switches[A].textContent === "Move to Needed", "the change still waiting stays on the page");
  check(p.asked[2].post && p.asked[2].url === ROUTE && p.asked[2].type === "application/json"
    && JSON.stringify(Object.entries(p.asked[2].body).sort()) === JSON.stringify(Object.entries({ ...sent, field: "mark", value: "want" }).sort()), "a switch sends its job, field, value, name, and time");
  await p.asked[2].fail();
  check(!p.boxes[A].checked, "two failed changes leave the box unticked");
  check(p.switches[A].textContent === "Move to Wanted", "two failed changes leave the job in Needed");
  check(p.progress.textContent.startsWith("0 of "), "two failed changes count no job done");
  check(p.note.textContent === LATE(A) + "\n" + LATE(A, "Needed or Wanted") && !p.note.hidden, "each failed change says so on its own line");
}
{
  const p = open();
  await p.asked[0].answer(plan());
  await p.tick(A, true);
  await p.tick(B, true);
  await p.asked[1].answer(plan({ [A]: { done: true } }));
  check(p.boxes[B].checked, "an answer to one change keeps the other one drawn while it waits");
  await p.asked[2].fail();
  check(p.boxes[A].checked && !p.boxes[B].checked, "a failure takes back its own change only");
}
{
  const p = open();
  await p.asked[0].answer(plan());
  await p.tick(A, true);
  await p.tick(B, true);
  await p.asked[1].answer(FULL, 429);
  await p.asked[2].answer(plan({ [B]: { done: true } }));
  check(p.note.textContent === REFUSED(A) && !p.note.hidden, "another job's save leaves the failure showing");
  await p.tick(A, true);
  await p.asked[3].answer(plan({ [A]: { done: true }, [B]: { done: true } }));
  check(p.note.hidden, "saving the failed job clears its message");
}
{
  const p = open();
  await p.asked[0].answer(plan());
  await p.tick(A, true);
  await p.asked[1].answer(FULL, 429);
  await p.tick(B, true);
  check(p.note.textContent === REFUSED(A), "a tap on another job leaves the message, which names its own job");
  await p.asked[2].answer(FULL, 429);
  check(p.note.textContent === REFUSED(A) + "\n" + REFUSED(B) && !p.note.hidden, "two lost changes are both named");
  await p.tick(B, true);
  check(p.note.textContent === REFUSED(A), "a tap clears its own job's message at once");
  await p.asked[3].answer(plan({ [B]: { done: true } }));
  check(p.note.textContent === REFUSED(A) && !p.note.hidden, "saving one of them leaves the other named");
  await p.online();
  await p.asked[4]?.answer(plan({ [B]: { done: true } }));
  check(p.note.textContent === REFUSED(A), "a read that still lacks the change leaves its message");
  await p.online();
  await p.asked[5]?.answer(plan({ [A]: { done: true }, [B]: { done: true } }));
  check(p.note.hidden && p.boxes[A].checked, "a read that holds the change, made from another phone, clears its message");
}

// 2. The shared state is read again, and a failed read is said out loud. Five kinds of control are built
// hidden, and each one shows after the first good read.
{
  const p = open(), parts = Object.entries(p.hiddenParts);
  for (const [sel, el] of parts) check(el.hidden, `${sel} is hidden before the first answer`);
  await p.asked[0].fail();
  for (const [sel, el] of parts) check(el.hidden, `with no shared state ${sel} stays hidden`);
  check(p.note.textContent === FIRST && !p.note.hidden, "a failed first read shows the note and says the controls are missing");
  await p.online();
  check(p.asked.length === 2, "coming online reads again");
  if (p.asked[1]) await p.asked[1].answer(plan({ [A]: { done: true } }));
  check(!p.controls.hidden && p.boxes[A].checked, "a later read reveals the controls and the finished job");
  for (const [sel, el] of parts) check(!el.hidden, `a good read shows ${sel}`);
  check(p.note.hidden, "a later read clears the note");
  const tags = re => [...page.matchAll(re)].map(m => m[0]), all = list => list.every(t => / hidden>$/.test(t));
  const controls = tags(/<div class="controls"[^>]*>/g), boxes = tags(/<label class="list-done"[^>]*>/g);
  check(controls.length === cardTags.length && all(controls), "every card's controls are built hidden");
  check(boxes.length === listTags.filter(t => t.includes("data-job=")).length && boxes.length > 1 && all(boxes), "every Done box in the list is built hidden");
  for (const re of [/<p [^>]*id="who-bar"[^>]*>/g, /<p [^>]*id="plan-progress"[^>]*>/g, /<details class="changes"[^>]*>/g])
    check(tags(re).length === 1 && all(tags(re)), `${re.source} is built once, hidden`);
}
{
  const p = open();
  await p.asked[0].answer(plan());
  await p.hide();
  check(p.asked.length === 1, "a page going out of sight reads nothing");
  await p.show();
  check(p.asked.length === 2, "a page coming back into sight reads again");
  await p.tick(A, true);
  await p.online();
  check(p.asked.length === 3 && p.asked[2].post, "no read starts while a change waits");
  if (p.asked[2]) await p.asked[2].answer(plan({ [A]: { done: true } }));
  await p.asked[1].answer(plan());
  check(p.boxes[A].checked, "a read older than a change does not undo it");
}
{
  const p = open();
  await p.asked[0].answer(plan());
  await p.show();
  await p.online();
  if (p.asked[2]) await p.asked[2].answer(plan({ [A]: { done: true } }));
  await p.asked[1]?.fail();
  check(p.boxes[A].checked && p.note.hidden, "an older read's failure is dropped after a newer answer");
}
{
  const p = open();
  await p.asked[0].answer(plan());
  await p.tick(A, true);
  await p.asked[1].answer(FULL, 429);
  await p.online();
  if (p.asked[2]) await p.asked[2].answer(plan());
  check(p.note.textContent === REFUSED(A) && !p.note.hidden, "a good read leaves a failed save's message showing");
}
{
  const p = open();
  await p.asked[0].answer(plan());
  await p.show();
  await p.asked[1]?.fail();
  check(p.note.textContent === LOAD && !p.note.hidden, "a failed later read shows the note");
  await p.tick(A, true);
  check(!p.note.hidden, "a tap alone leaves the failed read's note");
  await p.asked[2]?.answer(plan({ [A]: { done: true } }));
  check(p.note.hidden, "a save's answer carries the whole plan, so it clears the failed read's note");
}

// 3. An answer that kept somebody's later change says so.
{
  const p = open();
  await p.asked[0].answer(plan({ [A]: { done: true } }));
  await p.tick(A, false);
  await p.asked[1].answer(plan({ [A]: { done: true } }, { stale: true }));
  check(p.boxes[A].checked, "the kept change is the one drawn");
  check(p.note.textContent === STALE(A) && !p.note.hidden, "a change that lost to a later one says so");
  await p.tick(A, false);
  await p.asked[2].answer(plan({ [A]: { done: false } }));
  check(p.note.hidden && !p.boxes[A].checked, "a tap that saves clears that message");
  await p.tick(A, true);
  await p.asked[3].answer(plan({ [A]: { done: true } }, { stale: true }));
  check(p.note.hidden, "a stale answer holding the same value needs no message");
}

// 4. The list moves a row only when its place changed, so a ticked box keeps keyboard focus.
{
  const L = marked.map(c => c.id).find(id => listTags.some(t => t.includes(`data-job="${id}"`)));
  check(!!L, "the list holds a needed job");
  const p = open({ withList: true });
  await p.asked[0].answer(plan());
  const { table, document } = p;
  const rowOf = id => table.rows.find(r => r.dataset.job === id);
  const order = () => table.rows.map(r => r.dataset.job || r.dataset.group || "total").join(" ");
  const built = order(), box = rowOf(L).box;
  check(table.rows.length > 4, "the built page has the list");
  check(table.moves === 0, "opening the page with no saved change moves no row");
  box.focus();
  box.checked = true;
  box.fire("change");
  await settle();
  check(document.activeElement === box, "a box ticked in the list keeps focus while its save waits");
  await p.asked[1].answer(plan({ [L]: { done: true } }));
  check(p.boxes[L].checked && box.checked, "a tick in the list shows there and on the job's card");
  check(table.moves === 0, "a tick moves no row");
  check(document.activeElement === box, "a box ticked in the list keeps focus after its save");
  // Another person's change can move the row that holds focus, in either direction.
  for (const mark of ["want", "need"]) {
    const before = table.moves;
    box.focus();
    await p.online();
    await p.asked.at(-1).answer(plan({ [L]: { mark } }));
    const at = table.rows.findIndex(r => r.dataset.group === "want");
    check(table.moves > before, `a job changed to ${mark} moves in the list`);
    check((table.rows.indexOf(rowOf(L)) > at) === (mark === "want"), `a job changed to ${mark} sits under its own heading`);
    const ids = table.rows.slice(mark === "want" ? at + 1 : 1, mark === "want" ? -1 : at).map(r => Number(r.dataset.idx));
    check(ids.every((v, i) => !i || ids[i - 1] < v), `the ${mark} jobs stay in the plan's order`);
    check(document.activeElement === box, `a box keeps focus when its job changes to ${mark}`);
  }
  check(order() === built, "a job changed there and back leaves the list as it was built");
}

// 5. Every button on the closed work names its row, and says what a press does.
{
  const done = readFileSync(join(root, "house-plan", "done", "index.html"), "utf8").replace(/\r\n/g, "\n");
  const names = [...done.matchAll(/<button [^>]*class="more"[^>]*>/g)].map(m => (/aria-label="([^"]*)"/.exec(m[0]) || [])[1] || "");
  check(names.length > 1, "the closed work has its buttons");
  check(names.every(n => /^More: \S/.test(n)), "every button on the closed work names its row");
  check(new Set(names).size === names.length, "no two buttons on the closed work share a name");

  const at = done.indexOf("(() => {\n  if (!document.querySelector('table.t-close'))");
  check(at > 0, "the closing table's script is in the built page");
  const attrs = { "aria-controls": "d", "aria-expanded": "false", "aria-label": "More: Roof" };
  const detail = element(), button = element();
  Object.assign(button, {
    textContent: "More", closest: () => element(), press: () => {},
    getAttribute: k => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = v; },
    addEventListener: (type, fn) => { button.press = () => fn({ stopPropagation() {} }); },
  });
  vm.runInNewContext(at < 0 ? "" : done.slice(at, done.indexOf("</script>", at)), {
    document: {
      querySelector: () => element(), getElementById: () => detail,
      querySelectorAll: sel => (sel === "table.t-close button.more" ? [button] : []),
    },
  });
  button.press();
  check(!detail.hidden && button.textContent === "Less" && attrs["aria-label"] === "Less: Roof", "an open row's button is named Less and its row");
  button.press();
  check(detail.hidden && button.textContent === "More" && attrs["aria-label"] === "More: Roof", "a closed row's button is named More again");
}

// 6. This repository is public, so a source file's name carries no house number.
{
  const names = readdirSync(join(root, "docs")).filter(n => /^HOUSE-PLAN-.*\.md$/i.test(n));
  check(names.length > 0, "the house plan's sources are in docs");
  check(names.every(n => !/\d/.test(n)), "no house plan source has a digit in its name");
}

// 7. A change to a job that has left the page is no line in Recent changes, since it has no name to show.
{
  const gone = { job: "job-no-longer-here", field: "done", to: true, name: "Jane", at: 1 };
  const kept = { ...gone, job: A };
  const name = (/data-name="([^"]*)"/.exec(cardTags.find(t => t.includes(`data-job="${A}"`))) || [])[1];
  const p = open();
  await p.asked[0].answer(plan({}, { log: [gone] }));
  check(p.log.lines().join("|") === "The latest changes were to jobs no longer on this page.", "a log holding only a job that left the page says so");
  await p.online();
  await p.asked[1].answer(plan({}, { log: [gone, kept] }));
  check(p.log.lines().length === 1 && p.log.lines()[0].startsWith(`Jane marked ${name} done, `), "the log shows the known job alone");
  await p.online();
  await p.asked[2].answer(plan());
  check(p.log.lines().join("|") === "Nothing has been changed yet.", "a log with no rows says nothing has been changed");
}

// 8. One job that waits for the old one to fail is spoken of as one.
check(!/the one replacements|The (?:1|one) jobs/.test(page), "the budget note and the section note use the singular for one");

// 9. What every page loads. A font sheet that blocks the first paint leaves the page blank while a slow
// font server answers, so it loads as a print sheet and switches itself on. The plan's rules and the closed
// work's rules ship only on the page that has that content, each with its own narrow-screen rules.
{
  const PLAN = /^ *(?:\.job|\.tile|\.glance|\.price|\.plan-card|\.tag|\.controls|table\.t-total|table\.t-summary)\b/m;
  const CLOSED = /^ *(?:\.cards )?(?:table\.t-close|tr\.close-|\.close-)/m;
  for (const name of ["", "floors", "basement", "bins", "dnd-room", "done"]) {
    const html = readFileSync(join(root, "house-plan", name, "index.html"), "utf8").replace(/\r\n/g, "\n");
    const at = `house-plan/${name}`;
    const live = html.replace(/<noscript>[\s\S]*?<\/noscript>/g, "");
    const fonts = [...live.matchAll(/<link [^>]*fonts\.googleapis\.com\/css[^>]*>/g)].map(m => m[0]);
    check(fonts.length === 1 && fonts.every(l => / media="print"/.test(l) && / onload="this\.media='all'"/.test(l)), `${at}: the font sheet does not hold back the first paint`);
    check(/<noscript><link rel="stylesheet" href="https:\/\/fonts\.googleapis\.com\/css[^>]*><\/noscript>/.test(html), `${at}: the font sheet loads without scripts`);

    const style = html.slice(html.indexOf("<style>") + 7, html.indexOf("</style>"));
    const body = html.slice(html.indexOf("<body>"), html.lastIndexOf("<script>"));
    const hasPlan = /class="(?:job|tag|tile|plan-card)[ "]/.test(body), hasClosed = body.includes('class="t-close"');
    check(PLAN.test(style) === hasPlan, `${at}: the plan's rules are there exactly when its markup is`);
    check(CLOSED.test(style) === hasClosed, `${at}: the closed work's rules are there exactly when its table is`);
    check(hasPlan === (name === "") && hasClosed === (name === "done"), `${at}: the plan and the closed work are each on one page`);
    // After a narrow-screen block, the next part may add its base rules, and the last block closes the sheet.
    const narrow = style.split("@media (max-width: 860px) {").slice(1);
    check(narrow.length === (hasPlan || hasClosed ? 2 : 1), `${at}: every stylesheet part has its narrow-screen rules`);
    check(/\n\}\s*$/.test(narrow.at(-1)) && narrow.at(-1).trim().split("\n}").length === 2, `${at}: the last part's narrow-screen rules come last`);
    if (hasPlan) check(/^ {2}\.prices \{/m.test(narrow[1]) && /^ {2}table\.t-total/m.test(narrow[1]), `${at}: the plan's narrow-screen rules follow its base rules`);
    if (hasClosed) check(/^ {2}\.cards table\.t-close/m.test(narrow[1]) && /^ {2}\.close-dl/m.test(narrow[1]), `${at}: the closed work's narrow-screen rules follow its base rules`);
  }
}

// 10. The drawings name the boards and the insulation their pages buy.
{
  const drawing = (...p) => readFileSync(join(root, "house-plan", ...p), "utf8");
  const shelf = drawing("bins", "box-shelf.svg"), room = drawing("dnd-room", "dnd-room.svg");
  check(shelf.includes("1/2 in OSB") && shelf.includes("73-1/2 in tall") && shelf.includes(">19 in clear") && !shelf.includes("23/32"), "the box shelf drawing is for 1/2-inch boards");
  check(room.includes("R-13 fiberglass") && !room.includes("mineral wool"), "the D&D room drawing names the fiberglass");
}

// 11. A name set from the page is sent at once, so Recent changes names people without waiting for the
// next read. A cancelled prompt reads nothing.
{
  const saved = { job: A, field: "done", to: true, at: 1 };
  const p = open({ storedName: "", typed: "Jane" });
  await p.asked[0].answer(plan({}, { log: [saved] }));
  check(p.asked[0].viewer === undefined && p.log.lines()[0].startsWith("Someone marked "), "a reader with no name sees Someone");
  await p.setName();
  check(p.asked.length === 2 && !p.asked[1].post && p.asked[1].viewer === "Jane", "setting a name reads again under that name");
  await p.asked[1]?.answer(plan({}, { log: [{ ...saved, name: "Jane" }] }));
  check(p.log.lines()[0].startsWith("Jane marked "), "Recent changes names people once a name is set");
  const q = open({ storedName: "", typed: null });
  await q.asked[0].answer(plan());
  await q.setName();
  check(q.asked.length === 1, "a cancelled name reads nothing");
}

// 12. The totals say they are rounded, since the lines do not always add up.
check(page.includes("Each total is rounded outward to the hundred on its own, so the lines can differ from their sum by $100."), "the plan says how its totals are rounded");
// Python writes each total into the page and the script draws over it, so both are held to the sums here.
{
  const jobs = cardTags.map(t => Object.fromEntries([...t.matchAll(/data-(job|mark|sec|fam)="([^"]*)"/g)].map(m => [m[1], m[2]])));
  const hundred = (v, round) => "$" + (round(v / 100) * 100).toLocaleString("en-US");
  const total = (list, marks) => {
    const [low, high] = list.filter(j => j.fam && marks.includes(j.mark)).map(j => j.fam.split(",").map(Number)).reduce((a, b) => [a[0] + b[0], a[1] + b[1]], [0, 0]);
    return high ? `${hundred(low, Math.floor)} to ${hundred(high, Math.ceil)}` : "$0";
  };
  const MARKS = { need: ["need"], want: ["want"], all: ["need", "want"], both: ["need", "want"] };
  const due = (list, key) => total(list, MARKS[key.replace(/-fam$/, "")]);
  const wrong = (p, list) => [
    ...p.tiles.filter(t => t.textContent !== due(list, t.dataset.g)).map(t => `${t.dataset.g} reads ${t.textContent}`),
    ...p.totals.flatMap(s => s.tds.filter(t => t.textContent !== due(list.filter(j => j.sec === s.dataset.sec), t.dataset.t)).map(t => `section ${s.dataset.sec} ${t.dataset.t} reads ${t.textContent}`)),
  ];
  const sections = new Set(jobs.map(j => j.sec));
  check(builtTiles.length === 3 && sections.size > 1 && builtTotals.length === sections.size && builtTotals.every(s => sections.has(s.sec) && s.cells.length === 3), "the page has its three headline totals and three for every section");
  const p = open();
  await p.asked[0].answer(plan());
  check(JSON.stringify(p.tiles.map(t => t.textContent)) === JSON.stringify(builtTiles.map(t => t[1])), "the script prints the headline totals the page was built with");
  check(JSON.stringify(p.totals.map(s => s.tds.map(t => t.textContent))) === JSON.stringify(builtTotals.map(s => s.cells.map(c => c[1]))), "the script prints the section totals the page was built with");
  check(!wrong(p, jobs).length, `every total is its jobs' sum, rounded outward: ${wrong(p, jobs).join(", ")}`);
  const moved = jobs.find(j => j.mark === "need" && /^[1-9]/.test(j.fam));
  await p.online();
  await p.asked[1].answer(plan({ [moved.job]: { mark: "want" } }));
  const after = jobs.map(j => (j === moved ? { ...j, mark: "want" } : j));
  check(!wrong(p, after).length, `a job moved to Wanted moves its price in every total: ${wrong(p, after).join(", ")}`);
}

// 13. A plan left open offers a newer version once two reads more than ten minutes apart both differ, and
// never reloads by itself.
{
  const MINUTE = 60000, built = b => `<meta name="house-plan-build" content="${b}">`;
  const bare = page.replace(/<meta name="house-plan-build"[^>]*>\n/, "");
  check(BUILD === createHash("sha256").update(bare).digest("hex").slice(0, 16), "the build mark is the hash of the page without it");
  check(/<button [^>]*id="newer-build" hidden>/.test(page), "the newer version button is built hidden");
  const visit = async (p, minutes, html, status) => {
    p.clock.now += minutes * MINUTE;
    await p.show();
    if (html === null) await p.pages.at(-1)?.fail(); else await p.pages.at(-1)?.page(html, status);
  };
  const same = open();
  check(same.pages.length === 0, "opening the plan reads no second copy of it");
  await visit(same, 1, page);
  await visit(same, 20, page);
  check(same.pages.length === 2 && same.pages[0].cache === "no-cache" && same.newer.hidden, "the same version offers nothing");
  await same.hide();
  check(same.pages.length === 2, "a plan going out of sight reads no copy");

  const p = open();
  await visit(p, 1, built("aa11"));
  check(p.newer.hidden, "one differing read offers nothing");
  await visit(p, 5, built("aa11"));
  check(p.newer.hidden, "a second differing read inside ten minutes offers nothing");
  await visit(p, 6, built("aa11"));
  check(!p.newer.hidden, "a differing read more than ten minutes after the first offers the newer version");
  check(p.clock.reloads === 0, "the plan never reloads by itself");
  p.newer.fire("click");
  await settle();
  check(p.clock.reloads === 1, "pressing the button loads the newer version");

  const old = open();
  await visit(old, 1, built("aa11"));
  await visit(old, 11, page);
  await visit(old, 11, built("aa11"));
  check(old.pages.length === 3 && old.newer.hidden, "a matching read between two differing ones starts the wait again");

  const bad = open();
  await visit(bad, 1, null);
  await visit(bad, 11, "Not found", 404);
  await visit(bad, 11, "<p>No mark here</p>");
  await visit(bad, 11, built("aa11"));
  check(bad.pages.length === 4 && bad.newer.hidden && bad.clock.reloads === 0, "a failed read or a page with no mark counts for nothing");

  const busy = open();
  await busy.asked[0].answer(plan());
  await visit(busy, 1, built("aa11"));
  await visit(busy, 11, built("aa11"));
  await busy.tick(A, true);
  busy.newer.fire("click");
  await settle();
  check(busy.clock.reloads === 0, "the button waits for a change still on its way");
  await busy.asked.at(-1).answer(plan({ [A]: { done: true } }));
  check(busy.clock.reloads === 1, "the newer version loads once the change is answered");

  // A change that did not save keeps the page, so its message can be read. The next press loads.
  for (const [how, reply, message] of [
    ["refused", r => r.answer(FULL, 429), REFUSED(A)],
    ["dropped", r => r.fail(), LATE(A)],
    ["overruled", r => r.answer(plan({}, { stale: true })), STALE(A)],
  ]) {
    const lost = open();
    await lost.asked[0].answer(plan());
    await visit(lost, 1, built("aa11"));
    await visit(lost, 11, built("aa11"));
    await lost.tick(A, true);
    lost.newer.fire("click");
    await reply(lost.asked.at(-1));
    check(lost.clock.reloads === 0, `a change that was ${how} keeps the page after the button is pressed`);
    check(lost.note.textContent === message && !lost.note.hidden && !lost.newer.hidden, `a change that was ${how} leaves its message and the button showing`);
    lost.newer.fire("click");
    await settle();
    check(lost.clock.reloads === 1, `the next press after a change that was ${how} loads the newer version`);
  }
}

// 14. The pages call it the new house, so nothing on them may pick it out of a listing or a county record.
// The removed names stay out of this file, because the repository is public: the checks look for the
// headings and phrases that carried them, and one word is compared by its hash.
{
  const WORD = "f57dbb83bc838bda3c0cf7d6091e9a3c16f824cef7ebef8faad554bf5ebc7ad4";
  const carries = text => [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])]
    .some(w => createHash("sha256").update(w).digest("hex") === WORD);
  const SOURCE = /brochure|\bcounty\b[^.|<]{0,60}\b(?:outline|sketch|measured)|\b(?:outline|sketch|measured)\b[^.|<]{0,60}\bcounty\b/i;
  const EXACT = /(?<!about )\b36 (?:by|x) 33\b|(?<!about )\b12 (?:by|x) 2\b(?! inch)/i;
  const files = ["", "floors", "basement", "bins", "dnd-room", "done"].map(n => ["house-plan", n, "index.html"])
    .concat(readdirSync(join(root, "docs")).filter(n => /^HOUSE-PLAN-.*\.md$/i.test(n)).map(n => ["docs", n]));
  for (const parts of files) {
    const text = readFileSync(join(root, ...parts), "utf8").replace(/\r\n/g, "\n"), at = parts.filter(Boolean).join("/");
    check(!/sale[ -]record|record of the sale/i.test(text), `${at}: no sale record`);
    check(!/\bListed at\b|\bSold new by\b/i.test(text), `${at}: no listing price and no first sale`);
    check(!carries(text), `${at}: the owner is named Nick`);
    // Nothing tells a reader how to get into the house, or when.
    for (const [what, words] of [
      ["how many keys are out", /how many keys|every key the|still opens the door/i],
      ["how the slider is held", /slider bar|bar the slider|\bbar in the|slider stays|\bbarred\b/i],
      ["when the house is empty", /(?:house )?(?:stands|sits) empty/i],
      ["a door that fails to close", /door between the garage and the house does not|garage entry (?:door )?did not|no latch at|not close at all|will not latch|garage door's latch/i],
      ["the day a door code changes", /(?:door|garage)(?: door)? code/i],
    ]) check(!words.test(text), `${at}: nothing says ${what}`);
    // The numbers on the family's private papers, and the people and folders behind them, stay private.
    check(!/report number|\bserial\b|\bproposal\s+(?:number\s+|no\.?\s*|#\s*)?\d/i.test(text), `${at}: no reference number off a private paper`);
    check(!/\brun by [A-Z][a-z]+ [A-Z][a-z]+ of\b/.test(text), `${at}: the radon test names its company and no person`);
    check(!/media folder/i.test(text), `${at}: no private folder is named`);
    check(!/signed contract|earnest money/i.test(text), `${at}: nothing dates the contract`);
    // Nothing says where the plans came from, sizes the whole house to the foot, or dates it past the early 2000s.
    check(!SOURCE.test(text), `${at}: nothing says what the plans were drawn from`);
    check(!EXACT.test(text), `${at}: the basement's outline is given as about`);
    check(!/\b200[1-9]\b/.test(text) && !/\b2[2-4][- ]years?\b/i.test(text), `${at}: no build year and no age that gives it`);
    // A yearly saving beside the tax bill lets a reader work out the price paid, so an appeal has no figure.
    const blocks = parts.at(-1).endsWith(".md") ? text.split("\n") : text.match(/<(tr|li|article)\b[\s\S]*?<\/\1>/g) || [];
    check(!blocks.some(b => /\bappeal/i.test(b) && /\$\s?\d/.test(b)), `${at}: an appeal carries no dollar figure`);
  }
  // The annex is public too. It gives no directions to what left the repository, and no day for the contract.
  const annex = readFileSync(join(root, "docs", "HANDLER_ANNEX.md"), "utf8").replace(/\s+/g, " ");
  check(!/\bdata\/house|scripts\/[\w-]*search|sale history moved/i.test(annex), "the annex names no deleted search file and no page that held the sale history");
  check(!/under contract on/i.test(annex), "the annex gives no contract day");
  // The drawings show on the same pages, so neither a drawing nor its page quotes a size off the county record.
  for (const dir of ["floors", "basement", "bins", "dnd-room"]) {
    for (const n of readdirSync(join(root, "house-plan", dir)).filter(n => /\.(svg|html)$/.test(n)))
      check(!/county record/i.test(readFileSync(join(root, "house-plan", dir, n), "utf8")), `${dir}/${n}: no size off the county record`);
    for (const n of readdirSync(join(root, "house-plan", dir)).filter(n => n.endsWith(".svg"))) {
      const text = readFileSync(join(root, "house-plan", dir, n), "utf8");
      check(!SOURCE.test(text) && !EXACT.test(text), `${dir}/${n}: no source and no exact outline`);
    }
  }
  // The scripts that draw and build the pages are public too.
  const scripts = readdirSync(join(root, "scripts")).filter(n => /^(?:draw|build)-(?:house|basement).*\.py$/.test(n));
  check(scripts.length === 4, "the house scripts are in scripts");
  for (const n of scripts) {
    const text = readFileSync(join(root, "scripts", n), "utf8").replace(/\s+/g, " ");
    check(!SOURCE.test(text) && !EXACT.test(text) && !/builder's (?:own|printed)/i.test(text), `scripts/${n}: no source and no exact outline`);
  }
  // The association row gives round dues and no name: no capital past the first letter of a sentence.
  const row = (/<td [^>]*data-label="Item">Association<\/td>\s*<td [^>]*data-label="Fact">([^<]*)<\/td>/.exec(page) || [])[1];
  check(!!row && !/[^.] +[A-Z]/.test(row) && /^About \$/.test(row), "the association row names no subdivision");
  // The rows a county record or a listing would match carry round figures, and the ownership row no price.
  const fact = item => (new RegExp(`data-label="Item">${item}</td>\\s*<td [^>]*data-label="Fact">([^<]*)</td>`).exec(page) || [])[1] || "";
  const round = text => (text.match(/\d+,\d+|\$\d[\d,]*/g) || []).every(n => /[05]0$/.test(n));
  check(/^Built in the early /.test(fact("The house")) && round(fact("The house")), "the house row gives no exact size and no plan name");
  check(!!fact("Ownership") && !fact("Ownership").includes("$"), "the ownership row gives no price");
  check(/^About \$/.test(fact("Taxes")) && round(fact("Taxes")) && !/\$\d{3},/.test(fact("Taxes")), "the tax row gives round figures and no county value");
}

// 15. A mark saved for a job built as When it fails changes nothing, because its card has no switch.
{
  const F = (cardTags.map(t => [/data-job="([^"]*)"/.exec(t)[1], (/data-mark="([^"]*)"/.exec(t) || [])[1]]).find(c => c[1] === "fail") || [])[0];
  check(!!F, "the built page has a job marked When it fails");
  const shown = p => [p.progress.textContent, p.tags[F].textContent, ...p.tiles.map(t => t.textContent)].join("|");
  const p = open();
  await p.asked[0].answer(plan());
  const built = shown(p);
  check(p.tiles.length > 1 && p.tags[F].textContent === "When it fails", "the tiles and the card's tag are drawn");
  for (const mark of ["need", "want"]) {
    const q = open();
    await q.asked[0].answer(plan({ [F]: { mark } }));
    check(shown(q) === built, `a saved ${mark} mark on it moves no count, total or tag`);
  }
  const priced = (/data-job="([^"]*)"/.exec(cardTags.find(t => / data-mark="need"/.test(t) && / data-fam="[1-9]/.test(t)) || "") || [])[1];
  const moved = open();
  await moved.asked[0].answer(plan({ [priced]: { mark: "want" } }));
  check(shown(moved) !== built, "a saved mark on a needed job still moves the tiles");
}

// 16. Every page on the disk is what the builder writes from its sources today.
{
  const r = spawnSync("python", [join(root, "scripts", "build-house-plan.py"), "--check"], { encoding: "utf8" });
  check(r.status === 0, "every page matches its source and its pictures; build with python scripts/build-house-plan.py\n"
    + ((r.stdout || "") + (r.stderr || "") + (r.error || "")).trim().split(/\r?\n/).filter(l => !/matches its source$/.test(l)).join("\n"));
}

// 17. The builder records the version of the markdown package the pages were built with, and a check
// that finds a stale page under another version says so. The builder is loaded with its page writer
// replaced, so every page reads as stale and nothing is written.
{
  const builder = readFileSync(join(root, "scripts", "build-house-plan.py"), "utf8");
  const recorded = (/^MARKDOWN_BUILT_WITH = "(\d+\.\d+(?:\.\d+)?)"$/m.exec(builder) || [])[1];
  check(!!recorded, "the builder records the markdown version as a constant");
  check(/^"""[\s\S]*?MARKDOWN_BUILT_WITH[\s\S]*?"""/.test(builder) && /pip install --user\s+markdown/.test(builder), "the builder's header says what the record is and how the package is installed");
  const load = [
    "import importlib.util, sys",
    "spec = importlib.util.spec_from_file_location('builder', sys.argv[1])",
    "b = importlib.util.module_from_spec(spec); spec.loader.exec_module(b)",
    "b.build = lambda page: 'never a built page'",
    "b.MARKDOWN_BUILT_WITH = b.markdown.__version__ if sys.argv[2] == 'same' else sys.argv[2]",
    "sys.argv = ['build-house-plan.py', '--check']",
    "sys.exit(b.main())",
  ].join("\n");
  const stale = other => spawnSync("python", ["-c", load, join(root, "scripts", "build-house-plan.py"), other], { encoding: "utf8" });
  const other = stale("0.0.1"), same = stale("same");
  check(other.status === 1 && /is stale/.test(other.stdout) && other.stdout.includes("last built with 0.0.1"),
    "a stale page under another markdown version names both versions\n" + (other.stdout + other.stderr).trim().split(/\r?\n/).slice(-3).join("\n"));
  check(same.status === 1 && /is stale/.test(same.stdout) && !/last built with/.test(same.stdout),
    "a stale page under the recorded version does not blame the package");
}

// 18. The one list holds every needed and wanted job once, and says when a price is not in the total.
const cells = new Map([...page.matchAll(/<tr data-job="([^"]*)"[^>]*>.*?<\/td><td>(.*?)<\/td><\/tr>/g)].map(m => [m[1], m[2]]));
{
  const rowIds = listTags.filter(t => t.includes("data-job=")).map(t => /data-job="([^"]*)"/.exec(t)[1]);
  const want = cardTags.filter(t => / data-mark="(?:need|want)"/.test(t)).map(t => /data-job="([^"]*)"/.exec(t)[1]);
  const missing = want.filter(id => rowIds.filter(r => r === id).length !== 1);
  check(!missing.length && rowIds.length === want.length, `every needed and wanted job has one row in the list: ${missing.join(", ")}`);
  const uncounted = cardTags.filter(t => / data-mark="(?:need|want)"/.test(t) && / data-fam=""/.test(t)).map(t => /data-job="([^"]*)"/.exec(t)[1]);
  check(uncounted.length > 1 && uncounted.every(id => /^(?:Free|No price listed|\$.*<small>not in the total<\/small>)$/.test(cells.get(id) || "")), "a list row whose price is not counted says so");
  check([...cells].every(([id, c]) => uncounted.includes(id) || !/not in the total|No price/.test(c)), "a counted price is not called uncounted");
  check(/\$[\d,]+ to \$[\d,]+ if needed<small>/.test(cells.get("job-furnace") || ""), "the furnace is in the list with its price");
}

// 19. Every switch names its job, and keeps naming it after the job moves.
{
  const labels = [...page.matchAll(/<button [^>]*class="switch"( aria-label="([^"]*)")?>(Move to [A-Za-z]+)</g)].map(m => [m[2] || "", m[3]]);
  check(labels.length > 1 && labels.every(([l, words]) => l.startsWith(words + ": ") && l.length > words.length + 2), "every switch names its job after its own words");
  check(new Set(labels.map(([l]) => l)).size === labels.length, "no two switches share a name");
  const p = open();
  await p.asked[0].answer(plan());
  const label = () => p.switches[A].attrs["aria-label"] || "", first = label();
  await p.flip(A);
  check(/^Move to Wanted: \S/.test(first) && label() === first.replace("Wanted", "Needed"), "a moved job's switch says where a press sends it now");
}

// 20. The stylesheet. A jump lands below the menu, which stays on one row at every width. A finished job
// keeps its text at full strength. The Done boxes are at least 24 pixels to press.
for (const name of ["", "floors", "basement", "bins", "dnd-room", "done"]) {
  const html = readFileSync(join(root, "house-plan", name, "index.html"), "utf8").replace(/\r\n/g, "\n"), at = `house-plan/${name}`;
  const style = html.slice(html.indexOf("<style>") + 7, html.indexOf("</style>"));
  check(/^html \{[^}]*scroll-padding-top: 4\.5rem;/m.test(style) && !/scroll-margin-top/.test(style), `${at}: a jump stops below the menu`);
  check(/^\.site-nav \{[^}]*flex-wrap: nowrap;[^}]*overflow-x: auto;/m.test(style) && /^\.site-nav > \* \{[^}]*flex-shrink: 0;[^}]*white-space: nowrap;/m.test(style), `${at}: the menu keeps to one row`);
  // The pop-out: its bar keeps Full size and Close side by side, apart, and the picture takes the rest. A
  // display rule on a closed dialog would show it.
  check(/^dialog\[open\] \{ display: flex; flex-direction: column; \}/m.test(style) && !/^dialog \{[^}]*display:/m.test(style), `${at}: only an open pop-out is laid out`);
  check(/^dialog \.bar > span:last-child \{ display: flex; flex: none; align-items: center; gap: 1rem; \}/m.test(style), `${at}: the pop-out's link and button do not shrink onto two lines`);
  check(/^dialog \.bar button \{ min-height: 44px;/m.test(style), `${at}: the pop-out's Close is 44 pixels tall`);
  check(/^dialog \.pic \{ flex: 1 1 auto; min-height: 0; overflow: auto;/m.test(style), `${at}: the picture scrolls in the room the bar leaves`);
  check(/<span class="title"><\/span><span><a class="full"[^>]*>Full size<\/a> <button class="close"/.test(html), `${at}: the link and the button are the bar's last part`);
  if (name) continue;
  check(/^#newer-build \{ position: sticky; right: 0; \}/m.test(style), "the newer version button stays in sight at the end of a menu wider than the window");
  check(!/^\.job\.done [^{]*\{[^}]*opacity/m.test(style), "a finished job's text is not faded");
  for (const cls of ["done-label", "list-done"])
    check(new RegExp(`^\\.${cls} \\{[^}]*min-width: 24px; min-height: 24px;`, "m").test(style), `.${cls} is at least 24 pixels each way`);
  check(Number((/^\.price small \{[^}]*font-size: ([\d.]+)rem/m.exec(style) || [])[1]) >= 0.7, "the word over a price is no smaller than a tag");
}

// 21. The house pages agree on the shelves and the permits: one store, straps into studs, and the city's fee rule.
{
  const text = n => readFileSync(join(root, "house-plan", n, "index.html"), "utf8");
  const card = id => page.slice(page.indexOf(`<article class="job want" id="job-${id}"`)).split("</article>")[0];
  const shelves = card("bin-shelving");
  check(shelves.length > 100 && /Lowe(?:'|&#x27;)s on December 2/.test(shelves) && !shelves.includes("Home Depot"), "the shelves card buys its wood at the store the shelves page names");
  for (const n of ["bins", "dnd-room"]) check(!/concrete screw anchors|masonry bit/.test(text(n)), `${n}: the shelf straps need no concrete anchors`);
  const total = (/All three shelves, the wood from Lowe.s<\/td>.*?(\$[\d.]+)<\/td>/s.exec(text("bins")) || [])[1];
  check(!!total && text("bins").includes(`All three come to ${total} `) && text("dnd-room").includes(`${total} for the shelves`), "the shelves page and the D&D room page give the shelves one total");
  const money = s => Number(s.replace(/[$,]/g, "")), bins = text("bins");
  const hardware = [...bins.slice(bins.indexOf("Hardware, from the")).split("</table>")[0].matchAll(/<tr>.*?<\/tr>/gs)].map(m => (m[0].match(/\$[\d.]+(?=<\/td>\s*<\/tr>)/) || [])[0]).filter(Boolean).map(money);
  const wood = money((/The wood at one store<\/td>.*?\$[\d.]+.*?(\$[\d.]+)/s.exec(bins) || [, "0"])[1]);
  const sum = hardware.slice(0, -2).reduce((a, b) => a + b, 0);
  check(hardware.length === 5 && Math.abs(sum - hardware.at(-2)) < 0.005 && Math.abs(sum + wood - hardware.at(-1)) < 0.005, "the hardware and the wood add up to the shelves' total");
  const permits = [...page.matchAll(/the permit (\$[^,.;<]*)|data-name="[^"]*[Pp]ermit[^"]*" data-fam="(\d+,\d+)"/g)].map(m => m[1] || m[2]);
  check(permits.length === 3 && permits.every(v => v === "$85" || v === "85,85"), `every permit on the plan is $85: ${permits.join(" | ")}`);
}

// 22. A save or a read with no answer is let go after twenty seconds. The save says it may not have landed,
// the next tap goes out, and the shared state is read again.
{
  for (const how of ["no answer", "a body that never ends"]) {
    const p = open();
    await p.asked[0].answer(plan());
    await p.tick(A, true);
    await p.tick(B, true);
    if (how !== "no answer") await p.asked[1].stall();
    await p.wait(15);
    check(p.asked.length === 2 && p.boxes[A].checked && p.note.hidden, `${how}: a slow save has longer than fifteen seconds`);
    await p.wait(6);
    check(p.note.textContent === LATE(A) && !p.note.hidden, `${how}: a save cut off says it may not have saved`);
    check(!p.boxes[A].checked && p.boxes[B].checked, `${how}: the cut off tap comes off and the next one stays`);
    check(p.asked.length === 3 && p.asked[2].post && p.asked[2].body.job === B, `${how}: the next tap is sent`);
    await p.asked[2]?.answer(plan({ [B]: { done: true } }));
    check(p.asked.length === 4 && !p.asked[3].post, `${how}: the shared state is read once nothing waits`);
    await p.asked[3]?.answer(plan({ [A]: { done: true }, [B]: { done: true } }));
    check(p.boxes[A].checked && p.boxes[B].checked, `${how}: a save that landed after all is drawn`);
    check(p.note.hidden, `${how}: a read that shows it landed clears the message`);
    check(p.timers.size === 0, `${how}: no limit is left running`);
  }
  const q = open();
  await q.wait(21);
  check(q.note.textContent === FIRST && !q.note.hidden && q.controls.hidden, "a read with no answer shows the note");
  await q.online();
  await q.asked[1]?.answer(plan());
  check(q.note.hidden && !q.controls.hidden, "the read after it clears the note");
}

// 23. A drawing's description says grid only where one is drawn, and a tap on an open drawing enlarges it
// whether the box is narrower or wider than the drawing.
{
  const html = n => readFileSync(join(root, "house-plan", n, "index.html"), "utf8").replace(/\r\n/g, "\n");
  const alts = n => [...html(n).matchAll(/<figure class="layout".*?<img [^>]*alt="([^"]*)"/gs)].map(m => m[1]);
  for (const n of ["floors", "basement"]) check(alts(n).length > 0 && alts(n).every(a => / grid$/.test(a)), `${n}: every drawing is described with its grid`);
  for (const n of ["bins", "dnd-room"]) check(alts(n).length > 0 && alts(n).every(a => !/grid/i.test(a) && /, with its measurements$/.test(a)), `${n}: no drawing is described with a grid`);

  for (const n of ["", "floors", "basement", "bins", "dnd-room", "done"]) {
    const text = html(n), at = text.indexOf("(() => {\n  const dlg = ");
    const img = Object.assign(element(), { style: {}, naturalWidth: 716 }), pic = Object.assign(element(), { clientWidth: 345 });
    const shot = Object.assign(element(), { href: "x.svg", dataset: { title: "The basement" } }), blank = element();
    const press = () => shot.press({ preventDefault() {} });
    shot.addEventListener = (type, fn) => { shot.press = fn; };
    const dlg = Object.assign(element(), {
      showModal() {}, close() {},
      querySelector: sel => ({ img, ".pic": pic })[sel] || blank,
    });
    vm.runInNewContext(at < 0 ? "" : text.slice(at, text.indexOf("\n})();", at) + 6), {
      document: { getElementById: () => dlg, querySelectorAll: () => [shot] },
    });
    press();
    check(!img.style.width, `house-plan/${n}: a drawing opens at the box's width`);
    img.fire("click");
    check(img.style.width === "1432px", `house-plan/${n}: a tap on a phone shows twice the drawing's own size`);
    img.fire("click");
    check(!img.style.width, `house-plan/${n}: a second tap goes back`);
    pic.clientWidth = 1800;
    img.fire("click");
    check(img.style.width === "3600px", `house-plan/${n}: a tap in a wide window enlarges the drawing`);
    press();
    check(!img.style.width, `house-plan/${n}: the next drawing opens unzoomed`);
  }
}

// 24. The pages state today's plans and only what a reader can open.
{
  const text = n => readFileSync(join(root, "house-plan", n, "index.html"), "utf8");
  const done = text("done");
  for (const [what, words] of [
    ["the old paint order", /upstairs then the main floor/i],
    ["the pit in the studio", /back corner of the planned studio|where the studio(?:'|&#x27;)s minis closet goes/i],
    ["a rug in the D&D room", /a rug under the D&amp;D table/i],
    ["alarms on move-in day", /alarms (?:go in )?on move-in day/i],
    ["a promise that every figure has three pages", /Every figure (?:is an installed price|comes from at least)/],
    ["a list the page does not have", /facts below|before-closing list/i],
    ["a photo or video number", /\b160\d\d\b|\bP\d\d\b|\b(?:photos?|videos?) [A-Z]?\d/],
  ]) check(!words.test(done), `the closed page does not hold ${what}`);
  for (const n of ["", "floors", "basement", "bins", "dnd-room", "done"]) {
    const heads = [...text(n).matchAll(/<h[1-3][^>]*>(.*?)<\/h[1-3]>/gs)].map(m => m[1].replace(/<[^>]+>/g, ""));
    check(heads.length > 0 && heads.every(h => !/this week(?!, [A-Z][a-z]+ \d)/i.test(h)), `house-plan/${n}: a heading that says this week gives its dates`);
  }
  const floors = text("floors"), drawn = readFileSync(join(root, "house-plan", "floors", "main.svg"), "utf8");
  check(/About 510 square feet/.test(floors) && /about 510 sq ft/.test(drawn), "the garage has the size it is drawn at, on the page and the drawing");
  check(/<li>The loft\. /.test(floors.slice(floors.indexOf("Where the drawing may not match"))), "the floors page says the loft departs from an earlier drawing");
  check(!/changes one thing from the drawing/.test(text("basement")), "the basement page does not call a wall already drawn a change");
}

// 25. A tap is drawn before it is stored, so a line counts the changes on their way and closing the page
// asks first. Both stop once every change has its answer.
{
  const p = open();
  await p.asked[0].answer(plan());
  check(p.saving.hidden && !p.leave(), "with nothing waiting no saving line shows and the page closes freely");
  await p.tick(A, true);
  check(p.saving.textContent === "Saving 1 change. Keep this page open." && !p.saving.hidden, "a waiting change shows the saving line");
  check(p.leave(), "closing the page while a change waits asks first");
  await p.tick(B, true);
  check(p.saving.textContent === "Saving 2 changes. Keep this page open.", "the saving line counts two");
  await p.asked[1].answer(plan({ [A]: { done: true } }));
  check(p.saving.textContent === "Saving 1 change. Keep this page open." && !p.saving.hidden, "an answer takes its change off the count");
  await p.asked[2].answer(FULL, 429);
  check(p.saving.hidden && !p.saving.textContent && !p.leave(), "a refusal ends the saving line");
  await p.tick(B, true);
  check(!p.saving.hidden, "the next tap shows it again");
  await p.wait(21);
  check(p.saving.hidden && !p.leave(), "a save cut off ends the saving line");
  for (const id of ["plan-saving", "plan-note"]) check(new RegExp(`<p [^>]*id="${id}" role="status" hidden></p>`).test(page), `${id} is built hidden`);
}

// 26. A save whose answer was lost may have landed, so the page says that and reads the plan again. Only a
// refusal in words says Not saved.
for (const [how, lose] of [
  ["a body that breaks", r => r.tear()],
  ["a dropped line", r => r.fail()],
  ["an answer that is not the plan", r => r.answer({ ok: true })],
  ["a refusal with no words", r => r.answer({}, 502)],
]) {
  const p = open();
  await p.asked[0].answer(plan());
  await p.tick(A, true);
  await lose(p.asked[1]);
  check(p.note.textContent === LATE(A) && !p.note.hidden, `${how}: the message says the change may not have saved`);
  check(p.asked.length === 3 && !p.asked[2].post, `${how}: the plan is read again`);
  await p.asked[2]?.answer(plan({ [A]: { done: true } }));
  check(p.boxes[A].checked && p.note.hidden, `${how}: a change that landed is drawn and its message goes`);
}
{
  const p = open();
  await p.asked[0].answer(plan());
  await p.tick(A, true);
  await p.asked[1].answer(FULL, 429);
  check(p.note.textContent === REFUSED(A) && p.asked.length === 2, "a refusal in words says Not saved and reads nothing");
}

// 27. A failed read is tried again while the page is in view, waiting longer each time, on one timer.
{
  const p = open();
  await p.asked[0].answer({}, 503);
  check(p.controls.hidden && p.timers.size === 1, "a failed first read sets one timer");
  let reads = 1;
  for (const seconds of [30, 60, 120, 240, 300, 300]) {
    await p.wait(seconds - 1);
    check(p.asked.length === reads, `no read starts before ${seconds} seconds`);
    await p.wait(1);
    check(p.asked.length === ++reads, `a read starts after ${seconds} seconds`);
    await p.asked.at(-1).answer({}, 503);
    check(p.timers.size === 1, "one timer stands after another failure");
  }
  await p.hide();
  check(p.timers.size === 0, "a page out of sight drops the timer");
  await p.show();
  await p.asked.at(-1).answer({}, 503);
  await p.online();
  check(p.timers.size === 1, "a read started another way leaves only its own limit");
  await p.asked.at(-1).answer(plan({ [A]: { done: true } }));
  check(!p.controls.hidden && p.boxes[A].checked && p.note.hidden && p.timers.size === 0, "a good read shows the controls, clears the note and leaves no timer");
  await p.show();
  await p.asked.at(-1).answer({}, 503);
  check(p.note.textContent === LOAD, "once the controls are shown a failed read does not call them missing");
  const before = p.asked.length;
  await p.wait(30);
  check(p.asked.length === before + 1, "a good read starts the waits again at thirty seconds");
  await p.asked.at(-1).fail();
  // A change on its way holds the read back, and its refusal must not end the tries.
  await p.wait(45);
  await p.tick(A, false);
  await p.wait(15);
  check(p.asked.length === before + 2 && p.asked.at(-1).post, "no try starts while a change waits");
  await p.asked.at(-1).answer(FULL, 429);
  await p.wait(120);
  check(p.asked.length === before + 3 && !p.asked.at(-1).post, "the tries go on after it is refused");
}
{
  const p = open();
  await p.hide();
  await p.asked[0].fail();
  check(p.timers.size === 0, "a read that fails out of sight sets no timer");
}

// 28. A change the page was still waiting on when the phone dropped it goes out the next time the page opens,
// under its first time and name, and the phone forgets it once it is answered. It also says when it left, so
// the Worker can tell how long it waited.
const resent = (r, body, sent) => r.post && JSON.stringify(r.body) === JSON.stringify({ ...body, sent });
{
  const KEPT = "house-plan-unsent", store = new Map(), kept = () => JSON.parse(store.get(KEPT) || "[]");
  const first = open({ store });
  await first.asked[0].answer(plan());
  await first.tick(A, true);
  await first.flip(B);
  check(kept().length === 2 && first.asked.length === 2, "two changes wait on the phone while one is on its way");
  const body = first.asked[1].body;
  const p = open({ store, storedName: "Princess", at: 1e12 + 3600000 });
  await settle();
  check(p.asked.length === 1 && resent(p.asked[0], body, 1e12 + 3600000), "a dropped change is sent again as it was first sent, with the time it left");
  check(p.boxes[A].checked && p.saving.textContent === "Saving 2 changes. Keep this page open.", "a dropped change is drawn and counted while it waits");
  check(p.controls.hidden, "the controls wait for the shared plan");
  p.clock.now += 9000;
  await p.asked[0].answer(plan({ [A]: { done: true } }));
  check(p.asked[1]?.body?.sent === 1e12 + 3609000 && p.asked[1].body.set === 1e12 && kept().every(e => !("sent" in e)), "a change that waits its turn takes the time it leaves, and the phone keeps the tap's own time");
  check(p.asked.length === 2 && p.asked[1].body?.job === B && p.asked[1].body.field === "mark" && p.asked[1].body.value === "want" && kept().length === 1, "the next one follows and the answered one is forgotten");
  await p.asked[1]?.answer(plan({ [A]: { done: true }, [B]: { mark: "want" } }));
  check(kept().length === 0 && p.saving.hidden, "the phone keeps nothing once every change is answered");
  check(p.asked.length === 3 && !p.asked[2].post, "the plan is read once the kept changes are in");
  await p.asked[2]?.answer(plan({ [A]: { done: true }, [B]: { mark: "want" } }));
  check(!p.controls.hidden && p.boxes[A].checked, "the controls show after that read");
}
// A refusal is an answer, so that change is not sent again.
{
  const store = new Map(), p = open({ store });
  await p.asked[0].answer(plan());
  await p.tick(A, true);
  await p.asked[1].answer(FULL, 429);
  const next = open({ store });
  await settle();
  check(next.asked.length === 1 && !next.asked[0].post, "a refused change is not sent again by the next page");
}
// A phone that sleeps, or leaves the page, cuts the request off. That is no answer, so the change goes out again.
{
  const KEPT = "house-plan-unsent", store = new Map(), kept = () => JSON.parse(store.get(KEPT) || "[]");
  const p = open({ store });
  await p.asked[0].answer(plan());
  await p.tick(A, true);
  await p.asked[1].fail();
  check(kept().length === 1, "a change whose request was cut off stays on the phone");
  const next = open({ store });
  await settle();
  check(next.asked.length === 1 && resent(next.asked[0], p.asked[1].body, 1e12), "the next page sends it again as it was first sent");
  // The change had landed after all: the read that shows it clears the copy.
  await p.asked[2].answer(plan({ [A]: { done: true } }));
  check(kept().length === 0, "a read that shows the change saved drops the copy");
}
// Only the newest tap on a control is kept, so an older one cannot go out after it.
{
  const store = new Map(), p = open({ store });
  await p.asked[0].answer(plan());
  await p.tick(A, true);
  await p.asked[1].fail();
  await p.asked[2].answer(plan());
  p.clock.now += 1000;
  await p.tick(A, true);
  await p.tick(A, false);
  const kept = JSON.parse(store.get("house-plan-unsent"));
  check(kept.length === 1 && kept[0].value === false, "a later tap on the same control replaces the kept one");
}
// What the phone holds is checked before it is sent: the job, the value, the name, and the age.
{
  const now = 1e12, good = { job: A, field: "done", value: true, name: "Jane", set: now - 1000 };
  const fixed = cardTags.map(t => [/data-job="([^"]*)"/.exec(t)[1], (/data-mark="([^"]*)"/.exec(t) || [])[1]]).find(([, m]) => m === "fail")?.[0];
  const bad = [null, 7, { ...good, job: "gone" }, { ...good, set: now - 86400000 }, { ...good, set: undefined }, { ...good, value: "yes" },
    { ...good, field: "mark", value: "fail" }, { ...good, field: "cost" }, { ...good, name: "" }, ...(fixed ? [{ ...good, job: fixed, field: "mark", value: "need" }] : [])];
  const store = new Map([["house-plan-unsent", JSON.stringify([...bad, good])]]);
  const p = open({ store });
  await settle();
  check(p.asked.length === 1 && p.asked[0].post && p.asked[0].body.job === A, "only the change that still fits is sent");
  check(JSON.parse(store.get("house-plan-unsent")).length === 1, "the changes that no longer fit are forgotten");
  for (const junk of ["{", "7", '{"a":1}']) {
    const q = open({ store: new Map([["house-plan-unsent", junk]]) });
    await settle();
    check(q.asked.length === 1 && !q.asked[0].post, `the page opens over ${junk}`);
  }
}

// 29. The strip at the foot. Close takes a change's message away, the next failure shows again, and the failed
// read's message stays. While the strip shows, the page ends that much lower.
{
  const ROOM = "calc(120px + 5rem)";
  const p = open();
  check(p.noteClose.hidden && !p.wrap.style.paddingBottom, "with no message there is no Close and no extra room");
  await p.asked[0].fail();
  check(p.noteClose.hidden && p.wrap.style.paddingBottom === ROOM, "the failed read's message makes room and has no Close");
  await p.online();
  await p.asked[1].answer(plan());
  check(!p.wrap.style.paddingBottom, "the room goes with the message");
  await p.tick(A, true);
  check(p.wrap.style.paddingBottom === ROOM, "the saving line makes room too");
  p.foot.offsetHeight = 60;
  await p.asked[2].answer(FULL, 429);
  check(!p.noteClose.hidden && p.wrap.style.paddingBottom === "calc(60px + 5rem)", "a failed change shows Close and the room fits the strip");
  await p.close();
  check(p.note.hidden && !p.note.textContent && p.noteClose.hidden && !p.wrap.style.paddingBottom, "Close takes the message, itself, and the room away");
  await p.tick(A, true);
  await p.asked[3].answer(FULL, 429);
  check(p.note.textContent === REFUSED(A) && !p.note.hidden && !p.noteClose.hidden, "a later failure shows again");
  await p.online();
  await p.asked[4].fail();
  check(p.note.textContent === REFUSED(A), "a change's message stands over the failed read's");
  await p.close();
  check(p.note.textContent === LOAD && !p.note.hidden && p.noteClose.hidden, "the failed read's message survives Close");
  check(/<p [^>]*id="plan-note"[^>]*><\/p><button type="button" class="switch" id="plan-note-close" hidden>Close<\/button><\/div>/.test(page), "Close is built hidden, outside the message");
}
// Close lets the change go: the next page does not send it. Left standing, the message keeps its promise and
// the next page does.
for (const closes of [true, false]) {
  const store = new Map(), p = open({ store });
  await p.asked[0].answer(plan());
  await p.tick(A, true);
  await p.asked[1].fail();
  await p.asked[2].answer(plan());
  check(p.note.textContent === LATE(A) && !p.boxes[A].checked, "a read without the change leaves its message standing");
  if (closes) await p.close();
  const next = open({ store });
  await settle();
  check(next.asked.length === 1 && next.asked[0].post === !closes, closes ? "a change whose message was closed is not sent again" : "a change whose message was left standing is sent again");
}
// Close drops only the changes it showed, so one still on its way stays on the phone.
{
  const store = new Map(), p = open({ store });
  await p.asked[0].answer(plan());
  await p.tick(A, true);
  await p.tick(B, true);
  await p.asked[1].fail();
  await p.close();
  check(JSON.parse(store.get("house-plan-unsent")).map(e => e.job).join() === B, "Close keeps the copy of a change still on its way");
}
// Before the first good read there is nothing to tap, so the message that says why comes first.
{
  const store = new Map([["house-plan-unsent", JSON.stringify([{ job: A, field: "done", value: true, name: "Jane", set: 1e12 - 1000 }])]]);
  const p = open({ store });
  await settle();
  await p.asked[0].fail();
  await p.asked[1]?.fail();
  check(p.controls.hidden && p.note.textContent === FIRST + "\n" + LATE(A) && !p.noteClose.hidden, "with no good read yet the failed read's message comes before a change's");
  await p.close();
  check(p.note.textContent === FIRST && !p.note.hidden && p.noteClose.hidden, "Close then leaves the failed read's message alone");
}
// The strip is clear beside its button, so a tap there goes to the page below, and what it holds takes its own.
check(/\n\.plan-foot \{[^}]*pointer-events: none;[^}]*\}/.test(page), "the strip itself takes no taps");
check(/\n\.plan-foot > \* \{ pointer-events: auto; \}/.test(page), "the messages and the button in the strip take theirs");

// 30. The first good read shows every control at once. What the reader was looking at stays where it was, and
// a later read moves nothing.
{
  const at = (top, height, grows = 0) => ({ getBoundingClientRect() {
    const t = top + (view.controls.hidden ? 0 : grows) + (view.box?.checked ? 30 : 0);
    return { top: t, bottom: t + height };
  } });
  const view = { scrollY: 9000, scrolls: [], menu: { getBoundingClientRect: () => ({ top: 0, bottom: 50 }) } };
  view.things = [at(-900, 300, 180), at(-100, 140, 1100), at(40, 300, 1200), at(360, 300, 1241)];
  const p = open({ view });
  view.box = p.boxes[A];
  await p.asked[0].fail();
  check(!view.scrolls.length, "a failed read scrolls nothing");
  await p.online();
  await p.asked[1].answer(plan());
  check(view.scrolls.join() === "1200", "the page scrolls once, by what the first thing below the menu moved");
  await p.online();
  await p.asked[2].answer(plan({ [A]: { done: true } }));
  check(view.scrolls.length === 1, "a later read scrolls nothing");
  for (const [what, change] of [["a page at its top", { scrollY: 0 }], ["a browser that held the place", { things: [at(40, 300)] }]]) {
    Object.assign(view, { scrollY: 9000, scrolls: [], box: null }, change);
    const q = open({ view });
    await q.asked[0].answer(plan());
    check(!q.controls.hidden && !view.scrolls.length, `${what} is not scrolled`);
  }
}

// 31. The second tap of a double tap on a switch is not a second move.
{
  const p = open();
  await p.asked[0].answer(plan());
  await p.flip(A);
  await p.flip(A);
  p.clock.now += 400;
  await p.flip(A);
  await p.asked[1].answer(plan({ [A]: { mark: "want" } }));
  check(p.asked.length === 2 && p.switches[A].textContent === "Move to Needed", "a double tap moves the job once");
  p.clock.now += 200;
  await p.flip(A);
  check(p.asked.length === 3 && p.asked[2].body.value === "need", "a tap after that moves it back");
  await p.flip(B);
  await p.asked[2].answer(plan({ [A]: { mark: "need" } }));
  check(p.asked.length === 4 && p.asked[3].body.job === B, "another job's switch does not wait");
}

// 32. Every drawing on a page states its own width and height there, so its room is kept before it arrives.
for (const name of ["floors", "basement", "bins", "dnd-room"]) {
  const html = readFileSync(join(root, "house-plan", name, "index.html"), "utf8");
  const shown = [...html.matchAll(/<figure class="layout".*?<img ([^>]*)>/gs)].map(m => m[1]);
  check(shown.length > 0, `${name}: the page shows a drawing`);
  const size = (text, side) => (new RegExp(`(?:^|\\s)${side}="(\\d+)"`).exec(text) || [])[1];
  for (const img of shown) {
    const src = (/src="([^"?]*)/.exec(img) || [])[1];
    const svg = (/<svg\b[^>]*>/.exec(readFileSync(join(root, "house-plan", name, src), "utf8")) || [""])[0];
    check(["width", "height"].every(s => size(img, s) && size(img, s) === size(svg, s)), `${name}: ${src} keeps its own shape on the page`);
  }
}

if (failed) { console.log(`house-plan self-test: ${failed} of ${ran} checks failed`); process.exit(1); }
console.log(`house-plan self-test: all ${ran} checks passed`);
