<#
.SYNOPSIS
  BetterSPICE 一键启动脚本。

.PARAMETER Mode
  desktop：Tauri 桌面开发模式（默认）；web：仅 Vite 浏览器界面；setup：执行环境安装。

.EXAMPLE
  .\run.bat
  .\run.bat web
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)][ValidateSet('desktop', 'web', 'setup', 'help')][string]$Mode = 'desktop',
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$RemainingArguments
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$uiDir = Join-Path $root 'ui'

if ($Mode -eq 'help') {
    Write-Host '用法：run.bat [desktop|web|setup|help]'
    Write-Host '  desktop  启动 Tauri 桌面开发模式（默认）'
    Write-Host '  web      启动 http://localhost:5173/ 浏览器界面'
    Write-Host '  setup    检查并安装 Node.js、npm、Rust 和 WASM 环境'
    exit 0
}

if ($Mode -eq 'setup') {
    & (Join-Path $PSScriptRoot 'setup-env.ps1') @RemainingArguments
    exit $LASTEXITCODE
}

try {
    Write-Host '============================================================'
    Write-Host '  BetterSPICE'
    Write-Host "  工程目录：$root"
    Write-Host '============================================================'

    $nodeDir = & (Join-Path $PSScriptRoot 'bootstrap-node.ps1') -Root $root
    if (-not $nodeDir) { throw 'Node.js 准备失败。' }
    $env:PATH = "$nodeDir;$env:PATH"
    if (Test-Path -LiteralPath (Join-Path $env:USERPROFILE '.cargo\bin\cargo.exe')) {
        $env:PATH = "$(Join-Path $env:USERPROFILE '.cargo\bin');$env:PATH"
    }

    & node (Join-Path $PSScriptRoot 'ensure-dev-deps.mjs') --root $root
    if ($LASTEXITCODE -ne 0) { throw 'npm 依赖检查失败。' }

    if ($Mode -eq 'web') {
        Push-Location -LiteralPath $uiDir
        try {
            Write-Host "`n[RUN] 浏览器界面：http://localhost:5173/" -ForegroundColor Cyan
            & npm.cmd run dev
            $exitCode = $LASTEXITCODE
        } finally {
            Pop-Location
        }
    } else {
        # Tauri CLI 从当前目录及其子目录查找 src-tauri/tauri.conf.json。
        # 不能像浏览器模式那样在 ui/ 中执行，否则会报 “Couldn't recognize the current folder as a Tauri project”。
        $tauriCli = Join-Path $uiDir 'node_modules\@tauri-apps\cli\tauri.js'
        if (-not (Test-Path -LiteralPath $tauriCli -PathType Leaf)) {
            throw "找不到 Tauri CLI：$tauriCli。请先运行 setup-env.bat。"
        }
        Push-Location -LiteralPath $root
        try {
            Write-Host "`n[RUN] 启动 Tauri 桌面开发模式；首次编译 Rust 可能需要数分钟。" -ForegroundColor Cyan
            & node $tauriCli dev @RemainingArguments
            $exitCode = $LASTEXITCODE
        } finally {
            Pop-Location
        }
    }
    exit $exitCode
} catch {
    Write-Host "`n[ERROR] $($_.Exception.Message)" -ForegroundColor Red
    Write-Host '        可先运行 setup-env.bat 检查完整开发环境。'
    exit 1
}
