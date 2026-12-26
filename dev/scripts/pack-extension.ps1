param(
 [string]$OutputPath = '',
 [ValidatePattern('^(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){1,3}$')]
 [string]$Version
)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
if (-not $Version) { $Version = (Get-Content -Raw (Join-Path $taskRoot 'extension/manifest.json') | ConvertFrom-Json).version }
if (-not $OutputPath) { $OutputPath = Join-Path $taskRoot "dev/builds/extension/MagicProxy-Chrome-Web-Store-$Version.zip" }
if ([IO.Path]::GetExtension($OutputPath) -ne '.zip') { throw 'Package output must be a ZIP file' }
$taskSource = Join-Path $taskRoot 'extension'
$taskFiles = Get-Content -LiteralPath (Join-Path $taskRoot 'dev/tests/extension-files.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$taskTempParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\','/')
$taskTemp = [IO.Path]::GetFullPath((Join-Path $taskTempParent ('mp-store-'+[guid]::NewGuid().ToString('N'))))
if (-not $taskTemp.StartsWith($taskTempParent+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid package staging directory' }
New-Item -ItemType Directory -Path $taskTemp | Out-Null
try {
 foreach ($taskRelative in $taskFiles) {
  if ($taskRelative -match '(^/|\\|\.\.|\.(bak|key|pem|exe|zip)$)') { throw "Invalid package path: $taskRelative" }
  $taskFile = Join-Path $taskSource $taskRelative
  if (-not (Test-Path -LiteralPath $taskFile -PathType Leaf)) { throw "Missing package file: $taskRelative" }
  $taskDestination = Join-Path $taskTemp $taskRelative
  New-Item -ItemType Directory -Force -Path (Split-Path $taskDestination -Parent) | Out-Null
  Copy-Item -LiteralPath $taskFile -Destination $taskDestination
 }
 $taskManifestPath = Join-Path $taskTemp 'manifest.json'
 $taskManifest = Get-Content -LiteralPath $taskManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
 if ($Version) {
  $versionParts = $Version.Split('.') | ForEach-Object { [int]$_ }
  if (($versionParts | Where-Object { $_ -gt 65535 }) -or ($versionParts | Measure-Object -Sum).Sum -eq 0) {
   throw 'Invalid Chrome extension version'
  }
  $taskManifest.version = $Version
 }
 $taskManifest.PSObject.Properties.Remove('key')
 [IO.File]::WriteAllText($taskManifestPath,($taskManifest | ConvertTo-Json -Depth 30),[Text.UTF8Encoding]::new($false))
 Add-Type -AssemblyName System.IO.Compression
 Add-Type -AssemblyName System.IO.Compression.FileSystem
 $taskOutput = [IO.Path]::GetFullPath($OutputPath)
 New-Item -ItemType Directory -Force -Path (Split-Path $taskOutput -Parent) | Out-Null
 if ([string]::Equals($taskOutput,$taskManifestPath,[StringComparison]::OrdinalIgnoreCase)) { throw 'Output conflicts with source' }
 $taskStream = [IO.File]::Open($taskOutput,[IO.FileMode]::Create,[IO.FileAccess]::ReadWrite)
 $taskZip = [IO.Compression.ZipArchive]::new($taskStream,[IO.Compression.ZipArchiveMode]::Create)
 try {
  foreach ($taskRelative in $taskFiles) {
   [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($taskZip,(Join-Path $taskTemp $taskRelative),$taskRelative) | Out-Null
  }
 } finally { $taskZip.Dispose(); $taskStream.Dispose() }
 Write-Host "Store package: $taskOutput"
} finally {
 # This exact unique staging path was checked against TEMP before creation.
 Remove-Item -LiteralPath $taskTemp -Recurse -Force
}
