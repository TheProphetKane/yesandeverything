# -*- coding: utf-8 -*-
"""check-public-pills.py: fail when a stamped version pill in a public page differs from
the canonical status file's version (X:\PortfolioOps\status\data\<Project>.json).

Pills are the <!--live:version:Proj-->..<!--/live--> spans (keyed) and the bare
<!--live:version--> span on a project page, whose project comes from data/projects.json.
That file also says which pills must be there: one on the homepage for each project with a
page, and one on each of its index and design pages that exists. A pill that is not found
fails, and so does a pill naming a project with no canonical file. Until 2026-12-23 both were
passed over, so a marker changed by one space left the check green.
Fix with: node scripts/update-project-pages.mjs
   python scripts/check-public-pills.py
"""
import io, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
CANON = r"X:\PortfolioOps\status\data"


def load(p):
    with io.open(p, encoding="utf-8") as f:
        return json.load(f)


def vfmt(v):
    s = str(v or "").strip()
    return ("" if not s else (s if s.startswith("v") else "v" + s))


def check(root=ROOT, canon=CANON):
    """Return a list of (file, project, shown, expected, ok) rows."""
    reg = load(os.path.join(root, "data", "projects.json"))
    slug_to_id = {}
    for p in reg.get("projects") or []:
        if p.get("slug") and p.get("id"):
            slug_to_id[p["slug"]] = p["id"]
    files = [("index.html", None)]
    for slug in slug_to_id:
        for page in ("index.html", "design.html"):
            files.append((os.path.join("projects", slug, page), slug_to_id[slug]))
    rows = []
    cache = {}

    def expected(who):
        if who not in cache:
            cp = os.path.join(canon, who + ".json")
            cache[who] = vfmt(load(cp).get("version")) if os.path.exists(cp) else None
        return cache[who]

    for rel, pid in files:
        path = os.path.join(root, rel)
        t = ""
        if os.path.exists(path):
            with io.open(path, encoding="utf-8") as f:
                t = f.read()
        elif pid:
            continue
        found = set()
        for m in re.finditer(r"<!--live:version(?::([A-Za-z0-9_-]+))?-->(.*?)<!--/live-->", t, re.S):
            who = m.group(1) or pid
            if not who:
                continue
            found.add(who)
            exp = expected(who)
            shown = m.group(2).strip()
            rows.append((rel.replace("\\", "/"), who, shown, exp or "has no version", exp is not None and shown == exp))
        for who in ([pid] if pid else slug_to_id.values()):
            if who not in found:
                rows.append((rel.replace("\\", "/"), who, "no pill", expected(who) or "has no version", False))
    return rows


def main(root=ROOT, canon=CANON):
    rows = check(root, canon)
    bad = [r for r in rows if not r[4]]
    for f, who, shown, exp, ok in rows:
        print(("ok   " if ok else "FAIL ") + "%s %s shows %s, canonical %s" % (f, who, shown, exp))
    print("%d pill(s) checked, %d differ" % (len(rows), len(bad)))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
