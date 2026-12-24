// Self-test: the house plan shows what the shared state holds, and says so when it cannot.
//
//   node scripts/house-plan.selftest.mjs
//
// Three faults the page had. Two taps that both failed left the job showing Done, because the
// second one went back to the first unsaved tap. The page read the shared state once, so a failed
// read hid every control in silence and a page left open never caught up. An answer saying that
// somebody else's later change was kept put the box back with no message.
//
// The script is cut out of the built page and run against a small fake document, with its job
// cards read from the page, so the test runs the code that ships.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const page = readFileSync(join(root, "house-plan", "index.html"), "utf8").replace(/\r\n/g, "\n");
const from = page.indexOf("(() => {\n  const cards = ");
const script = from < 0 ? "" : page.slice(from, page.indexOf("</script>", from));

let failed = 0, ran = 0;
const check = (ok, what) => { ran++; if (!ok) { failed++; console.log("  FAIL  " + what); } };
const LOAD = "The saved changes did not load, so finished jobs may show as open.";
const STALE = "Somebody changed that job more recently. Check it and tap again.";
const settle = () => new Promise(r => setTimeout(r, 5));

const element = () => {
  const on = {}, classes = new Set();
  return {
    dataset: {}, hidden: true, textContent: "", checked: false,
    classList: {
      add: c => classes.add(c), remove: (...cs) => cs.forEach(c => classes.delete(c)),
      toggle: (c, want) => (want ? classes.add(c) : classes.delete(c)),
    },
    addEventListener: (type, fn) => { (on[type] ||= []).push(fn); },
    fire: type => (on[type] || []).forEach(fn => fn({})),
  };
};

const cardTags = [...page.matchAll(/<article [^>]*data-job="[^>]*>/g)].map(m => m[0]);

// Opens the page. Every request waits in `asked` until the test answers it.
const open = (storedName = "Jane") => {
  const asked = [], cards = [], boxes = {}, switches = {};
  for (const tag of cardTags) {
    const card = element();
    for (const [, k, v] of tag.matchAll(/data-([a-z]+)="([^"]*)"/g)) card.dataset[k] = v;
    const parts = { "input.done-box": element(), "button.switch": element(), ".tag.mark": element() };
    card.querySelector = sel => parts[sel] || null;
    boxes[card.dataset.job] = parts["input.done-box"];
    switches[card.dataset.job] = parts["button.switch"];
    cards.push(card);
  }
  const note = element(), progress = element(), controls = element(), doc = element(), win = element();
  const document = Object.assign(doc, {
    visibilityState: "visible",
    getElementById: id => ({ "plan-note": note, "plan-progress": progress })[id] || null,
    querySelectorAll: sel => (sel.startsWith("article.job") ? cards : sel.startsWith(".controls") ? [controls] : []),
    createElement: element,
  });
  const window = Object.assign(win, { prompt: () => "Jane" });
  vm.runInNewContext(script, {
    document, window, console,
    localStorage: { getItem: () => storedName, setItem() {} },
    fetch: (url, opts = {}) => new Promise((resolve, reject) => asked.push({
      post: opts.method === "POST", body: opts.body ? JSON.parse(opts.body) : null,
      answer: async (j, status = 200) => { resolve({ ok: status < 400, status, json: async () => j }); await settle(); },
      fail: async () => { reject(new Error("Failed to fetch")); await settle(); },
    })),
  });
  return {
    asked, boxes, switches, note, progress, controls,
    tick: async (id, want) => { boxes[id].checked = want; boxes[id].fire("change"); await settle(); },
    flip: async id => { switches[id].fire("click"); await settle(); },
    show: async () => { document.visibilityState = "visible"; document.fire("visibilitychange"); await settle(); },
    hide: async () => { document.visibilityState = "hidden"; document.fire("visibilitychange"); await settle(); },
    online: async () => { window.fire("online"); await settle(); },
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
  await p.asked[1].fail();
  check(!p.boxes[A].checked, "the failed tick comes off while the second change waits");
  check(p.switches[A].textContent === "Move to Needed", "the change still waiting stays on the page");
  await p.asked[2].fail();
  check(!p.boxes[A].checked, "two failed changes leave the box unticked");
  check(p.switches[A].textContent === "Move to Wanted", "two failed changes leave the job in Needed");
  check(p.progress.textContent.startsWith("0 of "), "two failed changes count no job done");
  check(p.note.textContent.startsWith("Not saved: ") && !p.note.hidden, "a failed change says so");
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
  await p.asked[1].fail();
  await p.asked[2].answer(plan({ [B]: { done: true } }));
  check(p.note.textContent.startsWith("Not saved: ") && !p.note.hidden, "another job's save leaves the failure showing");
  await p.tick(A, true);
  await p.asked[3].answer(plan({ [A]: { done: true }, [B]: { done: true } }));
  check(p.note.hidden, "saving the failed job clears its message");
}
{
  const p = open();
  await p.asked[0].answer(plan());
  await p.tick(A, true);
  await p.asked[1].fail();
  await p.tick(B, true);
  check(p.note.hidden, "a new tap with nothing waiting clears the old message");
  await p.asked[2].answer(plan({ [B]: { done: true } }));
  check(p.note.hidden, "an old message does not come back after another job saves");
}

// 2. The shared state is read again, and a failed read is said out loud.
{
  const p = open();
  await p.asked[0].fail();
  check(p.controls.hidden, "with no shared state the controls stay hidden");
  check(p.note.textContent === LOAD && !p.note.hidden, "a failed first read shows the note");
  await p.online();
  check(p.asked.length === 2, "coming online reads again");
  if (p.asked[1]) await p.asked[1].answer(plan({ [A]: { done: true } }));
  check(!p.controls.hidden && p.boxes[A].checked, "a later read reveals the controls and the finished job");
  check(p.note.hidden, "a later read clears the note");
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
  await p.asked[1].fail();
  await p.online();
  if (p.asked[2]) await p.asked[2].answer(plan());
  check(p.note.textContent.startsWith("Not saved: ") && !p.note.hidden, "a good read leaves a failed save's message showing");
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
  check(p.note.textContent === STALE && !p.note.hidden, "a change that lost to a later one says so");
  await p.tick(A, false);
  await p.asked[2].answer(plan({ [A]: { done: false } }));
  check(p.note.hidden && !p.boxes[A].checked, "a tap that saves clears that message");
  await p.tick(A, true);
  await p.asked[3].answer(plan({ [A]: { done: true } }, { stale: true }));
  check(p.note.hidden, "a stale answer holding the same value needs no message");
}

if (failed) { console.log(`house-plan self-test: ${failed} of ${ran} checks failed`); process.exit(1); }
console.log(`house-plan self-test: all ${ran} checks passed`);
