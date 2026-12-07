#requires -version 5.1
<#
ZCode dev desktop quick restart (Windows).

Usage:
  restart-dev-desktop.cmd            restart the dev desktop app
  restart-dev-desktop.cmd stop       stop the dev desktop app only
  restart-dev-desktop.cmd status     show current state + last log lines

Safety:
  - Only kills Electron running from <repo>\node_modules\electron\dist\electron.exe.
  - Only cleans a stale vite that holds :5174 AND belongs to this repo.
  - Never touches the installed app (D:\soft\Zcode\ZCode.exe) or other dev servers.

Environment passed to the dev launcher:
  ZCODE_DEV_HOME=D:\soft-data\zocde-plus-dev
  ELECTRON_ENABLE_LOGGING=1   (renderer console goes to stderr log)

Keep this file ASCII-only: Windows PowerShell 5.1 parses BOM-less files with the
ANSI code page, and UTF-8 CJK bytes can break string literals.
#>
param(
  [ValidateSet('restart', 'stop', 'status')]
  [string]$Mode = 'restart'
)

$ErrorActionPreference = 'Stop'

$Repo        = 'D:\workspace\ZCode'
$DevHome     = 'D:\soft-data\zocde-plus-dev'
$ToolDir     = Split-Path -Parent $PSCommandPath
$LogDir      = Join-Path $ToolDir 'logs'
$OutLog      = Join-Path $LogDir 'dev-desktop.out.log'
$ErrLog      = Join-Path $LogDir 'dev-desktop.err.log'
$ElectronExe = Join-Path $Repo 'node_modules\electron\dist\electron.exe'
# Markers unique to the dev:desktop wrapper chain, so dev:web and others survive.
$DevMarker   = 'dev-desktop-env\.mjs|dev:runtime|concurrently -k -n tsup,vite,electron'
$VitePort    = 5174

function Get-DevElectron {
  @(Get-CimInstance Win32_Process -Filter "Name='electron.exe'" |
      Where-Object { $_.ExecutablePath -and $_.ExecutablePath -ieq $ElectronExe })
}

# taskkill writes to stderr when the PID is already gone; with
# $ErrorActionPreference='Stop' that becomes a terminating error. Run it through
# cmd with output redirected and ignore the exit code.
function Kill-ProcessTree([int]$TargetPid) {
  if ($TargetPid -le 0) { return }
  $null = cmd.exe /c "taskkill /PID $TargetPid /T /F >nul 2>&1"
}

function Get-PortOwner([int]$Port) {
  try {
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop |
      Select-Object -First 1
    if ($conn) { return [int]$conn.OwningProcess }
  } catch {
    # Fall back to netstat when Get-NetTCPConnection is unavailable.
    $line = netstat.exe -ano | Select-String -Pattern ":$Port\s" |
      Select-String -Pattern 'LISTENING' |
      Select-Object -First 1
    if ($line) {
      $parts = ($line.ToString().Trim() -split '\s+')
      $last = $parts[$parts.Count - 1]
      $parsed = 0
      if ([int]::TryParse($last, [ref]$parsed)) { return $parsed }
    }
  }
  return 0
}

function Get-RepoDevProcesses {
  @(Get-CimInstance Win32_Process |
      Where-Object {
        $_.CommandLine -and
        $_.CommandLine -like "*$Repo*" -and
        $_.CommandLine -match $DevMarker
      })
}

function Stop-DevDesktop {
  $killed = New-Object System.Collections.Generic.List[int]

  foreach ($p in (Get-DevElectron)) {
    Kill-ProcessTree ([int]$p.ProcessId)
    $killed.Add([int]$p.ProcessId)
  }

  # Electron exit triggers concurrently -k; give it a moment, then sweep leftovers.
  Start-Sleep -Seconds 3
  foreach ($p in (Get-RepoDevProcesses)) {
    Kill-ProcessTree ([int]$p.ProcessId)
    $killed.Add([int]$p.ProcessId)
  }

  # strictPort: a stale vite on :5174 makes the next start fail immediately.
  $owner = Get-PortOwner $VitePort
  if ($owner -gt 0) {
    $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId=$owner" -ErrorAction SilentlyContinue).CommandLine
    if ($cmd -and $cmd -like "*$Repo*") {
      Kill-ProcessTree $owner
      $killed.Add($owner)
    } else {
      Write-Warning "Port $VitePort is held by PID $owner (not this repo); left untouched."
    }
  }

  if ($killed.Count -gt 0) {
    Write-Host ("Stopped dev processes: {0}" -f (($killed | Select-Object -Unique) -join ', '))
  } else {
    Write-Host 'No dev desktop process was running.'
  }
}

function Resolve-Mise {
  $cmd = Get-Command mise.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $fallback = Join-Path $env:LOCALAPPDATA 'mise\bin\mise.exe'
  if (Test-Path $fallback) { return $fallback }
  throw 'mise.exe not found in PATH or %LOCALAPPDATA%\mise\bin.'
}

function Start-DevDesktop {
  if (-not (Test-Path $Repo)) { throw "Repo not found: $Repo" }
  $mise = Resolve-Mise
  New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

  # Child processes inherit the script process environment.
  $env:ZCODE_DEV_HOME = $DevHome
  $env:ELECTRON_ENABLE_LOGGING = '1'

  $proc = Start-Process -FilePath $mise `
    -ArgumentList @('exec', '--', 'pnpm', 'dev:desktop:test') `
    -WorkingDirectory $Repo `
    -RedirectStandardOutput $OutLog `
    -RedirectStandardError $ErrLog `
    -WindowStyle Hidden `
    -PassThru

  Write-Host ("Starting dev desktop (launcher pid {0})..." -f $proc.Id)

  $deadline = (Get-Date).AddMinutes(5)
  while ((Get-Date) -lt $deadline) {
    $withTitle = @(Get-DevElectron |
        ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue } |
        Where-Object { $_ -and $_.MainWindowTitle })
    if ($withTitle.Count -gt 0) {
      Write-Host ("Dev desktop window is up (PID {0})." -f $withTitle[0].Id)
      Write-Host ("Logs: {0} | {1}" -f $OutLog, $ErrLog)
      return
    }
    Start-Sleep -Seconds 3
  }

  Write-Warning 'Window did not appear within 5 minutes. Tail of stderr log:'
  Get-Content -Path $ErrLog -Tail 20 -ErrorAction SilentlyContinue
  exit 1
}

function Show-Status {
  $procs = @(Get-DevElectron |
      ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue } |
      Where-Object { $_ })
  if ($procs.Count -eq 0) {
    Write-Host 'Dev desktop: not running.'
  } else {
    $titles = @($procs | Where-Object { $_.MainWindowTitle } | ForEach-Object { "{0} ({1})" -f $_.MainWindowTitle, $_.Id })
    Write-Host ("Dev desktop: running, PIDs {0}; windows: {1}" -f (($procs.Id) -join ', '), ($titles -join ', '))
  }

  $owner = Get-PortOwner $VitePort
  if ($owner -gt 0) { Write-Host ("Port {0}: listening (PID {1})." -f $VitePort, $owner) }
  else { Write-Host ("Port {0}: free." -f $VitePort) }

  if (Test-Path $ErrLog) {
    Write-Host ("Last stderr lines ({0}):" -f $ErrLog)
    Get-Content -Path $ErrLog -Tail 5 | ForEach-Object { Write-Host $_ }
  }
}

switch ($Mode) {
  'stop'    { Stop-DevDesktop }
  'status'  { Show-Status }
  'restart' { Stop-DevDesktop; Start-DevDesktop }
}
