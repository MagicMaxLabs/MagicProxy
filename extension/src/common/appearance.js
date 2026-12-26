// Appearance belongs to this extension profile, independently of server settings.
const THEME_KEY = "appearanceTheme";
const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
const DEFAULT_THEME = "dark";
let preference = DEFAULT_THEME;

function applyTheme() {
  const theme = preference === "system"
    ? (systemTheme.matches ? "dark" : "light")
    : preference;
  document.documentElement.dataset.magicTheme = theme;
  const select = document.getElementById("themeSelect");
  if (select) select.value = preference;
}

function readPreference(value) {
  preference = ["dark", "light", "system"].includes(value) ? value : DEFAULT_THEME;
  applyTheme();
}

applyTheme();
systemTheme.addEventListener("change", () => {
  if (preference === "system") applyTheme();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[THEME_KEY]) readPreference(changes[THEME_KEY].newValue);
});
chrome.storage.local.get(THEME_KEY).then((data) => readPreference(data[THEME_KEY]));

function bindThemeSelect() {
  const select = document.getElementById("themeSelect");
  if (!select) return;
  applyTheme();
  select.addEventListener("change", async () => {
    readPreference(select.value);
    await chrome.storage.local.set({ [THEME_KEY]: preference });
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bindThemeSelect, { once: true });
} else {
  bindThemeSelect();
}
