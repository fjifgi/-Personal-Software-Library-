param(
  [string]$CscPath = '',
  [string]$OutFile = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'src'
$vendor = Join-Path $root 'vendor'

function Find-Csc {
  foreach ($candidate in @($CscPath, $env:ROSLYN_CSC, $env:CSC_PATH)) {
    if (-not [string]::IsNullOrWhiteSpace($candidate) -and (Test-Path -LiteralPath $candidate)) { return $candidate }
  }
  $paths = @()
  $localTool = Join-Path $root '..\..\..\common\roslyn\tasks\net472\csc.exe'
  $paths += $localTool
  foreach ($edition in @('Community', 'Professional', 'Enterprise', 'BuildTools')) {
    $paths += "C:\Program Files\Microsoft Visual Studio\2022\$edition\MSBuild\Current\Bin\Roslyn\csc.exe"
    $paths += "C:\Program Files (x86)\Microsoft Visual Studio\2022\$edition\MSBuild\Current\Bin\Roslyn\csc.exe"
  }
  $nuget = Join-Path $env:USERPROFILE '.nuget\packages\microsoft.net.compilers.toolset'
  if (Test-Path -LiteralPath $nuget) {
    $found = Get-ChildItem -LiteralPath $nuget -Recurse -Filter csc.exe -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match 'net472' } |
      Sort-Object FullName -Descending | Select-Object -First 1
    if ($found) { return $found.FullName }
  }
  foreach ($p in $paths) { if (Test-Path -LiteralPath $p) { return $p } }
  return $null
}

$csc = Find-Csc
if (-not $csc) {
  throw '找不到 Roslyn csc.exe。请安装 Visual Studio 2022 / Build Tools 的 .NET 桌面开发组件，或用 -CscPath 指定 csc.exe 路径。'
}

if ([string]::IsNullOrWhiteSpace($OutFile)) { $OutFile = Join-Path $root 'dist\简笺.exe' }
$outDir = Split-Path -Parent $OutFile
if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }

$indexPath = Join-Path $src 'index.html'
$cssPath = Join-Path $src 'style.css'
$appPath = Join-Path $src 'app.js'
$markedPath = Join-Path $vendor 'marked\marked.min.js'
$purifyPath = Join-Path $vendor 'dompurify\purify.min.js'
$corePath = Join-Path $vendor 'webview2\Microsoft.Web.WebView2.Core.dll'
$winformsPath = Join-Path $vendor 'webview2\Microsoft.Web.WebView2.WinForms.dll'
$loaderPath = Join-Path $vendor 'webview2\WebView2Loader.dll'
$iconPath = Join-Path $src 'app.ico'
$manifestPath = Join-Path $src 'app.manifest'
$programPath = Join-Path $src 'Program.cs'

foreach ($p in @($indexPath, $cssPath, $appPath, $markedPath, $purifyPath, $corePath, $winformsPath, $loaderPath, $iconPath, $manifestPath, $programPath)) {
  if (-not (Test-Path -LiteralPath $p)) { throw "缺少构建文件：$p" }
}

$index = [IO.File]::ReadAllText($indexPath, [Text.Encoding]::UTF8)
$css = [IO.File]::ReadAllText($cssPath, [Text.Encoding]::UTF8)
$app = [IO.File]::ReadAllText($appPath, [Text.Encoding]::UTF8)
$marked = [IO.File]::ReadAllText($markedPath, [Text.Encoding]::UTF8)
$purify = [IO.File]::ReadAllText($purifyPath, [Text.Encoding]::UTF8)
$html = $index.Replace('/*__STYLE__*/', $css).Replace('/*__MARKED__*/', $marked).Replace('/*__PURIFY__*/', $purify).Replace('/*__APP__*/', $app)

$tmpDir = Join-Path ([IO.Path]::GetTempPath()) ('jianjian-build-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
$htmlPath = Join-Path $tmpDir 'app.html'
[IO.File]::WriteAllText($htmlPath, $html, (New-Object System.Text.UTF8Encoding($false)))

try {
  $fx = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
  $argsList = @(
    '/nologo', '/noconfig', '/target:winexe', '/platform:x64', '/optimize+', '/debug-', '/langversion:latest',
    "/out:$OutFile",
    "/win32icon:$iconPath",
    "/win32manifest:$manifestPath",
    "/r:$(Join-Path $fx 'System.dll')",
    "/r:$(Join-Path $fx 'System.Core.dll')",
    "/r:$(Join-Path $fx 'System.Drawing.dll')",
    "/r:$(Join-Path $fx 'System.Windows.Forms.dll')",
    "/r:$(Join-Path $fx 'System.Web.Extensions.dll')",
    "/r:$(Join-Path $fx 'Microsoft.VisualBasic.dll')",
    "/r:$corePath",
    "/r:$winformsPath",
    "/resource:$htmlPath,apphtml",
    "/resource:$iconPath,appicon",
    "/resource:$corePath,wv2core",
    "/resource:$winformsPath,wv2winforms",
    "/resource:$loaderPath,wv2loader",
    $programPath
  )
  & $csc @argsList
  if ($LASTEXITCODE -ne 0) { throw "csc 编译失败：exit $LASTEXITCODE" }
  $fi = Get-Item -LiteralPath $OutFile
  Write-Output ("built: {0}  size={1} bytes ({2} MB)" -f $fi.FullName, $fi.Length, [Math]::Round($fi.Length / 1MB, 2))
}
finally {
  Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}