<#
.SYNOPSIS
  Stops the local Orthanc Active, Orthanc Archive, and RIS Next.js processes started by start-all.ps1.
#>
param(
    [switch]$Quiet
)

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$PidFile = Join-Path $Root ".local-pids.json"

function Stop-ProcTree {
    param([int]$TargetPid, [string]$Label)
    if ($TargetPid -le 0) { return }
    $proc = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
    if ($proc) {
        & taskkill /PID $TargetPid /T /F 2>&1 | Out-Null
        if (-not $Quiet) {
            Write-Host "[STOP] Stopped $Label (PID $TargetPid)" -ForegroundColor Yellow
        }
    }
}

if (Test-Path $PidFile) {
    try {
        $pids = Get-Content $PidFile -Raw | ConvertFrom-Json
        Stop-ProcTree -TargetPid ([int]$pids.orthancActive) -Label "orthanc-active"
        Stop-ProcTree -TargetPid ([int]$pids.orthancArchive) -Label "orthanc-archive"
        Stop-ProcTree -TargetPid ([int]$pids.ris) -Label "ris"
    } catch {
        if (-not $Quiet) { Write-Warning "Could not parse $PidFile" }
    }
    Remove-Item -Force $PidFile -ErrorAction SilentlyContinue
}

# Also clear any lingering listeners on ports 3000, 8042, 8043 owned by local dev runs
foreach ($port in @(3000, 8042, 8043)) {
    $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    foreach ($c in $conns) {
        if ($c.OwningProcess -gt 0) {
            & taskkill /PID $c.OwningProcess /T /F 2>&1 | Out-Null
            if (-not $Quiet) {
                Write-Host "[STOP] Freed port $port (PID $($c.OwningProcess))" -ForegroundColor Yellow
            }
        }
    }
}

if (-not $Quiet) {
    Write-Host "All local RIS & Orthanc services stopped." -ForegroundColor Green
}
