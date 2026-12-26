import { decorate } from "../common/ui.js";
import { localizeDom, t } from "../lib/i18n.js";
import { humanError } from "../lib/errors.js";
import { STORAGE_KEYS } from "../common/constants.js";

const $ = (id) => document.getElementById(id);
const expectedZone = $("expected-zone");
const checkButton = $("environment-check");
const useGeoZone = $("use-geo-zone");
const dateTimeStyle = { dateStyle: "medium", timeStyle: "long" };
const autoGeo = $("auto-geo-zone");
const search = $("zone-search");
let browserClock, browserZone, browserOffsetClock;
const zones = new Set(["UTC", ...Intl.supportedValuesOf("timeZone")]);
// IANA fixed offsets have the opposite sign to UTC offsets.
for (let offset = -12; offset <= 14; offset++) {
  if (offset) zones.add("Etc/GMT" + (offset > 0 ? "-" : "+") + Math.abs(offset));
}
let detectedZone = "";
let exitIp = "";
let detectedGeoClockId;
let selectedGeoClockId;
let detectedClock = null;
let comparisonClock = null;
const clockStart = $("browser-clock-start");
const clockStop = $("browser-clock-stop");
const dataDir = $("chrome-data-dir");
const profileScope = $("browser-clock-profile");
const earlyScope = $("browser-clock-early");
const trialStatus = $("browser-clock-status");
let trialPending = false;
let checkingEnvironment = false;
let trialReading;
let connected = false;
let statusRequest = 0;
let remotePending = false;
let trialStatusUnknown = false;
let trialAction = 0;

function showClockAlert({ failure, retryZone } = {}) {
  const message = $("clock-message");
  if (message.textContent !== (failure || "")) message.textContent = failure || "";
  $("clock-alert").hidden = !failure;
  $("clock-retry").hidden = !retryZone;
  if (retryZone) $("clock-retry").textContent = t("clockRetry") + " " + retryZone;
}

function updateTrialButtons() {
  const busy = trialPending || remotePending || Boolean(trialReading) || trialStatusUnknown;
  $("clock-retry").disabled = busy || checkingEnvironment || !connected;
  $("clock-dismiss").disabled = trialPending || remotePending;
  checkButton.disabled = checkingEnvironment || trialPending || remotePending;
  clockStart.disabled = !connected || !expectedZone.value || busy || checkingEnvironment;
  search.disabled = expectedZone.disabled = useGeoZone.disabled = trialPending || remotePending;
  clockStop.disabled = !busy;
  profileScope.disabled = dataDir.disabled = busy;
  earlyScope.disabled = busy || !profileScope.checked;
  $("trial-comparison").textContent = trialReading && detectedClock
    ? t(trialReading.zone === detectedClock.resolvedOptions().timeZone ? "environmentTrialMatchesIp" : "environmentTrialDiffersIp")
    : "";
}

function showTrialReading(reading) {
  trialReading = reading;
  if (reading) $("clock-controls").open = true;
  const key = reading?.profile ? "environmentTrialProfileApplied" : "environmentTrialApplied";
  trialStatus.textContent = reading ? t(key, [reading.zone, String(reading.offsetMinutes)]) : "";
  updateTrialButtons();
}

async function refreshTrial() {
  const action = trialAction;
  if (trialPending) return;
  const request = ++statusRequest;
  try {
    const response = await chrome.runtime.sendMessage({ cmd: "browserClockStatus" });
    if (action !== trialAction || request !== statusRequest) return;
    if (!response?.ok || !response.data) throw new Error("Missing trial status");
    const wasUnknown = trialStatusUnknown;
    trialStatusUnknown = false;
    if (connected !== response.data.connected && !checkingEnvironment) {
      for (const id of ["webrtc-policy", "webrtc-verdict", "webrtc-local"]) $(id).textContent = "";
    }
    connected = response.data.connected;
    if (detectedGeoClockId && detectedGeoClockId !== response.data.geoClockId) {
      clearGeoReport();
      $("exit-ip").textContent = t(connected ? "probeChanged" : "environmentInactive");
    }
    remotePending = response.data.pending;
    if (wasUnknown || trialReading || response.data.reading) showTrialReading(response.data.reading);
    else updateTrialButtons();
    if (remotePending) {
      $("clock-controls").open = true;
      trialStatus.textContent = t("environmentTrialWaiting");
    }
    showClockAlert(response.data);
  } catch {
    if (action !== trialAction || request !== statusRequest) return;
    trialStatusUnknown = true;
    trialStatus.textContent = t("environmentTrialStatusUnknown");
    updateTrialButtons();
  }
}

function listZones(selected = "") {
  const query = search.value.trim().toLowerCase().replaceAll(" ", "_");
  const options = [new Option(t("environmentZoneNone"), "")];
  for (const zone of [...zones].sort()) {
    if (zone.toLowerCase().includes(query)) options.push(new Option(zone, zone));
  }
  if (options.length === 1) options[0].text = t("environmentZoneEmpty");
  expectedZone.replaceChildren(...options);
  expectedZone.value = selected;
}

function chooseGeoZone() {
  if (!detectedZone || !detectedGeoClockId) return;
  zones.add(detectedZone);
  search.value = "";
  listZones(detectedZone);
  selectedGeoClockId = detectedGeoClockId;
  selectComparisonZone();
}

function clearGeoReport() {
  exitIp = $("tab-ip").value = $("tab-comparison").textContent = "";
  detectedZone = "";
  detectedClock = null;
  detectedGeoClockId = undefined;
  $("geo-time").hidden = $("geo-action").hidden = true;
  $("geo-status").textContent = $("geo-time").textContent = "";
  if (selectedGeoClockId) {
    selectedGeoClockId = undefined;
    expectedZone.value = "";
    selectComparisonZone();
  }
  updateTrialButtons();
}

function zoneWithOffset(now, zone, formatter) {
  const offset = formatter.formatToParts(now).find(({ type }) => type === "timeZoneName").value;
  return zone + " · " + offset;
}

function reportClock() {
  const now = new Date();
  const currentZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (browserZone !== currentZone) {
    browserZone = currentZone;
    browserClock = new Intl.DateTimeFormat(undefined, dateTimeStyle);
    browserOffsetClock = new Intl.DateTimeFormat("en", { timeZoneName: "longOffset" });
    updateComparison();
  }
  $("browser-time").textContent = browserClock.format(now);
  $("browser-zone").textContent = zoneWithOffset(now, browserZone, browserOffsetClock);
  if (detectedClock) $("geo-time").textContent = detectedClock.format(now);
  if (comparisonClock) {
    $("expected-time").textContent = t("environmentExpectedTime", [comparisonClock.format(now)]);
  }
}

function selectComparisonZone() {
  const zone = expectedZone.value;
  comparisonClock = zone ? new Intl.DateTimeFormat(undefined, { ...dateTimeStyle, timeZone: zone }) : null;
  $("expected-time").hidden = !comparisonClock;
  updateComparison();
  reportClock();
  updateTrialButtons();
}

function updateComparison() {
  $("zone-result").textContent = comparisonClock
    ? t(comparisonClock.resolvedOptions().timeZone === browserZone ? "environmentZoneMatch" : "environmentZoneMismatch")
    : "";
}

function reportGeoTime(zone, geoClockId) {
  try {
    if (!zone) throw new Error("Missing GeoIP time zone");
    detectedClock = new Intl.DateTimeFormat(undefined, { ...dateTimeStyle, timeZone: zone });
    detectedZone = zone;
    detectedGeoClockId = geoClockId;
    const offsetClock = new Intl.DateTimeFormat("en", { timeZone: detectedZone, timeZoneName: "longOffset" });
    $("geo-status").textContent = t("environmentGeoResult", [zoneWithOffset(new Date(), detectedZone, offsetClock)]);
    $("geo-time").hidden = false;
    $("geo-action").hidden = !geoClockId;
    if (autoGeo.checked) chooseGeoZone();
    reportClock();
  } catch {
    $("geo-status").textContent = t("environmentGeoFailed");
  }
}

// URL canonicalizes IPv6, including compressed zero groups. Reject shorthand
// IPv4, credentials and ports before parsing. No network request is made.
function normalizeIp(input) {
  const ip = input.trim();
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
    return ip.split(".").every(n => Number(n) <= 255 && String(Number(n)) === n) ? ip : "";
  }
  if (!ip.includes(":") || !/^[a-f0-9:.]+$/i.test(ip)) return "";
  try { return new URL("https://[" + ip + "]/").hostname; } catch { return ""; }
}

$("tab-ip").addEventListener("input", () => {
  const raw = $("tab-ip").value.trim();
  const tab = normalizeIp(raw);
  const proxy = normalizeIp(exitIp);
  let key = "environmentIpInvalid";
  if (tab && !proxy) key = "environmentIpFirst";
  else if (tab && tab === proxy) key = "environmentIpMatch";
  else if (tab && tab.includes(":") !== proxy.includes(":")) key = "environmentIpFamilies";
  else if (tab) key = "environmentIpMismatch";
  $("tab-comparison").textContent = raw ? t(key) : "";
});

async function reportExitIp() {
  try {
    const response = await chrome.runtime.sendMessage({ cmd: "checkActiveEnvironment" });
    const result = response?.data;
    if (!response?.ok || !result) throw new Error("Missing probe response");
    if (result.ip) {
      statusRequest++;
      connected = true;
      exitIp = result.ip;
      detectedGeoClockId = result.geoClockId;
      $("exit-ip").textContent = t("environmentIpResult", [result.profileName || "", result.ip, String(result.latencyMs)]);
      reportGeoTime(result.timeZone, result.geoClockId);
    } else if (result.code === "probe_environment_inactive") {
      connected = false;
      $("exit-ip").textContent = t("environmentInactive");
    } else {
      $("exit-ip").textContent = humanError(result);
    }
  } catch {
    $("exit-ip").textContent = t("environmentUnavailable");
  }
}

async function reportWebRtcPolicy() {
  try {
    const { value, levelOfControl } = await chrome.privacy.network.webRTCIPHandlingPolicy.get({});
    $("webrtc-policy").textContent = t("environmentRtcPolicy", [value, levelOfControl]);
    $("webrtc-verdict").textContent = t(value === "disable_non_proxied_udp" ? "environmentRtcGuarded" : "environmentRtcOpen");
  } catch {
    $("webrtc-policy").textContent = t("environmentUnavailable");
  }
}

async function gatherLocalIce() {
  const peer = new RTCPeerConnection({ iceServers: [] });
  const types = new Set();
  let deadline;
  try {
    const complete = new Promise((resolve) => {
      deadline = setTimeout(() => resolve(false), 3000);
      peer.onicecandidate = ({ candidate }) => {
        if (candidate?.type) types.add(candidate.type);
      };
      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState === "complete") resolve(true);
      };
    });
    peer.createDataChannel("environment-check");
    const gather = peer.createOffer().then(async (offer) => {
      await peer.setLocalDescription(offer);
      return complete;
    });
    return { completed: await Promise.race([gather, complete]), types: [...types] };
  } finally {
    clearTimeout(deadline);
    peer.close();
  }
}

async function reportLocalIce() {
  try {
    const { completed, types } = await gatherLocalIce();
    const key = completed ? "environmentRtcCandidates" : "environmentRtcTimeout";
    $("webrtc-local").textContent = t(key, [types.join(", ") || t("environmentRtcNone")]);
  } catch {
    $("webrtc-local").textContent = t("environmentUnavailable");
  }
}

const environment = $("environment");
localizeDom(environment);
decorate(environment);
reportClock();
zones.add(browserZone);
listZones();
search.setAttribute("aria-label", t("environmentZoneSearch"));
autoGeo.disabled = true;
chrome.storage.local.get(STORAGE_KEYS.AUTO_GEO_ZONE).then(prefs => {
  autoGeo.checked = prefs[STORAGE_KEYS.AUTO_GEO_ZONE] === true;
}).catch(() => {}).finally(() => { autoGeo.disabled = false; });
function setAutoGeo(value) {
  autoGeo.checked = value;
  void chrome.storage.local.set({ [STORAGE_KEYS.AUTO_GEO_ZONE]: value }).catch(() => {
    $("geo-status").textContent = t("errCheckPreference");
  });
}
autoGeo.addEventListener("change", () => {
  setAutoGeo(autoGeo.checked);
  if (autoGeo.checked) chooseGeoZone();
});
function manualZone() {
  if (autoGeo.checked) setAutoGeo(false);
  selectedGeoClockId = undefined;
  selectComparisonZone();
}
search.addEventListener("input", () => {
  listZones();
  manualZone();
});
function visible() {
  return !document.hidden && !environment.closest("[hidden]");
}
setInterval(() => { if (visible()) reportClock(); }, 1000);
void refreshTrial();
setInterval(() => { if (visible()) void refreshTrial(); }, 2500);
function refreshVisible() {
  if (!visible()) return;
  reportClock();
  void refreshTrial();
}
document.addEventListener("visibilitychange", refreshVisible);
const pane = environment.closest(".pane");
if (pane) new MutationObserver(refreshVisible).observe(pane, { attributes: true, attributeFilter: ["hidden"] });
profileScope.addEventListener("change", () => {
  earlyScope.disabled = !profileScope.checked;
  if (earlyScope.disabled) earlyScope.checked = false;
});
clockStart.addEventListener("click", () => startClock(false));
$("clock-retry").addEventListener("click", () => startClock(true));
$("clock-dismiss").addEventListener("click", async () => {
  const response = await chrome.runtime.sendMessage({ cmd: "browserClockDismiss" });
  if (response?.ok) showClockAlert();
});
async function startClock(retry) {
  const action = ++trialAction;
  trialPending = true;
  showClockAlert();
  $("clock-controls").open = true;
  trialStatus.textContent = t("environmentTrialWaiting");
  updateTrialButtons();
  try {
    const response = await chrome.runtime.sendMessage(retry ? { cmd: "browserClockRetry" } : {
      cmd: "browserClockStart", dataDir: dataDir.value.trim(), zone: expectedZone.value,
      profile: profileScope.checked, early: earlyScope.checked, geoClockId: selectedGeoClockId,
    });
    if (action !== trialAction) return;
    if (!response?.ok || !response.data) throw new Error(response?.error || t("environmentUnavailable"));
    showTrialReading(response.data);
  } catch (error) {
    if (action === trialAction) trialStatus.textContent = error.message;
  } finally {
    if (action === trialAction) {
      trialPending = false;
      updateTrialButtons();
    }
  }
}
clockStop.addEventListener("click", async () => {
  const action = ++trialAction;
  trialPending = true;
  updateTrialButtons();
  clockStop.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ cmd: "browserClockStop" });
    if (!response?.ok) throw new Error(response?.error || t("environmentUnavailable"));
    remotePending = false;
    trialStatusUnknown = false;
    showTrialReading(undefined);
  } catch (error) {
    trialStatus.textContent = error.message;
  } finally {
    if (action === trialAction) {
      trialPending = false;
      updateTrialButtons();
    }
  }
});
expectedZone.addEventListener("change", manualZone);
useGeoZone.addEventListener("click", chooseGeoZone);
checkButton.addEventListener("click", async () => {
  checkingEnvironment = true;
  updateTrialButtons();
  clearGeoReport();
  $("webrtc-verdict").textContent = "";
  reportClock();
  for (const id of ["exit-ip", "webrtc-policy", "webrtc-local"]) $(id).textContent = t("checking");
  try {
    await Promise.all([reportExitIp(), reportWebRtcPolicy(), reportLocalIce()]);
  } finally {
    checkingEnvironment = false;
    updateTrialButtons();
    void refreshTrial();
  }
});
