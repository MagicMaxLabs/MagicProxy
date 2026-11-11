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
  probe_host: "probeHost",
  probe_missing: "probeMissing",
  probe_response: "probeResponse",
  probe_routing: "probeRouting",
  probe_start: "probeStart",
  probe_unsupported: "probeUnsupported",
  probe_wireguard: "probeWireGuard",
};
export function humanError(error) {
  const message = typeof error === 'string' ? error : error?.message || error?.error || '';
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
