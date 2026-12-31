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
# assigned a value of 32 or more key characters. That branch is anchored to a secret-shaped
# key for the same reason the source does: a bare 40-hex run is indistinguishable
# from a git commit SHA, which appears throughout this repo's own prose. It took only
# hexadecimal until 2026-12-25, so the session signing key workers/gated-docs/setup.ps1
# writes (base64) and a Cloudflare token assignment both passed. A made-up secret in a test
# is put together from pieces for that reason.
#
# It also holds the seven shapes scripts/hooks/pre-commit refuses and this list lacked: the
# payment provider's live, restricted, and webhook keys, an Amazon access key id, a Slack
# token, a Supabase access token, and a Resend key. Each is matched in the case the hook
# matches it in, because -match reads every other pattern here in either case. An eighth, the
# webhook address on Discord's older host name (discordapp.com), was missed until 2026-12-31.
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
# and each one is printed. A tracked file missing from the disk is read from the index,
# because the next commit still holds it. Pinned by scripts/check-secret-exposure.selftest.mjs.
#
# With -Since <ref> it reads the lines added by each commit after that ref instead. A push
# publishes every waiting commit, so a secret that one of them added and a later one removed
# is published too, and the files show nothing. Pinned by scripts/push-to-github.selftest.mjs.
#
# Exit 0 = clean. Exit 2 = a likely secret is tracked, or git could not list the tracked
# files, or it listed none, because a scan of nothing proves nothing.

param([string]$Since = "")

$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

$ContentPatterns = @(
    'discord(?:app)?\.com/api/webhooks/\d{6,}/[A-Za-z0-9_\-]{20,}', # Discord webhook URL, on either host name
    '-----BEGIN [A-Z ]*PRIVATE KEY-----',                     # PEM private key
    '\bghp_[A-Za-z0-9]{36,}\b',                                # GitHub PAT (classic)
    '\bgithub_pat_[A-Za-z0-9_]{22,}\b',                        # GitHub PAT (fine-grained)
    '\bsk-[A-Za-z0-9]{20,}\b',                                 # older provider key, no second hyphen
    '\bsk-ant-[A-Za-z0-9_\-]{20}',                             # Anthropic API key
    '\bsk-proj-[A-Za-z0-9_\-]{20}',                            # OpenAI project key
    '(?-i:sk_live_[A-Za-z0-9]{8})',                           # payment provider live key
    '(?-i:rk_live_[A-Za-z0-9]{8})',                           # payment provider restricted key
    '(?-i:whsec_[A-Za-z0-9]{16})',                            # payment provider webhook signing key
    '(?-i:AKIA[0-9A-Z]{16})',                                 # Amazon access key id
    '(?-i:xox[baprs]-[A-Za-z0-9-]{10,})',                     # Slack token
    '(?-i:sbp_[a-f0-9]{40})',                                 # Supabase access token
    '(?-i:\bre_[A-Za-z0-9]{24,})',                           # Resend key
    '(?i:secret|token|api[_-]?key|access[_-]?key|password|passwd)["''\s]*[:=]["''\s]*[A-Za-z0-9+/_=-]{32,}'
)

$binary = @()
if (Test-Path -LiteralPath ".gitattributes") {
    # Through .NET for the same reason as the scan below: this is a dotfile.
    $binary = @([System.IO.File]::ReadAllLines((Join-Path (Get-Location) ".gitattributes")) |
        ForEach-Object { if ($_ -match '^\*(\.[A-Za-z0-9]+)\s+binary\s*$') { $Matches[1] } })
}

# What a git command wrote, as bytes. Its error stream is left alone.
function Read-Git([string]$Arguments) {
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = "git"
    $start.Arguments = $Arguments
    $start.WorkingDirectory = (Get-Location).ProviderPath
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true
    $git = [System.Diagnostics.Process]::Start($start)
    $held = New-Object System.IO.MemoryStream
    $git.StandardOutput.BaseStream.CopyTo($held)
    $git.WaitForExit()
    [pscustomobject]@{ ExitCode = $git.ExitCode; Bytes = $held.ToArray() }
}

if ($Since) {
    # Read as text whatever git takes a file for, with the zero bytes dropped, so UTF-16 is read
    # too. Each hunk is counted out by its header: an added line can itself look like a header.
    $skip = @($binary | ForEach-Object { '":(exclude)*' + $_ + '"' }) + '":(exclude)*.example"'
    $fault = $null
    try {
        $log = Read-Git ("-c core.quotepath=on log -p -m --text --unified=0 --no-color --no-ext-diff --no-textconv --no-renames " +
            "--src-prefix=a/ --dst-prefix=b/ --format=""commit %h"" ""$Since..HEAD"" -- . " + ($skip -join " "))
        if ($log.ExitCode -ne 0) { $fault = "git could not list the commits after $Since (exit $($log.ExitCode))" }
    } catch { $fault = "git could not list the commits after $Since ($($_.Exception.Message))" }
    if ($fault) {
        Write-Host "check-secret-exposure: FAIL - $fault, so nothing was scanned." -ForegroundColor Red
        exit 2
    }
    $hits = @()
    $commit = $file = ""
    $old = $new = 0
    $added = New-Object System.Text.StringBuilder
    foreach ($line in [System.Text.Encoding]::GetEncoding(28591).GetString($log.Bytes).Replace("`0", "").Split("`n")) {
        if ($old -gt 0 -or $new -gt 0) {
            if ($line.StartsWith("+")) { $new--; [void]$added.Append($line.Substring(1)).Append("`n") }
            elseif ($line.StartsWith("-")) { $old-- }
            if ($old -gt 0 -or $new -gt 0) { continue }
            $text = $added.ToString()
            [void]$added.Clear()
            foreach ($pat in $ContentPatterns) {
                if ($text -match $pat) { $hits += "commit $commit, ${file}: an added line looks like a live secret (matched: $pat)"; break }
            }
        }
        elseif ($line -match '^commit ([0-9a-f]+)$') { $commit = $Matches[1] }
        elseif ($line -match '^\+\+\+ "?b/(.+?)"?\t?$') { $file = $Matches[1] }
        elseif ($line -match '^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@') {
            $old = $(if ($Matches[1]) { [int]$Matches[1] } else { 1 })
            $new = $(if ($Matches[2]) { [int]$Matches[2] } else { 1 })
        }
    }
    if ($hits.Count -gt 0) {
        Write-Host "check-secret-exposure: FAIL - $($hits.Count) possible secret(s) in commits not pushed yet:" -ForegroundColor Red
        $hits | Select-Object -Unique | ForEach-Object { Write-Host "  $_" -ForegroundColor Yellow }
        Write-Host "A push publishes every waiting commit. Take the line out of the commit that added it; a later commit that removes it still publishes it." -ForegroundColor Yellow
        exit 2
    }
    Write-Host "check-secret-exposure: OK (no commit after $Since adds a secret shape)." -ForegroundColor Green
    exit 0
}

# The listing is read as raw UTF-8 with a zero byte after each name. A plain "git ls-files"
# quotes and escapes an accented name, and Windows PowerShell decodes the unescaped one in the
# console's own code page; either way the name no longer matches the file on disk. Each name
# comes with the id of its copy in the index, which stands in for a file missing from the disk.
$listing = ""
$fault = $null
try {
    $listed = Read-Git "ls-files -s -z"
    $listing = [System.Text.Encoding]::UTF8.GetString($listed.Bytes)
    if ($listed.ExitCode -ne 0) { $fault = "git could not list the tracked files (exit $($listed.ExitCode))" }
} catch { $fault = "git could not list the tracked files ($($_.Exception.Message))" }
$files = @($listing.Split([char]0) | Where-Object { $_ })
if (-not $fault -and $files.Count -eq 0) { $fault = "git lists no tracked file" }
if ($fault) {
    Write-Host "check-secret-exposure: FAIL - $fault, so nothing was scanned." -ForegroundColor Red
    exit 2
}

$hits = @()
$skipped = @()

foreach ($entry in $files) {
    $facts, $rel = $entry.Split([char[]]"`t", 2)
    if ($rel -match '\.example$') { $skipped += "$rel (example template)"; continue }
    if ($binary -contains [System.IO.Path]::GetExtension($rel)) { $skipped += "$rel (binary)"; continue }
    $full = Join-Path (Get-Location) $rel
    # Read through .NET, not Get-Item or Get-Content: PowerShell 7.6 on the Ubuntu
    # Actions runner stopped resolving a hidden dotfile through Get-Item without -Force,
    # which crashed this guard and failed every deploy from 2026-09-10 on.
    $text = $null
    try {
        if (Test-Path -LiteralPath $full -PathType Leaf) { $text = [System.IO.File]::ReadAllText($full) }
        else {
            $copy = Read-Git "cat-file blob $($facts.Split(' ')[1])"
            if ($copy.ExitCode -ne 0) { $skipped += "$rel (not on disk, and git could not read its copy)"; continue }
            $text = (New-Object System.IO.StreamReader((New-Object System.IO.MemoryStream(,$copy.Bytes)), $true)).ReadToEnd()
        }
    } catch { $skipped += "$rel (could not be read)"; continue }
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
