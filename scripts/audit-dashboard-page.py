# -*- coding: utf-8 -*-
"""audit-dashboard-page.py: compare what the live pages show (the capture written by
scripts/audit-dashboard-page.mjs) with the feeds they read and with the canonical status
files behind the feeds. Writes docs/DASHBOARD_AUDIT-<date>.md, or DASHBOARD_AUDIT_LOCAL-<date>.md
for a capture of a local copy. Exit 1 when any row fails.
Importing it reads and fetches nothing, so the self-test can call its parts.

   node scripts/audit-dashboard-page.mjs scripts/.audit-capture.json
   python scripts/audit-dashboard-page.py scripts/.audit-capture.json
"""
import glob, importlib.util, io, json, math, os, re, subprocess, sys, urllib.request
from datetime import date, datetime, timezone, timedelta
from decimal import Decimal, ROUND_HALF_UP

SITE = "https://yesandeverything.com"
WORKER = "https://usage.yesandeverything.com"
CANON = r"X:\PortfolioOps\status\data"
REPOS = {"Agents": r"X:\YesAndAgents", "Apothecary": r"X:\YesAndApothecary", "Budget": r"X:\YesAndBudget", "Cattery": r"X:\YesAndCattery",
         "Chains": r"X:\YesAndChains", "Everything": r"X:\YesAndEverything", "Gnosis": r"X:\YesAndGnosis", "Hordes": r"X:\HereBeHordes",
         "Rising": r"X:\BrackishRising"}
REGISTRY = r"X:\YesAndEverything\data\projects.json"


def display_names(reg):
    """Each project's identifier against the name a page shows for it, from the registry."""
    return {p["id"]: p["displayName"] for p in reg.get("projects") or [] if p.get("displayName")}


def fetch(url):
    req = urllib.request.Request(url + ("&" if "?" in url else "?") + "audit=1", headers={"Cache-Control": "no-cache", "User-Agent": "Mozilla/5.0 audit-dashboard-page"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode("utf-8"))


def load(p):
    with io.open(p, encoding="utf-8") as f:
        return json.load(f)


def to_fixed(n, places):
    # JavaScript's toFixed, which every page formats with: the exact value of the double,
    # a tie going to the larger number. Python's "%.0f" sends a tie to the even neighbour,
    # so Apothecary's all-time cost of exactly 1216.5 printed $1216 here and $1217 on the
    # page (2026-11-20).
    return str(Decimal(n).quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP))


def fmt_tok(n):
    if n is None:
        return "0"
    if n >= 1e9:
        return to_fixed(n / 1e9, 2) + "B"
    if n >= 1e6:
        return to_fixed(n / 1e6, 2) + "M"
    if n >= 1e3:
        return to_fixed(n / 1e3, 1) + "k"
    return str(math.floor(n + 0.5))


def fmt_usd(n):
    n = n or 0
    # fmtUSD in dashboard/index.html: whole dollars with a comma at each thousand from 100 up
    return "$" + ("{:,}".format(int(to_fixed(n, 0))) if n >= 100 else to_fixed(n, 2))


def total_tok(r):
    return (r.get("input") or 0) + (r.get("cacheRead") or 0) + (r.get("cacheWrite") or 0) + (r.get("output") or 0)


def central(utc):
    """Central time for a UTC moment, by the US rule since 2007: UTC-5 from the second Sunday
    of March at 08:00 UTC to the first Sunday of November at 07:00 UTC, UTC-6 otherwise. This
    subtracted five hours all year, so from November to March a run between 23:00 and
    midnight Central judged every "today" row against tomorrow (review of 2026-11-21)."""
    start = datetime(utc.year, 3, 8, 8, tzinfo=timezone.utc)
    start += timedelta(days=(6 - start.weekday()) % 7)
    end = datetime(utc.year, 11, 1, 7, tzinfo=timezone.utc)
    end += timedelta(days=(6 - end.weekday()) % 7)
    return utc + (timedelta(hours=-5) if start <= utc < end else timedelta(hours=-6))


rows = []


def row(surface, item, shown, expected, ok=None, note=""):
    if ok is None:
        ok = str(shown).strip() == str(expected).strip()
    rows.append((surface, item, str(shown), str(expected), bool(ok), note))


# ---------- layer 1: canonical -> feeds ----------
# Canonical is written on the collecting machine (kane-pc), by the releases, lanes and sweeps
# that run there, and its collector state file marks it. On any other machine canonical is
# the last commit, and the sweeps commit twice a day, at 01:00 and 13:00. A release written
# on the collecting machine since then is in the feed but not in the copy here. Brackish
# Rising shipped 0.98.1 at 14:25 on 2026-11-20, and the copy here read 0.97.37 until the
# next sweep. Judged against that snapshot, a correct feed failed.
#
# So off the collecting machine, each block (release, audit, barRaise) whose feed timestamp
# is newer than the copy here is checked against the feed instead, under one row saying so.
# A block whose copy here is as new or newer stays strict, which is how a stale feed fails
# (Everything's audit block on 2026-11-20, three hours behind canonical). On the collecting
# machine every block is strict, since a feed ahead of canonical there means a writer
# bypassed canonical.
ON_COLLECTOR = os.path.exists(r"X:\YesAndEverything\dashboard\data\.usage-state.json")


def stamp(x):
    try:
        t = datetime.fromisoformat(str(x).replace("Z", "+00:00"))
    except ValueError:
        return None
    # A stamp written without a zone is read as UTC, so it compares instead of raising.
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def block_stamp(d, block):
    if block == "release":
        # The release fields only. Agents' generatedAt is its tunnel heartbeat, refreshed every
        # few hours, and counted here it marked the whole release block "behind" and waved its
        # version, release date, tree state, completion and milestone past canonical
        # (review of 2026-11-21).
        vals = [d.get(k) for k in ("lastReleaseAt", "lastCommitAt")]
    else:
        vals = [(d.get(block) or {}).get("latestReportAt")]
    got = [t for t in (stamp(v) for v in vals if v) if t]
    return max(got) if got else None


def repo_names(repo, v):
    # A clone here can trail its upstream: the Gnosis clone sat 45 commits behind on 2026-11-20
    # and failed a version that was released and pushed, and a release cut from a worktree or the
    # second computer lands on the upstream first. So the upstream's history and version files
    # count too, after a fetch, on every machine.
    refs = ["HEAD"]
    subprocess.call(["git", "-C", repo, "fetch", "-q"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
    if subprocess.call(["git", "-C", repo, "rev-parse", "-q", "--verify", "@{u}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) == 0:
        refs.append("@{u}")
    # Any commit subject that names the version counts, however far back. The last 40 subjects
    # were the window until 2026-12-10, and a run of automated commits pushed a release subject
    # out of it within hours, so the live check read red on versions that were shipped.
    log = subprocess.check_output(["git", "-C", repo, "log", "-1", "--fixed-strings", "--grep=" + v, "--format=%s"] + refs, text=True, encoding="utf-8", errors="replace")
    if v in log:
        return True
    if re.fullmatch(r"[0-9a-f]{7,12}", v) and subprocess.call(["git", "-C", repo, "cat-file", "-e", v], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) == 0:
        return True
    for cand in ("PROJECT_SPEC.md", "package.json", "project.godot", "index.html"):
        fp = os.path.join(repo, cand)
        if os.path.exists(fp) and v in io.open(fp, encoding="utf-8", errors="replace").read():
            return True
        if "@{u}" in refs:
            up = subprocess.run(["git", "-C", repo, "show", "@{u}:" + cand], capture_output=True, text=True, encoding="utf-8", errors="replace")
            if up.returncode == 0 and v in up.stdout:
                return True
    # A version file stamped with this version and then stamped again by the next release still
    # names it in its history: Gnosis writes its pill into PROJECT_SPEC.md and never into a
    # commit subject, so the next release erased the only current mention.
    for cand in ("PROJECT_SPEC.md", "package.json", "project.godot"):
        hit = subprocess.run(["git", "-C", repo, "log", "-1", "--format=%h", "-S", v] + refs + ["--", cand], capture_output=True, text=True, encoding="utf-8", errors="replace")
        if hit.returncode == 0 and hit.stdout.strip():
            return True
    return False


def ms(x):
    m = x.get("milestone")
    return m.get("label") if isinstance(m, dict) else m


def feed_rows(usage, statuses, constellation, pages, local_text):
    """Canonical against the feeds, and each version against its repository. Returns the projects
    whose clone is not on this machine."""
    unchecked = []
    canon = {}
    for p in sorted(glob.glob(os.path.join(CANON, "*.json"))):
        d = load(p)
        if isinstance(d, dict) and d.get("project"):
            canon[d["project"]] = d
    for pid, c in sorted(canon.items()):
        if c.get("private"):
            row("feed", pid + " withheld", "absent" if pid not in statuses else "PRESENT", "absent", pid not in statuses, "private: true stays off the public bundle")
            continue
        s = statuses.get(pid)
        g = pages.get(pid)
        if not s:
            row("feed", pid + " in statuses.json", "missing", "present", False)
            continue
        ref = {}
        for block in ("release", "audit", "barRaise"):
            here, live = block_stamp(c, block), block_stamp(s, block)
            behind = not ON_COLLECTOR and here is not None and live is not None and live > here
            ref[block] = s if behind else c
            if behind:
                # The sweep commits canonical every day, so a write older than a day and a half
                # should be in the copy here. Past that, a sweep missed it or this clone is unpulled.
                lag_h = (datetime.now(timezone.utc) - live).total_seconds() / 3600
                row("feed", "%s %s: canonical here behind the feed" % (pid, block), "behind, %s here, %s live" % (here.isoformat(), live.isoformat()),
                    "a feed write under 36 hours old", lag_h < 36,
                    "written on the collecting machine since the last sweep, so checked against the feed here; strict on the collecting machine")
        br = c.get("barRaise") or {}
        sb = s.get("barRaise") or {}
        if ref["release"] is c:
            for k in ("version", "lastReleaseAt", "workTreeClean", "stale"):
                row("feed", pid + " " + k, s.get(k), c.get(k))
            row("feed", pid + " completion", (s.get("completion") or {}).get("pct"), (c.get("completion") or {}).get("pct"))
            row("feed", pid + " milestone", ms(s), ms(c))
        if ref["barRaise"] is c:
            for k in ("actionsOpen", "actionsClosed", "health", "verdict"):
                row("feed", pid + " barRaise." + k, sb.get(k), br.get(k))
        if ref["audit"] is c:
            row("feed", pid + " audit findings", json.dumps((s.get("audit") or {}).get("findings"), sort_keys=True), json.dumps((c.get("audit") or {}).get("findings"), sort_keys=True))
        rb = ref["barRaise"].get("barRaise") or {}
        if g:
            row("pages copy", pid + " version", g.get("version"), ref["release"].get("version"))
            row("pages copy", pid + " actionsOpen", (g.get("barRaise") or {}).get("actionsOpen"), rb.get("actionsOpen"))
            row("pages copy", pid + " health", (g.get("barRaise") or {}).get("health"), rb.get("health"))
            row("pages copy", pid + " actionsClosed", (g.get("barRaise") or {}).get("actionsClosed"), rb.get("actionsClosed"))
            row("pages copy", pid + " completion", (g.get("completion") or {}).get("pct"), (ref["release"].get("completion") or {}).get("pct"))
            row("pages copy", pid + " milestone", ms(g), ms(ref["release"]))
            for k in ("workTreeClean", "stale"):
                row("pages copy", pid + " " + k, g.get(k), ref["release"].get(k))
            row("pages copy", pid + " verdict", (g.get("barRaise") or {}).get("verdict"), rb.get("verdict"))
            row("pages copy", pid + " audit", json.dumps((g.get("audit") or {}).get("findings"), sort_keys=True), json.dumps((ref["audit"].get("audit") or {}).get("findings"), sort_keys=True))
        else:
            row("pages copy", pid + " served", "404", "200", False)
        repo = REPOS.get(pid)
        if repo and not os.path.isdir(repo):
            unchecked.append(pid)  # named in the report, so the skip is not silent
        if repo and os.path.isdir(repo):
            v = str(ref["release"].get("version") or "").lstrip("v")
            try:
                hit = bool(v) and repo_names(repo, v)
                row("repo", pid + " version " + v + " named in the repo", "yes" if hit else "no", "yes", hit, "a commit subject or the version source, here or upstream")
                # Everything's version is a commit of the hub, and write-dashboard-status.ps1 names the
                # newest one whose subject is on none of the skip prefixes in
                # everything-version-skip.json (status publishes, Apothecary's mirror, the bot's data
                # sync). hub_version.py reads the same file, so the row and the writer hold one rule.
                if pid == "Everything" and hit:
                    _hs = importlib.util.spec_from_file_location("hub_version", os.path.join(os.path.dirname(os.path.abspath(__file__)), "hub_version.py"))
                    _hv = importlib.util.module_from_spec(_hs)
                    _hs.loader.exec_module(_hv)
                    try:
                        _pre = _hv.prefixes()
                    except (OSError, ValueError, KeyError) as e:
                        _pre = None
                        row("repo", "Everything version skip list", "unreadable: %s" % e, "readable", False, "scripts/everything-version-skip.json")
                    if _pre is not None:
                        pub = _hv.skipped(_hv.subject(repo, v), _pre)
                        row("repo", "Everything version " + v + " is a hub hand commit", "skipped subject" if pub else "hand commit",
                            "hand commit", not pub, "write-dashboard-status.ps1 skips the subjects in everything-version-skip.json")
                        # release.ps1 runs the writer again after its own push (2026-12-20), so the card
                        # names the newest hand commit. Before that it named the one before it, from
                        # each release until the next.
                        _newest = _hv.pick(repo)
                        row("repo", "Everything version is the newest hub hand commit", v, _newest[0] if _newest else "no hand commit",
                            None, "release.ps1 restamps the status after its push")
            except Exception as e:
                row("repo", pid + " version", "git failed: %s" % e, "readable", False)
    gen = datetime.strptime(usage["generatedAt"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    age_h = (datetime.now(timezone.utc) - gen).total_seconds() / 3600
    row("feed", "usage.json age (hours)", "%.1f" % age_h, "under 5.5", age_h < 5.5)
    # Held in the same reads as the worker feeds, so a collector run after the capture cannot
    # make the worker read as older than a local copy it was never compared with.
    local_usage = json.loads(local_text) if local_text else load(r"X:\YesAndEverything\dashboard\data\usage.json")
    # At or newer, the collector's own readback rule. On the collecting machine the local copy is
    # the run it just wrote. Anywhere else it is the last committed copy, which trails the worker
    # by up to four hours by design, so an equality test failed on every other machine. Only a
    # worker OLDER than the local copy means a key-value push failed, which is the freeze this
    # row exists to catch.
    local_gen = datetime.fromisoformat(local_usage["generatedAt"].replace("Z", "+00:00"))
    row("feed", "usage.json worker at or newer than local", usage["generatedAt"], "at or after " + local_usage["generatedAt"], gen >= local_gen, "an older worker means the key-value push failed")
    local_cn = load(os.path.join(CANON, "constellation.json"))
    row("feed", "constellation generatedAt pages vs canonical", constellation.get("generatedAt"), local_cn.get("generatedAt"))
    cn_age = (datetime.now(timezone.utc) - datetime.strptime(constellation["generatedAt"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)).days
    row("feed", "constellation age (days)", cn_age, "under 8", cn_age < 8)
    return unchecked


def action_open(a, statuses):
    """Whether a rollup action is still to do, by the rule of stillOpenActions on the dashboard and
    the status page. An action that names its finding is open only while the project lists that
    finding, open or parked. With no id, or no lists, it is done once the project has nothing open.
    An action with no project status always stays. A withheld one is never shown."""
    if a.get("redacted") or re.match(r"REDACTED\b", str(a.get("label") or "")):
        return False
    br = (statuses.get(a.get("project")) or {}).get("barRaise")
    if not br:
        return True
    lists = [br[k] for k in ("actions", "deferred") if isinstance(br.get(k), list)]
    if a.get("id") and lists:
        return any(isinstance(r, dict) and r.get("id") == a["id"] for rows in lists for r in rows)
    return br.get("actionsOpen") is None or br["actionsOpen"] > 0


def ver_text(v):
    # verText on the dashboard: a version number takes a "v" and a commit hash does not.
    return ("v" if re.match(r"\d+\.\d", str(v)) else "") + str(v)


def status_usage(lean, full, today):
    """The usage file the status page counts tokens today from, or None when it has none for
    today. The one-day file names its day. The full file counts only when it was generated on
    today's Central date: from midnight to the first sync it has no row for today, and the page
    then prints no tokens line instead of a zero."""
    if lean.get("day") == today:
        return lean
    at = stamp((full or {}).get("generatedAt") or "")
    return full if at and central(at.astimezone(timezone.utc)).strftime("%Y-%m-%d") == today else None


def tokens_row(pid, txt, src, today):
    mt = re.search(r"tokens today([\d.]+[Mk]?)", txt)
    if src is None:
        row("status page", pid + " tokens today", mt.group(1) if mt else "absent", "absent", note="no usage file for today yet")
        return
    u = (src.get("projects") or {}).get(pid)
    if not u:
        return
    tt = sum(total_tok(d) for d in u["daily"] or [] if d.get("d") == today) if "daily" in u else total_tok(u)
    exp = (to_fixed(tt / 1e6, 2) + "M") if tt >= 1e6 else ((to_fixed(tt / 1e3, 1) + "k") if tt >= 1e3 else str(tt))
    row("status page", pid + " tokens today", mt.group(1) if mt else "?", exp)


# ---------- the words the pages make of a status file ----------
def half_up_mean(vals):
    """The mean as Math.round prints it, or None with nothing to average."""
    return math.floor(sum(vals) / len(vals) + 0.5) if vals else None


def oldest_open(s, day):
    """oldestOpenOf in dashboard/index.html: whole Central days since the first sighting of the
    oldest open finding, or None when no finding carries a date."""
    ages = []
    for f in (s.get("barRaise") or {}).get("openFindings") or []:
        seen = str(f.get("firstSeen") or "")
        at = stamp(seen) if len(seen) > 10 else None
        seen = central(at.astimezone(timezone.utc)).strftime("%Y-%m-%d") if at else seen
        if re.match(r"^\d{4}-\d\d-\d\d$", seen):
            ages.append(max(0, (day - date.fromisoformat(seen)).days))
    return max(ages) if ages else None


def milestone_words(m, longest=None, keep=None):
    """fmtMilestone on both pages: the label up to its note, its id where the label does not open
    with it, then its status. A label over the longest is cut to keep letters at a word's end."""
    obj = isinstance(m, dict)
    label = (m.get("label") or m.get("name") or m.get("title") or m.get("id")) if obj else m
    s = re.sub(r"\s+", " ", str(label or "")).strip()
    s = re.sub(r"\.$", "", re.split(r";|\.(?= )| \(", s)[0].strip())
    if longest and len(s) > longest:
        s = re.sub(r"\s+\S*$", "", s[:keep]) + "..."
    if not s or not obj:
        return s

    def flat(x):
        return re.sub(r"[^a-z0-9]", "", str(x or "").lower())

    def words(x):
        return " " + re.sub(r"[^a-z0-9]+", " ", str(x or "").lower()).strip() + " "

    opens = not m.get("id") or flat(s).startswith(flat(m["id"]))
    said = not m.get("status") or words(m["status"]) in words(s)
    return ("" if opens else "%s: " % m["id"]) + s + ("" if said else " (%s)" % m["status"])


def gates_of(s):
    left = s.get("itemsLeft") or {}
    return left["count"] if left.get("count") is not None else left.get("gates")


def audit_total(s):
    found = (s.get("audit") or {}).get("findings") or {}
    return sum(found.get(k) or 0 for k in ("critical", "high", "medium", "low"))


def backlog_words(s):
    """backlogWords in dashboard/index.html, and whether the count is one milestone's rows alone."""
    b = s.get("backlog") if isinstance(s.get("backlog"), dict) else {}
    n = b["count"] if b.get("count") is not None else (s.get("itemsLeft") or {}).get("backlog")
    n, total = n or 0, b.get("totalOpen") or 0
    return ("%d of %d" % (n, total) if total > n else str(n) if n else ""), total > n


CHIP_KINDS = ("verdict", "milestone", "stalled", "to done", "found", "queued", "parked", "pushed today", "tree dirty")


def chip_kind(chip):
    """Which of a card's chips a text is, or None for one of the two service probes, which read a clock."""
    for word, kind in (("milestone", "milestone"), ("stalledsince", "stalled"), ("to done", "to done"), ("found", "found"), ("queued", "queued")):
        if chip.startswith(word):
            return kind
    if re.match(r"^\d+ parked$", chip):
        return "parked"
    if chip in ("pushed today", "tree dirty"):
        return chip
    return "verdict" if re.match(r"^[a-z-]+( \d+)?$", chip) else None


def card_chips(s, since, today):
    """The chips buildInner in dashboard/index.html draws on one project's card. The queue feed is
    private, so the queued chip holds the published backlog, or the word private."""
    br = s.get("barRaise") or {}
    out = {}
    if br.get("verdict"):
        out["verdict"] = br["verdict"] + (" %s" % br["health"] if br.get("health") is not None else "")
    label = milestone_words(s.get("milestone"), 32, 29)
    if label:
        out["milestone"] = "milestone" + label
    if since:
        out["stalled"] = "stalledsince " + since
    if gates_of(s):
        out["to done"] = "to done%d left" % gates_of(s)
    if br.get("actionsOpen") is not None:
        out["found"] = "found%d open" % br["actionsOpen"]
        if br.get("actionsClosed") is not None:
            out["found"] += " / %d closed" % br["actionsClosed"]
        if audit_total(s):
            out["found"] += " + %d audit" % audit_total(s)
    backlog = backlog_words(s)[0]
    out["queued"] = "queued" + (backlog + " backlog" if backlog else "private")
    if isinstance(br.get("deferred"), list) and br["deferred"]:
        out["parked"] = "%d parked" % len(br["deferred"])
    if day_words(s.get("lastReleaseAt")) == today:
        out["pushed today"] = "pushed today"
    if s.get("workTreeClean") is False:
        out["tree dirty"] = "tree dirty"
    return out


def list_rows(text, ids):
    """The lines under each project's name in one tab of the lists."""
    out, held = {}, None
    for line in str(text or "").split("\n"):
        if line in ids and line not in out:
            held = out[line] = []
        elif held is not None:
            held.append(line)
    return out


def done_words(s):
    """A project's row of the to done tab in one line, or None where the page draws no row."""
    pct = (s.get("completion") or {}).get("pct")
    items = (s.get("itemsLeft") or {}).get("items")
    items = items if isinstance(items, list) else []
    gates = gates_of(s)
    if pct is None and not milestone_words(s.get("milestone")) and not gates and not items:
        return None
    left = gates if gates is not None else len(items)
    return "%s, %s" % ("%s%% complete" % pct if pct is not None else "no percent",
                       "%d condition%s left" % (left, "" if left == 1 else "s") if left else "none left")


def day_words(iso):
    """fmtDate on the status page: a date alone as it is, a moment as its Central day."""
    if not iso or re.match(r"^\d{4}-\d\d-\d\d$", str(iso)):
        return iso or None
    at = stamp(iso)
    return central(at.astimezone(timezone.utc)).strftime("%Y-%m-%d") if at else str(iso)


# ---------- layer 2: feeds -> dashboard page ----------
def dashboard_rows(cap, usage, statuses, constellation, backfill, reg, trend):
    """Judge the captured dashboard against the feeds it is handed. Fetches nothing, so
    scripts/audit-dashboard-page.selftest.mjs runs it on a capture of its own. Returns the
    capture's Central day and the rollup actions still open, which the status page rows use."""
    # retired projects stay in the totals but off the live roster (the core legend and the found list)
    roster = reg.get("projects") or []
    names_shown = display_names(reg)
    RETIRED = set(p["id"] for p in roster if p.get("retired"))
    live_ids = [p["id"] for p in roster if not p.get("retired")]
    captured = datetime.strptime(cap["capturedAt"][:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
    gen = datetime.strptime(usage["generatedAt"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    D = cap["dashboard"]
    # refreshFailed() writes the banner and keeps the held figures, so every other row can still
    # match a page that is telling the reader its feeds did not arrive. refreshWorked() empties it.
    banner = D.get("errorBanner")
    row("dashboard", "error banner", "not captured" if banner is None else " ".join(str(banner).split()), "", note="empty while the feeds arrive")
    # The Central day of the capture, which is the day the page itself was reading.
    today_c = central(captured)
    today = today_c.strftime("%Y-%m-%d")
    yester = (today_c.date() - timedelta(days=1)).isoformat()
    withheld = set(usage.get("dailyCurvesWithheld") or [])
    # dayPending in dashboard/index.html: until the first collection of the Central day the feed
    # holds nothing for today, and the page prints two hyphens where a figure for it would stand.
    pending = central(gen).strftime("%Y-%m-%d") < today

    def of_today(figure):
        return "--" if pending else figure

    # stoppedWords in dashboard/index.html: nothing reviews or audits a retired or paused project
    # any more, so its last verdict and its last audit count are in no figure over every project.
    flagged = set(p["id"] for p in roster if p.get("stalled"))

    def stopped(pid):
        return pid in RETIRED or pid in flagged or bool(((statuses.get(pid) or {}).get("paused") or {}).get("since"))

    t_tok = t_cost = y_tok = a_tok = a_cost = 0
    sessions = 0
    per_today = {}
    for pid, u in usage["projects"].items():
        for d in u.get("daily") or []:
            if d.get("d") == today:
                t_tok += total_tok(d)
                t_cost += d.get("costUSD") or 0
                per_today[pid] = per_today.get(pid, 0) + total_tok(d)
            if d.get("d") == yester:
                y_tok += total_tok(d)
        at = u.get("allTime") or {}
        a_tok += total_tok(at)
        a_cost += at.get("costUSD") or 0
        sessions += u.get("sessions") or 0
    bf = backfill.get("totals") or {}
    cell = [t.split("\n")[0] for t in D["totals"]]
    row("dashboard", "tokens today", cell[0], of_today(fmt_tok(t_tok) + "tok"))
    row("dashboard", "cost today", cell[1], of_today(fmt_usd(t_cost) + "est"))
    # The page prints "--" when yesterday has no tokens, and Math.round sends a half up. The arrow
    # is the sign: up at zero or more, down below it.
    pct = None if y_tok <= 0 or pending else math.floor((t_tok - y_tok) / y_tok * 100 + 0.5)
    delta = "--" if pct is None else "%s%d%%" % ("\u25b2" if pct >= 0 else "\u25bc", abs(pct))
    row("dashboard", "vs yesterday (percent)", re.sub(r"\s", "", cell[2]), delta)
    row("dashboard", "all-time tokens", cell[3], fmt_tok(a_tok + (bf.get("estTokens") or 0)) + "tok est")
    row("dashboard", "all-time cost", cell[4], fmt_usd(a_cost + (bf.get("estCostUSD") or 0)) + "est")
    row("dashboard", "burn rate today", cell[5], of_today("$%s/1M" % to_fixed(t_cost / (t_tok / 1000000), 2) if t_tok else "--"))
    open_sum = sum((s.get("barRaise") or {}).get("actionsOpen") or 0 for s in statuses.values())
    row("dashboard", "review actions open", cell[6], "%dopen" % open_sum)
    # The page floors the age into one unit, as fmtAgo in dashboard/index.html does: seconds,
    # minutes under an hour, hours under a day, then days. This row read minutes only, so a
    # collection more than an hour old failed as "1h ago" against "88m ago" (2026-11-20).
    def ago_text(sec):
        sec = int(sec)
        if sec < 60:
            return "%ds ago" % sec
        if sec < 3600:
            return "%dm ago" % (sec // 60)
        if sec < 86400:
            return "%dh ago" % (sec // 3600)
        return "%dd ago" % (sec // 86400)


    age_at_capture_s = (captured - gen).total_seconds()
    ma = re.match(r"^(\d+)([smhd]) ago", cell[7])
    ok_age = False
    if ma:
        unit = {"s": 1, "m": 60, "h": 3600, "d": 86400}[ma.group(2)]
        ok_age = int(ma.group(1)) * unit - 180 <= age_at_capture_s < (int(ma.group(1)) + 1) * unit + 180
    row("dashboard", "last collected", cell[7], ago_text(age_at_capture_s), ok_age, "age at capture time, within three minutes of the unit shown")
    row("dashboard", "band health", D["band"]["health"].replace("\n", ""), "%s/100" % constellation.get("portfolioHealth"))
    row("dashboard", "band verdict", D["band"]["verdict"].lower(), constellation.get("portfolioVerdict"))
    # As liveRollupCounts in dashboard/index.html counts: a row with a date alone against the
    # rollup's Central day, a row with a time against the moment, and "closed" as a fourth key.
    def utc_moment(s):
        t = datetime.fromisoformat(re.sub(r"\.\d+", "", s).replace("Z", "+00:00"))
        return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


    since = utc_moment(constellation["generatedAt"])
    since_day = central(since).strftime("%Y-%m-%d")
    closed_since = 0
    for name in constellation.get("projects") or []:
        s = statuses.get(name)
        if not s or not s.get("barRaise"):
            continue
        for r in (s["barRaise"].get("closedLog") or []):
            when = str(r.get("date") or r.get("at") or r.get("closedAt") or r.get("closed") or "")
            if not re.match(r"\d{4}-\d\d-\d\d", when):
                continue
            after = utc_moment(when) > since if len(when) > 10 else when > since_day
            if after:
                closed_since += len(r["ids"]) if isinstance(r.get("ids"), list) else 1
    row("dashboard", "band open / closed", D["band"]["sub"], "%d open / %d closed" % (open_sum, closed_since))
    closed_sum = sum((s.get("barRaise") or {}).get("actionsClosed") or 0 for s in statuses.values() if (s.get("barRaise") or {}).get("actionsClosed") is not None)
    audit_sum = 0
    for pid, s in statuses.items():
        if not stopped(pid):
            audit_sum += audit_total(s)
    stale_sum = sum(1 for s in statuses.values() if s.get("stale") is True)
    nums = {n.split("\n")[1].lower(): n.split("\n")[0] for n in D["band"]["nums"] if "\n" in n}
    # auditFor in dashboard/index.html: a count from a running project whose last audit is more than
    # two Central days old, or has no date, says so in its label.
    dated = [day_words((s.get("audit") or {}).get("latestReportAt")) for pid, s in statuses.items()
             if not stopped(pid) and (s.get("audit") or {}).get("findings") is not None]
    lags = [(today_c.date() - date.fromisoformat(d)).days for d in dated if d and re.match(r"^\d{4}-\d\d-\d\d$", d)]
    late = "%dd old" % max(lags) if lags and max(lags) > 2 else "undated" if len(lags) < len(dated) else ""
    audit_label = next((k for k in nums if re.match(r"^audit(,|$)", k)), None)
    row("dashboard", "band closed", nums.get("closed"), str(closed_sum))
    ages = [a for a in (oldest_open(s, today_c.date()) for s in statuses.values()) if a is not None]
    oldest = "%dd" % max(ages) if ages else "absent"
    row("dashboard", "band oldest open", nums.get("oldest open") or "absent", oldest)
    row("dashboard", "band audit", nums.get(audit_label), str(audit_sum))
    row("dashboard", "band audit label", audit_label or "absent", "audit" + (", " + late if late else ""), note="its age stands in it once an audit is late")
    row("dashboard", "band stale", nums.get("stale"), str(stale_sum))
    open_actions = [a for a in constellation.get("topActions") or [] if action_open(a, statuses)]
    row("dashboard", "band actions shown", len(D["band"]["actions"]), min(3, len(open_actions)))
    for a in D["band"]["actions"]:
        lbl = a.split("\n")[-1][:50]
        row("dashboard", "band action still open: " + lbl[:40], "shown", "open", any(lbl in (x.get("label") or "") for x in open_actions))
    # The chips name projects under their two titles, and the button to the whole rollup stands in
    # the same box whenever there is a summary to open.
    risk = []
    for title, key in (("at risk", "atRiskProjects"), ("stalled", "stalledProjects")):
        if constellation.get(key):
            risk += [title] + list(constellation[key])
    if constellation.get("summary"):
        risk.append("full rollup")
    shown_risk = " ".join(str(D["band"].get("risk") or "").split())
    row("dashboard", "band risk", shown_risk or "none", " ".join(risk) or "none",
        re.sub(r"\s", "", shown_risk).lower() == re.sub(r"\s", "", "".join(risk)).lower(), "at risk and stalled in constellation.json")
    legend_read = []
    for line in D["legend"] or []:
        m = re.match(r"^(\S+) (private|--|(\S+) · (\d+)%)$", line)
        if not m:
            continue
        pid = m.group(1)
        legend_read.append(pid)
        if pid in withheld:
            row("dashboard", "legend " + pid, m.group(2), "private")
            continue
        tok = per_today.get(pid, 0)
        # coreRows in dashboard/index.html: the live roster has the legend's rows, and a retired
        # project's use today is one more row of the ring, so a share is of every project in the registry
        core_tok = sum(v for k, v in per_today.items() if k in live_ids or k in RETIRED)
        row("dashboard", "legend " + pid, m.group(2), of_today("%s · %d%%" % (fmt_tok(tok), math.floor(tok / core_tok * 100 + 0.5) if core_tok else 0)))
    # Coverage for the legend, the radar, and the strip, as for the spotlight cards below: a line
    # that stops matching fails here instead of dropping its row. Expected names follow the page.
    row("dashboard", "legend names read", ", ".join(sorted(legend_read)), ", ".join(sorted(live_ids)), note="the live roster in data/projects.json")
    rad = D["radar"] or ""
    # radarVals in dashboard/index.html: every project that publishes a status, bar this site,
    # retired ones included, in registry order.
    axes = [p["id"] for p in roster if p["id"] != "Everything" and not p.get("usageOnly")]
    rad_lines = set(l.strip() for l in rad.split("\n"))
    row("dashboard", "radar names read", ", ".join(p["id"] for p in roster if p["id"] in rad_lines), ", ".join(axes))
    names = [n for n in axes if n in rad_lines]
    nums_r = re.findall(r"^(\d+)$", rad, re.M)
    # radarVals and VERDICT_APPROX: a verdict stands in for a score no card gives, and a project
    # with neither prints two hyphens and is left out of the one in the middle. A 0 is a score.
    approx = {"working": 90, "healthy": 87, "in-progress": 70, "needs-attention": 55, "at-risk": 57, "stalled": 40}
    scores = {}
    for n in axes:
        s = statuses.get(n) or {}
        pct = (s.get("completion") or {}).get("pct")
        scores[n] = approx.get((s.get("barRaise") or {}).get("verdict")) if pct is None else pct
    printed = [n for n in names if scores[n] is not None]
    for i, n in enumerate(printed):
        row("dashboard", "radar completion " + n, nums_r[i] if i < len(nums_r) else "?", scores[n])
    centre = half_up_mean([v for v in scores.values() if v is not None])
    mr = re.search(r"^(\d+%)$", rad, re.M)
    row("dashboard", "radar mean", mr.group(1) if mr else "absent", "absent" if centre is None else "%d%%" % centre)
    wheel_seen = []  # (position, name) of every card read
    # The "7d · 30d" sums under a card's curve. They counted uncached input and output only, while
    # today counts cache reads and writes too, so All Projects read "today 78.17M" over "7d 13.20M"
    # (2026-12-16). Recomputed the page's way: the thirty Central days ending today, the registered
    # projects for All Projects, and a backfill estimate folded into its day.
    REGISTERED = set(p["id"] for p in roster)
    day_keys = [(today_c.date() - timedelta(days=i)).isoformat() for i in range(30)]


    def window_sums(scope, money=False):
        per = {}
        for pid, u in usage["projects"].items():
            if scope == "ALL" and (pid == "unattributed" or pid not in REGISTERED):
                continue
            if scope != "ALL" and pid != scope:
                continue
            for d in u.get("daily") or []:
                per[d.get("d")] = per.get(d.get("d"), 0) + ((d.get("costUSD") or 0) if money else total_tok(d))
        est = (backfill.get("totals") or {}) if scope == "ALL" else ((backfill.get("projects") or {}).get(scope) or {})
        for e in est.get("perDay") or []:
            per[e.get("d")] = per.get(e.get("d"), 0) + (e.get("cost" if money else "tok") or 0)
        return sum(per.get(k, 0) for k in day_keys[:7]), sum(per.get(k, 0) for k in day_keys)


    def sums_row(label, scope, t):
        ms = re.search(r"7d (\S+) · 30d (\S+)", t)
        s7, s30 = window_sums(scope)
        row("dashboard", "spotlight %s 7d and 30d sums" % label, (ms.group(1) + " " + ms.group(2)) if ms else "absent",
            fmt_tok(s7) + " " + fmt_tok(s30), note="every token the day's figure counts, cache reads and writes included")

    # The core's centre and the chart's spoken label in each of the four views, as coreRows,
    # flowLabel and buildHealth in dashboard/index.html work them out. A view the capture could not
    # open has no entry, and both its rows fail.
    views = D.get("views") or {}

    def core_today(count):
        return sum(count(d) for pid, u in usage["projects"].items() if pid in REGISTERED for d in u.get("daily") or [] if d.get("d") == today)

    def chart_sums(chart, money):
        ms = re.search(r"7 days (\S+?)(?: tokens)?, 30 days (\S+?)(?: tokens)?, busiest", chart)
        s7, s30 = window_sums("ALL", money)
        shown = (ms.group(1) + " " + ms.group(2)) if ms else ("no use recorded" if "no use recorded" in chart else "absent")
        fmt = fmt_usd if money else fmt_tok
        return shown, (fmt(s7) + " " + fmt(s30)) if s30 else "no use recorded"

    def card_entry(s):
        """One project's card in the shape of a row of health-trend.json."""
        br = s.get("barRaise") or {}
        return {"open": br.get("actionsOpen"), "closed": br.get("actionsClosed"), "health": br.get("health"),
                "oldestOpen": oldest_open(s, today_c.date()), "audit": audit_total(s)}

    def chart_health(chart):
        ms = re.search(r"latest (.*); peak ", chart)
        shown = ms.group(1) if ms else "absent"
        days = [r for r in ((trend or {}).get("rows") or []) if r.get("projects") and r["d"] <= today]
        # trendSeries in dashboard/index.html draws the project cards as the newest point, because the
        # file's own row for today is hours behind them. It keeps the file's last row of the thirty
        # days with no card in, or with one missing, whose sum would fall short.
        lacking = [p["id"] for p in roster if not p.get("usageOnly") and statuses.get(p["id"]) is None]
        scored = [] if lacking else [s for s in statuses.values() if s.get("barRaise")]
        if not days or not (scored or days[-1]["d"] in day_keys):
            return shown, "absent"
        shown_day, last = (today, dict((pid, card_entry(s)) for pid, s in statuses.items())) if scored else (days[-1]["d"], days[-1]["projects"])
        found = sum(v.get("open") or 0 for v in last.values())
        closed = sum(v.get("closed") or 0 for v in last.values())
        health = [v["health"] for v in last.values() if v.get("health") is not None]
        oldest = max(v.get("oldestOpen") or 0 for v in last.values())
        audited = sum(v.get("audit") or 0 for pid, v in last.items() if not stopped(pid))
        bits = ["%d open" % found]
        if closed:
            bits.append("%d closed" % closed)
        if health:
            bits.append("health %d" % math.floor(sum(health) / len(health) + 0.5))
        if oldest:
            bits.append("oldest %dd" % oldest)
        if audited:
            bits.append("%d from the nightly audit" % audited)
        return shown, "%s: %s" % (shown_day, ", ".join(bits))

    live_open = sum((statuses.get(pid, {}).get("barRaise") or {}).get("actionsOpen") or 0 for pid in live_ids)
    for v, centre in (("flow", of_today(fmt_tok(core_today(total_tok)))),
                      ("cost", of_today(fmt_usd(core_today(lambda d: d.get("costUSD") or 0)))),
                      ("cache", of_today(fmt_tok(core_today(lambda d: (d.get("cacheRead") or 0) + (d.get("cacheWrite") or 0))))),
                      ("health", fmt_tok(live_open))):
        seen = views.get(v) or {}
        row("dashboard", "core centre, %s view" % v, seen.get("centre") or "not captured", centre)
        shown, expected = chart_health(seen.get("chart") or "") if v == "health" else chart_sums(seen.get("chart") or "", v == "cost")
        row("dashboard", "chart label, %s view" % v, shown, expected)
    for sp in D["spotlights"]:
        t = sp["text"]
        h = sp.get("head")
        if h:
            disp, shown_ver = (h.get("name") or "").strip(), h.get("version") or ""
            pm = re.match(r"^(\d+) / (\d+)$", (h.get("pos") or "").strip())
            if pm:
                wheel_seen.append((int(pm.group(1)), disp))
        else:
            # A capture from before the header fields. Any wheel length, and a commit-hash version
            # as Everything carries; this pattern read "/ 14", so once the wheel held 13 cards
            # every spotlight row was skipped without a word (found 2026-11-20).
            m = re.search(r"^(.*?)(v(?:v?\d[\w.]*|[0-9a-f]{7,12}))?↗?▶?(\d+) / (\d+)\n", t, re.M)
            if not m:
                continue
            disp, shown_ver = m.group(1).strip(), m.group(2) or ""
            wheel_seen.append((int(m.group(3)), disp))
        pid = next((k for k, v in names_shown.items() if v == disp), None)
        if disp == "All Projects":
            mm = re.search(r"today (\S+)(?: \((\$[\d.,]+)\))? / all-time (\S+) \((\$[\d.,]+)\) / (\d+) transcripts", t)
            got = mm.groups() if mm else ("?",) * 5
            row("dashboard", "spotlight ALL today", " ".join(x for x in got[:2] if x), of_today(fmt_tok(t_tok) + " " + fmt_usd(t_cost)))
            row("dashboard", "spotlight ALL all-time", got[2] + " " + got[3], fmt_tok(a_tok + (bf.get("estTokens") or 0)) + " " + fmt_usd(a_cost + (bf.get("estCostUSD") or 0)))
            row("dashboard", "spotlight ALL transcripts", got[4], sessions)
            sums_row("ALL", "ALL", t)
            # Both means take in every registered project that publishes the figure, stopped ones too.
            cards = [statuses.get(p["id"]) or {} for p in roster]
            built = half_up_mean([v for v in ((s.get("completion") or {}).get("pct") for s in cards) if v is not None])
            well = half_up_mean([v for v in ((s.get("barRaise") or {}).get("health") for s in cards) if v is not None])
            for item, label, expected in (("mean complete", "MEAN COMPLETE", None if built is None else "%d%%" % built),
                                          ("mean health", "MEAN HEALTH", well), ("oldest finding", "OLDEST FINDING", oldest)):
                mg = re.search(r"^(\d+[%%d]?)\n%s$" % label, t, re.M)
                row("dashboard", "spotlight ALL " + item, mg.group(1) if mg else "absent", "absent" if expected is None else expected)
            continue
        if not pid:
            row("dashboard", "spotlight unknown card", disp, "known", False)
            continue
        u = usage["projects"].get(pid) or {}
        at = u.get("allTime") or {}
        bfp = (backfill.get("projects") or {}).get(pid) or {}
        if pid in withheld:
            row("dashboard", "spotlight %s today" % pid, "private" if "today private" in t else "number", "private")
        else:
            mm = re.search(r"today (\S+)(?: \((\$[\d.,]+)\))? /", t)
            cost = sum((d.get("costUSD") or 0) for d in (u.get("daily") or []) if d.get("d") == today)
            row("dashboard", "spotlight %s today" % pid, " ".join(x for x in mm.groups() if x) if mm else "?", of_today(fmt_tok(per_today.get(pid, 0)) + " " + fmt_usd(cost)))
            sums_row(pid, pid, t)
        mm = re.search(r"all-time (\S+) \((\$[\d.,]+)\)(?: / (\d+) transcripts)?", t)
        row("dashboard", "spotlight %s all-time" % pid, mm.group(1) + " " + mm.group(2) if mm else "?", fmt_tok(total_tok(at) + (bfp.get("estTokens") or 0)) + " " + fmt_usd((at.get("costUSD") or 0) + (bfp.get("estCostUSD") or 0)))
        # the page prints a count of transcripts only when there are any
        row("dashboard", "spotlight %s transcripts" % pid, (mm.group(3) or "none") if mm else "?", u.get("sessions") or "none")
        s = statuses.get(pid)
        if s:
            row("dashboard", "spotlight %s version" % pid, shown_ver.lstrip("v"), str(s.get("version") or "").lstrip("v"))
            if h:
                row("dashboard", "spotlight %s stale badge" % pid, "shown" if h.get("stale") else "none", "shown" if s.get("stale") is True else "none")
            mc = re.search(r"(\d+)%\nCOMPLETE", t)
            mh = re.search(r"(\d+)\nHEALTH", t)
            if s.get("completion"):
                row("dashboard", "spotlight %s complete" % pid, mc.group(1) if mc else "?", s["completion"].get("pct"))
            br = s.get("barRaise") or {}
            if br.get("health") is not None:
                row("dashboard", "spotlight %s health" % pid, mh.group(1) if mh else "?", br["health"])
            since = (s.get("paused") or {}).get("since") or next((p.get("stalled") for p in roster if p["id"] == pid), None)
            want_chips = card_chips(s, since, today)
            for kind in CHIP_KINDS:
                shown_chips = [" ".join(c.split()) for c in sp["chips"] if chip_kind(c) == kind]
                row("dashboard", "spotlight %s %s chip" % (pid, kind), " | ".join(shown_chips) or "absent", want_chips.get(kind) or "absent")
    # Coverage, so a card that is not read fails instead of dropping its rows: a wheel that does
    # not turn reads one position many times, a project missing from the wheel leaves a name
    # out, and a header that does not parse leaves a position out (review of 2026-11-21).
    want_wheel = ["All Projects"] + [p.get("displayName") for p in roster if not p.get("retired")]
    row("dashboard", "spotlight wheel length", D.get("wheel"), len(want_wheel), note="the page's count against the live roster in data/projects.json")
    row("dashboard", "spotlight positions read", ",".join(str(p) for p, _n in sorted(wheel_seen)),
        ",".join(str(i) for i in range(1, len(want_wheel) + 1)), note="each card once")
    row("dashboard", "spotlight cards read", "; ".join(sorted(n for _p, n in wheel_seen)), "; ".join(sorted(want_wheel)))
    strip_read = []
    for mini in D["strip"] or []:
        parts = mini.split("\n")
        tag, val = parts[0], parts[1] if len(parts) > 1 else "?"
        strip_read.append(tag)
        pid = tag if tag in usage["projects"] else next((k for k, v in names_shown.items() if v == tag), tag)
        if pid == "All Projects":
            row("dashboard", "strip ALL", val, of_today(fmt_tok(t_tok)))
            continue
        row("dashboard", "strip " + pid, val, "private" if pid in withheld else of_today(fmt_tok(per_today.get(pid, 0))))
    row("dashboard", "strip names read", ", ".join(sorted(strip_read)), ", ".join(sorted(["All Projects"] + live_ids)), note="the live roster, and All Projects")
    bucket_txt = "\n".join(x["text"] for x in D["spotlights"] if "MEAN COMPLETE" in x["text"])
    verd, left_out = {}, 0
    for pid, s in statuses.items():
        v = (s.get("barRaise") or {}).get("verdict")
        if not v:
            continue
        if stopped(pid):
            left_out += 1
        verd[v] = verd.get(v, 0) + (0 if stopped(pid) else 1)
    # a verdict only stopped projects hold has no chip, and one chip counts the projects left out
    for v, n in sorted(verd.items()):
        mv = re.search(r"(\d+) %s(?![\w-])" % re.escape(v), bucket_txt)
        row("dashboard", "bucket " + v, mv.group(1) if mv else "absent", n or "absent")
    mo = re.search(r"(\d+) paused or retired", bucket_txt)
    row("dashboard", "bucket paused or retired", mo.group(1) if mo else "absent", left_out or "absent")
    gates = sum(gates_of(s) or 0 for s in statuses.values())
    mg = re.search(r"to done(\d+) left", bucket_txt)
    row("dashboard", "to done gates", mg.group(1) if mg else "?", gates)
    mf = re.search(r"found(\d+ open / \d+ closed(?: \+ \d+ audit)?)", bucket_txt)
    # the page leaves the audit part out when it counts none
    row("dashboard", "found line", mf.group(1) if mf else "?", "%d open / %d closed" % (open_sum, closed_sum) + (" + %d audit" % audit_sum if audit_sum else ""))
    backlog = 0
    for s in statuses.values():
        b = s.get("backlog")
        n = (b.get("count") if isinstance(b, dict) else b) or 0
        # as backlogTotalOf in dashboard/index.html: count can be one milestone's rows, totalOpen is all
        backlog += max(n, (b.get("totalOpen") if isinstance(b, dict) else 0) or 0)
    mb = re.search(r"\+ (\d+) backlog", bucket_txt)
    row("dashboard", "backlog", mb.group(1) if mb else "?", backlog)
    parked = sum(len(s["barRaise"]["deferred"]) for s in statuses.values() if isinstance((s.get("barRaise") or {}).get("deferred"), list))
    mp = re.search(r"(\d+) parked", bucket_txt)
    row("dashboard", "parked", mp.group(1) if mp else "0", parked, note="the queue feed is private, so only the status deferred lists count")
    for pid, s in statuses.items():
        if not s.get("version"):
            continue
        want = "%s %s" % (pid, ver_text(s["version"]))
        row("dashboard", "ticker " + pid, want if want in D["ticker"] else "missing", want)
    lt = str(D.get("listsTitle") or "").strip()
    row("dashboard", "lists scope", lt, "lists", lt.lower() == "lists", "no project filter, so the lists cover every project")
    for pid, s in statuses.items():
        br = s.get("barRaise") or {}
        if br.get("actionsOpen") is None or pid in RETIRED:
            continue
        exp = "%d open / %d closed" % (br.get("actionsOpen") or 0, br.get("actionsClosed") or 0)
        seg = D["lists"]["found"].split("\n" + pid + "\n")
        shown = len(seg) > 1 and exp in seg[1][:400]
        # The page draws a Found row only for a project with an open action, a parked finding or an
        # audit finding (buildListRow in dashboard/index.html returns null otherwise), so a project
        # with none of the three is right to be absent. Gnosis failed here on 2026-11-27 for exactly
        # that: 0 open, nothing parked, no audit findings.
        fnd = (s.get("audit") or {}).get("findings") or {}
        aud_total = sum(int(fnd.get(k) or 0) for k in ("critical", "high", "medium", "low"))
        parked = br.get("deferred") if isinstance(br.get("deferred"), list) else []
        listed = bool(br.get("actionsOpen")) or bool(parked) or aud_total > 0
        row("dashboard", "lists found " + pid, "present" if shown else "absent",
            "present" if listed else "absent", shown == listed, exp)
    # The other two tabs, project by project. The backlog rows follow the line that introduces them,
    # after whatever the queue feed gave.
    published = [p["id"] for p in roster if statuses.get(p["id"])]
    done_seen = list_rows(D["lists"].get("done"), published)
    queue_seen = list_rows(str(D["lists"].get("queue") or "").partition("\nbacklog, ")[2], published)
    for pid in published:
        s = statuses[pid]
        lines = done_seen.get(pid)
        if lines is None:
            shown = "absent"
        else:
            left = next((m.group(1) for m in (re.match(r"^(\d+ conditions? left), from ", x) for x in lines) if m), "none left")
            shown = "%s, %s" % (lines[0] if lines and re.match(r"^\d+% complete$", lines[0]) else "no percent", left)
        row("dashboard", "lists to done " + pid, shown, done_words(s) or "absent")
        words, part = backlog_words(s)
        items = (s.get("backlog") or {}).get("items") if isinstance(s.get("backlog"), dict) else None
        want = "%s in backlog%s" % (words or "0", ", the active milestone's rows" if part else "") if words or items else "absent"
        lines = queue_seen.get(pid)
        row("dashboard", "lists queued " + pid, "absent" if lines is None else (lines + [""])[0], want)
    return today, open_actions


# ---------- layer 2b: feeds -> status page ----------
STALE_DAYS_ACTIVE, STALE_DAYS_PARKED = 14, 60  # the two limits in status/index.html


def past_limit(iso, read_at, parked=False):
    """isStale in status/index.html: a date that is missing or cannot be read counts as old."""
    at = stamp(iso) if iso else None
    return at is None or read_at - at > timedelta(days=STALE_DAYS_PARKED if parked else STALE_DAYS_ACTIVE)


def status_rows(cap, pages, statuses, constellation, reg, page_usage, today, open_actions):
    """Judge the captured status page against the public files it is handed. Fetches nothing."""
    seen = cap["status"]
    pills = seen.get("versions")
    pills = pills if isinstance(pills, list) else []  # an exception on the page arrives as a string
    marks = seen.get("marks")
    marks = marks if isinstance(marks, list) else []
    read_at = stamp(seen.get("readAt") or cap["capturedAt"])
    names_shown = display_names(reg)
    stalled = dict((p["id"], p.get("stalled")) for p in reg.get("projects") or [])
    cards_seen = []
    for ci, card in enumerate(seen.get("cards") or []):
        head = card.split("\n")[0]
        pid = next((k for k, v in names_shown.items() if head.startswith(v + " (")), None)
        if not pid:
            continue
        cards_seen.append(pid)
        g = pages.get(pid) or statuses.get(pid) or {}
        txt = card.replace("\n", " ")
        if pills:
            shown_v = (pills[ci] if ci < len(pills) else None) or ""
        else:
            # A capture from before the pill list. The stale badge runs into the pill in the card
            # text ("STALEv1.4.1") and Everything's version is a commit hash, so this can misread.
            mv = re.search(r"(?<![A-Za-z])v(v?\d[\w.]*|[0-9a-f]{7,12})", txt)
            shown_v = mv.group(1) if mv else "?"
        row("status page", pid + " version", shown_v.lstrip("v"), str(g.get("version") or "").lstrip("v"))
        # The stale pill, the milestone and the release date, each read from its own element.
        mark = (marks[ci] if ci < len(marks) else None) or {}

        def marked(key):
            return "not captured" if key not in mark else mark[key] or "absent"

        frozen = (g.get("retired") or {}).get("on") or (g.get("paused") or {}).get("since") or stalled.get(pid)
        old = not frozen and (g.get("stale") is True or past_limit(g.get("lastReleaseAt"), read_at, "parked" in (g.get("tags") or [])))
        row("status page", pid + " stale mark", marked("stale").lower(), "stale" if old else "absent")
        row("status page", pid + " milestone", marked("milestone"), milestone_words(g.get("milestone"), 52, 50) or "absent")
        # its age moves while the page is read, so the date alone is compared
        row("status page", pid + " release date", re.sub(r"^\((.*), [^,]*\)$", r"\1", marked("released")), day_words(g.get("lastReleaseAt")) or "absent")
        if g.get("workTreeClean") is not None:
            row("status page", pid + " tree", "clean" if "treeclean" in txt else ("dirty" if "treedirty" in txt else "?"), "clean" if g["workTreeClean"] else "dirty")
        tokens_row(pid, txt, page_usage, today)
        f = (g.get("audit") or {}).get("findings")
        # The page prints a critical count only when there is one, and its stylesheet capitalises it.
        panel = re.search(r"^latest audit$(.*?)^bar-raise$", card, re.M | re.S | re.I)
        mc = re.search(r"^(\d+) critical$", panel.group(1), re.M | re.I) if panel else None
        row("status page", pid + " critical", mc.group(1) if mc else "none" if panel else "no audit panel", (f or {}).get("critical") or "none")
        if f:
            exp = "%d high %d med %d low" % (f.get("high") or 0, f.get("medium") or 0, f.get("low") or 0)
            row("status page", pid + " audit", "present" if exp in txt else "absent", "present", exp in txt, exp)
        br = g.get("barRaise") or {}
        if br.get("verdict"):
            exp = "%shealth %s" % (br["verdict"].upper(), br.get("health"))
            row("status page", pid + " review", "present" if exp in txt else "absent", "present", exp in txt, exp)
        if br.get("actionsOpen") is not None:
            exp = "%d actions open / %d closed" % (br.get("actionsOpen") or 0, br.get("actionsClosed") or 0)
            row("status page", pid + " actions", "present" if exp in txt else "absent", "present", exp in txt, exp)
    # Every public status file gets a card, so an empty or short card list fails here instead of
    # passing with no rows (review of 2026-11-21).
    row("status page", "cards", ", ".join(sorted(cards_seen)), ", ".join(sorted(pid for pid in statuses if pages.get(pid))))
    top = seen.get("top") or ""
    top_lines = [l.strip() for l in top.split("\n")]
    # The verdict is its own line under the PORTFOLIO VERDICT label. This row looked for the one
    # word needs-attention, so any other verdict printed the label as a failure (2026-11-20).
    want_verdict = constellation.get("portfolioVerdict")
    row("status page", "rollup verdict", want_verdict if want_verdict in top_lines else top[:40], want_verdict)
    dated = next((l.lower() for l in top_lines if re.match(r"(stale roll-up, )?as of \d{4}-|generation date unknown$", l, re.I)), "absent")
    made = constellation.get("generatedAt")
    row("status page", "rollup date", dated,
        ("stale roll-up, " if past_limit(made, read_at) else "") + "as of " + day_words(made) if made else "generation date unknown")
    shown_top = [l for l in top.split("\n") if l.startswith("high /") or l.startswith("medium /") or l.startswith("low /")]
    row("status page", "top actions shown", len(shown_top), min(5, len(open_actions)))


def report_place(site, now):
    """Where a report goes, its title, and what it says was read. The daily live check takes the
    newest DASHBOARD_AUDIT- file, so a capture of a local copy goes under a name it does not match.
    A capture that does not say which site it read fails."""
    day, at = now.strftime("%Y-%m-%d"), now.strftime("%Y-%m-%d %H:%M %z")
    row("feed", "address captured", site or "not captured", "an address", bool(site))
    if site and site.rstrip("/") != SITE:
        return "docs/DASHBOARD_AUDIT_LOCAL-%s.md" % day, "# Dashboard audit of %s, %s" % (site, at), "the dashboard, the status page and the homepage at %s" % site
    return "docs/DASHBOARD_AUDIT-%s.md" % day, "# Dashboard audit, %s" % at, "the live dashboard, the public status page and the homepage"


def site_file(site, path):
    """One file from the address the pages were captured at, or from the live site when the capture
    names none. The pages read these files by relative path, so a page of a local copy shows the
    local ones, and the server of that copy has to stay up until the comparison ends."""
    return fetch((site or SITE).rstrip("/") + path)


def site_files(site, held_trend, ids):
    """The files the captured pages read from their own site: the rollup, the one-day usage file,
    the backfill, the health history unless the capture holds it, and each project's card."""
    constellation = site_file(site, "/status/data/constellation.json")
    lean = site_file(site, "/dashboard/data/usage-today.json")
    backfill = site_file(site, "/dashboard/data/backfill.json")
    trend = json.loads(held_trend) if held_trend else site_file(site, "/dashboard/data/health-trend.json")
    pages = {}
    for pid in ids:
        try:
            pages[pid] = site_file(site, "/status/data/%s.json" % pid)
        except Exception:
            pages[pid] = None
    return constellation, lean, backfill, trend, pages


def main():
    cap = load(sys.argv[1] if len(sys.argv) > 1 else "scripts/.audit-capture.json")
    captured = datetime.strptime(cap["capturedAt"][:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
    # The capture is judged against the feeds it held, so an old one would pass against its own
    # old feeds. audit-dashboard-page.mjs deletes the last capture before it starts; this row
    # catches a capture run by hand long before the comparison.
    cap_age_min = (datetime.now(timezone.utc) - captured).total_seconds() / 60
    row("feed", "capture age (minutes)", "%.1f" % cap_age_min, "under 20", 0 <= cap_age_min < 20,
        "an older capture is judged against the feeds of its own moment, not today's")
    # The worker feeds the dashboard capture read before and after the page and found unchanged
    # (see audit-dashboard-page.mjs). Every dashboard number is judged against these, so a
    # collector run after the capture cannot split the page from its feeds. A capture without
    # them falls back to a fresh fetch, and the row below fails, because the numbers may differ.
    feeds = cap.get("feeds") or {}
    reg = load(REGISTRY)
    usage = json.loads(feeds["usage"]) if feeds.get("usage") else fetch(WORKER + "/usage.json")
    statuses = json.loads(feeds["statuses"]) if feeds.get("statuses") else fetch(WORKER + "/statuses.json")
    row("feed", "worker feeds held still through the dashboard capture", "yes" if feeds.get("usage") and feeds.get("statuses") else "no", "yes",
        note="when they moved three reads running, the page is judged against a later fetch")
    constellation, lean, backfill, trend, pages = site_files(cap.get("site"), feeds.get("trend"), list(statuses))

    unchecked = feed_rows(usage, statuses, constellation, pages, feeds.get("local_usage"))
    today, open_actions = dashboard_rows(cap, usage, statuses, constellation, backfill, reg, trend)

    # The status page takes tokens today from the one-day file only when that file is for today's
    # Central date, and otherwise from a full file generated today (status_usage above). The
    # one-day file sat at 2026-10-04 for 48 days, and these rows compared the page with that same
    # file, so its stale numbers passed as today's (review of 2026-11-21).
    lean_gen = stamp(lean.get("generatedAt") or "")
    row("status page", "one-day usage file current", "%s, day %s" % (lean.get("generatedAt"), lean.get("day")),
        "generated under 12 hours before the capture", bool(lean_gen) and timedelta(0) <= captured - lean_gen < timedelta(hours=12),
        "sync-dashboard-data.yml writes it from each data sync")
    full = None
    if lean.get("day") != today:
        full = site_file(cap.get("site"), "/dashboard/data/usage.json")
        full_gen = stamp(full.get("generatedAt") or "")
        row("status page", "full usage file current", full.get("generatedAt"), "generated under 12 hours before the capture",
            bool(full_gen) and timedelta(0) <= captured - full_gen < timedelta(hours=12),
            "the page's source while the one-day file is not for today")
    page_usage = status_usage(lean, full, today)
    status_rows(cap, pages, statuses, constellation, reg, page_usage, today, open_actions)
    home = cap["homepage"].get("body") or ""
    for pid, s in statuses.items():
        if pid in ("Agents", "Everything") or not s.get("version"):
            continue
        v = "v" + str(s["version"]).lstrip("v")
        row("homepage", pid + " pill", v if v in home else "absent", v, note="Agents is delisted from the homepage by rule; Everything is the site itself and has no card")

    # public version pills in the repo html against the canonical status files (check-public-pills.py)
    _sp = importlib.util.spec_from_file_location("check_public_pills", os.path.join(os.path.dirname(os.path.abspath(__file__)), "check-public-pills.py"))
    _cp = importlib.util.module_from_spec(_sp)
    _sp.loader.exec_module(_cp)
    for _f, _who, _shown, _exp, _ok in _cp.check():
        row("public pill", _f + " " + _who, _shown, _exp, _ok, "stamped by scripts/update-project-pages.mjs; run it, then commit")

    # ---------- report ----------
    out, title, surfaces = report_place(cap.get("site"), datetime.now().astimezone())
    fails = [r for r in rows if not r[4]]
    lines = [title, "",
             "Every value %s show, read past the gate by `scripts/audit-dashboard-page.mjs`, compared with the feeds the pages read and with the canonical status files behind the feeds. Capture taken %s." % (surfaces, cap.get("capturedAt")), "",
             "Rows: %d. Failing: %d." % (len(rows), len(fails)), ""]
    if unchecked:
        lines += ["Not checked here: the repository row for %s, whose clones are not on this machine." % ", ".join(unchecked), ""]
    if fails:
        lines += ["## Failing", "", "| surface | item | shown | expected | note |", "|---|---|---|---|---|"]
        lines += ["| %s | %s | %s | %s | %s |" % (r[0], r[1], r[2].replace("|", "/"), r[3].replace("|", "/"), r[5]) for r in fails]
        lines.append("")
    lines += ["## Every row", "", "| ok | surface | item | shown | expected |", "|---|---|---|---|---|"]
    lines += ["| %s | %s | %s | %s | %s |" % ("yes" if r[4] else "NO", r[0], r[1], r[2].replace("|", "/"), r[3].replace("|", "/")) for r in rows]
    with io.open(out, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + "\n")
    print("rows %d failing %d -> %s" % (len(rows), len(fails), out))
    if unchecked:
        print("  not checked here: the repository row for %s" % ", ".join(unchecked))
    for r in fails:
        print("  FAIL %s | %s | shown %s | expected %s | %s" % (r[0], r[1], r[2][:70], r[3][:70], r[5]))
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
