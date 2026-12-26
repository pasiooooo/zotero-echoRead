import { cases, fc } from "./properties";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindAddonDescription } from "../src/addon-description";
import { preferenceLabels } from "../src/preferences-language";
import zh from "../addon/_locales/zh/messages.json";
import en from "../addon/_locales/en/messages.json";

const id = "listening4reading@local";
const pref = "extensions.listening4reading.config";
const selector = 'addon-card[addon-id="' + id + '"] .addon-description';
const manager = "chrome://mozapps/content/extensions/aboutaddons.html";
const chinese = zh.description.message, english = en.description.message;

function setup(locale: string, initial = "{}") {
  let raw = initial;
  const watchers = new Set<{ observe(): void }>();
  const prefs = {
    getStringPref: vi.fn((key: string) => key === pref ? raw : "{}"),
    addObserver(key: string, listener: { observe(): void }) { expect(key).toBe(pref); watchers.add(listener); },
    removeObserver(key: string, listener: { observe(): void }) { expect(key).toBe(pref); watchers.delete(listener); }
  };
  const card = { textContent: "initial" }, detail = { textContent: "initial" };
  const nodes = vi.fn((query: string) => query === selector ? [card, detail] : []);
  const unrelated = vi.fn(() => []);
  const viewer = (documentURI: string, querySelectorAll: typeof nodes | typeof unrelated) => ({
    document: { querySelector: () => ({ contentDocument: { documentURI, querySelectorAll } }) }
  });
  const wm = { getEnumerator: () => [viewer("https://example.invalid", unrelated), viewer(manager, nodes)] };
  vi.stubGlobal("Services", { prefs, wm });
  vi.stubGlobal("Zotero", { locale, logError: vi.fn() });
  const prototype = { get description() { return "manifest"; } };
  const addon = Object.assign(Object.create(prototype), { id });
  return { addon, prototype, card, detail, nodes, unrelated, watchers,
    save(settingsLanguage: string) {
      raw = JSON.stringify({ settingsLanguage });
      for (const observer of watchers) observer.observe();
    }
  };
}

describe("EchoRead add-on description", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("1.5.2/1 1.5.2/3 — only saved language changes refresh the list and details until shutdown", () => {
    fc.assert(fc.property(fc.constantFrom("zh-CN", "zh_Hant_TW", "en-GB", "de-DE"),
      fc.array(fc.constantFrom("auto", "en-US", "zh-CN", "unknown"), { minLength: 1, maxLength: 20 }), (locale, choices) => {
        const { addon, card, detail, unrelated, prototype, watchers, save, nodes } = setup(locale);
        const stop = bindAddonDescription(addon)!;
        const auto = preferenceLabels("auto", locale).language === "zh-CN" ? chinese : english;
        expect([addon.description, card.textContent, detail.textContent]).toEqual([auto, auto, auto]);
        for (const value of choices) {
          const expected = value === "zh-CN" ? chinese : value === "en-US" ? english : auto;
          save(value);
          expect([addon.description, card.textContent, detail.textContent]).toEqual([expected, expected, expected]);
          const count = nodes.mock.calls.length;
          save(value);
          expect(nodes).toHaveBeenCalledTimes(count);
        }
        expect(prototype.description).toBe("manifest");
        stop();
        expect(watchers.size).toBe(0);
        save("zh-CN");
        expect(Object.hasOwn(addon, "description")).toBe(false);
        expect([addon.description, card.textContent, detail.textContent]).toEqual(["manifest", "manifest", "manifest"]);
        expect(unrelated).not.toHaveBeenCalled();
      }), cases());
  });
  it("restores an explicit choice on startup without reading credentials or writing preferences", () => {
    const { addon, card } = setup("zh-CN", JSON.stringify({ settingsLanguage: "en-US" }));
    const stop = bindAddonDescription(addon)!;
    expect(card.textContent).toBe(english);
    stop();
  });
  it("falls back on invalid JSON and leaves another owner's property intact at shutdown", () => {
    const { addon, card, save, watchers } = setup("zh", "{");
    const stop = bindAddonDescription(addon)!;
    expect(card.textContent).toBe(chinese);
    save("en-US"); expect(card.textContent).toBe(english);
    Object.defineProperty(addon, "description", { value: "replacement" });
    stop();
    expect(addon.description).toBe("replacement");
    expect(watchers.size).toBe(0);
  });
  it("respects host objects without a shadowable description", () => {
    const { addon, watchers } = setup("en");
    expect(bindAddonDescription({ id, description: "local" })).toBeUndefined();
    expect(bindAddonDescription(Object.freeze(addon))).toBeUndefined();
    expect(watchers.size).toBe(0);
  });
});
