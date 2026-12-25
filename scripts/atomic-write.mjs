// The one atomic writer, shared.
//
// This mount truncates a large write mid-flight, which is a hazard both this
// project and its siblings have been bitten by. Every script that rewrites a
// tracked file goes through here rather than a raw writeFileSync: write to a
// sibling temp file on the same volume, read it back, and rename it over the
// target only when it holds exactly what was intended (the rename is atomic on
// the same filesystem, unlike a direct write that can be caught halfway). A short
// write throws naming the path and leaves the target as it was. The target is
// read once more after the rename. Pinned by scripts/atomic-write.selftest.mjs.
//
// Lifted out of update-project-pages.mjs on 2026-09-22 (bar-raise
// reliability-03), when rotate-gate-phrase.mjs turned out to be rewriting every
// design page with a plain write. Two copies of this function would have been
// the obvious fix and the wrong one: the next script to rewrite a page would
// have had two to choose from and no reason to prefer either.

import * as fs from "node:fs";

// The third argument lets the self-test stand in for the file functions.
export function writeFileAtomic(p, content, { readFileSync, writeFileSync, renameSync, unlinkSync } = fs) {
  const tmp = `${p}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, content, "utf8");
    if (readFileSync(tmp, "utf8") !== content) {
      throw new Error(`writeFileAtomic: the new copy of ${p} was cut short on the way to the disk, so the old one was left in place`);
    }
    renameSync(tmp, p);
  } catch (e) {
    try { unlinkSync(tmp); } catch {}
    throw e;
  }
  const onDisk = readFileSync(p, "utf8");
  if (onDisk !== content) {
    throw new Error(`writeFileAtomic: verification failed, ${p} does not match the content just written`);
  }
}
