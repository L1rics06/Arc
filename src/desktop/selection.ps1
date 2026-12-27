# 独立 STA 进程只在拖动结束后读取选区，图片通过匿名管道返回宿主。
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ArcSelection {
  [DllImport("user32.dll")]
  public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("dwmapi.dll")]
  public static extern int DwmFlush();
}
"@

# 使用物理像素坐标，避免多屏缩放时截取到选框外的内容。
[void][ArcSelection]::SetThreadDpiAwarenessContext([IntPtr](-4))
$form = New-Object Windows.Forms.Form
$form.Text = "Arc selection"
$form.FormBorderStyle = "None"
$form.StartPosition = "Manual"
$form.AutoScaleMode = "None"
$form.Bounds = [Windows.Forms.SystemInformation]::VirtualScreen
$form.BackColor = [Drawing.Color]::Black
$form.Opacity = 0.27
$form.TopMost = $true
$form.ShowInTaskbar = $false
$form.Cursor = [Windows.Forms.Cursors]::Cross
$form.KeyPreview = $true
$script:anchor = $null
$script:selection = $null

# 允许向任意方向拖动，只保留当前显示区域中的矩形。
function Get-ArcSelection([Drawing.Point]$point) {
  $rect = [Drawing.Rectangle]::FromLTRB(
    [Math]::Min($point.X, $script:anchor.X),
    [Math]::Min($point.Y, $script:anchor.Y),
    [Math]::Max($point.X, $script:anchor.X),
    [Math]::Max($point.Y, $script:anchor.Y)
  )
  return [Drawing.Rectangle]::Intersect($rect, $form.ClientRectangle)
}

$form.Add_Shown({ $form.Activate() })
$form.Add_KeyDown({
  if ($_.KeyCode -eq "Escape") {
    $form.Close()
  }
})
$form.Add_MouseDown({
  if ($_.Button -eq "Left") {
    $script:anchor = $_.Location
    $form.Capture = $true
  } else {
    $form.Close()
  }
})
$form.Add_Paint({
  if ($null -ne $script:anchor) {
    $point = $form.PointToClient([Windows.Forms.Cursor]::Position)
    $_.Graphics.FillRectangle([Drawing.Brushes]::White, (Get-ArcSelection $point))
  }
})
$form.Add_MouseMove({
  if ($null -ne $script:anchor) {
    $form.Invalidate()
  }
})
$form.Add_MouseUp({
  if ($null -ne $script:anchor -and $_.Button -eq "Left") {
    $rect = Get-ArcSelection $_.Location
    if ($rect.Width -ge 3 -and $rect.Height -ge 3) {
      $script:selection = $form.RectangleToScreen($rect)
    }
    $form.Close()
  }
})

try {
  [void]$form.ShowDialog()
} finally {
  $form.Dispose()
}

if ($null -eq $script:selection) {
  exit 0
}
$area = $script:selection
if ($area.Width * $area.Height -gt 12000000) {
  exit 2
}

# 等待合成器移除遮罩。只复制用户选择的区域，不写文件和剪贴板。
[void][ArcSelection]::DwmFlush()
$bitmap = New-Object Drawing.Bitmap($area.Width, $area.Height)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
$png = New-Object IO.MemoryStream
try {
  $graphics.CopyFromScreen($area.Location, [Drawing.Point]::Empty, $area.Size)
  $bitmap.Save($png, [Drawing.Imaging.ImageFormat]::Png)
  if ($png.Length -gt 4MB) {
    exit 2
  }
  $png.WriteTo([Console]::OpenStandardOutput())
} finally {
  $png.Dispose()
  $graphics.Dispose()
  $bitmap.Dispose()
}
