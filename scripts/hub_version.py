# -*- coding: utf-8 -*-
"""hub_version.py: the rule that names Everything's version, for the dashboard audit.

scripts/write-dashboard-status.ps1 names the newest hub commit, searching the whole history, whose
subject starts with none of the prefixes in scripts/everything-version-skip.json. The hub's main also
carries status publishes, Apothecary's release mirror and the Actions bot's data sync, and none
of those is a release of the hub. This module reads the same file, so the writer and the audit
cannot hold two lists.

   python scripts/hub_version.py <repo>          prints "<hash> hand" for the commit the rule picks
   python scripts/hub_version.py <repo> <rev>    prints "<hash> hand" or "<hash> skipped" for one commit
"""
import io, json, os, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))


def prefixes():
    # utf-8-sig: Windows PowerShell 5.1 saves the list with a byte order mark, and the writer
    # reads it either way.
    with io.open(os.path.join(HERE, "everything-version-skip.json"), encoding="utf-8-sig") as f:
        pre = json.load(f)["skipSubjectsStartingWith"]
    # A bare string would split into single letters under list(), while the writer would read it
    # as one prefix, so the two sides would name different commits.
    if not isinstance(pre, list):
        raise ValueError("skipSubjectsStartingWith in everything-version-skip.json is not a list")
    if not pre:
        raise ValueError("no skip prefixes in everything-version-skip.json")
    # An empty prefix matches every subject, so this side would skip the whole history.
    if any(not isinstance(p, str) or not p for p in pre):
        raise ValueError("a skip prefix in everything-version-skip.json is empty or not a string")
    return pre


def skipped(subject, pre=None):
    return any(subject.startswith(p) for p in (prefixes() if pre is None else pre))


def _git(repo, *args):
    return subprocess.run(["git", "-C", repo] + list(args), capture_output=True, text=True,
                          encoding="utf-8", errors="replace", check=True).stdout


def subject(repo, rev):
    return _git(repo, "log", "-1", "--format=%s", rev).strip()


def pick(repo):
    """(hash, committed-at, subject) of the commit the writer names, or None."""
    pre = prefixes()
    # The whole history, never a fixed window: the hub has held a run of over a hundred
    # skipped commits in a row.
    for line in _git(repo, "log", "--pretty=%h|%cI|%s").splitlines():
        parts = line.split("|", 2)
        if len(parts) == 3 and not skipped(parts[2], pre):
            return tuple(parts)
    return None


if __name__ == "__main__":
    try:
        prefixes()
    except (OSError, ValueError, KeyError) as e:
        print("refused: %s" % e)
        sys.exit(2)
    if len(sys.argv) == 2:
        p = pick(sys.argv[1])
        if not p:
            print("no hub hand commit in the history")
            sys.exit(1)
        print(p[0] + " hand")
    elif len(sys.argv) == 3:
        h = _git(sys.argv[1], "log", "-1", "--format=%h", sys.argv[2]).strip()
        print(h + (" skipped" if skipped(subject(sys.argv[1], sys.argv[2])) else " hand"))
    else:
        print(__doc__)
        sys.exit(2)
