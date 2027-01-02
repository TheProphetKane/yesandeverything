# check-dashboard-live.ps1 - freshness guard for the LIVE build dashboard.
#
# Reads the two endpoints the dashboard page itself reads and fails when what a
# visitor would see is stale. Deterministic, no judgment, exit code is the answer.
#
# Why it exists (2026-08-24): the dashboard froze on the previous day's payload
# for most of a day and every existing check stayed green. The routine ran on
# time, the local usage.json was fresh to the minute, and the routine watchdog
# passed the artifact-freshness sweep, because every one of those checks looks at
# the PRODUCER. Nothing anywhere looked at the PRODUCT. The publish to Cloudflare
# key-value storage had been failing since 02:19 with its error text piped to
# Out-Null, so the only signal was an exit code the script threw away.
#
# The same blindness hid a worse outage earlier: the collector did not run at all
# from 2026-08-05 to 2026-08-12, and by the time it resumed the local session
# transcripts for 08-05 and 08-06 had passed their retention window and been
# deleted. Those two days of token history are gone for good. A check that reads
# the live endpoint catches both shapes: a collector that publishes nothing, and
# a collector that is not running.
#
# Checks:
#   1. usage.json is reachable and parses
#   2. its generatedAt stamp is younger than -MaxAgeHours
#   3. the newest day present in it is today or yesterday, so a fresh stamp on an
#      empty payload cannot pass. Day rows of a private project in it fail too, and so do its
#      lifetime figures with no asOf date, a project data/projects.json does not hold, and a
#      top-level key the data guard does not name: the sync workflow keeps them out of the
#      repository, and the Worker still serves them
#   4. statuses.json is reachable, parses, and holds exactly the cards data/projects.json calls
#      public: every id without usageOnly, and no other name. A card whose lastReleaseAt is older
#      than the one the site itself serves fails too, once that release is more than -MaxAgeHours
#      old, or once the card also lacks the release origin/main already named -MaxAgeHours ago, so
#      a project that releases again and again cannot hide a frozen feed. The feed carries no stamp
#      of its own, so one that froze is not seen until a release it lacks is that old
#   5. the weekly rollup (constellation.json, Pages-served) is reachable and younger
#      than -MaxRollupAgeDays, because the band's health score and verdict come from
#      it and nothing else; its open and closed counts the page recounts live from
#      the statuses since 2026-09-23, after the band read "213 open" for three days
#      with every one of them closed
#
#   6. the repository holds no unmerged index entry, unfinished merge or rebase, or
#      conflict marker in dashboard/data or status/data (check-index-state.py)
#   7. the Coiled Guardian, data and family-votes Workers match their sources, and the
#      data Worker sends both feeds with an entity tag and answers 304 to it, so an open
#      tab downloads a feed again only when it changed. The browser's permission request for
#      sending that tag from the dashboard page is allowed too
#   8. the gate on the two design documents behaves as workers/gated-docs/verify.ps1
#      expects. That tests what a stranger gets, not whether the Worker matches its source
#   9. the health history behind the dashboard's chart (dashboard/data/health-trend.json,
#      Pages-served) is reachable and its newest row is no older than -MaxTrendAgeDays, so a
#      workflow that stopped adding the day's row cannot freeze the chart unseen again
#  10. the beer board's copy in the key-value store is no older than the board's last change,
#      once that change is more than -MaxBeerCopyLagHours old. A quiet board owes no new copy,
#      so the copy's age alone is a note
#
# Exit 0 clean, exit 1 listing what failed. Called by the routine watchdog and
# runnable standalone any time the page looks wrong.

param(
  # The collector runs every 4 hours. 5.5 catches a single missed or failed tick
  # without alarming on ordinary jitter.
  [double]$MaxAgeHours = 5.5,
  # The rollup runs on Sundays. Eight days catches a missed run without alarming on
  # a run that finished late in the day.
  [double]$MaxRollupAgeDays = 8,
  [double]$MaxUnsyncedHours = 6,
  # The workflow adds the day's row six times a day, dated in Central time. One day, counted in
  # universal time, lets today's row be yesterday's there and catches a whole day with no row.
  [int]$MaxTrendAgeDays = 1,
  # A copy goes out five minutes after a change. One held by the day's write limit goes out just
  # after the next day starts, so 26 hours covers the longest wait the Worker allows itself.
  [double]$MaxBeerCopyLagHours = 26
)

$ErrorActionPreference = "Continue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$USAGE_URL    = "https://usage.yesandeverything.com/usage.json"
$STATUSES_URL = "https://usage.yesandeverything.com/statuses.json"
$CARD_URL     = "https://yesandeverything.com/status/data/{0}.json"
$ROLLUP_URL   = "https://yesandeverything.com/status/data/constellation.json"
$TREND_URL    = "https://yesandeverything.com/dashboard/data/health-trend.json"
$BEER_URL     = "https://yesandeverything.com/goldens-guzzlers/api/board"

$fail = @()
$note = @()
# Evidence lines for the queue row filed when a feed is past its age limit (observability-03).
$staleFeed = @()

function Get-LiveJson([string]$url) {
  # no-cache on the request as well as the Worker's own cache rule, so a proxy
  # between here and Cloudflare cannot hand back the very staleness being checked.
  return Invoke-RestMethod -Uri $url -Headers @{ "Cache-Control" = "no-cache" } -TimeoutSec 45
}

# ----- 1 + 2 + 3: the usage payload -----------------------------------------
$usage = $null
try { $usage = Get-LiveJson $USAGE_URL }
catch { $fail += "usage.json unreachable: $($_.Exception.Message)" }

if ($usage) {
  if (-not $usage.generatedAt) {
    $fail += "usage.json carries no generatedAt stamp"
  } else {
    $gen = $null
    try { $gen = [datetime]::Parse($usage.generatedAt, $null, [Globalization.DateTimeStyles]::AdjustToUniversal) }
    catch { $fail += "usage.json generatedAt does not parse: $($usage.generatedAt)" }
    if ($gen) {
      $ageH = ([datetime]::UtcNow - $gen).TotalHours
      $note += ("usage.json generated {0:yyyy-MM-dd HH:mm}Z, {1:N1}h old" -f $gen, $ageH)
      if ($ageH -gt $MaxAgeHours) {
        $fail += ("usage.json is {0:N1}h old (limit {1}h); the live dashboard is frozen" -f $ageH, $MaxAgeHours)
        $staleFeed += ("usage.json generated {0:yyyy-MM-dd HH:mm}Z, {1:N1}h old (limit {2}h)" -f $gen, $ageH, $MaxAgeHours)
      }
    }
  }

  # A fresh stamp on a payload with no recent days is still a broken dashboard.
  $newest = $null
  if ($usage.projects) {
    foreach ($p in $usage.projects.PSObject.Properties) {
      foreach ($row in @($p.Value.daily)) {
        if (-not $row.d) { continue }
        if (-not $newest -or $row.d -gt $newest) { $newest = $row.d }
      }
    }
  }
  if (-not $newest) {
    $fail += "usage.json carries no daily rows at all"
  } else {
    $cut = (Get-Date).ToUniversalTime().Date.AddDays(-1).ToString("yyyy-MM-dd")
    $note += "newest day in the payload: $newest"
    if ($newest -lt $cut) {
      $fail += "newest day in usage.json is $newest; nothing since the day before yesterday"
    }
  }
}

# The sync workflow refuses a payload with a private project's rows, but that protects only the
# committed copy. The Worker serves whatever the collector last published. The guard the workflow
# runs decides what is private from two typed lists and the project registry, and a third list names
# the top-level keys the feed may hold. All are read from there, so there is no second list to keep
# in step, and one that cannot be read is a failure.
# scripts/check-dashboard-live.selftest.mjs runs the lines between the two markers alone.
# block:private:begin
if ($usage) {
  $guardLists = @{ PrivateRoster = @(); PublicUsageOnly = @(); FeedKeys = @() }
  $privateUnread = 0
  $guardText = ""
  try { $guardText = Get-Content -LiteralPath (Join-Path $PSScriptRoot "check-status-json.ps1") -Raw -Encoding UTF8 -ErrorAction Stop } catch { }
  foreach ($listName in @("PrivateRoster", "PublicUsageOnly", "FeedKeys")) {
    if ($guardText -match ('(?m)^\$' + $listName + ' = @\(([^)]*)\)')) {
      $guardLists[$listName] = @([regex]::Matches($Matches[1], '"([^"]+)"') | ForEach-Object { $_.Groups[1].Value })
    }
    if ($guardLists[$listName].Count -eq 0) {
      $privateUnread++
      $fail += "no `$$listName list could be read from scripts/check-status-json.ps1, so the live usage.json was not held to it"
    }
  }
  $usageOnlyIds = @()
  $registeredIds = @()
  try {
    $privateRegistry = Get-Content -LiteralPath (Join-Path $PSScriptRoot "..\data\projects.json") -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json
    $registered = @($privateRegistry.projects | Where-Object { $_ -and $_.id })
    if ($registered.Count -eq 0) { throw "it lists no project" }
    $registeredIds = @($registered | ForEach-Object { $_.id })
    $usageOnlyIds = @($registered | Where-Object { $_.usageOnly } | ForEach-Object { $_.id })
  } catch {
    $privateUnread++
    $fail += "data/projects.json could not be read, so a project private by the registry alone may have rows in the live usage.json: $($_.Exception.Message)"
  }
  $privateNames = @($guardLists.PrivateRoster) + @($usage.dailyCurvesWithheld | Where-Object { $_ })
  # With that list unread, a stopped project whose rows are public would be called private.
  if ($guardLists.PublicUsageOnly.Count -gt 0) {
    $privateNames += @($usageOnlyIds | Where-Object { $guardLists.PublicUsageOnly -notcontains $_ })
  }
  $privateFix = "fix the collector and run it again to replace the live payload"
  $privateLeaks = 0
  if ($usage.projects) {
    foreach ($p in $usage.projects.PSObject.Properties) {
      # Nothing here can tell whether a project the registry lacks is private. Case counts.
      if ($registeredIds.Count -gt 0 -and $registeredIds -cnotcontains $p.Name) {
        $privateLeaks++
        $fail += "the live usage.json names $($p.Name), which data/projects.json does not hold; anyone can read its figures, so register it there, and when its daily spend is private also mark it usageOnly there, set the private flag in its canonical status card, and run the collector again"
      }
      if ($privateNames -notcontains $p.Name) { continue }
      $privateRows = @($p.Value.daily | Where-Object { $_ }).Count
      if ($privateRows -gt 0) {
        $privateLeaks++
        $fail += "the live usage.json serves $privateRows day row(s) of $($p.Name), a private project; anyone can read them, so $privateFix"
      }
      # Lifetime figures with no date are not known to be the monthly snapshot, and two reads of
      # figures that move give the spend between them. Newer PowerShell may hand back a date.
      if ($null -eq $p.Value.allTime -and $null -eq $p.Value.sessions -and $null -eq $p.Value.models) { continue }
      $asOf = $p.Value.asOf
      if ($asOf -is [DateTime]) { $asOf = $asOf.ToString("yyyy-MM-dd", [Globalization.CultureInfo]::InvariantCulture) }
      $asOfDay = [DateTime]::MinValue
      if (-not [DateTime]::TryParseExact([string]$asOf, "yyyy-MM-dd", [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$asOfDay)) {
        $privateLeaks++
        $fail += "the live usage.json serves lifetime figures of $($p.Name), a private project, with no readable asOf date; anyone can read them, so $privateFix"
      }
    }
  }
  # Case counts, as it does in the guard.
  $extraKeys = @($usage.PSObject.Properties | ForEach-Object { $_.Name } | Where-Object { $guardLists.FeedKeys -cnotcontains $_ })
  if ($guardLists.FeedKeys.Count -gt 0 -and $extraKeys.Count -gt 0) {
    $privateLeaks++
    $fail += "the live usage.json carries $($extraKeys -join ', ') at the top level, which the public feed does not hold; anyone can read it, so $privateFix, or name a harmless key in scripts/check-status-json.ps1"
  }
  if ($privateLeaks -eq 0 -and $privateUnread -eq 0) { $note += "the live usage.json serves no private project's rows" }
}
# block:private:end

# ----- 4: the statuses bundle ------------------------------------------------
$statuses = $null
try {
  $statuses = Get-LiveJson $STATUSES_URL
} catch {
  $fail += "statuses.json unreachable: $($_.Exception.Message)"
}
$registry = $null
$siteCards = @{}
if ($statuses) {
  try { $registry = Get-Content -LiteralPath (Join-Path $PSScriptRoot "..\data\projects.json") -Raw -Encoding UTF8 | ConvertFrom-Json }
  catch { $fail += "data/projects.json could not be read, so nothing says which cards the live feed should hold: $($_.Exception.Message)" }
  foreach ($p in @($registry.projects | Where-Object { $_.id -and -not $_.usageOnly })) {
    try { $siteCards[$p.id] = Get-LiveJson ($CARD_URL -f $p.id) }
    catch { $fail += "the site's own status card for $($p.id) is unreachable: $($_.Exception.Message)" }
  }
}
# The release each public card named -MaxAgeHours ago, read from the last commit on origin/main that old.
# The sync check below fetches again and reports a fetch that fails, so here one only leaves a note.
$olderStamps = @{}
if ($siteCards.Count -gt 0) {
  $olderFetched = $false
  try {
    & git -C (Split-Path $PSScriptRoot -Parent) fetch --quiet origin | Out-Null
    $olderFetched = ($LASTEXITCODE -eq 0)
  } catch { }
  if (-not $olderFetched) { $note += "git fetch origin failed, so the older status cards come from the last successful fetch" }
}
# scripts/check-dashboard-live.selftest.mjs runs the lines between the two markers alone.
# block:older:begin
if ($siteCards.Count -gt 0) {
  $olderRepo = Split-Path $PSScriptRoot -Parent
  $olderCut = [DateTimeOffset]::UtcNow.AddHours(-$MaxAgeHours).ToString("yyyy-MM-ddTHH:mm:ssZ", [Globalization.CultureInfo]::InvariantCulture)
  $olderCommit = (& git -C $olderRepo rev-list -1 "--before=$olderCut" origin/main | Out-String).Trim()
  if ($LASTEXITCODE -ne 0 -or -not $olderCommit) {
    $fail += "no commit on origin/main from before $olderCut could be read, so a status feed that froze between releases may pass"
  } else {
    foreach ($id in @($siteCards.Keys | Sort-Object)) {
      $olderPath = "status/data/$id.json"
      $olderHas = (& git -C $olderRepo ls-tree --name-only $olderCommit -- $olderPath | Out-String).Trim()
      if ($LASTEXITCODE -eq 0 -and -not $olderHas) {
        $note += "the $id card is newer than $olderCut, so it has no older release to compare"
        continue
      }
      $olderAt = [DateTimeOffset]::MinValue
      $olderCard = $null
      try { $olderCard = (& git -C $olderRepo show "${olderCommit}:$olderPath" | Out-String) | ConvertFrom-Json } catch { }
      if ($olderCard -and [DateTimeOffset]::TryParse([string]$olderCard.lastReleaseAt, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$olderAt)) {
        $olderStamps[$id] = $olderAt
      } else {
        $fail += "the $id card in commit $($olderCommit.Substring(0, 8)) has no readable lastReleaseAt, so a feed that froze between its releases may pass"
      }
    }
  }
}
# block:older:end
# Until 2026-12-27 this counted names, so a dropped card, a frozen feed, and a stray private card
# all passed. scripts/check-dashboard-live.selftest.mjs runs the lines between the two markers alone.
# block:statuses:begin
if ($statuses -and $registry) {
  if ($statuses -isnot [System.Management.Automation.PSCustomObject]) {
    $fail += "statuses.json did not parse into cards"
  } else {
    $wantCards = @($registry.projects | Where-Object { $_.id -and -not $_.usageOnly } | ForEach-Object { [string]$_.id })
    $liveCards = @($statuses.PSObject.Properties | ForEach-Object { $_.Name })
    $note += "statuses.json carries $($liveCards.Count) projects, $($wantCards.Count) expected"
    if ($wantCards.Count -eq 0) { $fail += "data/projects.json names no project with a public card" }
    $lostCards = @($wantCards | Where-Object { $liveCards -cnotcontains $_ })
    if ($lostCards.Count -gt 0) { $fail += "statuses.json lacks the card of $($lostCards -join ', ')" }
    $strayCards = @($liveCards | Where-Object { $wantCards -cnotcontains $_ })
    if ($strayCards.Count -gt 0) { $fail += "statuses.json serves a card data/projects.json does not call public: $($strayCards -join ', ')" }
    foreach ($id in $wantCards) {
      if ($lostCards -ccontains $id -or -not $siteCards[$id]) { continue }
      # Compared as times, because the writers stamp different offsets.
      $siteAt = [DateTimeOffset]::MinValue
      $liveAt = [DateTimeOffset]::MinValue
      $inv = [Globalization.CultureInfo]::InvariantCulture
      $noStyle = [Globalization.DateTimeStyles]::None
      if (-not [DateTimeOffset]::TryParse([string]$siteCards[$id].lastReleaseAt, $inv, $noStyle, [ref]$siteAt)) { continue }
      $cardAgeH = ([DateTimeOffset]::UtcNow - $siteAt).TotalHours
      # A release minutes old may still wait for the next upload. One the site named that long ago may not.
      $olderAt = $olderStamps[$id]
      if ($cardAgeH -le $MaxAgeHours -and -not $olderAt) { continue }
      if (-not [DateTimeOffset]::TryParse([string]$statuses.$id.lastReleaseAt, $inv, $noStyle, [ref]$liveAt)) {
        $fail += "the $id card in statuses.json has no readable lastReleaseAt, and the site's own copy has one"
      } elseif ($liveAt -ge $siteAt) {
        continue
      } elseif ($cardAgeH -gt $MaxAgeHours) {
        $fail += ("the {0} card in statuses.json is old: it names the release of {1:yyyy-MM-dd HH:mm}Z, and the site's own copy names one of {2:yyyy-MM-dd HH:mm}Z, {3:N1}h ago (limit {4}h)" -f $id, $liveAt.UtcDateTime, $siteAt.UtcDateTime, $cardAgeH, $MaxAgeHours)
      } elseif ($liveAt -lt $olderAt) {
        $fail += ("the {0} card in statuses.json is old: it names the release of {1:yyyy-MM-dd HH:mm}Z, and the site's own copy already named one of {2:yyyy-MM-dd HH:mm}Z more than {3}h ago" -f $id, $liveAt.UtcDateTime, $olderAt.UtcDateTime, $MaxAgeHours)
      }
    }
  }
}
# block:statuses:end

# ----- 5: the weekly rollup behind the band ------------------------------------
try {
  $rollup = Get-LiveJson $ROLLUP_URL
  if (-not $rollup.generatedAt) {
    $fail += "constellation.json carries no generatedAt stamp"
  } else {
    $rgen = [datetime]::Parse($rollup.generatedAt, $null, [Globalization.DateTimeStyles]::AdjustToUniversal)
    $ageD = ([datetime]::UtcNow - $rgen).TotalDays
    $note += ("rollup generated {0:yyyy-MM-dd HH:mm}Z, {1:N1} days old, health {2} {3}" -f $rgen, $ageD, $rollup.portfolioHealth, $rollup.portfolioVerdict)
    if ($ageD -gt $MaxRollupAgeDays) {
      $fail += ("the rollup is {0:N1} days old (limit {1}); the band's score and verdict are stale, run the constellation bar-raise" -f $ageD, $MaxRollupAgeDays)
      $staleFeed += ("constellation.json generated {0:yyyy-MM-dd HH:mm}Z, {1:N1} days old (limit {2})" -f $rgen, $ageD, $MaxRollupAgeDays)
    }
  }
} catch {
  $fail += "constellation.json unreachable: $($_.Exception.Message)"
}

# ----- 9: the health history behind the chart -----------------------------------
# The file froze at 2026-10-04 for two months with every check green, because the row was
# appended on this machine and nothing committed it (filled on 2026-12-10). The workflow writes
# it now, and this reads what a visitor's chart reads (observability-06).
# scripts/check-dashboard-live.selftest.mjs runs the lines between the two markers alone.
$trend = $null
try { $trend = Get-LiveJson $TREND_URL }
catch { $fail += "health-trend.json unreachable: $($_.Exception.Message)" }
# block:trend:begin
if ($trend) {
  $trendNewest = $null
  foreach ($row in @($trend.rows)) {
    $day = [datetime]::MinValue
    if ($row -and [datetime]::TryParseExact([string]$row.d, "yyyy-MM-dd", [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$day)) {
      if (-not $trendNewest -or $day -gt $trendNewest) { $trendNewest = $day }
    }
  }
  if (-not $trendNewest) {
    $fail += "health-trend.json carries no dated row; the dashboard's health chart is empty"
  } else {
    $trendAge = [int]([datetime]::UtcNow.Date - $trendNewest).TotalDays
    $note += ("newest health history row: {0:yyyy-MM-dd}, {1} days old" -f $trendNewest, $trendAge)
    if ($trendAge -gt $MaxTrendAgeDays) {
      $fail += ("the newest health history row is {0:yyyy-MM-dd}, {1} days old (limit {2}); the dashboard's health chart has stopped, read the health trend step of the last sync-dashboard-data workflow run" -f $trendNewest, $trendAge, $MaxTrendAgeDays)
    }
  }
}
# block:trend:end

# ----- 5b: the dashboard page audit report -------------------------------------
# observability-02: scripts/audit-dashboard-page.mjs then .py write docs/DASHBOARD_AUDIT-<date>.md.
# The newest report older than seven days (or none at all) means the weekly page audit stopped.
$auditDir = Join-Path (Split-Path $PSScriptRoot -Parent) "docs"
$auditNewest = Get-ChildItem -Path $auditDir -Filter "DASHBOARD_AUDIT-*.md" -ErrorAction SilentlyContinue |
  Sort-Object Name -Descending | Select-Object -First 1
if (-not $auditNewest) {
  $fail += "no docs/DASHBOARD_AUDIT-*.md report exists; run scripts/audit-dashboard-page.mjs then audit-dashboard-page.py"
} else {
  $auditDate = $null
  if ($auditNewest.Name -match 'DASHBOARD_AUDIT-(\d{4}-\d{2}-\d{2})\.md$') { $auditDate = [datetime]::ParseExact($Matches[1], "yyyy-MM-dd", $null) }
  if (-not $auditDate) { $auditDate = $auditNewest.LastWriteTime }
  $auditAge = ((Get-Date).Date - $auditDate.Date).TotalDays
  $note += ("newest dashboard page audit: {0}, {1:N0} days old" -f $auditNewest.Name, $auditAge)
  if ($auditAge -gt 7) {
    $fail += ("the newest dashboard page audit ({0}) is {1:N0} days old (limit 7); run scripts/audit-dashboard-page.mjs then audit-dashboard-page.py" -f $auditNewest.Name, $auditAge)
  }
  # observability-01: a fresh report that lists failing rows is still a failing dashboard.
  $auditText = Get-Content -LiteralPath $auditNewest.FullName -Raw -Encoding UTF8
  if ($auditText -match 'Rows:\s*(\d+)\.\s*Failing:\s*(\d+)') {
    $auditRows = [int]$Matches[1]; $auditFailing = [int]$Matches[2]
    $note += ("{0}: Rows {1}, Failing {2}" -f $auditNewest.Name, $auditRows, $auditFailing)
    if ($auditFailing -gt 0) {
      $fail += ("the newest dashboard page audit ({0}) reports Failing: {1} of {2} rows; read its Failing section and fix the rows" -f $auditNewest.Name, $auditFailing, $auditRows)
    }
  } else {
    $fail += ("the newest dashboard page audit ({0}) has no 'Failing: N' line; the report is unreadable" -f $auditNewest.Name)
  }
}

# ----- 6: a stuck merge in this repository ---------------------------------------
# 2026-09-30: a pull left dashboard/data/usage.json unmerged and every commit failed
# for a day with nothing raising it. The check only ran inside release.ps1. It runs
# here because the routine health watch calls this script daily.
$indexCheck = Join-Path $PSScriptRoot "check-index-state.py"
$indexOut = & python $indexCheck 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) {
  $fail += "the repository is stuck mid-merge or holds conflict markers: " + (($indexOut.Trim().Split([char]10) | ForEach-Object { $_.Trim() }) -join " | ")
} else {
  $note += "index clean: no unmerged entries, no conflict markers"
}

# 2026-10-08: local main sat 2 commits ahead and 6 behind origin/main with two status
# commits unpushed for a day, and only the nightly audit prose said so. Neither the index
# check above nor pull-safe.py counts commits. Either side non-zero fails once its oldest
# commit is older than -MaxUnsyncedHours (default 6): a few hours is a session in flight,
# a day is a push that never happened. The tracking ref is refreshed first; a failed
# fetch is a failure, because the counts then describe the last known state of origin.
# scripts/check-dashboard-live.selftest.mjs runs the lines between the two markers alone.
# block:sync:begin
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
  # A git that ran and failed raises nothing here, so its exit code is read as well.
  $fetchFault = $null
  try {
    & git fetch --quiet origin | Out-Null
    if ($LASTEXITCODE -ne 0) { $fetchFault = "exit $LASTEXITCODE" }
  } catch { $fetchFault = $_.Exception.Message }
  if ($fetchFault) { $fail += "git fetch origin failed ($fetchFault); the counts against origin/main describe the last successful fetch" }
  $lr = (& git rev-list --left-right --count "origin/main...main" | Out-String).Trim()
  if ($LASTEXITCODE -ne 0 -or $lr -notmatch '^(\d+)\s+(\d+)$') {
    $fail += "could not count local main against origin/main (git rev-list said: $lr)"
  } else {
    $behind = [int]$Matches[1]
    $ahead = [int]$Matches[2]
    $nowEpoch = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $oldestAhead = 0
    $oldestBehind = 0
    if ($ahead -gt 0) {
      $oldestAhead = [long](((& git log --format=%ct "origin/main..main" | Out-String).Trim().Split([char]10) | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Sort-Object { [long]$_ } | Select-Object -First 1))
    }
    if ($behind -gt 0) {
      $oldestBehind = [long](((& git log --format=%ct "main..origin/main" | Out-String).Trim().Split([char]10) | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Sort-Object { [long]$_ } | Select-Object -First 1))
    }
    $note += "local main is $ahead ahead and $behind behind origin/main"
    if ($ahead -gt 0) {
      $hrs = ($nowEpoch - $oldestAhead) / 3600.0
      if ($hrs -gt $MaxUnsyncedHours) {
        $fail += ("local main holds {0} commit(s) not pushed to origin/main, the oldest {1:N1} hours old (limit {2}); push them" -f $ahead, $hrs, $MaxUnsyncedHours)
      }
    }
    if ($behind -gt 0) {
      $hrs = ($nowEpoch - $oldestBehind) / 3600.0
      if ($hrs -gt $MaxUnsyncedHours) {
        $fail += ("local main is {0} commit(s) behind origin/main, the oldest {1:N1} hours old (limit {2}); pull them" -f $behind, $hrs, $MaxUnsyncedHours)
      }
    }
  }
} finally {
  Pop-Location
}
# block:sync:end

# ----- Coiled Guardian build stamp ---------------------------------------------
# deploy.ps1 stamps a hash of the Worker source into the deployed Worker and
# /coiledguardian/version reports it. A mismatch means the live Worker is behind the code.
try {
  $hashScript = Join-Path $PSScriptRoot "..\workers\coiled-guardian/build-hash.mjs"
  $want = ((& node $hashScript) | Out-String).Trim()
  if (-not $want) {
    $fail += "could not compute the Coiled Guardian source hash (node build-hash.mjs printed nothing)"
  } else {
    $resp = Invoke-WebRequest -Uri "https://yesandeverything.com/coiledguardian/version" -UseBasicParsing -TimeoutSec 20
    $live = $null
    try { $live = ($resp.Content | ConvertFrom-Json).build } catch { }
    if (-not $live -or $live -eq "unstamped") {
      $fail += "Coiled Guardian Worker is not yet stamped (it reports '$live'): the live Worker predates the build stamp or was deployed without it; the fix is a deploy, run workers\coiled-guardian\deploy.ps1"
    } elseif ($live -ne $want) {
      $fail += "Coiled Guardian Worker is behind the source (live $live, source $want); the fix is a deploy, run workers\coiled-guardian\deploy.ps1"
    } else {
      $note += "Coiled Guardian Worker build $live matches the source"
    }
  }
} catch {
  $code = $null
  try { $code = [int]$_.Exception.Response.StatusCode } catch { }
  if ($code -eq 404 -or $code -eq 401 -or $code -eq 403 -or $code -eq 200) {
    $fail += "Coiled Guardian Worker is not yet stamped (the version route answered $code): the live Worker predates the build stamp; the fix is a deploy, run workers\coiled-guardian\deploy.ps1"
  } else {
    $fail += "Coiled Guardian version route unreachable: $($_.Exception.Message)"
  }
}

# ----- data Worker build stamp and entity tags -----------------------------------
# The entity tag added on 2026-09-22 was found still undeployed on 2026-12-23: every open tab had
# been downloading both feeds in full each minute with nothing saying so. These failures stay out of
# $staleFeed: the feeds are fresh, the fix is a deploy, and that list files a queue row.
$dataFix = "the fix is a deploy, run dashboard-api\deploy.ps1"
$dataBase = "https://usage.yesandeverything.com"
try {
  $want = ((& node (Join-Path $PSScriptRoot "..\dashboard-api\build-hash.mjs")) | Out-String).Trim()
  if (-not $want) {
    $fail += "could not compute the data Worker source hash (node build-hash.mjs printed nothing)"
  } else {
    $resp = Invoke-WebRequest -Uri "$dataBase/version" -UseBasicParsing -TimeoutSec 20
    $live = $null
    try { $live = ($resp.Content | ConvertFrom-Json).build } catch { }
    if ($live -eq $want) { $note += "data Worker build $live matches the source" }
    else { $fail += "data Worker is behind the source (live '$live', source $want); $dataFix" }
  }
} catch {
  $code = $null
  try { $code = [int]$_.Exception.Response.StatusCode } catch { }
  if ($code -eq 404) { $fail += "data Worker has no version route, so it predates the build stamp; $dataFix" }
  else { $fail += "data Worker version route unreachable: $($_.Exception.Message)" }
}
foreach ($feed in @("usage.json", "statuses.json")) {
  try {
    # A publish between the two reads changes the tag, so a second answer in full gets one more try.
    $code = 0
    foreach ($try in 1..2) {
      $resp = Invoke-WebRequest -Uri "$dataBase/$feed" -Headers @{ Origin = "https://yesandeverything.com" } -UseBasicParsing -TimeoutSec 45
      $tag = [string]$resp.Headers["ETag"]
      $exposed = [string]$resp.Headers["Access-Control-Expose-Headers"]
      if (-not $tag -or $exposed -notmatch "ETag") { break }
      # Windows PowerShell raises an error on a 304, so the answer is read off the exception.
      try { $code = [int](Invoke-WebRequest -Uri "$dataBase/$feed" -Headers @{ "If-None-Match" = $tag } -UseBasicParsing -TimeoutSec 45).StatusCode }
      catch { if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode } else { throw } }
      if ($code -eq 304) { break }
    }
    if (-not $tag) { $fail += "$feed is served with no entity tag, so every open tab downloads it in full each minute; $dataFix" }
    elseif ($exposed -notmatch "ETag") { $fail += "$feed does not expose its entity tag to the dashboard page; $dataFix" }
    elseif ($code -ne 304) { $fail += "$feed answered $code to its own entity tag, not 304; $dataFix" }
    else { $note += "$feed answers 304 to its own entity tag" }
  } catch {
    $fail += "$feed entity tag check got no answer: $($_.Exception.Message)"
  }
}
# The browser asks permission before the page may send that tag from another host, and a refusal
# puts every poll after the first on the static copies. PowerShell asks nobody, so ask here.
try {
  $asked = @{ Origin = "https://yesandeverything.com"; "Access-Control-Request-Method" = "GET"; "Access-Control-Request-Headers" = "if-none-match" }
  $allowed = [string](Invoke-WebRequest -Method Options -Uri "$dataBase/usage.json" -Headers $asked -UseBasicParsing -TimeoutSec 20).Headers["Access-Control-Allow-Headers"]
  if ($allowed -match "If-None-Match") { $note += "data Worker allows the dashboard page to send an entity tag" }
  else { $fail += "data Worker does not allow the dashboard page to send an entity tag (allowed: '$allowed'); $dataFix" }
} catch {
  $fail += "data Worker gave the browser's permission request no answer: $($_.Exception.Message)"
}

# ----- family-votes Worker build stamp -----------------------------------------
# workers\family-votes\deploy.ps1 stamps a hash of the source it uploads, sixteen characters, and
# /thanksgiving-2026/api/version reports it. An older deploy stamped a commit name
# instead, and that one is behind when the files under workers\family-votes changed after the
# commit. The house plan state route has to answer too.
# scripts/check-dashboard-live.selftest.mjs runs the lines between the two markers alone.
try {
  $resp = Invoke-WebRequest -Uri "https://yesandeverything.com/thanksgiving-2026/api/version" -UseBasicParsing -TimeoutSec 20
  $live = $null
  try { $live = ($resp.Content | ConvertFrom-Json).build } catch { }
  # block:votes:begin
  if (-not $live -or $live -eq "dev") {
    $fail += "family-votes Worker reports no build stamp ('$live'): it was deployed without one or predates the version route; the fix is a deploy, run workers\family-votes\deploy.ps1"
  } elseif ($live -match '^[0-9a-f]{16}$') {
    $want = ((& node (Join-Path $PSScriptRoot "..\workers\family-votes\build-hash.mjs")) | Out-String).Trim()
    if (-not $want) {
      $fail += "could not compute the family-votes source hash (node build-hash.mjs printed nothing)"
    } elseif ($live -ne $want) {
      $fail += "family-votes Worker does not match the source (live $live, source $want); the fix is a deploy, run workers\family-votes\deploy.ps1"
    } else {
      $note += "family-votes Worker build $live matches the source"
    }
  } else {
    Push-Location (Split-Path $PSScriptRoot -Parent)
    try {
      & git cat-file -e "$live^{commit}" 2>$null
      if ($LASTEXITCODE -ne 0) {
        $fail += "family-votes Worker build $live is not a commit in this repository; the fix is a deploy, run workers\family-votes\deploy.ps1"
      } else {
        $changed = (& git diff --name-only $live HEAD -- workers/family-votes | Out-String).Trim()
        if ($changed) {
          $fail += "family-votes Worker is behind the source (live $live, changed since: $($changed -replace '\s+', ', ')); the fix is a deploy, run workers\family-votes\deploy.ps1"
        } else {
          $note += "family-votes Worker build $live matches the source"
        }
      }
    } finally {
      Pop-Location
    }
  }
  # block:votes:end
} catch {
  $fail += "family-votes version route unreachable: $($_.Exception.Message)"
}
try {
  $plan = Invoke-WebRequest -Uri "https://yesandeverything.com/house-plan/api/state" -UseBasicParsing -TimeoutSec 20
  if ($plan.Content -match '"jobs"') {
    $note += "house plan state route answers"
  } else {
    $fail += "house plan state route answered without a jobs object; run workers\family-votes\deploy.ps1"
  }
} catch {
  $fail += "house plan state route does not answer: $($_.Exception.Message)"
}

# ----- 10: the beer board's copy outside its own storage --------------------------
# The board keeps a full copy of every year in the key-value store, written five minutes after a
# change, and nothing here read whether that copy still follows the board (observability-09).
# Two public reads answer it: the board gives the time of its last change, and the backups view
# gives the time of the newest copy and the names it is kept under. Dates and counts only.
# scripts/check-dashboard-live.selftest.mjs runs the lines between the two markers alone.
$beerRead = $false
$beerAt = $null
$beerSnapAt = $null
$beerKeys = @()
try {
  $beerBoard = Get-LiveJson $BEER_URL
  $beerCopies = Get-LiveJson ($BEER_URL + "?view=backups")
  if (-not $beerBoard.board -or -not $beerCopies.ok) {
    $fail += "the beer board answered without a board or without its list of copies; run workers\family-votes\deploy.ps1"
  } else {
    $beerRead = $true
    $beerAt = $beerBoard.board.at
    $beerSnapAt = $beerCopies.snapshotAt
    $beerKeys = @($beerCopies.keys)
  }
} catch {
  $fail += "the beer board's copy could not be read: $($_.Exception.Message)"
}
# block:beer:begin
if ($beerRead) {
  $beerEpoch = [datetime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
  $beerNowMs = ([datetime]::UtcNow - $beerEpoch).TotalMilliseconds
  $beerTakeCopy = "the snapshot change, sent with the admin's key, takes a copy on demand"
  if ($beerSnapAt) {
    $note += ("newest beer board copy: {0:yyyy-MM-dd HH:mm}Z, {1:N1} days old" -f $beerEpoch.AddMilliseconds([double]$beerSnapAt), (($beerNowMs - [double]$beerSnapAt) / 86400000.0))
    if ($beerKeys -notcontains "latest") {
      $fail += "the beer board says it took a copy, and the key-value store holds none under 'latest'; $beerTakeCopy"
    }
  }
  if (-not $beerAt) {
    if (-not $beerSnapAt) { $note += "the beer board has no change and no copy yet" }
  } elseif (-not $beerSnapAt -or [double]$beerSnapAt -lt [double]$beerAt) {
    $beerLagH = ($beerNowMs - [double]$beerAt) / 3600000.0
    $beerHas = "no copy exists"
    if ($beerSnapAt) { $beerHas = "the newest copy is older than that change" }
    if ($beerLagH -gt $MaxBeerCopyLagHours) {
      $fail += ("the beer board last changed at {0:yyyy-MM-dd HH:mm}Z, {1:N1} hours ago (limit {2}), and {3}; {4}" -f $beerEpoch.AddMilliseconds([double]$beerAt), $beerLagH, $MaxBeerCopyLagHours, $beerHas, $beerTakeCopy)
    } else {
      $note += ("the beer board changed {0:N1} hours ago and its copy is still to come" -f $beerLagH)
    }
  } else {
    $note += "the beer board's copy is newer than its last change"
  }
}
# block:beer:end

# ----- the gate on the design documents ------------------------------------------
# verify.ps1 ran only at a deploy, so a gate that changed afterwards went unread. It posts one
# wrong password per document, against an allowance of eight in fifteen minutes, so one run a day
# is far inside it. It runs in its own process because it ends on exit.
# block:gate:begin
$gateCheck = Join-Path $PSScriptRoot "..\workers\gated-docs\verify.ps1"
$gateFix = "if the source already has the fix, it waits on a deploy, run workers\gated-docs\deploy.ps1"
if (-not (Test-Path -LiteralPath $gateCheck -PathType Leaf)) {
  $fail += "workers\gated-docs\verify.ps1 is missing, so nothing checked the gate on the design documents"
} else {
  $gateOut = @(& powershell -NoProfile -ExecutionPolicy Bypass -File $gateCheck)
  $gateExit = $LASTEXITCODE
  if ($gateExit -eq 0) {
    $note += "the gate on the design documents passes workers\gated-docs\verify.ps1"
  } else {
    $gateFails = @($gateOut | Where-Object { $_ -match '^FAIL\s' })
    if ($gateFails.Count -eq 0) { $fail += "the design document gate check stopped with exit $gateExit and named no failing check; run workers\gated-docs\verify.ps1" }
    foreach ($line in $gateFails) { $fail += "design document gate: $($line -replace '^FAIL\s+', ''); $gateFix" }
  }
}
# block:gate:end

# The house search retired on 2026-12-02, when the family had closed and Nick asked for one house site;
# its scan record, its data and its pages are gone, so nothing here reads them any more.

# ----- drift-fix ledger age (a note, never a failure) -------------------------
# The nightly sweep appends one line per project to X:\PortfolioOps\status\drift-fix-runs.jsonl
# and nothing live read it, so a sweep that stopped writing it went unseen (hub review
# 2026-12-10). This prints how old the newest line is. It stays a note: a quiet night
# writes nothing new, and the private ops tree is absent on any other machine.
$driftLog = "X:\PortfolioOps\status\drift-fix-runs.jsonl"
if (Test-Path -LiteralPath $driftLog) {
  try {
    $driftLast = Get-Content -LiteralPath $driftLog -Tail 20 -Encoding UTF8 | Where-Object { $_.Trim() } | Select-Object -Last 1
    $driftAt = [DateTimeOffset]::Parse(($driftLast | ConvertFrom-Json).at)
    $driftHrs = ([DateTimeOffset]::UtcNow - $driftAt).TotalHours
    $note += ("newest drift-fix run: {0:yyyy-MM-dd HH:mm}Z, {1:N1} hours old" -f $driftAt.UtcDateTime, $driftHrs)
  } catch {
    $note += "newest drift-fix run: drift-fix-runs.jsonl has no readable last line ($($_.Exception.Message))"
  }
} else {
  $note += "newest drift-fix run: drift-fix-runs.jsonl not found on this machine"
}

# ----- verdict ---------------------------------------------------------------
$note | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkGray }

if ($fail.Count -gt 0) {
  Write-Host "DASHBOARD STALE:" -ForegroundColor Red
  $fail | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
  if ($staleFeed.Count -gt 0) {
    $filed = & python (Join-Path $PSScriptRoot "file-dashboard-stale.py") --evidence ($staleFeed -join "; ") 2>&1 | Out-String
    Write-Host ("  queue: " + $filed.Trim()) -ForegroundColor Yellow
  }
  Write-Host "Republish with: powershell -NoProfile -ExecutionPolicy Bypass -File X:\PortfolioOps\scripts\collect-usage.ps1 -NoPush" -ForegroundColor Yellow
  exit 1
}

Write-Host "Live dashboard is fresh." -ForegroundColor Green
exit 0
