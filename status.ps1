# Shared by start and stop so all three commands target the same local stack.
function Invoke-TomatoCompose {
    docker compose --project-name tomatocontrol -f compose.audit.yaml -f compose.control.yaml @args
    if ($LASTEXITCODE -ne 0) {
        throw 'Compose failed. Check Docker Desktop, the Compose v2 installation and ports 15173, 13000, 15432 and 16379. Run .\status.ps1 for service health.'
    }
}

function Invoke-TomatoLocal([scriptblock]$Action) {
    $ErrorActionPreference = 'Stop'
    if (!(Get-Command docker -ErrorAction SilentlyContinue)) {
        throw 'Install Docker Desktop with Compose v2 and reopen PowerShell.'
    }
    docker info --format '{{.ServerVersion}}' | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw 'Start Docker Desktop and wait for the Linux engine to be ready, then retry.'
    }

    $oldJwt = $env:AUDIT_JWT_SECRET
    $oldPayment = $env:PAYMENT_WEBHOOK_SECRET
    Push-Location -LiteralPath $PSScriptRoot
    try {
        # Compose also requires interpolation for read-only commands and stop.
        $env:AUDIT_JWT_SECRET = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
        $env:PAYMENT_WEBHOOK_SECRET = [guid]::NewGuid().ToString('N')
        & $Action
    } finally {
        $env:AUDIT_JWT_SECRET = $oldJwt
        $env:PAYMENT_WEBHOOK_SECRET = $oldPayment
        Pop-Location
    }
}

function Show-TomatoStatus {
    Invoke-TomatoCompose ps --all
    $urls = [ordered]@{
        Dashboard = 'http://127.0.0.1:15173/'
        Swagger = 'http://127.0.0.1:13000/docs/'
        Liveness = 'http://127.0.0.1:13000/health/live'
        Readiness = 'http://127.0.0.1:13000/health/ready'
    }
    $available = $true
    foreach ($item in $urls.GetEnumerator()) {
        try {
            $response = Invoke-WebRequest -UseBasicParsing -Uri $item.Value -TimeoutSec 5 -ErrorAction Stop
            $state = "HTTP $($response.StatusCode)"
        } catch {
            $state = 'unavailable'
            $available = $false
        }
        Write-Host ("{0,-11} {1,-40} {2}" -f $item.Key, $item.Value, $state)
    }
    if (!$available) { Write-Warning 'Some endpoints are unavailable. Run .\start.ps1 to start the dashboard.' }
}

if ($MyInvocation.InvocationName -ne '.') {
    Invoke-TomatoLocal { Show-TomatoStatus }
}
