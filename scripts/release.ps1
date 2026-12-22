# release.ps1
# One-stop release for YesAndEverything (umbrella static site).
# Equivalent to running push-to-github.ps1 then discord-notify.ps1.
#
# Usage from the YaE repo root:
#   .\scripts\release.ps1
#
# -Path forwards pathspecs to push-to-github.ps1 so the release stages only
# what you shipped. Without it the push stages everything, which sweeps
# whatever another session left staged into your commit. Routines write
# status/data, dashboard/data and the queue continuously, so an unscoped
# release almost always carries someone else's work:
#   .\scripts\release.ps1 -Path status/data/Gnosis.json
#
# Note: HBH's publish-gdd.ps1 already pushes to this repo from the HBH
# side. THIS script is for direct YaE edits (landing-page changes, new
# project cards, apothecary mirror updates that didn't come from
# X:\YesAndApothecary\deploy.ps1, etc).

param(
    [string[]]$Path = @()
)

$ErrorActionPreference = "Stop"
$here = $PSScriptRoot
# -Path arrives as one comma-joined string when this script is run through powershell -File
# (the house-search-sync routine's release line, measured 2026-10-27), and git add then fails
# on a path that does not exist. Split it here so both call shapes bind as a list.
if ($Path.Count -eq 1 -and $Path[0] -like "*,*") {
    [string[]]$Path = @($Path[0].Split(",") | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}

# Save + restore caller's cwd. push-to-github.ps1 Set-Locations into the
# repo; if it exits leaving the cwd elsewhere, callers get stranded.
Push-Location

# The pre-commit hook (2026-10-02): scripts/hooks/pre-commit is the tracked source; this puts it
# back in .git/hooks when it is missing or has drifted, so an ordinary commit meets the same
# secret scan as this release.
& python (Join-Path $here "hooks\install-hooks.py")
if ($LASTEXITCODE -ne 0) { Write-Host "release stopped: the pre-commit hook could not be installed." -ForegroundColor Red; Pop-Location; exit 1 }

try {
    Write-Host "==== Step 1/6: dashboard JSON integrity guard ====" -ForegroundColor Magenta
    & (Join-Path $here "check-status-json.ps1")
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Aborting release: corrupt status JSON would ship to the live dashboard." -ForegroundColor Red
        exit 1
    }

    Write-Host ""
    Write-Host "==== Step 2/6: write YaE's own dashboard status JSON ====" -ForegroundColor Magenta
    # Non-fatal: a failed status write never unships a release.
    try {
        $global:LASTEXITCODE = 0
        & (Join-Path $here "write-dashboard-status.ps1")
    } catch {
        # A console-only warning is a record that exists until the window closes, and this
        # step runs unattended constantly, so nobody is reading that window (bar-raise
        # yae-status-write-failure-silent). The card then sits at whatever it last said,
        # which looks exactly like a project that has not changed.
        #
        # Two durable records instead. `stale` on the canonical status file is the field the
        # dashboard already understands, so the failure shows up where someone is looking
        # rather than where they are not. Still non-fatal: a stale card must not unship a
        # release that is otherwise fine.
        $msg = "$_"
        Write-Host "WARN: YaE status write failed ($msg). Dashboard card may be stale." -ForegroundColor Yellow
        try {
            $canon = "X:\PortfolioOps\status\data\Everything.json"
            if (Test-Path $canon) {
                $j = Get-Content -Encoding utf8 -Raw $canon | ConvertFrom-Json
                $stamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
                # data-integrity-03: this used to write the sentence into `stale`
                # itself. The dashboard counts a stale project with a strict
                # `stale === true`, so a card recorded stale with its reason did
                # not register as stale at all and the counter read zero. The flag
                # is a boolean and the sentence has its own field.
                $note = "the status write failed at $stamp, so this card is stale: $msg"
                if ($j.PSObject.Properties["stale"]) { $j.stale = $true }
                else { $j | Add-Member -NotePropertyName stale -NotePropertyValue $true }
                if ($j.PSObject.Properties["staleReason"]) { $j.staleReason = $note }
                else { $j | Add-Member -NotePropertyName staleReason -NotePropertyValue $note }
                $out = ($j | ConvertTo-Json -Depth 30) -replace "`r`n", "`n"
                [System.IO.File]::WriteAllText($canon, $out, [System.Text.UTF8Encoding]::new($false))
                Write-Host "Recorded the failure on the canonical status file so the card says so." -ForegroundColor Yellow
            }
        } catch {
            # The durable record is itself best effort. If even this cannot be written the
            # console line is all there is, which is where this started.
            Write-Host "WARN: could not record the status-write failure durably either ($_)." -ForegroundColor Yellow
        }
    }

    # Step 2 is itself a writer, so re-run the guard over its output. Checking
    # only before the write let a corrupt JSON written in Step 2 sail into the
    # Step 3 push and onto the live dashboard.
    & (Join-Path $here "check-status-json.ps1")
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Aborting release: the Step 2 status write produced corrupt JSON." -ForegroundColor Red
        exit 1
    }

    # The Worker self-tests. They run offline against stand-in stores, they take
    # under a second each, and nothing else ran them: the gate attempt counter
    # (security-03) and the Guardian's session rules would both have shipped
    # unexercised. A gate is the last place to find out a test was never run.
    # security-02: the work queue came off every public surface on 2026-08-19 and
    # the endpoint answers a private sentinel instead of 404ing. Nothing checked
    # that it holds, and the way it stops holding is quiet: a collector change
    # writes rows to the public key and every card still renders normally.
    # architecture-01: data/projects.json is the one registry, and the two
    # browser pages carry stamped copies of it because this site has no build
    # step and every page is self-contained. A stamped copy that drifted is a
    # page back to being hand-kept, which is what the finding was about.
    # The Pages workflow stamps live versions into the artifact only; nothing wrote them back, so the
    # committed pills sat at v0.71.0 and v0.3.635 from 2026-09-23 until 2026-11-26. Stamp here, so the
    # commit carries current pills, then fail on any pill that still differs from the canonical status file.
    Write-Host "==== Step 2.2/6: public version pills ====" -ForegroundColor Magenta
    & node (Join-Path $here "update-project-pages.mjs")
    if ($LASTEXITCODE -ne 0) { Write-Host "Aborting release: the page stamper failed." -ForegroundColor Red; exit 1 }
    & python (Join-Path $here "check-public-pills.py")
    if ($LASTEXITCODE -ne 0) { Write-Host "Aborting release: a public version pill differs from its status file." -ForegroundColor Red; exit 1 }

    Write-Host "==== Step 2.3/6: project registry ====" -ForegroundColor Magenta
    & node (Join-Path $here "stamp-project-registry.mjs") --check
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Aborting release: a page has drifted from data/projects.json. Run node scripts/stamp-project-registry.mjs" -ForegroundColor Red
        exit 1
    }

    Write-Host "==== Step 2.4/6: queue privacy ====" -ForegroundColor Magenta
    & (Join-Path $here "check-queue-privacy.ps1")
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Aborting release: the live queue feed is not private." -ForegroundColor Red
        exit 1
    }

    Write-Host "==== Step 2.5/6: Worker self-tests ====" -ForegroundColor Magenta
    foreach ($t in @(
        "dashboard-api\worker.selftest.mjs",
        "workers\gated-docs\src\attempts.selftest.mjs",
        "workers\coiled-guardian\src\attempts.selftest.mjs",
        "workers\coiled-guardian\src\worker.selftest.mjs",
        "workers\coiled-guardian\src\auth.selftest.mjs",
        "workers\family-votes\src\worker.selftest.mjs",
        "scripts\registry.selftest.mjs",
        "scripts\update-project-pages.selftest.mjs",
        "scripts\page-basics.selftest.mjs",
        "scripts\dashboard-idle.selftest.mjs",
        "scripts\dashboard-newer-build.selftest.mjs"
    )) {
        $full = Join-Path (Split-Path $here -Parent) $t
        # A missing file is a fault, not a skip. Two of these paths shipped with a
        # mangled byte in them on 2026-09-22, Test-Path read false, and the loop
        # skipped both without a word. A gate that goes quiet when it cannot find
        # its own test is the worst shape a gate can fail in.
        if (-not (Test-Path $full)) {
            Write-Host "Aborting release: self-test not found at $t" -ForegroundColor Red
            exit 1
        }
        & node $full | Out-Null
        if ($LASTEXITCODE -ne 0) {
            Write-Host "Aborting release: $t failed. Re-run it to see which check." -ForegroundColor Red
            exit 1
        }
        Write-Host ("  ok  " + $t) -ForegroundColor Green
    }

    # The deploy publishes an allowlist, not the repo root (2026-10-23). A new
    # top-level folder on neither list fails the Pages workflow after the push;
    # this catches it before the push instead.
    Write-Host "==== Step 2.6/6: published set ====" -ForegroundColor Magenta
    & node (Join-Path $here "stage-site.mjs") --check
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Aborting release: classify the entry in scripts/stage-site.mjs as public or private." -ForegroundColor Red
        exit 1
    }

    Write-Host "==== Step 3/6: project-page prose staleness guard ====" -ForegroundColor Magenta
    # Prose-staleness guard. The version pill on every project page is stamped from that
    # project status JSON, so it is right the moment a release pushes, while the prose
    # underneath it is hand-written and nothing updates it. That is how the Scheduler page
    # sat at a v0.7.1 story under a v0.7.3 pill: it named the right number and described
    # work from two releases earlier, and the pill being automatic is what hid it, because
    # the one thing a reader checks was correct. Only pages that organise a section BY
    # release are in scope, so a page describing the product without naming one is not
    # dragged in. Fatal: shipping a page that reads current and is not is the whole defect.
    & node (Join-Path $here "check-page-prose-staleness.mjs") --quiet
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Aborting release: a project page promises a version its prose does not describe." -ForegroundColor Red
        exit 1
    }

    # ----- Prose ratchet (X:\WRITING.md, D55) ----------------------------------
    # The declared prose surfaces may not get worse: any count above the floor recorded in
    # .prose-ratchet.json aborts the release, and --tighten lowers the floor to the live
    # counts so this ship records the new line. The floor is never raised to get past this.
    Write-Host "==== Pre-flight: prose ratchet (X:\WRITING.md) ====" -ForegroundColor Magenta
    & python X:\prose.py --project YesAndEverything --ratchet --tighten
    if ($LASTEXITCODE -ne 0) { Write-Host "Prose ratchet failed: a writing-rule count rose above its floor (RISE lines above). Fix the prose; the floor is never raised." -ForegroundColor Red; exit 1 }

    Write-Host ""
    Write-Host "==== Step 4/6: portfolio status projection freshness ====" -ForegroundColor Magenta
    # Every status/data/*.json here is a generated projection of canonical data in
    # X:\PortfolioOps\status\data (ruled 2026-08-19). The nightly sweep already runs this
    # in --check mode, but that leaves up to a day where a diverged projection -- a direct
    # hand-edit of a public file, or canonical moving on without a re-projection -- can ship
    # and stay live. Checking here too closes that gap at the one other place a push happens.
    python "X:\PortfolioOps\scripts\project-status.py" --check
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Aborting release: a public status/data/*.json no longer matches its canonical projection." -ForegroundColor Red
        Write-Host "         Re-run project-status.py --all after folding any direct public edit back into canonical." -ForegroundColor Red
        exit 1
    }

    Write-Host ""
    Write-Host "==== Step 5/6: push YaE to GitHub ====" -ForegroundColor Magenta
    if ($Path.Count -gt 0) {
        Write-Host "Scoped to: $($Path -join ', ')" -ForegroundColor DarkGray
        & (Join-Path $here "push-to-github.ps1") -Path $Path
    } else {
        & (Join-Path $here "push-to-github.ps1")
    }
    if ($LASTEXITCODE -ne 0) {
        Write-Host "push-to-github.ps1 exited $LASTEXITCODE." -ForegroundColor Red
        exit $LASTEXITCODE
    }

    # Step 2 runs before this release's own commit exists, so the status it writes names the
    # hand commit before this one. Until 2026-12-20 the card then sat one release behind until
    # the next release, and the nightly audit filed that gap as a finding after every hub
    # release. The writer runs again here, with the commit on origin, and publish-status.py
    # pushes the public copy as a status commit, which the version rule passes over.
    # Non-fatal, like Step 2: a card one release behind must not unship a release. The page
    # audit's "newest hub hand commit" row stays red until a later run lands the stamp.
    Write-Host ""
    Write-Host "==== Step 5, after the push: the status names the commit just pushed ====" -ForegroundColor Magenta
    try {
        $global:LASTEXITCODE = 0
        & (Join-Path $here "write-dashboard-status.ps1")
        python "X:\PortfolioOps\scripts\publish-status.py" Everything
        if ($LASTEXITCODE -ne 0) { Write-Host "WARN: publish-status.py exited $LASTEXITCODE; Everything's public status copy did not publish." -ForegroundColor Yellow }
    } catch {
        Write-Host "WARN: the status restamp after the push failed ($_). The card names the release before this one." -ForegroundColor Yellow
    }

    Write-Host ""
    Write-Host "==== Step 6/6: post to #yae-dev-log on Discord ====" -ForegroundColor Magenta
    # If scripts\.discord_webhook.txt is missing, discord-notify.ps1 logs a
    # warning and exits 0. Release is unaffected; Discord is optional.
    & (Join-Path $here "discord-notify.ps1")

    Write-Host ""
    Write-Host "==== Release complete ====" -ForegroundColor Green
}
finally {
    Pop-Location
}

# --- Refresh the live usage dashboard for this release (best-effort) ---
# Pushes fresh per-project token usage to the dashboard's Cloudflare KV so the live
# page (usage.yesandeverything.com) updates within seconds. -NoPush = KV + local only:
# no extra git commit and no GitHub Pages build. Never fails the release.
try { & "X:\PortfolioOps\scripts\collect-usage.ps1" -NoPush } catch { Write-Host "usage dashboard refresh skipped: $_" -ForegroundColor DarkGray }

# --- Claude Desktop tool-server config sync (best-effort) -----------------
# config\claude_desktop_config.json is the tracked copy of the desktop app's
# mcpServers key. The live file under %APPDATA%\Claude is app-owned and carries
# app state, so the sync merges that one key instead of copying the file. A
# symlink was rejected because the app writing through it would land account
# state in this public repo. Never fails the release; rerun by hand with
# node scripts\sync-claude-desktop-config.mjs, then relaunch the app.
try {
    & node (Join-Path $here "sync-claude-desktop-config.mjs")
    if ($LASTEXITCODE -ne 0) { Write-Host "WARN: Claude Desktop config sync exited $LASTEXITCODE; run scripts\sync-claude-desktop-config.mjs by hand." -ForegroundColor Yellow }
} catch { Write-Host "Claude Desktop config sync skipped: $_" -ForegroundColor DarkGray }

# --- Hard-fail live check -------------------------------------------------
# A release that announces itself without looking at the site is announcing the push,
# not the deploy. This is GitHub Pages, asynchronous after the push, so the gap between
# "Release complete" and a broken page was exactly the window nobody watched. Learned
# on Gnosis 2026-07-28: a broken deploy must NEVER report success.
#
# Polls rather than sleeping once. A fixed wait either fails a healthy deploy or wastes
# the time on a fast one. Throws at the end rather than warning, because not checking
# at all is what a warning would amount to here.
$liveUrl = "https://yesandeverything.com/"
$deadline = (Get-Date).AddSeconds(90)
$liveOk = $false
$lastErr = "never attempted"
Write-Host "Live check: the hub homepage at $liveUrl" -ForegroundColor Cyan
while (-not $liveOk -and (Get-Date) -lt $deadline) {
    try {
        $resp = Invoke-WebRequest -Uri $liveUrl -UseBasicParsing -TimeoutSec 15 -ErrorAction Stop
        if ([int]$resp.StatusCode -eq 200) { $liveOk = $true; break }
        $lastErr = "status $([int]$resp.StatusCode)"
    } catch { $lastErr = $_.Exception.Message }
    Start-Sleep -Seconds 6
}
if (-not $liveOk) {
    Write-Host "LIVE CHECK FAILED: $liveUrl did not return 200 within 90s. Last: $lastErr" -ForegroundColor Red
    throw "Live check failed for $liveUrl. The push landed; the site did not come back healthy. Do not treat this release as shipped."
}
Write-Host "Live check OK: $liveUrl returned 200." -ForegroundColor Green

# ---- the gated design documents are still gated ----
#
# Checks the LIVE site, so it runs after the push: an unauthenticated request to /hordes/
# and /brackish-rising/ must return a small login form carrying no payload and no phrase.
# Those two paths served the whole document as base64 with the phrase above it until
# 2026-08-25, and the shape of a regression is the same: a large response to a request
# that did not authenticate.
#
# Warns rather than aborts, because by the time it runs the release has already shipped and
# a release that shipped fine should not be reported as failed. A failure here is something
# to act on immediately, not something to swallow.
# $repoRoot does not exist in this script; $here is $PSScriptRoot, the scripts folder. The
# first version of this used $repoRoot, which resolves to nothing, so Test-Path came back
# false and the check silently never ran. A guard that quietly does not run is worse than no
# guard, because the release output reads identically either way.
$gateCheck = Join-Path (Split-Path -Parent $here) "workers\gated-docs\verify.ps1"
if (Test-Path $gateCheck) {
    Write-Host ""
    Write-Host "==== gated documents: still gated? ====" -ForegroundColor Magenta
    & $gateCheck
    if ($LASTEXITCODE -ne 0) {
        Write-Host "WARNING: the gate check FAILED against the live site. The design documents may be exposed." -ForegroundColor Red
        Write-Host "         Investigate before the next release: workers\gated-docs\verify.ps1" -ForegroundColor Red
    }
}
