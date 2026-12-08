<#
.SYNOPSIS
  Find a compatible Node.js runtime or prepare a project-local portable copy.

.DESCRIPTION
  The script never changes system PATH and never requires administrator rights.
  Progress is written to stderr; stdout contains exactly one Node.js directory
  so callers can capture it. The portable runtime is cached in .toolchain/node.

.PARAMETER Root
  BetterSPICE repository root.

.PARAMETER MinVersion
  Minimum accepted Node.js version. Vite 8 requires Node 20.19+ or 22.12+.

.EXAMPLE
  $nodeDir = & .\scripts\bootstrap-node.ps1 -Root $PWD
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Root,
    [string]$MinVersion = '22.12.0'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Write-ProgressMessage([string]$Message) {
    [Console]::Error.WriteLine("[node] $Message")
}

function Test-NodeDirectory([string]$Directory) {
    $nodeExe = Join-Path $Directory 'node.exe'
    if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) { return $false }
    try {
        $raw = & $nodeExe --version 2>$null
        if (-not $raw) { return $false }
        $version = [version](($raw.ToString().Trim() -replace '^v', '') -split '-')[0]
        return $version -ge [version]$MinVersion
    } catch {
        return $false
    }
}

$candidates = New-Object System.Collections.Generic.List[string]
$command = Get-Command node.exe -ErrorAction SilentlyContinue
if ($command -and $command.Source) { $candidates.Add((Split-Path -Parent $command.Source)) }
if ($env:ProgramFiles) { $candidates.Add((Join-Path $env:ProgramFiles 'nodejs')) }
if (${env:ProgramFiles(x86)}) { $candidates.Add((Join-Path ${env:ProgramFiles(x86)} 'nodejs')) }
if ($env:LOCALAPPDATA) {
    $candidates.Add((Join-Path $env:LOCALAPPDATA 'Programs\nodejs'))
    $candidates.Add((Join-Path $env:LOCALAPPDATA 'Volta\bin'))
}
if ($env:USERPROFILE) {
    $candidates.Add((Join-Path $env:USERPROFILE 'scoop\apps\nodejs\current'))
    $fnmRoot = Join-Path $env:LOCALAPPDATA 'fnm_multishells'
    if (Test-Path -LiteralPath $fnmRoot) {
        Get-ChildItem -LiteralPath $fnmRoot -Directory -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            ForEach-Object { $candidates.Add($_.FullName) }
    }
}
$localNode = Join-Path $Root '.toolchain\node'
$candidates.Add($localNode)

foreach ($candidate in $candidates) {
    if ($candidate -and (Test-NodeDirectory $candidate)) {
        Write-ProgressMessage "using $candidate"
        Write-Output $candidate
        exit 0
    }
}

$version = 'v22.14.0'
$expectedSha256 = '55B639295920B219BB2ACBCFA00F90393A2789095B7323F79475C9F34795F217'
$toolchainRoot = Join-Path $Root '.toolchain'
$downloadRoot = Join-Path $toolchainRoot 'downloads'
New-Item -ItemType Directory -Force -Path $downloadRoot | Out-Null
$zipPath = Join-Path $downloadRoot "node-$version-win-x64.zip"
$urls = @(
    "https://npmmirror.com/mirrors/node/$version/node-$version-win-x64.zip",
    "https://nodejs.org/dist/$version/node-$version-win-x64.zip"
)
$downloaded = $false
foreach ($url in $urls) {
    try {
        Write-ProgressMessage "downloading $url"
        Invoke-WebRequest -Uri $url -OutFile $zipPath -UseBasicParsing -TimeoutSec 180
        $actualSha256 = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash
        if ($actualSha256 -ne $expectedSha256) {
            throw "Node.js archive SHA-256 mismatch. Expected $expectedSha256, got $actualSha256. No archive was extracted or executed."
        }
        if ((Get-Item -LiteralPath $zipPath).Length -gt 10MB) { $downloaded = $true; break }
    } catch {
        Write-ProgressMessage "download failed: $($_.Exception.Message)"
    }
}
if (-not $downloaded) {
    throw 'Node.js is missing and the portable download failed. Install Node.js 22.12 or newer, then rerun setup-env.bat.'
}

$extractRoot = Join-Path $toolchainRoot 'node-extract'
if (Test-Path -LiteralPath $extractRoot) { Remove-Item -LiteralPath $extractRoot -Recurse -Force }
New-Item -ItemType Directory -Force -Path $extractRoot | Out-Null
Write-ProgressMessage 'extracting portable Node.js'
Expand-Archive -LiteralPath $zipPath -DestinationPath $extractRoot -Force
$expanded = Get-ChildItem -LiteralPath $extractRoot -Directory | Select-Object -First 1
if (-not $expanded) { throw 'The Node.js archive did not contain the expected runtime folder.' }

if (Test-Path -LiteralPath $localNode) { Remove-Item -LiteralPath $localNode -Recurse -Force }
Move-Item -LiteralPath $expanded.FullName -Destination $localNode
Remove-Item -LiteralPath $extractRoot -Recurse -Force -ErrorAction SilentlyContinue
if (-not (Test-NodeDirectory $localNode)) { throw 'The portable Node.js runtime failed its version check.' }
Write-ProgressMessage "ready at $localNode"
Write-Output $localNode
