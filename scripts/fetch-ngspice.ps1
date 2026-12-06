# Download the official ngspice-47 64-bit shared library (DLL) package for Windows from SourceForge
# and unpack it into vendor/ngspice/bin (gitignored):
#   vendor/ngspice/bin/ngspice.dll
#   vendor/ngspice/bin/share/ngspice/scripts/spinit   (SPICE_LIB_DIR = vendor/ngspice/bin/share/ngspice)
#   vendor/ngspice/bin/lib/ngspice/*.cm               (XSPICE code models, loaded by bs-ngspice: spinit names none)
# Usage: powershell -ExecutionPolicy Bypass -File scripts/fetch-ngspice.ps1 -DllSha256 <hex> -ConsoleSha256 <hex> [-Force]
# Environment alternatives: NGSPICE47_DLL_SHA256 and NGSPICE47_CONSOLE_SHA256.
# The official SourceForge page consulted on 2026-12-05 publishes sizes but no SHA-256; no unverified default is embedded.
[CmdletBinding()]
param(
  [switch]$Force,
  [string]$DllSha256,
  [string]$ConsoleSha256,
  # Run offline hash and spinit encoding regression probes instead of downloading or modifying vendor.
  [switch]$SelfTest
)
$ErrorActionPreference = 'Stop'

<#
.SYNOPSIS
校验下载归档的 SHA-256，并在调用 7-Zip 前拒绝错误或被替换的内容。
.DESCRIPTION
背景/约束：SourceForge 镜像和下载链路不是完整性证明；本函数只接受调用方明确提供的 64 位十六进制摘要，
不猜测官方哈希，也不会在哈希不匹配时继续解压。比较不区分大小写。
.PARAMETER Path
待校验文件的完整路径；必须已经由下载流程写入，函数不会创建或修改它。
.PARAMETER Expected
预期 SHA-256；可包含大小写十六进制字符，长度必须为 64。
.PARAMETER Label
错误消息中使用的归档名称，例如 ngspice-47_dll_64.7z。
.OUTPUTS
校验成功时返回小写的 64 字符实际 SHA-256 字符串，供安装记录使用。
.EXCEPTION
文件不存在、无法读取、Expected 格式错误或摘要不一致时抛出异常；不删除输入文件。
.EXAMPLE
$actual = Assert-ArchiveSha256 -Path $archive -Expected $DllSha256 -Label $file
#>
function Assert-ArchiveSha256 {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$Expected,
    [Parameter(Mandatory = $true)][string]$Label
  )
  $normalized = $Expected.Trim().ToLowerInvariant()
  if ($normalized -notmatch '^[0-9a-f]{64}$') {
    throw "$Label 的 SHA-256 参数无效：需要 64 个十六进制字符。"
  }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $stream = [System.IO.File]::OpenRead($Path)
    try {
      $actual = ([System.BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '').ToLowerInvariant()
    }
    finally {
      $stream.Dispose()
    }
  }
  finally {
    $sha.Dispose()
  }
  if ($actual -ne $normalized) {
    throw "$Label SHA-256 校验失败：expected $normalized, got $actual。已在解压前停止，未改动 vendor。"
  }
  return $actual
}

<#
.SYNOPSIS
用 UTF-8 无 BOM 写回 spinit，替换旧代码模型目录并删除 codemodel/osdi 自动加载行。
.DESCRIPTION
背景/约束：旧实现使用 ASCII 编码，当前 vendor 路径含中文等非 ASCII 字符时会被写成 '?'，导致 ngspice
找不到 .cm 模型。本函数按严格 UTF-8 解码原文（官方 spinit 为 ASCII，因此兼容），保留其余字符和换行，
再以 UTF8Encoding(false) 写回，不添加 BOM。官方包中的 codemodel/osdi 行含有 C:/Spice64 绝对路径，
即使替换为本机路径也会把安装目录写进配置；1.1.0 起这些行必须移除，由 bs-ngspice 在 spinit 未命名
代码模型时自行加载 <dest>/lib/ngspice/*.cm。若原文不是合法 UTF-8，则抛错而不是静默损坏原内容。
.PARAMETER Path
spinit 文件的完整路径；函数只修改这一个文件。
.PARAMETER LibraryDir
已经转换为正斜杠的 lib/ngspice 绝对路径，可包含中文、空格或 Unicode 字符；用于替换其他历史路径引用，
不会对 String.Replace 的参数做正则解释。
.OUTPUTS
无返回值；成功时 spinit 已原地更新，codemodel/osdi 加载行不再存在。
.EXCEPTION
文件不存在、不是合法 UTF-8、读取或写入失败时抛出异常；写入采用同目录临时文件再替换，失败时清理临时文件，
不保证保留原文件权限之外的 ACL。
.EXAMPLE
Update-SpinitUtf8 -Path 'D:/模型/vendor/ngspice/bin/share/ngspice/scripts/spinit' -LibraryDir 'D:/模型/vendor/ngspice/bin/lib/ngspice'
#>
function Update-SpinitUtf8 {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$LibraryDir
  )
  $bytes = [System.IO.File]::ReadAllBytes($Path)
  $offset = 0
  if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) { $offset = 3 }
  $strictUtf8 = New-Object System.Text.UTF8Encoding($false, $true)
  $text = $strictUtf8.GetString($bytes, $offset, $bytes.Length - $offset)
  $updated = $text.Replace('C:/Spice64/lib/ngspice', $LibraryDir)
  # 与 PowerShell 的 -match 不同，显式使用 IgnoreCase；只删除真正以 codemodel/osdi 指令开头的行，
  # 不碰以 '*' 开头的注释，也不重排其他配置或改变其余行的换行风格。
  $updated = [regex]::Replace($updated, '(?im)^[ \t]*(?:codemodel|osdi)(?:\s|$)[^\r\n]*(?:\r?\n|$)', '')
  $temp = Join-Path ([System.IO.Path]::GetDirectoryName($Path)) ('spinit.' + [guid]::NewGuid().ToString('N') + '.tmp')
  $backup = "$temp.backup"
  try {
    [System.IO.File]::WriteAllText($temp, $updated, (New-Object System.Text.UTF8Encoding($false)))
    if (Test-Path -LiteralPath $Path) {
      # .NET Framework 的 Replace 需要非空 backup 路径；备份只存在于同一临时目录，成功后立即删除。
      [System.IO.File]::Replace($temp, $Path, $backup)
      Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
    }
    else {
      [System.IO.File]::Move($temp, $Path)
    }
  }
  finally {
    if (Test-Path $temp) { Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue }
    if (Test-Path $backup) { Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue }
  }
}

<#
.SYNOPSIS
在隔离的系统临时目录中运行哈希拒绝、spinit 编码和绝对代码模型路径清理探针。
.DESCRIPTION
背景/约束：这些测试不需要网络、7-Zip、ngspice 二进制或 vendor 目录；只清理本次 GUID 创建的临时目录。
测试覆盖错误 SHA-256 必须抛出、正确 SHA-256 必须通过，以及中文路径替换后无 BOM、无 '?'、原中文注释保留；
同时验证 codemodel/osdi 指令行被移除、同名注释不被误删，避免旧自测只覆盖编码而漏掉 1.1.0 安全行为。
.PARAMETER Root
本次测试独占的临时目录；由调用方创建和清理，不能传入用户文档或 vendor 目录。
.OUTPUTS
成功时输出通过的断言说明；失败时抛出异常。
.EXCEPTION
任一断言失败或文件读写失败时抛出异常，进程以非零退出码结束。
.EXAMPLE
Invoke-FetchSelfTest -Root (Join-Path $env:TEMP 'bs-ngspice-selftest')
#>
function Invoke-FetchSelfTest {
  [CmdletBinding()]
  param([Parameter(Mandatory = $true)][string]$Root)
  New-Item -ItemType Directory -Path $Root -Force | Out-Null
  $archive = Join-Path $Root 'probe.7z'
  [System.IO.File]::WriteAllBytes($archive, [byte[]](0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C, 1, 2, 3))
  $actual = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
  $wrong = ('0' * 64)
  $rejected = $false
  try {
    Assert-ArchiveSha256 -Path $archive -Expected $wrong -Label 'wrong-hash-probe.7z' | Out-Null
  }
  catch {
    $rejected = $true
    if ($_.Exception.Message -notmatch 'SHA-256 校验失败') { throw }
  }
  if (-not $rejected) { throw '错误 SHA-256 未被拒绝。' }
  if ((Assert-ArchiveSha256 -Path $archive -Expected $actual.ToUpperInvariant() -Label 'good-hash-probe.7z') -ne $actual) {
    throw '正确 SHA-256 未返回实际摘要。'
  }

  $spinit = Join-Path $Root 'spinit'
  $original = "# 中文注释必须保留`r`nload C:/Spice64/lib/ngspice/model.cm`r`n  codemodel C:/Spice64/lib/ngspice/xspice.cm`r`nOSDI C:/Spice64/lib/ngspice/osdi.dll`r`n* codemodel lines in comments stay`r`n"
  [System.IO.File]::WriteAllText($spinit, $original, (New-Object System.Text.UTF8Encoding($false)))
  $libDir = 'D:/模型/模拟器 BetterSPICE/vendor/ngspice/bin/lib/ngspice'
  Update-SpinitUtf8 -Path $spinit -LibraryDir $libDir
  $outBytes = [System.IO.File]::ReadAllBytes($spinit)
  if ($outBytes.Length -ge 3 -and $outBytes[0] -eq 0xEF -and $outBytes[1] -eq 0xBB -and $outBytes[2] -eq 0xBF) {
    throw 'spinit 不应写回 UTF-8 BOM。'
  }
  $outText = [System.Text.Encoding]::UTF8.GetString($outBytes)
  if (-not $outText.Contains($libDir)) { throw '中文 lib/ngspice 路径未完整写入。' }
  if ($outText.Contains('?')) { throw 'spinit 中文路径被替换成问号。' }
  if (-not $outText.Contains('中文注释必须保留')) { throw 'spinit 原有非 ASCII 内容被破坏。' }
  if ($outText.Contains('C:/Spice64/lib/ngspice')) { throw '旧 C:/Spice64 路径未替换或代码模型行未移除。' }
  if ($outText -match '(?im)^\s*(codemodel|osdi)\s') { throw 'codemodel/osdi 加载指令未全部移除。' }
  if (-not $outText.Contains('* codemodel lines in comments stay')) { throw '以 * 开头的 codemodel 注释被误删。' }
  Write-Host 'SELFTEST PASS: hash checks; UTF-8 no-BOM Chinese spinit; codemodel/osdi lines removed and comments kept.'
}

if ($SelfTest) {
  $probeRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('bs-ngspice-selftest-' + [guid]::NewGuid().ToString('N'))
  try {
    Invoke-FetchSelfTest -Root $probeRoot
    exit 0
  }
  catch {
    Write-Error $_
    exit 1
  }
  finally {
    if (Test-Path -LiteralPath $probeRoot) { Remove-Item -LiteralPath $probeRoot -Recurse -Force -ErrorAction SilentlyContinue }
  }
}

if (-not $DllSha256) { $DllSha256 = $env:NGSPICE47_DLL_SHA256 }
if (-not $ConsoleSha256) { $ConsoleSha256 = $env:NGSPICE47_CONSOLE_SHA256 }

$root = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $root 'vendor/ngspice/bin'
$version = '47'
$file = "ngspice-${version}_dll_64.7z"
$url = "https://downloads.sourceforge.net/project/ngspice/ng-spice-rework/$version/$file"
$sevenZip = 'C:\Program Files\7-Zip\7z.exe'

# all three DLLs: a run whose second download failed leaves ngspice.dll without sndfile / samplerate, which must not count as installed
$have = @('ngspice.dll', 'sndfile.dll', 'samplerate.dll') | Where-Object { Test-Path (Join-Path $dest $_) }
if (($have.Count -eq 3) -and -not $Force) {
  Write-Host "ngspice.dll, sndfile.dll and samplerate.dll already present in $dest (use -Force to download again)."
  exit 0
}
if (-not $DllSha256 -or -not $ConsoleSha256) {
  throw "BLOCKED: 必须通过 -DllSha256 和 -ConsoleSha256，或环境变量 NGSPICE47_DLL_SHA256 / NGSPICE47_CONSOLE_SHA256 提供两个官方归档的 SHA-256。当前未确认官方固定值，因此脚本不会下载、解压或替换 vendor。"
}
foreach ($pair in @(@($file, $DllSha256), @("ngspice-${version}_64.7z", $ConsoleSha256))) {
  if ($pair[1].Trim() -notmatch '^[0-9a-fA-F]{64}$') {
    throw "$($pair[0]) 的 SHA-256 参数无效：需要 64 个十六进制字符；在下载前停止。"
  }
}
if (-not (Test-Path $sevenZip)) {
  throw "7-Zip not found at '$sevenZip'. Install 7-Zip (https://www.7-zip.org/) or edit `$sevenZip in scripts/fetch-ngspice.ps1."
}

$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("ngspice-fetch-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force $tmp | Out-Null
$archive = Join-Path $tmp $file
# ngspice-47's DLL imports sndfile.dll and samplerate.dll, which only ship in the console package.
$conFile = "ngspice-${version}_64.7z"
$conUrl = "https://downloads.sourceforge.net/project/ngspice/ng-spice-rework/$version/$conFile"
$conArchive = Join-Path $tmp $conFile
try {
  Write-Host "Downloading $url ..."
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $ProgressPreference = 'SilentlyContinue'
  # A non-browser user agent makes SourceForge redirect straight to a mirror instead of the HTML countdown page.
  Invoke-WebRequest -Uri $url -OutFile $archive -UserAgent 'Wget/1.21' -MaximumRedirection 10 -UseBasicParsing
  $len = (Get-Item $archive).Length
  $head = [System.IO.File]::ReadAllBytes($archive)[0..5]
  # 7z signature: 37 7A BC AF 27 1C
  if ($len -lt 1MB -or $head[0] -ne 0x37 -or $head[1] -ne 0x7A) {
    throw "Downloaded $file is not a 7z archive ($len bytes; SourceForge may have returned an HTML page). Download it manually from https://sourceforge.net/projects/ngspice/files/ng-spice-rework/$version/ and put it in $tmp, or retry later."
  }
  $dllHash = Assert-ArchiveSha256 -Path $archive -Expected $DllSha256 -Label $file

  # 第二个归档也必须在任何 vendor 写入之前完成下载、7z 头和 SHA-256 校验。
  Write-Host "Downloading $conUrl (for sndfile.dll / samplerate.dll) ..."
  Invoke-WebRequest -Uri $conUrl -OutFile $conArchive -UserAgent 'Wget/1.21' -MaximumRedirection 10 -UseBasicParsing
  $conLen = (Get-Item $conArchive).Length
  $conHead = [System.IO.File]::ReadAllBytes($conArchive)[0..5]
  if ($conLen -lt 1MB -or $conHead[0] -ne 0x37 -or $conHead[1] -ne 0x7A) {
    throw "Downloaded $conFile is not a 7z archive ($conLen bytes; refusing to extract a likely HTML error page)."
  }
  $conHash = Assert-ArchiveSha256 -Path $conArchive -Expected $ConsoleSha256 -Label $conFile
  Write-Host "Both archives passed SHA-256 verification; extracting to the temporary directory..."

  $x = Join-Path $tmp 'x'
  & $sevenZip x $archive "-o$x" -y | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "7-Zip failed to extract $archive (exit $LASTEXITCODE)." }
  $cx = Join-Path $tmp 'con'
  & $sevenZip x $conArchive "-o$cx" -y | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "7-Zip failed to extract the DLLs from $conArchive (exit $LASTEXITCODE)." }

  $dll = Get-ChildItem -Path $x -Recurse -Filter 'ngspice.dll' | Select-Object -First 1
  if (-not $dll) { throw "The archive $file contains no ngspice.dll; the package layout changed. Inspect $x and update this script." }
  # Package root = the folder that holds 'share' (Spice64_dll); the DLL sits in dll-vs/ under it.
  $pkgRoot = $dll.Directory.Parent.FullName
  if (-not (Test-Path (Join-Path $pkgRoot 'share'))) { $pkgRoot = $dll.Directory.FullName }

  # 不递归删除现有 vendor/bin：两个归档均已验证并解压成功后，才直接覆盖合并。
  New-Item -ItemType Directory -Force $dest | Out-Null
  Copy-Item (Join-Path $dll.Directory.FullName '*') $dest -Recurse -Force
  foreach ($d in 'share', 'lib') {
    $p = Join-Path $pkgRoot $d
    if (Test-Path $p) { Copy-Item $p (Join-Path $dest $d) -Recurse -Force }
  }
  foreach ($f in Get-ChildItem -Path (Join-Path $cx "Spice64/bin") -Filter "*.dll") {
    # 两个归档都已完成哈希验证。同名依赖必须随本次 console 包更新，不能因旧文件存在而跳过；
    # 否则 VERSION.txt 会记录新归档，而 ngspice.dll 仍可能搭配旧 sndfile/samplerate 等依赖。
    $targetDll = Join-Path $dest $f.Name
    $existed = Test-Path $targetDll
    Copy-Item $f.FullName $targetDll -Force
    Write-Host ("  {0} {1}" -f $(if ($existed) { '~' } else { '+' }), $f.Name)
  }
  foreach ($need in 'sndfile.dll', 'samplerate.dll') {
    if (-not (Test-Path (Join-Path $dest $need))) { throw "$need is still missing in $dest; ngspice.dll cannot load without it. Check the contents of $conFile." }
  }

  # The packaged spinit loads code models (.cm) and OSDI models (.osdi) from absolute paths (C:/Spice64/lib/ngspice). Those
  # lines are dropped, as in the Linux and macOS builds: bs-ngspice loads <dest>/lib/ngspice/*.cm itself when spinit names
  # none (codemodel_fallback), so no absolute folder ends up in spinit or in the installer. The UTF-8 helper also keeps
  # non-ASCII comments and any other local content intact instead of down-converting the whole file to ASCII.
  $spinit = Join-Path $dest 'share/ngspice/scripts/spinit'
  if (Test-Path $spinit) {
    $libDir = (Join-Path $dest 'lib/ngspice').Replace('\', '/')
    Update-SpinitUtf8 -Path $spinit -LibraryDir $libDir
  }
  Set-Content -Path (Join-Path $dest 'VERSION.txt') -Value "ngspice-$version from $url`r`nSHA256 $file $dllHash`r`nSHA256 $conFile $conHash" -Encoding ascii
  Write-Host "ngspice $version installed in $dest"
  Get-ChildItem $dest | Select-Object Name, Length | Format-Table -AutoSize
}
finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
