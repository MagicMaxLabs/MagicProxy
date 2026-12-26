import { humanError } from "../lib/errors.js";
import { listProfiles, getActiveProfileId, getRouting, setSiteRoute } from "../lib/profiles.js";
import { routeForSite, siteHostname } from "../lib/proxy.js";
import { STORAGE_KEYS } from "../common/constants.js";
import { t, localizeDom } from "../lib/i18n.js";
import { decorate, icon, send } from "../common/ui.js";
import { bindTrafficArt } from "./traffic.js";

const $ = (id) => document.getElementById(id);
const setTrafficRates = bindTrafficArt(document.querySelector(".traffic-art"));
const picker = $("profileSelect");
const toggle = $("toggleBtn");
const heading = $("connectionState");
const siteView = $("siteView");
let profiles = [];
let state = { on: false };
let hostIssue = "checking";
let action = "";
let generation = 0;
let checkInProgress = false;
let lastCheck;
let checkError = "";
let ready = false;
let site;
let routing = {};

function openPage(target) {
  const path = target === "setup" ? "src/onboarding/onboarding.html" : "src/options/options.html#" + target;
  chrome.tabs.create({ url: chrome.runtime.getURL(path) });
  window.close();
}

function renderSite() {
  if (!site) return;
  const rule = routing.siteRoutes?.[site.host] || "auto";
  const route = routeForSite(site.host, routing);
  const label = route === "direct" ? "siteRouteDirect" : route === "proxy" ? "siteRouteProxy" : "routeAuto";
  const active = state.on && state.running && !state.updating && !state.lastError && !hostIssue && !action;
  $("routeLabel").textContent = active
    ? t(label)
    : t(rule === "auto" ? "autoRule" : "savedRule") + (rule === "auto" ? "" : " " + t(label));
  $("routeLabel").parentElement.classList.toggle("explicit", route === "direct" || rule !== "auto");
  for (const button of siteView.querySelectorAll("[data-route]")) {
    button.setAttribute("aria-pressed", String(button.dataset.route === rule));
  }
}

async function setupSite() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const host = siteHostname(tab?.url);
  if (!host) return;
  routing = await getRouting();
  site = { host, id: tab.id };
  $("siteHost").textContent = $("siteRuleLabel").textContent = host;
  $("siteRule").title = t("popupSiteRule", [host]);
  $("siteRule").hidden = false;
  const status = $("siteRuleStatus");
  $("siteRule").onclick = () => {
    siteView.hidden = false;
    status.textContent = t(state.on ? "rulePriority" : "ruleWhileOff");
    $("siteBack").focus();
  };
  $("siteBack").onclick = () => {
    siteView.hidden = true;
    $("siteRule").focus();
  };
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !siteView.hidden) {
      event.preventDefault();
      $("siteBack").click();
    }
  });
  const buttons = [...siteView.querySelectorAll("[data-route]")];
  for (const button of buttons) {
    button.append(icon("check"));
    button.onclick = async () => {
      if (button.getAttribute("aria-pressed") === "true") return;
      buttons.forEach((item) => {
        item.disabled = true;
      });
      status.textContent = t("checking");
      try {
        const [current] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (current?.id !== site.id || siteHostname(current.url) !== host) {
          status.textContent = t("siteRouteTabChanged");
          return;
        }
        const next = button.dataset.route === "auto" ? null : button.dataset.route;
        const { applied } = await setSiteRoute(host, next);
        routing = await getRouting();
        renderSite();
        status.textContent =
          next === null
            ? t(applied ? "removedReload" : "siteRouteRemoved")
            : t(applied ? "siteRouteApplied" : "siteRouteSaved");
      } catch (error) {
        status.textContent = humanError(error);
      } finally {
        buttons.forEach((item) => {
          item.disabled = false;
        });
        if (!siteView.hidden && document.activeElement === document.body) button.focus();
      }
    };
  }
  renderSite();
}

let lastTrafficSample;
let downloadRate = 0;
let uploadRate = 0;

function formatTraffic(bytes) {
  const units = ["byteUnit", "kibUnit", "mibUnit", "gibUnit", "tibUnit"];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  const value = new Intl.NumberFormat(document.documentElement.lang, {
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(bytes);
  return [value, t(units[unit])];
}

function renderRate(direction, bytesPerSecond) {
  const [value, unit] = formatTraffic(bytesPerSecond);
  document.getElementById(`${direction}Value`).textContent = value;
  document.getElementById(`${direction}Unit`).textContent = t("trafficRateUnit", [unit]);
}

function renderConnectionMetrics(running, sample, uptimeSec = 0) {
  document.getElementById("connectionMetrics").hidden = !running;
  const total = document.getElementById("trafficTotal");
  const showTraffic = running && Boolean(sample);
  document.getElementById("trafficStats").hidden = !showTraffic;
  $("noMeter").hidden = showTraffic;
  if (!showTraffic) total.textContent = t("popupUptimeLabel");
  if (running) {
    const uptime = document.getElementById("connectionUptimeValue");
    const seconds = Number(uptimeSec) || 0;
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const timer = [hours, minutes, seconds % 60].map((value) => String(value).padStart(2, "0")).join(":");
    uptime.textContent = timer;
    uptime.dateTime = `PT${seconds}S`;
  }
  if (!showTraffic) {
    lastTrafficSample = undefined;
    downloadRate = uploadRate = 0;
    setTrafficRates(0, 0);
    return;
  }
  const previous = lastTrafficSample;
  if (!previous || previous.session !== sample.session) {
    downloadRate = uploadRate = 0;
  } else if (sample.elapsedMs > previous.elapsedMs) {
    const elapsed = (sample.elapsedMs - previous.elapsedMs) / 1000;
    downloadRate = Math.max(0, (sample.downloadBytes - previous.downloadBytes) / elapsed);
    uploadRate = Math.max(0, (sample.uploadBytes - previous.uploadBytes) / elapsed);
  }
  renderRate("download", downloadRate);
  renderRate("upload", uploadRate);
  setTrafficRates(downloadRate, uploadRate);
  total.textContent = t("trafficSessionTotal", [
    formatTraffic(sample.downloadBytes + sample.uploadBytes).join(" "),
  ]);
  lastTrafficSample = sample;
}

function showNotice(message, primary, secondary, pending = false) {
  $("notice").hidden = false;
  if ($("statusLine").textContent !== message) $("statusLine").textContent = message;
  $("statusLine").className = pending ? "message hint" : "message bad";
  $("progress").hidden = !pending;
  for (const [id, item] of [
    ["retry", primary],
    ["details", secondary],
  ]) {
    const button = $(id);
    button.disabled = false;
    button.hidden = !item;
    button.textContent = item ? t(item[0]) : "";
    button.onclick = item?.[1] || null;
  }
}

function showIp(value) {
  const field = $("exitIpValue");
  if (field.textContent === value) return;
  field.replaceChildren();
  for (const [index, group] of value.split(":").entries()) {
    if (index) field.append(":", document.createElement("wbr"));
    field.append(group);
  }
}

function render() {
  $("clockWarning").hidden = !state.clockFailure;
  $("clockWarning").title = state.clockFailure || "";
  const profile = profiles.find((p) => p.id === picker.value);
  const diagnostic = ["diagnostics", () => openPage("diagnostics")];
  const pending = action || (!ready ? "checking" : state.updating ? "popupUpdating" : "");
  const problem = hostIssue || state.retryRequired || state.lastError;
  const running = state.on && state.running && !pending && !problem;
  const check = state.connectionCheck;
  const warning = running && (check?.code || !state.webrtcGuarded || checkError);
  const empty = !profiles.length && !pending && !problem && !state.on && !state.foreignProxy;

  // A lost host must never lock the user into a dead proxy.
  toggle.disabled = Boolean(action || (!state.on && (!ready || hostIssue || !profile || state.updating)));
  toggle.setAttribute("aria-pressed", String(state.on));
  $("toggleLabel").textContent = t(state.on ? "toggleOn" : "toggleOff");
  picker.disabled = Boolean(action || !profiles.length || !ready || checkInProgress);
  picker.hidden = !profiles.length;
  picker.title = profile?.name || t("popupConnection");
  $("blank").hidden = !empty;
  $("notice").hidden = $("serverInfo").hidden = true;
  heading.className =
    !pending && (problem || warning || state.foreignProxy) ? "issue" : running ? "running" : "";
  document.body.classList.toggle("off", !running);
  renderConnectionMetrics(running, state.traffic, state.uptimeSec);
  renderSite();

  if (pending) {
    heading.textContent = t(pending);
    showNotice(state.updating ? t(state.on ? "statusUpdating" : "popupUpdateOff") : "", null, null, true);
  } else if (hostIssue) {
    heading.textContent = t(hostIssue);
    const install = hostIssue === "hostLost" ? diagnostic : ["setupHelp", () => openPage("setup")];
    showNotice(t(hostIssue + "Hint"), ["recheckBtn", () => refresh(true)], install);
  } else if (state.retryRequired || state.lastError) {
    heading.textContent = t("popupConnectionError");
    const message = state.retryRequired ? t("statusRetryRequired") : humanError(state.lastError);
    showNotice(message, profile && state.on ? ["retryNow", () => perform("enable")] : null, diagnostic);
  } else if (running) {
    showIp(checkInProgress || !check ? t("checking") : check.ip || "—");
    $("exitIpValue").title = check?.checkedAt ? new Date(check.checkedAt).toLocaleTimeString() : "";
    $("recheckIp").disabled = checkInProgress;
    heading.textContent = t(warning ? "checkWarning" : "popupStateOn");
    if (warning) {
      $("connectionMetrics").hidden = true;
      const message = !state.webrtcGuarded
        ? t(check?.code || checkError ? "combinedWarning" : "warnWebrtcForeign")
        : checkError || humanError(check);
      showNotice(message, ["recheckBtn", checkServer], diagnostic);
      $("retry").disabled = checkInProgress;
    }
  } else if (state.on) {
    heading.textContent = t("restoring");
    showNotice("", null, null, true);
  } else if (state.foreignProxy) {
    heading.textContent = t("popupStateOff");
    showNotice(t("statusOffForeign"), null, diagnostic);
  } else if (empty) {
    heading.textContent = t("popupEmpty");
  } else if (!profile) {
    heading.textContent = t("selectProfile");
  } else {
    heading.textContent = t("popupStateOff");
    $("serverInfo").hidden = false;
    $("server").textContent = $("server").title = profile.server + ":" + profile.port;
    const time = lastCheck?.checkedAt
      ? new Date(lastCheck.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + " · "
      : "";
    $("lastCheck").textContent = checkInProgress
      ? t("checking")
      : time +
        (lastCheck?.ip
          ? lastCheck.latencyMs + " " + t("msUnit")
          : lastCheck?.code
            ? t("unreachable")
            : t("connectionCheckPending"));
    $("lastCheck").title = lastCheck?.code ? humanError(lastCheck) : lastCheck?.ip || "";
    $("testServer").disabled = checkInProgress || !!hostIssue;
  }
}

async function loadProfiles() {
  const [items, activeId, checks] = await Promise.all([
    listProfiles(),
    getActiveProfileId(),
    send("connectionChecks"),
  ]);
  profiles = items;
  picker.replaceChildren(
    ...items.map((p) => new Option((p.name || p.server) + " · " + p.type.toUpperCase(), p.id)),
  );
  if (items.some((p) => p.id === activeId)) picker.value = activeId;
  else if (items.length) picker.prepend(new Option(t("selectProfile"), "", true, true));
  if (!picker.value && items.length) picker.options[0].disabled = true;
  lastCheck = checks.data?.find((entry) => entry.id === picker.value)?.result;
}

async function refresh(probe = false) {
  const token = ++generation;
  if (probe) {
    const response = await send("hostVersion");
    if (token !== generation) return;
    const core = response.data?.singbox;
    if (!response.ok) {
      hostIssue = !state.on && humanError(response) === t("errHostMissing") ? "hostMissing" : "hostLost";
    } else {
      hostIssue = !core || ["unknown", "unavailable"].includes(core) ? "coreBlocked" : "";
    }
  }
  const response = await send("state", { checkActive: true });
  if (token !== generation) return;
  state = response.ok ? response.data : { ...state, running: false, lastError: humanError(response) };
  if (
    checkError &&
    state.connectionCheck?.ip &&
    state.connectionCheck.checkedAt > (lastCheck?.checkedAt || 0)
  )
    checkError = "";
  ready = true;
  render();
}

async function checkServer() {
  if (checkInProgress || action) return;
  const token = ++generation;
  const id = picker.value;
  checkInProgress = true;
  checkError = "";
  render();
  const response = await send(state.on ? "checkActiveNow" : "checkConnection", { profileId: id });
  if (token !== generation) return;
  checkInProgress = false;
  lastCheck = response.ok ? response.data : { code: "probe_host" };
  if (state.on && (!response.ok || lastCheck?.code)) {
    checkError = humanError(response.ok ? lastCheck : response);
  }
  await refresh();
}

async function perform(cmd) {
  if (action) return;
  generation++;
  checkInProgress = false;
  checkError = "";
  const focus = document.activeElement;
  const profileId = picker.value;
  action = cmd === "setProfile" ? "switching" : cmd === "enable" ? "statusStarting" : "statusStopping";
  render();
  const response = await send(cmd, { profileId });
  await loadProfiles();
  action = "";
  await refresh(!!hostIssue);
  if (!response.ok && !state.lastError && !hostIssue) {
    $("connectionMetrics").hidden = $("serverInfo").hidden = true;
    showNotice(humanError(response), null, ["diagnostics", () => openPage("diagnostics")]);
  }
  if (document.activeElement === document.body) focus?.focus();
}

async function init() {
  localizeDom();
  decorate();
  void setupSite().catch(() => {
    $("siteRule").hidden = true;
  });
  $("optionsLink").onclick = () => chrome.runtime.openOptionsPage();
  $("testServer").onclick = $("recheckIp").onclick = checkServer;
  for (const button of document.querySelectorAll("[data-open]"))
    button.onclick = () => openPage(button.dataset.open);
  toggle.onclick = () => perform(state.on ? "disable" : "enable");
  picker.onchange = () => perform("setProfile");
  const saved = await chrome.storage.local.get(STORAGE_KEYS.DESIRED);
  state.on = !!saved[STORAGE_KEYS.DESIRED]?.on;
  render();
  await loadProfiles();
  if (!action) await refresh(true);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[STORAGE_KEYS.ROUTING]) {
      routing = changes[STORAGE_KEYS.ROUTING].newValue || {};
      renderSite();
    }
    if (!action && (changes[STORAGE_KEYS.PROFILES] || changes[STORAGE_KEYS.ACTIVE_PROFILE_ID])) {
      checkInProgress = false;
      generation++;
      void loadProfiles().then(() => {
        if (!action) return refresh(!ready);
      });
    }
  });
  let refreshing = false;
  let polls = 0;
  setInterval(async () => {
    if (action || checkInProgress || refreshing) return;
    refreshing = true;
    try {
      await refresh(++polls % 5 === 0);
    } finally {
      refreshing = false;
    }
  }, 2000);
}

void init();
