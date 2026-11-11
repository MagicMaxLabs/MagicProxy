# Windows core build

The candidate starts from upstream 1.14.2, commit
`af6e64c3b69e6132ebaee0e1a3d24e93903f6709`. The
`dependencies-1.14.2-magicproxy.2.patch` file updates dependencies implicated
by the security review. `branding.patch` gives the independent build its own
command name. Build it with
`dev/scripts/build-core-candidate.ps1 -OutputDirectory <isolated directory> -IncludeSource`.
The script uses Go 1.26.11, upstream Windows build tags and verified modules.
It builds `magicproxy-core.exe` as `1.14.2-magicproxy.3`, requires clean source
and binary scans and can export `MagicProxy-Core-source.zip`.

The Windows bundle pin and release status are in `../BUNDLE.json`. The exact
`1.14.2-magicproxy.3` bundle passed source and binary scans, reproducible
rebuild, Windows runtime checks and a live HTTPS probe via the review profile.
The bundled build is independent of the existing online updater policy. The
release workflow verifies the pin and publishes the matching source alongside
the installer and portable archive.
