# check-secret-exposure.ps1 - receiving-side secret-shape scan.
#
# Every artifact another project pushes into this public repository (today: the
# landing-page patch and the workers/gated-docs directory that Here Be Hordes' and
# Brackish Rising's own publish-gdd.ps1 write into, run from those repos, not this
# one) lands here without ever crossing this repo's own commit tooling first. A
# publisher's own gate cannot reach across repositories, so this is the backstop
# on the receiving side (D62, 2026-09-02, queue row yae-receiving-side-secret-scan).
#
# The pattern list came from X:\BrackishRising\scripts\check_secret_exposure.py and has
# differed from it since 2026-12-23: this copy also holds the two current provider key
# shapes, whose second hyphen ended the older pattern's match. It looks for a Discord
# webhook URL, a PEM private key, a GitHub personal access token (classic or
# fine-grained), an OpenAI or Anthropic API key, or a secret-named key
# assigned a high-entropy hex value. The hex branch is anchored to a secret-shaped
# key for the same reason the source does: a bare 40-hex run is indistinguishable
# from a git commit SHA, which appears throughout this repo's own prose.
#
# Scans every git-TRACKED file's content (git ls-files), not just staged files, so
# it also catches an artifact that another repo's script committed directly with
# its own git invocation and never routed through push-to-github.ps1 at all -
# which is exactly the shape publish-gdd.ps1 uses. Run standalone, from
# push-to-github.ps1 (local pre-push path), and from the Actions deploy workflow
# (receiving side for a push that bypassed the local script entirely).
#
# Every text file is read whole, whatever its size. The files left unread are the binary
# types .gitattributes names, *.example templates, and any file that cannot be opened,
# and each one is printed. Pinned by scripts/check-secret-exposure.selftest.mjs.
#
# Exit 0 = clean. Exit 2 = a likely secret is tracked, or git could not list the tracked
# files, or it listed none, because a scan of nothing proves nothing.

$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

$ContentPatterns = @(
    'discord\.com/api/webhooks/\d{6,}/[A-Za-z0-9_\-]{20,}',   # Discord webhook URL
    '-----BEGIN [A-Z ]*PRIVATE KEY-----',                     # PEM private key
    '\bghp_[A-Za-z0-9]{36,}\b',                                # GitHub PAT (classic)
    '\bgithub_pat_[A-Za-z0-9_]{22,}\b',                        # GitHub PAT (fine-grained)
    '\bsk-[A-Za-z0-9]{20,}\b',                                 # older provider key, no second hyphen
    '\bsk-ant-[A-Za-z0-9_\-]{20}',                             # Anthropic API key
    '\bsk-proj-[A-Za-z0-9_\-]{20}',                            # OpenAI project key
    '(?i:secret|token|api[_-]?key|access[_-]?key|password|passwd)["''\s]*[:=]["''\s]*[0-9a-fA-F]{32,}'
)

$binary = @()
if (Test-Path -LiteralPath ".gitattributes") {
    # Through .NET for the same reason as the scan below: this is a dotfile.
    $binary = @([System.IO.File]::ReadAllLines((Join-Path (Get-Location) ".gitattributes")) |
        ForEach-Object { if ($_ -match '^\*(\.[A-Za-z0-9]+)\s+binary\s*$') { $Matches[1] } })
}

# The listing is read as raw UTF-8 with a zero byte after each name. A plain "git ls-files"
# quotes and escapes an accented name, and Windows PowerShell decodes the unescaped one in the
# console's own code page; either way the name no longer matches the file on disk.
$listing = ""
$fault = $null
try {
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = "git"
    $start.Arguments = "ls-files -z"
    $start.WorkingDirectory = (Get-Location).ProviderPath
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true
    $start.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $git = [System.Diagnostics.Process]::Start($start)
    $listing = $git.StandardOutput.ReadToEnd()
    $git.WaitForExit()
    if ($git.ExitCode -ne 0) { $fault = "git could not list the tracked files (exit $($git.ExitCode))" }
} catch { $fault = "git could not list the tracked files ($($_.Exception.Message))" }
$files = @($listing.Split([char]0) | Where-Object { $_ })
if (-not $fault -and $files.Count -eq 0) { $fault = "git lists no tracked file" }
if ($fault) {
    Write-Host "check-secret-exposure: FAIL - $fault, so nothing was scanned." -ForegroundColor Red
    exit 2
}

$hits = @()
$skipped = @()

foreach ($rel in $files) {
    if ($rel -match '\.example$') { $skipped += "$rel (example template)"; continue }
    if ($binary -contains [System.IO.Path]::GetExtension($rel)) { $skipped += "$rel (binary)"; continue }
    $full = Join-Path (Get-Location) $rel
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { $skipped += "$rel (not on disk)"; continue }
    # Read through .NET, not Get-Item or Get-Content: PowerShell 7.6 on the Ubuntu
    # Actions runner stopped resolving a hidden dotfile through Get-Item without -Force,
    # which crashed this guard and failed every deploy from 2026-09-10 on.
    $text = $null
    try { $text = [System.IO.File]::ReadAllText($full) } catch { $skipped += "$rel (could not be read)"; continue }
    if (-not $text) { continue }
    foreach ($pat in $ContentPatterns) {
        if ($text -match $pat) {
            $hits += "${rel}: contents look like a live secret (matched: $pat)"
            break
        }
    }
}

foreach ($s in $skipped) { Write-Host "  not read: $s" -ForegroundColor DarkGray }

if ($hits.Count -gt 0) {
    Write-Host "check-secret-exposure: FAIL - $($hits.Count) possible secret(s) tracked:" -ForegroundColor Red
    $hits | ForEach-Object { Write-Host "  $_" -ForegroundColor Yellow }
    Write-Host "git rm --cached the file, gitignore it, and rotate the secret if it ever reached a remote." -ForegroundColor Yellow
    exit 2
}

Write-Host "check-secret-exposure: OK ($($files.Count) tracked files, $($files.Count - $skipped.Count) read, none secret-shaped)." -ForegroundColor Green
exit 0
