// SPDX-License-Identifier: AGPL-3.0-only
import type { ProfileConfig } from "./types";

type Language = NonNullable<ProfileConfig["settingsLanguage"]>;
export type Caption = string | readonly [zh: string, en: string];
type Copy = { text?: Caption; title?: Caption; aria?: Caption; placeholder?: Caption };
export function settingsLanguage(value?: string): Language {
  return value === "en-US" || value === "zh-CN" ? value : "auto";
}

export function resolveSettingsLanguage(language: Language, locale: string) {
  if (language !== "auto") return language;
  return /^zh(?:[-_]|$)/i.test(locale) ? "zh-CN" : "en-US";
}

// Only bind copy that we own. Never translate or recreate editable values,
// profile names, model IDs or voice names when switching the settings language.
export function preferenceLabels(initial: Language = "auto", locale = "zh-CN") {
  const bindings = new WeakMap<HTMLElement, Copy>();
  let language = resolveSettingsLanguage(initial, locale);
  const t = (caption: Caption) => typeof caption === "string" ? caption : caption[language === "zh-CN" ? 0 : 1];
  function apply(node: HTMLElement, copy: Copy) {
    if (copy.text !== undefined) node.textContent = t(copy.text);
    if (copy.title !== undefined) node.title = t(copy.title);
    if (copy.aria !== undefined) node.setAttribute("aria-label", t(copy.aria));
    if (copy.placeholder !== undefined) (node as HTMLInputElement).placeholder = t(copy.placeholder);
  }
  function bind<T extends HTMLElement>(node: T, copy: Copy): T {
    bindings.set(node, copy);
    apply(node, copy);
    return node;
  }
  function refresh(node: HTMLElement) {
    const copy = bindings.get(node);
    if (copy) apply(node, copy);
    for (const child of node.children) refresh(child as HTMLElement);
  }
  return { t, bind, get language() { return language; },
    switchTo(root: HTMLElement, selection: Language) {
      language = resolveSettingsLanguage(selection, locale);
      root.lang = language;
      refresh(root);
    }
  };
}

const messages: ReadonlyMap<string, string> = new Map([
  ["接口地址已改变，请填写新服务的密钥。", "The endpoint changed. Enter the key for the new service."],
  ["接口地址改变后请重新明确填写密钥，不能沿用原接口凭据。", "Enter a new API key after changing the endpoint."],
  ["默认语言应为语言代码或名称，如 en、zh、English。", "Use a language code or name, such as en, zh or English."],
  ["目标语言应为语言代码，如 zh、en、ja、zh-Hant。", "Enter a target language code, such as en, zh, ja or zh-Hant."],
  ["排除语言应为语言代码，如 zh、en；多个语言用逗号分隔。", "Use language codes separated by commas for translation exclusions, such as zh, en."],
  ["不发音的语言应为语言代码，如 zh、ja；多个语言用逗号分隔。", "Use language codes separated by commas for speech exclusions, such as zh, ja."],
  ["配置 ID 或名称无效／重复。", "Check for empty names or duplicate profile IDs."],
  ["快捷键有重复，请为每个动作选择不同按键。", "Choose a different shortcut for each action."],
  ["快捷键格式应为 Alt+R、Ctrl+Shift+K 或单键。", "Enter a single key or a shortcut such as Alt+R or Ctrl+Shift+K."],
  ["并发必须为 1–8 的整数。", "Concurrency must be an integer from 1 to 8."],
  ["预加载预算无效。", "Set audio to 10–600 seconds and memory to 1–128 MiB."],
  ["请先填写 Fish API Key，再获取音色。", "Enter a Fish API key before loading voices."],
  ["模型列表格式无效，可继续手动填写模型。", "Invalid model list. You can still enter a model manually."],
  ["Fish 模型列表格式无效，可继续手动填写模型。", "Invalid Fish model list. You can still enter a model manually."],
  ["Fish 音色列表格式无效。", "Invalid Fish voice list."],
  ["Fish 协议只允许官方 API 地址。", "Use the official API endpoint for Fish Audio."],
  ["Fish 协议只允许官方 API 地址；其他服务请明确选择相应协议。", "Use the official Fish API endpoint, or choose a different provider."],
  ["Index bridge 未报告已部署的模型，可继续手动填写模型。", "The Index bridge did not return a model. Enter one manually."],
  ["Index bridge 协议／音色列表无效。", "Invalid Index bridge protocol or voice list."],
  ["登录管理器不可用：密钥仅在本次 Zotero 会话中保存。", "Login Manager is unavailable. Keys will last only for this Zotero session."],
  ["登录管理器不可用：密钥仅在本次 Zotero 会话中保存，不会写入明文配置。", "Login Manager is unavailable. Keys will stay in memory for this session only."],
  ["本次会话密钥已清除，但无法确认登录管理器中的密钥已删除。", "Session keys cleared. Could not verify removal from Login Manager."],
  ["本次会话密钥已清除，但登录管理器不可用，无法确认持久密钥已删除。", "Session keys cleared. Login Manager is unavailable, so saved key removal could not be verified."]
]);
export function notice(error: unknown): Caption {
  const original = error instanceof Error ? error.message : String(error);
  const translated = messages.get(original);
  return translated ? [original, translated] : original;
}
