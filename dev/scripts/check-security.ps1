param([string]$CorePath = 'app/bin/magicproxy-core.exe', [string]$HostPath = 'app/bin/magicproxy-host.exe')
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$taskCore = (Resolve-Path -LiteralPath $CorePath).Path
$taskHost = (Resolve-Path -LiteralPath $HostPath).Path
$taskReports = Join-Path ([IO.Path]::GetTempPath()) ('mp-security-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $taskReports | Out-Null
Push-Location (Join-Path $taskRoot 'app/src')
try {
 go run golang.org/x/vuln/cmd/govulncheck@v1.8.0 -json ./... | Out-File (Join-Path $taskReports 'host-source.json') -Encoding utf8
 if ($LASTEXITCODE -ne 0) { throw 'Host source vulnerability gate failed' }
 python (Join-Path $taskRoot 'dev/tests/vulnerability_check.py') (Join-Path $taskReports 'host-source.json')
 if ($LASTEXITCODE -ne 0) { throw 'Unresolved host source findings' }
 go run golang.org/x/vuln/cmd/govulncheck@v1.8.0 -json -mode=binary $taskHost | Out-File (Join-Path $taskReports 'host-binary.json') -Encoding utf8
 if ($LASTEXITCODE -ne 0) { throw 'Host binary vulnerability gate failed' }
 python (Join-Path $taskRoot 'dev/tests/vulnerability_check.py') (Join-Path $taskReports 'host-binary.json')
 if ($LASTEXITCODE -ne 0) { throw 'Unresolved host binary findings' }
 go run golang.org/x/vuln/cmd/govulncheck@v1.8.0 -json -mode=binary $taskCore | Out-File (Join-Path $taskReports 'core-binary.json') -Encoding utf8
 if ($LASTEXITCODE -ne 0) { throw 'Core vulnerability gate failed; complete applicability review before publication' }
 python (Join-Path $taskRoot 'dev/tests/vulnerability_check.py') (Join-Path $taskReports 'core-binary.json')
 if ($LASTEXITCODE -ne 0) { throw 'Unresolved core findings; applicability review and approved distribution required' }
} finally {
 Pop-Location
 $taskResolved = [IO.Path]::GetFullPath($taskReports)
 $taskTemporaryRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\','/')+[IO.Path]::DirectorySeparatorChar
 if ($taskResolved.StartsWith($taskTemporaryRoot,[StringComparison]::OrdinalIgnoreCase) -and ([IO.Path]::GetFileName($taskResolved)).StartsWith('mp-security-')) { Remove-Item -LiteralPath $taskResolved -Recurse -Force }
}
