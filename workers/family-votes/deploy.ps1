# deploy.ps1: the one door for shipping the family-votes Worker, which serves
# yesandeverything.com/thanksgiving-2026/api/* (the Thanksgiving vote) and
# yesandeverything.com/house-search/api/* (the shared house search marks) and
# yesandeverything.com/house-plan/api/* (the house plan's Needed, Wanted and Done state) and
# yesandeverything.com/goldens-guzzlers/api/* (the Golden's Guzzlers beer tasting board).
#
# Order: the self-test, then wrangler deploy, then a live read of both routes. A failing
# self-test stops the deploy before anything reaches the site, and a route that does not answer
# afterwards fails the script.
#
#     cd X:\YesAndEverything\workers\family-votes
#     .\deploy.ps1

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

. (Join-Path $PSScriptRoot "..\..\scripts\wrangler-version.ps1")

if (-not $env:CLOUDFLARE_API_TOKEN) {
    $tokenFile = "X:\.secrets\.cloudflare-token"
    if (Test-Path $tokenFile) { $env:CLOUDFLARE_API_TOKEN = (Get-Content $tokenFile -Raw).Trim() }
}

Write-Host "==== self-test ====" -ForegroundColor Magenta
& node src\worker.selftest.mjs
if ($LASTEXITCODE -ne 0) { Write-Host "self-test failed; nothing deployed." -ForegroundColor Red; exit 1 }

Write-Host "==== deploy ====" -ForegroundColor Magenta
$ErrorActionPreference = "Continue"
# A hash of the files uploaded, not the last commit: this folder can hold an edit no commit has.
# scripts/check-dashboard-live.ps1 compares it with the hash of the current source.
$build = "$(& node build-hash.mjs)".Trim()
if ($LASTEXITCODE -ne 0 -or -not $build) { Write-Host "could not hash the source; nothing deployed." -ForegroundColor Red; exit 1 }
Write-Host "build $build"
& npx --yes "wrangler@$WranglerVersion" deploy --var "BUILD_HASH:$build"
if ($LASTEXITCODE -ne 0) { Write-Host "wrangler deploy failed." -ForegroundColor Red; exit 1 }

Write-Host "==== live check ====" -ForegroundColor Magenta
$ok = $false
foreach ($i in 1..6) {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri "https://yesandeverything.com/thanksgiving-2026/api/votes" -TimeoutSec 15
        $h = Invoke-WebRequest -UseBasicParsing -Uri "https://yesandeverything.com/house-search/api/marks" -TimeoutSec 15
        $v = Invoke-WebRequest -UseBasicParsing -Uri "https://yesandeverything.com/thanksgiving-2026/api/version" -TimeoutSec 15
        $p = Invoke-WebRequest -UseBasicParsing -Uri "https://yesandeverything.com/house-plan/api/state" -TimeoutSec 15
        $g = Invoke-WebRequest -UseBasicParsing -Uri "https://yesandeverything.com/goldens-guzzlers/api/board" -TimeoutSec 15
        if ($r.StatusCode -eq 200 -and $r.Content -match '"tallies"' -and $h.StatusCode -eq 200 -and $h.Content -match '"marks"' -and $p.StatusCode -eq 200 -and $p.Content -match '"jobs"' -and $g.StatusCode -eq 200 -and $g.Content -match '"pours"' -and $v.Content -match $build) { $ok = $true; break }
    } catch { }
    Start-Sleep -Seconds 5
}
if (-not $ok) { Write-Host "a vote route is not answering on the live domain." -ForegroundColor Red; exit 1 }
Write-Host "family-votes deployed and answering." -ForegroundColor Green
