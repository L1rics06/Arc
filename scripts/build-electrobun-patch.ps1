# 构建带 Unicode 菜单补丁的 electrobun 1.18.1 libNativeWrapper.dll。
# 背景：官方 1.18.1 Windows 二进制的托盘与上下文菜单调用 ANSI 版
# AppendMenuA/ModifyMenuA，UTF-8 中文按系统代码页（GBK）显示成乱码。
# 补丁改用 W 版 API，上游已在新 2.x 线修复但 1.x 不再发版。
# 用法：pwsh scripts/build-electrobun-patch.ps1 [-Install]
#   -Install  构建成功后把 DLL 复制到 node_modules/electrobun/dist-win-x64。
# 依赖：MSVC 2022（vcvarsall）、Windows 10 SDK、CMake、curl、tar、git。
# 产物：.lab/electrobun-src/package/src/native/win/build/libNativeWrapper.dll
param([switch]$Install)

$ErrorActionPreference = "Stop"

$arcRoot = Split-Path $PSScriptRoot
$work = Join-Path $arcRoot ".lab/electrobun-src"
$pkg = Join-Path $work "package"
$tag = "v1.18.1"
$patch = Join-Path $PSScriptRoot "electrobun-1.18.1-unicode-menu.patch"

if (!(Test-Path $patch)) {
  throw "补丁文件缺失：$patch"
}

# 取源码。浅克隆固定 tag，保证补丁可复现应用。
if (!(Test-Path (Join-Path $pkg "build.ts"))) {
  git clone --depth 1 --branch $tag https://github.com/blackboardsh/electrobun.git $work
  if ($LASTEXITCODE) { throw "克隆 electrobun $tag 失败" }
}

# 应用补丁。已应用（工作区有改动）时跳过，幂等。
Push-Location $work
$dirty = git status --porcelain -- package/src/native/win/nativeWrapper.cpp
if (!$dirty) {
  git apply $patch
  if ($LASTEXITCODE) { throw "应用补丁失败" }
}
Pop-Location

$vendors = Join-Path $pkg "vendors"

# 探测 Visual Studio 根目录，供 vcvarsall 定位工具集。
# vswhere 不带 -requires 过滤：自定义路径安装可能未注册组件元数据。
$vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio/Installer/vswhere.exe"
$vsPath = (& $vswhere -latest -products * -property installationPath | Select-Object -First 1)
if (!$vsPath -or !(Test-Path (Join-Path $vsPath "VC/Auxiliary/Build/vcvarsall.bat"))) {
  throw "未找到可用的 Visual Studio（需要 vcvarsall.bat）"
}

# CEF 头与导入库。minimal 包约 150 MB，按 electrobun 锁定的版本下载。
$cefVersion = "147.0.10%2Bgd58e84d%2Bchromium-147.0.7727.118"
if (!(Test-Path (Join-Path $vendors "cef/CMakeLists.txt"))) {
  $archive = Join-Path $vendors "cef_temp.tar.bz2"
  if (!(Test-Path $archive)) {
    curl -fL "https://cef-builds.spotifycdn.com/cef_binary_${cefVersion}_windows64_minimal.tar.bz2" -o $archive
    if ($LASTEXITCODE) { throw "CEF 下载失败" }
  }
  $staging = Join-Path $vendors "cef_temp"
  New-Item -ItemType Directory -Force $staging | Out-Null
  # Windows 自带 tar 支持 bz2；解出单一顶层目录后并入 vendors/cef。
  tar -xjf $archive -C $staging
  $top = (Get-ChildItem $staging -Directory | Select-Object -First 1).FullName
  New-Item -ItemType Directory -Force (Join-Path $vendors "cef") | Out-Null
  Copy-Item -Path (Join-Path $top "*") -Destination (Join-Path $vendors "cef") -Recurse -Force
  Remove-Item -Recurse -Force $staging
  Remove-Item -Force $archive
}

# CEF C++ 包装库。仅构建 libcef_dll_wrapper 一个目标。
# 用 Ninja 单配置生成器：本机 VS 装在自定义路径且未注册组件元数据，
# VS 生成器会找不到实例；vcvarsall 环境里 Ninja 直接用 PATH 中的 cl。
$wrapperLib = Join-Path $vendors "cef/build/libcef_dll_wrapper/libcef_dll_wrapper.lib"
if (!(Test-Path $wrapperLib)) {
  $vcvars = Join-Path $vsPath "VC/Auxiliary/Build/vcvarsall.bat"
  $build = Join-Path $vendors "cef/build"
  New-Item -ItemType Directory -Force $build | Out-Null
  # CEF_USE_SANDBOX=OFF 与 electrobun 官方构建一致，避免额外依赖。
  cmd /c "call `"$vcvars`" x64 >nul && cmake -G Ninja -DCEF_USE_SANDBOX=OFF -DCMAKE_BUILD_TYPE=Release -S `"$vendors\cef`" -B `"$build`""
  if ($LASTEXITCODE) { throw "CEF cmake 配置失败" }
  cmd /c "call `"$vcvars`" x64 >nul && cmake --build `"$build`" --target libcef_dll_wrapper"
  if ($LASTEXITCODE) { throw "libcef_dll_wrapper 构建失败" }
}

# WebView2 SDK。nuget 解包目录带版本号，统一改成构建命令期望的名字。
$webview2 = Join-Path $vendors "webview2/Microsoft.Web.WebView2"
if (!(Test-Path (Join-Path $webview2 "build/native/include/WebView2.h"))) {
  New-Item -ItemType Directory -Force (Join-Path $vendors "nuget") | Out-Null
  $nuget = Join-Path $vendors "nuget/nuget.exe"
  if (!(Test-Path $nuget)) {
    curl -fL -o $nuget https://dist.nuget.org/win-x86-commandline/latest/nuget.exe
    if ($LASTEXITCODE) { throw "nuget 下载失败" }
  }
  & $nuget install Microsoft.Web.WebView2 -OutputDirectory (Join-Path $vendors "webview2") -NonInteractive | Out-Null
  if ($LASTEXITCODE) { throw "WebView2 包安装失败" }
  $packed = Get-ChildItem (Join-Path $vendors "webview2") -Directory |
    Where-Object Name -like "Microsoft.Web.WebView2.*" | Select-Object -First 1
  Rename-Item $packed.FullName "Microsoft.Web.WebView2"
}

# Dawn 头与导入库。仅用于链接符号，运行时按需延迟加载。
$wgpuLib = Join-Path $vendors "wgpu/win-x64/lib/webgpu_dawn.lib"
if (!(Test-Path $wgpuLib)) {
  $archive = Join-Path $vendors "electrobun-dawn-temp.tar.gz"
  curl -fL "https://github.com/blackboardsh/electrobun-dawn/releases/download/v0.2.3/electrobun-dawn-win32-x64.tar.gz" -o $archive
  if ($LASTEXITCODE) { throw "electrobun-dawn 下载失败" }
  $staging = Join-Path $vendors "electrobun-dawn-extract"
  New-Item -ItemType Directory -Force $staging | Out-Null
  tar -xzf $archive -C $staging
  New-Item -ItemType Directory -Force (Join-Path $vendors "wgpu") | Out-Null
  Move-Item (Join-Path $staging "win32-x64") (Join-Path $vendors "wgpu/win-x64")
  Remove-Item -Recurse -Force $staging, $archive
}

# 用官方构建命令编译补丁后的源码。命令与 v1.18.1 build.ts 保持一致，
# 仅把相对路径换成绝对路径，vendor 目录布局也与之对齐。
$out = Join-Path $pkg "src/native/win/build"
New-Item -ItemType Directory -Force $out | Out-Null
$bat = @(
  "@echo off",
  'call "' + (Join-Path $vsPath "VC/Auxiliary/Build/vcvarsall.bat") + '" x64'
)
# vswhere 在无 VS 实例时会写空文件，届时 vcvarsall 路径为空即报错退出。
$bat += @(
  'cl /nologo /c /EHsc /std:c++20 /DNOMINMAX /MT',
  '  /I"' + (Join-Path $webview2 "build/native/include") + '"',
  '  /I"' + (Join-Path $vendors "cef") + '"',
  '  /I"' + (Join-Path $vendors "wgpu/win-x64/include") + '"',
  "  /D_USRDLL /D_WINDLL",
  '  /Fo"' + (Join-Path $out "nativeWrapper.obj") + '"',
  '  "' + (Join-Path $pkg "src/native/win/nativeWrapper.cpp") + '"',
  'if errorlevel 1 exit /b 1',
  'link /nologo /DLL /OUT:"' + (Join-Path $out "libNativeWrapper.dll") + '"',
  "  user32.lib ole32.lib shell32.lib shlwapi.lib advapi32.lib dcomp.lib d2d1.lib d3d12.lib kernel32.lib comctl32.lib",
  '  "' + $wgpuLib + '"',
  '  "' + (Join-Path $webview2 "build/native/x64/WebView2LoaderStatic.lib") + '"',
  '  "' + (Join-Path $vendors "cef/Release/libcef.lib") + '"',
  '  "' + $wrapperLib + '"',
  "  delayimp.lib /DELAYLOAD:libcef.dll /DELAYLOAD:webgpu_dawn.dll libcmt.lib",
  '  /IMPLIB:"' + (Join-Path $out "libNativeWrapper.lib") + '"',
  '  "' + (Join-Path $out "nativeWrapper.obj") + '"',
  "if errorlevel 1 exit /b 1"
)
$batFile = Join-Path $pkg "temp_build_cmd.bat"
$bat | Set-Content -Encoding ascii $batFile
try {
  cmd /c "`"$batFile`""
  if ($LASTEXITCODE) { throw "MSVC 编译或链接失败" }
} finally {
  Remove-Item -Force $batFile -ErrorAction SilentlyContinue
}

$dll = Join-Path $out "libNativeWrapper.dll"
if (!(Test-Path $dll)) { throw "未产出 DLL：$dll" }

# 校验导入表确实改用了 Unicode 菜单入口，避免拿到旧产物。
# 按字节搜 ASCII 名称，不依赖外部 strings 工具。
$bytes = [IO.File]::ReadAllBytes($dll)
$needle = [Text.Encoding]::ASCII.GetBytes("AppendMenuW")
$found = $false
for ($i = 0; $i -le $bytes.Length - $needle.Length; $i++) {
  $hit = $true
  for ($j = 0; $j -lt $needle.Length; $j++) {
    if ($bytes[$i + $j] -ne $needle[$j]) { $hit = $false; break }
  }
  if ($hit) { $found = $true; break }
}
if (!$found) { throw "导入表未发现 AppendMenuW，产物可疑" }

if ($Install) {
  $target = Join-Path $arcRoot "node_modules/electrobun/dist-win-x64/libNativeWrapper.dll"
  Copy-Item $dll $target -Force
  Write-Host "已替换 $target"
  Write-Host "打包产物需重跑 bun run build 才会带上补丁 DLL。"
} else {
  Write-Host "补丁 DLL 就绪：$dll"
  Write-Host "加 -Install 可复制到 node_modules。"
}
