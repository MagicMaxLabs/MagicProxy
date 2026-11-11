// Песочница расширения: настоящие модули (parse, profiles, proxy,
// service-worker) на Node с подменённым chrome.*. Словарь i18n — настоящий en.
import { readFileSync } from "node:fs";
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
const hostState = { running: false, port: 0 };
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
      switch (msg.type) {
        case "ping": return reply({ pong: true, coreUpdateApproved });
        case "version": return reply({ host: "0.2.0", singbox: "1.13.16" });
        case "status": return reply({ running: hostState.running, port: hostState.port, uptimeSec: 1 });
        case "checkConnection":
          return reply(msg.payload.profile.id === "p1" ? { ip: "203.0.113.10", latencyMs: 120 } : { code: "probe_failed" });
        case "start": hostState.running = true; hostState.port = msg.payload.inbound.port || corePort; return reply({ port: hostState.port });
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
const tabs = { created: [], create(o) { this.created.push(o.url); } };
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
    ['ssh://u:p@proxy.example:22','ssh'],
    ['https://u:p@proxy.example:443?sni=peer.example','http'],
    ['socks5://u:p@proxy.example:1080','socks'],
  ];
  for(const [uri,type] of matrix) check('Share link matrix: '+type,parseLink(uri).type === type);
  const sip022 = parseLink("ss://2022-blake3-aes-128-gcm:WTx1mmB6JR4EMOgbEJDlDg%3D%3D@s.example.com:8388#t");
  check("parse: SIP022 ss:// импортируется", sip022.method === "2022-blake3-aes-128-gcm" && sip022.password === "WTx1mmB6JR4EMOgbEJDlDg==", sip022);
  const b64 = Buffer.from("aes-256-gcm:pa:ss:word").toString("base64");
  const colon = parseLink(`ss://${b64}@h.example.com:8388#x`);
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

// === 2. profiles.js: дедупликация импорта ===================================
{
  const { importProfiles, listProfiles, configureProfileStoreWorker } = await mod("/src/lib/profiles.js");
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
}

// === 3. proxy.js: PAC, wildcard, WebRTC, откат ===============================
{
  const proxy = await mod("/src/lib/proxy.js");
  const r = await proxy.apply({ mode: "rules", port: 18500, rules: { proxyDomains: ["*.youtube.com"], directDomains: [] } });
  const pac = proxySetting.value;
  check("proxy: режим правил ставит PAC с mandatory", pac.mode === "pac_script" && pac.pacScript.mandatory === true, pac);
  check("proxy: *.youtube.com дополнен корнем", pac.pacScript.data.includes('"youtube.com"'), pac.pacScript.data.slice(0, 200));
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
    { id: "p1", type: "socks", server: "127.0.0.1", port: 1080 },
    { id: "p2", type: "socks", server: "127.0.0.2", port: 1080 },
  ]);
  store.set("activeProfileId", "p1");
  await mod("/src/background/service-worker.js");
  await tick();

  // enable: конфиг применён, WebRTC включён, бейдж «ON» (текстовый фолбэк).
  const en = await send({ cmd: "enable" });
  await tick();
  check("sw: enable ok и порт хоста", en.ok && en.data.port === 18500, en);
  check("sw: fixed_servers на порт ядра", proxySetting.value?.rules?.singleProxy?.port === 18500, proxySetting.value);
  check("sw: WebRTC-защита активна", webrtcSetting.value === "disable_non_proxied_udp");
  check("sw: бейдж ON", action.badge === "ON", action);
  const started = nativeLog.filter((m) => m.type === "start");
  check("sw: ядру ушёл профиль p1", started.at(-1).payload.profile.id === "p1");
  check("Automatic connection checks require opt-in",
    !nativeLog.some(m => m.type === "checkConnection" && m.payload.activeOnly));
  store.set("autoConnectionCheck", true);
  alarms.onAlarm.fire({ name: alarms.created.at(-1)[0] });
  await tick();
  const activeCheck = (await send({ cmd: "state" })).data.connectionCheck;
  check("sw: active connection is checked after opt-in", activeCheck?.ip === "203.0.113.10"
    && nativeLog.some(m => m.type === "checkConnection" && m.payload.activeOnly));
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
  try {
    Date.now = () => realNow() + 125000;
    alarms.onAlarm.fire(keepalive);
    await tick();
    check("sw: keepalive refreshes an expired check",
      nativeLog.filter(m => m.type === "checkConnection").length === recentCheckCount + 1);
  } finally {
    Date.now = realNow;
  }

  // смена профиля на ходу: ядро перезапущено под p2.
  const sw = await send({ cmd: "setProfile", profileId: "p2" });
  await tick();
  const starts = nativeLog.filter((m) => m.type === "start");
  check("sw: смена профиля перезапускает ядро под p2",
    sw.ok && sw.data.switched === true && starts.at(-1).payload.profile.id === "p2", { sw, last: starts.at(-1)?.payload?.profile });

  const edited = await send({cmd:'profileMutation', operation:'save', payload:{id:'p2',type:'socks',server:'changed.example',port:1080}});
  check('Editing active profile applies new config with same ID', edited.ok && nativeLog.filter(m => m.type === 'start').at(-1).payload.profile.server === 'changed.example');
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
  check("sw: TUN-подсказка подменена переводом", logs.some((l) => l.line.startsWith("MagicProxy: active TUN adapter detected (Mihomo).") && l.line.includes("bypass list")), logs.map((l) => l.line));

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
  const manualRetry = await send({cmd:'enable',profileId:'p2'});
  check('Manual enable resets the recovery budget and restarts', manualRetry.ok && hostState.running && store.get('recovery').attempts === 0);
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
