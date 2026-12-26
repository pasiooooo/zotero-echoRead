// SPDX-License-Identifier: AGPL-3.0-only
import { DEFAULT_SHORTCUTS } from "./profiles";
import type { ShortcutAction, ShortcutMap } from "./types";

export function eventShortcut(event: KeyboardEvent): string {
  if (["Control", "Alt", "Shift", "Meta", "Dead", "Unidentified", "Process"].includes(event.key)) return "";
  let key = event.key === " " ? "Space" : event.key === "+" ? "Plus" : event.key === "‘" ? "'" : event.key;
  // macOS Option can produce a glyph (e.g. R -> registered sign) instead of the chord letter.
  if ((event.altKey || event.ctrlKey || event.metaKey) && !/^[a-z]$/i.test(key) && /^Key[A-Z]$/.test(event.code || "")) key = event.code.slice(3);
  return [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Meta", key].filter(Boolean).join("+");
}
function normalized(value: string): string {
  const parts = value.trim().split("+");
  const key = parts.pop() || "";
  if (!key || parts.some(p => !["Ctrl", "Alt", "Shift", "Meta"].includes(p)) || new Set(parts).size !== parts.length) throw new Error("快捷键格式应为 Alt+R、Ctrl+Shift+K 或单键。");
  return [...["Ctrl", "Alt", "Shift", "Meta"].filter(p => parts.includes(p)), key.toLowerCase()].join("+");
}
export function validateShortcuts(map: ShortcutMap): void {
  if (!map || map.stop !== "Escape") throw new Error("Esc 必须保留为退出听读快捷键。");
  const used = new Set<string>();
  for (const action of Object.keys(DEFAULT_SHORTCUTS) as ShortcutAction[]) {
    if (typeof map[action] !== "string") throw new Error("快捷键配置无效。");
    if (!map[action]) continue;
    const key = normalized(map[action]);
    if (used.has(key)) throw new Error("快捷键有重复，请为每个动作选择不同按键。");
    used.add(key);
  }
}
export function shortcutAction(event: KeyboardEvent, map: ShortcutMap): ShortcutAction | undefined {
  if (event.isComposing) return;
  const target = event.target as Element | null;
  // Reader controls (notably native select menus) can consume Escape themselves.
  // Keep exit available there; modal dialogs and menus retain their own dismissal.
  if (event.key === "Escape" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
    && !target?.closest?.('menupopup,dialog,[role="dialog"],[role="menu"]')) return "stop";
  if (event.defaultPrevented || event.repeat) return;
  if (target?.closest?.('input,textarea,select,textbox,menupopup,dialog,[role="dialog"],[role="menu"],[role="textbox"],[role="combobox"],[contenteditable]:not([contenteditable="false"])')) return;
  const chord = eventShortcut(event);
  if (!chord) return;
  return (Object.keys(map) as ShortcutAction[]).find(action => map[action] && normalized(map[action]) === normalized(chord));
}
export function navigationShortcut(event: KeyboardEvent): -1 | 0 | 1 | undefined {
  const action = shortcutAction(event, DEFAULT_SHORTCUTS);
  if (action === "previous") return -1;
  if (action === "next") return 1;
  if (action === "repeat") return 0;
}
