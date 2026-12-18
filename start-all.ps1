<#
.SYNOPSIS
  Starts Orthanc Active (8042/4242), Orthanc Archive (8043/4243), RIS Next.js (3006), Order & Access Agent (8090), Acquire & Check Agent (8091), and Follow-Up & Close Agent (8092) locally without Docker.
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

function Resolve-OrthancPython {
    $candidates = New-Object System.Collections.Generic.List[string]
    $orthancVenvDir = Join-Path $Root "orthanc-active\.venv"
    $orthancVenvPython = Join-Path $orthancVenvDir "Scripts\python.exe"
    if (Test-Path $orthancVenvPython) {
        $candidates.Add($orthancVenvPython)
    }

    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        if (Get-Command py -ErrorAction SilentlyContinue) {
            $pyLines = @(& py -3 -c "import sys; print(sys.executable)" 2>$null)
            $pyExe = if ($LASTEXITCODE -eq 0 -and $pyLines.Count -gt 0) { "$($pyLines[0])".Trim() } else { "" }
            if ($pyExe -and (Test-Path $pyExe)) {
                $candidates.Add($pyExe)
            }
        }

        $cmdPy = Get-Command python -ErrorAction SilentlyContinue
        if ($cmdPy -and $cmdPy.Source) {
            $candidates.Add($cmdPy.Source)
        }

        foreach ($exe in ($candidates | Select-Object -Unique)) {
            $resLines = @(& $exe -c "import numpy, pydicom, pynetdicom, requests, sys; print(sys.executable)" 2>$null)
            if ($LASTEXITCODE -eq 0) {
                $resolved = if ($resLines.Count -gt 0) { "$($resLines[0])".Trim() } else { "" }
                if ($resolved -and (Test-Path $resolved)) {
                    return $resolved
                }
                return $exe
            }
        }
    } finally {
        $ErrorActionPreference = $prevPref
    }

    $basePy = if ($candidates.Count -gt 0) { $candidates[0] } else { "python" }
    Write-Host "[Orthanc] Creating virtual environment and installing PACS dependencies..." -ForegroundColor Cyan
    & $basePy -m venv $orthancVenvDir | Out-Host
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to create Orthanc virtual environment at $orthancVenvDir"
    }
    $reqPath = Join-Path $Root "orthanc-active\scripts\requirements.txt"
    & $orthancVenvPython -m pip install -r $reqPath | Out-Host
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to install Orthanc dependencies from $reqPath"
    }
    return $orthancVenvPython
}

$OrthancPython = Resolve-OrthancPython

$ActivePid = Start-BgProcess `
    -Name "orthanc-active" `
    -FilePath $OrthancPython `
    -ArgumentList @("scripts\orthanc_server.py") `
    -WorkingDirectory (Join-Path $Root "orthanc-active")

$ArchivePid = Start-BgProcess `
    -Name "orthanc-archive" `
    -FilePath $OrthancPython `
    -ArgumentList @("scripts\orthanc_server.py") `
    -WorkingDirectory (Join-Path $Root "orthanc-archive")

$NextSubCmd = if ($Dev) { "dev" } else { "start" }
$RisPid = Start-BgProcess `
    -Name "ris" `
    -FilePath "node" `
    -ArgumentList @("node_modules\next\dist\bin\next", $NextSubCmd, "-p", "3006") `
    -WorkingDirectory $RisDir

$AgentDir = Join-Path $Root "order-access-agent"
$AgentPython = Join-Path $AgentDir ".venv\Scripts\python.exe"
if (-not (Test-Path $AgentPython)) {
    Write-Host "[Order & Access Agent] Creating Python virtual environment and installing dependencies..." -ForegroundColor Cyan
    & python -m venv (Join-Path $AgentDir ".venv")
    & $AgentPython -m pip install -r (Join-Path $AgentDir "requirements.txt")
}
$OrderAccessAgentPid = Start-BgProcess `
    -Name "order-access-agent" `
    -FilePath $AgentPython `
    -ArgumentList @("-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8090") `
    -WorkingDirectory $AgentDir

$AcquireAgentDir = Join-Path $Root "acquire-check-agent"
$AcquireAgentPython = Join-Path $AcquireAgentDir ".venv\Scripts\python.exe"
if (-not (Test-Path $AcquireAgentPython)) {
    Write-Host "[Acquire & Check Agent] Creating Python virtual environment and installing dependencies..." -ForegroundColor Cyan
    & python -m venv (Join-Path $AcquireAgentDir ".venv")
    & $AcquireAgentPython -m pip install -r (Join-Path $AcquireAgentDir "requirements.txt")
}
$AcquireCheckAgentPid = Start-BgProcess `
    -Name "acquire-check-agent" `
    -FilePath $AcquireAgentPython `
    -ArgumentList @("-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8091") `
    -WorkingDirectory $AcquireAgentDir

$FollowUpAgentDir = Join-Path $Root "follow-up-close-agent"
$FollowUpAgentPython = Join-Path $FollowUpAgentDir ".venv\Scripts\python.exe"
if (-not (Test-Path $FollowUpAgentPython)) {
    Write-Host "[Follow-Up & Close Agent] Creating Python virtual environment and installing dependencies..." -ForegroundColor Cyan
    & python -m venv (Join-Path $FollowUpAgentDir ".venv")
    & $FollowUpAgentPython -m pip install -r (Join-Path $FollowUpAgentDir "requirements.txt")
}
$FollowUpCloseAgentPid = Start-BgProcess `
    -Name "follow-up-close-agent" `
    -FilePath $FollowUpAgentPython `
    -ArgumentList @("-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8092") `
    -WorkingDirectory $FollowUpAgentDir

$PidMap = @{
    startedAt           = (Get-Date).ToString("o")
    orthancActive       = $ActivePid
    orthancArchive      = $ArchivePid
    ris                 = $RisPid
    orderAccessAgent    = $OrderAccessAgentPid
    acquireCheckAgent   = $AcquireCheckAgentPid
    followUpCloseAgent  = $FollowUpCloseAgentPid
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
Wait-HttpPort -Port 3006 -Label "ris" | Out-Null
Wait-HttpPort -Port 8090 -Label "order-access-agent" | Out-Null
Wait-HttpPort -Port 8091 -Label "acquire-check-agent" | Out-Null
Wait-HttpPort -Port 8092 -Label "follow-up-close-agent" | Out-Null

Write-Host ""
Write-Host "All 6 services started without Docker:" -ForegroundColor Cyan
Write-Host "  Project 1 (RIS Portal)              : http://localhost:3006"
Write-Host "  Project 2 (Orthanc Active)          : http://localhost:8042/ui/app/  (DICOM 4242, AET ORTHANC_ACTIVE)"
Write-Host "  Project 3 (Orthanc Archive)         : http://localhost:8043/ui/app/  (DICOM 4243, AET ORTHANC_ARCHIVE)"
Write-Host "  Project 4 (Order & Access Agent)    : http://127.0.0.1:8090/health   (LangGraph + FastAPI)"
Write-Host "  Project 5 (Acquire & Check Agent)   : http://127.0.0.1:8091/health   (LangGraph + FastAPI)"
Write-Host "  Project 6 (Follow-Up & Close Agent) : http://127.0.0.1:8092/health   (LangGraph + FastAPI)"
Write-Host ""
Write-Host "Shared credentials: admin / Admin@123 | elena / Radio@123 | daniel / Doctor@123 | ravi / Tech@123"
Write-Host "Logs: $LogsDir   |   Stop all: .\stop-all.ps1"
