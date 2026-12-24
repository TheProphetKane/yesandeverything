# -*- coding: utf-8 -*-
"""Self-test for check-public-pills.py.

    python scripts/check-public-pills.selftest.py

Builds a two-project site and its canonical folder in a temporary tree. A marker changed by one
space once dropped its pill from the count, and the check still passed with no pill found at all.
"""
import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("check_public_pills", os.path.join(HERE, "check-public-pills.py"))
pills = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pills)
failed = 0


def ok(cond, what, detail=""):
    global failed
    if cond:
        print("  ok    " + what)
        return
    failed += 1
    print("  FAIL  " + what + ("\n        " + detail if detail else ""))


HOME = "<!--live:version:Alpha-->v1.2.0<!--/live--> <!--live:version:Beta-->v3.0.0<!--/live-->"
SITE = {
    "index.html": HOME,
    "projects/alpha/index.html": "<!--live:version-->v1.2.0<!--/live-->",
    "projects/alpha/design.html": "<!--live:version:Alpha-->v1.2.0<!--/live-->",
    "projects/beta/index.html": "<!--live:version-->v3.0.0<!--/live-->",
}
REGISTRY = {"projects": [{"id": "Alpha", "slug": "alpha"}, {"id": "Beta", "slug": "beta"}, {"id": "Unlisted"}]}


def write(root, rel, text):
    path = os.path.join(root, *rel.split("/"))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with io.open(path, "w", encoding="utf-8") as f:
        f.write(text)


def run(change=None, canon=("Alpha", "Beta")):
    """The exit code, the failing rows as (file, project), and the text, for the site with `change`
    laid over it. A page set to None is left out."""
    with tempfile.TemporaryDirectory(prefix="yae-pills-") as tree:
        root, folder = os.path.join(tree, "site"), os.path.join(tree, "canon")
        os.makedirs(folder)
        write(root, "data/projects.json", json.dumps(REGISTRY))
        for rel, text in dict(SITE, **(change or {})).items():
            if text is not None:
                write(root, rel, text)
        for name, version in (("Alpha", "1.2.0"), ("Beta", "3.0.0")):
            if name in canon:
                write(folder, name + ".json", json.dumps({"version": version}))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = pills.main(root, folder)
        bad = [(f, who) for f, who, _shown, _exp, good in pills.check(root, folder) if not good]
        return code, bad, out.getvalue()


code, bad, out = run()
ok(code == 0 and bad == [] and "5 pill(s) checked, 0 differ" in out, "a site with every pill right passes", out)

code, bad, out = run({"projects/alpha/index.html": "<!--live:version-->v1.1.0<!--/live-->"})
ok(code == 1 and bad == [("projects/alpha/index.html", "Alpha")], "an old version on one page fails", out)

code, bad, out = run({"projects/beta/index.html": "<!-- live:version-->v3.0.0<!--/live-->"})
ok(code == 1 and bad == [("projects/beta/index.html", "Beta")], "one lost marker on a project page fails and is named", out)

code, bad, out = run({"index.html": HOME.replace("<!--live:version:Beta", "<!-- live:version:Beta")})
ok(code == 1 and bad == [("index.html", "Beta")], "one lost marker on the homepage fails and is named", out)

code, bad, out = run({rel: text.replace("<!--live", "<!-- live") for rel, text in SITE.items()})
ok(code == 1 and len(bad) == 5, "every marker lost fails, one row for each pill", out)

code, bad, out = run({"index.html": None})
ok(code == 1 and bad == [("index.html", "Alpha"), ("index.html", "Beta")], "a missing homepage fails", out)

code, bad, out = run({"index.html": HOME + "<!--live:version:Gamma-->v9.0.0<!--/live-->"})
ok(code == 1 and bad == [("index.html", "Gamma")], "a pill naming a project with no canonical file fails", out)

code, bad, out = run(canon=("Alpha",))
ok(code == 1 and bad == [("index.html", "Beta"), ("projects/beta/index.html", "Beta")],
   "a registered project whose canonical file is gone fails", out)

if failed:
    print("\nselftest FAILED: %d" % failed)
    sys.exit(1)
print("\nselftest passed")
