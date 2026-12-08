<#
.SYNOPSIS
Links config files for a profile using dotbot. PowerShell counterpart of
scripts/link - the Windows entrypoint (no bash needed).

.DESCRIPTION
Usage (PowerShell):
    .\scripts\link.ps1 <profile>

If the dotbot binary isn't on PATH (common on Windows - pip --user installs to
a Scripts dir that's often not on PATH), falls back to 'python -m dotbot'.
#>
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Profile
)

$ErrorActionPreference = "Stop"

# Run a native command without letting stderr trip $ErrorActionPreference.
# (Windows PowerShell 5.1 wraps native stderr in NativeCommandError and
# terminates on it when EAP is Stop - even with 2>&1 / 2>$null.) Returns the
# merged stdout+stderr output; check $LASTEXITCODE afterwards.
# NOTE: always pass the full argument list as one array - a bare "-c" token
# next to the call is treated as a parameter name and silently dropped.
function Invoke-Native {
    param([string]$FilePath, [string[]]$Arguments)
    $old = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $FilePath @Arguments 2>&1
    } finally {
        $ErrorActionPreference = $old
    }
}

# Herdr's mod loader resolves each module's real path and refuses files outside
# the mod folder. A directory symlink (what dotbot's `link` creates) therefore
# makes the mod fail to load on Windows, and its command-palette entry never
# appears. Mirror the shared mods as real copies instead.
function Sync-HerdrMods {
    param([string]$RepoRoot, [string]$ProfileName)

    $isWindowsProfile = Test-Path (Join-Path $RepoRoot "profiles\$ProfileName\.windows")
    if (-not $isWindowsProfile) { return }

    $source = Join-Path $RepoRoot "profiles\shared\herdr-app\mods"
    if (-not (Test-Path $source)) { return }

    $destRoot = Join-Path $HOME ".config\herdr-app\mods"
    New-Item -ItemType Directory -Path $destRoot -Force | Out-Null

    foreach ($mod in Get-ChildItem $source -Directory) {
        $dest = Join-Path $destRoot $mod.Name

        # Drop a leftover symlink/junction from an earlier `link` run. Never
        # touch a real directory: robocopy mirrors that in place.
        $existing = Get-Item -LiteralPath $dest -Force -ErrorAction SilentlyContinue
        if ($existing -and ($existing.LinkType -or ($existing.Attributes -band [System.IO.FileAttributes]::ReparsePoint))) {
            if ($existing.PSIsContainer) {
                cmd /c rmdir "$dest"
            } else {
                Remove-Item -LiteralPath $dest -Force
            }
        }

        New-Item -ItemType Directory -Path $dest -Force | Out-Null

        # robocopy exits 0-7 on success (1 means files were copied) and >=8 on
        # failure, so check the code instead of trusting stderr.
        $out = Invoke-Native "robocopy" @($mod.FullName, $dest, "/MIR", "/NFL", "/NDL", "/NJH", "/NJS", "/NP")
        if ($LASTEXITCODE -ge 8) {
            Write-Error "Copying Herdr mod '$($mod.Name)' failed:`n$($out -join "`n")"
            exit 1
        }
        Write-Host "Copied Herdr mod: $($mod.Name)"
    }
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
$Config = Join-Path $RepoRoot "profiles\$Profile\dotbot.yaml"

if (-not (Test-Path $Config -PathType Leaf)) {
    Write-Error "Config file '$Config' does not exist."
    exit 1
}

Write-Host "Using profile: $Profile"
Write-Host "Using config: $Config"

# Prefer the dotbot binary; fall back to 'python -m dotbot'
$dotbot = Get-Command dotbot -ErrorAction SilentlyContinue
if ($dotbot) {
    Invoke-Native $dotbot.Source @(@("-d", $RepoRoot, "-c", $Config) + $args) | Out-Host
    $dotbotExit = $LASTEXITCODE
    if ($dotbotExit -eq 0) { Sync-HerdrMods -RepoRoot $RepoRoot -ProfileName $Profile }
    exit $dotbotExit
}

# Find a working Python (same logic as install.ps1: 'py -3' first, because
# 'python' may be the Microsoft Store stub / install manager)
$candidates = @(
    @{ Name = "py"; Args = @("-3") },
    @{ Name = "python"; Args = @() },
    @{ Name = "python3"; Args = @() }
)

foreach ($cand in $candidates) {
    $cmd = Get-Command $cand.Name -ErrorAction SilentlyContinue
    if (-not $cmd) { continue }
    $candArgs = $cand.Args
    $out = Invoke-Native $cmd.Source @($candArgs + @("-c", "import sys;print(sys.version_info[0],sys.version_info[1])"))
    # scan the merged output for a line that actually looks like "3 12"
    $verLine = $null
    foreach ($l in $out) {
        if ($l.ToString().Trim() -match "^\d+ \d+$") { $verLine = $l.ToString().Trim(); break }
    }
    if ($null -eq $verLine) { continue }

    $out = Invoke-Native $cmd.Source @($candArgs + @("-c", "import dotbot"))
    if ($LASTEXITCODE -eq 0 -and -not $out) {
        Write-Host "dotbot binary not found on PATH - using '$($cand.Name) -c ...'"
        # dotbot has no __main__.py, so '-m dotbot' does not work;
        # the console script entry point is dotbot.cli:main
        $dotbotCode = @'
import sys
try:
    from dotbot.cli import main
except ImportError:
    from dotbot import main
sys.exit(main())
'@
        Invoke-Native $cmd.Source @($candArgs + @("-c", $dotbotCode, "-d", $RepoRoot, "-c", $Config) + $args) | Out-Host
        $dotbotExit = $LASTEXITCODE
        if ($dotbotExit -eq 0) { Sync-HerdrMods -RepoRoot $RepoRoot -ProfileName $Profile }
        exit $dotbotExit
    }
}

Write-Host "Error: dotbot is not installed." -ForegroundColor Red
Write-Host "Run: .\scripts\install.ps1 $Profile   (installs dotbot via pip)"
exit 1
