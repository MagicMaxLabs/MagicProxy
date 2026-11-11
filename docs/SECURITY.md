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

**DNS.** Destination hostnames are resolved through the tunnel, so they are not
exposed to your local network. One exception is unavoidable: the hostname of your
own proxy server is resolved locally by your operating system's resolver, because
that lookup has to happen before the tunnel exists. Use a server address that is
not itself subject to DNS interference, or specify it by IP.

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

The networking core is [sing-box](https://github.com/SagerNet/sing-box) by SagerNet
(GPL-3.0-or-later). It is **bundled inside the installer** at a pinned version — the
installer downloads nothing at install time, so installation works on a network
where GitHub is unreachable. The pinned version and a link to its corresponding
source are in [`third-party/sing-box/`](../app/third-party/sing-box/).

Every MagicProxy binary is built in public GitHub Actions CI from the tagged commit,
with build provenance attested via Sigstore. Verify a download:

```powershell
Get-FileHash .\MagicProxy-Setup.exe -Algorithm SHA256
```

Compare against `SHA256SUMS.txt` in the release. With the GitHub CLI you can also
verify provenance cryptographically:

```
gh attestation verify MagicProxy-Setup.exe --repo MagicMaxLabs/MagicProxy
```

**The Windows host and installer are currently unsigned.** Code signing is
planned but has not been configured. SmartScreen may warn on unrecognized builds;
a valid signature alone does not guarantee immediate SmartScreen reputation.
SHA-256 and build provenance are separate checks and do not replace Authenticode.

Antivirus engines regularly flag proxy tools written in Go as false positives. If
yours objects, the source and the CI build log for that exact binary are public.

---

## Scope

**In scope:** the browser extension, the native messaging host, the installer, and
the core configuration MagicProxy generates.

**Out of scope:** vulnerabilities in sing-box itself (report those upstream), and the
security or trustworthiness of the proxy server you choose to connect to.
