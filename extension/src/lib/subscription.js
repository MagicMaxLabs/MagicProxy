import { looksLikeSubscriptionUrl, parseSubscription } from "./parse.js";
import { t } from "./i18n.js";

import { validateProfile } from "./schema.js";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_LINES = 10_000;
const TIMEOUT_MS = 15_000;

async function downloadSubscription(url, cancel) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout;
  let reader;
  try {
    const response = await fetch(url, {
      credentials: "omit",
      cache: "no-store",
      redirect: "manual",
      referrerPolicy: "no-referrer",
      signal,
    });
    reader = response.body?.getReader();
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      throw new Error(t("subscriptionRedirect"));
    }
    if (!response.ok) throw new Error(t("subscriptionHttpError", [String(response.status)]));
    if (Number(response.headers.get("content-length")) > MAX_BYTES) {
      throw new Error(t("subscriptionTooLarge"));
    }
    if (!reader) throw new Error(t("subscriptionFormat"));
    const decoder = new TextDecoder();
    let length = 0;
    let body = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BYTES) throw new Error(t("subscriptionTooLarge"));
      body += decoder.decode(value, { stream: true });
    }
    return body + decoder.decode();
  } catch (error) {
    // Fetch errors can include the original subscription URL.
    cancel?.throwIfAborted();
    if (timeout.aborted) throw new Error(t("subscriptionTimeout"));
    if (error instanceof TypeError) throw new Error(t("subscriptionUnavailable"));
    throw error;
  } finally {
    if (reader) {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

// Call directly from the click handler so Chrome can show the permission prompt.
export async function readImport(text, cancel) {
  cancel?.throwIfAborted();
  if (/^\s*[\[{]/.test(text)) {
    try {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      if (!list.length || list.length > MAX_LINES) throw new Error();
      const profiles = list.map(item => {
        const profile = validateProfile(item);
        delete profile.id;
        return profile;
      });
      return { profiles, errors: [] };
    } catch {
      throw new Error(t("invalidImportJson"));
    }
  }
  if (!looksLikeSubscriptionUrl(text)) return parseSubscription(text);
  const url = new URL(text.trim());
  if (url.protocol !== "https:") throw new Error(t("subscriptionHttpsRequired"));
  const origins = [`https://${url.hostname}/*`];
  const granted = await chrome.permissions.request({ origins }).catch(() => false);
  cancel?.throwIfAborted();
  if (!granted) throw new Error(t("subscriptionPermission"));
  const body = await downloadSubscription(url, cancel);
  cancel?.throwIfAborted();
  if (/^\s*</.test(body)) throw new Error(t("subscriptionFormat"));
  const result = parseSubscription(body, MAX_LINES);
  if (result.tooManyLines) throw new Error(t("subscriptionTooLarge"));
  if (!result.profiles.length && !result.errors.length) throw new Error(t("subscriptionFormat"));
  return result;
}
