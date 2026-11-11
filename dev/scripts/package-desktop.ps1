param(
 [string]$OutputPath = '',
 [ValidateSet('sing-box.exe', 'magicproxy-core.exe')]
 [string]$CoreFile = 'sing-box.exe'
)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
if (-not $OutputPath) { $OutputPath = Join-Path $taskRoot 'dev/builds/portable/MagicProxy-windows-amd64.zip' }
if ([IO.Path]::GetExtension($OutputPath) -ne '.zip') { throw 'Package output must be a ZIP file' }
$taskExtension = Get-Content -LiteralPath (Join-Path $taskRoot 'dev/tests/extension-files.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$taskFiles = @($taskExtension | ForEach-Object {'extension/'+$_})
$taskFiles += @('app/README.md','app/setup.ps1','app/core-download.ps1','app/setup.bat','app/uninstall.bat','README.md','LICENSE','SECURITY.md','docs/SECURITY.md','docs/PRIVACY.md','docs/HOW-IT-WORKS.md','docs/USER-GUIDE-RU.md','app/bin/magicproxy-host.exe',"app/bin/$CoreFile",'app/third-party/sing-box/LICENSE','app/third-party/sing-box/GPL-3.0.txt','app/third-party/sing-box/README.md','app/third-party/sing-box/DISTRIBUTION-STATUS','app/third-party/sing-box/VERSION','app/third-party/sing-box/SHA256-windows-amd64')
$taskFiles += @(
 'docs/CHANGELOG.md',
 'docs/design/banner-dark.png', 'docs/design/banner-light.png',
 'docs/design/interface-dark.png', 'docs/design/interface-light.png',
 'docs/design/by-magicmax-dark.svg', 'docs/design/by-magicmax-light.svg'
)
foreach ($taskRelative in $taskFiles) { if (-not (Test-Path -LiteralPath (Join-Path $taskRoot $taskRelative) -PathType Leaf)) { throw "Missing bundle file: $taskRelative" } }
$taskExpectedCore = (Get-Content -LiteralPath (Join-Path $taskRoot 'app/third-party/sing-box/VERSION') -Raw).Trim().TrimStart('v')
$taskCoreVersion = & (Join-Path $taskRoot "app/bin/$CoreFile") version -n
if ($LASTEXITCODE -ne 0 -or ($taskCoreVersion | Select-Object -First 1) -ne $taskExpectedCore) { throw 'Application core does not match bundle VERSION metadata.' }
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$taskOutput = [IO.Path]::GetFullPath($OutputPath)
New-Item -ItemType Directory -Force -Path (Split-Path $taskOutput -Parent) | Out-Null
$taskStream = [IO.File]::Open([IO.Path]::GetFullPath($OutputPath),[IO.FileMode]::Create,[IO.FileAccess]::ReadWrite)
$taskZip = [IO.Compression.ZipArchive]::new($taskStream,[IO.Compression.ZipArchiveMode]::Create)
try {
 foreach ($taskRelative in $taskFiles) {
  [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($taskZip,(Join-Path $taskRoot $taskRelative),$taskRelative) | Out-Null
 }
} finally { $taskZip.Dispose(); $taskStream.Dispose() }
Write-Host "Portable package: $OutputPath"
