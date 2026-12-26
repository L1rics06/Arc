$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot
$dest = "$root/.lab/release"
New-Item -ItemType Directory -Force $dest | Out-Null
$tar = "$root/.lab/Arc.tar"
& "$root/node_modules/electrobun/dist-win-x64/zig-zstd.exe" decompress -i "$root/artifacts/stable-win-x64-Arc.tar.zst" -o $tar
if ($LASTEXITCODE) { throw "decompression failed" }
tar.exe -xf $tar -C $dest
if ($LASTEXITCODE -or !(Test-Path "$dest/Arc/Resources/app/bun/index.js")) { throw "missing Arc entrypoint" }
Remove-Item -LiteralPath $tar
& "$dest/Arc/bin/bun.exe" --version
