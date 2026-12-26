# Privacy Policy — MagicProxy

**Last updated: 26 December 2026**

## Short version

MagicProxy operates no proxy service, account system, telemetry endpoint or
analytics. It stores your configuration on your computer and routes traffic to
the server you choose. The developers do not automatically receive your profiles,
traffic or diagnostics. Data you voluntarily submit in a support message is
received through that support channel.

## What the software handles

**Proxy server configuration that you enter.** Server addresses, ports, UUIDs,
passwords, pre-shared keys and similar values. This is authentication information.
It is stored locally in your browser profile (`chrome.storage.local`), it is **not**
synced to your Google account, and it is sent only to the MagicProxy background
component running on the same computer, which needs it to configure the networking
core.

**Subscription import.** When you import an HTTPS subscription link, the
extension asks Chrome for access to that website. It sends a one-time request
to the link you entered. The website receives the link, which may contain a
subscription token, and ordinary request metadata. The request omits cookies
and referrer data. MagicProxy saves the imported profiles locally. It does not
store the subscription URL or refresh it in the background.

**Network adapter selection.** The Windows component provides the names of active
physical adapters to the extension. Automatic mode prefers active physical Ethernet for supported connections. Your explicit adapter choice is stored in this
browser profile's extension settings. A choice for a specific connection is
stored in that connection profile and included in its export.

**Your on/off state, routing rules and runtime diagnostics.** Stored locally in
the same way, including the latest status/error and automatic recovery state.

**Diagnostic log lines produced by the networking core.** Kept in memory for display
in the extension settings. Not written to disk by the extension, and not transmitted.
The core uses the `warn` log level, which avoids routine per-connection history.
Warnings and errors can still contain destination hostnames, IP addresses and
connection details. The extension keeps at most 200 log entries in worker memory.
Review logs and exported profiles before voluntarily sharing them with anyone.

**A generated core configuration file.** While the proxy runs, the background
component writes a configuration file containing your server details to a temporary
directory owned by that host process on your computer. Normal stopping/exiting
removes the configuration; validation files are removed after the check. A forced
crash can leave files behind. Later hosts remove old directories only when the
owning process is no longer alive; uninstall does not wipe the shared temporary
tree because another browser profile may still be using it.

The host reports local transfer totals and elapsed time for the current core session. The popup calculates rates from consecutive samples. MagicProxy does not send these counters to the developers.

## What is never collected

MagicProxy does not inspect page contents, cookies or form data, and does not
automatically transmit browsing history, analytics or crash reports to its
developers. Proxying necessarily processes destinations, and diagnostic error
lines can include destination information as described above.

The extension declares **no required host permissions** or content scripts.
For subscription import, it requests optional access only to the HTTPS host
entered by the user. Chrome can retain that permission for future imports.
Its required permissions are `activeTab`, `proxy`, `privacy`, `storage`,
`nativeMessaging` and `alarms`. When you open the toolbar popup, it uses
`activeTab` to read the current site's hostname for quick routing rules.
The popup stores only the hostname and chosen route when you add a rule,
in local extension storage. It does not save the full URL or send it to the
Windows component or the developers. The extension changes the browser's WebRTC policy through the
`privacy` API. While the proxy is on it requests `disable_non_proxied_udp`.
When the proxy is switched off it clears the setting it applied.

The optional time-zone trial uses a local Chrome DevTools connection approved
by the user in Chrome. The Windows component uses target metadata to locate
the test tab and scope the time-zone setting. It reads the effective time zone
and offset in the test tab before opening BrowserScan. BrowserScan receives
ordinary page request metadata according to the browser's routing settings.
The extension remembers locally whether to preselect a zone on a manual
environment check. This preference does not start a DevTools connection.
The address pasted for comparison stays in the diagnostics page. The IPv4 and
IPv6 links open ipify in separate tabs using the browser's routing rules.

## Network connections the software makes by design

1. **To the proxy server you configure.** That server carries your traffic and sees
   your IP address and your destinations. We have no relationship with it — choose a
   server you trust.
2. **To DNS resolvers.** The operating system resolves the proxy server name before connecting.
   VLESS and SOCKS5 forward destination hostnames to the proxy. The RemoteDNS
   setting applies only to WireGuard. Direct routes use ordinary DNS settings.
3. **To GitHub and its release delivery hosts**, when you open a download link
   for the companion application. These services see your IP and ordinary
   request metadata. The Windows installer and portable archive include the
   core. This release disables in-app core downloads and update checks.
4. **To ipify** (`api64.ipify.org`) when checking a saved connection, when the open popup needs a fresh result for the active connection, or periodically while the proxy is running unless you disable background checks. These checks are on by default and run about every two minutes while connected.
   The fixed HTTPS request goes through the proxy
   being checked. ipify sees the exit IP and ordinary request metadata. The exit
   IP, elapsed time and outcome are retained in extension memory.
5. **To ipwho.is** when you run the environment check. The Windows component
   sends the exit IP from ipify through the same active proxy to estimate its
   time zone. The service receives the queried IP and ordinary request
   metadata. The result is displayed locally. Periodic connection checks
   use ipify only.
6. **To pages you open explicitly**, such as the extension store, documentation
   and support links. Their own privacy policies apply.

Technical update pauses keep the proxy setting and WebRTC restriction while ON;
user OFF clears them. Browser policies or other extensions can prevent these
settings from taking effect; the interface reports that limitation.

## Limited Use disclosure

Our use of information received from Google APIs adheres to the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq),
including the Limited Use requirements.

## Data deletion

Removing the extension deletes its local storage, including your server profiles.
Uninstalling the background component removes its installed files and only the
browser registrations still owned by that installation. It does not delete
extension profiles, another installation's registration or a live neighbouring
host's temporary files. After a forced crash, residual temporary configurations
may require manual removal once their owning process has stopped. MagicProxy has
no developer-operated server-side profile or traffic data to delete.

## Changes to this policy

Material changes will be noted in the project's `CHANGELOG.md` and in the release
notes, and this date will be updated.

## Contact

**magicmaxlabs@gmail.com** · https://github.com/MagicMaxLabs/MagicProxy/issues
