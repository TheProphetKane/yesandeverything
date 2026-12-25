# deploy.ps1: the one door for shipping the dashboard-api Worker (usage.yesandeverything.com).
#
# Order: the self-test, then wrangler deploy, then a live read. A failing self-test stops the
# deploy before anything reaches the site. The live read fails the script unless the site reports
# this build and answers 304 to its own entity tag: the tag added on 2026-09-22 was found
# still undeployed on 2026-12-23, and nothing had said so.
#
# Added 2026-09-24 (bar-raise dependency-01): this Worker had no deploy script of its own,
# so shipping it meant typing `npx wrangler deploy` by hand from this folder with whatever
# version npm happened to resolve that day. This pins the same version every other deploy
# script in the repository reads, and keeps shipping down to one command.
#
#     cd X:\YesAndEverything\dashboard-api
#     .\deploy.ps1

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

# The one pinned wrangler version every deploy script in this repository reads
# (bar-raise 2026-09-24, dependency-01); see scripts/wrangler-version.ps1.
. (Join-Path $PSScriptRoot "..\scripts\wrangler-version.ps1")

if (-not $env:CLOUDFLARE_API_TOKEN) {
    $tokenFile = "X:\.secrets\.cloudflare-token"
    if (Test-Path $tokenFile) { $env:CLOUDFLARE_API_TOKEN = (Get-Content $tokenFile -Raw).Trim() }
}

Write-Host "==== self-test ====" -ForegroundColor Magenta
& node worker.selftest.mjs
if ($LASTEXITCODE -ne 0) { Write-Host "worker self-test failed; nothing deployed." -ForegroundColor Red; exit 1 }

Write-Host "==== deploy ====" -ForegroundColor Magenta
$ErrorActionPreference = "Continue"
# Stamp the source hash into the Worker; /version reports it.
$BuildHash = ((& node build-hash.mjs) | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or -not $BuildHash) { Write-Host "could not hash the source; nothing deployed." -ForegroundColor Red; exit 1 }
Write-Host "build hash $BuildHash"
& npx --yes "wrangler@$WranglerVersion" deploy --var "BUILD_HASH:$BuildHash"
if ($LASTEXITCODE -ne 0) { Write-Host "wrangler deploy failed." -ForegroundColor Red; exit 1 }

Write-Host "==== live check ====" -ForegroundColor Magenta
$LiveBase = "https://usage.yesandeverything.com"
$ok = $false
$why = "no answer"
foreach ($i in 1..6) {
    try {
        $v = Invoke-WebRequest -UseBasicParsing -Uri "$LiveBase/version" -TimeoutSec 15
        $r = Invoke-WebRequest -UseBasicParsing -Uri "$LiveBase/usage.json" -Headers @{ Origin = "https://yesandeverything.com" } -TimeoutSec 45
        $tag = [string]$r.Headers["ETag"]
        $exposed = [string]$r.Headers["Access-Control-Expose-Headers"]
        if ($v.Content -notmatch $BuildHash) { $why = "the version route does not report build $BuildHash" }
        elseif (-not $tag) { $why = "usage.json carries no entity tag" }
        elseif ($exposed -notmatch "ETag") { $why = "usage.json does not expose its entity tag to the dashboard page" }
        else {
            # Windows PowerShell raises an error on a 304, so the answer is read off the exception.
            $code = 0
            try { $code = [int](Invoke-WebRequest -UseBasicParsing -Uri "$LiveBase/usage.json" -Headers @{ "If-None-Match" = $tag } -TimeoutSec 45).StatusCode }
            catch { if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode } }
            # The browser asks permission before the page may send that tag from another host.
            $asked = @{ Origin = "https://yesandeverything.com"; "Access-Control-Request-Method" = "GET"; "Access-Control-Request-Headers" = "if-none-match" }
            $allowed = [string](Invoke-WebRequest -UseBasicParsing -Method Options -Uri "$LiveBase/usage.json" -Headers $asked -TimeoutSec 15).Headers["Access-Control-Allow-Headers"]
            if ($code -ne 304) { $why = "usage.json answered $code to its own entity tag, not 304" }
            elseif ($allowed -notmatch "If-None-Match") { $why = "usage.json does not allow the dashboard page to send an entity tag (allowed: '$allowed')" }
            else { $ok = $true; break }
        }
    } catch { $why = $_.Exception.Message }
    Start-Sleep -Seconds 5
}
if (-not $ok) { Write-Host "deployed, but the live check failed: $why" -ForegroundColor Red; exit 1 }
Write-Host "dashboard-api deployed and answering as build $BuildHash." -ForegroundColor Green
