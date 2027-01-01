// Self-test for check-queue-privacy.ps1: which answers of the live queue address let a release go on.
//
//   node scripts/check-queue-privacy.selftest.mjs
//
// The script is pointed at a stand-in on this machine, so nothing here uses the network.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "check-queue-privacy.ps1");

let failed = 0;
const ok = (cond, what, said) => {
  console.log((cond ? "  ok    " : "  FAIL  ") + what + (cond ? "" : "\n" + said));
  if (!cond) failed++;
};

let status = 200, body = "";
const server = createServer((_, res) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(body);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/queue.json`;

const run = () => new Promise((done) => {
  const p = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-Url", url]);
  let said = "";
  p.stdout.on("data", (d) => { said += d; });
  p.stderr.on("data", (d) => { said += d; });
  p.on("error", (e) => done({ code: -1, said: String(e) }));
  p.on("close", (code) => done({ code, said }));
});
const passes = async (what, answer) => {
  [status, body] = [200, answer];
  const r = await run();
  ok(r.code === 0 && /QUEUE PRIVACY: PASS/.test(r.said), `passes: ${what}`, r.said);
};
// why: what the script must print, so a script that broke for another reason is not taken for a refusal.
const fails = async (what, answer, why, code = 200) => {
  [status, body] = [code, answer];
  const r = await run();
  ok(r.code === 1 && why.test(r.said), `fails: ${what}`, r.said);
};

const notAlone = /did not answer the private mark alone/;
await passes("the private mark", '{"private":true}');
await passes("the mark with spaces in it", '{ "private": true }\n');
await passes("the mark and note the store has held since 2026-08-19", '{"private":true,"note":"queue data moved off public surfaces 2026-08-19"}');
await fails("the mark beside counts", '{"private":true,"counts":{"Apothecary":4}}', notAlone);
await fails("the mark beside another note", '{"private":true,"note":"Feed Princess Donut"}', notAlone);
await fails("a list of rows", '{"items":[{"title":"Feed Princess Donut"}]}', notAlone);
await fails("the mark turned off", '{"private":false}', notAlone);
await fails("an empty body", "", /empty body/);
await fails("an error answer", '{"private":true}', /did not answer:/, 500);
server.close();

console.log(failed === 0 ? "\nselftest passed" : `\nselftest FAILED (${failed})`);
process.exit(failed === 0 ? 0 : 1);
