# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [0.4.1]

**Upgrading from 0.3.x or earlier?** MagicProxy 0.4.x is incompatible with older components. Update both the Windows companion and the browser extension to 0.4.1.

- **Time zone settings** are new in the 0.4 series. In Diagnostics, select a time zone manually or let MagicProxy suggest one based on the proxy exit IP. Applying it to websites in Chrome is experimental and requires your approval.
- The Windows installer opens the matching GitHub release. The extension has a separate ZIP with the same public ID.
- Automatic adapter selection prefers an active physical Ethernet interface for supported connections. Explicit settings still take precedence.
- Background IP checks are on by default while connected. An existing opt-out is preserved.

## [0.4.0]

### Added

- Import an HTTPS subscription once with optional access to the selected host.
- Choose a default network adapter or override it for one connection.
- Set a routing rule for the current site from the popup.
- Inspect the exit IP, transfer rates and session totals. Check the browser time zone and WebRTC settings in Diagnostics.
- Try a different time zone in a supported test browser with explicit local debugging approval.

### Changed

- Windows now ships MagicCore 0.1.1. The host verifies the exact executable before use. Update and roll back the host and core together.
- The popup keeps a fixed layout in both themes. Theme selection lives in Settings.
- Windows release filenames include the version. Older download buttons may require opening the Releases page manually.

### Fixed

- Slow Chrome targets get up to three seconds to apply the time zone. If the session times out, the popup links to diagnostics to retry and verify the time zone.
- Profile editor actions no longer cover focused fields. Connection checks keep space for results, and narrow layouts handle larger labels and IPv6 addresses.
- A failed configuration check leaves the previous core running.
- Adapter validation and connection checks distinguish unsupported settings from an unreachable server.

## [0.3.0]

### Changed
- Core recovery uses persistent backoff and requires a manual retry after repeated failures.
- Updates keep browser proxy protection during their technical pause and reconcile the latest user choice on completion.
- Installation and removal respect native-host registrations owned by other installations.
- The popup, options and first-run pages use the new MagicProxy design with system, light and dark themes.
- Windows packages bundle MagicProxy Core `1.14.2-magicproxy.3` with its corresponding source archive. In-app core downloads are disabled for this release.
- Privacy documentation describes local diagnostics, temporary configuration cleanup and connection checks via ipify.

### Fixed
- Enabling the proxy during an update that began while OFF now installs the protected pause until the selected profile can start.
- Active profile edits and core routing changes apply without changing the profile ID.
- Profile writes are serialized, imports validate before writing, and connection deduplication includes TLS and transport parameters.
- SOCKS4/4a links, IPv6 addresses and Trojan TLS parameters retain their intended configuration.
- Core startup acknowledges a listening SOCKS endpoint; temporary credentials are removed after checks, stops and unexpected exits.
- Updates stage and verify artifacts, test the replacement, roll back on failure and serialize replacement across host processes.

### Added
- Connection checks for saved profiles and optional periodic checks of the active proxy show the exit IP and request time.
- Per-profile selection of a physical network adapter for the connection to the proxy server on Windows.
- Versioned extension, native-session, configuration and lifecycle regressions, package allowlists and release security gates.
- A reproducible Windows core build recipe and a pinned SHA-256 for the bundled binary.

## [0.2.1] - 2026-09-04

### Added
- The popup shows the core's uptime next to the port, and every core start or
  unexpected exit leaves a line in the core log — so a tunnel restarting behind
  your back is visible instead of silent.
- "Always direct" domains now apply in both routing modes; previously they were
  honored only in rules mode.

### Changed
- An unexpected core exit triggers an immediate restart instead of waiting for
  the 30-second self-check.
- Core logs are fetched only while the log panel is open.
- Native host built with Go 1.26; release actions pinned to current versions.
- Installer publisher is now "MagicMax Labs" with project and support links.

### Fixed
- Three messages that stayed Russian for English users (no profile selected,
  update already running, malformed Shadowsocks link).
- The temporary file written by "Check config" (which contains the profile's
  credentials) is now deleted right after the check.
- The protocol config test battery actually runs in CI (it used to skip
  because the core was downloaded after the test step).
- Documentation that had drifted from the code: HOW-IT-WORKS (extension ID,
  store packaging, onboarding, WebRTC), ARCHITECTURE, README privacy section.

## [0.2.0] - 2026-08-14

### Added
- English interface. The extension now ships in English and Russian
  (`_locales`, `chrome.i18n`); the browser's UI language picks the locale.
- WebRTC leak protection: while the proxy is on, the profile's WebRTC policy is
  set to `disable_non_proxied_udp` (new `privacy` permission), so pages cannot
  learn your real IP from ICE candidates. Removed when the proxy is off.
- Profile export to JSON, and a confirmation before deleting a profile.
- SSH profiles verify the server's host key (`hostKey` is now required) and
  refuse to start without it.
- Import deduplication: re-importing a subscription no longer duplicates
  profiles.

### Changed
- Rules mode (PAC) is fail-closed: a PAC failure now blocks traffic instead of
  silently falling back to a direct connection.
- `*.example.com` in routing rules now also matches `example.com`.
- Bundled sing-box core: v1.13.14 → v1.13.16; its download is verified against
  a pinned SHA-256 in CI and setup.ps1.
- "Update core" switches the proxy back on afterwards, and refuses a
  major-version jump of the core (that ships with a MagicProxy release).
- Harmless core log lines about client-closed connections are no longer shown
  as errors.
- After installation the setup wizard opens the Chrome Web Store listing.
- Minimum Chrome version: 116 → 120 (the 30-second self-heal alarm needs 120).

### Fixed
- Modern `ss://` links (SIP022 / 2022-blake3 ciphers) import correctly;
  passwords containing colons survive in `ss://` and `hysteria2://` links;
  `allowInsecure=true` is honored; Hysteria v1 sends the obfuscation secret
  from `obfsParam=` instead of the method name.
- Pasting an existing profile's JSON into "New profile" no longer overwrites
  the original.
- The generated core configuration (which contains server credentials) is
  deleted when the proxy stops and when the host exits, and both uninstallers
  remove any leftovers; each host process now uses its own working directory.
- Checking for core updates can no longer freeze the background component on
  networks where GitHub stalls.
- A deliberate core stop no longer flashes the toolbar dot red.

## [0.1.0] - 2026-08-08

First public release.

### Added
- Per-profile proxy control for Chromium browsers (Brave, Chrome, Edge, Vivaldi):
  one browser profile is routed through your own server while every other profile
  and the rest of the system stays direct.
- Protocol support through the bundled sing-box core: VLESS (REALITY, XTLS-Vision,
  ws, grpc, httpupgrade), VMess, Trojan, Shadowsocks with ShadowTLS, Hysteria2,
  Hysteria, TUIC, AnyTLS, WireGuard, SSH, and SOCKS5 / SOCKS4 / HTTP / HTTPS
  upstream proxies, with or without authentication.
- Import from share links and base64 subscriptions; per-protocol templates in the
  profile editor.
- Rule-based routing: choose which domains use the proxy and which stay direct.
- One-click Windows installer with the networking core bundled — installation needs
  no network access.
- First-run onboarding that detects whether the background component is present and
  guides accordingly.
- Published `SHA256SUMS.txt` and Sigstore build provenance for every release.

### Security
- Destination DNS lookups are resolved through the tunnel, not by the local
  resolver.
- The proxy is fail-closed: if the background component dies, the browser profile
  loses connectivity rather than silently reverting to a direct connection.
- The networking core is bound to the background component through a Windows job
  object, so it is torn down even when that component is killed outright and can
  never be left running with a stale configuration.
- The extension verifies that it actually controls the browser's proxy setting and
  refuses to report an active tunnel when another extension has taken precedence.

[0.3.0]: https://github.com/MagicMaxLabs/MagicProxy/releases/tag/v0.3.0
[0.1.0]: https://github.com/MagicMaxLabs/MagicProxy/releases/tag/v0.1.0
