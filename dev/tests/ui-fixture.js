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
  profiles, activeProfileId: profiles[0]?.id || null,
  desired: { on, profileId: profiles[0]?.id || null },
  routing: { mode: "all", directDomains: [], proxyDomains: [] },
  appearanceTheme: query.get("theme") || storedTheme || "system",
};
const listeners = [];
const calls = [];
const checkResults = new Map();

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
    getURL: path => "/" + path,
    openOptionsPage() { location.href = "/src/options/options.html"; },
    sendMessage(request, callback) {
      record(request.cmd);
      let response;
      switch (request.cmd) {
        case "hostVersion":
          response = unavailable ? { ok: false, error: "Specified native messaging host not found." }
            : { ok: true, data: query.has("store")
              ? { host: "0.3.0", singbox: "1.14.2-magicproxy.3" }
              : { host: "0.2.1", singbox: "1.13.16" } };
          break;
        case "networkAdapters":
          response = { ok: true, data: { names: ["Ethernet", "Wi-Fi"] } };
          break;
        case "state":
          if (query.has("loseAfter") && calls.filter(cmd => cmd === "state").length >= Number(query.get("loseAfter"))) unavailable = true;
          response = { ok: true, data: {
            on, running: on && !unavailable && !updating && scenario !== "retry",
            healing: on && unavailable, port: 10824, uptimeSec: 2538,
            updating, webrtcGuarded: on,
            connectionCheck: on && query.has("checked") ? { ip: "203.0.113.10", latencyMs: 120, checkedAt: Date.now() } : null,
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
      setTimeout(() => callback(response), Number(query.get("delay")) || 20);
    },
  },
  tabs: { create({ url }) { location.href = url; } },
};
