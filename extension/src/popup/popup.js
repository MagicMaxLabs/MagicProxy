import {humanError} from '../lib/errors.js';
import { listProfiles, getActiveProfileId } from "../lib/profiles.js";
import { STORAGE_KEYS } from "../common/constants.js";
import { t, localizeDom } from "../lib/i18n.js";

const el = {
  hostStatus: document.getElementById("hostStatus"),
  hostBanner: document.getElementById("hostBanner"),
  profileSelect: document.getElementById("profileSelect"),
  toggleBtn: document.getElementById("toggleBtn"),
  toggleLabel: document.getElementById("toggleLabel"),
  connectionState: document.getElementById("connectionState"),
  statusLine: document.getElementById("statusLine"),
  logView: document.getElementById("logView"),
  optionsLink: document.getElementById("optionsLink"),
};

// Known native-messaging and host failures arrive as English technical text
// (Chrome's own errors plus the Go host's messages). The user reads them in
// their UI language instead.

function send(cmd, extra = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ cmd, ...extra }, (resp) =>
      resolve(resp || { ok: false, error: "no response" })
    );
  });
}

let desiredOn = false;
// True from the moment the toggle is clicked until its request resolves.
let busy = false;

// Host health gates the toggle: without a working core, turning the proxy "on"
// can only fail, and it used to fail by printing a raw English exception.
let hostReady = false;
let hostChecked = false;

function renderToggle() {
  el.toggleLabel.textContent = desiredOn ? t("toggleOn") : t("toggleOff");
  el.toggleBtn.className = desiredOn ? "toggle toggle--on" : "toggle toggle--off";
  el.toggleBtn.setAttribute("aria-pressed", String(desiredOn));
  document.body.classList.toggle("is-on", desiredOn);
}

function openOnboarding() {
  chrome.tabs.create({ url: chrome.runtime.getURL("src/onboarding/onboarding.html") });
  window.close();
}

async function refreshHostStatus() {
  const resp = await send("hostVersion");
  const core = resp.ok && resp.data ? resp.data.singbox : null;
  // resp.ok alone is not enough: the host answers "unavailable" when it is running
  // but the core is missing, and that used to render as a healthy green pill.
  // Three outcomes, matching onboarding.js probe(): "unavailable" = the host could
  // not find the core, "unknown" = it found it but could not execute it (the
  // antivirus-quarantine case). Treating "unknown" as healthy showed a green pill
  // AND hid the banner — the only permanent link to the screen written for it.
  hostReady = !!(resp.ok && core && core !== "unavailable" && core !== "unknown");
  hostChecked = true;
  el.hostStatus.dataset.ready = String(hostReady);

  if (hostReady) {
    el.hostStatus.textContent = t("popupHostReady");
    el.hostStatus.title = `host ${resp.data.host} · sing-box ${core}`;
    el.hostBanner.classList.add("hidden");
  } else {
    el.hostStatus.textContent = t("popupHostMissing");
    el.hostStatus.title = resp.error ? humanError(resp.error) : t("hostUnavailable");
    el.hostBanner.textContent = resp.ok
      ? t("bannerCoreBroken")
      : t("bannerHostMissing");
    el.hostBanner.classList.remove("hidden");
  }
  applyToggleAvailability();
}

async function loadProfiles() {
  const [profiles, activeId] = await Promise.all([
    listProfiles(),
    getActiveProfileId(),
  ]);
  el.profileSelect.innerHTML = "";
  if (profiles.length === 0) {
    const opt = document.createElement("option");
    opt.textContent = t("noProfiles");
    opt.value = "";
    el.profileSelect.appendChild(opt);
    applyToggleAvailability();
    return;
  }
  for (const p of profiles) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = `${p.name} · ${p.type}`;
    if (p.id === activeId) opt.selected = true;
    el.profileSelect.appendChild(opt);
  }
  applyToggleAvailability();
}

// Gating the toggle on host health must NEVER block turning the proxy OFF.
// The design is deliberately fail-closed: when the host dies, chrome.proxy stays
// pointed at the (now dead) local port so traffic cannot leak out directly. If the
// off switch were also disabled, the user would be left with a profile that has no
// internet and no way to recover from the UI.
function applyToggleAvailability() {
  // While the user's own enable/disable is still in flight, the 2 s refresh must
  // not re-enable or relabel the button: storage already holds the NEW intent, so
  // the poll would flip the label and a second click would fire the opposite
  // action against a request that has not finished.
  if (busy) return;
  const hasProfile = el.profileSelect.value !== "";
  el.toggleBtn.disabled = desiredOn ? false : !hostReady || !hasProfile;
}

function renderState(s) {
  el.statusLine.title = "";
  desiredOn = !!s.on;
  const updating = !!s.updating;
  renderToggle();
  const failed = !!(s.retryRequired || s.lastError || (hostChecked && !hostReady));
  document.body.classList.toggle("is-error", failed && !updating);
  el.connectionState.textContent = updating ? t("popupUpdating")
    : failed ? t("popupConnectionError")
    : desiredOn && s.running ? t("popupStateOn")
    : desiredOn ? t("statusHealing")
    : !el.profileSelect.value ? t("popupEmpty") : t("popupStateOff");
  // Intent just changed, so the off-switch exemption may now apply.
  applyToggleAvailability();
  if (s.updating) {
    el.statusLine.textContent = t(desiredOn ? 'statusUpdating' : 'popupUpdateOff');
    el.statusLine.className = 'status';
  } else if (s.retryRequired) {
    el.statusLine.textContent = t('statusRetryRequired');
    el.statusLine.className = 'status status--err';
  } else if (s.lastError) {
    el.statusLine.textContent = t("errPrefix", [humanError(s.lastError)]);
    el.statusLine.className = "status status--err";
  } else if (desiredOn && s.running) {
    // hh:mm:ss — без единиц, чтобы не локализовать «мин»/«ч». Растущий счётчик
    // и есть доказательство, что ядро не перезапускалось за спиной у пользователя.
    const u = Number(s.uptimeSec) || 0;
    const hhmmss = [Math.floor(u / 3600), Math.floor((u % 3600) / 60), u % 60]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
    const check = s.connectionCheck;
    const connection = check?.ip
      ? t("connectionCheckOk", [String(check.latencyMs), check.ip])
      : check?.code ? humanError(check) : t("statusConnectionUnverified");
    const lines = [t("statusActive", [String(s.port), hhmmss]), connection];
    if (!s.webrtcGuarded) lines.push(t("warnWebrtcForeign"));
    el.statusLine.textContent = lines.join("\n");
    el.statusLine.title = check?.checkedAt ? new Date(check.checkedAt).toLocaleTimeString() : "";
    el.statusLine.className = s.webrtcGuarded && !check?.code ? "status status--on" : "status status--warn";
  } else if (s.healing) {
    el.statusLine.textContent = t("statusHealing");
    el.statusLine.className = "status";
  } else if (s.foreignProxy) {
    // Прокси профиля держит другое расширение. Снять его мы не можем, но молчать
    // нельзя: без этой строки попап писал бы «Выключено», пока браузер не работает.
    el.statusLine.textContent = t("statusOffForeign");
    el.statusLine.className = "status status--warn";
  } else if (hostChecked && !hostReady) {
    el.statusLine.textContent = t("popupHostHelp");
    el.statusLine.className = "status status--err";
  } else if (!el.profileSelect.value) {
    el.statusLine.textContent = t("popupEmptyHelp");
    el.statusLine.className = "status";
  } else {
    el.statusLine.textContent = t("popupOffHelp");
    el.statusLine.className = "status status--off";
  }
}

async function refreshState() {
  if (busy) return;
  const resp = await send("state");
  if (busy) return;
  if (resp.ok) renderState(resp.data);
  else {
    document.body.classList.add("is-error");
    el.connectionState.textContent = t("popupConnectionError");
    el.statusLine.textContent = t("errPrefix", [humanError(resp.error)]);
    el.statusLine.className = "status status--err";
    applyToggleAvailability();
  }
}

async function refreshLogs() {
  const resp = await send("logs");
  if (resp.ok && Array.isArray(resp.data)) {
    el.logView.textContent = resp.data
      .slice(-60)
      .map((l) => l.line)
      .join("\n");
  }
}

// Смену профиля выполняет service worker: записать выбор в storage мало, работающее
// ядро надо перезапустить под новый конфиг. Раньше здесь стоял только setActiveProfileId(),
// и прежний сервер оставался рабочим до цикла «выключить — включить».
el.profileSelect.addEventListener("change", async () => {
  if (busy) return;
  const restoreFocus = document.activeElement === el.profileSelect;
  const id = el.profileSelect.value || null;
  const wasOn = desiredOn;
  busy = true;
  el.profileSelect.disabled = true;
  if (wasOn) {
    el.toggleBtn.disabled = true;
    el.statusLine.textContent = t("statusSwitching");
    el.statusLine.className = "status";
  }
  const resp = await send("setProfile", { profileId: id });
  busy = false;
  el.profileSelect.disabled = false;
  if (!resp.ok) {
    el.statusLine.textContent = t("errPrefix", [humanError(resp.error)]);
    el.statusLine.className = "status status--err";
  }
  await refreshState();
  if (wasOn) await refreshLogs();
  if (restoreFocus && document.activeElement === document.body) el.profileSelect.focus();
});

el.toggleBtn.addEventListener("click", async () => {
  if (busy) return;
  const restoreFocus = document.activeElement === el.toggleBtn;
  busy = true;
  el.toggleBtn.disabled = true;
  // Пока запрос в полёте, список профилей заблокирован: иначе выбор уедет вперёд
  // намерения, и на экране будет один профиль, а в работе другой.
  el.profileSelect.disabled = true;
  el.statusLine.textContent = desiredOn ? t("statusStopping") : t("statusStarting");
  el.statusLine.className = "status";
  const resp = desiredOn
    ? await send("disable")
    : await send("enable", { profileId: el.profileSelect.value });
  busy = false;
  el.toggleBtn.disabled = false;
  el.profileSelect.disabled = false;
  if (!resp.ok) {
    el.statusLine.textContent = t("errPrefix", [humanError(resp.error)]);
    el.statusLine.className = "status status--err";
  }
  await refreshState();
  await refreshLogs();
  if (restoreFocus && !el.toggleBtn.disabled && document.activeElement === document.body) {
    el.toggleBtn.focus();
  }
});

el.optionsLink.addEventListener("click", (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

// Two permanent routes back to the setup instructions. Previously the only signal
// was a tooltip on a pill, so a user who closed the onboarding tab had no way back.
el.hostBanner.addEventListener("click", openOnboarding);
el.hostStatus.addEventListener("click", () => {
  if (!hostReady) openOnboarding();
});

(async function init() {
  localizeDom();
  // Read the persisted intent straight from storage first. Everything else has to
  // talk to the native host, which can take up to 15 s; during that window the
  // button would otherwise read "Включить" to a user who is already ON.
  const d = await chrome.storage.local.get(STORAGE_KEYS.DESIRED);
  desiredOn = !!(d[STORAGE_KEYS.DESIRED] && d[STORAGE_KEYS.DESIRED].on);
  renderToggle();
  el.connectionState.textContent = desiredOn ? t("statusCheckingConn") : t("popupStateOff");
  // Строка состояния тоже обязана отражать намерение сразу. Раньше чинилась только
  // надпись на кнопке, а строка держала разметочное «Выключено» до конца опроса
  // хоста — а это круг Native Messaging на разбуженном воркере. Включённый
  // пользователь секунду видел, что у него всё выключено.
  el.statusLine.textContent = desiredOn ? t("statusCheckingConn") : t("statusOff");
  el.statusLine.className = desiredOn ? "status" : "status status--off";
  // An ON user can act immediately; an OFF user waits for the host probe.
  if (desiredOn) el.toggleBtn.disabled = false;

  // Sequential, not Promise.all: loadProfiles() reads hostReady to decide whether
  // the toggle can be enabled, so the host probe has to finish first.
  await refreshHostStatus();
  await loadProfiles();
  await refreshState();
  // Логи — только когда панель раскрыта: свёрнутая тянула 200 строк каждые две
  // секунды впустую. При раскрытии подтягиваем сразу, дальше — с опросом.
  const logsPanel = el.logView.closest("details");
  logsPanel.addEventListener("toggle", () => {
    if (logsPanel.open) refreshLogs();
  });
  if (logsPanel.open) await refreshLogs();
  let refreshing = false;
  let polls = 0;
  setInterval(async () => {
    if (refreshing || busy) return;
    refreshing = true;
    try {
      // Refresh local readiness too: losing or installing the component must
      // change the banner and enable gate without closing the popup.
      if (++polls % 5 === 0) await refreshHostStatus();
      await refreshState();
    } finally {
      refreshing = false;
    }
    if (desiredOn && logsPanel.open) refreshLogs();
  }, 2000);
})();
