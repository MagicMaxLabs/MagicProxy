# Contributing

## Build from source

Use Windows x64, PowerShell 7, Go 1.26.12, Python 3.12+, Node.js 22+ and Inno Setup 6.
This repository builds the extension and the Windows host. It uses a prebuilt MagicCore client.
Download the [MagicCore 0.1.1 Windows client](https://github.com/MagicMaxLabs/MagicCore/releases/download/v0.1.1/MagicCore-0.1.1-windows-amd64-mit.zip).
Keep MagicCore source archives outside this repository and its release assets.
The archive digest and client pin are in `dev/scripts/stage_magiccore.py`.
Run from the root with a fresh output directory.

```powershell
python -B dev/scripts/release.py --core "$HOME\Downloads\MagicCore-0.1.1-windows-amd64-mit.zip" --compiler "C:\Program Files (x86)\Inno Setup 6\ISCC.exe" --output dev/builds/release
$env:MAGICPROXY_TEST_CORE_PATH = (Resolve-Path dev/builds/release/extracted/magicproxy-core.exe).Path
python -B dev/tests/native_acceptance.py --host dev/builds/release/extracted/magicproxy-host.exe
```

The build extracts the installer payload for testing without registering a browser host.
The `github/` folder contains the installer, the unpacked extension ZIP with its public key, the portable ZIP and their checksums. Submit the separate
Chrome Web Store ZIP through the existing store listing. Pushes to `main` and `ci/windows-*` run the full Windows build.
The workflow downloads the pinned Windows client directly from the MagicCore release.
Verified Windows files and the Chrome Web Store ZIP are separate Actions artifacts kept for 14 days.
Extract the store artifact once and upload the enclosed ZIP to the existing listing.
Pushing the exact tag `v0.4.1` publishes its release after verification. A branch push only builds and tests.
A manual run on the tag can create a draft if explicitly requested. It cannot replace an existing release.

The `key` field committed in `extension/manifest.json` is the Chrome Web Store's
**public** key for this item, so a build from source gets the same extension ID as
the store build — which means the native host's `allowed_origins` already covers it
and no extra registration is needed.

## Before opening a pull request

```powershell
node dev/tests/static_check.mjs
node dev/tests/extension.test.mjs
node dev/tests/native-client.test.mjs
Push-Location app/src
go vet ./...
go test -count=1 ./...
Pop-Location
```

Run the full Go tests with the extracted client path set as above. The release
workflow uses that exact client for the profile and transport tests.

## House rules

- **Keep the extension unminified and dependency-free.** It ships to the Chrome Web
  Store as authored, and reviewers read it. No bundler, no npm dependencies in the
  extension.
- **Never widen permissions casually.** The extension requests six required permissions.
  HTTPS access is optional and requested per host during subscription import.
- **Fail closed.** If the proxy cannot be guaranteed, the correct behaviour is to
  lose connectivity, never to fall back to a direct connection silently.
- **Never report success you have not verified.** A green "on" state that is not
  actually proxying is a safety bug in this product, not a cosmetic one.

## Scope

MagicProxy has one purpose: proxying a single browser profile. Features that touch
page content, block ads, manage cookies, or spoof user agents are out of scope —
they would also break the Chrome Web Store single-purpose requirement.

## Reporting bugs

Use the issue templates. Configuration and setup questions belong in Discussions,
not Issues. **Always redact your server address and credentials** before pasting
logs or profiles.
