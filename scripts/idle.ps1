#requires -Version 7.2
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot
$run = $null
& "$PSScriptRoot/measure.ps1" -Modes empty,tray,cordis,native -IsolateBuild | ForEach-Object {
  if (!$run) { $run = $_ }
  Write-Output $_
}
& bun "$root/scripts/report.ts" $run --verify
if ($LASTEXITCODE) { throw "Missing idle measurements" }
