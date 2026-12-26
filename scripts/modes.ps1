# Windows PowerShell 5.1. Synthetic data only. No screen capture or system hooks.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing,System.Runtime.WindowsRuntime
[void][Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime]
[void][Windows.Globalization.Language,Windows.Foundation,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Length -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation' + [char]96 + '1'
} | Select-Object -First 1
function Measure-ArcMode([string]$name, [scriptblock]$work) {
  $proc = [Diagnostics.Process]::GetCurrentProcess()
  $watch = [Diagnostics.Stopwatch]::StartNew()
  $start = $proc.TotalProcessorTime.TotalMilliseconds
  $before = $proc.WorkingSet64
  try {
    & $work
    $proc.Refresh()
    [pscustomobject]@{ mode=$name; ms=$watch.ElapsedMilliseconds
      cpuMs=$proc.TotalProcessorTime.TotalMilliseconds-$start
      beforeWS=$before; afterWS=$proc.WorkingSet64 }
  } finally { $proc.Dispose() }
}
$sample = '{"kind":"meeting","time":"15:30","project":"fixture"}'
$rows = @(
  Measure-ArcMode off { Start-Sleep -Milliseconds 1000 }
  Measure-ArcMode event {
    $bus = [Collections.Generic.Queue[string]]::new()
    foreach ($i in 1..100) { $bus.Enqueue($sample); [void]$bus.Dequeue() }
  }
  Measure-ArcMode structured {
    foreach ($i in 1..100) {
      if ((ConvertFrom-Json $sample).time -ne "15:30") { throw "invalid time" }
    }
  }
  Measure-ArcMode ocr {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new("en-US"))
    if (!$engine) { throw "English OCR unavailable" }
    $image = [Drawing.Bitmap]::new(480,100)
    $g = [Drawing.Graphics]::FromImage($image)
    $font = [Drawing.Font]::new("Arial",36)
    try {
      $g.Clear([Drawing.Color]::White)
      $g.DrawString("MEETING 1530",$font,[Drawing.Brushes]::Black,8,8)
      $bits = $image.LockBits([Drawing.Rectangle]::new(0,0,480,100),"ReadOnly","Format32bppArgb")
      $bytes = [byte[]]::new(480*100*4)
      try { [Runtime.InteropServices.Marshal]::Copy($bits.Scan0,$bytes,0,$bytes.Length) }
      finally { $image.UnlockBits($bits) }
      $buffer = [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::AsBuffer($bytes)
      $frame = [Windows.Graphics.Imaging.SoftwareBitmap]::CreateCopyFromBuffer($buffer,87,480,100)
      try {
        $task = $asTask.MakeGenericMethod([Windows.Media.Ocr.OcrResult]).Invoke($null,@($engine.RecognizeAsync($frame)))
        if (!$task.Wait(5000) -or $task.Result.Text -notmatch '1530') { throw "OCR mismatch" }
        # Simulated lock or revocation while a second recognition is in flight.
        $ticket = [Threading.CancellationTokenSource]::new()
        try {
          $pending = $asTask.MakeGenericMethod([Windows.Media.Ocr.OcrResult]).Invoke($null,@($engine.RecognizeAsync($frame)))
          $ticket.Cancel()
          if (!$pending.Wait(5000)) { throw "late result timeout" }
          $accepted = if (!$ticket.IsCancellationRequested) { $pending.Result.Text }
          if ($accepted) { throw "late result after revocation" }
        } finally { $ticket.Dispose() }
      } finally { $frame.Dispose() }
    } finally { $font.Dispose(); $g.Dispose(); $image.Dispose() }
  }
  Measure-ArcMode sprite {
    $canvas = [Drawing.Bitmap]::new(128,128)
    $g = [Drawing.Graphics]::FromImage($canvas)
    try {
      foreach ($i in 1..8) {
        $g.Clear([Drawing.Color]::Transparent)
        $g.FillEllipse([Drawing.Brushes]::Teal,16,16+$i,80,80)
        Start-Sleep -Milliseconds 250
      }
    } finally { $g.Dispose(); $canvas.Dispose() }
  }
)
$rows | ConvertTo-Json
