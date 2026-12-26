# 解开稳定版归档，供本地验证。只在确认应用入口存在后移除中间文件。
$ErrorActionPreference = "Stop"

$root = Split-Path $PSScriptRoot
$dest = "$root/.lab/release"
$tar = "$root/.lab/Arc.tar"
$archive = "$root/artifacts/stable-win-x64-Arc.tar.zst"
$decompressor = "$root/node_modules/electrobun/dist-win-x64/zig-zstd.exe"

New-Item -ItemType Directory -Force $dest | Out-Null

& $decompressor decompress -i $archive -o $tar
if ($LASTEXITCODE) {
  throw "decompression failed"
}

tar.exe -xf $tar -C $dest
if ($LASTEXITCODE -or !(Test-Path "$dest/Arc/Resources/app/bun/index.js")) {
  throw "missing Arc entrypoint"
}

Remove-Item -LiteralPath $tar
& "$dest/Arc/bin/bun.exe" --version
