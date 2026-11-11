param(
 [Parameter(Mandatory=$true)][string]$OutputDirectory,
 [switch]$IncludeSource
)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$taskOutput = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Force -Path $taskOutput | Out-Null
$taskWork = Join-Path ([IO.Path]::GetTempPath()) ('mp-core-build-'+[guid]::NewGuid().ToString('N'))
$taskCommit = 'af6e64c3b69e6132ebaee0e1a3d24e93903f6709'
$taskVersion = '1.14.2-magicproxy.3'
$taskGoVersion = 'go1.26.11'
$taskBinary = Join-Path $taskOutput 'magicproxy-core.exe'
$taskEnvironment = @{}
foreach ($taskName in @('GOTOOLCHAIN','CGO_ENABLED','GOOS','GOARCH','GOAMD64')) { $taskEnvironment[$taskName] = [Environment]::GetEnvironmentVariable($taskName,'Process') }
try {
 git clone --quiet --filter=blob:none --no-checkout https://github.com/SagerNet/sing-box.git $taskWork
 if ($LASTEXITCODE -ne 0) { throw 'Core source clone failed' }
 git -C $taskWork -c core.autocrlf=false checkout --quiet --detach $taskCommit
 if ($LASTEXITCODE -ne 0) { throw 'Core source checkout failed' }
 $patchDirectory = Join-Path $taskRoot 'app/third-party/sing-box/candidate'
 git -C $taskWork apply (Join-Path $patchDirectory 'dependencies-1.14.2-magicproxy.2.patch') (Join-Path $patchDirectory 'branding.patch')
 if ($LASTEXITCODE -ne 0) { throw 'Core patches failed' }
 $env:GOTOOLCHAIN = $taskGoVersion
 $env:CGO_ENABLED = '0'
 $env:GOOS = 'windows'
 $env:GOARCH = 'amd64'
 $env:GOAMD64 = 'v1'
 Push-Location $taskWork
 try {
  $taskTags = (Get-Content release/DEFAULT_BUILD_TAGS_WINDOWS -Raw).Trim()
  $taskFlags = '-s -w -buildid= -X github.com/sagernet/sing-box/constant.Version='+$taskVersion+' '+(Get-Content release/LDFLAGS -Raw).Trim()
  go mod verify
  if ($LASTEXITCODE -ne 0) { throw 'Core module verification failed' }
  go build -mod=readonly -buildvcs=false -trimpath -tags $taskTags -ldflags $taskFlags -o $taskBinary ./cmd/sing-box
  if ($LASTEXITCODE -ne 0) { throw 'Core candidate build failed' }
  $taskPackages = go list -mod=readonly -deps -tags $taskTags ./cmd/sing-box
  if ($LASTEXITCODE -ne 0) { throw 'Core dependency inventory failed' }
  [IO.File]::WriteAllText((Join-Path $taskOutput 'packages.txt'), ($taskPackages -join "`n")+"`n", [Text.UTF8Encoding]::new($false))
  go run golang.org/x/vuln/cmd/govulncheck@v1.8.0 -json -tags $taskTags ./cmd/sing-box | Out-File (Join-Path $taskOutput 'source-vulncheck.json') -Encoding utf8
  if ($LASTEXITCODE -ne 0) { throw 'Core source vulnerability scan failed' }
  go run golang.org/x/vuln/cmd/govulncheck@v1.8.0 -json -mode=binary $taskBinary | Out-File (Join-Path $taskOutput 'binary-vulncheck.json') -Encoding utf8
  if ($LASTEXITCODE -ne 0) { throw 'Core binary vulnerability scan failed' }
  # These files intentionally differ by the reviewed patch; retain the exact result.
  Copy-Item go.mod,go.sum,LICENSE -Destination $taskOutput
  foreach ($report in @('source-vulncheck.json', 'binary-vulncheck.json')) {
   python (Join-Path $taskRoot 'dev/tests/vulnerability_check.py') (Join-Path $taskOutput $report)
   if ($LASTEXITCODE -ne 0) { throw "Core candidate security gate failed: $report" }
  }
  [IO.File]::WriteAllText((Join-Path $taskOutput 'build.json'), ((@{ upstreamCommit=$taskCommit; version=$taskVersion; toolchain=$taskGoVersion; tags=$taskTags; ldflags=$taskFlags; binarySHA256=(Get-FileHash $taskBinary).Hash.ToLower(); status='candidate; runtime and distribution acceptance pending' } | ConvertTo-Json)+"`n"), [Text.UTF8Encoding]::new($false))
  if ($IncludeSource) {
   Copy-Item (Join-Path $taskOutput 'build.json') 'MAGICPROXY-BUILD.json'
   Copy-Item (Join-Path $patchDirectory 'BUILD-WINDOWS.md') 'MAGICPROXY-BUILD.md'
   Copy-Item (Join-Path $patchDirectory '../GPL-3.0.txt') 'GPL-3.0.txt'
   git -c core.autocrlf=false add -f -- go.mod go.sum cmd/sing-box/cmd.go cmd/sing-box/cmd_version.go MAGICPROXY-BUILD.json MAGICPROXY-BUILD.md GPL-3.0.txt
   if ($LASTEXITCODE -ne 0) { throw 'Could not stage corresponding source in the temporary checkout' }
   $sourceTree = git write-tree
   if ($LASTEXITCODE -ne 0) { throw 'Could not prepare corresponding source tree' }
   $archive = Join-Path $taskOutput 'MagicProxy-Core-source.zip'
   git archive --format=zip "--output=$archive" $sourceTree
   if ($LASTEXITCODE -ne 0) { throw 'Could not archive corresponding source' }
  }
 } finally { Pop-Location }
} finally {
 foreach ($taskName in $taskEnvironment.Keys) { [Environment]::SetEnvironmentVariable($taskName,$taskEnvironment[$taskName],'Process') }
 $taskResolved = [IO.Path]::GetFullPath($taskWork)
 $taskTemporaryRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\','/')+[IO.Path]::DirectorySeparatorChar
 if ($taskResolved.StartsWith($taskTemporaryRoot,[StringComparison]::OrdinalIgnoreCase) -and ([IO.Path]::GetFileName($taskResolved)).StartsWith('mp-core-build-')) { Remove-Item -LiteralPath $taskResolved -Recurse -Force -ErrorAction SilentlyContinue }
}
