// setup.selftest.mjs: an access phrase that setup.ps1 makes is out of a guesser's reach.
// Run: node workers/gated-docs/setup.selftest.mjs
//
// setup.ps1 itself never runs here, because running it changes the live phrases. The word list, the
// alphabet, and New-Phrase are lifted out of it and called alone, so nothing here opens the phrases
// file or reaches the network.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FLOOR = 60;    // bits, the least a phrase may hold
const DRAWS = 400;   // enough that every word and every character turns up

let failed = 0;
const ok = (cond, what, detail) => {
  if (cond) { console.log("  ok    " + what); return; }
  failed++;
  console.log("  FAIL  " + what + (detail ? "\n        " + detail : ""));
};

const script = readFileSync(new URL("./setup.ps1", import.meta.url), "utf8");
const piece = (script.match(/^\$words = @\([\s\S]*?^function New-Phrase \{[\s\S]*?^\}/m) || [""])[0];
// A piece that names a file, a secret, or another program is never run.
const safe = piece !== "" && !/secret|content|file|invoke|wrangler|npx|cmd/i.test(piece);
ok(safe, "the word list and New-Phrase lift out of setup.ps1 and touch no file");

let made = { words: [], phrases: [] };
if (safe) {
  const dir = mkdtempSync(join(tmpdir(), "gated-docs-setup-"));
  try {
    const driver = join(dir, "phrases.ps1");
    writeFileSync(driver, `$ErrorActionPreference = "Stop"
${piece}
@{ words = @($words); phrases = @(1..${DRAWS} | ForEach-Object { New-Phrase }) } | ConvertTo-Json -Compress
`);
    const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", driver], { encoding: "utf8" });
    try { made = JSON.parse(r.stdout); } catch { ok(false, "New-Phrase runs", (r.stdout + r.stderr).trim()); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// Counted from what New-Phrase gave, never from what the script says it draws from: the words and
// characters that turned up, and the fewest of each in one phrase.
const list = new Set(made.words);
const parts = made.phrases.map((p) => p.split("-"));
const words = parts.map((p) => p.filter((x) => list.has(x)));
const groups = parts.map((p) => p.filter((x) => !list.has(x)).join(""));
const fewest = (held) => Math.min(...held.map((h) => h.length));
const pool = new Set(words.flat()).size, letters = new Set(groups.join("")).size;
const bits = fewest(words) * Math.log2(pool || 1) + fewest(groups) * Math.log2(letters || 1);
ok(bits >= FLOOR, `a phrase holds at least ${FLOOR} bits`,
  `it holds ${bits.toFixed(1)}: ${fewest(words)} words from ${pool}, and ${fewest(groups)} random characters from ${letters}`);
ok(parts.length === DRAWS && parts.every((p) => p.length === 5 && p.slice(0, 4).every((x) => list.has(x))), "it opens on four readable words, and one group follows");
ok(new Set(groups).size === DRAWS, `no two of ${DRAWS} phrases share a group`);
ok(/^[a-km-np-z2-9]+$/.test(groups.join("")), "the group leaves out 0, 1, l, and o, which are easily misread");
ok(/RandomNumberGenerator/.test(piece) && !/random(?!NumberGenerator)/i.test(piece), "every draw comes from the cryptographic generator");

const from = script.match(/^\s+(?:HORDES|RISING)_(?:EDITOR_)?PASSWORD\s*=\s*New-Phrase\s*$/gm) || [];
ok(from.length === 4, "all four access phrases come from New-Phrase", `${from.length} do`);

const deploy = readFileSync(new URL("./deploy.ps1", import.meta.url), "utf8");
const asked = deploy.search(/^& node setup\.selftest\.mjs\r?\nif \(\$LASTEXITCODE -ne 0\) \{[^\n]*\bexit 1 \}/m);
ok(asked >= 0 && asked < deploy.search(/^& npx .* deploy\b/m), "deploy.ps1 runs this before it deploys, and stops when it fails");

console.log(failed ? `\n${failed} failure(s)` : "\nselftest passed");
process.exit(failed ? 1 : 0);
