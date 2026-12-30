# Windows 的三个入口共用一个安装目录。dev 编译并启动，build 只编译，start 只启动。
param(
  [Parameter(Mandatory)]
  [ValidateSet("build", "dev", "start")]
  [string]$Mode
)
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot
$bin = Join-Path $root ".lab/release/Arc/bin"

# 只检查这个仓库启动的实例，绝不结束同名的其他程序。
function Assert-ArcStopped {
  $running = Get-Process -Name launcher, bun -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and (Split-Path $_.Path) -eq $bin }
  if ($running) {
    throw "Arc 正在运行，请先在托盘退出，再重试。"
  }
}

Push-Location $root
try {
  Assert-ArcStopped
  if ($Mode -ne "start") {
    if (!(Test-Path -LiteralPath "node_modules/electrobun/package.json")) {
      bun install --frozen-lockfile
      if ($LASTEXITCODE) {
        throw "安装依赖失败。"
      }
    }
    bun run build:package
    if ($LASTEXITCODE) {
      throw "构建失败，保留上次成功构建的启动入口。"
    }
    Assert-ArcStopped
    & "$PSScriptRoot/unpack.ps1"
  }

  if ($Mode -ne "build") {
    $launcher = Join-Path $bin "launcher.exe"
    if (!(Test-Path -LiteralPath $launcher -PathType Leaf)) {
      throw "还没有可运行的版本，请先执行 bun run dev。"
    }
    Assert-ArcStopped
    Start-Process -FilePath $launcher -WorkingDirectory $bin -WindowStyle Hidden
  }
} finally {
  Pop-Location
}
