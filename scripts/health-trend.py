"""Write dashboard/data/health-trend.json, the per-project health series the dashboard charts.

One row per calendar day (Central time), one entry per public project card, numbers only:
review health, open and closed findings, completion, gates, backlog, the age of the oldest
open finding, and the audit finding total. Nothing here is not already in the public status
JSON under status/data. A card there is not enough to get an entry: the first mode below takes only
the projects that data/projects.json lists without usageOnly, and stops when it cannot read that
file. A stray card for a private project would otherwise stay in the series for 90 days.

Two modes, one row shape:

  python scripts/health-trend.py              today's row from status/data, written in place
                                              and yesterday's row settled from git history
  python scripts/health-trend.py --backfill   every missing day, rebuilt from the git history
                                              of status/data (needs a full clone)

The sync-dashboard-data workflow runs the first mode on every tick and commits the file, so the
series stays fresh without a hand commit. Until 2026-12-10 the usage collector appended the row
on the local machine under its no-push switch, nothing committed it, and the public copy froze
at 2026-10-04. The second mode is how that hole was filled; it keeps every existing row and only
adds days that are missing, so a rerun changes nothing once the series is whole.

The first mode also rebuilds yesterday's stored row from the last status commit of that day, because
a card published after the day's last run was otherwise missing from it. It needs a few days of git
history; with too little, the stored row stays as it was and the run says so.

The file holds a rolling 90 days: the dashboard charts 30 and the tail is there for
week-over-week maths.

An absent file starts a fresh series. A file that is there and cannot be read stops the run and
is left as it was: writing over it would drop every earlier day, which only git history holds.

A status card that cannot be read does not lose its project from today's row. The entry an earlier
run wrote today is kept, the row is saved, and the run then exits non-zero naming the card. An
entry is never carried over from another day, because that would date an old number today.
"""
import argparse
import json
import os
import subprocess
import sys
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO, "dashboard", "data", "health-trend.json")
STATUS = "status/data"
REGISTRY = os.path.join(REPO, "data", "projects.json")
SKIP = {"constellation", "backlog-trend"}
# The same list the collector applied, as a second stop: these stay out even if the registry
# ever lists one without usageOnly.
PRIVATE = {"Counselor", "Skylight", "SignalRD", "Guardian", "Architecture"}
KEEP_DAYS = 90
CENTRAL = ZoneInfo("America/Chicago")


def parse_when(text):
    try:
        t = datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except ValueError:
        return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=CENTRAL)
    return t


def num(v):
    if v is None:
        return None
    try:
        return int(round(float(v)))
    except (TypeError, ValueError):
        return None


def entry(st, at):
    """One project's numbers from one status card, ages measured on the Central date of `at`."""
    br = st.get("barRaise") or {}
    today = at.astimezone(CENTRAL).date()
    oldest = None
    for f in br.get("openFindings") or []:
        seen = parse_when(f.get("firstSeen")) if isinstance(f, dict) else None
        if seen is None:
            continue
        # Calendar days, not elapsed hours: the row is rewritten through the day, and the hour of
        # the last run must not change the age it stores.
        age = max(0, (today - seen.astimezone(CENTRAL).date()).days)
        if oldest is None or age > oldest:
            oldest = age
    audit = None
    findings = (st.get("audit") or {}).get("findings")
    if isinstance(findings, dict):
        audit = sum(num(findings.get(k)) or 0 for k in ("critical", "high", "medium", "low"))
    return {
        "health": num(br.get("health")),
        "open": num(br.get("actionsOpen")),
        "closed": num(br.get("actionsClosed")),
        "completion": num((st.get("completion") or {}).get("pct")),
        "gates": num((st.get("itemsLeft") or {}).get("gates")),
        "backlog": num((st.get("backlog") or {}).get("count")),
        "oldestOpen": oldest,
        "audit": audit,
    }


def public_projects():
    """The projects that publish a status card, from the one project registry."""
    try:
        with open(REGISTRY, encoding="utf-8") as f:
            listed = json.load(f)["projects"]
        public = {p["id"] for p in listed if not p.get("usageOnly")}
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
        sys.exit("data/projects.json could not be read, so nothing says which cards are public; "
                 "the series was left as it was (%s: %s)" % (type(e).__name__, e))
    return public - PRIVATE


def load():
    if not os.path.exists(OUT):
        return []
    try:
        with open(OUT, encoding="utf-8") as f:
            doc = json.load(f)
    except (OSError, ValueError):
        doc = None
    rows = doc.get("rows") if isinstance(doc, dict) else None
    if not isinstance(rows, list):
        path = "dashboard/data/health-trend.json"
        sys.exit("%s is there but holds no readable list of rows; left as it was.\n"
                 "Find the last good copy:  git log --oneline -- %s\n"
                 "Put it back:              git restore --source=<commit> -- %s" % (path, path, path))
    return rows


def save(rows, old_rows):
    rows = sorted(rows, key=lambda r: r["d"])[-KEEP_DAYS:]
    if rows == sorted(old_rows, key=lambda r: r["d"])[-KEEP_DAYS:] and os.path.exists(OUT):
        print("health-trend.json: no change (%d days)" % len(rows))
        return False
    doc = {
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "days": len(rows),
        "rows": rows,
    }
    tmp = OUT + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(doc, f, indent=2)
        f.write("\n")
    with open(tmp, encoding="utf-8") as f:
        json.load(f)
    os.replace(tmp, OUT)
    with open(OUT, encoding="utf-8") as f:
        back = json.load(f)
    print("health-trend.json: %d days, %s to %s" % (back["days"], back["rows"][0]["d"], back["rows"][-1]["d"]))
    return True


def today_row(public):
    """Today's row, and the names of the cards that could not be read."""
    now = datetime.now(CENTRAL)
    projects = {}
    unreadable = []
    folder = os.path.join(REPO, *STATUS.split("/"))
    for name in sorted(os.listdir(folder)):
        pid, ext = os.path.splitext(name)
        if ext != ".json" or pid in SKIP or pid not in public:
            continue
        try:
            with open(os.path.join(folder, name), encoding="utf-8") as f:
                st = json.load(f)
        except (OSError, ValueError):
            st = None
        if not isinstance(st, dict):
            unreadable.append(pid)
            continue
        projects[pid] = entry(st, now)
    return {"d": now.strftime("%Y-%m-%d"), "projects": projects}, unreadable


def keep_unread(row, unreadable, rows):
    """Fill the unread cards from the same day's existing row, and say what happened to each."""
    before = {}
    for r in rows:
        if r["d"] == row["d"]:
            before = r.get("projects") or {}
    said = []
    for pid in unreadable:
        if pid in before:
            row["projects"][pid] = before[pid]
            what = "kept the entry already in the row for %s" % row["d"]
        else:
            what = "no entry for %s to keep, so the row goes without it" % row["d"]
        said.append("%s/%s.json could not be read; %s" % (STATUS, pid, what))
    row["projects"] = dict(sorted(row["projects"].items()))
    return said


def git(*args):
    return subprocess.run(["git", "-C", REPO, *args], check=True, capture_output=True,
                          text=True, encoding="utf-8").stdout


def status_commits():
    """Every first-parent commit that touched the status cards, oldest first, as (time, id)."""
    commits = []
    for line in git("log", "--first-parent", "--format=%H %ct", "HEAD", "--", STATUS).splitlines():
        sha, ct = line.split()
        commits.append((int(ct), sha))
    commits.sort()
    return commits


def row_from_git(day, commits, shown, blobs):
    """One day's row from the cards as they stood at the end of it, and the names of the cards
    that could not be read there. No row when git holds no status commit from by then."""
    day_end = datetime(day.year, day.month, day.day, 23, 59, 59, tzinfo=CENTRAL)
    # The tree as it stood at the end of that day: the last commit made on or before it.
    cut = day_end.timestamp()
    sha = None
    for ct, s in commits:
        if ct <= cut:
            sha = s
        else:
            break
    if not sha:
        return None, []
    projects = {}
    unreadable = []
    for line in git("ls-tree", sha, STATUS + "/").splitlines():
        meta, path = line.split("\t", 1)
        pid = os.path.splitext(os.path.basename(path))[0]
        if not path.endswith(".json") or pid in SKIP or pid not in shown:
            continue
        blob = meta.split()[2]
        if blob not in blobs:
            try:
                blobs[blob] = json.loads(git("cat-file", "blob", blob))
            except ValueError:
                blobs[blob] = None
        if isinstance(blobs[blob], dict):
            projects[pid] = entry(blobs[blob], day_end)
        else:
            unreadable.append(pid)
    return ({"d": day.isoformat(), "projects": projects} if projects else None), unreadable


def shown_projects(rows):
    # Only projects the series already shows ever get an entry from git: it fills days, it
    # never widens the membership.
    shown = set()
    for r in rows:
        shown.update((r.get("projects") or {}).keys())
    return shown - PRIVATE


def backfill(rows):
    have = {r["d"] for r in rows}
    shown = shown_projects(rows)
    today = datetime.now(CENTRAL).date()
    first = max(min(date.fromisoformat(d) for d in have), today - timedelta(days=KEEP_DAYS - 1))
    commits = status_commits()
    blobs = {}
    added = []
    day = first
    while day < today:
        if day.isoformat() not in have:
            row, _ = row_from_git(day, commits, shown, blobs)
            if row:
                rows.append(row)
                added.append(row["d"])
        day += timedelta(days=1)
    print("backfilled %d days%s" % (len(added), (": %s to %s" % (added[0], added[-1])) if added else ""))
    return rows


def settle_yesterday(rows, today, public):
    """Replace yesterday's stored row with the cards as they stood at the end of that day.

    A run writes only its own day, so a card published after a day's last run was missing from
    that day for good. A day with no stored row is left to --backfill."""
    day = date.fromisoformat(today) - timedelta(days=1)
    key = day.isoformat()
    if not any(r["d"] == key for r in rows):
        return rows
    try:
        row, unreadable = row_from_git(day, status_commits(), shown_projects(rows) & public, {})
    except (OSError, subprocess.CalledProcessError) as e:
        print("%s: git could not be read, so the stored row stays as it was (%s)" % (key, e))
        return rows
    if row is None:
        print("%s: git holds no readable status card from by the end of that day, so the stored row stays as it was" % key)
        return rows
    for line in keep_unread(row, unreadable, rows):
        print(line)
    return [row if r["d"] == key else r for r in rows]


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--backfill", action="store_true", help="fill every missing day from git history")
    args = ap.parse_args()
    old = load()
    rows = [dict(r) for r in old]
    said = []
    if args.backfill:
        if not rows:
            sys.exit("backfill needs an existing series to know which projects it shows")
        rows = backfill(rows)
    else:
        public = public_projects()
        row, unreadable = today_row(public)
        if not row["projects"]:
            sys.exit("no readable status cards under status/data; leaving the series untouched")
        said = keep_unread(row, unreadable, rows)
        rows = settle_yesterday([r for r in rows if r["d"] != row["d"]] + [row], row["d"], public)
    save(rows, old)
    if said:
        sys.exit("\n".join(said))


if __name__ == "__main__":
    main()
