# check-status-json.ps1 - integrity guard for the dashboard data files.
#
# Verifies every status/data/*.json parses as JSON, contains no embedded NUL
# bytes, and ends with a closing brace. Catches FUSE / interrupted-write
# truncation before it ships to the live dashboard. The files the dashboard
# reads from dashboard/data get the same checks. A run that finds no status
# card at all is a failure, because a guard over nothing proves nothing. So is a
# missing usage.json, usage-today.json, backfill.json or health-trend.json, and a
# project in data/projects.json that should have a card and does not. queue.json is
# optional, because the repository does not track it.
#
# Nothing private may ship from the two folders. A card fails unless data/projects.json
# lists its project without usageOnly, and a queue.json fails unless it is the private
# sentinel. Any file there that this script does not read fails too. All of them may still
# stand here when git ignores the file and does not track it.
#
# With -UsageOnly it reads usage.json and usage-today.json and no other data file, and holds
# them to data/projects.json. The data sync runs that before its commit, so a payload this
# guard refuses never reaches main.
#
# usage.json may hold only the top-level keys listed below and only registered projects. A
# private project there ships no daily rows, and its lifetime figures carry the day they were
# taken and hold still for that month. health-trend.json names no private or unregistered project.
#
# Two rules look at what the figures say. Every name on the withheld list of usage.json
# must be a project that file holds. The totals of backfill.json must fall in the band of
# dollars per million tokens that a count of all four token parts gives.
#
# It also fails when a file under status/data or dashboard/data quotes an access
# phrase of the gated design documents. The phrases are read from -PhraseFile,
# which exists only on the release machine; where it is absent, as on the deploy
# runner, one line says the comparison was skipped.
#
# Trailing-NUL handling (2026-06-14): the FUSE mount routinely null-pads the
# tail of these files after the 06:33 dashboard writers run (a valid JSON body
# followed by a run of 0x00). That is recoverable: stripping the trailing NULs
# leaves a byte-exact-to-HEAD body. So rather than failing the whole release,
# the guard now strips a trailing-NUL run and atomically heals the working-tree
# file (byte-level tmp + Move + readback), then validates the cleaned body.
# Embedded NUL bytes (a NUL anywhere before the trailing run) are real mid-file
# truncation and still fail hard. Empty files, non-brace tails, and parse
# failures still fail hard.
#
# Exit 0 when clean (or successfully healed); exit 1 listing the bad files.
# Called as Step 0 of release.ps1; also runnable standalone after any bulk
# status write. Pinned by check-status-json.selftest.mjs.

param(
  # The file workers/gated-docs/install-secrets.ps1 installs the phrases from.
  [string]$PhraseFile = 'X:\.secrets\YesAndEverything\gated-docs-access.txt',
  # Hold usage.json and usage-today.json to their rules, and read no other data file.
  [switch]$UsageOnly
)

$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

$bad    = @()
$healed = @()

# --- Status-card contract (2026-08-27, bar-raise finding yae-statusjson-contract-unversioned) ---
# status/index.html renders a project card off these keys unconditionally: project,
# displayName and version for the card head, lastReleaseAt for the freshness clock and
# the release line, workTreeClean and repoUrl for the meta row and the repo link, stale
# for the staleness pill, and tags for both the parked-cadence check and the tag pills.
# Every other field (milestone, completion, audit, barRaise, workQueueDepth) is
# legitimately optional: the page already renders a placeholder when a project has no
# active milestone, no bar-raise has run yet, or the queue concept does not apply to it.
# Gnosis shipped without `tags` for weeks with nothing to catch it; this is that catch.
# constellation.json is a portfolio roll-up, not a per-project card, and carries a
# different shape entirely, so it is exempt from this contract.
$SchemaVersion    = 1
$RequiredKeys     = @("project", "displayName", "version", "lastReleaseAt", "workTreeClean", "repoUrl", "stale", "tags")
$ContractExempt   = @("constellation.json")

# Mojibake byte signatures. These are the UTF-8 encodings of text that was
# already mojibake - a UTF-8 string decoded as cp1252 and re-encoded, the classic
# em-dash-to-garbage round trip. The result is VALID UTF-8 and parses clean, so
# every check below passes it while the dashboard renders rubbish;
# status/data/Ring.json carried three of them for weeks. Matched as raw bytes on
# purpose: putting the literal characters in this .ps1 would itself be an
# encoding hazard under PS 5.1's cp1252 default read of a BOM-less script.
$MOJIBAKE = @(
  @{ Name = "double-encoded punctuation"; Bytes = @(0xC3, 0xA2, 0xE2, 0x82, 0xAC) },
  @{ Name = "double-encoded A-tilde-cent"; Bytes = @(0xC3, 0x83, 0xC2, 0xA2) },
  @{ Name = "double-encoded A-circumflex-euro"; Bytes = @(0xC3, 0x82, 0xE2, 0x82, 0xAC) }
)

function Find-Mojibake([byte[]]$bytes, [int]$end) {
  foreach ($sig in $MOJIBAKE) {
    $pat = $sig.Bytes
    $limit = $end - $pat.Count
    for ($i = 0; $i -le $limit; $i++) {
      $hit = $true
      for ($k = 0; $k -lt $pat.Count; $k++) {
        if ($bytes[$i + $k] -ne $pat[$k]) { $hit = $false; break }
      }
      if ($hit) { return $sig.Name }
    }
  }
  return $null
}

# status/data/*.json AND the files the live dashboard actually reads. The
# dashboard files once crossed no guard at all, despite the header above claiming this
# script catches corruption before it ships to the live dashboard.
$targets = @()
Get-ChildItem "status\data\*.json" -ErrorAction SilentlyContinue | ForEach-Object {
  $targets += [PSCustomObject]@{ File = $_; IsStatusCard = ($ContractExempt -notcontains $_.Name) }
}
Get-ChildItem "dashboard\data\usage.json" -ErrorAction SilentlyContinue | ForEach-Object {
  $targets += [PSCustomObject]@{ File = $_; IsStatusCard = $false }
}
# status/index.html reads the one-day summary on every load.
Get-ChildItem "dashboard\data\usage-today.json" -ErrorAction SilentlyContinue | ForEach-Object {
  $targets += [PSCustomObject]@{ File = $_; IsStatusCard = $false }
}
Get-ChildItem "dashboard\data\queue.json" -ErrorAction SilentlyContinue | ForEach-Object {
  $targets += [PSCustomObject]@{ File = $_; IsStatusCard = $false }
}
# dashboard/index.html fetches these two on every load (bar-raise 2026-09-03,
# data-integrity-02) but neither ever crossed this guard, so a FUSE-truncated
# write to either would ship to production undetected same as usage.json would.
Get-ChildItem "dashboard\data\backfill.json" -ErrorAction SilentlyContinue | ForEach-Object {
  $targets += [PSCustomObject]@{ File = $_; IsStatusCard = $false }
}
Get-ChildItem "dashboard\data\health-trend.json" -ErrorAction SilentlyContinue | ForEach-Object {
  $targets += [PSCustomObject]@{ File = $_; IsStatusCard = $false }
}

# The files this run needs. With -UsageOnly they are also the only ones it checks.
$required = @("usage.json", "usage-today.json")
if ($UsageOnly) { $targets = @($targets | Where-Object { -not $_.IsStatusCard -and $required -contains $_.File.Name }) }
else { $required += @("backfill.json", "health-trend.json") }

# The listings above hide their own errors, so an empty tree used to pass as clean.
$cardCount = @($targets | Where-Object { $_.IsStatusCard }).Count
if ($cardCount -eq 0 -and -not $UsageOnly) { $bad += "status/data: no status card found, so nothing was checked" }
foreach ($file in $required) {
  if (-not (Test-Path -LiteralPath "dashboard/data/$file" -PathType Leaf)) { $bad += "dashboard/data/${file}: missing" }
}

# The files in the two folders that git ignores and does not track. The release machine keeps a
# few, for the dashboard it serves itself. Every other file there ships, because a release adds
# what is new and the deploy copies what is tracked. Only this folder's own repository is asked,
# because one around it may ignore the whole folder. If git cannot answer, the list stays empty
# and the three rules below judge every file.
. (Join-Path $PSScriptRoot "git-guard.ps1")
$registry = $null
$ignored  = @()
if (-not $UsageOnly) {
  $ignored = @(Invoke-Git --git-dir=.git ls-files --others --ignored --exclude-standard status/data dashboard/data)
  if ($LASTEXITCODE -ne 0) { Write-Host "WARN: git could not say which files it ignores here, so every file is judged as one that ships." -ForegroundColor Yellow }

  # The usage collector keeps its private state file in dashboard/data on the release machine, and
  # one line of .gitignore holds it back. So a file this run does not read may not ship at all.
  # -Force lists the hidden ones, which on Linux means every name that starts with a dot.
  $known = @("status/data/.gitkeep") + @($targets | ForEach-Object { "$($_.File.Directory.Parent.Name)/data/$($_.File.Name)" })
  foreach ($folder in @("status/data", "dashboard/data")) {
    if (-not (Test-Path -LiteralPath $folder -PathType Container)) { continue }
    $base = (Get-Item -LiteralPath $folder -Force).FullName.TrimEnd('\', '/')
    foreach ($f in @(Get-ChildItem -LiteralPath $folder -Recurse -Force -File)) {
      $rel = $folder + $f.FullName.Substring($base.Length).Replace('\', '/')
      if ($known -notcontains $rel -and $ignored -notcontains $rel) {
        $bad += "${rel}: would ship, and this guard knows no such data file (delete it, have git ignore it, or add it to the files this script reads)"
      }
    }
  }
}
try { $registry = Get-Content -LiteralPath "data/projects.json" -Raw -Encoding utf8 | ConvertFrom-Json }
catch { $bad += "data/projects.json: could not be read, so no file was held to the list of projects: $($_.Exception.Message)" }

# Every project in the registry has a status card, except one that reports usage only, and no
# other card ships. A private project's card did until 2026-08-19, with its review findings in it.
$listed = @()
if ($registry) {
  $listed = @($registry.projects | Where-Object { $_ -and $_.id })
  if ($listed.Count -eq 0) { $bad += "data/projects.json: lists no project, so no file was held to it" }
}
if ($registry -and -not $UsageOnly) {
  foreach ($p in $listed) {
    if (-not $p.usageOnly -and -not (Test-Path -LiteralPath "status/data/$($p.id).json" -PathType Leaf)) {
      $bad += "status/data/$($p.id).json: missing, and data/projects.json lists the project without usageOnly"
    }
  }
  $carded = @($listed | Where-Object { -not $_.usageOnly } | ForEach-Object { "$($_.id).json" })
  foreach ($card in @($targets | Where-Object { $_.IsStatusCard } | ForEach-Object { $_.File.Name })) {
    if ($carded -notcontains $card -and $ignored -notcontains "status/data/$card") {
      $bad += "status/data/${card}: would ship, and data/projects.json gives no project of that name a public card (delete the file, or register the project without usageOnly)"
    }
  }
}

# The work queue has been private since 2026-08-19, and one line in .gitignore is all that keeps
# this copy of it here. The live feed answers a sentinel in its place, so that alone may ship.
$queuePath = "dashboard/data/queue.json"
if (-not $UsageOnly -and $ignored -notcontains $queuePath -and (Test-Path -LiteralPath $queuePath -PathType Leaf)) {
  if (((Get-Content -LiteralPath $queuePath -Raw -Encoding utf8) -replace '\s', '') -cne '{"private":true}') {
    $bad += "${queuePath}: would ship, and it is not the private sentinel (the work queue is private: git rm --cached the file, and keep its line in .gitignore)"
  }
}

$targets | ForEach-Object {
  $path         = $_.File.FullName
  $name         = $_.File.Name
  $isStatusCard = $_.IsStatusCard
  $bytes        = [System.IO.File]::ReadAllBytes($path)
  $why          = $null
  $parsed       = $null

  if ($bytes.Length -eq 0) {
    $why = "empty file"
  }
  else {
    # Length of the trailing-NUL run (FUSE pad). $end = index past last real byte.
    $end = $bytes.Length
    while ($end -gt 0 -and $bytes[$end - 1] -eq 0) { $end-- }
    $trailingNul = $bytes.Length - $end

    if ($end -eq 0) {
      $why = "all NUL bytes (total truncation)"
    }
    else {
      # Embedded NUL anywhere before the trailing run = real mid-file truncation.
      $embedded = $false
      for ($i = 0; $i -lt $end; $i++) { if ($bytes[$i] -eq 0) { $embedded = $true; break } }

      if ($embedded) {
        $why = "embedded NUL bytes (mid-file truncation)"
      }
      else {
        $body = [System.Text.Encoding]::UTF8.GetString($bytes, 0, $end)
        if (-not $body.TrimEnd().EndsWith("}")) {
          $why = "does not end with a closing brace"
        }
        else {
          try { $parsed = $body | ConvertFrom-Json } catch { $why = "does not parse: $($_.Exception.Message)" }
        }

        if (-not $why) {
          $moji = Find-Mojibake $bytes $end
          if ($moji) { $why = "contains mojibake ($moji) - a string was decoded as cp1252 and re-encoded somewhere upstream" }
        }

        # Required-key + schema-version assertion, status cards only (see contract note above).
        if (-not $why -and $isStatusCard) {
          $propNames = @()
          if ($parsed -is [System.Management.Automation.PSCustomObject]) {
            $propNames = @($parsed.PSObject.Properties.Name)
          }
          foreach ($key in $RequiredKeys) {
            if ($propNames -notcontains $key) {
              $bad += "${name}: missing required key '$key' (status-card contract v$SchemaVersion)"
            }
          }
          # data-integrity-03: stale is a boolean and the dashboard counts it with
          # a strict comparison, so a writer that put a sentence there produced a
          # card that WAS stale and did not register as one. The sentence belongs
          # in staleReason. Assert the type rather than trusting the writers.
          if ($propNames -contains "stale" -and $parsed.stale -isnot [bool]) {
            $bad += "${name}: 'stale' is $($parsed.stale.GetType().Name), not a boolean; a reason belongs in 'staleReason'"
          }
          if ($propNames -contains "staleReason" -and $null -ne $parsed.staleReason -and $parsed.staleReason -isnot [string]) {
            $bad += "${name}: 'staleReason' is $($parsed.staleReason.GetType().Name), not a string"
          }
          if ($propNames -notcontains "schemaVersion") {
            $bad += "${name}: missing schemaVersion (expected $SchemaVersion)"
          }
          elseif ($parsed.schemaVersion -ne $SchemaVersion) {
            $bad += "${name}: schemaVersion $($parsed.schemaVersion) does not match expected $SchemaVersion"
          }
        }

        # Body is valid but the file carried trailing NUL pad: heal it byte-exact.
        if (-not $why -and $trailingNul -gt 0) {
          $clean = New-Object 'byte[]' $end
          [System.Array]::Copy($bytes, $clean, $end)
          $tmp = "$path.tmp"
          try {
            [System.IO.File]::WriteAllBytes($tmp, $clean)
            Move-Item -Force -LiteralPath $tmp -Destination $path
            $verify = [System.IO.File]::ReadAllBytes($path)
            if ($verify.Length -ne $end) {
              $why = "heal failed (readback length $($verify.Length) != $end)"
            }
            else {
              $mismatch = $false
              for ($i = 0; $i -lt $end; $i++) { if ($verify[$i] -ne $clean[$i]) { $mismatch = $true; break } }
              if ($mismatch) { $why = "heal failed (readback byte mismatch)" }
              else { $healed += "${name}: stripped $trailingNul trailing NUL byte(s)" }
            }
          }
          catch {
            $why = "heal failed: $($_.Exception.Message)"
          }
          finally {
            if (Test-Path -LiteralPath $tmp) { Remove-Item -Force -LiteralPath $tmp -ErrorAction SilentlyContinue }
          }
        }
      }
    }
  }

  if ($why) { $bad += "${name}: $why" }
}

# --- Gate-secret republish guard (2026-07-24, source of the phrases moved 2026-12-23) ---
# Review prose once quoted the gate phrases into topFinding fields, which then
# shipped to the public status tree. The phrases used to be read out of the two
# static gate pages; those pages are gone, so the list was always empty and the
# search never ran. They are read from the same file, with the same patterns, that
# workers/gated-docs/install-secrets.ps1 uses. Nothing here prints a phrase: a
# failure names the file that quotes one, never the text.
# File.Exists rather than Test-Path, because the default path names a drive the
# deploy runner does not have.
if (-not [System.IO.File]::Exists($PhraseFile)) {
  Write-Host "Gate-phrase comparison skipped: no phrases file on this machine."
}
else {
  $phraseText = [System.IO.File]::ReadAllText($PhraseFile)
  $needles = @()
  $unread  = @()
  $read    = 0
  $phrasePatterns = [ordered]@{
    "Hordes viewer" = 'hordes/\s+viewer: (.+)'
    "Hordes editor" = 'hordes/[^\r\n]*\r?\n\s+editor: (.+)'
    "Rising viewer" = 'brackish-rising/\s+viewer: (.+)'
    "Rising editor" = 'brackish-rising/[^\r\n]*\r?\n\s+editor: (.+)'
  }
  foreach ($label in $phrasePatterns.Keys) {
    $m = [regex]::Match($phraseText, $phrasePatterns[$label])
    $phrase = $(if ($m.Success) { $m.Groups[1].Value.Trim() } else { "" })
    # Under six characters a phrase would match ordinary words.
    if ($phrase.Length -lt 6) { $unread += $label; continue }
    $read++
    # As typed, and as a JSON writer escapes it (an apostrophe becomes \u0027).
    $needles += $phrase
    $needles += (ConvertTo-Json -InputObject $phrase -Compress).Trim('"')
  }
  $needles = @($needles | Sort-Object -Unique -CaseSensitive)

  if ($read -eq 0) {
    $bad += "gate-phrase comparison: the phrases file is present and no phrase could be read from it"
  }
  else {
    if ($unread.Count -gt 0) {
      Write-Host "WARN: the phrases file gave no usable phrase for: $($unread -join ', ')." -ForegroundColor Yellow
    }
    foreach ($folder in @("status\data", "dashboard\data")) {
      Get-ChildItem "$folder\*.json" -ErrorAction SilentlyContinue | Where-Object { -not $UsageOnly -or $required -contains $_.Name } | ForEach-Object {
        $text = [System.IO.File]::ReadAllText($_.FullName)
        foreach ($s in $needles) {
          if ($text.Contains($s)) {
            $bad += "$($_.Name): republishes an access phrase of the gated documents (rewrite the prose to name the finding without quoting the secret)"
            break
          }
        }
      }
    }
    Write-Host "Gate-phrase comparison ran: $read of $($phrasePatterns.Count) phrases read."
  }
}

# --- Private-telemetry projection guard (bar-raise 2026-09-03, security-01) ---
# The usage collector (X:\PortfolioOps\scripts\collect-usage.ps1) is out of this
# repo and out of this script's reach, but it writes straight into
# dashboard\data\usage.json here, so this is the one place left to catch it if it
# ever ships a private project's day-by-day spend again. D4 and D64 already settled
# that a private project's bare roster name and its all-time aggregate cost are fine
# on the public dashboard; what is never fine is the per-day series or a named
# spend-anomaly row, because those are the same health-judgement shape D64 keeps out
# of atRiskProjects and stalledProjects. Same roster _redact_constellation() in
# project-status.py uses, kept in sync by hand since it lives in the other repo.
$PrivateRoster = @("skylight", "counselor", "kounselor", "guardian", "coiledguardian", "signalrd", "architecture")

# The roster is typed by hand, and Architecture was missing from it while its daily rows shipped.
# The registry had it as usageOnly all along. So such a project counts as private in usage.json
# unless it stands here: these three stopped, and their daily rows were public before they did.
$PublicUsageOnly = @("lexi", "ring", "scheduler")

# Every top-level key the collector publishes. It once sent a list of scheduled tasks and one of
# unusual days, and the task list gave away a private project's daily spend. A key added to the
# collector goes here first, or the data sync, the release and the deploy refuse the feed.
$FeedKeys = @("generatedAt", "pricingVersion", "pricingNote", "oldestRecord", "dailyWindowDays", "dailyWindowFrom", "dailyCurvesWithheld", "dailyScopeNote", "projects")

# A private project's figures as one line of text, for comparing two copies. Names are sorted and
# every number is read as a double, so neither key order nor 5 against 5.0 counts as a change.
function Get-FigureText($value) {
  if ($null -eq $value) { return "null" }
  if ($value -is [System.Management.Automation.PSCustomObject]) {
    $parts = @($value.PSObject.Properties | Sort-Object Name | ForEach-Object { "$($_.Name)=$(Get-FigureText $_.Value)" })
    return "{" + ($parts -join ";") + "}"
  }
  $number = $value -as [double]
  if ($null -ne $number) { return $number.ToString("R", [System.Globalization.CultureInfo]::InvariantCulture) }
  return [string]$value
}

# Newer PowerShell may hand a date back as a date, not as the text in the file.
function Get-DayText($value) {
  if ($value -is [DateTime]) { return $value.ToString("yyyy-MM-dd", [System.Globalization.CultureInfo]::InvariantCulture) }
  return [string]$value
}

$usagePath = "dashboard/data/usage.json"
if (Test-Path -LiteralPath $usagePath) {
  $usageDoc = $null
  try { $usageDoc = Get-Content -LiteralPath $usagePath -Raw -Encoding utf8 | ConvertFrom-Json } catch { $usageDoc = $null }
  if ($usageDoc) {
    $feedNames = @()
    if ($usageDoc.projects) { $feedNames = @($usageDoc.projects.PSObject.Properties | ForEach-Object { $_.Name }) }
    if ($feedNames.Count -eq 0) { $bad += "usage.json: lists no project, so it would put an empty board in place of the last good one" }
    $private = @($PrivateRoster) + @($usageDoc.dailyCurvesWithheld | Where-Object { $_ })
    $private += @($listed | Where-Object { $_.usageOnly -and $PublicUsageOnly -notcontains $_.id } | ForEach-Object { $_.id })
    $dated = @()
    foreach ($projName in $feedNames) {
      # With no project listed the registry itself has already failed above.
      if ($listed.Count -gt 0 -and @($listed | ForEach-Object { $_.id }) -cnotcontains $projName) {
        $bad += "usage.json: projects.$projName is not in data/projects.json (register the project there before the collector first names it; usageOnly marks one whose daily spend is private)"
      }
      if ($private -notcontains $projName) { continue }
      $entry = $usageDoc.projects.$projName
      if (-not $entry) { continue }
      if ($entry.PSObject.Properties.Name -contains "daily" -and @($entry.daily).Count -gt 0) {
        $bad += "usage.json: projects.$projName.daily carries $(@($entry.daily).Count) row(s) of a private project's day-by-day spend (security-01: drop the daily[] array for private projects)"
      }
      # The collector may leave the lifetime figures out, and then there is nothing to date.
      if ($null -eq $entry.allTime -and $null -eq $entry.sessions -and $null -eq $entry.models) { continue }
      $day = [DateTime]::MinValue
      if (-not [DateTime]::TryParseExact((Get-DayText $entry.asOf), "yyyy-MM-dd", [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::None, [ref]$day)) {
        $bad += "usage.json: projects.$projName carries a private project's lifetime figures with no asOf date (they are a snapshot taken once a month, and asOf says which day)"
      }
      else { $dated += $projName }
    }

    # A private project's lifetime figures may move once a month. Two copies inside one month that
    # differ give its spend between them by subtraction, so the last committed copy is asked.
    if ($dated.Count -gt 0) {
      $last = $null
      $lastText = (Invoke-Git --git-dir=.git show "HEAD:$usagePath") -join "`n"
      if ($LASTEXITCODE -eq 0) { try { $last = $lastText | ConvertFrom-Json } catch { $last = $null } }
      if (-not $last -or -not $last.projects) {
        Write-Host "Monthly figures not compared: git gave no readable last copy of usage.json."
      }
      else {
        foreach ($projName in $dated) {
          $now = $usageDoc.projects.$projName
          $was = $last.projects.$projName
          if (-not $was -or -not $was.asOf) { continue }
          $nowDay = Get-DayText $now.asOf
          $wasDay = Get-DayText $was.asOf
          if ($nowDay.Substring(0, 7) -ne ($wasDay + "       ").Substring(0, 7)) { continue }
          $moved = @("allTime", "sessions", "models" | Where-Object { (Get-FigureText $now.$_) -cne (Get-FigureText $was.$_) })
          if ($nowDay -ne $wasDay) { $moved = @("asOf") + $moved }
          if ($moved.Count -gt 0) {
            $bad += "usage.json: projects.$projName changed $($moved -join ', ') inside one month, and the last commit holds the figures of $wasDay (a private project's lifetime figures move once a month)"
          }
        }
      }
    }

    $extra = @($usageDoc.PSObject.Properties | ForEach-Object { $_.Name } | Where-Object { $FeedKeys -cnotcontains $_ })
    if ($extra.Count -gt 0) {
      $bad += "usage.json: carries $($extra -join ', ') at the top level, which the public feed does not hold (security-01: keep it out of the feed, or add a harmless key to this script first)"
    }
    # The withheld list tells the dashboard which projects in this feed ship no daily rows.
    # A name the feed does not hold has no reader, and it publishes a project the collector
    # left out on purpose. Case counts, because the dashboard looks names up exactly.
    $strays = @($usageDoc.dailyCurvesWithheld | Where-Object { $_ -and ($feedNames -cnotcontains $_) })
    if ($strays.Count -gt 0) {
      $bad += "usage.json: dailyCurvesWithheld names $($strays -join ', '), and the feed holds no such project (the collector must leave out of this list what it leaves out of the feed)"
    }
  }
}

# The one-day summary and the backfill carry nothing but spend for named days, so a private
# project has no place in either, not even by name (2026-12-23). A project with no status card
# has no reader in the one-day summary. That is a warning only: the collector still writes such
# names on the local machine, so a failure would stop every release. The sync workflow leaves
# them out, but a release that commits the local copy publishes them until the next sync.
foreach ($file in @("usage-today.json", "backfill.json" | Where-Object { $required -contains $_ })) {
  $doc = $null
  # A file that is missing or does not parse has already failed above.
  try { $doc = Get-Content -LiteralPath "dashboard/data/$file" -Raw -Encoding utf8 | ConvertFrom-Json } catch { $doc = $null }
  if (-not $doc -or -not $doc.projects) { continue }
  $cardless = @()
  foreach ($projName in @($doc.projects.PSObject.Properties | ForEach-Object { $_.Name })) {
    if ($PrivateRoster -contains $projName.ToLowerInvariant()) {
      $bad += "${file}: projects.$projName carries a private project's spend for named days (security-01: drop private-roster projects from this file)"
    }
    elseif ($file -eq "usage-today.json" -and -not (Test-Path -LiteralPath "status/data/$projName.json" -PathType Leaf)) { $cardless += $projName }
  }
  if ($cardless.Count -gt 0) {
    Write-Host "WARN: $file names projects with no status card: $($cardless -join ', ')." -ForegroundColor Yellow
  }
}

# The health history keeps a row for 90 days, so a name that slipped in from a stray card stays on
# the site long after the card is gone. usageOnly alone is no fault here: Ring and Scheduler had
# public cards on the days their rows are for.
if (-not $UsageOnly) {
  $trendDoc = $null
  # A file that is missing or does not parse has already failed above.
  try { $trendDoc = Get-Content -LiteralPath "dashboard/data/health-trend.json" -Raw -Encoding utf8 | ConvertFrom-Json } catch { $trendDoc = $null }
  $inTrend = @($trendDoc.rows | Where-Object { $_ -and $_.projects } | ForEach-Object { $_.projects.PSObject.Properties } | ForEach-Object { $_.Name } | Sort-Object -Unique -CaseSensitive)
  foreach ($projName in $inTrend) {
    if ($PrivateRoster -contains $projName) {
      $bad += "health-trend.json: names $projName, a private project (take it out of every row)"
    }
    elseif ($listed.Count -gt 0 -and @($listed | ForEach-Object { $_.id }) -cnotcontains $projName) {
      $bad += "health-trend.json: names $projName, which is not in data/projects.json (take it out of every row, or register the project)"
    }
  }
}

# The dashboard adds the backfill's tokens to totals that count input, output, cache reads, and
# cache writes, so the backfill must count all four. Its dollars always did. When its tokens
# were input and output alone, the totals came to 58 dollars per million. The same estimate over
# all four parts comes to about 1.51, and single projects run from 1.17 to 1.76. The band is two
# of the prices the estimate uses: 0.50 for a cache read, the cheapest of them, and 5.00
# for plain input, which a total that is nearly all cache reads stays well under. Only the totals
# are held to it, because one project's leftover after measured days can be small and lopsided.
$BackfillFloor   = 0.5
$BackfillCeiling = 5.0
$backfillDoc = $null
# A file that is missing or does not parse has already failed above.
if (-not $UsageOnly) {
  try { $backfillDoc = Get-Content -LiteralPath "dashboard/data/backfill.json" -Raw -Encoding utf8 | ConvertFrom-Json } catch { $backfillDoc = $null }
}
if ($backfillDoc) {
  $estTokens = $backfillDoc.totals.estTokens -as [double]
  $estCost   = $backfillDoc.totals.estCostUSD -as [double]
  if (-not ($estTokens -gt 0) -or -not ($estCost -gt 0)) {
    $bad += "backfill.json: totals.estTokens and totals.estCostUSD must both be numbers above zero, so its price per token was not checked"
  }
  else {
    $perMillion = $estCost / $estTokens * 1e6
    if ($perMillion -lt $BackfillFloor -or $perMillion -gt $BackfillCeiling) {
      $bad += [string]::Format([System.Globalization.CultureInfo]::InvariantCulture,
        "backfill.json: totals come to {0:0.00} dollars per million tokens, outside {1:0.00} to {2:0.00} (count all four token parts: input, output, cache reads, and cache writes)",
        $perMillion, $BackfillFloor, $BackfillCeiling)
    }
  }
}

if ($healed.Count -gt 0) {
  Write-Host "Healed trailing-NUL padding (FUSE) on:" -ForegroundColor Yellow
  $healed | ForEach-Object { Write-Host "  $_" -ForegroundColor Yellow }
}

if ($bad.Count -gt 0) {
  Write-Host "FAIL: dashboard JSON is corrupt, missing or carries what it should not:" -ForegroundColor Red
  $bad | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
  if (-not $UsageOnly) { Write-Host "Restore the last good version (git show HEAD:status/data/<file>) before releasing." -ForegroundColor Yellow }
  exit 1
}

if ($UsageOnly) {
  Write-Host "usage.json and usage-today.json pass. No other file in the two data folders was read." -ForegroundColor Green
  exit 0
}
Write-Host "All status/data JSONs parse clean ($cardCount status cards, $($targets.Count) files)." -ForegroundColor Green
exit 0
