param(
 [Parameter(Mandatory = $true)][string]$CoreDirectory,
 [Parameter(Mandatory = $true)][string]$InstallerCompiler,
 [Parameter(Mandatory = $true)][string]$OutputDirectory,
 [Parameter(Mandatory = $true)][ValidatePattern('^\d+(\.\d+){1,3}$')][string]$Version
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$core = (Resolve-Path -LiteralPath $CoreDirectory).Path
$compiler = (Resolve-Path -LiteralPath $InstallerCompiler).Path
$output = [IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $output) { throw 'Choose a new output directory for staging' }
$build = Get-Content -LiteralPath (Join-Path $core 'build.json') -Raw | ConvertFrom-Json
$coreFile = Join-Path $core 'magicproxy-core.exe'
python -B (Join-Path $root 'dev/tests/policy_check.py') --bundle-dir $core
if ($LASTEXITCODE -ne 0) { throw 'Core bundle policy check failed' }
$stage = Join-Path $output 'staging'
New-Item -ItemType Directory -Path $stage -Force | Out-Null

$extension = Get-Content -LiteralPath (Join-Path $root 'dev/tests/extension-files.json') -Raw | ConvertFrom-Json
$files = @($extension | ForEach-Object { "extension/$_" })
$files += @(
 'README.md', 'LICENSE', 'SECURITY.md',
 'app/README.md', 'app/setup.ps1', 'app/core-download.ps1', 'app/setup.bat', 'app/uninstall.bat',
 'app/installer/magicproxy.iss', 'app/installer/com.magicproxy.host.json',
 'app/third-party/sing-box/GPL-3.0.txt', 'app/third-party/sing-box/DISTRIBUTION-STATUS',
 'app/third-party/sing-box/SHA256-windows-amd64',
 'dev/scripts/package-desktop.ps1', 'dev/tests/extension-files.json',
 'docs/SECURITY.md', 'docs/PRIVACY.md', 'docs/HOW-IT-WORKS.md', 'docs/USER-GUIDE-RU.md', 'docs/CHANGELOG.md',
 'docs/design/banner-dark.png', 'docs/design/banner-light.png',
 'docs/design/interface-dark.png', 'docs/design/interface-light.png',
 'docs/design/by-magicmax-dark.svg', 'docs/design/by-magicmax-light.svg'
)
foreach ($file in $files) {
 $destination = Join-Path $stage $file
 New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
 Copy-Item -LiteralPath (Join-Path $root $file) -Destination $destination
}

$manifestPath = Join-Path $stage 'extension/manifest.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$manifest.version = $version
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 20))
$notices = Join-Path $stage 'app/third-party/sing-box'
Copy-Item -LiteralPath (Join-Path $core 'LICENSE') -Destination $notices
Set-Content -LiteralPath (Join-Path $notices 'VERSION') -Value "v$($build.version)" -Encoding utf8NoBOM
$notice = @"
# MagicProxy Core

MagicProxy Core $($build.version) is based on upstream sing-box, commit
$($build.upstreamCommit). This independent build changes dependencies and the command name.

See LICENSE and GPL-3.0.txt for the applicable license notices.
The corresponding source and Windows build instructions are in MagicProxy-Core-source.zip,
distributed alongside the installer and portable archive.

SHA-256 of magicproxy-core.exe: $($build.binarySHA256)
"@
Set-Content -LiteralPath (Join-Path $notices 'README.md') -Value $notice -Encoding utf8NoBOM
Copy-Item -LiteralPath (Join-Path $core 'MagicProxy-Core-source.zip') -Destination $output
$bin = Join-Path $stage 'app/bin'
New-Item -ItemType Directory -Path $bin | Out-Null
Copy-Item -LiteralPath $coreFile -Destination $bin
& (Join-Path $root 'dev/scripts/build.ps1') -Version $version -OutputDirectory $bin

$installer = Join-Path $stage 'app/installer/magicproxy.iss'
& $compiler /Q "/O$output" "/DAppVersion=$version" '/DCoreFile=magicproxy-core.exe' $installer
if ($LASTEXITCODE -ne 0) { throw 'Release installer compilation failed' }
$portable = Join-Path $output 'MagicProxy-windows-amd64.zip'
& (Join-Path $stage 'dev/scripts/package-desktop.ps1') -CoreFile magicproxy-core.exe -OutputPath $portable

$packageNames = @('MagicProxy-Setup.exe', 'MagicProxy-windows-amd64.zip', 'MagicProxy-Core-source.zip')
$lines = foreach ($name in $packageNames) {
 $hash = (Get-FileHash -LiteralPath (Join-Path $output $name)).Hash.ToLowerInvariant()
 "$hash  $name"
}
[IO.File]::WriteAllText((Join-Path $output 'SHA256SUMS.txt'), (($lines -join "`n") + "`n"))
python -B (Join-Path $root 'dev/tests/release_check.py') $output --version $version
if ($LASTEXITCODE -ne 0) { throw 'Release package verification failed' }
