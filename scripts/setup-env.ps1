<#
.SYNOPSIS
  准备 BetterSPICE 的开发与构建环境。

.DESCRIPTION
  1. 查找或下载项目本地 Node.js；
  2. 安装 ui/package-lock.json 中声明的 npm 依赖；
  3. 查找或安装 Rust rustup 工具链，并准备 wasm32-unknown-unknown 目标；
  4. 检查 Windows 桌面构建所需的 MSVC C++ 生成工具；
  5. 按需生成/更新前端 WASM 引擎包。

  本脚本不修改系统 PATH，不安装外部 MCP 客户端，也不修改业务源码。

.PARAMETER SkipWasm
  只准备 Node、npm 和 Rust，不检查/重建 WASM 引擎。

.PARAMETER SkipRust
  只准备 Node 和 npm 依赖；适用于仅开发浏览器界面的场景。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\setup-env.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\setup-env.ps1 -SkipWasm
#>
[CmdletBinding()]
param(
    [switch]$SkipWasm,
    [switch]$SkipRust,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$RemainingArguments
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot

# 同时兼容 setup-env.bat --skip-wasm 这类双横线参数写法。
foreach ($arg in @($RemainingArguments)) {
    switch ($arg) {
        '--skip-wasm' { $SkipWasm = $true }
        '--skip-rust' { $SkipRust = $true }
        default { if ($arg) { throw "未知参数：$arg" } }
    }
}

function Write-Step([string]$Message) {
    Write-Host "`n[SETUP] $Message" -ForegroundColor Cyan
}

function Find-Cargo {
    $command = Get-Command cargo.exe -ErrorAction SilentlyContinue
    if ($command -and $command.Source) { return $command.Source }
    $cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $env:USERPROFILE '.cargo' }
    $cargo = Join-Path $cargoHome 'bin\cargo.exe'
    if (Test-Path -LiteralPath $cargo -PathType Leaf) { return $cargo }
    return $null
}

try {
    Write-Step '检查 Node.js'
    $nodeDir = & (Join-Path $PSScriptRoot 'bootstrap-node.ps1') -Root $root
    if (-not $nodeDir) { throw '未能准备 Node.js。' }
    $env:PATH = "$nodeDir;$env:PATH"
    node --version
    npm.cmd --version

    Write-Step '检查前端 npm 依赖'
    & node (Join-Path $PSScriptRoot 'ensure-dev-deps.mjs') --root $root
    if ($LASTEXITCODE -ne 0) { throw "npm 依赖准备失败，退出码 $LASTEXITCODE。" }

    if (-not $SkipRust) {
        Write-Step '检查 Rust 工具链'
        $cargo = Find-Cargo
        if (-not $cargo) {
            $cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $env:USERPROFILE '.cargo' }
            $cargoBin = Join-Path $cargoHome 'bin'
            New-Item -ItemType Directory -Force -Path $cargoBin | Out-Null
            $rustupInit = Join-Path $root '.toolchain\downloads\rustup-init.exe'
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $rustupInit) | Out-Null
            $url = 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe'
            # rustup-init is not Authenticode-signed. Pin the bytes and verify every execution, including a cached file.
            $expectedRustupSha256 = '38027D51D69A5D05493627A0634DBEA52D6CD793C8F072D2373D3F4163EEC7DB'
            if (-not (Test-Path -LiteralPath $rustupInit)) {
                Write-Host "下载 rustup-init：$url"
                Invoke-WebRequest -Uri $url -OutFile $rustupInit -UseBasicParsing -TimeoutSec 180
            }
            $actualRustupSha256 = (Get-FileHash -LiteralPath $rustupInit -Algorithm SHA256).Hash
            if ($actualRustupSha256 -ne $expectedRustupSha256) {
                throw "rustup-init.exe SHA-256 不匹配。预期 $expectedRustupSha256，实际 $actualRustupSha256。未执行该文件；若官方发行版已更新，请同时核对官方 .sha256 后更新脚本固定值。"
            }
            Write-Host '静默安装 Rust（仅当前用户，不修改系统 PATH）...'
            & $rustupInit -y --no-modify-path --default-toolchain stable-x86_64-pc-windows-msvc --profile minimal
            if ($LASTEXITCODE -ne 0) { throw 'Rust 安装失败，请检查网络或代理后重试。' }
            $cargo = Find-Cargo
            if (-not $cargo) { throw 'Rust 安装结束后仍找不到 cargo.exe。' }
        }
        $env:PATH = "$(Split-Path -Parent $cargo);$env:PATH"
        & $cargo --version
        if ($LASTEXITCODE -ne 0) { throw '当前 Rust 工具链不可用，请查看上面的 rustup 输出。' }

        Write-Step '检查 wasm32-unknown-unknown 编译目标'
        & rustup target add wasm32-unknown-unknown
        if ($LASTEXITCODE -ne 0) { throw '无法添加 wasm32-unknown-unknown 目标。' }

        if ($IsWindows -or $env:OS -eq 'Windows_NT') {
            Write-Step '检查 Windows C++ 生成工具'
            $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
            $hasCpp = $false
            if (Test-Path -LiteralPath $vswhere) {
                $installation = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
                $hasCpp = [bool]$installation
            }
            if ($hasCpp) {
                Write-Host '[OK] 已检测到 Visual Studio C++ 生成工具。'
            } else {
                Write-Warning '未检测到 Visual Studio C++ 生成工具。Tauri 桌面构建可能需要 “使用 C++ 的桌面开发” 工作负载。'
                Write-Host '下载地址：https://visualstudio.microsoft.com/visual-cpp-build-tools/'
            }
        }
    }

    if (-not $SkipWasm) {
        Write-Step '检查并按需构建 WASM 引擎'
        # ensure-wasm.mjs 在 prebuild 生命周期中会把构建失败视为致命错误；
        # 借用这一行为，避免环境脚本把陈旧或缺失的 WASM 误判为成功。
        $previousLifecycle = $env:npm_lifecycle_event
        $env:npm_lifecycle_event = 'prebuild'
        try {
            & node (Join-Path $root 'scripts\ensure-wasm.mjs')
            if ($LASTEXITCODE -ne 0) { throw 'WASM 引擎准备失败，请查看上方编译输出。' }
        } finally {
            $env:npm_lifecycle_event = $previousLifecycle
        }
        $wasmFile = Join-Path $root 'ui\src\engine\wasm\pkg\bs_wasm_bg.wasm'
        if (-not (Test-Path -LiteralPath $wasmFile -PathType Leaf)) {
            throw 'WASM 包仍不存在，请运行 scripts\build-wasm.ps1 查看完整错误。'
        }
    }

    Write-Host "`n[OK] BetterSPICE 开发环境已就绪。" -ForegroundColor Green
    Write-Host '     双击 run.bat 启动桌面端，或运行 run.bat web 仅打开浏览器界面。'
    exit 0
} catch {
    Write-Host "`n[ERROR] $($_.Exception.Message)" -ForegroundColor Red
    Write-Host '        修正上述问题后重新运行 setup-env.bat。'
    exit 1
}
