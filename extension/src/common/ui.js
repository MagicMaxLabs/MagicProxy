import { t } from "../lib/i18n.js";

const paths = {
  moon: "M20 15a9 9 0 0 1-11-11 9 9 0 1 0 11 11Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  system: "M3 4h18v13H3zM8 21h8m-4-4v4",
  refresh: "M20 11a8 8 0 1 0-2 6M20 4v7h-7",
  reset: "M4 10a8 8 0 1 1 2 7M4 4v6h6",
  gear: "M10 3h4l.6 2.5 1.7 1 2.5-.7 2 3.4-1.8 1.8v2l1.8 1.8-2 3.4-2.5-.7-1.7 1L14 21h-4l-.6-2.5-1.7-1-2.5.7-2-3.4 1.8-1.8v-2L3.2 9.2l2-3.4 2.5.7 1.7-1zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  next: "m9 6 6 6-6 6",
  previous: "m15 6-6 6 6 6",
  down: "M12 3v18m-6-6 6 6 6-6",
  up: "M12 21V3m-6 6 6-6 6 6",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  check: "m4 12 5 5 11-11",
  plus: "M5 12h14M12 5v14",
  close: "m6 6 12 12M6 18 18 6",
  servers: "M3 4h18v6H3zM3 14h18v6H3zM7 7h1m-1 10h1",
  routes: "M4 18h5l7-12h5m-4-4 4 4-4 4M4 6h5l1.5 3m3 6 2 3H21m-4-4 4 4-4 4",
  diagnostics: "M2 12h5l3-9 4 18 3-9h5",
  advanced: "M3 7h5m4 0h9M3 17h10m4 0h4M8 4h4v6H8zM13 14h4v6h-4z",
  about: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.4",
  edit: "M4 16 16 4l4 4L8 20H4zM13 7l4 4",
  remove: "M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7",
  import: "M12 2v13m-5-5 5 5 5-5M4 15v5h16v-5",
  export: "M12 15V2m-5 5 5-5 5 5M4 15v5h16v-5",
};

export function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "ico");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}

export function decorate(root = document) {
  for (const element of root.querySelectorAll("[data-icon]")) {
    element.prepend(icon(element.dataset.icon));
    const key = element.dataset.i18nTitle;
    if (key) element.setAttribute("aria-label", t(key));
  }
}

export function send(cmd, extra = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ cmd, ...extra }, (response) => {
      const error = chrome.runtime.lastError;
      resolve(response || { ok: false, error: error?.message || t("errHostOperation") });
    });
  });
}
