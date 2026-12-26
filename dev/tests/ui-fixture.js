// Only ui_preview.py injects this test double. No proxy or native APIs exist here.
const query = new URLSearchParams(location.search);
const scenario = query.get("state") || "off";
const language = query.get("lang") === "en" ? "en" : "ru";
let unavailable = scenario === "error" || scenario === "lostOn";
let on = ["on", "lostOn", "updateOn", "retry"].includes(scenario);
let updating = scenario.startsWith("update");
const profiles = scenario === "empty" || query.has("empty") ? [] : [{
  id: "test-nl", name: query.get("long") ? "Очень длинное название подключения — ".repeat(8) : "Amsterdam",
  type: "vless", server: "nl.demo.example", port: 443,
  config: { uuid: "00000000-0000-0000-0000-000000000000" },
}];
if (query.has("batch")) {
  profiles.push({ id: "test-offline", name: "Offline server", type: "socks", server: "offline.demo.example", port: 1080 });
}
const storedTheme = localStorage.getItem("magicproxy-ui-fixture-theme");
const data = {
  defaultAdapter: query.get("adapter"),
  autoConnectionCheck: query.has("checksOff") ? false : undefined,
  profiles, activeProfileId: profiles[0]?.id || null,
  desired: { on, profileId: profiles[0]?.id || null },
  routing: { mode: "all", directDomains: [], proxyDomains: [] },
  appearanceTheme: query.get("theme") || storedTheme || undefined,
};
const listeners = [];
const calls = [];
const checkResults = new Map();
let geoClockId;
let reading;
let interrupted = query.has("clockTimeout");

window.addEventListener("load", async () => {
  await document.fonts.ready;
  document.documentElement.dataset.fixtureFonts = [...document.fonts]
    .map(font => `${font.family}:${font.weight}:${font.status}`).join(",");
});

function record(command) {
  calls.push(command);
  // Observable diagnostics for browser checks, without exposing runtime internals.
  document.documentElement.dataset.fixtureCalls = calls.join(",");
}

function getMessage(key, substitutions = []) {
  const entry = messages[key];
  if (!entry) return "";
  let text = entry.message;
  const values = Array.isArray(substitutions) ? substitutions : [substitutions];
  for (const [name, placeholder] of Object.entries(entry.placeholders || {})) {
    text = text.replaceAll(new RegExp("\\$" + name + "\\$", "gi"), () => values[Number(placeholder.content.slice(1)) - 1] ?? "");
  }
  return text;
}

window.chrome = {
  privacy: { network: { webRTCIPHandlingPolicy: { get: async () => ({
    value: on ? "disable_non_proxied_udp" : "default", levelOfControl: "controlled_by_this_extension",
  }) } } },
  i18n: { getMessage, getUILanguage: () => language },
  storage: {
    onChanged: { addListener: (listener) => listeners.push(listener) },
    local: {
      async get(keys) {
        if (typeof keys === "string") return { [keys]: structuredClone(data[keys]) };
        return Object.fromEntries((Array.isArray(keys) ? keys : Object.keys(keys)).map(key => [key, structuredClone(data[key]) ]));
      },
      async set(values) {
        const changes = {};
        for (const [key, value] of Object.entries(values)) {
          changes[key] = { oldValue: data[key], newValue: value };
          data[key] = structuredClone(value);
        }
        if (values.appearanceTheme) localStorage.setItem("magicproxy-ui-fixture-theme", values.appearanceTheme);
        listeners.forEach(listener => listener(changes, "local"));
      },
    },
  },
  runtime: {
    getManifest: () => ({ version: "0.4.1" }),
    getURL: path => "/" + path,
    openOptionsPage() { location.href = "/src/options/options.html"; },
    sendMessage(request, callback) {
      record(request.cmd);
      let response;
      switch (request.cmd) {
        case "browserClockStatus":
          response = { ok: true, data: { connected: on, geoClockId, reading } };
          if (interrupted) {
            response.data.failure = chrome.i18n.getMessage("environmentTrialTimeout");
            response.data.retryZone = "Asia/Tokyo";
          }
          break;
        case "browserClockDismiss":
          interrupted = false;
          response = { ok: true };
          break;
        case "browserClockRetry":
          interrupted = false;
          reading = { zone: "Asia/Tokyo", offsetMinutes: 540, profile: true };
          response = { ok: true, data: reading };
          break;
        case "checkActiveEnvironment":
          geoClockId = on ? crypto.randomUUID() : undefined;
          response = { ok: true, data: on ? {
            ip: query.has("ipv6") ? "2001:db8::1" : "203.0.113.10", profileName: "Local QA",
            latencyMs: 42, timeZone: query.has("geoFail") ? undefined : "Asia/Tokyo", geoClockId,
          } : { code: "probe_environment_inactive" } };
          break;
        case "browserClockStart":
          reading = { zone: request.zone, offsetMinutes: 540, profile: request.profile };
          response = { ok: true, data: reading };
          break;
        case "browserClockStop":
          reading = undefined;
          response = { ok: true };
          break;
        case "hostVersion":
          response = unavailable ? { ok: false, error: "Specified native messaging host not found." }
            : { ok: true, data: query.has("store")
              ? { host: "0.3.0", singbox: "1.14.2-magicproxy.3" }
              : { host: "0.4.1", engine: "MagicCore", singbox: "0.1.1" } };
          break;
        case "networkAdapters":
          response = { ok: true, data: query.has("wifiOnly")
            ? { names: ["Wi-Fi"], ethernet: "" }
            : { names: ["Ethernet", "Wi-Fi"], ethernet: "Ethernet" } };
          break;
        case "profileMutation":
          if (request.operation === "defaultAdapter") data.defaultAdapter = request.payload;
          response = { ok: request.operation === "defaultAdapter" };
          break;
        case "state":
          if (query.has("loseAfter") && calls.filter(cmd => cmd === "state").length >= Number(query.get("loseAfter"))) unavailable = true;
          response = { ok: true, data: {
            on, running: on && !unavailable && !updating && scenario !== "retry",
            healing: on && unavailable, port: 10824, uptimeSec: 2538,
            updating, webrtcGuarded: on,
            traffic: on && query.has("meter") ? {
              session: "preview", elapsedMs: Math.round(performance.now()),
              downloadBytes: 240000000 + Math.round(performance.now() * 3500),
              uploadBytes: 16000000 + Math.round(performance.now() * 384),
            } : null,
            connectionCheck: on && query.has("checked") ? { ip: "203.0.113.10", latencyMs: 120, checkedAt: Date.now() } : null,
            clockFailure: interrupted ? chrome.i18n.getMessage("environmentTrialTimeout") : undefined,
            retryRequired: on && scenario === "retry",
            lastError: on && unavailable ? "Native host has exited" : null,
          } };
          break;
        case "enable": on = true; response = { ok: true }; break;
        case "disable": on = false; response = { ok: true }; break;
        case "setProfile": data.activeProfileId = request.profileId; response = { ok: true }; break;
        case "logs": response = { ok: true, data: [{ line: "[test fixture] No native component or real connection is used." }] }; break;
        case "connectionChecks":
          response = { ok: true, data: [...checkResults].map(([id, result]) => ({ id, result })) };
          break;
        case "checkActiveNow":
        case "checkConnection": {
          const result = request.profileId === "test-offline"
            ? { code: "probe_failed", checkedAt: Date.now() }
            : { ip: "203.0.113.10", latencyMs: 120, checkedAt: Date.now() };
          checkResults.set(request.profileId, result);
          response = { ok: true, data: result };
          break;
        }
        case "checkUpdate": {
          const versions = {
            legacy: { current: "1.13.14", latest: "1.14.2", updateAvailable: true },
            approved: { current: "1.13.14", latest: "1.14.2", approved: "1.13.16", policyReady: true, updateAvailable: true },
            current: { current: "1.13.16", latest: "1.14.2", approved: "1.13.16", policyReady: true, updateAvailable: false },
            incomplete: { current: "1.13.14", policyReady: true, updateAvailable: true },
            unknown: { current: "unknown", latest: "undefined", updateAvailable: true },
          };
          response = { ok: true, data: versions[query.get("updateCheck")] || { current: "1.13.14", policyReady: false } };
          break;
        }
        default: response = { ok: false, error: "Unsupported fixture command" };
      }
      if (!callback) return Promise.resolve(response);
      setTimeout(() => callback(response), Number(query.get("delay")) || 20);
    },
  },
  tabs: { async query() { return [{ id: 1, url: "https://shop.example.org/" }]; }, create({ url }) { location.href = url; } },
};
