<#
.SYNOPSIS
  Clears all patient, study, worklist, and AI workflow checkpoint data across all 6 projects while preserving RIS users and app_settings.
.PARAMETER DryRun
  Report current counts without modifying any database or file.
.PARAMETER Force
  Skip interactive confirmation (--yes).
.PARAMETER KeepAuditLogs
  Preserve ris/data/ris.db audit_logs rows (--keep-audit-logs).
.PARAMETER StopServices
  Run .\stop-all.ps1 -Quiet before clearing data to avoid SQLite file locks.
.PARAMETER Root
  Optional repository root path (defaults to script directory).
#>
param(
    [switch]$DryRun,
    [switch]$Force,
    [switch]$KeepAuditLogs,
    [switch]$StopServices,
    [string]$Root
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$TargetRoot = if ($Root) { $Root } else { $ScriptDir }
$PyScript = Join-Path $ScriptDir "clear-all-patient-data.py"

if (-not (Test-Path $PyScript)) {
    throw "Cleanup script not found at $PyScript"
}

if ($StopServices -and -not $DryRun) {
    $StopScript = Join-Path $ScriptDir "stop-all.ps1"
    if (Test-Path $StopScript) {
        Write-Host "[Cleanup] Stopping running local services first..." -ForegroundColor Cyan
        & $StopScript -Quiet
    }
}

$pyArgs = @($PyScript, "--root", $TargetRoot)
if ($DryRun) { $pyArgs += "--dry-run" }
if ($Force) { $pyArgs += "--yes" }
if ($KeepAuditLogs) { $pyArgs += "--keep-audit-logs" }

$pythonCmd = Get-Command python -ErrorAction SilentlyContinue
if ($pythonCmd -and $pythonCmd.Source) {
    & $pythonCmd.Source @pyArgs
    exit $LASTEXITCODE
}

$pyLauncher = Get-Command py -ErrorAction SilentlyContinue
if ($pyLauncher -and $pyLauncher.Source) {
    & $pyLauncher.Source -3 @pyArgs
    exit $LASTEXITCODE
}

throw "Python 3.10+ ('python' or 'py -3') is required to run clear-all-patient-data.py."
