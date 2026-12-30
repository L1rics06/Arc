# 当前进程只做一次主显示器截取，无窗口无交互，PNG 字节经标准输出交给宿主。
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ArcPrimary {
  [DllImport("user32.dll")]
  public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}
"@

# 按比例缩小，尺寸向下取整，避免四舍五入后超出 1200 万像素。
function New-ArcScaled([Drawing.Bitmap]$bitmap, [double]$scale) {
  $w = [Math]::Max(1, [int][Math]::Floor($bitmap.Width * $scale))
  $h = [Math]::Max(1, [int][Math]::Floor($bitmap.Height * $scale))
  $scaled = [Drawing.Bitmap]::new($w, $h, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
  try {
    $graphics = [Drawing.Graphics]::FromImage($scaled)
    try {
      $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $graphics.DrawImage($bitmap, [Drawing.Rectangle]::new(0, 0, $w, $h))
    } finally {
      $graphics.Dispose()
    }
    return $scaled
  } catch {
    $scaled.Dispose()
    throw
  }
}

# 用物理像素读取主屏，仅在用户确认后采一帧。
[void][ArcPrimary]::SetThreadDpiAwarenessContext([IntPtr](-4))
$screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds
$current = [Drawing.Bitmap]::new($screen.Width, $screen.Height, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
try {
  $graphics = [Drawing.Graphics]::FromImage($current)
  try {
    $graphics.CopyFromScreen($screen.X, $screen.Y, 0, 0, $current.Size)
  } finally {
    $graphics.Dispose()
  }

  $pixels = [double]$current.Width * $current.Height
  if ($pixels -gt 12000000) {
    $smaller = New-ArcScaled $current ([Math]::Sqrt(12000000 / $pixels))
    $current.Dispose()
    $current = $smaller
  }

  while ($true) {
    $png = [IO.MemoryStream]::new()
    try {
      $current.Save($png, [Drawing.Imaging.ImageFormat]::Png)
      if ($png.Length -le 4MB) {
        # 直接写流，避免 PowerShell 管道将数百万字节逐个装箱。
        $png.WriteTo([Console]::OpenStandardOutput())
        break
      }
      $scale = [Math]::Min(0.9, [Math]::Sqrt(4MB / $png.Length))
    } finally {
      $png.Dispose()
    }

    $smaller = New-ArcScaled $current $scale
    $current.Dispose()
    $current = $smaller
  }
} finally {
  $current.Dispose()
}
