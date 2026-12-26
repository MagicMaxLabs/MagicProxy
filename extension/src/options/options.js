import {
  listProfiles,
  deleteProfile,
  importProfiles,
  getActiveProfileId,
  getRouting,
  getDefaultAdapter,
  setDefaultAdapter,
  setRouting,
  setSiteRoute,
} from "../lib/profiles.js";
import { readImport } from "../lib/subscription.js";
import { PRIVACY_URL, SECURITY_URL, RELEASES_URL, STORAGE_KEYS } from "../common/constants.js";
import { t, localizeDom } from "../lib/i18n.js";
import { humanError, importErrorSummary } from "../lib/errors.js";

import { decorate, icon, send } from "../common/ui.js";
import { openEditor, availableAdapters, showAdapters } from "./editor.js";

const $ = (id) => document.getElementById(id);
const checkViews = new Map();
let checkingProfiles = false;

function renderCheck(output, result) {
  output.className = "result";
  const time = result?.checkedAt ? new Date(result.checkedAt).toLocaleTimeString() : "";
  output.title = time;
  if (result?.ip) {
    output.textContent = result.latencyMs + " " + t("msUnit");
    output.title = t("connectionCheckOk", [String(result.latencyMs), result.ip]) + " · " + time;
    const ip = document.createElement("small");
    ip.className = "ip-label";
    ip.textContent = result.ip;
    output.append(ip);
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
      view.output.className = "result";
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
  checkbox.checked = saved[key] !== false;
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

let renderRevision = 0;
let switching = false;
function filterProfiles() {
  const query = $("search").value.trim().toLowerCase();
  let matches = 0;
  for (const view of checkViews.values()) {
    view.row.hidden = !view.search.includes(query);
    if (!view.row.hidden) matches++;
  }
  $("tools").hidden = !checkViews.size;
  $("profileBody").hidden = !matches;
  $("profileHint").textContent = t(
    !checkViews.size ? "popupEmptyHelp" : matches ? "selectionHelp" : "noResults",
  );
}
$("search").oninput = filterProfiles;

function profileAction(name, title, action) {
  const button = document.createElement("button");
  button.className = "icon " + name;
  button.title = title;
  button.setAttribute("aria-label", title);
  button.append(icon(name));
  button.onclick = action;
  return button;
}

function markSelected(id) {
  for (const [key, { row, pick, badge }] of checkViews) {
    const selected = id === key;
    row.classList.toggle("active", selected);
    pick.setAttribute("aria-pressed", String(selected));
    badge.hidden = !selected;
  }
}

async function selectProfile(id) {
  if (switching) return;
  switching = true;
  $("profileCheckProgress").textContent = t("switching");
  try {
    const result = await send("setProfile", { profileId: id });
    markSelected(await getActiveProfileId());
    $("profileCheckProgress").textContent = result.ok ? "" : t("switchFailed", [humanError(result)]);
  } finally {
    switching = false;
  }
}

async function renderProfiles() {
  const revision = ++renderRevision;
  const [profiles, checks] = await Promise.all([listProfiles(), send("connectionChecks")]);
  const activeId = await getActiveProfileId();
  if (revision !== renderRevision) return;
  const previous = new Map((checks.data || []).map(({ id, result }) => [id, result]));
  const fragment = document.createDocumentFragment();
  checkViews.clear();
  for (const p of profiles) {
    const name = p.name || p.server;
    const row = document.createElement("div");
    row.className = "server";
    const pick = document.createElement("button");
    pick.className = "pick";
    pick.onclick = () => selectProfile(p.id);
    const mark = document.createElement("span");
    mark.className = "mark";
    const text = document.createElement("span");
    const title = document.createElement("b");
    const label = document.createElement("span");
    label.className = "ellipsis";
    label.textContent = name;
    const badge = document.createElement("em");
    badge.textContent = t("selected");
    title.append(label, badge);
    const server = document.createElement("small");
    server.className = "ellipsis";
    server.textContent = `${p.type.toUpperCase()} · ${p.server}:${p.port}`;
    pick.title = name + " · " + server.textContent;
    text.append(title, server);
    pick.append(mark, text);

    const output = document.createElement("output");
    renderCheck(output, previous.get(p.id));
    const actions = document.createElement("div");
    actions.className = "row";
    const button = profileAction("refresh", t("checkNamedProfile", [name]), () => runChecks([p.id]));
    button.dataset.short = t("shortTest");
    const edit = profileAction("edit", t("rowEdit") + " " + name, () => openEditor(p));
    const remove = profileAction("remove", t("rowDelete") + " " + name, async () => {
      if (!confirm(t("confirmDelete", [name]))) return;
      try {
        await deleteProfile(p.id);
      } catch (error) {
        $("profileCheckProgress").textContent = humanError(error);
      }
    });
    actions.append(button, edit, remove);
    row.append(pick, output, actions);
    fragment.append(row);
    checkViews.set(p.id, { row, pick, badge, button, output, search: pick.title.toLowerCase() });
  }
  $("profileBody").replaceChildren(fragment);
  markSelected(activeId);
  filterProfiles();
  updateCheckButtons();
}

$("addBtn").onclick = () => openEditor(null);
function openImport(help = false) {
  $("linkHelp").open = help;
  $("importResult").textContent = "";
  $("importDialog").showModal();
  $("importBox").focus();
}
$("openImport").onclick = () => openImport();
let importRequest;
function closeImport() {
  // Once a storage write has started, wait for the real result.
  if ($("closeImport").disabled) return;
  importRequest?.abort();
  importRequest = undefined;
  $("importBox").value = "";
  $("importBox").readOnly = $("importBtn").disabled = false;
  $("importDialog").close();
}
$("closeImport").onclick = closeImport;
$("importDialog").addEventListener("cancel", (event) => {
  event.preventDefault();
  closeImport();
});

// --- Import -----------------------------------------------------------------
$("importBtn").addEventListener("click", async () => {
  const input = $("importBox");
  const text = input.value;
  if (!text.trim()) {
    $("importResult").textContent = t("obEmptyLink");
    input.focus();
    return;
  }
  const res = $("importResult");
  const button = $("importBtn");
  const request = new AbortController();
  importRequest = request;
  button.disabled = input.readOnly = true;
  res.textContent = t("checking");
  res.className = "hint";
  try {
    const { profiles, errors } = await readImport(text, request.signal);
    if (request.signal.aborted) return;
    if (!profiles.length) {
      res.textContent = t("obParseFailBare") + importErrorSummary(errors);
      res.className = "hint bad";
      return;
    }
    $("closeImport").disabled = true;
    const { added, skipped } = await importProfiles(profiles);
    $("closeImport").disabled = false;
    res.textContent =
      t("importedCount", [String(added.length)]) +
      (skipped ? t("importedDup", [String(skipped)]) : "") +
      importErrorSummary(errors);
    res.className = errors.length ? "hint bad" : "hint ok";
    $("search").value = "";
    if (!errors.length && input.value === text) {
      $("profileCheckProgress").textContent = res.textContent;
      closeImport();
    }
    await renderProfiles();
  } catch (error) {
    if (request.signal.aborted) return;
    res.textContent = humanError(error);
    res.className = "hint bad";
  } finally {
    if (importRequest === request) {
      importRequest = undefined;
      button.disabled = input.readOnly = $("closeImport").disabled = false;
    }
  }
});

async function loadDefaultAdapter() {
  const reload = $("reloadAdapters");
  const warning = $("adapterVersionWarning");
  const status = $("defaultAdapterResult");
  const select = $("defaultAdapter");
  const save = $("saveDefaultAdapter");
  const previous = select.disabled ? undefined : selectedAdapter(select);
  reload.disabled = select.disabled = save.disabled = true;
  status.textContent = t("checking");
  warning.hidden = true;
  try {
    const [selected, adapters, version] = await Promise.all([
      getDefaultAdapter(), availableAdapters(), send("hostVersion"),
    ]);
    const names = adapters?.names;
    const choice = previous === undefined ? selected : previous;
    showAdapters(select, names || [], choice, false);
    const route = adapters?.ethernet || t("adapterSystem");
    select.prepend(new Option(t("adapterAutomatic") + " · " + route, "@auto"));
    if (choice === null) select.selectedIndex = 0;
    status.textContent = names?.length ? "" : t(names ? "adapterListEmpty" : "adapterListFailed");
    const expected = chrome.runtime.getManifest().version;
    if (version?.data?.host && version.data.host !== expected) {
      warning.textContent = t("adapterVersionWarning", [version.data.host, expected]);
      warning.hidden = false;
    }
    select.disabled = save.disabled = false;
  } catch (error) {
    status.textContent = humanError(error);
  } finally {
    reload.disabled = false;
  }
}

$("reloadAdapters").addEventListener("click", loadDefaultAdapter);

function selectedAdapter(select) {
  return select.selectedIndex === 0 ? null : select.value;
}

$("saveDefaultAdapter").addEventListener("click", async () => {
  const select = $("defaultAdapter");
  const button = $("saveDefaultAdapter");
  const status = $("defaultAdapterResult");
  $("reloadAdapters").disabled = button.disabled = select.disabled = true;
  status.textContent = t("checking");
  try {
    await setDefaultAdapter(selectedAdapter(select));
    status.textContent = t("defaultAdapterSaved");
    await renderProfiles();
  } catch (error) {
    status.textContent = humanError(error);
  } finally {
    $("reloadAdapters").disabled = button.disabled = select.disabled = false;
  }
});

$("exportBtn").addEventListener("click", async () => {
  const res = $("exportResult");
  const profiles = await listProfiles();
  if (!profiles.length) {
    res.textContent = t("exportEmpty");
    res.className = "hint bad";
    return;
  }
  if (!confirm(t("confirmExport"))) return;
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
  renderSiteRoutes(r.siteRoutes);
  $("saveRoutingBtn").disabled = false;
}

function renderSiteRoutes(routes = {}) {
  const list = $("quickSiteRoutes");
  list.replaceChildren();
  for (const [host, route] of Object.entries(routes).sort(([a], [b]) => a.localeCompare(b))) {
    const item = document.createElement("li");
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = t("siteRouteRemove");
    remove.setAttribute("aria-label", t("siteRouteRemoveHost", [host]));
    remove.addEventListener("click", async () => {
      remove.disabled = true;
      const status = $("siteRoutesResult");
      try {
        await setSiteRoute(host, null);
        status.textContent = t("siteRouteRemoved");
      } catch (error) {
        status.textContent = humanError(error);
      } finally {
        remove.disabled = false;
      }
    });
    item.append(`${host} · ${t(route === "direct" ? "siteRouteDirect" : "siteRouteProxy")} `, remove);
    list.append(item);
  }
  list.hidden = list.childElementCount === 0;
  $("quickSiteRoutesEmpty").hidden = !list.hidden;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[STORAGE_KEYS.PROFILES]) void renderProfiles();
  if (changes[STORAGE_KEYS.ACTIVE_PROFILE_ID]) markSelected(changes[STORAGE_KEYS.ACTIVE_PROFILE_ID].newValue);
  if (changes[STORAGE_KEYS.ROUTING]) {
    renderSiteRoutes(changes[STORAGE_KEYS.ROUTING].newValue?.siteRoutes);
  }
});

// «Всегда напрямую» действует в обоих режимах (см. applyProxyFor).
function toggleRulesFields() {
  $("proxyOnlyFields").hidden = $("routingMode").value !== "rules";
  $("proxyDomains").disabled = $("routingMode").value !== "rules";
}
$("routingMode").addEventListener("change", toggleRulesFields);

$("saveRoutingBtn").addEventListener("click", async () => {
  const next = {
    mode: $("routingMode").value,
    proxyDomains: splitLines($("proxyDomains").value),
    directDomains: splitLines($("directDomains").value),
  };
  const res = $("routingResult");
  try {
    await setRouting(next);
  } catch (e) {
    res.textContent = humanError(e);
    res.className = "hint bad";
    return;
  }
  // Не «при следующем включении»: PAC-часть подхватывается ближайшим проходом
  // согласования (≤30 с), правила sing-box — при ближайшем перезапуске ядра.
  res.textContent = t("routingSaved");
  res.className = "hint ok";
});

$("diagnosticLogs").addEventListener("toggle", async (event) => {
  if (!event.currentTarget.open) return;
  const entries = $("diagnosticLogEntries");
  entries.textContent = t("checking");
  const response = await send("logs");
  entries.textContent = response.ok
    ? response.data
        .slice(-60)
        .map((entry) => entry.line)
        .join("\n") || t("diagnosticLogsEmpty")
    : humanError(response);
});

// --- Раздел «Данные» ---------------------------------------------------------
// Открываем в новой вкладке через chrome.tabs: на странице настроек расширения
// обычный href уводит из неё, а вернуться потом некуда.
for (const [id, url] of [
  ["privacyLink", PRIVACY_URL],
  ["securityLink", SECURITY_URL],
]) {
  const el = $(id);
  if (el) {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      chrome.tabs.create({ url });
    });
  }
}

let diagnosticsLoaded = false;
async function loadDiagnostics() {
  if (diagnosticsLoaded) return;
  diagnosticsLoaded = true;
  const root = $("diagnosticContent");
  root.setAttribute("aria-busy", "true");
  root.textContent = t("checking");
  try {
    const response = await fetch(chrome.runtime.getURL("src/environment/environment.html"));
    if (!response.ok) throw new Error();
    const page = new DOMParser().parseFromString(await response.text(), "text/html");
    const content = page.querySelector("#environment");
    root.replaceChildren(document.importNode(content, true));
    await import("../environment/environment.js");
  } catch {
    diagnosticsLoaded = false;
    root.textContent = t("environmentUnavailable");
  } finally {
    root.removeAttribute("aria-busy");
  }
}

function showSection(name) {
  const sections = [...document.querySelectorAll(".pane")];
  const section = sections.find((el) => el.id === name) || $("servers");
  sections.forEach((el) => {
    el.hidden = el !== section;
  });
  $("sectionSelect").value = section.id;
  document.querySelectorAll("[data-section]").forEach((button) => {
    button.setAttribute("aria-current", button.dataset.section === section.id ? "page" : "false");
  });
  if (section.id === "diagnostics") void loadDiagnostics();
  if (section.id === "about") {
    void send("hostVersion").then(({ data }) => {
      $("hostVersion").textContent = data
        ? t("obHostInfo", [data.host, data.singbox])
        : t("popupHostMissing");
    });
  }
  history.replaceState(null, "", "#" + section.id);
  window.scrollTo(0, 0);
}

localizeDom();
decorate();
document.title = "MagicProxy · " + t("popupSettings");
$("version").textContent = "MagicProxy · " + chrome.runtime.getManifest().version;
$("releases").onclick = () => chrome.tabs.create({ url: RELEASES_URL });
for (const button of document.querySelectorAll("[data-section]")) {
  button.onclick = () => showSection(button.dataset.section);
}
$("sectionSelect").onchange = (event) => showSection(event.target.value);
const target = location.hash.slice(1);
showSection(target);
if (target === "import" || target === "help") openImport(target === "help");
if (target === "new") openEditor(null);
void bindAutomaticCheckPreference().catch(() => {
  $("profileCheckProgress").textContent = t("errCheckPreference");
});
renderProfiles().catch((error) => {
  $("profileCheckProgress").textContent = humanError(error);
}).finally(() => $("servers").removeAttribute("aria-busy"));
loadRouting();
void loadDefaultAdapter();
