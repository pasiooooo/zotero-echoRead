// SPDX-License-Identifier: AGPL-3.0-only
import en from "../addon/_locales/en/messages.json";
import zh from "../addon/_locales/zh/messages.json";
import { resolveSettingsLanguage, settingsLanguage } from "./preferences-language";
import { watchSettingsLanguage } from "./settings";

type Addon = { id: string; description?: string };

// Zotero copies the description into the card when it renders. An open
// manager needs a one-time refresh on save, including its detail view.
function refreshCards(addon: Addon) {
  for (const win of Services.wm.getEnumerator("zotero:basicViewer")) {
    try {
      if (win.closed) continue;
      const doc = win.document.querySelector("browser")?.contentDocument;
      if (doc?.documentURI !== "chrome://mozapps/content/extensions/aboutaddons.html") continue;
      for (const node of doc.querySelectorAll(`addon-card[addon-id="${addon.id}"] .addon-description`)) {
        node.textContent = addon.description;
      }
    } catch (error) {
      // A viewer may be closing during a save or uninstall.
      if (!win.closed) Zotero.logError(error);
    }
  }
}

export function bindAddonDescription(addon: Addon): (() => void) | undefined {
  // The manifest supplies the host-language fallback at install and when
  // disabled. Only shadow EchoRead's inherited getter on its live wrapper.
  if (!Object.isExtensible(addon) || Object.hasOwn(addon, "description")) return;
  let description: string;
  const get = () => description;
  const unwatch = watchSettingsLanguage(value => {
    const language = resolveSettingsLanguage(settingsLanguage(value), Zotero.locale || "zh-CN");
    const next = (language === "zh-CN" ? zh : en).description.message;
    if (next === description) return;
    description = next;
    if (Object.getOwnPropertyDescriptor(addon, "description")?.get === get) refreshCards(addon);
  });
  try {
    Object.defineProperty(addon, "description", { configurable: true, enumerable: true, get });
    refreshCards(addon);
  } catch (error) {
    unwatch();
    if (Object.getOwnPropertyDescriptor(addon, "description")?.get === get) delete addon.description;
    throw error;
  }
  return () => {
    unwatch();
    if (Object.getOwnPropertyDescriptor(addon, "description")?.get !== get) return;
    delete addon.description;
    refreshCards(addon);
  };
}
