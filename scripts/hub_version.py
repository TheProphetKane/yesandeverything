# -*- coding: utf-8 -*-
"""hub_version.py: the rule that names Everything's version, for the dashboard audit.

scripts/write-dashboard-status.ps1 names the newest of the last 60 hub commits whose subject
starts with none of the prefixes in scripts/everything-version-skip.json. The hub's main also
carries status publishes, Apothecary's release mirror and the Actions bot's data sync, and none
of those is a release of the hub. This module reads the same file, so the writer and the audit
cannot hold two lists.

   python scripts/hub_version.py <repo>          prints "<hash> hand" for the commit the rule picks
   python scripts/hub_version.py <repo> <rev>    prints "<hash> hand" or "<hash> skipped" for one commit
"""
import io, json, os, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
DEPTH = 60


def prefixes():
    with io.open(os.path.join(HERE, "everything-version-skip.json"), encoding="utf-8") as f:
        return list(json.load(f)["skipSubjectsStartingWith"])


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
    for line in _git(repo, "log", "-n", str(DEPTH), "--pretty=%h|%cI|%s").splitlines():
        parts = line.split("|", 2)
        if len(parts) == 3 and not skipped(parts[2], pre):
            return tuple(parts)
    return None


if __name__ == "__main__":
    if len(sys.argv) == 2:
        p = pick(sys.argv[1])
        if not p:
            print("no hub hand commit in the last %d" % DEPTH)
            sys.exit(1)
        print(p[0] + " hand")
    elif len(sys.argv) == 3:
        h = _git(sys.argv[1], "log", "-1", "--format=%h", sys.argv[2]).strip()
        print(h + (" skipped" if skipped(subject(sys.argv[1], sys.argv[2])) else " hand"))
    else:
        print(__doc__)
        sys.exit(2)
