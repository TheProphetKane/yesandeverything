# deploy.ps1: ship the gated-docs Worker and prove the gate still withholds both documents.
#
# Written 2026-12-20 on the shape of workers/coiled-guardian/deploy.ps1. Until then this Worker
# deployed by a hand-typed wrangler line with the token set by hand, and the fix in dd235f13
# (wrong guesses counted per connection) sat undeployed for that reason.
#
# Order: the attempt counter's self-test, the deploy, then verify.ps1 against the live site.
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
Write-Host "gate deployed and proved." -ForegroundColor Green
