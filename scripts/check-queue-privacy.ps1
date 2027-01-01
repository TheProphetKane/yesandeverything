# check-queue-privacy.ps1 - the live queue feed must keep answering the private
# sentinel, never a real item list (bar-raise security-02).
#
# The work queue was pulled off every public surface on 2026-08-19. The endpoint
# answers {"private":true} rather than a 404, and the dashboard treats that as a
# real answer. Nothing checked on an ongoing basis that it holds, and the way it
# would stop holding is quiet: a collector change that starts writing rows to the
# public key, and the queue goes public with every card still rendering normally.
#
# The body, spaces removed, must be one of the answers listed below, so a row under any name fails.
# So does a request that did not land, on purpose: a check that reports all-clear when it could not
# reach the thing it guards is the failure reliability-02 was raised for on the sibling script.
#
#   .\scripts\check-queue-privacy.ps1
#
# -Url is for scripts/check-queue-privacy.selftest.mjs, which points it at a stand-in.

param([string]$Url = "https://usage.yesandeverything.com/queue.json")

$ErrorActionPreference = "Stop"

# The first is what dashboard-api/worker.js answers. The second is the value the store has held since
# 2026-08-19, which a Worker deployed before the answer was fixed in its source still sends.
$allowed = @(
    '{"private":true}',
    '{"private":true,"note":"queuedatamovedoffpublicsurfaces2026-08-19"}'
)

Write-Host "queue privacy: $Url"

$resp = $null
try {
    $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 20 -ErrorAction Stop
} catch {
    Write-Host "  FAIL  the endpoint did not answer: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

$body = $resp.Content
if ([string]::IsNullOrWhiteSpace($body)) {
    Write-Host "  FAIL  the endpoint answered with an empty body" -ForegroundColor Red
    exit 1
}

if ($allowed -cnotcontains ($body -replace '\s', '')) {
    Write-Host "  FAIL  the feed did not answer the private mark alone; it answered:" -ForegroundColor Red
    Write-Host "        $($body.Substring(0, [Math]::Min(300, $body.Length)))" -ForegroundColor Red
    Write-Host "=== QUEUE PRIVACY: FAIL ===" -ForegroundColor Red
    exit 1
}
Write-Host "  ok    the feed answers the private mark and nothing else" -ForegroundColor Green
Write-Host "=== QUEUE PRIVACY: PASS ===" -ForegroundColor Green
exit 0
