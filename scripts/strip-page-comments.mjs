// Drop whole-line script comments and stylesheet comments from the two large pages of the
// staged site.
//
//   node scripts/strip-page-comments.mjs _site
//
// Runs in the deploy after stage-site.mjs. The committed pages keep every comment, and this is
// the one place a served page differs from the tested one, so it removes only what it can prove
// is a comment and serves a page as committed when a check on its own work fails:
//
//   - a script line whose first characters are // is emptied, once the compiler agrees that a
//     statement could start there. Two stray characters put in front of the slashes stop the
//     script from compiling when the line is a comment, and change nothing when it sits inside
//     a template string or a block comment, so such a line is kept;
//   - a comment in a style block is emptied when a space, a line end or one of ; { } , sits on
//     one side of it, where nothing can join up. Text inside quotes and url() is stepped over;
//   - every line break stays, so a line number in an error still names the committed line;
//   - each emptied script has to compile, and the page has to end in </html>.
//
// Two faults belong to the committed page: a script that does not compile, and a missing
// </html>. Serving that page as committed would publish the fault, so either one stops the
// deploy.
//
// Pinned by scripts/strip-page-comments.selftest.mjs.

import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import vm from "node:vm";
import { writeFileAtomic } from "./atomic-write.mjs";

export const PAGES = ["index.html", "dashboard/index.html"];

class BrokenPage extends Error {}
const compiles = (code) => { try { new vm.Script(code); return true; } catch { return false; } };
const breaks = (s) => s.replace(/[^\r\n]+/g, "");

export function stripScript(code) {
  // Two rare line ends would let code follow a comment on what looks like one line. Markup
  // comments inside a script change how the browser finds its end.
  if (/[\u2028\u2029]|\r(?!\n)|<!--/.test(code)) throw new Error("a script holds an unusual line end or a markup comment");
  if (!compiles(code)) throw new BrokenPage("a script does not compile as committed");
  let out = "", at = 0;
  for (const m of code.matchAll(/^[ \t]*(\/\/[^\r\n]*)/gm)) {
    const slashes = m.index + m[0].length - m[1].length;
    if (compiles(code.slice(0, slashes) + "@@" + code.slice(slashes))) continue;
    out += code.slice(at, m.index);
    at = m.index + m[0].length;
  }
  out += code.slice(at);
  if (!compiles(out)) throw new Error("a script does not compile once its comments are gone");
  return out;
}

export function stripStyle(css) {
  const out = css.replace(/"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\burl\(\s*[^"')\s][^)]*\)|\/\*[\s\S]*?\*\//gi, (span, i) => {
    if (!span.startsWith("/*")) return span;
    const before = css[i - 1] ?? "\n", after = css[i + span.length] ?? "\n";
    return /[\s;{},]/.test(before) || /[\s;{},]/.test(after) ? breaks(span) : span;
  });
  return out;
}

// The whole page with its scripts and styles stripped. Throws, naming the reason, when any
// check fails; the caller then keeps the page as it was, or stops when the page came in broken.
export function stripPage(html) {
  if (!html.trimEnd().endsWith("</html>")) throw new BrokenPage("the page does not end in </html>");
  const out = html.replace(/<!--[\s\S]*?-->|<(script|style)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi, (all, tag, attrs, body) => {
    if (!tag || !body.trim()) return all;
    // Data blocks, modules and anything else with a type of its own are left alone.
    const type = /\btype\s*=\s*["']?([^"'\s>]*)/i.exec(attrs);
    if (type && !/^(text\/(javascript|css))?$/i.test(type[1])) return all;
    const head = all.slice(0, all.indexOf(">") + 1), tail = all.slice(head.length + body.length);
    return head + (tag.toLowerCase() === "script" ? stripScript(body) : stripStyle(body)) + tail;
  });
  if (out.split("\n").length !== html.split("\n").length) throw new Error("the line count changed");
  if (!out.trimEnd().endsWith("</html>")) throw new Error("the page does not end in </html> once its comments are gone");
  return out;
}

function main(dir) {
  if (!dir) { console.error("usage: node scripts/strip-page-comments.mjs <staged folder>"); return 2; }
  for (const page of PAGES) {
    const file = join(resolve(dir), page);
    if (!existsSync(file)) { console.error(`strip-page-comments: ${page} is not in ${dir}`); return 1; }
    const html = readFileSync(file, "utf8");
    let out;
    try {
      out = stripPage(html);
    } catch (e) {
      if (e instanceof BrokenPage) { console.error(`strip-page-comments: FAIL ${page} was committed broken: ${e.message}`); return 1; }
      console.log(`strip-page-comments: WARN ${page} is served as committed: ${e.message}`);
      continue;
    }
    writeFileAtomic(file, out);
    console.log(`strip-page-comments: ${page} ${html.length} to ${out.length} characters`);
  }
  return 0;
}

if (basename(process.argv[1] || "") === "strip-page-comments.mjs") process.exit(main(process.argv[2]));
