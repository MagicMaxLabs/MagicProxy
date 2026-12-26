<#
.SYNOPSIS
  One-click setup for MagicProxy. No arguments needed.

.DESCRIPTION
  Because the extension ships the Chrome Web Store's public key in its manifest,
  its ID is constant ("gpkpglcfdlodjbabgjackonmfpemaomg") for both the store build
  and a build from source, so this script needs no user input:

    1. Checks the complete Windows bundle before registration.
    2. Writes the native-messaging manifest next to the host exe (relative path,
       so the whole folder stays portable).
    3. Registers the host under the registry key of every Chromium browser found.

  Run by double-clicking setup.bat, or:  powershell -ExecutionPolicy Bypass -File setup.ps1

.PARAMETER Uninstall
  Remove the registration and generated manifest.
#>
param([switch]$Uninstall, [switch]$ReplaceRegistration)

$ErrorActionPreference = "Stop"

# --- Fixed identity ---------------------------------------------------------
# The ID comes from the "key" field in extension/manifest.json, which holds the
# public key the Chrome Web Store issued for this item. Because the same key is
# committed to the repo, a build from source and the Web Store build share this
# ID, so a single allowed_origins entry covers both.
# Add more IDs here (Edge Add-ons issues its own) — wildcards are not permitted.
$HostName     = "com.magicproxy.host"
$ExtensionIds = @("gpkpglcfdlodjbabgjackonmfpemaomg")

$Root      = $PSScriptRoot
$Bin       = Join-Path $Root "bin"
$HostExe   = Join-Path $Bin "magicproxy-host.exe"
$bundledCore = Join-Path $Bin "magicproxy-core.exe"
$Manifest  = Join-Path $Bin "$HostName.json"

# All Chromium NativeMessagingHosts registry locations (HKCU).
$BrowserKeys = [ordered]@{
  Brave    = "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName"
  Chrome   = "Software\Google\Chrome\NativeMessagingHosts\$HostName"
  Edge     = "Software\Microsoft\Edge\NativeMessagingHosts\$HostName"
  Chromium = "Software\Chromium\NativeMessagingHosts\$HostName"
  Vivaldi  = "Software\Vivaldi\NativeMessagingHosts\$HostName"
}

function Write-Step($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }

# ---------------------------------------------------------------------------
if ($Uninstall) {
  foreach ($name in $BrowserKeys.Keys) {
    $key = "HKCU:\" + $BrowserKeys[$name]
    if (Test-Path -LiteralPath $key) {
      $registered = (Get-Item -LiteralPath $key).GetValue('')
      if ([string]::Equals($registered,$Manifest,[StringComparison]::OrdinalIgnoreCase)) {
        Remove-ItemProperty -LiteralPath $key -Name '(default)'
        Write-Host "  removed owned registration for $name"
      } else { Write-Host "  kept $name registration owned by another installation" }
    }
  }
  if (Test-Path $Manifest) { Remove-Item $Manifest -Force }
  # Сгенерированный конфиг ядра содержит адрес сервера и пароли открытым текстом.
  # Хост убирает его сам при каждом штатном выходе, но после аварийного завершения
  # файл остаётся — а PRIVACY.md обещает, что деинсталляция его удаляет.
  # Shared temporary directories may belong to a live neighbouring browser host.
  # Each host cleans its own config. Unknown orphan directories are never wiped here.
  Write-Host "MagicProxy unregistered." -ForegroundColor Green
  return
}

$expected = 'ff9f322e3affcd3ce591d2515d479d77eec1c43b8b3b6742df370bab8f34f50a'
if (-not (Test-Path -LiteralPath $HostExe -PathType Leaf)) { throw "Missing magicproxy-host.exe. Extract the full portable ZIP." }
if ((Get-FileHash -LiteralPath $bundledCore -Algorithm SHA256).Hash -ne $expected) {
  throw "MagicCore integrity check failed. Extract the full matching release."
}
foreach ($item in 'LICENSE','THIRD-PARTY-NOTICES.txt','sbom.cdx.json','licenses','sources') {
  if (-not (Test-Path -LiteralPath (Join-Path $Root "MagicCore\$item"))) { throw "Incomplete MagicCore distribution" }
}

# --- 2. Native messaging manifest (relative path => portable folder) --------
Write-Step "writing native-messaging manifest"
foreach ($name in $BrowserKeys.Keys) {
  $key = 'HKCU:\'+$BrowserKeys[$name]
  if (Test-Path -LiteralPath $key) {
    $registered = (Get-Item -LiteralPath $key).GetValue('')
    if ($registered -and -not [string]::Equals($registered,$Manifest,[StringComparison]::OrdinalIgnoreCase) -and -not $ReplaceRegistration) {
      throw "$name is registered to another installation: $registered. Re-run with -ReplaceRegistration only if you intend to replace it."
    }
  }
}
$origins = ($ExtensionIds | ForEach-Object { "    `"chrome-extension://$_/`"" }) -join ",`r`n"
$manifestJson = @"
{
  "name": "$HostName",
  "description": "MagicProxy native messaging host",
  "path": "magicproxy-host.exe",
  "type": "stdio",
  "allowed_origins": [
$origins
  ]
}
"@
Set-Content -Path $Manifest -Value $manifestJson -Encoding UTF8

# --- 3. Register per browser ------------------------------------------------
Write-Step "registering with Chromium browsers"
foreach ($name in $BrowserKeys.Keys) {
  $key = "HKCU:\" + $BrowserKeys[$name]
  New-Item -Path $key -Force | Out-Null
  Set-ItemProperty -Path $key -Name "(default)" -Value $Manifest
  Write-Host "  registered $name"
}

Write-Host ""
Write-Host "MagicProxy is set up." -ForegroundColor Green
Write-Host "Allowed extension IDs: $($ExtensionIds -join ', ')"
Write-Host ""
Write-Host "If you haven't yet: open brave://extensions -> Developer mode ->" -ForegroundColor Yellow
Write-Host "Load unpacked -> select the 'extension' folder. Then reload it." -ForegroundColor Yellow
