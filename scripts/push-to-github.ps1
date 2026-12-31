# push-to-github.ps1
# Commit + push YesAndEverything. Auto-detects what changed and writes a
# matching commit message. GitHub Pages auto-deploys from main root within
# ~30 seconds of push landing.
#
# No confirmation prompts (per use_release_scripts memory).
#
# -Path scopes the staging to explicit pathspecs. Without it the script stages
# everything, which sweeps whatever another session left staged into this
# commit. Pass -Path when you are shipping a targeted edit:
#   .\scripts\push-to-github.ps1 -Path projects/gnosis/index.html
#
# -Message gives the commit's subject in place of the composed one.

param(
    # The one parameter that takes a bare value, so a second path typed without a comma is refused.
    [Parameter(Position = 0)]
    [string[]]$Path = @(),
    # The commit's subject, which the status page and the dashboard print. A push of status copies
    # alone keeps the subject the version rule knows, whatever is given here.
    [string]$Message = "",
    # Commit everything in the index, including whatever another session staged.
    # Required only when the tree is genuinely not yours alone; see the guard below.
    [switch]$All,
    # Files release.ps1 rewrote itself and nobody had edited. They ship like any other path, but
    # the commit subject does not count them as a release. This stages nothing by itself.
    [string[]]$OwnWrite = @(),
    # Run the branch, origin, and staged-file checks, then stop. release.ps1 asks this before Step 1.
    [switch]$CheckOnly
)

$ErrorActionPreference = "Stop"
$here = $PSScriptRoot
$repoRoot = Resolve-Path (Join-Path $here "..")
Set-Location $repoRoot

# --- FUSE-mount git safety: clear stale locks ONLY if no live git process. ---
. (Join-Path $here "git-guard.ps1")
Assert-GitSafe -RepoRoot $repoRoot

# Helper: bail if previous git command failed.
function Assert-GitOk($step) {
    if ($LASTEXITCODE -ne 0) {
        Write-Host "git $step failed (exit $LASTEXITCODE)." -ForegroundColor Red
        exit $LASTEXITCODE
    }
}

# --- Can a push from here ship anything? ---
# Both pushes below name main, whatever is checked out. A run from a linked worktree or from
# another branch committed there, pushed a main that had not moved, printed Done, and shipped
# nothing (2026-12-23). A run behind origin committed first and was rejected after, and the
# stranded commit then stopped publish-status.py. All of it is refused here, before anything
# is staged.
function Assert-CanShip {
    $gitDirs = @(Invoke-Git rev-parse --path-format=absolute --git-dir --git-common-dir)
    Assert-GitOk "rev-parse"
    $mainFolder = Split-Path -Parent $gitDirs[1]
    if ($gitDirs[0] -ne $gitDirs[1]) {
        Write-Host "Refusing to ship from a linked worktree: a push from here sends the main folder's branch, not this one." -ForegroundColor Red
        Write-Host "    Bring the change onto main in $mainFolder and run the script there." -ForegroundColor Red
        exit 1
    }
    $branch = "$(Invoke-Git branch --show-current)".Trim()
    Assert-GitOk "branch"
    if ($branch -ne "main") {
        $where = $(if ($branch) { "branch $branch" } else { "a detached HEAD" })
        Write-Host "Refusing to ship from ${where}: only main is pushed." -ForegroundColor Red
        Write-Host "    Bring the change onto main in $mainFolder and run the script there." -ForegroundColor Red
        exit 1
    }
    Invoke-Git fetch -q origin "+refs/heads/main:refs/remotes/origin/main"
    Assert-GitOk "fetch"
    Invoke-Git merge-base --is-ancestor refs/remotes/origin/main HEAD
    if ($LASTEXITCODE -eq 1) {
        Write-Host "Refusing to ship: origin/main holds a commit this folder lacks, so the push would be rejected." -ForegroundColor Red
        Write-Host "    Bring it in first: python scripts/pull-safe.py" -ForegroundColor Red
        exit 1
    }
    Assert-GitOk "merge-base"
}

# After a push: origin/main has to hold the commit this run set out to send. The commit is named
# before the push, because another session can move HEAD while the push runs.
function Assert-Shipped($commit) {
    Invoke-Git merge-base --is-ancestor $commit refs/remotes/origin/main
    if ($LASTEXITCODE -ne 0) {
        Write-Host "The push ended without an error, but origin/main does not hold $commit. Nothing shipped." -ForegroundColor Red
        exit 1
    }
}

# Unscoped-commit guard (D5). An unscoped commit here takes the WHOLE index, and
# unattended routines commit in this repository constantly, so the window where
# somebody else has work staged is not rare. The script already carried a comment
# warning about this, and the warning was not enough: it bit twice in one week.
#
# -Path is deliberately NOT made mandatory. The unscoped form is right when a release
# really does mean the whole tree, and a flag nobody can avoid is one people learn to
# pass without reading. What is checked instead is whether anything is staged that this
# run did not stage, which is the difference the old comment could not express.
#
# -CheckOnly asks this too, because release.ps1 rewrites its own files before the push.
function Get-Staged {
    $names = @(Invoke-Git diff --cached --name-only | Where-Object { $_ })
    Assert-GitOk "diff"
    $names
}
function Assert-IndexMine([string[]]$Unexpected) {
    if ($Path.Count -gt 0 -or $All -or $Unexpected.Count -eq 0) { return }
    Write-Host ""
    Write-Host "Refusing an unscoped commit: $($Unexpected.Count) file(s) were already staged before this run started." -ForegroundColor Red
    foreach ($u in $Unexpected) { Write-Host "    $u" -ForegroundColor Red }
    Write-Host ""
    Write-Host "An unscoped commit takes the whole index, so these would ship inside this release" -ForegroundColor Red
    Write-Host "under its message (decision D5). Either scope it, which takes a staged deletion too:" -ForegroundColor Red
    Write-Host "    .\scripts\release.ps1 -Path <your files>" -ForegroundColor Red
    Write-Host "or commit your files by hand with a pathspec, then run .\scripts\release.ps1." -ForegroundColor Red
    Write-Host "Last resort, when every file above belongs in this commit. It skips the release checks:" -ForegroundColor Red
    Write-Host "    .\scripts\push-to-github.ps1 -All" -ForegroundColor Red
    exit 1
}

Assert-CanShip
if ($CheckOnly) {
    Assert-IndexMine @(Get-Staged)
    exit 0
}

# --- Integrity guards: stop bad pushes from going live. ---
# 1. Every page must end with </html>, because a truncated page is silent
#    breakage. The pages read are the tracked ones and the new ones this run
#    is about to stage. The deploy workflow reads every tracked page again.
# 2. CNAME must contain exactly "yesandeverything.com". The domain itself is
#    held in the repository's Pages settings, and a workflow deploy ignores
#    this file. The deploy workflow compares it too, so a blank or altered
#    CNAME stops the next deploy.
# 3. hordes/index.html and brackish-rising/index.html must not exist. The
#    gated-docs Worker serves both design documents, and this repository is
#    public, so a page back at either path puts the document in public
#    history. The deploy workflow holds the same rule, but only after the push.
$newSpec = @(if ($Path.Count -gt 0) { $Path } else { "*.html" })
$pages = @(Invoke-Git -c core.quotepath=off ls-files "*.html")
Assert-GitOk "ls-files"
$pages += @(Invoke-Git -c core.quotepath=off ls-files --others --exclude-standard "--" @newSpec | Where-Object { $_ -like "*.html" })
Assert-GitOk "ls-files"
$cut = @($pages | Select-Object -Unique | Where-Object {
    $file = Join-Path $repoRoot $_
    (Test-Path -LiteralPath $file) -and -not [System.IO.File]::ReadAllText($file).TrimEnd().EndsWith("</html>", [System.StringComparison]::Ordinal)
})
foreach ($page in $cut) { Write-Host "INTEGRITY FAIL: $page does not end with </html>." -ForegroundColor Red }
if ($cut.Count -gt 0) { exit 1 }

$cnamePath = Join-Path $repoRoot "CNAME"
if (Test-Path $cnamePath) {
    $cname = (Get-Content -Encoding utf8 $cnamePath -Raw).Trim()
    if ($cname -ne "yesandeverything.com") {
        Write-Host "INTEGRITY FAIL: CNAME should be 'yesandeverything.com' but contains: '$cname'" -ForegroundColor Red
        exit 1
    }
}

foreach ($stale in @("hordes/index.html", "brackish-rising/index.html")) {
    if (Test-Path (Join-Path $repoRoot $stale)) {
        Write-Host "INTEGRITY FAIL: $stale exists again. The design documents are served" -ForegroundColor Red
        Write-Host "by the gated-docs Worker and must not be committed to this public repo." -ForegroundColor Red
        exit 1
    }
}

# Unmerged files. No redirect of git's error stream: under "Stop" one line-ending
# warning there became a terminating error, and the catch that used to sit here read
# it as "no conflicts", so a scoped push shipped the markers (2026-12-23).
$conflicted = @(Invoke-Git diff --name-only --diff-filter=U | Where-Object { $_ })
Assert-GitOk "diff"
if ($conflicted.Count -gt 0) {
    Write-Host "INTEGRITY FAIL: unresolved merge conflicts in:" -ForegroundColor Red
    $conflicted | ForEach-Object { Write-Host "  $_" -ForegroundColor Yellow }
    exit 1
}

# --- Receiving-side secret-exposure scan (2026-09-02, D62) ---
# Catches a secret-shaped artifact that another project's own publish script
# (publish-gdd.ps1 for Here Be Hordes and Brackish Rising, the version-chip
# patch to index.html) wrote into this tree, since that content never crosses
# the staged-file gate above: it can already be committed by the time this
# script runs, or committed by a script that never calls this one at all.
& (Join-Path $here "check-secret-exposure.ps1")
if ($LASTEXITCODE -ne 0) {
    Write-Host "Aborting push: receiving-side secret scan failed." -ForegroundColor Red
    exit $LASTEXITCODE
}

# The scan above reads the files as they stand. Every waiting commit is published as well, and one
# of them can hold a token that a later one took out.
& (Join-Path $here "check-secret-exposure.ps1") -Since "refs/remotes/origin/main"
if ($LASTEXITCODE -ne 0) {
    Write-Host "Aborting push: the scan of the waiting commits failed. Nothing was staged." -ForegroundColor Red
    exit $LASTEXITCODE
}

Write-Host "Integrity OK." -ForegroundColor Green
Write-Host ""

# --- Commit + push. ---
Write-Host "Repo status:" -ForegroundColor Cyan
git status --short
Write-Host ""

# What is ALREADY in the index, before this run stages anything. Anything here was put
# there by somebody else, which is the only way to tell an ordinary release apart from one
# that is about to sweep another session's work (decision D5). Measured before the add,
# because `git add -A` below makes the two indistinguishable.
$preStaged = @(Get-Staged)
if ($preStaged.Count -gt 0) {
    Write-Host "Note: $($preStaged.Count) file(s) were already staged before this run." -ForegroundColor Yellow
}
Assert-IndexMine $preStaged

# A run that stops after its own "git add -A" puts the index back to empty, as it found it. The
# next unscoped run would otherwise refuse the tree this one staged. The files are not touched.
function Undo-Staging {
    if ($Path.Count -gt 0 -or $preStaged.Count -gt 0) { return }
    Invoke-Git reset -q
    Write-Host "The files this run staged are unstaged again. The files themselves are unchanged." -ForegroundColor Yellow
}

# Stage. With -Path only those pathspecs go in, so a targeted edit cannot
# sweep another session's staged work. Without it, stage everything and let
# .gitignore handle secrets / build artifacts.
if ($Path.Count -gt 0) {
    Write-Host "Scoped staging to: $($Path -join ', ')" -ForegroundColor Cyan
    # The quotes around the separator keep it: PowerShell drops a bare one on its way into a
    # function, and git then reads a path that is gone as a revision and stops.
    # git add refuses a path that is gone from the disk and the index, which is what git rm
    # leaves. That deletion is already staged and the commit below takes it by path, so only
    # the add is skipped. A mistyped path has no staged deletion and still fails in git add.
    $toAdd = @($Path | Where-Object {
        if (Test-Path -LiteralPath $_) { return $true }
        $known = @(Invoke-Git ls-files --cached --others --exclude-standard "--" $_)
        Assert-GitOk "ls-files"
        if ($known.Count -gt 0) { return $true }
        $deleted = @(Invoke-Git diff --cached --name-only --no-renames --diff-filter=D "--" $_)
        Assert-GitOk "diff"
        return ($deleted.Count -eq 0)
    })
    if ($toAdd.Count -gt 0) {
        Invoke-Git add "--" @toAdd
        Assert-GitOk "add"
    }
    $staged = git diff --cached --name-only -- @Path
    $newNames = git diff --cached --name-only --no-renames --diff-filter=A -- @Path
} else {
    Invoke-Git add -A
    Assert-GitOk "add"
    $staged = git diff --cached --name-only
    $newNames = git diff --cached --name-only --no-renames --diff-filter=A
}
# Secret gate on what is actually staged: filename shapes (cheap, first) plus a
# content scan of the ADDED lines in the staged diff, which is the check that
# actually catches a secret pasted into an ordinary-looking file. .gitignore
# only helps for files git is not already tracking, and this repo is public
# with Pages serving the raw tree, so a staged secret is live the moment the
# push lands. Content patterns match the staged-diff scan already run across
# the portfolio (X:\HereBeHordes\scripts\check-secrets.ps1 and siblings).
$secretShapes = @(
    '\.pem$', '\.key$', '\.p12$', '\.pfx$', '\.ppk$',
    '(^|/)\.env($|\.)', '(^|/)id_rsa$', '(^|/)id_ed25519$'
)
# These words are read in a name this commit adds. Seven tracked files here carry one, and an edit
# to any of them used to need the override.
$secretWords = @('secret', 'credential', 'webhook', 'cloudflare-token', 'oauth')
$newNames = @($newNames -split "`n" | Where-Object { $_ } | ForEach-Object { $_.Trim() })
$suspectNames = @($staged -split "`n" | Where-Object { $_ } | ForEach-Object { $_.Trim() } | Where-Object {
    $f = $_
    if ($f -match '\.example$' -or $f -match '(?i)SECURITY') { return $false }
    foreach ($shape in $secretShapes) { if ($f -match "(?i)$shape") { return $true } }
    if ($newNames -contains $f) { foreach ($word in $secretWords) { if ($f -match "(?i)$word") { return $true } } }
    return $false
})

$secretContentPatterns = @(
    'sk_live_[A-Za-z0-9]', 'whsec_[A-Za-z0-9]', 'rk_live_[A-Za-z0-9]',
    're_[A-Za-z0-9]{20}', 'ghp_[A-Za-z0-9]{20}',
    'github_pat_[A-Za-z0-9_]{20}', 'discord(?:app)?\.com/api/webhooks/\d',
    '\bsk-ant-[A-Za-z0-9_\-]{20}', '\bsk-proj-[A-Za-z0-9_\-]{20}',
    'sbp_[a-f0-9]{40}', 'eyJ[A-Za-z0-9_\-]{20,}\.[A-Za-z0-9_\-]{10,}',
    '-----BEGIN [A-Z ]*PRIVATE KEY-----'
)
$suspectContent = @()
$diffLines = git diff --cached --unified=0
$currentFile = "(diff)"
foreach ($line in $diffLines) {
    if ($line -match '^\+\+\+ b/(.+)$') { $currentFile = $Matches[1]; continue }
    if ($line -notmatch '^\+') { continue }
    foreach ($pat in $secretContentPatterns) {
        if ($line -cmatch $pat) { $suspectContent += "  content: $currentFile has an added line matching /$pat/" }
    }
}

if ($suspectNames.Count -gt 0 -or $suspectContent.Count -gt 0) {
    Write-Host "INTEGRITY FAIL: a staged change looks secret-shaped. This repo is PUBLIC." -ForegroundColor Red
    $suspectNames | ForEach-Object { Write-Host "  filename: $_" -ForegroundColor Yellow }
    $suspectContent | ForEach-Object { Write-Host $_ -ForegroundColor Yellow }
    Write-Host "Secrets belong in X:\.secrets. Move these out of the repository, or add an ignore rule." -ForegroundColor Yellow
    # Two switches, so an override for a harmless name never passes a key inside a file.
    $blocked = $false
    foreach ($gate in @(@("name", $suspectNames.Count, "YAE_ALLOW_SECRET_SHAPE"), @("content", $suspectContent.Count, "YAE_ALLOW_SECRET_CONTENT"))) {
        if ($gate[1] -eq 0) { continue }
        if ([Environment]::GetEnvironmentVariable($gate[2]) -eq "1") {
            Write-Host "$($gate[2])=1 set; continuing past the $($gate[0]) match." -ForegroundColor DarkYellow
        } else {
            Write-Host "To override the $($gate[0]) match deliberately: `$env:$($gate[2]) = '1'" -ForegroundColor DarkGray
            $blocked = $true
        }
    }
    if ($blocked) { Undo-Staging; exit 1 }
}

if ([string]::IsNullOrWhiteSpace($staged)) {
    Write-Host "Nothing to commit." -ForegroundColor Yellow
    # Still push in case local commits are ahead of origin.
    $sending = "$(Invoke-Git rev-parse HEAD)".Trim()
    Invoke-Git push origin main
    Assert-GitOk "push"
    Assert-Shipped $sending
    exit 0
}

# The scan above ran before anything was staged and reads tracked files only, so a new file was not
# in it. The gate just above has no rule for a hexadecimal key, and git shows a UTF-16 file as
# binary, so nothing here stopped either shape in a new file (found 2026-12-24). The staged files
# are tracked now, and the scan reads UTF-16 by its byte order mark.
& (Join-Path $here "check-secret-exposure.ps1")
if ($LASTEXITCODE -ne 0) {
    $code = $LASTEXITCODE
    Write-Host "Aborting push: a staged file holds a secret shape. Nothing was committed." -ForegroundColor Red
    if ($Path.Count -gt 0) { Write-Host "Unstage it with: git restore --staged <file>" -ForegroundColor Red }
    Undo-Staging
    exit $code
}

# Compose a commit message from the changed paths.
$paths = @($staged -split "`n" | Where-Object { $_ } | ForEach-Object { $_.Trim() })
$count = $paths.Count
$summary = "yae: update $count file" + $(if ($count -eq 1) { "" } else { "s" })

# If a single project subdir was touched, name it.
# @() around the pipeline matters. Without it a single match comes back as a bare
# string, .Count on a string is 1, and $projectDirs[0] then indexes the STRING and
# returns its first character: every release touching exactly one project directory
# committed "yae: update p" instead of "yae: update projects/scheduler". Two commits
# in this history carry that message.
$projectDirs = @($paths | ForEach-Object {
    if ($_ -match '^(apothecary|hordes|projects/[^/]+)/') { $matches[1] } else { $null }
} | Where-Object { $_ } | Select-Object -Unique)

if ($projectDirs.Count -eq 1) {
    $summary = "yae: update $($projectDirs[0])"
}
if (-not [string]::IsNullOrWhiteSpace($Message)) { $summary = $Message.Trim() }

# A push of status copies alone is not a release. This is the subject publish-status.py writes,
# and scripts/everything-version-skip.json passes over it, so Everything's card keeps naming the
# release (2026-12-23). The files a release rewrote itself are no release either. The prose floor
# always counts as one of those: a floor an aborted run lowered was already changed when this run
# started, so release.ps1 does not list it.
$copies = @($paths | Where-Object { $_ -like "status/data/*" })
$bookkeeping = @(".prose-ratchet.json") + @($OwnWrite)
if (@($paths | Where-Object { $_ -notlike "status/data/*" -and $bookkeeping -notcontains $_ }).Count -eq 0) {
    $names = @($copies | ForEach-Object { [System.IO.Path]::GetFileNameWithoutExtension($_) })
    if ($names.Count -eq 0) { $names = @("bookkeeping only") }
    $summary = "status: public copies published from canonical ($($names -join ', '))"
    if (-not [string]::IsNullOrWhiteSpace($Message)) { Write-Host "The message was not used: status copies and bookkeeping alone are not a release." -ForegroundColor Yellow }
}

Write-Host "Committing: $summary" -ForegroundColor Cyan
# Git reads the subject from a file. Windows PowerShell does not escape a double quote inside an
# argument, so git would take part of a quoted message for file names.
$note = [System.IO.Path]::GetTempFileName()
try {
    [System.IO.File]::WriteAllText($note, $summary)
    if ($Path.Count -gt 0) {
        # Pathspec-scoped commit: anything another session staged stays staged.
        Invoke-Git commit -F $note "--" @Path
    } else {
        Invoke-Git commit -F $note
    }
} finally { Remove-Item -LiteralPath $note -Force -ErrorAction SilentlyContinue }
if ($LASTEXITCODE -ne 0) {
    $code = $LASTEXITCODE
    Write-Host "git commit failed (exit $code)." -ForegroundColor Red
    Undo-Staging
    exit $code
}

Write-Host ""
Write-Host "Pushing to origin/main..." -ForegroundColor Cyan
$sending = "$(Invoke-Git rev-parse HEAD)".Trim()
Invoke-Git push origin main
Assert-GitOk "push"
Assert-Shipped $sending

Write-Host ""
Confirm-GitIntact -RepoRoot $repoRoot

Write-Host "Done. Latest commit:" -ForegroundColor Green
git log -1 --oneline
