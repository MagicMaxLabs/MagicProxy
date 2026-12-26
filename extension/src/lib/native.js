// Native Messaging client: request/response over a long-lived port to the Go host.
//
// Chrome launches the host process on connectNative() and terminates it when the
// port disconnects. We keep the port alive while a proxy is active and reconnect
// lazily on demand.

import { NATIVE_HOST_NAME } from "../common/constants.js";

let port = null;
let seq = 0;
const pending = new Map(); // id -> { resolve, reject, timer }
const eventListeners = new Set(); // (event) => void

function nextId() {
  seq += 1;
  return `req-${Date.now()}-${seq}`;
}

function handleMessage(msg) {
  if (msg && msg.event) {
    for (const fn of eventListeners) {
      try {
        fn(msg);
      } catch (e) {
        console.error("[native] event listener error", e);
      }
    }
    return;
  }
  const entry = msg && msg.id ? pending.get(msg.id) : null;
  if (!entry) return;
  clearTimeout(entry.timer);
  pending.delete(msg.id);
  if (msg.ok) entry.resolve(msg.result ?? {});
  else {
    const error = new Error(msg.error || "native host error");
    error.code = msg.code || 'host_error';
    entry.reject(error);
  }
}

function handleDisconnect(session) {
  if (port !== session) return;
  const err = chrome.runtime.lastError;
  const reason = err ? err.message : "disconnected";
  console.warn("[native] host disconnected:", reason);
  port = null;
  for (const [, entry] of pending) {
    clearTimeout(entry.timer);
    entry.reject(new Error(`native host disconnected: ${reason}`));
  }
  pending.clear();
  for (const fn of eventListeners) {
    try {
      fn({ event: "disconnected", payload: { reason } });
    } catch (_) {
      /* ignore */
    }
  }
}

export function connect() {
  if (port) return port;
  const session = chrome.runtime.connectNative(NATIVE_HOST_NAME);
  port = session;
  session.onMessage.addListener(msg => { if (port === session) handleMessage(msg); });
  session.onDisconnect.addListener(() => handleDisconnect(session));
  return port;
}

export function disconnect() {
  if (port) {
    const session = port;
    handleDisconnect(session);
    try {
      session.disconnect();
    } catch (_) {
      /* ignore */
    }
  }
}

export function isConnected() {
  return port !== null;
}

export function onEvent(fn) {
  eventListeners.add(fn);
  return () => eventListeners.delete(fn);
}

/**
 * Send a request and await the correlated response.
 * @param {string} type
 * @param {object} payload
 * @param {number} timeoutMs
 */
export function request(type, payload = {}, timeoutMs = 15000, expectedPort = null) {
  return new Promise((resolve, reject) => {
    if (expectedPort && port !== expectedPort) {
      reject(new Error("native host session changed before the request"));
      return;
    }
    let p;
    try {
      p = connect();
    } catch (e) {
      reject(new Error(`cannot start native host: ${e.message}`));
      return;
    }
    const id = nextId();
    const timer = setTimeout(() => {
      pending.delete(id);
      if (type === 'updateCore') {
        // Closing the native session cancels its host-scoped transaction. A late
        // successful response must never swap binaries after this caller timed out.
        if (port === p) disconnect();
      }
      reject(new Error(`native host timeout for "${type}"`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    try {
      p.postMessage({ id, type, payload });
    } catch (e) {
      clearTimeout(timer);
      pending.delete(id);
      reject(new Error(`failed to post to native host: ${e.message}`));
    }
  });
}

async function requestWithAdapter(type, payload, timeoutMs) {
  const name = payload.profile?.bindInterface;
  if (!name) return request(type, payload, timeoutMs);

  const session = connect();
  try {
    const result = await request("checkNetworkAdapter", { name }, 5000, session);
    if (result.available !== true) {
      const error = new Error("native host did not validate the network adapter");
      error.code = "adapter_unsupported";
      throw error;
    }
  } catch (error) {
    if (error.code === "unknown_request" || /unknown request type/i.test(error.message)) {
      error.code = "adapter_unsupported";
    }
    throw error;
  }
  return request(type, payload, timeoutMs, session);
}

export const native = {
  ping: () => request("ping"),
  version: () => request("version"),
  networkAdapters: () => request("networkAdapters"),
  start: (payload) => requestWithAdapter("start", payload, 30000),
  stop: () => request("stop", {}, 30000),
  status: () => request("status"),
  browserClockStart: (payload) => request("browserClockStart", payload, 120000),
  browserClockStop: () => port ? request("browserClockStop", {}, 8000, port) : Promise.resolve(),
  browserClockStatus: () => port ? request("browserClockStatus", {}, 5000, port) : Promise.resolve({ active: false }),
  test: (profile, routing) => {
    const payload = { profile };
    if (routing) {
      const { final, rules, remoteDns } = routing;
      payload.routing = { final, rules, remoteDns };
    }
    return requestWithAdapter("test", payload, 30000);
  },
  checkConnection: (profile, activeOnly) => requestWithAdapter("checkConnection", { profile, activeOnly }, 35000),
  checkEnvironment: (profile) => requestWithAdapter("checkConnection", { profile, activeOnly: true, timeZone: true }, 35000),
  checkUpdate: () => request("checkUpdate", {}, 45000),
  updateCore: async (prepare) => {
    const session = connect();
    const { coreUpdateApproved } = await request("ping", {}, 5000, session);
    if (coreUpdateApproved !== true) {
      const error = new Error("native host has not confirmed an approved core update");
      error.code = "update_not_approved";
      throw error;
    }
    await prepare();
    return request("updateCore", {}, 15 * 60 * 1000, session);
  },
  cancelUpdate: () => request('cancelUpdate'),
};
