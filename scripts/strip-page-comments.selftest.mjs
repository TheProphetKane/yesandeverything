// Self-test: the deploy's comment step removes comments and nothing else.
//
//   node scripts/strip-page-comments.selftest.mjs

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { PAGES, stripPage, stripScript, stripStyle } from "./strip-page-comments.mjs";

const here = dirname(fileURLToPath(import.meta.url)), root = join(here, "..");
let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.log("  FAIL  " + what); } };
const refuses = (fn) => { try { fn(); return false; } catch { return true; } };
const page = (script, style = "", tail = "</html>\n") => `<!doctype html>\n<html><style>${style}</style>\n<script>${script}</` + `script>\n${tail}`;

// ---- 1. scripts ----------------------------------------------------------------------------
{
  const src = [
    "var a = 1; // stays, code comes first",
    "  // goes",
    "\t//# goes too",
    "var url = 'https://example.invalid/';",
    "var t = `first",
    "// inside a template string, stays",
    "// closes it here`;",
    "/* a block comment",
    "// inside it, stays",
    "// and this ends it */ var b = 2;",
    "var c = `x${",
    "  // goes: code inside a template",
    "  a}`;",
    "var d = a",
    "// goes between two halves of one statement",
    "  + 1;",
    "var s = 'one\\",
    "// inside a continued string, stays';",
  ].join("\n");
  const out = stripScript(src), was = src.split("\n"), now = out.split("\n");
  check(was.length === now.length, "every line keeps its number");
  const emptied = was.map((l, i) => (l !== now[i] ? i : -1)).filter((i) => i >= 0);
  check(emptied.join() === "1,2,11,14" && emptied.every((i) => now[i] === ""), "only the real comment lines are emptied: " + emptied);
  const values = (code) => { const w = {}; vm.runInNewContext(code, w); return JSON.stringify(w); };
  check(values(src) === values(out), "both copies leave the same values behind");
  check(stripScript("// one\r\nvar a;\r\n") === "\r\nvar a;\r\n", "Windows line ends stay");
  check(refuses(() => stripScript("var a = ;")), "a script that does not compile is refused");
  check(refuses(() => stripScript("// one\u2028var a = 1;")), "a rare line end that would hide code is refused");
}

// ---- 2. styles -----------------------------------------------------------------------------
{
  const css = "/* one\n   two */\na { color: red; /* three */ }\nb::before { content: \"/* text */\"; }\n"
    + "c { background: url(//example.invalid/*/x.png); }\n.d/**/.e { margin: 0 /* four */ 1px; }\nf { top: 1px/**/2px }\n";
  const want = "\n\na { color: red;  }\nb::before { content: \"/* text */\"; }\n"
    + "c { background: url(//example.invalid/*/x.png); }\n.d/**/.e { margin: 0  1px; }\nf { top: 1px/**/2px }\n";
  check(stripStyle(css) === want, "comments go, and text in quotes, an address, and a comment that holds two names apart stay:\n" + stripStyle(css));
}

// ---- 3. pages ------------------------------------------------------------------------------
{
  check(stripPage(page("\n// x\nvar a = 1;\n", "/* y */ a{}")) === page("\n\nvar a = 1;\n", " a{}"), "a page loses both kinds");
  const data = '<html><script type="application/ld+json">\n// not a script\n</' + 'script><!-- <script>\n// markup\n</' + "script> --></html>\n";
  check(stripPage(data) === data, "a data block and a markup comment are left alone");
  check(refuses(() => stripPage(page("var a = 1;", "", ""))), "a page that lost its end is refused");
  check(refuses(() => stripPage(page("\n// x\nvar = 1;\n"))), "a page with a broken script is refused");
}

// ---- 4. the pages that ship ----------------------------------------------------------------
for (const name of PAGES) {
  const html = readFileSync(join(root, name), "utf8");
  let out = "";
  try { out = stripPage(html); } catch (e) { check(false, `${name} strips cleanly: ${e.message}`); continue; }
  const was = html.split("\n"), now = out.split("\n");
  check(was.length === now.length, `${name} keeps its line count`);
  // Every script line that changed was a comment line and is empty now.
  const from = html.slice(0, html.indexOf("</style>")).split("\n").length;
  check(was.every((l, i) => i < from || l === now[i] || (/^\s*\/\//.test(l) && now[i].trim() === "")), `${name} changes nothing after its styles but whole comment lines`);
  const rules = (h) => [...h.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ")).join();
  check(rules(html) === rules(out), `${name} keeps every style rule`);
  check(out.length < html.length, `${name} gets smaller`);
  check(stripPage(out) === out, `${name} is the same after a second pass`);
}

// ---- 5. the command, on a scratch folder ---------------------------------------------------
{
  const dir = mkdtempSync(join(tmpdir(), "hub-strip-"));
  try {
    mkdirSync(join(dir, "dashboard"));
    // Markup inside a script is one of the shapes the step will not touch. The page itself is whole.
    const odd = page("\n// x\nvar a = 1; // <!-- y\n");
    writeFileSync(join(dir, "index.html"), page("\n// x\nvar a = 1;\n"));
    writeFileSync(join(dir, "dashboard/index.html"), odd);
    const run = () => spawnSync(process.execPath, [join(here, "strip-page-comments.mjs"), dir], { encoding: "utf8" });
    const r = run();
    check(r.status === 0 && readFileSync(join(dir, "index.html"), "utf8") === page("\n\nvar a = 1;\n"), "the command rewrites a page in place");
    check(readFileSync(join(dir, "dashboard/index.html"), "utf8") === odd && /WARN dashboard\/index\.html is served as committed/.test(r.stdout), "a page that fails a check is left as committed, and the log says so");
    for (const [what, text] of [["with a script that does not compile", page("\n// x\nvar = 1;\n")], ["that lost its end", page("var a = 1;", "", "")]]) {
      writeFileSync(join(dir, "dashboard/index.html"), text);
      const bad = run();
      check(bad.status === 1 && /FAIL dashboard\/index\.html/.test(bad.stderr), `a page committed ${what} stops the deploy: ${bad.stdout}${bad.stderr}`);
    }
    rmSync(join(dir, "dashboard/index.html"));
    check(run().status === 1, "a staged folder with a page missing fails");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const flow = readFileSync(join(root, ".github/workflows/deploy-pages.yml"), "utf8");
  const stage = flow.indexOf("stage-site.mjs _site"), strip = flow.indexOf("strip-page-comments.mjs _site"), upload = flow.indexOf("upload-pages-artifact@");
  check(stage > 0 && strip > stage && upload > strip, "the workflow strips the staged copy, before the upload");
}

console.log(failed ? `${failed} fault(s) in the comment step` : "  ok    the deploy drops whole comments from the two large pages and nothing else");
process.exit(failed ? 1 : 0);
