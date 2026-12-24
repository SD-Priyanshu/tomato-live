param([switch]$Build)

. "$PSScriptRoot/status.ps1"
Invoke-TomatoLocal {
    # Keep the same demo credentials across restarts, including stopped containers.
    $api = Invoke-TomatoCompose ps --all --quiet api
    if ($api) {
        $settings = docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' $api
        if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect the demo API. Check Docker Desktop and retry.' }
        foreach ($entry in $settings) {
            if ($entry -cmatch '^JWT_SECRET=(.+)$') { $env:AUDIT_JWT_SECRET = $Matches[1] }
            if ($entry -cmatch '^PAYMENT_WEBHOOK_SECRET=(.+)$') { $env:PAYMENT_WEBHOOK_SECRET = $Matches[1] }
        }
    }

    # Compose builds missing images and follows the migration and health dependencies.
    $options = @('up', '-d', '--wait', '--wait-timeout', '180')
    if ($Build) { $options += '--build' }
    Invoke-TomatoCompose @options
    # The worker heartbeat and the web proxy can lag behind container health.
    $origin = 'http://127.0.0.1:15173'
    $headers = @{ Origin = $origin; 'X-Tomato-Demo' = '1' }
    $deadline = (Get-Date).AddSeconds(45)
    while ($true) {
        try {
            Invoke-RestMethod "$origin/health/ready" -TimeoutSec 5 | Out-Null
            Invoke-RestMethod "$origin/api/control/demo/session" -Method Post -Headers $headers -SessionVariable demo -TimeoutSec 5 | Out-Null
            $overview = Invoke-RestMethod "$origin/api/control/demo/overview" -Headers $headers -WebSession $demo -TimeoutSec 5
            if (!$overview.scenarios) { throw 'Missing demo scenarios' }
            break
        } catch {
            if ((Get-Date) -ge $deadline) {
                Show-TomatoStatus
                throw 'Simulation did not become ready. Check API and worker logs in Docker Desktop, then retry .\start.ps1 -Build.'
            }
            Start-Sleep -Seconds 3
        }
    }
    Write-Host "Simulation ready ($($overview.scenarios.Count) scenarios)."
    Show-TomatoStatus
}
