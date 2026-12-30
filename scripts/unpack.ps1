# 只处理本仓库生成的 Windows 包。先解包并核对版本，再替换固定入口。
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot
$lab = Join-Path $root ".lab"
$dest = Join-Path $lab "release"
$stage = Join-Path $lab ("staging-" + [guid]::NewGuid().ToString("N"))
$tar = Join-Path $stage "Arc.tar"
$archive = Join-Path $root "artifacts/stable-win-x64-Arc.tar.zst"
$decompressor = Join-Path $root "node_modules/electrobun/dist-win-x64/zig-zstd.exe"
$shortcut = Join-Path $root "Arc.lnk"
$expected = (Get-Content -LiteralPath "$root/package.json" -Raw | ConvertFrom-Json).version
$update = Get-Content -LiteralPath "$root/artifacts/stable-win-x64-update.json" -Raw | ConvertFrom-Json

# 版本号和构建标识来自包内元数据。作为归档目录名使用前必须限制字符集。
function Read-ArcBuild([string]$Folder) {
  $info = Get-Content -LiteralPath "$Folder/Arc/Resources/version.json" -Raw | ConvertFrom-Json
  if ($info.identifier -ne "local.arc.desktop" -or $info.version -notmatch '^\d+\.\d+\.\d+$' -or
      $info.hash -notmatch '^[a-zA-Z0-9]+$') {
    throw "无法识别 Arc 构建，保留原目录。"
  }
  return $info
}

if ($expected -ne $update.version -or $update.platform -ne "win" -or $update.arch -ne "x64") {
  throw "构建包和当前项目版本不一致，请重新运行 bun run build。"
}
New-Item -ItemType Directory -Path $stage | Out-Null
& $decompressor decompress -i $archive -o $tar
if ($LASTEXITCODE) {
  throw "归档解压失败。"
}
tar.exe -xf $tar -C $stage
if ($LASTEXITCODE) {
  throw "归档展开失败。"
}
Remove-Item -LiteralPath $tar

$next = Read-ArcBuild $stage
if ($next.version -ne $expected -or $next.hash -ne $update.hash) {
  throw "解包后的版本或构建标识不一致。"
}
foreach ($file in "bin/launcher.exe", "bin/bun.exe", "Resources/app/bun/index.js",
    "Resources/app/QuickSelection.exe", "Resources/app/settings.js", "Resources/app/panel.js", "Resources/app/dock.js") {
  if (!(Test-Path -LiteralPath "$stage/Arc/$file" -PathType Leaf)) {
    throw "缺少程序文件 $file。"
  }
}

# 快捷方式使用固定的工作目录，既能双击也能从命令行启动同一个程序。
$bin = Join-Path $dest "Arc/bin"
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($shortcut)
$link.TargetPath = Join-Path $bin "launcher.exe"
$link.WorkingDirectory = $bin
$link.Arguments = ""
$link.Description = "Arc 桌面助手"

# 用同卷目录改名切换整套文件，避免覆盖解压后残留旧资源。
$backup = $null
if (Test-Path -LiteralPath $dest) {
  if ((Get-Item -LiteralPath $dest).LinkType) {
    throw "当前版本目录是链接，已停止切换。"
  }
  $old = Read-ArcBuild $dest
  $history = Join-Path $lab ("archive/v" + $old.version)
  New-Item -ItemType Directory -Force -Path $history | Out-Null
  $backup = Join-Path $history $old.hash
  if (Test-Path -LiteralPath $backup) {
    $backup += "-" + [guid]::NewGuid().ToString("N")
  }
  Move-Item -LiteralPath $dest -Destination $backup
}

$installed = $false
try {
  Move-Item -LiteralPath $stage -Destination $dest
  $installed = $true
  $link.Save()
} catch {
  if ($installed) {
    Move-Item -LiteralPath $dest -Destination $stage
  }
  if ($backup) {
    Move-Item -LiteralPath $backup -Destination $dest
  }
  throw
}
Write-Host "Arc v$expected 已就绪，启动入口为 $shortcut"
