# -*- coding: utf-8 -*-
"""Self-test for file-dashboard-stale.py.

    python scripts/file-dashboard-stale.selftest.py

A stand-in queue_write module takes the place of the real one, so no queue is read or written.
"""
import contextlib
import importlib.util
import io
import os
import sys
import types

HERE = os.path.dirname(os.path.abspath(__file__))
STATUSES = ("pending", "in-progress", "completed", "blocked-on-user", "deferred", "dropped")
failed = 0


def ok(cond, what, detail=""):
    global failed
    if cond:
        print("  ok    " + what)
        return
    failed += 1
    print("  FAIL  " + what + ("\n        " + detail if detail else ""))


def run(rows, valid=STATUSES):
    """Run the script's main over a stand-in queue; returns (what it printed, the queue after)."""
    queue = {"items": rows}
    fake = types.ModuleType("queue_write")
    fake.VALID_STATUS = frozenset(valid)
    fake.edit = lambda mutate: mutate(queue)
    old_argv, old_path = sys.argv, list(sys.path)
    sys.modules["queue_write"] = fake
    sys.argv = ["file-dashboard-stale.py", "--evidence", "fixture"]
    out = io.StringIO()
    try:
        spec = importlib.util.spec_from_file_location("file_dashboard_stale", os.path.join(HERE, "file-dashboard-stale.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        with contextlib.redirect_stdout(out):
            mod.main()
    finally:
        sys.argv, sys.path[:] = old_argv, old_path
        del sys.modules["queue_write"]
    return out.getvalue().strip(), queue["items"]


def row(status, project="everything"):
    return {"id": "old-row", "project": project, "finding_id": "dashboard-stale-01", "status": status}


said, items = run([])
ok(said.startswith("filed ") and len(items) == 1 and items[0]["status"] == "pending", "an empty queue gets one pending row", said)

# "blocked" left the vocabulary, but a row that still carries it is not closed.
for status in STATUSES + ("blocked",):
    said, items = run([row(status)])
    if status in ("completed", "dropped"):
        ok(said.startswith("filed ") and len(items) == 2, "a %s row does not stop a new one" % status, said)
    else:
        ok(said == "exists old-row" and len(items) == 1, "a %s row counts as open, so no second row is filed" % status, said)

said, items = run([row("pending", project="another")])
ok(said.startswith("filed ") and len(items) == 2, "another project's row is not mistaken for this one", said)

try:
    said, _ = run([], valid=("pending", "done", "dropped"))
    ok(False, "a closed status the queue writer no longer knows stops the run", said)
except ValueError as e:
    ok("completed" in str(e), "a closed status the queue writer no longer knows stops the run", str(e))

print("\nselftest FAILED: %d" % failed if failed else "\nselftest passed")
sys.exit(1 if failed else 0)
