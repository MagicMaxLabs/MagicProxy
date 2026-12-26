import {t} from './i18n.js';
const KEYS = {
  adapter_unavailable: "adapterUnavailable",
  adapter_unsupported: "adapterUnsupported",
  adapter_list_failed: "adapterListFailed",
  invalid_profile:'errInvalidProfile',invalid_config:'configInvalid',core_start_failed:'errCoreStart',core_stop_failed:'errCoreStop',
  update_not_approved:'errCorePolicyPending',update_failed:'updFailed',update_busy:'errUpdateBusy',core_missing:'errCoreMissing',
  host_error:'errHostOperation',unknown_request:'errHostOperation',
  probe_busy: "probeBusy",
  probe_changed: "probeChanged",
  probe_failed: "probeFailed",
  tcp_dial_timeout: "probeTcpTimeout",
  tcp_dial_failed: "probeTcpFailed",
  reality_handshake_failed: "probeRealityHandshake",
  reality_auth_failed: "probeRealityAuth",
  tls_failed: "probeTlsFailed",
  timeout: "probeTimeout",
  cancelled: "probeChanged",
  proxy_request_failed: "probeFailed",
  auth_failed: "probeAuthFailed",
  protocol_error: "probeProtocol",
  udp_unsupported: "probeUdp",
  ss_remote_closed_before_salt: "probeSsClosed",
  probe_host: "probeHost",
  probe_missing: "probeMissing",
  probe_response: "probeResponse",
  probe_routing: "probeRouting",
  probe_start: "probeStart",
  probe_unsupported: "probeUnsupported",
  probe_wireguard: "probeWireGuard",
  browser_clock_endpoint: "environmentTrialEndpointUnavailable",
  browser_clock_denied: "environmentTrialDenied",
  browser_clock_timeout: "environmentTrialApprovalTimeout",
  browser_clock_unsupported: "environmentTrialHostUpdate",
  site_route_invalid: "siteRouteInvalid",
  site_routes_legacy_bypass: "siteRoutesLegacyBypass",
};
export function humanError(error) {
  const message = typeof error === 'string' ? error : error?.message || error?.error || '';
  if (message === "unsupported link scheme") return t("unknownScheme");
  if (message === "Nested subscription URL") return t("nestedSubscription");
  if (message === "Malformed share link or encoded settings") return t("malformedLink");
  if (message.startsWith("Invalid profile field:")) return t("errInvalidProfile");
  if (message.startsWith("shadowsocks:")) return t(message.includes("plugins") ? "ssPlugin" : "malformedLink");
  const key = KEYS[error?.code];
  if (key) return t(key);
  // Browser-generated errors do not carry our protocol's stable error code.
  if (/native messaging host not found/i.test(message)) return t('errHostMissing');
  if (/sing-box binary not found/i.test(message)) return t('errCoreMissing');
  if (/disconnected|Native host has exited/i.test(message)) return t('errHostDied');
  if (/Access to the specified native messaging host is forbidden/i.test(message)) return t('errHostForbidden');
  if (/ssh: hostKey is not set/i.test(message)) return t('errSshHostKey');
  return message;
}

export function importErrorSummary(errors) {
  if (!errors.length) return "";
  const rows = errors.slice(0, 10).map(({ lineNumber, error }) => t("importErrorLine", [String(lineNumber), humanError(error)]));
  return t("importedErrors", [String(errors.length), rows.join(" · ")]);
}
