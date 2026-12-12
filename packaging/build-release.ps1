param(
  [string]$Version = "",
  [string]$Repo = "xymei144/meihao-time",
  [string]$Notes = "1. 锁定官方更新源与腾讯文档问题反馈入口`n2. 修复观看记录电影进度显示（失败显示 0%）与直播去进度条`n3. 修复 CCTV 节目单持久化、列表滚动、回看播放与进度条拖拽，接入自动内核异常回退`n4. 新增系统代理热跟随与智能分流代理（直连优先、失败自动走代理并记忆域名）"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Csproj = Join-Path $Root "src\MeiHaoTime\MeiHaoTime.csproj"

if ([string]::IsNullOrWhiteSpace($Version)) {
  [xml]$xml = Get-Content -Path $Csproj -Encoding UTF8
  $Version = ($xml.Project.PropertyGroup.Version | Where-Object { $_ } | Select-Object -First 1).Trim()
}
if ([string]::IsNullOrWhiteSpace($Version)) {
  throw "无法从 MeiHaoTime.csproj 读取版本号，请通过 -Version 指定"
}

$ReleaseDir = Join-Path $Root "release"
$PublishDir = Join-Path $ReleaseDir "publish-win-x64"
$PortableDir = Join-Path $ReleaseDir "staging-portable"
$PortableZip = Join-Path $ReleaseDir "MeiHaoTime-v$Version-win-x64-portable.zip"
$SetupExe = Join-Path $ReleaseDir "MeiHaoTime-v$Version-win-x64-setup.exe"
$LatestJson = Join-Path $ReleaseDir "latest.json"

Write-Host "==> 开始构建 莓好时光 v$Version (win-x64 self-contained)..." -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $ReleaseDir | Out-Null
if (Test-Path $PublishDir) { Remove-Item -Recurse -Force $PublishDir }
if (Test-Path $PortableDir) { Remove-Item -Recurse -Force $PortableDir }
if (Test-Path $PortableZip) { Remove-Item -Force $PortableZip }
if (Test-Path $SetupExe) { Remove-Item -Force $SetupExe }

dotnet publish $Csproj -c Release -r win-x64 --self-contained true `
  -p:Version=$Version `
  -p:DebugType=none `
  -p:DebugSymbols=false `
  -o $PublishDir
if ($LASTEXITCODE -ne 0) { throw "dotnet publish 失败" }

# 清理任何残余 pdb 或 data 目录
Get-ChildItem -Path $PublishDir -Filter "*.pdb" -Recurse -ErrorAction SilentlyContinue | Remove-Item -Force
if (Test-Path (Join-Path $PublishDir "data")) {
  throw "发布目录不应包含 data/ 用户数据目录"
}

# 硬校验：仅允许保留 podcasts.webox.js 与 radio.webox.js，且 app.js BUILTIN_SOURCES 为空
$SourcesDir = Join-Path $PublishDir "wwwroot\sources"
$ActualSources = @(Get-ChildItem -Path $SourcesDir -File | Select-Object -ExpandProperty Name | Sort-Object)
$ExpectedSources = @("podcasts.webox.js", "radio.webox.js")
if (($ActualSources -join ",") -ne ($ExpectedSources -join ",")) {
  throw "wwwroot\sources 包含多余内容源！期望: [$($ExpectedSources -join ', ')], 实际: [$($ActualSources -join ', ')]"
}

$AppJs = Get-Content -Path (Join-Path $PublishDir "wwwroot\app.js") -Raw -Encoding UTF8
if ($AppJs -notmatch 'const BUILTIN_SOURCES\s*=\s*\[\];') {
  throw "wwwroot\app.js 中 BUILTIN_SOURCES 必须为空数组 []"
}
Write-Host "==> 内容源纯净度校验通过（仅 TMDB / 播客 / 电台）" -ForegroundColor Green

# 1) 生成便携版 ZIP（根目录含 .portable 标记）
Copy-Item -Path $PublishDir -Destination $PortableDir -Recurse -Force
[System.IO.File]::WriteAllText((Join-Path $PortableDir ".portable"), "portable`n", [System.Text.UTF8Encoding]::new($false))
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($PortableDir, $PortableZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
Write-Host "==> 便携版打包完成: $PortableZip" -ForegroundColor Green

# 2) 生成安装版 Setup.exe (Inno Setup 6)
$IsccCandidates = @(
  (Get-Command iscc -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue),
  "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
  "C:\Program Files\Inno Setup 6\ISCC.exe",
  (Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe")
) | Where-Object { $_ -and (Test-Path $_) }

$Iscc = $IsccCandidates | Select-Object -First 1
if (-not $Iscc) {
  throw "未找到 Inno Setup 6 (ISCC.exe)，无法编译安装版"
}

& $Iscc "/DMyAppVersion=$Version" "/DSourceDir=$PublishDir" "/DOutputDir=$ReleaseDir" (Join-Path $PSScriptRoot "setup.iss")
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $SetupExe)) {
  throw "ISCC 编译安装版失败"
}
Write-Host "==> 安装版打包完成: $SetupExe" -ForegroundColor Green

# 3) 生成 latest.json
$PortableItem = Get-Item $PortableZip
$SetupItem = Get-Item $SetupExe
$PortableHash = (Get-FileHash -Path $PortableZip -Algorithm SHA256).Hash.ToLowerInvariant()
$SetupHash = (Get-FileHash -Path $SetupExe -Algorithm SHA256).Hash.ToLowerInvariant()

$BaseDownload = "https://github.com/$Repo/releases/download/v$Version"
$Manifest = [ordered]@{
  version = $Version
  publishedAt = (Get-Date).ToString("yyyy-MM-dd")
  notes = $Notes
  releasePageUrl = "https://github.com/$Repo/releases/tag/v$Version"
  portable = [ordered]@{
    url = "$BaseDownload/$($PortableItem.Name)"
    sha256 = $PortableHash
    size = $PortableItem.Length
  }
  installer = [ordered]@{
    url = "$BaseDownload/$($SetupItem.Name)"
    sha256 = $SetupHash
    size = $SetupItem.Length
  }
}

$JsonText = $Manifest | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($LatestJson, $JsonText, [System.Text.UTF8Encoding]::new($false))
Write-Host "==> 清单文件已生成: $LatestJson" -ForegroundColor Green
