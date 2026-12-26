#requires -Version 7.2
param(
  [ValidateSet("empty","tray","cordis","save","restore","panel","overlay","native","cold")]
  [string[]]$Modes = @("empty","tray","cordis","save","restore","panel"),
  [int]$Warmup = 120, [int]$Seconds = 600, [int]$Rounds = 3,
  [int]$HoldMs = 3000, [int]$IntervalMs = 1000,
  [switch]$IsolateBuild
)
$ErrorActionPreference = "Stop"
if ($Seconds -lt 1 -or $Rounds -lt 1 -or $Warmup -lt 0 -or $IntervalMs -lt 50 -or $HoldMs -lt 500) { throw "Invalid sampling window" }
$root = Split-Path $PSScriptRoot
$bin = (Get-ChildItem "$root/.lab/release" -Filter launcher.exe -Recurse | Select-Object -First 1).DirectoryName
if (!$bin) { throw "Run bun run build first" }
if (!("ArcMeter" -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.Collections.Generic;

public static class ArcMeter {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct Entry {
    public uint size, usage, pid;
    public UIntPtr heap;
    public uint module, threads, parent;
    public int priority;
    public uint flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string exe;
  }
  [DllImport("kernel32")] static extern IntPtr CreateToolhelp32Snapshot(uint flags,uint pid);
  [DllImport("kernel32")] static extern bool Process32FirstW(IntPtr snap,ref Entry entry);
  [DllImport("kernel32")] static extern bool Process32NextW(IntPtr snap,ref Entry entry);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr obj);
  [DllImport("psapi")] static extern bool GetProcessMemoryInfo(IntPtr h,[Out] ulong[] counters,int size);
  [DllImport("user32")] public static extern uint GetDpiForSystem();
  public static int[] Family(int root) {
    var snap=CreateToolhelp32Snapshot(2,0);
    if(snap.ToInt64()==-1) throw new Exception("snapshot failed");
    var tree=new Dictionary<int,int>();
    try {
      var e=new Entry{size=(uint)Marshal.SizeOf(typeof(Entry))};
      if(!Process32FirstW(snap,ref e)) throw new Exception("snapshot empty");
      do {tree[(int)e.pid]=(int)e.parent;} while(Process32NextW(snap,ref e));
    } finally {CloseHandle(snap);}
    var ids=new HashSet<int>{root};
    int count;
    do {
      count=ids.Count;
      foreach(var pair in tree) if(ids.Contains(pair.Value)) ids.Add(pair.Key);
    } while(count!=ids.Count);
    return new List<int>(ids).ToArray();
  }
  public static ulong[] Memory(Process p) {
    var m=new ulong[12];
    if(!GetProcessMemoryInfo(p.Handle,m,96) || m[10]==0) throw new Exception("PrivateWorkingSetSize unavailable");
    return m;
  }
}
'@
}
$folder = Join-Path $root (".lab/run-" + (Get-Date -Format "yyyyMMdd-HHmmss-fff"))
New-Item -ItemType Directory $folder | Out-Null
$folder
if ($IsolateBuild) {
  Copy-Item -LiteralPath (Split-Path $bin) -Destination "$folder/ArcLab" -Recurse
  $bin = "$folder/ArcLab/bin"
  if ("native" -in $Modes -or "cold" -in $Modes) {
    Copy-Item -LiteralPath "$root/native/target/release/arc-standby.exe" -Destination "$bin/arc-standby.exe"
  }
}
@{
  os = [Environment]::OSVersion.VersionString
  cpu = (Get-CimInstance Win32_Processor).Name
  cores = [Environment]::ProcessorCount
  dpi = [ArcMeter]::GetDpiForSystem()
  power = (powercfg /getactivescheme)
  webview = (Get-ChildItem "C:/Program Files (x86)/Microsoft/EdgeWebView/Application" -Directory -ErrorAction Ignore).Name -match '^\d'
  warmup = $Warmup
  seconds = $Seconds
  intervalMs = $IntervalMs
  rounds = $Rounds
  modes = $Modes
  holdMs = $HoldMs
} | ConvertTo-Json | Set-Content "$folder/environment.json"

foreach ($round in 1..$Rounds) {
  foreach ($mode in $Modes) {
    $dir = (New-Item -ItemType Directory "$folder/$round/$mode" -Force).FullName
    $empty = $mode -eq "empty"
    $baseline = $mode -in "empty","tray","cordis","native"
    $exe = if ($empty) { "$bin/bun.exe" } elseif ($mode -in "native","cold") { "$root/native/target/release/arc-standby.exe" } else { "$bin/launcher.exe" }
    if ($IsolateBuild -and $mode -in "native","cold") { $exe = "$bin/arc-standby.exe" }
    $info = [Diagnostics.ProcessStartInfo]::new($exe)
    $info.WorkingDirectory = $bin
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    if ($empty) { $info.ArgumentList.Add("$root/src/experiments/empty.ts") }
    $info.Environment["ARC_LAB_DIR"] = $dir
    $info.Environment["ARC_LAB_MODE"] = $mode
    $info.Environment["ARC_LAB_HOLD"] = "$HoldMs"
    $duration = if ($baseline) { ($Warmup + $Seconds + 1)*1000 } else { $HoldMs }
    $info.Environment["ARC_LAB_DURATION"] = "$duration"
    $process = [Diagnostics.Process]::Start($info)
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $next = 0
    $writer = [IO.StreamWriter]::new("$dir/processes.csv")
    $writer.AutoFlush = $true
    $writer.WriteLine("time,elapsed,pid,name,privateWS,totalWS,commit,handles,cpuTicks")
    try {
      while (!$process.HasExited) {
        if (Test-Path -LiteralPath "$folder/STOP") { throw "Stopped by request" }
        $elapsed = $clock.ElapsedMilliseconds
        if ($empty -and $elapsed -ge $duration) { break }
        if ($elapsed -gt $duration + 15*$HoldMs + 15000) { throw "Timeout $mode" }
        $time = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        foreach ($id in [ArcMeter]::Family($process.Id)) {
          try { $p = [Diagnostics.Process]::GetProcessById($id) } catch { continue }
          try {
            $m = [ArcMeter]::Memory($p)
            $writer.WriteLine((@($time,$elapsed,$id,$p.ProcessName,$m[10],$m[2],$m[9],$p.HandleCount,$p.TotalProcessorTime.Ticks) -join ","))
          } catch { if (!$p.HasExited) { throw } } finally { $p.Dispose() }
        }
        $next += $IntervalMs
        $wait = $next - $clock.ElapsedMilliseconds
        if ($wait -gt 0) { [void]$process.WaitForExit([int]$wait) }
      }
      if (!$empty) {
        $events = Get-Content "$dir/events.jsonl" | ForEach-Object { ConvertFrom-Json $_ }
        if ($process.ExitCode -ne 0 -or "error" -in $events.event -or "exit" -notin $events.event) { throw "Failure in $dir, exit $($process.ExitCode)" }
      }
      "$round $mode OK"
    } finally {
      $writer.Dispose()
      if (!$process.HasExited) { $process.Kill($true); $process.WaitForExit() }
      $process.Dispose()
    }
  }
}
