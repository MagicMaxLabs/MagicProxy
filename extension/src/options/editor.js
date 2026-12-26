import { t } from "../lib/i18n.js";
import { saveProfile } from "../lib/profiles.js";
import { validateProfile } from "../lib/schema.js";
import { humanError } from "../lib/errors.js";
import { send } from "../common/ui.js";

const $ = (id) => document.getElementById(id);
const dialog = $("editorOverlay");
const result = $("editorResult");
let draft;
let adapterRequest = 0;

const TEMPLATES = {
  vless: {
    name: "VLESS Reality",
    type: "vless",
    server: "example.com",
    port: 443,
    uuid: "",
    flow: "xtls-rprx-vision",
    tls: {
      enabled: true,
      serverName: "www.microsoft.com",
      insecure: false,
      utls: { enabled: true, fingerprint: "chrome" },
      reality: { enabled: true, publicKey: "", shortId: "" },
    },
  },
  "vless-ws": {
    name: "VLESS WS",
    type: "vless",
    server: "example.com",
    port: 443,
    uuid: "",
    tls: { enabled: true, serverName: "example.com", utls: { enabled: true, fingerprint: "chrome" } },
    transport: { type: "ws", path: "/ws", host: "example.com" },
  },
  vmess: {
    name: "VMess",
    type: "vmess",
    server: "example.com",
    port: 443,
    uuid: "",
    alterId: 0,
    tls: { enabled: true, serverName: "example.com" },
    transport: { type: "ws", path: "/", host: "example.com" },
  },
  trojan: {
    name: "Trojan",
    type: "trojan",
    server: "example.com",
    port: 443,
    password: "",
    tls: { enabled: true, serverName: "example.com" },
  },
  shadowsocks: {
    name: "Shadowsocks",
    type: "shadowsocks",
    server: "example.com",
    port: 8388,
    method: "2022-blake3-aes-128-gcm",
    password: "",
    tls: { enabled: false },
  },
  shadowtls: {
    name: "SS + ShadowTLS",
    type: "shadowsocks",
    server: "example.com",
    port: 443,
    method: "2022-blake3-aes-128-gcm",
    password: "",
    tls: { enabled: true, serverName: "www.microsoft.com", utls: { enabled: true, fingerprint: "chrome" } },
    shadowtls: { version: 3, password: "" },
  },
  hysteria2: {
    name: "Hysteria2",
    type: "hysteria2",
    server: "example.com",
    port: 443,
    password: "",
    tls: { enabled: true, serverName: "example.com", insecure: false },
    // No obfs stub: an obfs block with an empty password is fatal to the core, so
    // the template would not start as shipped. Add obfs only if your server uses it.
    hysteria2: { upMbps: 50, downMbps: 200 },
  },
  hysteria: {
    name: "Hysteria v1",
    type: "hysteria",
    server: "example.com",
    port: 443,
    tls: { enabled: true, serverName: "example.com", insecure: false },
    hysteria1: { authStr: "", upMbps: 100, downMbps: 100, obfs: "" },
  },
  tuic: {
    name: "TUIC",
    type: "tuic",
    server: "example.com",
    port: 443,
    uuid: "",
    password: "",
    tls: { enabled: true, serverName: "example.com", alpn: ["h3"] },
    tuic: { congestionControl: "bbr", udpRelayMode: "native" },
  },
  anytls: {
    name: "AnyTLS",
    type: "anytls",
    server: "example.com",
    port: 443,
    password: "",
    tls: { enabled: true, serverName: "example.com", insecure: false },
  },
  wireguard: {
    name: "WireGuard",
    type: "wireguard",
    server: "engage.cloudflareclient.com",
    port: 2408,
    wireguard: {
      privateKey: "",
      peerPublicKey: "",
      preSharedKey: "",
      localAddress: ["172.16.0.2/32"],
      mtu: 1408,
      reserved: [0, 0, 0],
    },
  },
  ssh: {
    name: "SSH",
    type: "ssh",
    server: "example.com",
    port: 22,
    username: "root",
    password: "",
    privateKey: "",
    // Ключ хоста обязателен: без него любой сервер на пути может выдать себя за
    // ваш и забрать пароль. Сверьте ключ с владельцем сервера по доверенному каналу.
    hostKey: "",
  },
  socks: {
    name: "SOCKS",
    type: "socks",
    server: "example.com",
    port: 1080,
    socksVersion: "5",
    username: "",
    password: "",
    tls: { enabled: false },
  },
  http: {
    name: "HTTP(S) proxy",
    type: "http",
    server: "example.com",
    port: 8080,
    username: "",
    password: "",
    tls: { enabled: false, serverName: "example.com" },
  },
};

export function showAdapters(select, names, selected, inherits) {
  select.replaceChildren(new Option(t("adapterSystem"), ""));
  if (inherits) select.prepend(new Option(t("adapterInherit"), ""));
  for (const name of names) select.add(new Option(name, name));
  if (selected && !names.includes(selected)) {
    select.add(new Option(t("adapterSaved", [selected]), selected));
  }
  if (selected) select.value = selected;
  else select.selectedIndex = inherits && selected === "" ? 1 : 0;
}

export async function availableAdapters() {
  const response = await send("networkAdapters");
  return response.ok && Array.isArray(response.data?.names) ? response.data : null;
}

async function loadAdapters(selected) {
  const requestId = ++adapterRequest;
  const select = $("editorAdapter");
  const hint = $("editorAdapterHint");
  showAdapters(select, [], selected, true);
  select.disabled = true;
  hint.textContent = t("checking");
  const names = (await availableAdapters())?.names;
  if (requestId !== adapterRequest) return;
  showAdapters(select, names || [], selected, true);
  hint.textContent = t(names?.length ? "adapterHint" : names ? "adapterListEmpty" : "adapterListFailed");
  select.disabled = false;
}

const authFields = {
  vless: ["uuid"],
  vmess: ["uuid"],
  tuic: ["uuid", "password"],
  socks: ["socksVersion", "username", "password"],
  http: ["username", "password"],
  shadowsocks: ["method", "password"],
  ssh: ["username", "password", "privateKey", "hostKey"],
  trojan: ["password"],
  anytls: ["password"],
  hysteria2: ["password"],
  hysteria: ["hysteria1.authStr"],
  wireguard: ["wireguard.privateKey", "wireguard.peerPublicKey", "wireguard.localAddress"],
};

function templateFor(p) {
  if (p.type === "vless" && p.transport?.type === "ws") return "vless-ws";
  return p.shadowtls ? "shadowtls" : p.type;
}

function fieldLabel(path) {
  return t(`field_${path.replaceAll(".", "_")}`);
}

function renderFields() {
  const profile = draft.profile;
  $("editorName").value = profile.name || "";
  $("editorType").value = templateFor(profile);
  const fields = ["server", "port", ...authFields[profile.type]];
  if (profile.shadowtls) fields.push("shadowtls.password");
  if (profile.tls?.enabled) fields.push("tls.serverName");
  if (profile.tls?.reality) fields.push("tls.reality.publicKey", "tls.reality.shortId");
  if (profile.transport?.type === "ws") fields.push("transport.path");
  for (const old of $("formFields").querySelectorAll(".dynamic")) old.remove();
  for (const path of fields) {
    const label = document.createElement("label");
    label.className = "dynamic";
    label.textContent = fieldLabel(path);
    const input = document.createElement("input");
    input.dataset.path = path;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.type = path === "port" ? "number" : /password|privateKey|authStr/.test(path) ? "password" : "text";
    const value = path.split(".").reduce((o, key) => o?.[key], profile);
    input.value = Array.isArray(value) ? value.join(", ") : (value ?? "");
    label.append(input);
    $("formFields").append(label);
  }
  void loadAdapters(profile.bindInterface);
}

// Only write changed fields. A password-only form edit must preserve nested
// transport options and the distinction between absent and empty values.
function updateField(input) {
  const path = input.dataset.path;
  const keys = path.split(".");
  const leaf = keys.pop();
  let parent = draft.profile;
  for (const key of keys) parent = parent[key] ??= {};
  if (path === "port") parent[leaf] = Number(input.value);
  else if (path === "wireguard.localAddress")
    parent[leaf] = input.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  else parent[leaf] = input.value;
}

function feedback(message, ok = false) {
  result.className = ok ? "ok" : "bad";
  result.textContent = message;
  result.scrollIntoView({ block: "nearest" });
}

function readProfile() {
  try {
    const value = draft.json ? JSON.parse($("editorJson").value) : draft.profile;
    const profile = validateProfile(value);
    // Identity belongs to the edited record, never to pasted JSON.
    if (draft.id) profile.id = draft.id;
    else delete profile.id;
    profile.name = profile.name?.trim() || profile.server;
    return profile;
  } catch (error) {
    const path = error.message.split(": ").at(-1);
    const input = [...$("formFields").querySelectorAll("[data-path]")].find((el) => el.dataset.path === path);
    if (!draft.json && input) input.focus();
    const reason = error instanceof SyntaxError ? t("invalidJson") : t("errInvalidProfile");
    feedback(input ? reason + " " + fieldLabel(path) : reason);
    return null;
  }
}

function showMode(json) {
  draft.json = json;
  $("formFields").hidden = $("adapterFields").hidden = json;
  $("jsonFields").hidden = !json;
  $("jsonMode").setAttribute("aria-pressed", String(json));
  $("formMode").setAttribute("aria-pressed", String(!json));
  result.textContent = "";
  if (json) {
    $("editorJson").value = JSON.stringify(draft.profile, null, 2);
    $("editorJson").focus();
  } else {
    renderFields();
    $("editorName").focus();
  }
}

export function openEditor(profile) {
  draft = { id: profile?.id, profile: structuredClone(profile || TEMPLATES.socks), dirty: false };
  $("editorTitle").textContent = t(profile ? "editorTitleEdit" : "editorTitleNew");
  dialog.showModal();
  showMode(false);
}

$("jsonMode").onclick = () => {
  if (!draft.json) showMode(true);
};
$("formMode").onclick = () => {
  if (!draft.json) return;
  // An untouched template can still have required fields waiting for input.
  if ($("editorJson").value === JSON.stringify(draft.profile, null, 2)) return showMode(false);
  const profile = readProfile();
  if (profile) {
    draft.profile = profile;
    showMode(false);
  }
};

dialog.addEventListener("input", ({ target }) => {
  if (target.id === "editorType") return;
  if (target.id === "editorName") draft.profile.name = target.value;
  if (target.dataset.path) updateField(target);
  draft.dirty = true;
  result.textContent = "";
});
$("editorAdapter").onchange = ({ target }) => {
  if (target.selectedIndex === 0) delete draft.profile.bindInterface;
  else draft.profile.bindInterface = target.value;
  draft.dirty = true;
};
$("editorType").onchange = ({ target }) => {
  if ((draft.id || draft.dirty) && !confirm(t("replaceTemplate"))) {
    target.value = templateFor(draft.profile);
    return;
  }
  const next = structuredClone(TEMPLATES[target.value]);
  if (draft.id || draft.dirty) next.name = draft.profile.name;
  if (draft.profile.bindInterface !== undefined) next.bindInterface = draft.profile.bindInterface;
  draft.profile = next;
  draft.dirty = true;
  result.textContent = "";
  renderFields();
};

function closeEditor() {
  adapterRequest++;
  dialog.close();
  $("editorJson").value = "";
  $("editorName").value = "";
  for (const field of $("formFields").querySelectorAll(".dynamic")) field.remove();
  draft = null;
}

function cancelEdit() {
  if (!draft.busy && (!draft.dirty || confirm(t("discardChanges")))) closeEditor();
}
dialog.addEventListener("cancel", (e) => {
  e.preventDefault();
  cancelEdit();
});
$("editorClose").onclick = $("editorCancel").onclick = cancelEdit;

async function submit(save) {
  const profile = readProfile();
  if (!profile || draft.busy) return;
  draft.busy = true;
  const controls = [...dialog.querySelectorAll("button,input,textarea,select")].filter((el) => !el.disabled);
  for (const control of controls) control.disabled = true;
  feedback(t("checking"), true);
  try {
    if (save) {
      await saveProfile(profile);
      closeEditor();
    } else {
      const response = await send("test", { profile });
      const ok = response.ok && response.data?.valid;
      feedback(ok ? t("configValid") : humanError(response) || t("configInvalid"), ok);
    }
  } catch (error) {
    feedback(humanError(error));
  } finally {
    if (draft) draft.busy = false;
    for (const control of controls) control.disabled = false;
  }
}
$("editorSave").onclick = () => submit(true);
$("editorTest").onclick = () => submit(false);
