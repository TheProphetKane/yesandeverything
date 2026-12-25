#!/usr/bin/env python3
"""Pull the remote into this repository without ever merging a generated file.

Why it exists: pull --rebase --autostash stashes every dirty file, replays the
remote commits, then pops the stash. The sync-dashboard-data workflow commits
dashboard/data/usage.json to the remote every four hours, and the usage and status
routines leave their own copies dirty here, so the pop collides on exactly those
files and leaves the index unmerged (2026-09-30 06:40, usage.json).

Those files are generated and regenerated on a schedule, so merging them is wasted
work and a hazard. This script sets them aside first:

  1. refuses to start if the index is already unmerged or a rebase is running
  2. copies each locally changed generated file (dashboard/data/*, status/data/*)
     to .git/pull-safe-backup/<timestamp>/, so a copy survives this run
  3. restores those paths from HEAD (index and working tree), only those paths
  4. runs git pull --rebase --autostash, which now only ever carries
     hand-written files, never a generated one
  5. runs scripts/check-index-state.py and fails if the result is not clean
  6. in the main hub folder only, projects the status copies it set aside again from
     their canonical files, after a failed pull as well as a good one, and fails if that
     fails; a pull that leaves a stuck state skips it and prints the command to run once
     the state is repaired
  7. after a run that ends clean, keeps the newest ten backup folders and removes the
     older ones; a run that fails removes none

Anything outside the two generated folders is left to the autostash untouched.
Step 6 is there because step 3 leaves those copies at their committed text, which can be
older than canonical, and the next release then stops on them. It names the files instead of
projecting everything, so a machine whose canonical copies are behind does not roll the
others back. The projector always writes to the main hub folder, so a linked worktree or
another --repo skips the step. The next routine tick regenerates the dashboard files; the
backup holds the copies this run set aside.

Usage: python scripts/pull-safe.py [--repo <folder>] [--remote origin] [--branch main]
"""
import argparse
import os
import re
import shutil
import subprocess
import sys
import time

GENERATED = ("dashboard/data/", "status/data/")
# The projector writes to this folder whatever it is run from.
HUB = r"X:\YesAndEverything"
PROJECTOR = r"X:\PortfolioOps\scripts\project-status.py"
# Seventy-six folders had gathered by 2026-12-24, 63 megabytes of files that regenerate.
KEEP_BACKUPS = 10


def git(repo, *args, check=False):
    p = subprocess.run(
        ["git", "-C", repo] + list(args),
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    if check and p.returncode != 0:
        sys.stderr.write(p.stdout + p.stderr)
        sys.exit(p.returncode)
    return p


def same_folder(a, b):
    return os.path.normcase(os.path.realpath(a)) == os.path.normcase(os.path.realpath(b))


def prune_backups(repo):
    """Remove all but the newest backup folders. The names are timestamps, so they sort by age, and
    anything named another way is left alone. Never fails the pull."""
    root = os.path.join(git(repo, "rev-parse", "--absolute-git-dir").stdout.strip(), "pull-safe-backup")
    try:
        stamps = sorted(n for n in os.listdir(root) if re.fullmatch(r"\d{8}-\d{6}", n))
    except OSError:
        return
    gone = 0
    for name in stamps[:-KEEP_BACKUPS]:
        try:
            shutil.rmtree(os.path.join(root, name))
            gone += 1
        except OSError as e:
            print("pull-safe: note, the old backup %s could not be removed: %s" % (name, e))
    if gone:
        print("pull-safe: removed %d old backup folder(s), the newest %d stay" % (gone, KEEP_BACKUPS))


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default=os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
    ap.add_argument("--remote", default="origin")
    ap.add_argument("--branch", default="main")
    a = ap.parse_args(argv)
    repo = a.repo
    checker = os.path.join(os.path.dirname(os.path.abspath(__file__)), "check-index-state.py")

    pre = subprocess.run([sys.executable, checker, "--repo", repo], capture_output=True, text=True)
    if pre.returncode != 0:
        sys.stdout.write(pre.stdout)
        print("pull-safe: refusing to pull over a stuck state; repair it first.")
        return 1

    # Every path that differs from HEAD, staged or not, inside the generated folders.
    changed = set()
    for args in (("diff", "--name-only"), ("diff", "--cached", "--name-only")):
        for line in git(repo, *args, "-z").stdout.split("\0"):
            if line.startswith(GENERATED):
                changed.add(line)
    changed = sorted(changed)

    if changed:
        stamp = time.strftime("%Y%m%d-%H%M%S")
        gitdir = git(repo, "rev-parse", "--absolute-git-dir", check=True).stdout.strip()
        backup = os.path.join(gitdir, "pull-safe-backup", stamp)
        for rel in changed:
            src = os.path.join(repo, rel)
            if os.path.isfile(src):
                dst = os.path.join(backup, rel)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copy2(src, dst)
        print("pull-safe: set aside %d generated file(s), copies in %s" % (len(changed), backup))
        for rel in changed:
            print("  " + rel)
        git(repo, "restore", "--source=HEAD", "--staged", "--worktree", "--", *changed, check=True)

    p = git(repo, "pull", "--rebase", "--autostash", a.remote, a.branch)
    sys.stdout.write(p.stdout + p.stderr)
    post = subprocess.run([sys.executable, checker, "--repo", repo], capture_output=True, text=True)
    sys.stdout.write(post.stdout)
    failed = p.returncode != 0 or post.returncode != 0
    if failed:
        print("pull-safe: FAILED; any backup named above still holds the set-aside copies.")

    status = [rel.rsplit("/", 1)[1] for rel in changed if rel.startswith("status/data/") and rel.endswith(".json")]
    if status and same_folder(repo, HUB):
        command = "python %s %s" % (PROJECTOR, " ".join(status))
        if post.returncode != 0:
            # A rebase that stopped refuses to continue over an unstaged change, and these files
            # may be the unmerged ones.
            print("pull-safe: the status copies were not projected again. After the repair, run " + command)
            return 1
        shown = subprocess.run([sys.executable, PROJECTOR] + status, capture_output=True, text=True,
                               encoding="utf-8", errors="replace")
        sys.stdout.write(shown.stdout + shown.stderr)
        if shown.returncode != 0:
            print("pull-safe: FAILED; the pull %s, and the status copies were not projected again. Run %s"
                  % ("failed" if failed else "landed", command))
            return 1
    if failed:
        return 1
    prune_backups(repo)
    return 0


if __name__ == "__main__":
    sys.exit(main())
