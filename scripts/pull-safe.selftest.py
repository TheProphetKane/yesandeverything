# -*- coding: utf-8 -*-
"""Self-test for pull-safe.py.

    python scripts/pull-safe.selftest.py

Every pull runs in a scratch clone of a scratch origin, and a stand-in takes the projector's
place, because the real one writes to the main hub folder. A pull once left the status copies it
set aside at their committed text, and the next release stopped on them. A failed pull went on
doing it after that was fixed for a good one. The backup folders were never removed either. One case
brings in a commit that changes the same generated files that are dirty here, which is the collision
the script exists to prevent.
"""
import contextlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
failed = 0

STAND_IN = """import json, os, sys
here = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(here, "calls.jsonl"), "a", encoding="utf-8") as f:
    f.write(json.dumps(sys.argv[1:]) + "\\n")
sys.exit(%d)
"""


def ok(cond, what, detail=""):
    global failed
    if cond:
        print("  ok    " + what)
        return
    failed += 1
    print("  FAIL  " + what + ("\n        " + detail if detail else ""))


def git(folder, *args):
    subprocess.run(["git", "-C", folder, "-c", "user.name=Test", "-c", "user.email=test@example.com",
                    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=none"] + list(args),
                   check=True, capture_output=True)


def write(folder, rel, text):
    path = os.path.join(folder, *rel.split("/"))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with io.open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def run(dirty, is_hub=True, code=0, remote="origin", worktree=False, backups=None, conflict=False,
        incoming=None):
    """Pull with the files in `dirty` changed on disk. `backups` is a list of folder names to lay
    under pull-safe-backup first, and it holds the names found there afterwards. `conflict` commits
    a file here that the incoming commit also adds, so the rebase stops partway. `incoming` is a dict
    whose keys are generated files the incoming commit sets to 3, and it holds the number found in
    each afterwards, or None for a file that no longer parses. Returns the exit code, the arguments
    of each projector call, what was printed, and whether the new commit arrived."""
    with tempfile.TemporaryDirectory(prefix="yae-pull-safe-", ignore_cleanup_errors=True) as tree:
        tree = os.path.realpath(tree)
        first, hub = os.path.join(tree, "first"), os.path.join(tree, "hub")
        origin = os.path.join(tree, "origin.git")
        os.makedirs(first)
        git(first, "init", "-q", "-b", "main")
        for rel in ("status/data/Alpha.json", "status/data/Beta.json", "dashboard/data/usage.json"):
            write(first, rel, '{ "n": 1 }\n')
        git(first, "add", "-A")
        git(first, "commit", "-q", "-m", "one")
        git(tree, "clone", "-q", "--bare", first, origin)
        git(tree, "clone", "-q", origin, hub)
        write(first, "new.txt", "two\n")
        for rel in incoming or {}:
            write(first, rel, '{ "n": 3 }\n')
        git(first, "add", "-A")
        git(first, "commit", "-q", "-m", "two")
        git(first, "push", "-q", origin, "main")

        if conflict:
            git(hub, "config", "user.name", "Test")
            git(hub, "config", "user.email", "test@example.com")
            write(hub, "new.txt", "another two\n")
            git(hub, "add", "-A")
            git(hub, "commit", "-q", "-m", "another two")

        repo = hub
        if worktree:
            repo = os.path.join(tree, "linked")
            git(hub, "worktree", "add", "-q", "-b", "side", repo)
        for rel in dirty:
            write(repo, rel, '{ "n": 2 }\n')
        write(tree, "projector/project-status.py", STAND_IN % code)
        store = os.path.join(hub, ".git", "pull-safe-backup")
        for name in backups or []:
            write(store, name + "/status/data/Alpha.json", "{}\n")

        spec = importlib.util.spec_from_file_location("pull_safe", os.path.join(HERE, "pull-safe.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        mod.HUB = hub if is_hub else os.path.join(tree, "elsewhere")
        mod.PROJECTOR = os.path.join(tree, "projector", "project-status.py")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            result = mod.main(["--repo", repo, "--remote", remote])
        if backups is not None:
            backups[:] = sorted(os.listdir(store))
        for rel in incoming or {}:
            try:
                with io.open(os.path.join(repo, *rel.split("/")), encoding="utf-8") as f:
                    incoming[rel] = json.load(f)["n"]
            except ValueError:
                incoming[rel] = None
        log = os.path.join(tree, "projector", "calls.jsonl")
        calls = []
        if os.path.exists(log):
            with io.open(log, encoding="utf-8") as f:
                calls = [json.loads(line) for line in f]
        return result, calls, out.getvalue(), os.path.exists(os.path.join(repo, "new.txt"))


STATUS = ["status/data/Alpha.json"]

code, calls, out, pulled = run(STATUS + ["dashboard/data/usage.json"])
ok(code == 0 and pulled and calls == [["Alpha.json"]],
   "the status copy set aside is projected again, by name, and nothing else is", "exit %s, calls %s\n%s" % (code, calls, out))

both = STATUS + ["dashboard/data/usage.json"]
found = dict.fromkeys(both)
code, calls, out, pulled = run(both, incoming=found)
ok(code == 0 and pulled and calls == [["Alpha.json"]] and found == dict.fromkeys(both, 3),
   "a commit that changes the same generated files lands, and its copies are the ones on disk",
   "exit %s, calls %s, found %s\n%s" % (code, calls, found, out))

code, calls, out, pulled = run(["status/data/Beta.json", "status/data/Alpha.json"])
ok(code == 0 and calls == [["Alpha.json", "Beta.json"]], "two status copies go in one call", "exit %s, calls %s\n%s" % (code, calls, out))

for what, dirty in (("only a dashboard file was", ["dashboard/data/usage.json"]), ("nothing was", [])):
    code, calls, out, pulled = run(dirty)
    ok(code == 0 and pulled and calls == [], "no projector call when %s set aside" % what, "exit %s, calls %s\n%s" % (code, calls, out))

code, calls, out, pulled = run(STATUS, is_hub=False)
ok(code == 0 and pulled and calls == [], "no projector call for another repository", "exit %s, calls %s\n%s" % (code, calls, out))

code, calls, out, pulled = run(STATUS, worktree=True)
ok(code == 0 and pulled and calls == [], "no projector call for a linked worktree of the hub", "exit %s, calls %s\n%s" % (code, calls, out))

code, calls, out, pulled = run(STATUS, code=3)
ok(code == 1 and pulled and len(calls) == 1 and "FAILED" in out, "a failed projector fails the run", "exit %s, calls %s\n%s" % (code, calls, out))

code, calls, out, pulled = run(STATUS, remote="absent")
ok(code == 1 and not pulled and calls == [["Alpha.json"]], "a failed pull projects the status copy it set aside, and still fails",
   "exit %s, calls %s\n%s" % (code, calls, out))

code, calls, out, pulled = run(STATUS, remote="absent", code=3)
ok(code == 1 and len(calls) == 1 and "the pull failed, and the status copies were not" in out,
   "a failed pull and a failed projector are both named", "exit %s, calls %s\n%s" % (code, calls, out))

code, calls, out, pulled = run(["dashboard/data/usage.json"], remote="absent")
ok(code == 1 and calls == [], "a failed pull with no status copy set aside never reaches the projector", "exit %s, calls %s\n%s" % (code, calls, out))

code, calls, out, pulled = run(STATUS, conflict=True)
ok(code == 1 and calls == [] and "STUCK MERGE STATE" in out and "After the repair, run python" in out and "Alpha.json" in out.split("After the repair")[1],
   "a rebase that stopped partway is left alone, and the command to run after it is named", "exit %s, calls %s\n%s" % (code, calls, out))

OLD = ["202601%02d-120000" % day for day in range(1, 13)]

kept = OLD + ["by-hand"]
code, calls, out, pulled = run([], backups=kept)
ok(code == 0 and pulled and kept == OLD[2:] + ["by-hand"] and "removed 2 old backup" in out,
   "a clean pull keeps the newest ten backups and a folder named another way", "exit %s, kept %s\n%s" % (code, kept, out))

kept = list(OLD)
code, calls, out, pulled = run(STATUS, backups=kept)
ok(code == 0 and len(kept) == 10 and kept[:9] == OLD[3:] and kept[9] not in OLD,
   "the backup a pull just made is one of the ten", "exit %s, kept %s\n%s" % (code, kept, out))

kept = OLD[:3]
code, calls, out, pulled = run([], backups=kept)
ok(code == 0 and kept == OLD[:3] and "removed" not in out, "ten or fewer backups all stay, without a word", "exit %s, kept %s\n%s" % (code, kept, out))

for what, how in (("pull", {"remote": "absent"}), ("projection", {"code": 3})):
    kept = list(OLD)
    code, calls, out, pulled = run(STATUS, backups=kept, **how)
    ok(code == 1 and kept[:12] == OLD and len(kept) == 13, "a failed %s removes no backup" % what, "exit %s, kept %s\n%s" % (code, kept, out))

if failed:
    print("\nselftest FAILED: %d" % failed)
    sys.exit(1)
print("\nselftest passed")
