---

### Install

1. Download **MagicProxy-Setup.exe** below and run it. Everything is included —
   nothing else to download, no versions to check.
2. Add the extension from the
   [Chrome Web Store](https://chromewebstore.google.com/detail/gpkpglcfdlodjbabgjackonmfpemaomg).
   The store update is version `0.3.1`. To try the new interface while the update
   is in review, unpack **MagicProxy-windows-amd64.zip** below, open
   `chrome://extensions` (or `brave://extensions`), turn on Developer mode and use
   **Load unpacked** on the `extension` folder. Run `app/setup.bat` only if you
   are using the portable companion instead of the installer.
3. Open the extension, paste your server link, switch it on.

The installer needs no administrator rights and installs only for your user account.

### Verify your download

```powershell
Get-FileHash .\MagicProxy-Setup.exe -Algorithm SHA256
```

Compare the result with `SHA256SUMS.txt` in this release.

Every binary is built in public GitHub Actions CI from the tagged commit and signed
with build provenance. If you have the GitHub CLI:

```
gh attestation verify MagicProxy-Setup.exe --repo MagicMaxLabs/MagicProxy
```

### Windows SmartScreen

The installer is not code-signed, so Windows may show "Windows protected your PC".
Code signing has not been configured yet. Verify the download source and SHA-256;
build provenance is a separate check and does not replace a trusted Windows
signature. Signing is planned, and signed builds may still need SmartScreen
reputation to accumulate.

Antivirus engines sometimes flag proxy tools written in Go as a false positive. If
that happens, the source and build log for this exact binary are public.

### Third-party components

This release includes MagicProxy Core, an independent build based on
[sing-box](https://github.com/SagerNet/sing-box) (GPL-3.0-or-later,
copyright © 2022 nekohasekai). Download **MagicProxy-Core-source.zip** below for
the corresponding source, license notices and instructions to reproduce the
bundled Windows binary.
