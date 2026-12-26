# Security Policy

## Reporting a vulnerability

Report security issues privately through GitHub Security Advisories
("Report a vulnerability" in the Security tab of this repository), or by email to
**magicmaxlabs@gmail.com**. Please do not open a public issue for a security
problem. Expect a first response within 7 days.

## Supported versions

Only the latest released version receives security fixes.

---

## What MagicProxy protects against — and what it does not

MagicProxy routes the traffic of **one browser profile** through a proxy server
**you provide**. Be precise about what that means before you rely on it.

**It is not anonymity.** This is not Tor. The operator of your proxy server sees
where you connect, and your IP address is visible to that server. MagicProxy
relocates your exit point; it does not hide you from the exit point. If your threat
model requires anonymity rather than IP relocation, use a tool designed for that.

**It covers one browser profile — deliberately.** Other browser profiles, other
browsers, and every other application on your computer keep their normal
connection. That is the entire point of the product, but it means "MagicProxy is
on" never means "this machine is proxied".

**WebRTC is forced through the proxy while it is on.** Chromium's WebRTC stack
normally sends UDP directly, bypassing proxy settings — a page could read your
real address from ICE candidates even with the proxy on. While MagicProxy is
enabled it sets this profile's WebRTC policy to `disable_non_proxied_udp`, so
WebRTC traffic either goes through the tunnel (TURN over TCP) or does not happen;
the policy is removed when the proxy is switched off. Two consequences to know
about: calls in the proxied profile may connect slower or degrade (they lose
direct UDP), and if another extension controls the WebRTC policy, MagicProxy
cannot override it — it reports this in the popup and core log. Verify yourself at
browserleaks.com/webrtc with the proxy on.

**DNS.** The operating system resolves the proxy server name before connecting.
VLESS and SOCKS5 forward destination hostnames to the proxy. The RemoteDNS
setting applies only to WireGuard. Direct routes use ordinary DNS settings.

**SSH profiles verify the server's host key — and refuse to run without one.**
An SSH tunnel that accepts any host key hands your password to the first
man-in-the-middle on the path, so the `hostKey` field is mandatory: obtain it
from the server operator over an independently trusted channel. `ssh-keyscan -t
ed25519 <server>` obtains a candidate key from the current network; compare its
fingerprint with the operator's trusted value before pasting the `ssh-ed25519
AAAA…` line into the profile. A network scan alone does not establish trust.
A profile without a host key will not start.

**Credentials are stored unencrypted on your device.** Server addresses, UUIDs,
passwords and keys live in this browser profile's `chrome.storage.local`, protected
only by your operating-system account. Anyone with access to your unlocked Windows
user session can read them. While the proxy runs, a generated core configuration
containing the same values also exists in a temporary directory.

**The proxy is fail-closed by design.** If the background component dies while the
proxy is on, the browser profile keeps pointing at the (now dead) local endpoint
rather than silently falling back to a direct connection. You will lose
connectivity in that profile instead of leaking traffic. This is intentional.

---

## Supply chain

MagicCore 0.1.1 ships with the Windows host. The build verifies the pinned archive,
the manifest and the Windows client. The host checks the client digest before use.
The MagicCore folder contains the license, third-party notices, dependency sources
and software bill of materials. Reinstall the matching Windows package to restore
a missing or damaged client.

Compare the following result with `SHA256SUMS.txt` from the same release.

```powershell
Get-FileHash .\MagicProxy-Setup-0.4.1.exe -Algorithm SHA256
```

**The Windows host and installer are currently unsigned.** Code signing is
planned but has not been configured. SmartScreen may warn on unrecognized builds;
a valid signature alone does not guarantee immediate SmartScreen reputation.
SHA-256 and build provenance are separate checks and do not replace Authenticode.

---

## Scope

**In scope:** the browser extension, the native messaging host, the installer, and
the core configuration MagicProxy generates.

**Out of scope** is the security or trustworthiness of a proxy server you choose.
