. "$PSScriptRoot/status.ps1"
Invoke-TomatoLocal {
    Invoke-TomatoCompose stop --timeout 30
    Write-Host 'Tomato Live simulation stopped. Containers and data volumes retained.'
}
