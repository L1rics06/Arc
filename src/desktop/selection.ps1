# 当前进程只负责一次用户选区。遮罩是透明合成层，选区外的桌面不进入位图。
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Drawing, System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ArcSelection {
  [DllImport("user32.dll")]
  public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")]
  public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
  [DllImport("dwmapi.dll")]
  public static extern int DwmFlush();
  [DllImport("gdi32.dll")]
  public static extern bool DeleteObject(IntPtr bitmap);
}
"@

[void][ArcSelection]::SetThreadDpiAwarenessContext([IntPtr](-4))
$desktop = [Windows.Forms.SystemInformation]::VirtualScreen
$window = [Windows.Window]::new()
$window.Title = "Arc selection"
$window.WindowStyle = "None"
$window.ResizeMode = "NoResize"
$window.AllowsTransparency = $true
$window.Background = "Transparent"
$window.ShowInTaskbar = $false
$window.Topmost = $true
$window.Cursor = "Cross"
$window.WindowStartupLocation = "Manual"

# 固定画布以物理像素为单位，只有工具栏跟随系统缩放。负原点仅在读屏时换算。
$root = [Windows.Controls.Canvas]::new()
$window.Content = $root
$surface = [Windows.Controls.Canvas]::new()
$surface.Width = $desktop.Width
$surface.Height = $desktop.Height
[void]$root.Children.Add($surface)
$bounds = [Windows.Rect]::new(0, 0, $desktop.Width, $desktop.Height)
$outer = [Windows.Media.RectangleGeometry]::new($bounds)
$hole = [Windows.Media.RectangleGeometry]::new()
$shade = [Windows.Shapes.Path]::new()
$shade.Fill = "#66070C15"
$shade.Data = [Windows.Media.CombinedGeometry]::new("Exclude", $outer, $hole)
[void]$surface.Children.Add($shade)

# 把屏幕偏移放在外层，内部画布保持局部原点，导出时不会重复平移。
$layer = [Windows.Controls.Canvas]::new()
[void]$surface.Children.Add($layer)
$art = [Windows.Controls.Canvas]::new()
$art.ClipToBounds = $true
$art.Visibility = "Collapsed"
[void]$layer.Children.Add($art)
$edge = [Windows.Shapes.Rectangle]::new()
$edge.Stroke = "#71CCFF"
$edge.StrokeThickness = 2
$edge.IsHitTestVisible = $false
$edge.Visibility = "Collapsed"
[void]$surface.Children.Add($edge)

# 工具栏与标注画布是同级元素，生成 PNG 时不会把按钮、选框或尺寸标签画进图片。
$toolbar = [Windows.Markup.XamlReader]::Parse(@'
<Border xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Background="#FA191C24" BorderBrush="#42FFFFFF" BorderThickness="1"
        CornerRadius="16" Padding="6" Cursor="Arrow" Visibility="Collapsed">
  <Border.Resources>
    <Style TargetType="Button">
      <Setter Property="Foreground" Value="#F4F6FC"/>
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="Height" Value="32"/>
      <Setter Property="MinWidth" Value="35"/>
      <Setter Property="Margin" Value="1,0"/>
      <Setter Property="Padding" Value="8,0"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Focusable" Value="False"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border Name="Tile" Background="{TemplateBinding Background}" CornerRadius="10"
                    Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="Tile" Property="Opacity" Value=".72"/>
              </Trigger>
              <Trigger Property="IsPressed" Value="True">
                <Setter TargetName="Tile" Property="Opacity" Value=".45"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter TargetName="Tile" Property="Opacity" Value=".32"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="Path">
      <Setter Property="Stroke" Value="#F0F4FF"/>
      <Setter Property="StrokeThickness" Value="1.6"/>
      <Setter Property="StrokeLineJoin" Value="Round"/>
      <Setter Property="StrokeStartLineCap" Value="Round"/>
      <Setter Property="StrokeEndLineCap" Value="Round"/>
      <Setter Property="Width" Value="20"/>
      <Setter Property="Height" Value="20"/>
    </Style>
  </Border.Resources>
  <WrapPanel>
    <Button Name="Box" ToolTip="矩形 (R)"><Path Data="M2,4 H18 V16 H2 Z"/></Button>
    <Button Name="Oval" ToolTip="椭圆 (O)"><Path Data="M2,10 A8,6 0 1 0 18,10 A8,6 0 1 0 2,10"/></Button>
    <Button Name="Arrow" ToolTip="箭头 (A)"><Path Data="M3,17 L17,3 M7,3 H17 V13"/></Button>
    <Button Name="Pen" ToolTip="画笔 (P)"><Path Data="M3,17 L4,12 L14,2 L18,6 L8,16 Z M12,4 L16,8"/></Button>
    <Button Name="Cover" ToolTip="实色遮挡 (B)"><Path Fill="#E5EBF9" Data="M2,4 H18 V16 H2 Z"/></Button>
    <Button Name="Color" ToolTip="切换颜色 (C)"><Ellipse Name="Swatch" Width="15" Height="15" Stroke="#66FFFFFF"/></Button>
    <Button Name="Weight" ToolTip="切换粗细 (W)"><Ellipse Name="Dot" Width="5" Height="5" Fill="White"/></Button>
    <Rectangle Fill="#30FFFFFF" Width="1" Height="18" Margin="5,0"/>
    <Button Name="Undo" ToolTip="撤销 (Ctrl+Z)"><Path Data="M8,4 L3,9 L8,14 M4,9 H12 Q17,9 17,14 V16"/></Button>
    <Button Name="Redo" ToolTip="重做 (Ctrl+Y)"><Path Data="M12,4 L17,9 L12,14 M16,9 H8 Q3,9 3,14 V16"/></Button>
    <Button Name="Again" ToolTip="放弃当前标注并重新框选 (Tab)" Content="重选"/>
    <Button Name="Cancel" ToolTip="取消 (Esc)"><Path Data="M4,4 L16,16 M16,4 L4,16"/></Button>
    <Button Name="Done" ToolTip="添加到输入框 (Enter)" Background="#9BD9FF"
            Foreground="#0D2133" FontWeight="SemiBold" Padding="13,0" Content="完成"/>
  </WrapPanel>
</Border>
'@)
[void]$surface.Children.Add($toolbar)
$badge = [Windows.Controls.Border]::new()
$badge.Background = "#ED191C24"
$badge.Padding = [Windows.Thickness]::new(10, 4, 10, 4)
$badge.CornerRadius = [Windows.CornerRadius]::new(8)
$badge.IsHitTestVisible = $false
$badge.Visibility = "Collapsed"
$size = [Windows.Controls.TextBlock]::new()
$size.Foreground = "White"
$badge.Child = $size
[void]$surface.Children.Add($badge)

$state = @{
  Mode = "Box"
  Colors = @("#FF555B", "#FFCA42", "#51DAC1", "#49A9FF", "#FFFFFF", "#111318")
  Color = 0
  Weight = 0
  Widths = @(3, 6, 10)
  Scale = 1
  Start = $null
  Area = $null
  Drawing = $null
  Redo = [Collections.Stack]::new()
  Result = $null
  Loading = $false
}
$tools = @("Box", "Oval", "Arrow", "Pen", "Cover")

function Set-ArcPosition($control, $x, $y) {
  [Windows.Controls.Canvas]::SetLeft($control, $x)
  [Windows.Controls.Canvas]::SetTop($control, $y)
}

# 选区和标注均限制在当前画布内。反向拖动时 Rectangle 自动规范两个端点。
function Get-ArcPoint($event, $canvas) {
  $p = $event.GetPosition($canvas)
  $x = [Math]::Round([Math]::Max(0.0, [Math]::Min($canvas.Width, $p.X)))
  $y = [Math]::Round([Math]::Max(0.0, [Math]::Min($canvas.Height, $p.Y)))
  return [Windows.Point]::new($x, $y)
}

function Update-ArcTools {
  foreach ($name in $tools) {
    $button = $toolbar.FindName($name)
    $button.Background = if ($state.Mode -eq $name) { "#425A78" } else { "Transparent" }
  }
  $toolbar.FindName("Swatch").Fill = $state.Colors[$state.Color]
  $dot = $toolbar.FindName("Dot")
  $dot.Width = $dot.Height = $state.Widths[$state.Weight] + 2
  $toolbar.FindName("Undo").IsEnabled = $art.Children.Count -gt 1
  $toolbar.FindName("Redo").IsEnabled = $state.Redo.Count -gt 0
}

# 只刷新透明孔洞和外圈，不擦除或重画整个屏幕。
function Show-ArcBounds([Windows.Rect]$area) {
  $hole.Rect = $area
  $edge.Width = $area.Width + 4
  $edge.Height = $area.Height + 4
  Set-ArcPosition $edge ($area.X - 2) ($area.Y - 2)
  $edge.Visibility = "Visible"
  $size.Text = "{0} × {1}" -f $area.Width, $area.Height
  Set-ArcPosition $badge $area.X ([Math]::Max(0.0, $area.Y - 31 * $state.Scale))
  $badge.Visibility = "Visible"
}

# 让工具栏跟随选区落在松手所在的显示器，底部空间不足时翻到上方。
function Show-ArcTools {
  Update-ArcTools
  $monitor = [Windows.Forms.Screen]::FromPoint([Windows.Forms.Cursor]::Position).Bounds
  $scale = $state.Scale
  $toolbar.MaxWidth = $monitor.Width / $scale - 16
  $toolbar.Visibility = "Visible"
  $toolbar.Measure([Windows.Size]::new($monitor.Width, 500))
  $w = $toolbar.DesiredSize.Width
  $h = $toolbar.DesiredSize.Height
  $left = $monitor.X - $desktop.X
  $top = $monitor.Y - $desktop.Y
  $x = [Math]::Max([double]$left, [Math]::Min($state.Area.Right - $w, $left + $monitor.Width - $w))
  $y = $state.Area.Bottom + 8
  if ($y + $h -gt $top + $monitor.Height) {
    $y = $state.Area.Top - $h - 8
  }
  $y = [Math]::Max([double]$top, [Math]::Min($y, $top + $monitor.Height - $h))
  Set-ArcPosition $toolbar $x $y
}

# 松手后等合成器提交最后的透明选区，再只复制框内像素。控件与辅助线都在选区外。
function Read-ArcSelection {
  $area = $state.Area
  $w = [int]$area.Width
  $h = [int]$area.Height
  $bitmap = [Drawing.Bitmap]::new($w, $h, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  try {
    [void][ArcSelection]::DwmFlush()
    $graphics.CopyFromScreen(($desktop.Left + $area.X), ($desktop.Top + $area.Y), 0, 0, $bitmap.Size)
    $handle = $bitmap.GetHbitmap()
    try {
      $source = [Windows.Interop.Imaging]::CreateBitmapSourceFromHBitmap(
        $handle, [IntPtr]::Zero, [Windows.Int32Rect]::Empty, [Windows.Media.Imaging.BitmapSizeOptions]::FromEmptyOptions()
      )
      $source.Freeze()
    } finally {
      [void][ArcSelection]::DeleteObject($handle)
    }
  } finally {
    $graphics.Dispose()
    $bitmap.Dispose()
  }

  $art.Width = $w
  $art.Height = $h
  $layer.Width = $w
  $layer.Height = $h
  Set-ArcPosition $layer $area.X $area.Y
  $photo = [Windows.Controls.Image]::new()
  $photo.Source = $source
  $photo.Width = $w
  $photo.Height = $h
  $photo.Stretch = "Fill"
  [void]$art.Children.Add($photo)
  $art.Visibility = "Visible"
  $state.Loading = $false
  Show-ArcTools
}

function Start-ArcMark($point) {
  $mark = switch ($state.Mode) {
    "Pen" { [Windows.Shapes.Polyline]::new() }
    "Arrow" { [Windows.Shapes.Polyline]::new() }
    "Oval" { [Windows.Shapes.Ellipse]::new() }
    default { [Windows.Shapes.Rectangle]::new() }
  }
  $mark.Stroke = $state.Colors[$state.Color]
  $mark.StrokeThickness = $state.Widths[$state.Weight]
  $mark.StrokeLineJoin = "Round"
  $mark.StrokeStartLineCap = "Round"
  $mark.StrokeEndLineCap = "Round"
  if ($state.Mode -eq "Cover") {
    # 实色遮挡直接合成不透明像素，避免可逆的模糊或把原图作为另一层带出。
    $mark.Fill = "#111318"
    $mark.Stroke = "#111318"
  } elseif ($state.Mode -eq "Pen") {
    $mark.Points.Add($point)
  }
  [void]$art.Children.Add($mark)
  $state.Drawing = $mark
}

function Update-ArcMark($point) {
  $mark = $state.Drawing
  $start = $state.Start
  if ($state.Mode -eq "Pen") {
    $mark.Points.Add($point)
  } elseif ($state.Mode -eq "Arrow") {
    $dx = $point.X - $start.X
    $dy = $point.Y - $start.Y
    $angle = [Math]::Atan2($dy, $dx)
    $length = [Math]::Min([Math]::Sqrt($dx * $dx + $dy * $dy) / 2, 10 + $mark.StrokeThickness * 2)
    $mark.Points.Clear()
    $mark.Points.Add($start)
    $mark.Points.Add($point)
    foreach ($offset in @(-0.48, 0.48)) {
      $x = $point.X - $length * [Math]::Cos($angle + $offset)
      $y = $point.Y - $length * [Math]::Sin($angle + $offset)
      $mark.Points.Add([Windows.Point]::new($x, $y))
      $mark.Points.Add($point)
    }
  } else {
    $rect = [Windows.Rect]::new($start, $point)
    Set-ArcPosition $mark $rect.X $rect.Y
    $mark.Width = $rect.Width
    $mark.Height = $rect.Height
  }
}

# 输出扁平化 PNG。独立绘图层从原点开始，避免把负屏坐标或工具栏算进结果。
function Complete-ArcSelection {
  $art.UpdateLayout()
  $w = [int]$art.Width
  $h = [int]$art.Height
  $canvas = [Windows.Media.DrawingVisual]::new()
  $context = $canvas.RenderOpen()
  try {
    $brush = [Windows.Media.VisualBrush]::new($art)
    $brush.ViewboxUnits = "Absolute"
    $brush.Viewbox = [Windows.Rect]::new(0, 0, $w, $h)
    $context.DrawRectangle($brush, $null, $brush.Viewbox)
  } finally {
    $context.Close()
  }

  $pixels = [Windows.Media.Imaging.RenderTargetBitmap]::new($w, $h, 96, 96, [Windows.Media.PixelFormats]::Pbgra32)
  $pixels.Render($canvas)
  $encoder = [Windows.Media.Imaging.PngBitmapEncoder]::new()
  $encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($pixels))
  $png = [IO.MemoryStream]::new()
  try {
    $encoder.Save($png)
    if ($png.Length -gt 4MB) {
      $size.Text = "超过 4 MB，请重选较小区域"
      Set-ArcPosition $badge 16 16
      $badge.Visibility = "Visible"
      return
    }
    $state.Result = $png.ToArray()
  } finally {
    $png.Dispose()
  }
  $window.Close()
}

function Invoke-ArcTool($name) {
  if ($name -eq "Cancel") {
    $window.Close()
    return
  }
  if (!$state.Area -or $state.Loading -or $state.Start) {
    return
  }

  if ($name -in $tools) {
    $state.Mode = $name
  } elseif ($name -eq "Again") {
    $state.Area = $null
    $state.Redo.Clear()
    $art.Children.Clear()
    $hole.Rect = [Windows.Rect]::Empty
    $art.Visibility = $edge.Visibility = $toolbar.Visibility = $badge.Visibility = "Collapsed"
  } elseif ($name -eq "Undo" -and $art.Children.Count -gt 1) {
    $mark = $art.Children[$art.Children.Count - 1]
    $state.Redo.Push($mark)
    $art.Children.Remove($mark)
  } elseif ($name -eq "Redo" -and $state.Redo.Count) {
    [void]$art.Children.Add($state.Redo.Pop())
  } elseif ($name -eq "Color") {
    $state.Color = ($state.Color + 1) % $state.Colors.Length
  } elseif ($name -eq "Weight") {
    $state.Weight = ($state.Weight + 1) % $state.Widths.Length
  } elseif ($name -eq "Done") {
    Complete-ArcSelection
    return
  }
  Update-ArcTools
}

foreach ($button in $toolbar.Child.Children) {
  if ($button -is [Windows.Controls.Button]) {
    $button.Add_Click({ Invoke-ArcTool $this.Name })
  }
}
$keys = @{
  Escape = "Cancel"; Return = "Done"; Tab = "Again"
  R = "Box"; O = "Oval"; A = "Arrow"; P = "Pen"; B = "Cover"
  C = "Color"; W = "Weight"; Z = "Undo"; Y = "Redo"
}
$window.Add_PreviewKeyDown({
  $key = $_.Key.ToString()
  if ($keys.ContainsKey($key)) {
    $_.Handled = $true
    if ($key -notin "Z", "Y" -or [Windows.Input.Keyboard]::Modifiers -eq "Control") {
      Invoke-ArcTool $keys[$key]
    }
  }
})
$window.Add_MouseRightButtonDown({ $window.Close() })

$surface.Add_MouseLeftButtonDown({
  if ($state.Loading -or $toolbar.IsMouseOver) {
    return
  }
  if ($state.Area) {
    if (!$art.IsMouseOver) {
      return
    }
    $state.Start = Get-ArcPoint $_ $art
    Start-ArcMark $state.Start
  } else {
    $state.Start = Get-ArcPoint $_ $surface
  }
  [void]$surface.CaptureMouse()
})
$surface.Add_MouseMove({
  if (!$state.Start) {
    return
  }
  if ($state.Drawing) {
    Update-ArcMark (Get-ArcPoint $_ $art)
  } else {
    Show-ArcBounds ([Windows.Rect]::new($state.Start, (Get-ArcPoint $_ $surface)))
  }
})
$surface.Add_MouseLeftButtonUp({
  if (!$state.Start) {
    return
  }

  $surface.ReleaseMouseCapture()
  if ($state.Drawing) {
    $point = Get-ArcPoint $_ $art
    Update-ArcMark $point
    if ($point -eq $state.Start -and $state.Mode -ne "Pen") {
      $art.Children.Remove($state.Drawing)
    } else {
      $state.Redo.Clear()
    }
    $state.Drawing = $state.Start = $null
    Update-ArcTools
    return
  }

  $area = [Windows.Rect]::new($state.Start, (Get-ArcPoint $_ $surface))
  $state.Start = $null
  if ($area.Width -lt 3 -or $area.Height -lt 3 -or $area.Width * $area.Height -gt 12000000) {
    $hole.Rect = [Windows.Rect]::Empty
    $edge.Visibility = "Collapsed"
    $size.Text = "请重新框选，最多 1200 万像素"
    Set-ArcPosition $badge 16 16
    $badge.Visibility = "Visible"
    return
  }

  $state.Area = $area
  $state.Loading = $true
  Show-ArcBounds $area
  $badge.Visibility = "Collapsed"
  # 等待 WPF 处理优先级更高的布局与渲染，再同步 DWM。取图完成前保持鼠标捕获。
  [void]$surface.CaptureMouse()
  [void]$window.Dispatcher.InvokeAsync([Action]{
    try {
      Read-ArcSelection
    } catch {
      $state.Failed = $true
      $window.Close()
    } finally {
      $surface.ReleaseMouseCapture()
    }
  }, [Windows.Threading.DispatcherPriority]::ContextIdle)
})

$window.Add_SourceInitialized({
  $hwnd = [Windows.Interop.WindowInteropHelper]::new($window).Handle
  [void][ArcSelection]::SetWindowPos($hwnd, [IntPtr](-1), $desktop.X, $desktop.Y, $desktop.Width, $desktop.Height, 0)
  $transform = [Windows.PresentationSource]::FromVisual($window).CompositionTarget.TransformToDevice
  $state.Scale = $transform.M11
  $surface.RenderTransform = [Windows.Media.ScaleTransform]::new((1 / $transform.M11), (1 / $transform.M22))
  $toolbar.LayoutTransform = [Windows.Media.ScaleTransform]::new($transform.M11, $transform.M22)
  $badge.LayoutTransform = $toolbar.LayoutTransform
})
$window.Add_ContentRendered({ [void]$window.Activate() })
[void]$window.ShowDialog()
if ($state.Failed) {
  exit 1
}
if ($state.Result) {
  [Console]::OpenStandardOutput().Write($state.Result, 0, $state.Result.Length)
}
