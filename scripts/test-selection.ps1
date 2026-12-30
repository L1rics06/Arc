# 使用程序中的真实工具栏和合成位图，不显示窗口，不调用桌面采样或系统输入。
param([string]$Executable = ".lab/QuickSelection.exe")
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Drawing
$assembly = [Reflection.Assembly]::LoadFrom((Resolve-Path $Executable).Path)
$type = $assembly.GetType("QuickSelection", $true)
$flags = [Reflection.BindingFlags]"Instance, NonPublic"

function Get-ArcField($name) {
  $type.GetField($name, $flags).GetValue($window)
}

function Invoke-ArcButton($name) {
  $button = $toolbar.FindName($name)
  if (!$button.IsEnabled) {
    throw "Disabled button $name"
  }
  $button.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
}

# 合成纯白图片，直接进入取图后的状态。跳过 ShowDialog 和 ReadArea。
function Set-ArcSample {
  $rect = [Windows.Rect]::new(100, 100, 120, 84)
  $pixels = [byte[]]::new(120 * 84 * 4)
  for ($i = 0; $i -lt $pixels.Length; $i++) {
    $pixels[$i] = 255
  }
  $image = [Windows.Media.Imaging.BitmapSource]::Create(
    120, 84, 96, 96, [Windows.Media.PixelFormats]::Bgra32, $null, $pixels, 480
  )
  $type.GetField("area", $flags).SetValue($window, $rect)
  $art.LoadPhoto($image, $rect, [Windows.Vector]::new(0, 0))
  $bounds = [Drawing.Rectangle]::new(0, 0, 1280, 800)
  $type.GetMethod("ShowTools", $flags).Invoke($window, @($bounds))
  if ($toolbar.Visibility -ne "Visible" -or $toolbar.DesiredSize.Width -lt 200) {
    throw "Missing toolbar"
  }
  if ([Windows.Controls.Canvas]::GetTop($toolbar) -lt $rect.Bottom) {
    throw "Toolbar overlaps the selected area"
  }
  if ($null -ne (Get-ArcField "result")) {
    throw "An image escaped before confirmation"
  }
}

foreach ($action in "Cancel", "Done", "Cover") {
  $window = [Activator]::CreateInstance($type, $true)
  $toolbar = Get-ArcField "toolbar"
  $art = Get-ArcField "art"
  if ($toolbar.Visibility -ne "Collapsed") {
    throw "Toolbar visible before selection"
  }
  Set-ArcSample

  if ($action -eq "Cancel") {
    Invoke-ArcButton "Again"
    if ($toolbar.Visibility -ne "Collapsed" -or $art.Visibility -ne "Collapsed") {
      throw "Reselect retained the previous selection"
    }
    Set-ArcSample
    Invoke-ArcButton "Cancel"
    if ($null -ne (Get-ArcField "result")) {
      throw "Cancel returned an image"
    }
    continue
  }

  if ($action -eq "Cover") {
    foreach ($tool in "Box", "Oval", "Arrow", "Pen", "Cover") {
      Invoke-ArcButton $tool
      $art.BeginMark([Windows.Point]::new(20, 20))
      $art.EndMark([Windows.Point]::new(80, 60))
      $type.GetMethod("UpdateTools", $flags).Invoke($window, $null)
      Invoke-ArcButton "Undo"
      if ($art.CanUndo -or !$art.CanRedo) {
        throw "Undo failed"
      }
    }
    Invoke-ArcButton "Redo"
    if (!$art.CanUndo -or $art.CanRedo) {
      throw "Redo failed"
    }
  }

  $art.Measure([Windows.Size]::new(120, 84))
  $art.Arrange([Windows.Rect]::new(0, 0, 120, 84))
  Invoke-ArcButton "Done"
  $stream = [IO.MemoryStream]::new([byte[]](Get-ArcField "result"))
  try {
    $decoder = [Windows.Media.Imaging.PngBitmapDecoder]::new(
      $stream, [Windows.Media.Imaging.BitmapCreateOptions]::None, [Windows.Media.Imaging.BitmapCacheOption]::OnLoad
    )
    $photo = $decoder.Frames[0]
    if ($photo.PixelWidth -ne 120 -or $photo.PixelHeight -ne 84) {
      throw "Unexpected image size"
    }
    $pixel = [byte[]]::new(4)
    $photo.CopyPixels([Windows.Int32Rect]::new(40, 40, 1, 1), $pixel, 4, 0)
    $expected = if ($action -eq "Cover") { "24,19,17,255" } else { "255,255,255,255" }
    if (($pixel -join ",") -ne $expected) {
      throw "Unexpected output pixel for $action ($pixel)"
    }
  } finally {
    $stream.Dispose()
  }
}
Write-Output "Toolbar, reselect, cancel, annotations, undo/redo, PNG and cover OK"
