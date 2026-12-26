<#
.SYNOPSIS
  Builds the MagicProxy native host.

.DESCRIPTION
  Icons are committed artwork in extension/assets — there is nothing to generate.
  This script only builds the Go host; app/setup.ps1 checks the MagicCore bundle and the
  native-messaging registration.
#>
param(
  # Версия, зашиваемая в бинарник (-ldflags -X main.hostVersion). Чтобы получить
  # побайтовое совпадение с релизом vX.Y.Z, передайте ту же версию:
  #   .\dev\scripts\build.ps1 -Version 0.2.0
  # Без параметра собирается dev-сборка, и сравнивать её с релизом бессмысленно.
  [string]$Version = "",
  [string]$OutputDirectory = ""
)
$ErrorActionPreference = "Stop"
$Root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent

if (-not (Get-Command go -ErrorAction SilentlyContinue)) {
  throw "Go toolchain not found. Install Go 1.26+ from https://go.dev/dl/ (or 'winget install GoLang.Go'), then re-run."
}

$VendorBin = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else { Join-Path $Root "app/bin" }
New-Item -ItemType Directory -Force -Path $VendorBin | Out-Null

Push-Location (Join-Path $Root "app/src")
try {
  $out = Join-Path $VendorBin "magicproxy-host.exe"
  $taskRunning = @(Get-CimInstance Win32_Process -Filter "Name='magicproxy-host.exe'" -ErrorAction Stop | Where-Object { $_.ExecutablePath -and [string]::Equals($_.ExecutablePath,$out,[StringComparison]::OrdinalIgnoreCase) })
  if ($taskRunning.Count) { throw "Host is running from $out. Use -OutputDirectory dev/builds/dev or stop the test profile before rebuilding." }
  Write-Host "Building host -> $out"
  # -trimpath — то же, чем собирает CI. Без него в бинарник попадают абсолютные пути
  # того, кто собирал, и сборка из исходников перестаёт побайтово совпадать с
  # релизной. А «собери сам и сравни» — единственная замена отсутствующей подписи
  # кода, ломать её на пустом месте нельзя. Для точного совпадения нужен ещё и
  # тот же номер версии — см. параметр -Version выше.
  if ($Version) {
    go build -mod=readonly -buildvcs=false -trimpath -ldflags "-X main.hostVersion=$Version" -o $out ./cmd/host
  } else {
    go build -mod=readonly -buildvcs=false -trimpath -o $out ./cmd/host
  }
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $out)) { throw "Go build failed (exit $LASTEXITCODE)" }
  Write-Host "Built magicproxy-host.exe"
} finally {
  Pop-Location
}

Write-Host ""
Write-Host "Development build only; no browser registration was changed."
Write-Host "Sources: app/src; binaries: $VendorBin. Installation is a separate app/setup.bat step."
Write-Host "The extension is in extension/. Distribution approval is still required."
