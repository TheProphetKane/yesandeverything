# record-status-write-failure.ps1 - mark Everything's card stale after its status write failed.
#
# release.ps1 calls this from the catch around write-dashboard-status.ps1. A console line is
# gone when the window closes and this step runs unattended, so the failure goes on the card
# as `stale` (a boolean, which is what the dashboard counts) and `staleReason` (the sentence).
#
# Two rules, both learned from the block this replaced (2026-12-23):
#   - staleReason is published as written, so it is a fixed sentence. The error text can hold
#     a path from this machine, so it stays on the console.
#   - the public copy is projected again here. Step 4 of the release compares the two copies,
#     so a flag on the canonical one alone stopped the release this script exists to let past.
#
# Exit 0 = the two copies agree and the release may go on. Exit 1 = they may not, so the
# release stops here, with the first error printed rather than Step 4's advice about hand edits.
#
# EVERYTHING_STATUS_DIR points a self-test at a scratch folder, as it does for the writer, and
# no projection runs then unless -Projector names one. Pinned by
# scripts/status-write-failure.selftest.mjs.

param(
    # The error the status write failed with. Printed, never published.
    [string]$Message = "no message",
    [string]$Projector = ""
)

$ErrorActionPreference = "Stop"
$TestDir = $env:EVERYTHING_STATUS_DIR
$DataDir = $(if ($TestDir) { $TestDir } else { "X:\PortfolioOps\status\data" })
$JsonPath = Join-Path $DataDir "Everything.json"
if (-not $Projector -and -not $TestDir) { $Projector = "X:\PortfolioOps\scripts\project-status.py" }

function Stop-Release($why) {
    Write-Host "Aborting release: $why" -ForegroundColor Red
    Write-Host "         The status write failed first, with: $Message" -ForegroundColor Red
    exit 1
}

Write-Host "WARN: YaE status write failed ($Message). Dashboard card may be stale." -ForegroundColor Yellow

# With no canonical file the projector deletes the public copy, so it must not run.
if (-not (Test-Path -LiteralPath $JsonPath)) { Stop-Release "the canonical Everything.json is missing." }

# A file that does not parse is left exactly as it is: rewriting it would lose the review and
# audit blocks somebody can still recover by hand.
$j = $null
try { $j = [System.IO.File]::ReadAllText($JsonPath) | ConvertFrom-Json } catch { $j = $null }
if ($j -isnot [System.Management.Automation.PSCustomObject]) { Stop-Release "the canonical Everything.json does not parse. It was left untouched." }

$tmp = "$JsonPath.tmp"
try {
    $note = "The last status write failed, so this card may be out of date."
    $j | Add-Member -Force -NotePropertyName stale -NotePropertyValue $true
    $j | Add-Member -Force -NotePropertyName staleReason -NotePropertyValue $note
    $out = ($j | ConvertTo-Json -Depth 30) -replace "`r`n", "`n"
    [System.IO.File]::WriteAllText($tmp, $out + "`n", [System.Text.UTF8Encoding]::new($false))
    $null = [System.IO.File]::ReadAllText($tmp) | ConvertFrom-Json   # parse before replacing the live file
    Move-Item -Force -LiteralPath $tmp -Destination $JsonPath
    Write-Host "Recorded the failure on the canonical status file so the card says so." -ForegroundColor Yellow
} catch {
    # Best effort: an unmarked card must not stop a release that is otherwise fine.
    Write-Host "WARN: could not record the status-write failure durably either ($_)." -ForegroundColor Yellow
    Remove-Item -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
}

# Runs even when the record failed: the writer may have died after it replaced the canonical
# file and before it projected the public copy.
if ($Projector) {
    & python $Projector Everything
    if ($LASTEXITCODE -ne 0) { Stop-Release "the public copy of Everything.json could not be refreshed." }
}
exit 0
