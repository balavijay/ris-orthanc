<#
.SYNOPSIS
  Starts Orthanc Active (8042/4242), Orthanc Archive (8043/4243), and RIS Next.js (3000) locally without Docker.
.PARAMETER Dev
  Start RIS in Next.js dev mode (`npm.cmd run dev`) instead of production (`npm.cmd run start`).
#>
param(
    [switch]$Dev
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$LogsDir = Join-Path $Root ".logs"
New-Item -ItemType Directory -Force -Path $LogsDir | Out-Null

# Ensure RIS SQLite database is initialized and seeded on first run
$RisDir = Join-Path $Root "ris"
$DbPath = Join-Path $RisDir "data\ris.db"
if (-not (Test-Path $DbPath)) {
    Write-Host "[RIS] Initializing and seeding SQLite database..." -ForegroundColor Cyan
    Push-Location $RisDir
    & npm.cmd run db:init
    & npm.cmd run db:seed
    Pop-Location
}

if (-not $Dev -and -not (Test-Path (Join-Path $RisDir ".next\BUILD_ID"))) {
    Write-Host "[RIS] Building Next.js production bundle..." -ForegroundColor Cyan
    Push-Location $RisDir
    & npm.cmd run build
    Pop-Location
}

# Stop any stale tracked processes first
$StopScript = Join-Path $Root "stop-all.ps1"
if (Test-Path $StopScript) {
    & $StopScript -Quiet
}

function Start-BgProcess {
    param(
        [string]$Name,
        [string]$FilePath,
        [string[]]$ArgumentList,
        [string]$WorkingDirectory
    )
    $StdoutLog = Join-Path $LogsDir "$Name.out.log"
    $StderrLog = Join-Path $LogsDir "$Name.err.log"
    $proc = Start-Process -FilePath $FilePath `
        -ArgumentList $ArgumentList `
        -WorkingDirectory $WorkingDirectory `
        -RedirectStandardOutput $StdoutLog `
        -RedirectStandardError $StderrLog `
        -WindowStyle Hidden `
        -PassThru
    return $proc.Id
}

$ActivePid = Start-BgProcess `
    -Name "orthanc-active" `
    -FilePath "python" `
    -ArgumentList @("scripts\orthanc_server.py") `
    -WorkingDirectory (Join-Path $Root "orthanc-active")

$ArchivePid = Start-BgProcess `
    -Name "orthanc-archive" `
    -FilePath "python" `
    -ArgumentList @("scripts\orthanc_server.py") `
    -WorkingDirectory (Join-Path $Root "orthanc-archive")

$NextSubCmd = if ($Dev) { "dev" } else { "start" }
$RisPid = Start-BgProcess `
    -Name "ris" `
    -FilePath "node" `
    -ArgumentList @("node_modules\next\dist\bin\next", $NextSubCmd, "-p", "3000") `
    -WorkingDirectory $RisDir

$PidMap = @{
    startedAt       = (Get-Date).ToString("o")
    orthancActive   = $ActivePid
    orthancArchive  = $ArchivePid
    ris             = $RisPid
}
$PidFile = Join-Path $Root ".local-pids.json"
$PidMap | ConvertTo-Json | Set-Content -Path $PidFile -Encoding UTF8

function Wait-HttpPort {
    param([int]$Port, [string]$Label)
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline) {
        try {
            $client = New-Object System.Net.Sockets.TcpClient
            $client.Connect("127.0.0.1", $Port)
            $client.Close()
            Write-Host "[OK] $Label listening on port $Port" -ForegroundColor Green
            return $true
        } catch {
            Start-Sleep -Milliseconds 400
        }
    }
    Write-Warning "$Label did not open port $Port within 30s. Check $LogsDir\$Label*.log"
    return $false
}

Wait-HttpPort -Port 8042 -Label "orthanc-active" | Out-Null
Wait-HttpPort -Port 8043 -Label "orthanc-archive" | Out-Null
Wait-HttpPort -Port 3000 -Label "ris" | Out-Null

Write-Host ""
Write-Host "All 3 services started without Docker:" -ForegroundColor Cyan
Write-Host "  Project 1 (RIS Portal)     : http://localhost:3000"
Write-Host "  Project 2 (Orthanc Active) : http://localhost:8042/ui/app/  (DICOM 4242, AET ORTHANC_ACTIVE)"
Write-Host "  Project 3 (Orthanc Archive): http://localhost:8043/ui/app/  (DICOM 4243, AET ORTHANC_ARCHIVE)"
Write-Host ""
Write-Host "Shared credentials: admin / Admin@123 | radiologist / Radio@123 | doctor / Doctor@123 | technologist / Tech@123"
Write-Host "Logs: $LogsDir   |   Stop all: .\stop-all.ps1"
