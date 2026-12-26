// Песочница расширения: настоящие модули (parse, profiles, proxy,
// service-worker) на Node с подменённым chrome.*. Словарь i18n — настоящий en.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = process.env.EXT_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../extension");
const mod = (p) => import(pathToFileURL(ROOT + p).href);

const passed = [], failed = [];
const check = (name, cond, extra = "") => {
  (cond ? passed : failed).push(name);
  console.log((cond ? "PASS " : "FAIL ") + name + (cond ? "" : "  <<< " + JSON.stringify(extra).slice(0, 300)));
};

// --- мок chrome --------------------------------------------------------------
const messages = JSON.parse(readFileSync(ROOT + "/_locales/en/messages.json", "utf-8"));
function getMessage(key, subs) {
  const e = messages[key];
  if (!e) return "";
  let m = e.message;
  const list = Array.isArray(subs) ? subs : subs != null ? [subs] : [];
  for (const [name, ph] of Object.entries(e.placeholders || {})) {
    const idx = Number(ph.content.slice(1)) - 1;
    m = m.split("$" + name.toUpperCase() + "$").join(list[idx] ?? "");
  }
  return m;
}

const store = new Map();
const storage = {
  local: {
    get: async (key) => {
      if (typeof key === "string") return { [key]: structuredClone(store.get(key)) };
      const out = {};
      for (const k of Array.isArray(key) ? key : Object.keys(key)) out[k] = structuredClone(store.get(k));
      return out;
    },
    set: async (obj) => { for (const [k, v] of Object.entries(obj)) store.set(k, structuredClone(v)); },
  },
};

function makeSetting(initialLevel = "controllable_by_this_extension") {
  return {
    value: undefined, level: initialLevel,
    set: async function ({ value }) { this.value = value; if (this.level.startsWith("controllable")) this.level = "controlled_by_this_extension"; },
    get: async function () { return { value: this.value, levelOfControl: this.level }; },
    clear: async function () { this.value = undefined; if (this.level === "controlled_by_this_extension") this.level = "controllable_by_this_extension"; },
  };
}
const proxySetting = makeSetting();
const webrtcSetting = makeSetting();
webrtcSetting.get = async function () {
  return { value: this.value ?? "default", levelOfControl: this.level };
};

const alarms = { created: [], create(name, info) { this.created.push([name, info]); }, clear() {}, onAlarm: { addListener(fn) { this.fire = fn; } } };
const action = { badge: null, title: null,
  setIcon: async () => { throw new Error("no canvas in node"); },
  setBadgeText: async function (o) { this.badge = o.text; },
  setBadgeBackgroundColor: async () => {},
  setTitle: function (o) { this.title = o.title; } };

// Порт нативного хоста: управляемый мок со своей машиной состояний.
const nativeLog = [];
let corePort = 18500;
let holdUpdate = false, finishUpdate = null;
let coreUpdateApproved = true;
let holdNextEnvironmentCheck;
const hostState = { running: false, port: 0 };
let legacyClockHost = false;
let portListeners = [];
function makePort() {
  const port = {
    onMessage: { addListener: (f) => portListeners.push(f) },
    onDisconnect: { addListener: () => {} },
    disconnect() {},
    postMessage(msg) {
      nativeLog.push(msg);
      const reply = (result, ok = true) =>
        setTimeout(() => portListeners.forEach((f) => f(ok ? { id: msg.id, ok: true, result } : { id: msg.id, ok: false, error: result })), 0);
      if (legacyClockHost && ["browserClockStart", "browserClockStop"].includes(msg.type)) {
        return reply("unknown request type: " + msg.type, false);
      }
      switch (msg.type) {
        case "ping": return reply({ pong: true, coreUpdateApproved });
        case "version": return reply({ host: "0.2.0", singbox: "1.13.16" });
        case "status": return reply({ running: hostState.running, port: hostState.port, uptimeSec: 1 });
        case "checkNetworkAdapter": return reply({ available: true });
        case "networkAdapters": return reply({ names: ["Wi-Fi", "LAN 2"], ethernet: "LAN 2" });
        case "test":
          return msg.payload.profile.method === "not-a-cipher"
            ? reply("invalid cipher", false)
            : reply({ valid: true });
        case "checkConnection":
          if (msg.payload.timeZone && holdNextEnvironmentCheck) {
            holdNextEnvironmentCheck(reply);
            holdNextEnvironmentCheck = undefined;
            return;
          }
          return reply(msg.payload.profile.id === "p1" ? {
            ip: "203.0.113.10", latencyMs: 120,
            ...(msg.payload.timeZone ? { timeZone: "Asia/Tokyo" } : {}),
          } : { code: "probe_failed" });
          case "browserClockStart": return reply({ active: true, reading: { zone: "Asia/Tokyo", offsetMinutes: 540 } });
          case "browserClockStop": return reply({ active: false });
          case "browserClockStatus": return reply({ active: true });
        case "start":
          if (msg.payload.profile.server === "cannot-start.example") return reply("core failed to start", false);
          if (msg.payload.profile.bindInterface === "Broken adapter") return reply("core failed to start", false);
          hostState.running = true;
          hostState.port = msg.payload.inbound.port || corePort;
          return reply({ port: hostState.port });
        case "stop": hostState.running = false; hostState.port = 0; return reply({ stopped: true });
        case "updateCore":
          if (holdUpdate) { finishUpdate = () => reply({updated:true,version:'1.13.16'}); return; }
          return reply({ updated: true, version: "1.13.16" });
        case 'cancelUpdate':
          if (finishUpdate) { finishUpdate(); finishUpdate = null; }
          return reply({cancelled:true});
        default: return reply("unknown", false);
      }
    },
  };
  return port;
}
const emitHostEvent = (event, payload) => portListeners.forEach((f) => f({ event, payload }));

let messageListener = null;
const tabs = {
  created: [], updated: [],
  async create(o) { this.created.push(o.url); return { id: this.created.length }; },
  async update(id, options) { this.updated.push({id, ...options}); },
  async remove() {},
  onRemoved: { addListener(fn) { this.fire = fn; } },
};
globalThis.chrome = {
  storage, alarms, action, tabs,
  i18n: { getMessage, getUILanguage: () => "en-US" },
  proxy: { settings: proxySetting, ProxySettings: null },
  privacy: { network: { webRTCIPHandlingPolicy: webrtcSetting } },
  runtime: {
    lastError: null,
    getURL: (p) => "ext://" + p,
    connectNative: () => makePort(),
    onMessage: { addListener: (f) => (messageListener = f) },
    sendMessage: (msg, callback) => messageListener(msg, {id:"test-extension"}, callback),
    onStartup: { addListener: () => {} },
    onInstalled: { addListener: () => {} },
  },
};
chrome.proxy.settings.onChange = { addListener: () => {} };

const send = (msg) => new Promise((res) => { messageListener(msg, null, res); });
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

{
  const { withDefaultAdapter } = await mod("/src/lib/schema.js");
  const automatic = { name: "Wired", automatic: true };
  const unsupported = [
    { type: "wireguard" }, { type: "hysteria" }, { type: "hysteria2" }, { type: "tuic" },
    { type: "vless", transport: { type: "quic" } }, { type: "shadowsocks", shadowtls: { version: 3 } },
  ];
  check("Auto keeps unsupported transports on the system route",
    unsupported.every(p => !withDefaultAdapter(p, automatic).bindInterface));
  check("An explicit binding is passed through for validation even on an unsupported transport",
    unsupported.every(p => withDefaultAdapter({ ...p, bindInterface: "Manual" }, automatic).bindInterface === "Manual"));
  check("Ethernet is inherited only when available and no override exists",
    withDefaultAdapter({ type: "vless" }, automatic).bindInterface === "Wired"
    && !withDefaultAdapter({ type: "socks" }, { name: "", automatic: true }).bindInterface
    && !withDefaultAdapter({ type: "socks", bindInterface: "" }, automatic).bindInterface);
}

// === 1. parse.js =============================================================
{
  const { parseLink, parseSubscription } = await mod("/src/lib/parse.js");
  check('SOCKS4 version preserved', parseLink('socks4://u:p@proxy.example:1080').socksVersion === '4');
  check('SOCKS4a version preserved', parseLink('socks4a://u:p@proxy.example:1080').socksVersion === '4a');
  check('IPv6 normalized', parseLink('vless://id@[2001:db8::1]:443?security=tls').server === '2001:db8::1');
  const trojan = parseLink('trojan://p@proxy.example:443?sni=other.example&allowInsecure=true&alpn=h2&fp=chrome');
  check('Trojan default TLS preserves all parameters', trojan.tls.serverName === 'other.example' && trojan.tls.insecure && trojan.tls.alpn[0] === 'h2' && trojan.tls.utls.fingerprint === 'chrome');
  const matrix = [
    ['vless://id@proxy.example:443?security=reality&pbk=key&sid=01&type=grpc&serviceName=svc','vless'],
    ['vmess://'+Buffer.from(JSON.stringify({add:'proxy.example',port:443,id:'id',net:'ws',tls:'tls',path:'/ws',sni:'sni.example'})).toString('base64'),'vmess'],
    ['trojan://p@proxy.example:443?type=httpupgrade&path=/x','trojan'],
    ['anytls://p@proxy.example:443?sni=peer.example','anytls'],
    ['hy2://p@proxy.example:443?obfs=salamander&obfs-password=obfs','hysteria2'],
    ['tuic://id:p@proxy.example:443?congestion_control=bbr','tuic'],
    ['ssh://u:p@proxy.example:22?hostKey=ssh-ed25519%20fixture','ssh'],
    ['https://u:p@proxy.example:443?sni=peer.example','http'],
    ['socks5://u:p@proxy.example:1080','socks'],
  ];
  for(const [uri,type] of matrix) check('Share link matrix: '+type,parseLink(uri).type === type);
  const sip022 = parseLink("ss://2022-blake3-aes-128-gcm:WTx1mmB6JR4EMOgbEJDlDg%3D%3D@s.example.com:8388#t");
  check("parse: SIP022 ss:// импортируется", sip022.method === "2022-blake3-aes-128-gcm" && sip022.password === "WTx1mmB6JR4EMOgbEJDlDg==", sip022);
  const b64 = Buffer.from("aes-256-gcm:pa:ss:word").toString("base64");
  const colon = parseLink(`ss://${b64}@h.example.com:8388#x`);
  const legacy = parseLink(`ss://${btoa("aes-256-gcm:a:b@h.example.com:8388")}#legacy`);
  check("Shadowsocks legacy links preserve credentials and port", legacy.password === "a:b" && legacy.port === 8388);
  check("Shadowsocks links allow a slash after the port",
    parseLink("ss://aes-256-gcm:demo@[2001:db8::1]:8388/?extra=1").port === 8388);
  const pluginSubscription = parseSubscription(
    "ss://aes-256-gcm:demo@h.example.com:8388/?plugin=obfs-local\nss://aes-256-gcm:demo@other.example:8388");
  check("Unsupported Shadowsocks plugins are reported without importing broken profiles",
    pluginSubscription.profiles.length === 1 && pluginSubscription.errors[0]?.error.includes("plugins"));
  check("Standard HTTP and HTTPS proxy ports survive URL normalization",
    parseLink("http://proxy.example:80").port === 80 && parseLink("http://proxy.example").port === 80
    && parseLink("http://proxy.example:8080").port === 8080 && parseLink("https://proxy.example:443").port === 443);
  check("parse: пароль ss с двоеточиями цел", colon.password === "pa:ss:word", colon);
  const hy2 = parseLink("hysteria2://user:p%40ss@h.example.com:443/?sni=h.example.com#n");
  check("parse: hy2 user:pass не усечён", hy2.password === "user:p@ss", hy2);
  const ins = parseLink("vless://9d0b5c50-4e6f-4a3e-8b3a-000000000001@h.example.com:443?security=tls&allowInsecure=true#n");
  check("parse: allowInsecure=true работает", ins.tls.insecure === true, ins.tls);
  const hy1 = parseLink("hysteria://h.example.com:443?auth=a&obfs=xplus&obfsParam=secret#n");
  check("parse: hysteria1 секрет из obfsParam", hy1.hysteria1.obfs === "secret", hy1.hysteria1);
  const sub = parseSubscription("vless://9d0b5c50-4e6f-4a3e-8b3a-000000000001@a.example.com:443?security=tls#one\nмусорная строка");
  check("parse: подписка отделяет ошибки", sub.profiles.length === 1 && sub.errors.length === 1, sub);
}

// === Импорт HTTPS-подписки ==================================================
{
  const { readImport } = await mod("/src/lib/subscription.js");
  const restored = await readImport(JSON.stringify([{id:"old", type:"socks", server:"restore.example", port:1080}]));
  check("JSON import revalidates profiles and drops saved IDs", restored.profiles[0].server === "restore.example"
    && !Object.hasOwn(restored.profiles[0], "id"));
  let rejectedJson = false;
  try { await readImport('[{"type":"socks","server":"first.example","port":1080},{}]'); }
  catch { rejectedJson = true; }
  check("A malformed JSON tail aborts the whole import", rejectedJson);
  const url = "https://subscriptions.example/?token=synthetic";
  const originalFetch = globalThis.fetch;
  const originalPermissions = chrome.permissions;
  const permissions = [];
  const requests = [];
  let allowed = true;
  let response = () => new Response(Buffer.from("socks5://example.test:1080\ninvalid\n").toString("base64"));
  chrome.permissions = { async request(request) { permissions.push(request); return allowed; } };
  globalThis.fetch = async (target, options) => {
    requests.push({ target: String(target), options });
    return response();
  };
  async function importError(input = url) {
    try { await readImport(input); }
    catch (error) { return error.message; }
    return "";
  }
  try {
    const read = await readImport(url);
    check("HTTPS subscription downloads from one approved host and parses usable links",
      permissions[0].origins.join(",") === "https://subscriptions.example/*"
      && requests[0].target === url && requests[0].options.credentials === "omit"
      && requests[0].options.redirect === "manual" && requests[0].options.referrerPolicy === "no-referrer"
      && read.profiles[0]?.server === "example.test" && read.errors[0]?.lineNumber === 2);
    const manual = await readImport("https://proxy.example:8443?sni=proxy.example\nsocks5://another.example:1080");
    check("Pasted links including an HTTPS proxy still import without any request",
      manual.profiles.length === 2 && requests.length === 1 && permissions.length === 1);
    allowed = false;
    check("Denied permission or an HTTP subscription sends no request",
      /Allow access/.test(await importError()) && /HTTPS/.test(await importError("http://subscriptions.example/sub"))
      && requests.length === 1);
    allowed = true;
    response = () => Response.redirect("https://elsewhere.example/sub");
    check("A redirected subscription does not request the second host", /redirects/.test(await importError()));
    response = () => new Response("<html>sign in</html>");
    check("HTML responses fail without quoting their content", /did not return/.test(await importError()));
    response = () => new Response("socks5://example.test:1080\n", { headers: { "content-length": 3_000_000 } });
    const oversizedHeader = await importError();
    response = () => new Response(new Uint8Array(2_097_153));
    check("Download rejects declared and streamed oversize responses",
      /too large/.test(oversizedHeader) && /too large/.test(await importError()));
    response = () => { throw new TypeError("fetch failed: " + url); };
    const failed = await importError();
    check("Network failure hides the subscription token", /Could not connect/.test(failed) && !failed.includes("synthetic"));
    const cancelled = new AbortController();
    const before = requests.length;
    const pending = readImport(url, cancelled.signal).catch(e => e.name);
    cancelled.abort();
    check("Closing import during permission approval prevents download",
      await pending === "AbortError" && requests.length === before);
    const downloading = new AbortController();
    response = () => {
      downloading.abort();
      return new Response("socks5://example.test:1080");
    };
    const interrupted = await readImport(url, downloading.signal).catch(e => e.name);
    check("Cancelled subscription ignores a late successful response",
      interrupted === "AbortError" && requests.at(-1).options.signal.aborted);
  } finally {
    globalThis.fetch = originalFetch;
    chrome.permissions = originalPermissions;
  }
}

// === 2. profiles.js: дедупликация импорта ===================================
{
  const { importProfiles, listProfiles, saveProfile, configureProfileStoreWorker } = await mod("/src/lib/profiles.js");
  configureProfileStoreWorker();
  store.delete("profiles");
  const batch = [
    { type: "socks", server: "127.0.0.1", port: 1080, username: "u" },
    { type: "vless", server: "v.example.com", port: 443, uuid: "abc" },
  ];
  const first = await importProfiles(structuredClone(batch));
  const second = await importProfiles(structuredClone(batch));
  check("import: первый добавляет 2", first.added.length === 2 && first.skipped === 0, first);
  check("import: повтор пропускает 2 (дедуп)", second.added.length === 0 && second.skipped === 2, second);
  check("import: в хранилище ровно 2", (await listProfiles()).length === 2);

  const { parseSubscription } = await mod("/src/lib/parse.js");
  const { importErrorSummary } = await mod("/src/lib/errors.js");
  const pinnedKey = "ssh-ed25519 fixture+value=";
  const subscription = [
    "ssh://u:p@missing-key.example",
    "",
    "socks5://good.example:1080",
    "ssh://u:p@pinned.example?hostKey=" + encodeURIComponent(pinnedKey),
    "vless://missing-id.example:443",
    "unlisted://u:private-audit-value@unknown.example",
    "vmess://" + Buffer.from("private-audit-value is not JSON").toString("base64"),
  ].join("\n");
  const { profiles, errors } = parseSubscription(Buffer.from(subscription).toString("base64"));
  const imported = await importProfiles(profiles);
  const rejectedRows = errors.map(e => e.lineNumber);
  check("Mixed subscription imports SOCKS and SSH with its trusted host key",
    imported.added.length === 2 && imported.added.some(p => p.type === "socks" && p.server === "good.example")
    && imported.added.some(p => p.type === "ssh" && p.hostKey === pinnedKey));
  const summary = importErrorSummary(errors);
  check("Unpinned SSH and invalid profiles report original line numbers without showing credentials",
    rejectedRows.join(",") === "1,5,6,7" && summary.includes("Line 1") && summary.includes("hostKey")
    && summary.includes("Line 5") && summary.includes("Line 6") && summary.includes("Line 7")
    && !summary.includes("u:p") && !JSON.stringify(errors).includes("private-audit-value"));
  const sshJson = { type: "ssh", server: "ssh.example", port: 22, username: "test",
    privateKey: "test client key", hostKey: pinnedKey };
  const savedSSH = await saveProfile(sshJson);
  let unpinnedRefused = false;
  try { await saveProfile({ ...sshJson, hostKey: "" }); }
  catch (error) { unpinnedRefused = error.code === "invalid_profile"; }
  check("JSON editor supports SSH key authentication and still requires a server host key",
    savedSSH.hostKey === pinnedKey && savedSSH.privateKey === sshJson.privateKey && unpinnedRefused);
}

// === 3. proxy.js: PAC, wildcard, WebRTC, откат ===============================
{
  const proxy = await mod("/src/lib/proxy.js");
  const r = await proxy.apply({ mode: "rules", port: 18500, rules: { proxyDomains: ["*.youtube.com"], directDomains: [] } });
  const pac = proxySetting.value;
  check("proxy: режим правил ставит PAC с mandatory", pac.mode === "pac_script" && pac.pacScript.mandatory === true, pac);
  check("proxy: *.youtube.com дополнен корнем", pac.pacScript.data.includes('"youtube.com"'), pac.pacScript.data.slice(0, 200));
  const rules = { proxyDomains: ["MiXeD.example", "Пример。рф.", "*.Group．example"],
    directDomains: ["*.НАПРЯМУЮ｡рф.", "skip.group.example"] };
  const directIDN = new URL("http://напрямую.рф").hostname;
  const proxyIDN = new URL("http://пример.рф").hostname;
  const selective = await proxy.apply({mode:"rules", port:18500, rules});
  const pacContext = {
    dnsDomainIs: (host, suffix) => host.endsWith(suffix),
    shExpMatch: (host, pattern) => pattern.startsWith("*.") ? host.endsWith(pattern.slice(1)) : host === pattern,
    isPlainHostName: host => !host.includes("."),
  };
  const route = runInNewContext(selective.config.pacScript.data + "\nFindProxyForURL", pacContext);
  const proxied = ["mixed.example", proxyIDN, proxyIDN + ".", "www." + proxyIDN, "group.example", "deep.group.example."];
  const direct = ["outside.example", "skip.group.example", "www.skip.group.example.", directIDN, "www." + directIDN + "."];
  check("PAC routes canonical IDNs, base domains and subdomains, and gives direct rules precedence",
    proxied.every(host => route("http://" + host, host) === "SOCKS5 127.0.0.1:18500")
    && direct.every(host => route("http://" + host, host) === "DIRECT"));
  check("Popup routes agree with PAC for direct, selective, nested and international domains",
    proxied.every(host => proxy.routeForSite(host, {...rules, mode:"rules"}) === "proxy") &&
    direct.every(host => proxy.routeForSite(host, {...rules, mode:"rules"}) === "direct"));
  check("Popup gives an exact site rule precedence and avoids guessing native exceptions",
    proxy.routeForSite("skip.group.example", {...rules, siteRoutes:{"skip.group.example":"proxy"}}) === "proxy" &&
    proxy.routeForSite("other.example", {mode:"all", bypass:["<local>"]}) === null);
  const nativeBypass = ["10.0.0.0/8", "https://only.example:8443", "*.legacy.example"];
  const fixed = await proxy.apply({mode:"all", port:18500, rules, bypass:nativeBypass});
  const bypass = fixed.config.rules.bypassList;
  check("Fixed mode applies the same direct domains and preserves native Chrome bypass patterns",
    [...nativeBypass, directIDN, directIDN + ".", "*." + directIDN, "*." + directIDN + ".", "skip.group.example", "*.skip.group.example"].every(item => bypass.includes(item))
    && !bypass.includes("legacy.example"));
  const { config: quickAll } = await proxy.apply({ mode: "all", port: 18500, rules: {
    directDomains: ["group.example"],
    proxyDomains: ["unused.example"],
    siteRoutes: { "force.group.example": "proxy", "direct.example": "direct" },
  } });
  const routeAll = runInNewContext(quickAll.pacScript.data + "\nFindProxyForURL", pacContext);
  check("Quick site rules override the exact host and keep All Traffic mode for other sites",
    routeAll("", "force.group.example.") === "SOCKS5 127.0.0.1:18500"
    && routeAll("", "sibling.group.example") === "DIRECT"
    && routeAll("", "direct.example") === "DIRECT"
    && routeAll("", "unlisted.example") === "SOCKS5 127.0.0.1:18500");
  const { config: quickRules } = await proxy.apply({ mode: "rules", port: 18500, rules: {
    proxyDomains: ["group.example"], siteRoutes: { "force.example": "proxy", "skip.group.example": "direct" },
  } });
  const routeRules = runInNewContext(quickRules.pacScript.data + "\nFindProxyForURL", pacContext);
  check("Quick proxy rules do not change the default of selected-sites mode",
    routeRules("", "force.example") === "SOCKS5 127.0.0.1:18500"
    && routeRules("", "skip.group.example") === "DIRECT"
    && routeRules("", "unlisted.example") === "DIRECT");
  check("Quick site rules accept canonical browser hostnames, not local or internal pages",
    proxy.siteHostname("https://пример.рф./path?token=sample") === proxyIDN
    && ["chrome://settings", "file:///test", "http://127.0.0.1", "http://test.localhost", "http://server"]
      .every(url => !proxy.siteHostname(url)));
  check("proxy: WebRTC-политика включена вместе с прокси", webrtcSetting.value === "disable_non_proxied_udp" && r.webrtcGuarded === true, webrtcSetting);
  await proxy.clear();
  check("proxy: clear снимает и прокси, и WebRTC", proxySetting.value === undefined && webrtcSetting.value === undefined);

  // Перехват: set() «успешен», уровень — чужой; apply обязан откатить и бросить.
  proxySetting.level = "controlled_by_other_extensions";
  let threw = null;
  try { await proxy.apply({ mode: "all", port: 18500 }); } catch (e) { threw = e; }
  check("proxy: перехват → ProxyControlError и откат значения",
    threw && threw.name === "ProxyControlError" && proxySetting.value === undefined, { threw: String(threw), value: proxySetting.value });
  proxySetting.level = "controllable_by_this_extension";
}

// === 4. service-worker.js ====================================================
{
  store.set("profiles", [
    { id: "p1", name: "Test proxy", type: "socks", server: "127.0.0.1", port: 1080 },
    { id: "p2", type: "socks", server: "127.0.0.2", port: 1080 },
  ]);
  store.set("activeProfileId", "p1");
  await mod("/src/background/service-worker.js");
  await tick();
  const inactiveEnvironment = await send({ cmd: "checkActiveEnvironment" });
  check("Environment does not probe a proxy while off",
    inactiveEnvironment.data.code === "probe_environment_inactive"
    && !nativeLog.some((msg) => msg.type === "checkConnection"));
  const offPopup = await send({ cmd: "state", checkActive: true });
  check("Opening the popup while off does not probe any connection",
    !offPopup.data.connectionCheck && !nativeLog.some(msg => msg.type === "checkConnection"));
  check("Clock trial is refused with proxy off",
    !(await send({ cmd: "browserClockStart", zone: "Asia/Tokyo", dataDir: "C:/test" })).ok
    && !nativeLog.some(msg => msg.type === "browserClockStart"));
  check("Clock controls stay inactive when off", (await send({ cmd: "browserClockStatus" })).data.connected === false);

  // enable: конфиг применён, WebRTC включён, бейдж «ON» (текстовый фолбэк).
  const en = await send({ cmd: "enable" });
  await tick();
  check("sw: enable ok и порт хоста", en.ok && en.data.port === 18500, en);
  check("sw: fixed_servers на порт ядра", proxySetting.value?.rules?.singleProxy?.port === 18500, proxySetting.value);
  check("sw: WebRTC-защита активна", webrtcSetting.value === "disable_non_proxied_udp");
  check("sw: бейдж ON", action.badge === "ON", action);
  const started = nativeLog.filter((m) => m.type === "start");
  check("sw: ядру ушёл профиль p1", started.at(-1).payload.profile.id === "p1");
  check("First start automatically uses the preferred physical Ethernet and checks the active proxy",
    started.at(-1).payload.profile.bindInterface === "LAN 2"
    && nativeLog.some(m => m.type === "checkConnection" && m.payload.activeOnly && m.payload.profile.bindInterface === "LAN 2"));
  alarms.onAlarm.fire({ name: alarms.created.at(-1)[0] });
  await tick();
  const activeCheck = (await send({ cmd: "state" })).data.connectionCheck;
  check("sw: default checks cache the active IP", activeCheck?.ip === "203.0.113.10"
    && nativeLog.some(m => m.type === "checkConnection" && m.payload.activeOnly));
  const manualProbe = await send({ cmd: "checkActiveNow" });
  const manualRequest = nativeLog.findLast(msg => msg.type === "checkConnection");
  check("Manual IP refresh checks the active proxy without sending the IP for time zone lookup",
    manualProbe.data.ip === "203.0.113.10" && manualRequest.payload.activeOnly && !manualRequest.payload.timeZone);
  const environment = await send({ cmd: "checkActiveEnvironment" });
  check("Environment uses only the live proxy",
    environment.data.ip === "203.0.113.10" && environment.data.profileName === "Test proxy"
    && environment.data.timeZone === "Asia/Tokyo"
    && nativeLog.findLast((msg) => msg.type === "checkConnection")?.payload.activeOnly === true
    && nativeLog.findLast((msg) => msg.type === "checkConnection")?.payload.timeZone === true);
  const checkedStatus = (await send({ cmd: "browserClockStatus" })).data;
  check("Clock status identifies the last probe without disclosing its IP",
    checkedStatus.connected && checkedStatus.geoClockId === environment.data.geoClockId && !checkedStatus.ip);
  const wrongZone = await send({ cmd: "browserClockStart", zone: "Europe/London", geoClockId: environment.data.geoClockId });
  check("GeoIP selection must match the measured zone", !wrongZone.ok && !nativeLog.some(m => m.type === "browserClockStart"));
  const clock = await send({ cmd: "browserClockStart", zone: "Asia/Tokyo", dataDir: "C:/test", geoClockId: environment.data.geoClockId });
  check("Clock trial confirms native reading and navigates its marked tab",
    clock.data?.zone === "Asia/Tokyo"
    && nativeLog.findLast(msg => msg.type === "browserClockStart")?.payload.marker === tabs.created.at(-1)
    && tabs.updated.at(-1)?.url === "https://www.browserscan.net/ru/timezone");
  const marker = tabs.created.at(-1);
  const timeout = () => portListeners.forEach(listener => listener({
    event: "browserClockEnded", payload: { marker, reason: "browser_clock_timeout" },
  }));
  timeout();
  const stoppedClock = (await send({ cmd: "browserClockStatus" })).data;
  const popupState = (await send({ cmd: "state" })).data;
  check("Clock timeout leaves proxy running and reveals no directory", popupState.running
    && popupState.clockFailure && stoppedClock.failure && !stoppedClock.reading
    && stoppedClock.retryZone === "Asia/Tokyo" && !JSON.stringify(stoppedClock).includes("C:/test"));
  const retried = await send({ cmd: "browserClockRetry", zone: "Europe/London" });
  timeout();
  const restoredClock = (await send({ cmd: "browserClockStatus" })).data;
  check("Retry verifies the original zone on a fresh tab and ignores delayed events",
    retried.data?.zone === "Asia/Tokyo" && tabs.created.at(-1) !== marker
    && nativeLog.findLast(m => m.type === "browserClockStart").payload.zone === "Asia/Tokyo"
    && restoredClock.reading && !restoredClock.failure && !(await send({ cmd: "browserClockRetry" })).ok);
  await send({ cmd: "browserClockStop" });
  const pendingTrial = new Promise(resolve => messageListener({
    cmd: "browserClockStart", zone: "Asia/Tokyo", dataDir: "C:/test",
  }, { tab: { id: 901, windowId: 2 } }, resolve));
  // The native reply runs on a timer, so wait only for the request to be sent.
  for (let i = 0; i < 20 && nativeLog.filter(m => m.type === "browserClockStart").length < 3; i++) {
    await Promise.resolve();
  }
  const lastNavigation = tabs.updated.length;
  tabs.onRemoved.fire(901);
  check("Closing the diagnostics tab cancels pending approval before navigation",
    !(await pendingTrial).ok && tabs.updated.length === lastNavigation
    && nativeLog.at(-1).type === "browserClockStop");
  await send({ cmd: "browserClockStart", zone: "Asia/Tokyo", dataDir: "C:/test" });
  const manualCheck = await send({ cmd: "checkConnection", profileId: "p2" });
  check("sw: failure of an inactive profile does not change the active proxy",
    manualCheck.data.code === "probe_failed" && store.get("desired").profileId === "p1"
    && proxySetting.value?.rules?.singleProxy?.port === 18500
    && nativeLog.filter(m => m.type === "start").length === started.length);
  const recentCheckCount = nativeLog.filter(m => m.type === "checkConnection").length;
  const keepalive = { name: alarms.created.at(-1)[0] };
  alarms.onAlarm.fire(keepalive);
  await tick();
  check("sw: keepalive does not repeat a fresh check",
    nativeLog.filter(m => m.type === "checkConnection").length === recentCheckCount);
  const realNow = Date.now;
  // A bound connection validates the adapter before starting the async probe.
  // Wait for the result to be committed before advancing the synthetic clock.
  async function waitForCheckSince(since) {
    const deadline = realNow() + 2000;
    do {
      const { data } = await send({ cmd: "state" });
      if (data.connectionCheck?.checkedAt >= since) return;
      await tick(10);
    } while (realNow() < deadline);
    throw new Error("No fresh active connection result");
  }
  try {
    Date.now = () => realNow() + 125000;
    const since = Date.now();
    alarms.onAlarm.fire(keepalive);
    await waitForCheckSince(since);
    check("sw: keepalive refreshes an expired check",
      nativeLog.filter(m => m.type === "checkConnection").length === recentCheckCount + 1);
  } finally {
    Date.now = realNow;
  }

  store.set("autoConnectionCheck", false);
  const beforePopupCheck = nativeLog.filter(msg => msg.type === "checkConnection").length;
  try {
    Date.now = () => realNow() + 250000;
    const since = Date.now();
    alarms.onAlarm.fire(keepalive);
    await tick();
    check("Explicit opt-out suppresses the expired background check",
      nativeLog.filter(msg => msg.type === "checkConnection").length === beforePopupCheck);
    await Promise.all([send({ cmd: "state", checkActive: true }), send({ cmd: "state", checkActive: true })]);
    await waitForCheckSince(since);
    const popup = await send({ cmd: "state", checkActive: true });
    const probes = nativeLog.filter(msg => msg.type === "checkConnection");
    check("The open popup refreshes an expired connection result once with background checks off",
      popup.data.connectionCheck?.ip === "203.0.113.10" && probes.length === beforePopupCheck + 1
      && probes.at(-1)?.payload.activeOnly === true);
  } finally {
    Date.now = realNow;
  }

  async function pauseEnvironmentCheck() {
    const posted = new Promise(resolve => { holdNextEnvironmentCheck = resolve; });
    const result = send({ cmd: "checkActiveEnvironment" });
    return { result, reply: await posted };
  }
  const validProbe = { ip: "203.0.113.10", latencyMs: 120, timeZone: "Asia/Tokyo" };
  store.set("autoConnectionCheck", false);
  const stableProbe = await pauseEnvironmentCheck();
  await alarms.onAlarm.fire(keepalive);
  stableProbe.reply(validProbe);
  const stableResult = await stableProbe.result;
  check("Keepalive preserves an in-flight manual environment check with automatic checks off",
    stableResult.data?.ip === validProbe.ip && stableResult.data?.timeZone === validProbe.timeZone);

  const oldProbe = await pauseEnvironmentCheck();
  // смена профиля на ходу: ядро перезапущено под p2.
  const sw = await send({ cmd: "setProfile", profileId: "p2" });
  oldProbe.reply(validProbe);
  check("An in-flight environment check is discarded after a real profile switch",
    (await oldProbe.result).data?.code === "probe_changed");
  store.set("autoConnectionCheck", true);
  await tick();
  const starts = nativeLog.filter((m) => m.type === "start");
  check("sw: смена профиля перезапускает ядро под p2",
    sw.ok && sw.data.switched === true && starts.at(-1).payload.profile.id === "p2", { sw, last: starts.at(-1)?.payload?.profile });
  const lastClockStart = nativeLog.findLastIndex(m => m.type === "browserClockStart");
  const lastClockStop = nativeLog.findLastIndex(m => m.type === "browserClockStop");
  check("Switching profiles stops the old timezone before starting the new core",
    lastClockStop > lastClockStart && lastClockStop < nativeLog.findLastIndex(m => m.type === "start"));
  const staleGeo = await send({ cmd: "browserClockStart", zone: "Asia/Tokyo", dataDir: "C:/test", geoClockId: environment.data.geoClockId });
  check("An IP-derived timezone from a previous proxy cannot start a trial",
    Boolean(environment.data.geoClockId) && !staleGeo.ok
    && nativeLog.findLastIndex(m => m.type === "browserClockStart") === lastClockStart);

  legacyClockHost = true;
  const clockRequest = { cmd: "browserClockStart", zone: "Asia/Tokyo", dataDir: "C:/test" };
  const oldClock = await send(clockRequest);
  const oldClockStatus = await send({ cmd: "browserClockStatus" });
  check("Legacy Windows companion requests an update and clears pending clock state",
    !oldClock.ok && /latest MagicProxy Windows companion/.test(oldClock.error)
    && !oldClockStatus.data.pending && nativeLog.at(-1).type === "browserClockStart");
  legacyClockHost = false;
  check("Clock trial can be retried after updating the Windows companion", (await send(clockRequest)).ok);
  await send({ cmd: "browserClockStop" });

  const startsBeforeSiteRule = nativeLog.filter(msg => msg.type === "start").length;
  const quickRule = (host, route) => send({ cmd: "profileMutation", operation: "siteRoute", payload: { host, route } });
  const [directRule, proxyRule] = await Promise.all([
    quickRule("direct.example", "direct"), quickRule("force.example", "proxy"),
  ]);
  const routingSave = await send({ cmd: "profileMutation", operation: "routing", payload: { mode: "all", directDomains: ["parent.example"] } });
  check("Quick rules persist atomically, survive options edits, and reuse the running core",
    directRule.data.applied && proxyRule.data.applied && routingSave.ok
    && store.get("routing").siteRoutes["direct.example"] === "direct"
    && store.get("routing").siteRoutes["force.example"] === "proxy"
    && nativeLog.filter(msg => msg.type === "start").length === startsBeforeSiteRule);
  const changedQuickRule = await quickRule("direct.example", "proxy");
  const unsafeRule = await quickRule("example.com/with-path", "direct");
  const incompatible = await send({ cmd: "profileMutation", operation: "routing", payload: { bypass: ["10.0.0.0/8"] } });
  check("A site has one route, and invalid hosts or incompatible legacy bypass do not change storage",
    changedQuickRule.ok && !unsafeRule.ok && !incompatible.ok
    && store.get("routing").siteRoutes["direct.example"] === "proxy" && !store.get("routing").bypass.length);
  await quickRule("direct.example", null);
  await quickRule("force.example", null);
  check("Removing the last quick rule restores fixed-server configuration",
    Object.keys(store.get("routing").siteRoutes).length === 0 && proxySetting.value.mode === "fixed_servers");

  const edited = await send({cmd:'profileMutation', operation:'save', payload:{id:'p2',type:'socks',server:'changed.example',port:1080}});
  check('Editing active profile applies new config with same ID', edited.ok && nativeLog.filter(m => m.type === 'start').at(-1).payload.profile.server === 'changed.example');
  const beforeRejectedEdit = nativeLog.length;
  const rejectedEdit = await send({cmd:'profileMutation', operation:'save', payload:{
    id:'p2', type:'shadowsocks', server:'changed.example', port:443, method:'not-a-cipher', password:'dummy',
  }});
  check("A config rejected by the core leaves the active connection running",
    !rejectedEdit.ok && hostState.running && store.get('profiles').find(p => p.id === 'p2').type === 'socks'
    && !nativeLog.slice(beforeRejectedEdit).some(m => m.type === 'stop' || m.type === 'start'));
  const failedStart = await send({cmd:'profileMutation', operation:'save', payload:{
    id:'p2', type:'socks', server:'cannot-start.example', port:1080,
  }});
  check("An active edit that fails after validation restores the previous connection",
    !failedStart.ok && hostState.running && store.get('profiles').find(p => p.id === 'p2').server === 'changed.example'
    && nativeLog.findLast(m => m.type === 'start').payload.profile.server === 'changed.example');
  const simultaneous = await Promise.all(['a','b'].map(id => send({cmd:'profileMutation',operation:'save',payload:{id,type:'socks',server:id+'.example',port:1080}})));
  check('Concurrent worker mutations preserve both writes', simultaneous.every(r => r.ok) && store.get('profiles').some(p => p.id === 'a') && store.get('profiles').some(p => p.id === 'b'));
  const before = JSON.stringify(store.get('profiles'));
  const invalid = await send({cmd:'profileMutation',operation:'save',payload:{id:'p2',type:'socks',server:'x',port:'1080'}});
  check('Invalid edit preserves previous records', !invalid.ok && JSON.stringify(store.get('profiles')) === before);
  const batchImport = await send({cmd:'profileMutation',operation:'import',payload:[{type:'vless',server:'same.example',port:443,uuid:'id',tls:{enabled:true,serverName:'one.example'}},{type:'vless',server:'same.example',port:443,uuid:'id',tls:{enabled:true,serverName:'two.example'}}]});
  check('Connection fingerprint preserves different SNI', batchImport.ok && batchImport.data.added.length === 2);
  check('Import preserves active selection and desired profile', store.get('activeProfileId') === 'p2' && store.get('desired').profileId === 'p2');
  const routingResult = await send({cmd:'profileMutation',operation:'routing',payload:{mode:'all',final:'proxy',rules:[],remoteDns:'9.9.9.9'}});
  check('Core routing edit restarts with new configuration', routingResult.ok && nativeLog.filter(m => m.type === 'start').at(-1).payload.routing.remoteDns === '9.9.9.9');

  // фильтр логов + локализуемая TUN-подсказка.
  emitHostEvent("log", { level: "error", line: "ERROR connection upload closed: WSAECONNABORTED" });
  emitHostEvent("log", { level: "error", line: "MagicProxy: active TUN adapter detected (Mihomo). Another proxy client is capturing all system traffic, including our connection to your server — double proxying breaks the handshake. Switch that client to plain proxy mode or add your server's address to its bypass list." });
  await tick();
  const logs = (await send({ cmd: "logs" })).data;
  check("sw: безвредный ERROR отфильтрован", !logs.some((l) => l.line.includes("WSAECONNABORTED")), logs);
  check("sw: TUN-подсказка подменена переводом", logs.some((l) => l.line.startsWith("MagicProxy: active TUN adapter detected (Mihomo).") && l.line.includes("may affect")), logs.map((l) => l.line));

  coreUpdateApproved = undefined;
  const beforeLegacyUpdate = nativeLog.length;
  const legacyUpdate = await send({ cmd: "updateCore" });
  check("Legacy host cannot update or pause the proxy", !legacyUpdate.ok &&
    legacyUpdate.code === "update_not_approved" &&
    nativeLog.slice(beforeLegacyUpdate).every(({ type }) => type !== "updateCore" && type !== "stop"), legacyUpdate);
  coreUpdateApproved = true;

  // updateCore: прокси выключается и ВОЗВРАЩАЕТСЯ.
  const upd = await send({ cmd: "updateCore" });
  await tick(80);
  const desired = store.get("desired");
  check("sw: updateCore прошёл", upd.ok && upd.data.updated === true, upd);
  check("sw: после обновления прокси снова включён", desired.on === true && hostState.running === true, { desired, hostState });

  holdUpdate = true;
  const pendingUpdate = send({cmd:'updateCore'});
  await tick(80);
  check('Update pause is mandatory and has no DIRECT fallback', proxySetting.value?.pacScript?.mandatory && !proxySetting.value.pacScript.data.includes('DIRECT') && webrtcSetting.value === 'disable_non_proxied_udp');
  const busyUpdate = await send({cmd:'updateCore'});
  check('Concurrent update is rejected', !busyUpdate.ok);
  const offDuringUpdate = await send({cmd:'disable'});
  await pendingUpdate;
  holdUpdate = false;
  check('OFF during update remains OFF after terminal result', offDuringUpdate.ok && !store.get('desired').on && !hostState.running && proxySetting.value === undefined, {offDuringUpdate,desired:store.get('desired'),host:hostState,proxy:proxySetting.value});
  await send({cmd:'enable',profileId:'p2'});

  // disable: всё снято.
  const dis = await send({ cmd: "disable" });
  await tick();
  check("sw: disable ok", dis.ok, dis);
  check("sw: прокси и WebRTC сняты, ядро остановлено",
    proxySetting.value === undefined && webrtcSetting.value === undefined && hostState.running === false,
    { p: proxySetting.value, w: webrtcSetting.value, hostState });

  await send({cmd:'enable',profileId:'p2'});
  await send({cmd:'disable'});
  holdUpdate = true;
  const offStartUpdate = send({cmd:'updateCore'});
  await tick(80);
  await send({cmd:'enable',profileId:'p2'});
  check('ON during an update started while OFF installs mandatory protection',
    proxySetting.value?.pacScript?.mandatory && !proxySetting.value.pacScript.data.includes('DIRECT') &&
    webrtcSetting.value === 'disable_non_proxied_udp' && !hostState.running);
  if (finishUpdate) { finishUpdate(); finishUpdate = null; }
  await offStartUpdate;
  holdUpdate = false;
  check('Update completion starts the profile selected while paused',
    store.get('desired').on && hostState.running && proxySetting.value?.mode === 'fixed_servers' &&
    nativeLog.filter(msg => msg.type === 'start').at(-1).payload.profile.id === 'p2');
  await send({cmd:'enable',profileId:'p2'});
  store.set('recovery',{attempts:5,blocked:true,nextAt:Date.now()+300000});
  hostState.running = false;
  const startsBefore = nativeLog.filter(msg => msg.type === 'start').length;
  const blockedState = await send({cmd:'state'});
  await tick();
  check('Popup polling respects persistent recovery exhaustion', blockedState.ok && blockedState.data.retryRequired && nativeLog.filter(msg => msg.type === 'start').length === startsBefore);
  await send({cmd:'disable'});
  const offState = (await send({cmd:'state'})).data;
  check('OFF after recovery exhaustion clears the retry warning', !offState.on && !offState.retryRequired && !offState.lastError);
  const manualRetry = await send({cmd:'enable',profileId:'p2'});
  check('Manual enable resets the recovery budget and restarts', manualRetry.ok && hostState.running && store.get('recovery').attempts === 0);

  const setAdapter = name => send({ cmd: "profileMutation", operation: "defaultAdapter", payload: name });
  const lastTestProfile = type => nativeLog.findLast(msg => msg.type === type)?.payload.profile;
  await setAdapter("");
  check("An explicit system route overrides automatic Ethernet", store.get("defaultAdapter") === ""
    && !lastTestProfile("start").bindInterface);
  await setAdapter(null);
  check("Automatic selection can be restored", store.get("defaultAdapter") === null
    && lastTestProfile("start").bindInterface === "LAN 2");
  const adapterSaved = await setAdapter("Ethernet");
  check("Changing the shared adapter reopens an active inheriting connection without rewriting its profile",
    adapterSaved.ok && store.get("defaultAdapter") === "Ethernet" && hostState.running
    && lastTestProfile("start")?.bindInterface === "Ethernet"
    && !Object.hasOwn(store.get("profiles").find(p => p.id === "p2"), "bindInterface"));
  await send({ cmd: "checkActiveEnvironment" });
  const inheritedProbe = lastTestProfile("checkConnection")?.bindInterface;
  await send({ cmd: "checkConnection", profileId: "p1" });
  check("Connection checks and active environment checks inherit the selected adapter",
    inheritedProbe === "Ethernet" && lastTestProfile("checkConnection")?.bindInterface === "Ethernet");
  const failedAdapter = await setAdapter("Broken adapter");
  check("Failed change rolls back the previously working default adapter",
    !failedAdapter.ok && store.get("defaultAdapter") === "Ethernet"
    && hostState.running && lastTestProfile("start")?.bindInterface === "Ethernet");
  const activeProfile = store.get("profiles").find(p => p.id === "p2");
  for (const [choice, nextDefault] of [["Wi-Fi", "Ethernet 2"], ["", "Ethernet 3"]]) {
    const savedOverride = await send({ cmd: "profileMutation", operation: "save", payload: { ...activeProfile, bindInterface: choice } });
    const starts = nativeLog.filter(msg => msg.type === "start").length;
    const defaultChanged = await setAdapter(nextDefault);
    check(`A profile with ${choice || "the system route"} ignores changes to the shared adapter`,
      savedOverride.ok && defaultChanged.ok && lastTestProfile("start")?.bindInterface === (choice || undefined)
      && nativeLog.filter(msg => msg.type === "start").length === starts);
  }
  const deleted = await send({cmd:'profileMutation',operation:'delete',payload:'p2'});
  check('Deleting active profile immediately disables its core and proxy', deleted.ok && !store.get('desired').on && !hostState.running && proxySetting.value === undefined && !store.get('activeProfileId'));

  // state при выключенном: перехват чужим расширением виден.
  proxySetting.level = "controlled_by_other_extensions";
  const st = await send({ cmd: "state" });
  check("sw: перехват чужим расширением виден в state", st.ok && st.data.foreignProxy === true, st);
  proxySetting.level = "controllable_by_this_extension";
}

console.log(`\n=== ИТОГ: ${passed.length} PASS, ${failed.length} FAIL ===`);
if (failed.length) { console.log("Провалены:", failed); process.exit(1); }
