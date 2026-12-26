// Profile storage (chrome.storage.local) — CRUD over the normalized profile schema
// documented in docs/PROTOCOL.md.

import { STORAGE_KEYS, PROXY_MODE } from "../common/constants.js";
import { validateProfile, connectionFingerprint } from "./schema.js";
import { siteHostname, supportsSiteRoutes } from "./proxy.js";

let worker = false;
let writes = Promise.resolve();
export function configureProfileStoreWorker() { worker = true; }
export function serializeProfileMutation(fn) {
  const result = writes.then(fn);
  writes = result.catch(() => {});
  return result;
}
function command(operation, payload) {
  return new Promise((resolve, reject) => chrome.runtime.sendMessage({cmd: 'profileMutation', operation, payload}, response => {
    const error = chrome.runtime.lastError;
    if (error || !response?.ok) {
      const failure = new Error(error?.message || response?.error || 'No response from profile store');
      failure.code = response?.code || 'host_error';
      reject(failure);
    }
    else resolve(response.data);
  }));
}

function uuid() {
  return crypto.randomUUID();
}

export async function listProfiles() {
  const data = await chrome.storage.local.get(STORAGE_KEYS.PROFILES);
  return data[STORAGE_KEYS.PROFILES] || [];
}

export async function getProfile(id) {
  const profiles = await listProfiles();
  return profiles.find((p) => p.id === id) || null;
}

export async function saveProfile(profile) {
  if (!worker) return command('save', profile);
  profile = validateProfile(profile);
  const profiles = await listProfiles();
  if (!profile.id) profile.id = uuid();
  const idx = profiles.findIndex((p) => p.id === profile.id);
  if (idx >= 0) profiles[idx] = profile;
  else profiles.push(profile);
  await chrome.storage.local.set({ [STORAGE_KEYS.PROFILES]: profiles });
  return profile;
}

export async function deleteProfile(id) {
  if (!worker) return command('delete', id);
  const profiles = await listProfiles();
  const next = profiles.filter((p) => p.id !== id);
  await chrome.storage.local.set({ [STORAGE_KEYS.PROFILES]: next });
  const active = await getActiveProfileId();
  if (active === id) await setActiveProfileId(null);
}

// Отпечаток профиля для дедупликации: тип, адрес и учётные данные. Имя в
// отпечаток не входит — провайдеры меняют «имя» записи в подписке при каждом
// обновлении, и по имени один и тот же сервер считался бы новым.
const fingerprint = connectionFingerprint;

/**
 * Импорт списка профилей с дедупликацией. Повторный импорт той же подписки
 * раньше удваивал все записи — теперь совпадающие с существующими пропускаются.
 * @returns {{added: object[], skipped: number}}
 */
export async function importProfiles(list) {
  if (!worker) return command('import', list);
  if (!Array.isArray(list) || list.length > 10000) throw new Error('Invalid profile list');
  // Validate the entire batch before writing; an invalid tail must not partially import.
  list = list.map(validateProfile);
  const existing = await listProfiles();
  const seen = new Set(existing.map(fingerprint));
  const added = [];
  let skipped = 0;
  for (const p of list) {
    const fp = fingerprint(p);
    if (seen.has(fp)) {
      skipped++;
      continue;
    }
    seen.add(fp);
    const saved = { ...p, id: uuid() };
    added.push(saved);
    existing.push(saved);
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.PROFILES]: existing });
  if (!(await getActiveProfileId()) && existing.length) await setActiveProfileId(existing[0].id);
  return { added, skipped };
}

export async function getActiveProfileId() {
  const data = await chrome.storage.local.get(STORAGE_KEYS.ACTIVE_PROFILE_ID);
  return data[STORAGE_KEYS.ACTIVE_PROFILE_ID] || null;
}

export async function setActiveProfileId(id) {
  if (!worker) return command('select', id);
  await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_PROFILE_ID]: id });
}

export async function getRouting() {
  const data = await chrome.storage.local.get(STORAGE_KEYS.ROUTING);
  return (
    data[STORAGE_KEYS.ROUTING] || {
      mode: PROXY_MODE.ALL,
      // for PROXY_MODE.RULES:
      proxyDomains: [],
      directDomains: [],
      bypass: [],
      // sing-box side routing:
      final: "proxy",
      rules: [],
    }
  );
}

export async function getDefaultAdapter() {
  const data = await chrome.storage.local.get(STORAGE_KEYS.DEFAULT_ADAPTER);
  // null means automatic. An empty string is an explicit system route.
  return data[STORAGE_KEYS.DEFAULT_ADAPTER] ?? null;
}

export async function setDefaultAdapter(name) {
  if (!worker) return command("defaultAdapter", name);
  await chrome.storage.local.set({ [STORAGE_KEYS.DEFAULT_ADAPTER]: name });
}

export async function setRouting(routing) {
  if (!worker) return command('routing', routing);
  if (!routing || !['all','rules'].includes(routing.mode) ||
      ['proxyDomains','directDomains','bypass'].some(key => routing[key] !== undefined && (!Array.isArray(routing[key]) || routing[key].some(v => typeof v !== 'string'))) ||
      (routing.final !== undefined && !['proxy','direct'].includes(routing.final)) ||
      (routing.rules !== undefined && !Array.isArray(routing.rules))) throw new Error('Invalid routing');
  if (Object.keys(routing.siteRoutes || {}).length && !supportsSiteRoutes(routing)) {
    const error = new Error("Site rules conflict with native bypass settings");
    error.code = "site_routes_legacy_bypass";
    throw error;
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.ROUTING]: routing });
}

export async function setSiteRoute(host, route) {
  if (!worker) return command("siteRoute", { host, route });
  if (typeof host !== "string" || !host || siteHostname("https://" + host) !== host ||
      !["direct", "proxy", null].includes(route)) {
    const error = new Error("Invalid site rule");
    error.code = "site_route_invalid";
    throw error;
  }
  const routing = await getRouting();
  const siteRoutes = { ...routing.siteRoutes };
  if (route === null) delete siteRoutes[host];
  else siteRoutes[host] = route;
  await setRouting({ ...routing, siteRoutes });
}
