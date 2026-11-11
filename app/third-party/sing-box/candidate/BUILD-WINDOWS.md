# Build MagicProxy Core for Windows

MagicProxy Core is based on upstream sing-box 1.14.2, commit
`af6e64c3b69e6132ebaee0e1a3d24e93903f6709`. This source tree includes the
dependency and name changes used for the Windows build. See `LICENSE` and
`GPL-3.0.txt` for licensing terms.

Install Go 1.26.11. Run these commands in PowerShell at the root of this archive.
Go downloads the dependency versions listed in `go.mod` and verifies them
against `go.sum`.

```powershell
$env:GOTOOLCHAIN = 'go1.26.11'
$env:CGO_ENABLED = '0'
$env:GOOS = 'windows'
$env:GOARCH = 'amd64'
$env:GOAMD64 = 'v1'
$build = Get-Content MAGICPROXY-BUILD.json -Raw | ConvertFrom-Json
go mod verify
go build -mod=readonly -buildvcs=false -trimpath -tags $build.tags -ldflags $build.ldflags -o magicproxy-core.exe ./cmd/sing-box
Get-FileHash magicproxy-core.exe
```

Compare the SHA-256 with `binarySHA256` in `MAGICPROXY-BUILD.json`.
