# deploy.ps1: ship the gated-docs Worker and prove the gate still withholds both documents.
#
# Written 2026-12-20 on the shape of workers/coiled-guardian/deploy.ps1. Until then this Worker
# deployed by a hand-typed wrangler line with the token set by hand, and the fix in dd235f13
# (wrong guesses counted per connection) sat undeployed for that reason.
#
# Order: the self-tests of the attempt counter, the gate, and the phrases setup.ps1 makes, then the
# deploy, then verify.ps1 against the live site, which proves strangers are kept out, and
# verify-login.ps1, which proves the right phrases still open both documents. The last one is
# skipped on a machine with no phrases file.
# A failed self-test deploys nothing. A failed live check exits 1 with the gate shipped, so
# read its FAIL lines at once.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

# The one pinned wrangler version every deploy script in this repository reads.
. (Join-Path $PSScriptRoot "..\..\scripts\wrangler-version.ps1")

if (-not $env:CLOUDFLARE_API_TOKEN) {
    $tokenFile = "X:\.secrets\.cloudflare-token"
    if (Test-Path $tokenFile) { $env:CLOUDFLARE_API_TOKEN = (Get-Content $tokenFile -Raw).Trim() }
}

Write-Host "==== self-test ====" -ForegroundColor Magenta
& node src/attempts.selftest.mjs
if ($LASTEXITCODE -ne 0) { Write-Host "self-test failed; nothing deployed." -ForegroundColor Red; exit 1 }
& node src/worker.selftest.mjs
if ($LASTEXITCODE -ne 0) { Write-Host "gate self-test failed; nothing deployed." -ForegroundColor Red; exit 1 }
& node setup.selftest.mjs
if ($LASTEXITCODE -ne 0) { Write-Host "phrase self-test failed; nothing deployed." -ForegroundColor Red; exit 1 }

Write-Host "==== deploy ====" -ForegroundColor Magenta
$ErrorActionPreference = "Continue"
& npx --yes "wrangler@$WranglerVersion" deploy
if ($LASTEXITCODE -ne 0) { Write-Host "wrangler deploy failed." -ForegroundColor Red; exit 1 }

Write-Host "==== live gate check ====" -ForegroundColor Magenta
Start-Sleep -Seconds 5
& (Join-Path $PSScriptRoot "verify.ps1")
if ($LASTEXITCODE -ne 0) {
    Write-Host "the live check failed after deploy: the gate is shipped and wrong. Fix it now." -ForegroundColor Red
    exit 1
}
if (Test-Path "X:\.secrets\YesAndEverything\gated-docs-access.txt") {
    & (Join-Path $PSScriptRoot "verify-login.ps1")
    if ($LASTEXITCODE -ne 0) {
        Write-Host "the live sign-in check failed after deploy: the gate is shipped and refuses its own phrases. Fix it now." -ForegroundColor Red
        exit 1
    }
} else {
    Write-Host "no phrases file on this machine; the live sign-in check was skipped." -ForegroundColor Yellow
}
Write-Host "gate deployed and proved." -ForegroundColor Green
