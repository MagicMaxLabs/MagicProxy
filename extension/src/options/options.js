import {
  listProfiles,
  saveProfile,
  deleteProfile,
  importProfiles,
  getActiveProfileId,
  getRouting,
  setRouting,
} from "../lib/profiles.js";
import { parseSubscription, looksLikeSubscriptionUrl } from "../lib/parse.js";
import { PRIVACY_URL, SECURITY_URL, STORAGE_KEYS } from "../common/constants.js";
import { t, localizeDom } from "../lib/i18n.js";
import { humanError } from '../lib/errors.js';

const $ = (id) => document.getElementById(id);
const checkViews = new Map();
let checkingProfiles = false;

function send(cmd, extra = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ cmd, ...extra }, (r) => {
      const error = chrome.runtime.lastError;
      resolve(r || { ok: false, error: error?.message || "no response" });
    });
  });
}

function renderCheck(output, result) {
  output.className = "hint";
  output.title = result?.checkedAt ? new Date(result.checkedAt).toLocaleTimeString() : "";
  if (result?.ip) {
    output.textContent = t("connectionCheckOk", [String(result.latencyMs), result.ip]);
    output.classList.add("ok");
  } else if (result?.code) {
    output.textContent = humanError(result);
    output.classList.add("bad");
  } else {
    output.textContent = t("connectionCheckPending");
  }
}

function updateCheckButtons() {
  $("checkAllProfiles").disabled = checkingProfiles || checkViews.size === 0;
  for (const { button } of checkViews.values()) button.disabled = checkingProfiles;
}

async function runChecks(ids, batch = false) {
  if (checkingProfiles || ids.length === 0) return;
  checkingProfiles = true;
  updateCheckButtons();
  const progress = $("profileCheckProgress");
  progress.textContent = "";
  let reachable = 0;
  try {
    for (const [index, id] of ids.entries()) {
      const view = checkViews.get(id);
      if (!view) continue;
      if (batch) progress.textContent = t("connectionCheckProgress", [String(index + 1), String(ids.length)]);
      view.output.textContent = t("checking");
      view.output.className = "hint";
      const response = await send("checkConnection", { profileId: id });
      const result = response.ok && response.data ? response.data : { code: "probe_host" };
      if (view === checkViews.get(id)) renderCheck(view.output, result);
      if (result.ip) reachable++;
      if (["probe_unsupported", "probe_host", "probe_busy"].includes(result.code)) {
        if (batch) progress.textContent = humanError(result);
        return;
      }
    }
    if (batch) progress.textContent = t("connectionCheckSummary", [String(reachable), String(ids.length)]);
  } finally {
    checkingProfiles = false;
    updateCheckButtons();
  }
}

$("checkAllProfiles").addEventListener("click", () => runChecks([...checkViews.keys()], true));

async function bindAutomaticCheckPreference() {
  const checkbox = $("autoConnectionCheck");
  const key = STORAGE_KEYS.AUTO_CONNECTION_CHECK;
  const saved = await chrome.storage.local.get(key);
  checkbox.checked = saved[key] === true;
  checkbox.disabled = false;
  checkbox.addEventListener("change", async () => {
    checkbox.disabled = true;
    try {
      await chrome.storage.local.set({ [key]: checkbox.checked });
    } catch {
      checkbox.checked = !checkbox.checked;
      $("profileCheckProgress").textContent = t("errCheckPreference");
    } finally {
      checkbox.disabled = false;
    }
  });
}

// --- Profiles table ---------------------------------------------------------
async function renderProfiles() {
  const [profiles, activeId, checks] = await Promise.all([
    listProfiles(),
    getActiveProfileId(),
    send("connectionChecks"),
  ]);
  const previousChecks = new Map((checks.data || []).map(({ id, result }) => [id, result]));
  const body = $("profileBody");
  body.innerHTML = "";
  checkViews.clear();
  for (const p of profiles) {
    const tr = document.createElement("tr");

    const tdRadio = document.createElement("td");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "active";
    radio.setAttribute("aria-label", `${t("profileLabel")}: ${p.name || t("noName")}`);
    radio.checked = p.id === activeId;
    // Через service worker, а не setActiveProfileId(): при работающем прокси
    // смену профиля надо ещё и применить — перезапустить ядро под новый конфиг.
    // Тот же дефект, что был в попапе.
    radio.addEventListener("change", async () => {
      radio.disabled = true;
      const resp = await send("setProfile", { profileId: p.id });
      radio.disabled = false;
      if (!resp.ok) alert(t("switchFailed", [resp.error]));
    });
    tdRadio.appendChild(radio);

    const tdName = document.createElement("td");
    tdName.textContent = p.name || t("noName");
    tdName.title = tdName.textContent;
    const tdType = document.createElement("td");
    tdType.textContent = p.type;
    const tdServer = document.createElement("td");
    tdServer.textContent = `${p.server}:${p.port}`;

    const tdCheck = document.createElement("td");
    tdCheck.className = "profile-check";
    const check = document.createElement("button");
    check.type = "button";
    check.className = "link";
    check.textContent = t("checkOneProfile");
    check.setAttribute("aria-label", t("checkNamedProfile", [p.name || p.server]));
    check.addEventListener("click", () => runChecks([p.id]));
    const output = document.createElement("output");
    renderCheck(output, previousChecks.get(p.id));
    tdCheck.append(check, output);
    checkViews.set(p.id, { button: check, output });

    const tdActions = document.createElement("td");
    // Настоящие кнопки, а не <span>: фокус и Enter/Space достаются бесплатно.
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "link";
    edit.textContent = t("rowEdit");
    edit.addEventListener("click", () => openEditor(p));
    const del = document.createElement("button");
    del.type = "button";
    del.className = "link danger";
    del.textContent = t("rowDelete");
    del.addEventListener("click", async () => {
      // Подтверждение обязательно: профиль — это выданные однажды UUID и ключи,
      // копии которых у пользователя может больше не быть.
      const label = p.name ? `«${p.name}»` : `${p.server}:${p.port}`;
      if (!confirm(t("confirmDelete", [label]))) return;
      try {
        await deleteProfile(p.id);
        await renderProfiles();
      } catch (e) { alert(humanError(e)); }
    });
    tdActions.append(edit, del);

    tr.append(tdRadio, tdName, tdType, tdServer, tdCheck, tdActions);
    body.appendChild(tr);
  }
  updateCheckButtons();
}

// --- Import -----------------------------------------------------------------
$("importBtn").addEventListener("click", async () => {
  const text = $("importBox").value.trim();
  if (!text) return;
  const res = $("importResult");

  // Same trap as in onboarding: a subscription URL would be parsed as an HTTP
  // proxy on port 443 and imported as a profile that can never connect. Fetching
  // subscriptions is not implemented yet, so say so plainly rather than lie.
  if (looksLikeSubscriptionUrl(text)) {
    res.textContent = t("importSubscriptionUrl");
    res.className = "hint bad";
    return;
  }

  const { profiles, errors } = parseSubscription(text);
  let added, skipped;
  try { ({ added, skipped } = await importProfiles(profiles)); }
  catch (e) { res.textContent = humanError(e); res.className = 'hint bad'; return; }
  // A bare count ("ошибок: 1") tells the user nothing about what to fix.
  res.textContent =
    t("importedCount", [String(added.length)]) +
    (skipped ? t("importedDup", [String(skipped)]) : "") +
    (errors.length ? t("importedErrors", [String(errors.length), errors[0].error]) : "");
  res.className = errors.length ? "hint bad" : "hint ok";
  $("importBox").value = "";
  renderProfiles();
});

// --- JSON editor ------------------------------------------------------------
let editingId = null;

const TEMPLATES = {
  vless: {
    name: "VLESS Reality", type: "vless", server: "example.com", port: 443,
    uuid: "", flow: "xtls-rprx-vision",
    tls: { enabled: true, serverName: "www.microsoft.com", insecure: false,
      utls: { enabled: true, fingerprint: "chrome" },
      reality: { enabled: true, publicKey: "", shortId: "" } },
  },
  "vless-ws": {
    name: "VLESS WS", type: "vless", server: "example.com", port: 443, uuid: "",
    tls: { enabled: true, serverName: "example.com", utls: { enabled: true, fingerprint: "chrome" } },
    transport: { type: "ws", path: "/ws", host: "example.com" },
  },
  vmess: {
    name: "VMess", type: "vmess", server: "example.com", port: 443, uuid: "", alterId: 0,
    tls: { enabled: true, serverName: "example.com" },
    transport: { type: "ws", path: "/", host: "example.com" },
  },
  trojan: {
    name: "Trojan", type: "trojan", server: "example.com", port: 443, password: "",
    tls: { enabled: true, serverName: "example.com" },
  },
  shadowsocks: {
    name: "Shadowsocks", type: "shadowsocks", server: "example.com", port: 8388,
    method: "2022-blake3-aes-128-gcm", password: "", tls: { enabled: false },
  },
  shadowtls: {
    name: "SS + ShadowTLS", type: "shadowsocks", server: "example.com", port: 443,
    method: "2022-blake3-aes-128-gcm", password: "",
    tls: { enabled: true, serverName: "www.microsoft.com", utls: { enabled: true, fingerprint: "chrome" } },
    shadowtls: { version: 3, password: "" },
  },
  hysteria2: {
    name: "Hysteria2", type: "hysteria2", server: "example.com", port: 443, password: "",
    tls: { enabled: true, serverName: "example.com", insecure: false },
    // No obfs stub: an obfs block with an empty password is fatal to the core, so
    // the template would not start as shipped. Add obfs only if your server uses it.
    hysteria2: { upMbps: 50, downMbps: 200 },
  },
  hysteria: {
    name: "Hysteria v1", type: "hysteria", server: "example.com", port: 443,
    tls: { enabled: true, serverName: "example.com", insecure: false },
    hysteria1: { authStr: "", upMbps: 100, downMbps: 100, obfs: "" },
  },
  tuic: {
    name: "TUIC", type: "tuic", server: "example.com", port: 443, uuid: "", password: "",
    tls: { enabled: true, serverName: "example.com", alpn: ["h3"] },
    tuic: { congestionControl: "bbr", udpRelayMode: "native" },
  },
  anytls: {
    name: "AnyTLS", type: "anytls", server: "example.com", port: 443, password: "",
    tls: { enabled: true, serverName: "example.com", insecure: false },
  },
  wireguard: {
    name: "WireGuard", type: "wireguard", server: "engage.cloudflareclient.com", port: 2408,
    wireguard: { privateKey: "", peerPublicKey: "", preSharedKey: "",
      localAddress: ["172.16.0.2/32"], mtu: 1408, reserved: [0, 0, 0] },
  },
  ssh: {
    name: "SSH", type: "ssh", server: "example.com", port: 22,
    username: "root", password: "", privateKey: "",
    // Ключ хоста обязателен: без него любой сервер на пути может выдать себя за
    // ваш и забрать пароль. Сверьте ключ с владельцем сервера по доверенному каналу.
    hostKey: "",
  },
  socks: {
    name: "SOCKS", type: "socks", server: "example.com", port: 1080,
    socksVersion: "5", username: "", password: "", tls: { enabled: false },
  },
  http: {
    name: "HTTP(S) proxy", type: "http", server: "example.com", port: 8080,
    username: "", password: "",
    tls: { enabled: false, serverName: "example.com" },
  },
};

let adapterSelectionChanged = false;
let adapterRequest = 0;

function showAdapters(names, selected) {
  const select = $("editorAdapter");
  select.replaceChildren(new Option(t("adapterSystem"), ""));
  for (const name of names) select.add(new Option(name, name));
  if (selected && !names.includes(selected)) {
    select.add(new Option(t("adapterSaved", [selected]), selected));
  }
  select.value = selected;
}

async function loadAdapters(selected) {
  const requestId = ++adapterRequest;
  const select = $("editorAdapter");
  const hint = $("editorAdapterHint");
  showAdapters([], selected);
  select.disabled = true;
  hint.textContent = t("checking");
  const response = await send("networkAdapters");
  if (requestId !== adapterRequest) return;
  const names = response.ok ? response.data?.names : null;
  showAdapters(Array.isArray(names) ? names : [], selected);
  hint.textContent = Array.isArray(names) ? t("adapterHint") : t("adapterListFailed");
  select.disabled = false;
}

$("editorAdapter").addEventListener("change", () => { adapterSelectionChanged = true; });

function openEditor(profile) {
  editingId = profile ? profile.id : null;
  $("editorTitle").textContent = profile ? t("editorTitleEdit") : t("editorTitleNew");
  $("editorType").value = "";
  const { bindInterface = "", ...profileConfig } = profile || TEMPLATES.vless;
  $("editorJson").value = JSON.stringify(profileConfig, null, 2);
  $("editorResult").textContent = "";
  $("editorOverlay").classList.remove("hidden");
  adapterSelectionChanged = false;
  void loadAdapters(bindInterface);
}

$("editorType").addEventListener("change", () => {
  const tpl = TEMPLATES[$("editorType").value];
  if (!tpl) return;
  const keepId = editingId ? { id: editingId } : {};
  $("editorJson").value = JSON.stringify({ ...tpl, ...keepId }, null, 2);
  adapterSelectionChanged = true;
});

function closeEditor() {
  adapterRequest++;
  $("editorOverlay").classList.add("hidden");
  editingId = null;
}

function parseEditor() {
  const obj = JSON.parse($("editorJson").value);
  if (adapterSelectionChanged || !Object.hasOwn(obj, "bindInterface")) {
    const name = $("editorAdapter").value;
    if (name) obj.bindInterface = name;
    else delete obj.bindInterface;
  }
  if (editingId) obj.id = editingId;
  // «Новый профиль» обязан быть новым: вставленный JSON существующего профиля
  // приносит его id, и сохранение молча перезаписывало оригинал.
  else delete obj.id;
  return obj;
}

$("addBtn").addEventListener("click", () => openEditor(null));

// Экспорт — страховка от «удалил, а копии нигде нет»: UUID и ключи выдаются в
// панели провайдера один раз, восстановить их после потери часто нечем.
// Формат — JSON-массив профилей; любой элемент можно вставить обратно через
// «Новый профиль (JSON)» как есть.
$("exportBtn").addEventListener("click", async () => {
  const res = $("exportResult");
  const profiles = await listProfiles();
  if (!profiles.length) {
    res.textContent = t("exportEmpty");
    res.className = "hint bad";
    return;
  }
  const blob = new Blob([JSON.stringify(profiles, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const stamp = new Date().toISOString().slice(0, 10);
  a.download = `magicproxy-profiles-${stamp}.json`;
  a.click();
  URL.revokeObjectURL(url);
  res.textContent = t("exportDone", [String(profiles.length)]);
  res.className = "hint ok";
});

$("editorCancel").addEventListener("click", closeEditor);

$("editorSave").addEventListener("click", async () => {
  const res = $("editorResult");
  try {
    const obj = parseEditor();
    await saveProfile(obj);
    closeEditor();
    renderProfiles();
  } catch (e) {
    res.textContent = t("jsonError", [e.code ? humanError(e) : e.message]);
    res.className = "hint bad";
  }
});

$("editorTest").addEventListener("click", async () => {
  const res = $("editorResult");
  let obj;
  try {
    obj = parseEditor();
  } catch (e) {
    res.textContent = t("jsonError", [e.message]);
    res.className = "hint bad";
    return;
  }
  res.textContent = t("checking");
  res.className = "hint";
  const resp = await send("test", { profile: obj });
  if (resp.ok && resp.data?.valid) {
    res.textContent = t("configValid");
    res.className = "hint ok";
  } else {
    res.textContent = t("errPrefix", [resp.error || t("configInvalid")]);
    res.className = "hint bad";
  }
});

// --- Routing ----------------------------------------------------------------
function splitLines(v) {
  return v
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function loadRouting() {
  const r = await getRouting();
  $("routingMode").value = r.mode || "all";
  $("proxyDomains").value = (r.proxyDomains || []).join("\n");
  $("directDomains").value = (r.directDomains || []).join("\n");
  toggleRulesFields();
}

// «Всегда напрямую» действует в обоих режимах (см. applyProxyFor), поэтому поле
// видно всегда; от режима зависит только список «через прокси».
function toggleRulesFields() {
  $("proxyOnlyFields").style.display =
    $("routingMode").value === "rules" ? "block" : "none";
}
$("routingMode").addEventListener("change", toggleRulesFields);

$("saveRoutingBtn").addEventListener("click", async () => {
  const current = await getRouting();
  const next = {
    ...current,
    mode: $("routingMode").value,
    proxyDomains: splitLines($("proxyDomains").value),
    directDomains: splitLines($("directDomains").value),
  };
  const res = $("routingResult");
  try { await setRouting(next); }
  catch (e) { res.textContent = humanError(e); res.className = 'hint bad'; return; }
  // Не «при следующем включении»: PAC-часть подхватывается ближайшим проходом
  // согласования (≤30 с), правила sing-box — при ближайшем перезапуске ядра.
  res.textContent = t("routingSaved");
  res.className = "hint ok";
});

// --- Updates ----------------------------------------------------------------
function coreVersion(value) {
  if (typeof value !== "string") return "";
  const version = value.trim().replace(/^v/, "");
  return /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version) ? version : "";
}

$("checkUpdateBtn").addEventListener("click", async () => {
  const checkButton = $("checkUpdateBtn");
  const updateButton = $("updateCoreBtn");
  const res = $("updateResult");
  checkButton.disabled = true;
  updateButton.disabled = true;
  res.textContent = t("checking");
  res.className = "hint";
  try {
    const resp = await send("checkUpdate");
    if (!resp.ok) {
      res.textContent = t("errPrefix", [resp.error]);
      res.className = "hint bad";
      return;
    }

    const { current, approved, latest, updateAvailable, policyReady } = resp.data ?? {};
    const installed = coreVersion(current);
    const approvedVersion = coreVersion(approved);
    const latestVersion = coreVersion(latest);
    const installedText = installed ? t("updInstalledVersion", [installed]) : t("updUnknownVersion");

    if (policyReady === false) {
      res.textContent = installedText + " " + t("errCorePolicyPending");
    } else if (policyReady === true && updateAvailable === true && installed && approvedVersion && installed !== approvedVersion) {
      res.textContent = t("updInstalled", [installed, approvedVersion]);
      updateButton.disabled = false;
    } else if (policyReady === true && updateAvailable === false && installed && installed === approvedVersion) {
      res.textContent = t("updCurrent", [installed]);
      res.className = "hint ok";
    } else if (latestVersion) {
      // The old component reports the upstream release without checking a pin.
      res.textContent = installedText + " " + t("updLatestVersion", [latestVersion]);
      if (policyReady !== true && latestVersion !== installed) {
        res.textContent += " " + t("updLegacyComponent");
      }
    } else {
      res.textContent = installedText + " " + t("updAvailabilityUnknown");
    }
  } finally {
    checkButton.disabled = false;
  }
});

$("updateCoreBtn").addEventListener("click", async () => {
  const res = $("updateResult");
  res.textContent = t("updRunning");
  res.className = "hint";
  $("checkUpdateBtn").disabled = true;
  $("updateCoreBtn").disabled = true;
  try {
    const resp = await send("updateCore");
    if (resp.ok && resp.data?.updated) {
      res.textContent = t("updDone", [resp.data.version]);
      res.className = "hint ok";
    } else {
      // Старый компонент возвращает текст, новый также возвращает код ошибки.
      const err = /core update already in progress/i.test(resp.error || "")
        ? t("errUpdateBusy")
        : humanError(resp) || t("updFailed");
      res.textContent = t("errPrefix", [err]);
      res.className = "hint bad";
      $("updateCoreBtn").disabled = resp.code === "update_not_approved";
    }
  } finally {
    $("checkUpdateBtn").disabled = false;
  }
});

// --- Раздел «Данные» ---------------------------------------------------------
// Открываем в новой вкладке через chrome.tabs: на странице настроек расширения
// обычный href уводит из неё, а вернуться потом некуда.
for (const [id, url] of [["privacyLink", PRIVACY_URL], ["securityLink", SECURITY_URL]]) {
  const el = $(id);
  if (el) {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      chrome.tabs.create({ url });
    });
  }
}

// --- Init -------------------------------------------------------------------
localizeDom();
void bindAutomaticCheckPreference().catch(() => {
  $("profileCheckProgress").textContent = t("errCheckPreference");
});
renderProfiles();
loadRouting();
