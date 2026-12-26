import { fc, cases } from "./properties";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig, profileIdentity } from "../src/profiles";
import { PreferenceHistory, historySnapshot } from "../src/preferences-history";
import { createModelPicker } from "../src/model-picker";
import { mountPreferences } from "../src/preferences";
import type { ProfileConfig } from "../src/types";

const stored = vi.hoisted(() => ({ config: undefined as unknown as ProfileConfig, local: vi.fn(), save: vi.fn(), clear: vi.fn() }));
vi.mock("../src/settings", () => ({ credentialWarning: "", loadConfig: async () => structuredClone(stored.config),
  setSelectionLocalSpeech: async (enabled: boolean) => { await stored.local(enabled); stored.config.selectionLocalSpeech = enabled; },
  saveConfig: async (value: ProfileConfig, { preserveLocalSpeech = false } = {}) => {
    const latest = stored.config.selectionLocalSpeech;
    await stored.save(value); stored.config = structuredClone(value);
    if (preserveLocalSpeech) stored.config.selectionLocalSpeech = latest;
  },
  clearCredentials: async () => { stored.clear(); }, removeProfileCredentials: vi.fn() }));
vi.mock("../src/languages", () => ({ knownLanguages: () => ["en", "zh", "de"], scanLanguages: async () => {} }));
vi.mock("../src/ui", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/ui")>();
  return { ...actual, installStyle: vi.fn(),
    iconButton: (doc: Document, _name: string, label: string, title: string, action: () => void) => actual.button(doc, label, title, action),
    iconSelect: (doc: Document, _name: string, select: HTMLSelectElement) => { const wrapper = doc.createElement("span"); wrapper.append(select); return wrapper; } };
});

class ElementStub {
  children: ElementStub[] = []; parentElement?: ElementStub; attrs = new Map<string, string>(); dataset: Record<string, string> = {};
  textContent = ""; id = ""; className = ""; value = ""; checked = false; disabled = false; hidden = false; readOnly = false; title = ""; type = ""; style = {};
  listeners = new Map<string, ((event: any) => void)[]>();
  constructor(readonly tagName: string, readonly ownerDocument: DocumentStub) {}
  append(...children: ElementStub[]) { for (const child of children) { child.remove(); child.parentElement = this; this.children.push(child); } }
  replaceChildren(...children: ElementStub[]) { this.children.forEach(child => { child.parentElement = undefined; }); this.children = []; this.append(...children); }
  insertBefore(child: ElementStub, target: ElementStub) { child.remove(); child.parentElement = this; this.children.splice(this.children.indexOf(target), 0, child); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = undefined; }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  getAttribute(name: string) { return this.attrs.get(name); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  contains(element: ElementStub): boolean { return this === element || this.children.some(child => child.contains(element)); }
  addEventListener(type: string, listener: (event: any) => void) { this.listeners.set(type, [...this.listeners.get(type) || [], listener]); }
  removeEventListener(type: string, listener: (event: any) => void) { this.listeners.set(type, (this.listeners.get(type) || []).filter(value => value !== listener)); }
  emit(type: string, values: Record<string, unknown> = {}) {
    const event = { type, target: this, detail: 1, button: 0, preventDefault() {}, stopPropagation() {}, ...values };
    for (let node: ElementStub | undefined = this; node; node = node.parentElement) for (const listener of node.listeners.get(type) || []) listener(event);
  }
  click() { if (!this.disabled) this.emit("click"); }
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = undefined; this.emit("blur"); }
  select() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { left: 20, right: 420, top: 100, bottom: 132, width: 400, height: 32 }; }
  get isConnected(): boolean { return this === this.ownerDocument.body || this.parentElement?.isConnected === true; }
  closest(tag: string): ElementStub | undefined { return this.tagName === tag ? this : this.parentElement?.closest(tag); }
  all(): ElementStub[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.textContent + this.children.map(child => child.text()).join(""); }
}
class DocumentStub {
  body = new ElementStub("body", this);
  activeElement?: ElementStub;
  listeners = new Map<string, ((event: any) => void)[]>();
  addEventListener(type: string, listener: (event: any) => void) { this.listeners.set(type, [...this.listeners.get(type) || [], listener]); }
  removeEventListener(type: string, listener: (event: any) => void) { this.listeners.set(type, (this.listeners.get(type) || []).filter(value => value !== listener)); }
  createElementNS(_namespace: string, tag: string) { return new ElementStub(tag, this); }
  createElement(tag: string) { return new ElementStub(tag, this); }
  getElementById(id: string) { return this.body.all().find(element => element.id === id); }
}
class WindowStub {
  document = new DocumentStub(); innerHeight = 800; setTimeout = setTimeout; clearTimeout = clearTimeout;
  confirm = () => true; prompt: () => string | null = () => null; addEventListener() {} removeEventListener() {}
}
let dispose: (() => void) | undefined;
const settle = () => new Promise(resolve => setImmediate(resolve));
async function mount() {
  const win = new WindowStub(), host = win.document.createElement("div"); host.id = "l4r-settings-content"; win.document.body.append(host);
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url === "https://api.fish.audio/compat/v1/models") {
      expect(new Headers(init.headers).has("Authorization")).toBe(false);
      return new Response(JSON.stringify({ data: [{ id: "fish-audio/s2.1-pro-free", architecture: { modality: "text->speech" } },
        { id: "fish-audio/transcribe-1", architecture: { modality: "audio->text" } }] }));
    }
    if (url.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "chosen-model" }] }));
    return new Response('{"items":[],"total":0}');
  });
  const invalidate = vi.fn();
  dispose = await mountPreferences(win as unknown as Window, invalidate, fetcher); await settle();
  const get = (id: string) => { const element = win.document.getElementById(id); if (!element) throw new Error(`Missing ${id}`); return element; };
  return { win, get, fetcher, invalidate };
}
beforeEach(() => {
  stored.config = defaultConfig(); stored.config.consented = true;
  const speech = stored.config.speechProfiles[0]; speech.model = "current-speech"; speech.key = "speech-test"; speech.keyEndpoint = profileIdentity(speech);
  Object.assign(stored.config.translationProfiles[0], { baseUrl: "https://translator.example/v1", model: "current-translation", key: "translation-test" });
  stored.config.translationProfiles[0].keyEndpoint = profileIdentity(stored.config.translationProfiles[0]); stored.save.mockReset(); stored.local.mockReset();
});
afterEach(() => { dispose?.(); dispose = undefined; });

describe("preferences interactions", () => {
  it("opens the sharing choice on first use, with grouped options and labeled switches", async () => {
    stored.config.consented = false;
    const { get, win } = await mount();
    expect(get("l4r-tab-2").getAttribute("aria-selected")).toBe("true");
    expect(get("l4r-consent").checked).toBe(false);
    expect(get("l4r-consent").closest("details")).toBeUndefined();
    expect(get("l4r-panel-2").all().find(node => node.tagName === "input")?.id).toBe("l4r-consent");
    const all = win.document.body.all();
    expect(all.filter(el => el.tagName === "h1").map(el => el.text())).toEqual(["Zotero EchoRead"]);
    const groups = all.filter(el => el.getAttribute("role") === "group");
    expect(groups).toHaveLength(8);
    for (const el of groups) expect(get(el.getAttribute("aria-labelledby")!).tagName).toBe("h2");
    const switches = all.filter(el => el.type === "checkbox");
    expect(switches).toHaveLength(10);
    expect(switches).toContain(get("l4r-expand-dictionary-audio"));
    expect(get("l4r-expand-dictionary-audio").checked).toBe(true);
    expect(get("l4r-expand-dictionary-audio").parentElement!.hidden).toBe(true);
    expect(switches).toContain(get("l4r-dictionary-dark-mode"));
    expect(get("l4r-dictionary-dark-mode").checked).toBe(true);
    expect(get("l4r-dictionary-dark-mode").parentElement!.hidden).toBe(true);
    expect(switches).toContain(get("l4r-selection-dictionary"));
    expect(get("l4r-selection-dictionary").checked).toBe(false);
    expect(switches).toContain(get("l4r-smooth-playback"));
    expect(get("l4r-smooth-playback").checked).toBe(true);
    expect(switches).toContain(get("l4r-selection-local-speech"));
    for (const el of switches) {
      expect(el.getAttribute("role")).toBe("switch");
      expect(el.getAttribute("aria-label")).toBeTruthy();
      const help = el.getAttribute("aria-describedby");
      if (help) expect(get(help).text()).not.toBe("");
    }
    for (const kind of ["speech", "translation"]) {
      const key = get("l4r-" + kind + "-key");
      expect(key.closest("label")?.text()).toBe("API Key");
    }
    expect(get("l4r-save-state").dataset.state).toBe("saved");
  });

  it("1.5.2/2 1.5.2/4 — the title, 40px badge and synchronized translation summary survive tab and language changes", async () => {
    vi.stubGlobal("rootURI", "chrome://test/");
    try {
      const { win, get } = await mount();
      const header = win.document.body.all().find(el => el.tagName === "header")!;
      const badge = header.all().find(el => el.tagName === "img")!;
      const language = get("l4r-settings-language");
      fc.assert(fc.property(fc.constantFrom("zh-CN", "en-US", "auto"), fc.integer({ min: 0, max: 2 }), (locale, tab) => {
        get("l4r-tab-" + tab).click();
        language.value = locale; language.emit("change");
        expect(header.all().filter(el => el.tagName === "img")).toEqual([badge]);
        expect(badge).toMatchObject({ width: 40, height: 40, src: "chrome://test/content/icon.svg" });
        expect(header.all().find(el => el.tagName === "h1")?.text()).toBe("Zotero EchoRead");
        expect(header.all().find(el => el.tagName === "p")?.text()).toBe(locale === "en-US"
          ? "Listen to PDFs with synced translations." : "逐句朗读 PDF，同步显示译文。");
      }), cases(24));
    } finally { vi.unstubAllGlobals(); }
  });

  it("relabels the live pane without rebuilding drafts, changing the target language or calling a service", async () => {
    const { get, fetcher, win } = await mount(), selector = get("l4r-settings-language");
    expect(win.document.body.text()).toContain("逐句朗读 PDF，同步显示译文。");
    expect(selector.getAttribute("aria-label")).toBe("界面语言");
    expect(selector.parentElement!.text()).toContain("界面语言");
    const name = get("l4r-translation-name"), key = get("l4r-translation-key"), model = get("l4r-translation-model");
    get("l4r-tab-1").click();
    selector.value = "en-US"; selector.emit("change");
    expect(win.document.body.text()).toContain("Listen to PDFs with synced translations.");
    expect(selector.getAttribute("aria-label")).toBe("Interface language");
    expect(get("l4r-dictionary-dark-mode").getAttribute("aria-label")).toBe("Adapt dictionary to dark mode");
    expect(selector.parentElement!.text()).toContain("Interface language");
    expect(get("l4r-tab-1").text()).toBe("Translation"); expect(get("l4r-save-state").dataset.state).toBe("pending");
    selector.value = "auto"; selector.emit("change");
    expect(get("l4r-save-state").dataset.state).toBe("saved");
    name.value = "语音"; name.emit("input");
    key.value = "new-provider-test"; key.emit("input");
    const count = fetcher.mock.calls.length;
    selector.value = "en-US"; selector.emit("change");
    expect(fetcher.mock.calls.length).toBe(count);
    expect(get("l4r-tab-1").getAttribute("aria-selected")).toBe("true");
    expect(get("l4r-translation-key")).toBe(key); expect(key.value).toBe("new-provider-test");
    expect(get("l4r-translation-name").value).toBe("语音");
    expect(get("l4r-translation-target-language").value).toBe("zh");
    expect(model.getAttribute("aria-label")).toBe("Translation model");
    expect(get("l4r-translation-model")).toBe(model); expect(model.value).toBe("current-translation");
    expect(get("l4r-dictionary-check").text()).toBe("Recheck");
    expect(get("l4r-save-state").hidden).toBe(true);
    expect(get("l4r-save-state").text()).toBe("");
    expect(stored.save).not.toHaveBeenCalled();
    await settle();
    expect(stored.config.settingsLanguage).toBe("en-US");
    expect(stored.config.translationProfiles[0]).toMatchObject({ targetLanguage: "zh", name: "语音" });
    expect(get("l4r-save-state").dataset.state).toBe("saved");
    dispose?.();
    const next = await mount();
    expect(next.get("l4r-tab-0").text()).toBe("Speech");
    expect(next.get("l4r-translation-name").value).toBe("语音");
  });

  it("follows the Zotero locale and translates validation feedback while preserving the invalid draft", async () => {
    vi.stubGlobal("Zotero", { locale: "en-GB" });
    try {
      const { win, get } = await mount();
      expect(get("l4r-tab-2").text()).toBe("Reading");
      const target = get("l4r-translation-target-language");
      target.value = "test language"; target.emit("input");
      target.emit("change"); await settle();
      expect(win.document.body.text()).toContain("Enter a target language code");
      const locale = get("l4r-settings-language"); locale.value = "zh-CN"; locale.emit("change");
      expect(win.document.body.text()).toContain("目标语言应为");
      expect(target.value).toBe("test language"); expect(stored.save).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it("keeps roving tab focus and lets Tab and Shift+Tab leave shortcut fields", async () => {
    const { win, get } = await mount();
    get("l4r-tab-0").emit("keydown", { key: "ArrowLeft" });
    expect(win.document.activeElement).toBe(get("l4r-tab-2"));
    const preventDefault = vi.fn();
    for (const action of ["toggle", "previous", "repeat", "next", "stop"]) {
      const input = get("l4r-key-" + action), original = input.value;
      for (const shiftKey of [true, false]) input.emit("keydown", { key: "Tab", shiftKey, preventDefault });
      expect(input.value).toBe(original);
    }
    expect(preventDefault).not.toHaveBeenCalled();
    expect(get("l4r-save-state").dataset.state).toBe("saved");
  });

  it("saves the selection voice immediately, including when the preferences pane closes", async () => {
    const { get, invalidate } = await mount(), local = get("l4r-selection-local-speech");
    expect(local.checked).toBe(true); expect(get("l4r-save-state").dataset.state).toBe("saved");
    local.checked = false; local.emit("change"); expect(local.disabled).toBe(true);
    dispose?.(); await settle();
    expect(stored.local).toHaveBeenCalledWith(false);
    expect(stored.config.selectionLocalSpeech).toBe(false);
    expect(stored.config.selectionSpeechEnabled).toBe(true);
    expect(invalidate).toHaveBeenCalledWith("selectionSpeech");
    expect(stored.save).not.toHaveBeenCalled();
    const next = await mount();
    expect(next.get("l4r-selection-local-speech").checked).toBe(false);
    expect(next.get("l4r-save-state").dataset.state).toBe("saved");
  });

  it("keeps other drafts pending and retains the voice when saving those later", async () => {
    const { get } = await mount(), local = get("l4r-selection-local-speech");
    const excluded = get("l4r-selection-speech-excluded-languages");
    excluded.value = "ja"; excluded.emit("input");
    local.checked = false; local.emit("change"); await settle();
    expect(stored.save).not.toHaveBeenCalled();
    expect(stored.config.selectionSpeechExcludedLanguages).toEqual(["zh"]);
    expect(stored.config.selectionLocalSpeech).toBe(false);
    expect(get("l4r-save-state").dataset.state).toBe("pending");
    excluded.emit("change"); await settle();
    expect(stored.config.selectionSpeechExcludedLanguages).toEqual(["ja"]);
    expect(stored.config.selectionLocalSpeech).toBe(false);
    expect(get("l4r-save-state").dataset.state).toBe("saved");
  });

  it("refreshes the local voice switch if another window changed it before this draft was saved", async () => {
    const { get } = await mount(), local = get("l4r-selection-local-speech");
    expect(local.checked).toBe(true);
    const name = get("l4r-speech-name"), original = name.value;
    name.value = "earlier edit"; name.emit("change"); await settle();
    stored.config.selectionLocalSpeech = false;
    const excluded = get("l4r-selection-speech-excluded-languages");
    excluded.value = "ja"; excluded.emit("change");
    await settle();
    expect(stored.config.selectionSpeechExcludedLanguages).toEqual(["ja"]);
    expect(stored.config.selectionLocalSpeech).toBe(false);
    expect(local.checked).toBe(false);
    expect(get("l4r-save-state").dataset.state).toBe("saved");
    get("l4r-dictionary-folder").emit("keydown", { key: "z", ctrlKey: true }); await settle();
    expect(stored.config.selectionLocalSpeech).toBe(false);
    expect(stored.config.selectionSpeechExcludedLanguages).toEqual(["zh"]);
    get("l4r-dictionary-folder").emit("keydown", { key: "z", ctrlKey: true }); await settle();
    expect(stored.config.speechProfiles[0].name).toBe(original);
    expect(stored.config.selectionLocalSpeech).toBe(false);
    get("l4r-dictionary-folder").emit("keydown", { key: "y", ctrlKey: true }); await settle(); get("l4r-dictionary-folder").emit("keydown", { key: "y", ctrlKey: true }); await settle();
    expect(stored.config.selectionLocalSpeech).toBe(false);
    expect(stored.config.selectionSpeechExcludedLanguages).toEqual(["ja"]);
  });

  it("restores the previous switch if preference storage fails", async () => {
    const { get, invalidate } = await mount(), local = get("l4r-selection-local-speech");
    stored.local.mockRejectedValueOnce(new Error("storage failed"));
    local.checked = false; local.emit("change"); await settle();
    expect(local.checked).toBe(true); expect(local.disabled).toBe(false);
    expect(invalidate).not.toHaveBeenCalled();
    expect(get("l4r-save-state").dataset.state).toBe("saved");
  });

  it("persists the default-on selection pronunciation switch independently from translation", async () => {
    const { get } = await mount(), speech = get("l4r-selection-speech-enabled");
    expect(speech.checked).toBe(true);
    speech.checked = false; speech.emit("change"); expect(get("l4r-save-state").dataset.state).toBe("pending");
    await settle();
    expect(stored.config.selectionSpeechEnabled).toBe(false); expect(stored.config.selectionTranslationEnabled).toBe(true);
  });
  it("saves the languages excluded from selection pronunciation and allows clearing them", async () => {
    const { get } = await mount(), excluded = get("l4r-selection-speech-excluded-languages");
    expect(excluded.value).toBe("zh"); expect(get("l4r-save-state").dataset.state).toBe("saved");
    excluded.value = "Chinese， ja-JP"; excluded.emit("input"); expect(get("l4r-save-state").dataset.state).toBe("pending");
    excluded.emit("change"); await settle();
    expect(stored.config.selectionSpeechExcludedLanguages).toEqual(["ja", "zh"]);
    excluded.value = ""; excluded.emit("input"); excluded.emit("change"); await settle();
    expect(stored.config.selectionSpeechExcludedLanguages).toEqual([]);
  });
  it.each([
    ["speech", "s2.1-pro-free"], ["translation", "chosen-model"]
  ] as const)("commits a %s model on pointer press before blur and automatically persists it", async (kind, value) => {
    const { get } = await mount(), input = get(`l4r-${kind}-model`), list = get(`l4r-${kind}-model-catalog`);
    input.click(); expect(list.hidden).toBe(false);
    const option = list.children.find(child => child.dataset.value === value)!;
    option.emit("pointerdown", { pointerType: "mouse" });
    expect(input.value).toBe(value); expect(get("l4r-save-state").dataset.state).toBe("pending");
    expect(option.getAttribute("aria-selected")).toBe("true");
    input.emit("blur", { relatedTarget: null }); option.emit("mousedown"); option.click();
    expect(input.value).toBe(value); expect(list.hidden).toBe(true); expect(get("l4r-save-state").dataset.state).toBe("pending");
    await settle();
    const profiles = kind === "speech" ? stored.config.speechProfiles : stored.config.translationProfiles;
    expect(profiles[0].model).toBe(value); expect(get(`l4r-${kind}-model`).value).toBe(value);
    expect(get("l4r-save-state").dataset.state).toBe("saved");
  });

  it("cancels a double-click model edit and commits an F2 edit without requiring a list choice", async () => {
    const { get } = await mount(), input = get("l4r-translation-model"), list = get("l4r-translation-model-catalog");
    input.click(); input.emit("dblclick", { detail: 2 });
    expect(input.readOnly).toBe(false); expect(list.hidden).toBe(true);
    input.value = "cancelled-model"; input.emit("input"); expect(get("l4r-save-state").dataset.state).toBe("pending");
    input.emit("keydown", { key: "Escape" });
    expect(input.value).toBe("current-translation"); expect(input.readOnly).toBe(true); expect(get("l4r-save-state").dataset.state).toBe("saved");
    input.emit("keydown", { key: "F2" }); input.value = "manual-model"; input.emit("input"); input.emit("keydown", { key: "Enter" });
    expect(input.readOnly).toBe(true); expect(get("l4r-save-state").dataset.state).toBe("pending");
    await settle(); expect(stored.config.translationProfiles[0].model).toBe("manual-model");
  });

  it("ignores a late option press from a disposed picker after changing profiles", async () => {
    const copy = { ...stored.config.translationProfiles[0], id: "other-translation", name: "Other", model: "other-model" };
    copy.keyEndpoint = profileIdentity(copy); stored.config.translationProfiles.push(copy);
    const { get } = await mount(), previous = get("l4r-translation-model-catalog").children.find(option => option.dataset.value === "chosen-model")!;
    const profiles = get("l4r-translation-profile"); profiles.value = copy.id; profiles.emit("change"); await settle();
    previous.emit("pointerdown", { pointerType: "mouse" }); previous.click();
    expect(get("l4r-translation-model").value).toBe("other-model");
    await settle();
    expect(stored.config.activeTranslationProfileId).toBe(copy.id);
    expect(stored.config.translationProfiles.find(profile => profile.id === copy.id)?.model).toBe("other-model");
    expect(stored.config.translationProfiles[0].model).toBe("current-translation");
  });

  it("treats blank language fields as zh and persists the per-profile phrase mode", async () => {
    const { get } = await mount(), target = get("l4r-translation-target-language"), excluded = get("l4r-translation-excluded-languages");
    target.value = "  "; target.emit("input"); excluded.value = "  "; excluded.emit("input");
    expect(get("l4r-save-state").dataset.state).toBe("saved");
    const mode = get("l4r-translation-gloss-mode"); expect(mode.value).toBe("word");
    mode.value = "phrase"; mode.emit("change"); expect(get("l4r-save-state").dataset.state).toBe("pending");
    await settle();
    expect(stored.config.translationProfiles[0]).toMatchObject({ targetLanguage: "zh", excludedLanguages: ["zh"], glossMode: "phrase" });
    expect(get("l4r-translation-gloss-mode").value).toBe("phrase"); expect(get("l4r-save-state").dataset.state).toBe("saved");
  });

  it("exposes translation languages, tracks edits and saves normalized values per profile", async () => {
    const { get } = await mount(), target = get("l4r-translation-target-language"), excluded = get("l4r-translation-excluded-languages");
    expect(target.value).toBe("zh"); expect(excluded.value).toBe("zh");
    expect(target.closest("details")).toBeUndefined(); expect(excluded.closest("details")).toBeUndefined();
    target.value = "ja"; target.emit("input"); expect(get("l4r-save-state").dataset.state).toBe("pending");
    target.value = "zh"; target.emit("input"); expect(get("l4r-save-state").dataset.state).toBe("saved");
    excluded.value = "zh-CN，Chinese; en-US"; excluded.emit("input");
    target.value = "zh_hant"; target.emit("input"); target.emit("change"); await settle();
    expect(stored.config.translationProfiles[0]).toMatchObject({ targetLanguage: "zh-Hant", excludedLanguages: ["en", "zh"] });
    expect(get("l4r-save-state").dataset.state).toBe("saved"); expect(get("l4r-translation-target-language").value).toBe("zh-Hant");
    expect(get("l4r-translation-excluded-languages").value).toBe("en, zh");
  });
  it("keeps invalid language drafts editable and rejects them only when saved", async () => {
    const { get, win } = await mount(), target = get("l4r-translation-target-language"), excluded = get("l4r-translation-excluded-languages");
    target.value = "bad target language"; target.emit("input");
    expect(get("l4r-save-state").dataset.state).toBe("pending"); expect(win.document.body.text()).not.toContain("目标语言应为");
    target.emit("change"); await settle(); expect(stored.save).not.toHaveBeenCalled(); expect(win.document.body.text()).toContain("目标语言");
    target.value = "zh"; target.emit("input"); excluded.value = "unknown language"; excluded.emit("input");
    excluded.emit("change"); await settle(); expect(stored.save).not.toHaveBeenCalled(); expect(win.document.body.text()).toContain("排除");
    excluded.value = ""; excluded.emit("input"); expect(get("l4r-save-state").dataset.state).toBe("saved");
  });
  it("places names beside the profile settings and starts clean with no manual Save button", async () => {
    const { get, win } = await mount();
    expect(get("l4r-save-state").dataset.state).toBe("saved");
    expect(get("l4r-speech-name").closest("details")).toBeUndefined();
    expect(get("l4r-translation-name").closest("details")).toBeUndefined();
    expect(win.document.body.text()).not.toContain("修改后保存生效");
    expect(win.document.body.text()).not.toContain("密钥仅存本机");
    get("l4r-tab-1").click(); expect(get("l4r-save-state").dataset.state).toBe("saved");
  });

  it("compares effective configuration values independently of stored object key order and derived metadata", async () => {
    const { buffering, shortcuts } = stored.config;
    stored.config.buffering = { bytes: buffering.bytes, seconds: buffering.seconds, translationConcurrency: buffering.translationConcurrency, audioConcurrency: buffering.audioConcurrency };
    stored.config.shortcuts = { stop: shortcuts.stop, next: shortcuts.next, previous: shortcuts.previous, toggle: shortcuts.toggle, repeat: shortcuts.repeat };
    stored.config.speechProfiles[0].name = "  My speech  "; stored.config.speechProfiles[0].defaultLanguage = "English";
    const { get } = await mount(); expect(get("l4r-save-state").dataset.state).toBe("saved");
  });

  it("tracks actual edits and reverts, accepts incomplete drafts, and reports a clean state only after success", async () => {
    const { get } = await mount(), model = get("l4r-translation-model");
    model.value = "changed"; model.emit("input"); expect(get("l4r-save-state").dataset.state).toBe("pending");
    model.value = "current-translation"; model.emit("input"); expect(get("l4r-save-state").dataset.state).toBe("saved");
    const base = get("l4r-translation-url"); base.value = "https://"; base.emit("input"); expect(get("l4r-save-state").dataset.state).toBe("pending");
    base.value = "https://translator.example/v1"; base.emit("input"); expect(get("l4r-save-state").dataset.state).toBe("saved");
    model.value = "saved-model"; model.emit("input"); model.emit("change"); await settle();
    expect(stored.save).toHaveBeenCalledTimes(1); expect(get("l4r-save-state").dataset.state).toBe("saved");
  });

  it("uses automatically fetched model lists for Fish and translation, preserving manual models until a choice is made", async () => {
    const { get, fetcher } = await mount();
    const speechRefresh = get("l4r-panel-0").all().find(element => element.dataset.action === "refresh-speech-models")!;
    expect(speechRefresh).toBeDefined(); speechRefresh.click(); await settle();
    const speechCatalog = get("l4r-speech-model-catalog");
    expect(speechCatalog.getAttribute("role")).toBe("listbox"); expect(speechCatalog.children.map(option => option.value)).toContain("s2.1-pro-free");
    expect(speechCatalog.children.map(option => option.value)).not.toContain("transcribe-1");
    expect(get("l4r-speech-model").value).toBe("current-speech"); expect(get("l4r-save-state").dataset.state).toBe("saved");
    get("l4r-speech-model").click(); expect(speechCatalog.hidden).toBe(false);
    speechCatalog.children.find(option => option.dataset.value === "s2.1-pro-free")!.click();
    expect(get("l4r-speech-model").value).toBe("s2.1-pro-free"); expect(get("l4r-save-state").dataset.state).toBe("pending");
    get("l4r-speech-model").value = "current-speech"; get("l4r-speech-model").emit("input");
    const refresh = get("l4r-panel-1").all().find(element => element.dataset.action === "refresh-translation-models")!;
    refresh.click(); await settle(); expect(get("l4r-save-state").dataset.state).toBe("saved");
    const catalog = get("l4r-translation-model-catalog"); expect(catalog.getAttribute("role")).toBe("listbox");
    get("l4r-translation-model").click(); expect(catalog.hidden).toBe(false);
    catalog.children.find(option => option.dataset.value === "chosen-model")!.click();
    expect(get("l4r-translation-model").value).toBe("chosen-model"); expect(get("l4r-save-state").dataset.state).toBe("pending");
    expect(fetcher.mock.calls.some(([url]) => url === "https://translator.example/v1/models")).toBe(true);
  });

  it("keeps profile rename labels synchronized and treats active profile selection as a reversible config change", async () => {
    const copy = structuredClone(stored.config.speechProfiles[0]); copy.id = "second"; copy.name = "Second"; copy.key = ""; delete copy.keyEndpoint; stored.config.speechProfiles.push(copy);
    const { get } = await mount();
    const name = get("l4r-speech-name"), picker = get("l4r-speech-profile"), initial = name.value;
    name.value = "Renamed"; name.emit("input");
    expect(picker.children.find(option => option.value === picker.value)?.textContent).toBe("Renamed"); expect(get("l4r-save-state").dataset.state).toBe("pending");
    name.value = initial; name.emit("input"); expect(get("l4r-save-state").dataset.state).toBe("saved");
    picker.value = "second"; picker.emit("change"); await settle(); expect(stored.config.activeSpeechProfileId).toBe("second");
    picker.value = "legacy-fish"; picker.emit("change"); await settle(); expect(get("l4r-save-state").dataset.state).toBe("saved");
  });

  it("keeps incomplete and failed saves editable without validating every input event", async () => {
    const { get, win } = await mount(), language = get("l4r-speech-default-language");
    language.value = "unfinished language"; language.emit("input"); await settle();
    expect(get("l4r-save-state").dataset.state).toBe("pending"); expect(stored.save).not.toHaveBeenCalled();
    expect(win.document.body.text()).not.toContain("默认语言应为");
    language.emit("change"); await settle(); expect(stored.save).not.toHaveBeenCalled();
    expect(get("l4r-save-state").dataset.state).toBe("error"); expect(win.document.body.text()).toContain("默认语言应为");
    language.value = "en"; language.emit("input"); expect(get("l4r-save-state").dataset.state).toBe("saved");
    const model = get("l4r-translation-model"); model.value = "new-model"; model.emit("input");
    stored.save.mockImplementationOnce(() => { throw new Error("Simulated write failure"); });
    model.emit("change"); await settle(); expect(get("l4r-save-state").dataset.state).toBe("error");
    expect(win.document.body.text()).toContain("Simulated write failure");
    model.emit("change"); await settle(); expect(get("l4r-save-state").dataset.state).toBe("saved");
  });

  it("discards a model response when the user has changed its endpoint during discovery", async () => {
    const { get, fetcher } = await mount();
    let finish!: (response: Response) => void;
    fetcher.mockImplementationOnce(async () => new Promise<Response>(resolve => { finish = resolve; }));
    const refresh = get("l4r-panel-1").all().find(element => element.dataset.action === "refresh-translation-models")!;
    refresh.click(); await settle();
    const base = get("l4r-translation-url"); base.value = "https://another.example/v1"; base.emit("input");
    finish(new Response('{"data":[{"id":"stale-model"}]}')); await settle();
    expect(get("l4r-translation-model-catalog").children.map(option => option.value)).not.toContain("stale-model");
    expect(get("l4r-translation-model").value).toBe("current-translation"); expect(get("l4r-save-state").dataset.state).toBe("pending");
  });

  it("binds a newly entered draft credential to its endpoint even after switching profiles", async () => {
    const copy = { ...stored.config.translationProfiles[0], id: "other-translation", name: "Other" };
    stored.config.translationProfiles.push(copy);
    const { get, fetcher, win } = await mount();
    const refresh = () => get("l4r-panel-1").all().find(element => element.dataset.action === "refresh-translation-models")!;
    const key = get("l4r-translation-key");
    get("l4r-translation-url").value = "https://new-provider.example/v1"; key.value = "new-provider-test"; key.emit("change");
    refresh().click(); await settle();
    expect(fetcher.mock.calls.some(([url]) => url === "https://new-provider.example/v1/models")).toBe(true);
    const picker = get("l4r-translation-profile"); picker.value = copy.id; picker.emit("change"); await settle();
    picker.value = "legacy-translation"; picker.emit("change"); await settle();
    get("l4r-translation-url").value = "https://unrelated.example/v1"; get("l4r-translation-url").emit("input");
    const requestsBefore = fetcher.mock.calls.length; refresh().click(); await settle();
    expect(fetcher.mock.calls.length).toBe(requestsBefore); expect(win.document.body.text()).toContain("密钥");
  });

  it.each(["fetch", "save"] as const)("requires explicit key confirmation at a changed endpoint before %s, including while the input remains populated", async action => {
    const { get, fetcher, win } = await mount();
    const key = get("l4r-translation-key");
    const base = get("l4r-translation-url"), refresh = get("l4r-panel-1").all().find(element => element.dataset.action === "refresh-translation-models")!;
    base.value = "https://provider-a.example/v1"; base.emit("input");
    key.value = "provider-a-only-test"; key.emit("input"); refresh.click(); await settle();
    expect(fetcher.mock.calls.some(([url]) => url === "https://provider-a.example/v1/models")).toBe(true);
    base.value = "https://provider-b.example/v1"; base.emit("input");
    if (action === "fetch") refresh.click(); else base.emit("change"); await settle();
    expect(fetcher.mock.calls.some(([url]) => url === "https://provider-b.example/v1/models")).toBe(false);
    expect(stored.save).not.toHaveBeenCalled(); expect(win.document.body.text()).toContain("密钥");
    key.emit("change");
    if (action === "fetch") refresh.click(); else base.emit("change"); await settle();
    if (action === "fetch") expect(fetcher.mock.calls.some(([url]) => url === "https://provider-b.example/v1/models")).toBe(true);
    else expect(stored.save).toHaveBeenCalledTimes(1);
  });

  it("marks a manual voice prompt pending and returns to clean when the choice is cleared", async () => {
    const { get, win } = await mount();
    const manual = () => get("l4r-panel-0").all().find(element => element.tagName === "button" && element.title === "手动填写 en 音色 ID")!;
    expect(get("l4r-save-state").dataset.state).toBe("saved");
    win.prompt = () => "manual-voice-test"; manual().click();
    expect(get("l4r-save-state").dataset.state).toBe("pending");
    win.prompt = () => ""; manual().click(); expect(get("l4r-save-state").dataset.state).toBe("saved");
  });

  it("applies the same event-bound credential rule to speech model discovery", async () => {
    const speech = stored.config.speechProfiles[0]; speech.protocol = "openai-speech"; speech.baseUrl = "https://speech-a.example/v1"; speech.keyEndpoint = profileIdentity(speech);
    const { get, fetcher } = await mount();
    const key = get("l4r-speech-key");
    const refresh = get("l4r-panel-0").all().find(element => element.dataset.action === "refresh-speech-models")!;
    key.value = "speech-a-only-test"; key.emit("change"); refresh.click(); await settle();
    expect(fetcher.mock.calls.some(([url]) => url === "https://speech-a.example/v1/models")).toBe(true);
    get("l4r-speech-url").value = "https://speech-b.example/v1"; get("l4r-speech-url").emit("input");
    refresh.click(); await settle(); expect(fetcher.mock.calls.some(([url]) => url === "https://speech-b.example/v1/models")).toBe(false);
    expect(key.value).toBe("");
    key.value = "speech-b-only-test"; key.emit("input"); refresh.click(); await settle();
    expect(fetcher.mock.calls.some(([url]) => url === "https://speech-b.example/v1/models")).toBe(true);
  });

  it("does not authorize a later URL with an earlier asynchronous key input event", async () => {
    const { get, fetcher } = await mount();
    const key = get("l4r-translation-key");
    const refresh = get("l4r-panel-1").all().find(element => element.dataset.action === "refresh-translation-models")!;
    key.value = "earlier-endpoint-only"; key.emit("input"); await settle();
    get("l4r-translation-url").value = "https://later-endpoint.example/v1"; get("l4r-translation-url").emit("input");
    refresh.click(); await settle(); expect(fetcher.mock.calls.some(([url]) => url === "https://later-endpoint.example/v1/models")).toBe(false);
    await settle(); key.emit("change"); refresh.click(); await settle();
    expect(fetcher.mock.calls.some(([url]) => url === "https://later-endpoint.example/v1/models")).toBe(true);
  });
});

it("case-model-commit / case-model-highlight — pressed option survives blur, synthetic clicks and reopening with one highlight", () => {
  fc.assert(fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 1000 }), { minLength: 2, maxLength: 12 }),
    fc.array(fc.nat(), { minLength: 1, maxLength: 10 }), fc.constantFrom("pointerdown", "mousedown"), (ids, choices, press) => {
      const models = ids.map(i => "model-" + i), win = new WindowStub(), commit = vi.fn();
      const picker = createModelPicker(win as unknown as Window, models[0], "speech", "catalog", commit);
      const input = picker.input as unknown as ElementStub, list = picker.catalog as unknown as ElementStub;
      picker.setModels([...models, ...models]);
      let last = 0, commits = 0;
      for (const at of choices) {
        const i = at % models.length;
        input.click(); list.children[(i + 1) % models.length].emit("pointermove");
        list.children[i].emit(press, { pointerType: "mouse" });
        expect(input.value).toBe(models[i]);
        input.emit("blur", { relatedTarget: win.document.body }); list.children[i].click();
        if (i !== last) commits++;
        last = i;
        expect(commit).toHaveBeenCalledTimes(commits);
        input.click();
        expect(list.children.filter(c => c.dataset.active === "true").map(c => c.value)).toEqual([models[i]]);
        expect(list.children.filter(c => c.getAttribute("aria-selected") === "true").map(c => c.value)).toEqual([models[i]]);
      }
      picker.dispose();
    }), cases(30));
});

it("0.3.0/4 — manual voice changes are reversible and only key edits authorize a new endpoint", async () => {
  const initial = structuredClone(stored.config);
  await fc.assert(fc.asyncProperty(fc.constantFrom("speech", "translation"), fc.nat(999), fc.boolean(), async (kind, id, confirmed) => {
    stored.config = structuredClone(initial);
    const speech = stored.config.speechProfiles[0];
    speech.protocol = "openai-speech"; speech.baseUrl = "https://speech.example/v1"; speech.keyEndpoint = profileIdentity(speech);
    const { win, get, fetcher } = await mount();
    try {
      const manual = () => get("l4r-panel-0").all().find(e => e.title === "手动填写 en 音色 ID")!;
      win.prompt = () => "v" + id; manual().click();
      expect(get("l4r-save-state").dataset.state).toBe("pending");
      win.prompt = () => ""; manual().click();
      expect(get("l4r-save-state").dataset.state).toBe("saved");
      const panel = get(kind === "speech" ? "l4r-panel-0" : "l4r-panel-1");
      const key = get("l4r-" + kind + "-key");
      key.value = "key-" + id; key.emit("input");
      const base = get("l4r-" + kind + "-url");
      base.value = "https://new" + id + ".example/v1"; base.emit("input");
      if (confirmed) key.emit("change");
      panel.all().find(e => e.dataset.action === "refresh-" + kind + "-models")!.click();
      await settle();
      expect(fetcher.mock.calls.some(([url]) => url === base.value + "/models")).toBe(confirmed);
    } finally { dispose?.(); dispose = undefined; await settle(); }
  }), cases(18));
});

describe("autosave history", () => {
  const edit = (input: ElementStub, value: string, type = "change") => { input.value = value; input.emit(type); };
  const key = (el: ElementStub, options: Record<string, unknown> = {}) => {
    const preventDefault = vi.fn();
    el.emit("keydown", { ctrlKey: true, key: "z", preventDefault, ...options });
    return preventDefault;
  };
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("applies a phrase preference, restores it on redo, and drops the redo branch after a new edit", async () => {
    const { get, fetcher, win } = await mount();
    expect(win.document.getElementById("l4r-save")).toBeUndefined();
    expect(win.document.getElementById("l4r-undo")).toBeUndefined();
    expect(win.document.getElementById("l4r-redo")).toBeUndefined();
    expect(get("l4r-preferred-phrases").parentElement?.hidden).toBe(true);
    fetcher.mockClear();
    const mode = () => get("l4r-translation-gloss-mode");
    edit(mode(), "phrase"); await settle();
    expect(stored.config.translationProfiles[0].glossMode).toBe("phrase");
    expect(get("l4r-preferred-phrases").parentElement?.hidden).toBe(false);
    edit(get("l4r-preferred-phrases"), "Slip deficit，fault gouge"); await settle();
    expect(stored.config.translationProfiles[0].preferredPhrases).toEqual(["slip deficit", "fault gouge"]);
    expect(key(mode())).toHaveBeenCalledOnce(); await settle();
    expect(get("l4r-preferred-phrases").value).toBe("");
    key(mode(), { ctrlKey: false, metaKey: true, shiftKey: true }); await settle();
    expect(get("l4r-preferred-phrases").value).toBe("slip deficit, fault gouge");
    key(mode()); await settle(); expect(get("l4r-preferred-phrases").value).toBe("");
    const smooth = get("l4r-smooth-playback"); smooth.checked = false; smooth.emit("change"); await settle();
    expect(stored.config.smoothPlayback).toBe(false);
    key(mode(), { key: "y" }); await settle(); expect(get("l4r-preferred-phrases").value).toBe("");
    key(mode()); await settle(); expect(get("l4r-smooth-playback").checked).toBe(true);
    key(mode(), { key: "y" }); await settle(); expect(stored.config.smoothPlayback).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("updates just the waiting policy without stopping playback or discarding the audio cache", async () => {
    const { get, invalidate } = await mount();
    const smooth = get("l4r-smooth-playback");
    smooth.checked = false; smooth.emit("change"); await settle();
    expect(invalidate).toHaveBeenCalledExactlyOnceWith("controls");
    get("l4r-dictionary-folder").emit("keydown", { key: "z", ctrlKey: true }); await settle();
    expect(invalidate.mock.calls).toEqual([["controls"], ["controls"]]);
  });
  it("coalesces a typing burst and keeps input undo native while dirty", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { get, invalidate } = await mount(), name = get("l4r-speech-name"), original = name.value;
    name.focus();
    for (const value of ["X", "XY", "XYZ"]) { edit(name, value, "input"); await vi.advanceTimersByTimeAsync(100); }
    expect(key(name)).not.toHaveBeenCalled(); expect(stored.save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(320); await settle();
    expect(stored.save).toHaveBeenCalledOnce(); expect(stored.config.speechProfiles[0].name).toBe("XYZ");
    expect(get("l4r-speech-name")).toBe(name);
    expect(key(name)).toHaveBeenCalledOnce(); await settle();
    expect(get("l4r-speech-name").value).toBe(original); expect(invalidate).not.toHaveBeenCalled();
  });

  it("flushes a pending ordinary draft exactly once on close", async () => {
    const { get } = await mount();
    edit(get("l4r-translation-name"), "Last label", "input");
    dispose?.(); dispose?.(); await settle();
    expect(stored.save).toHaveBeenCalledOnce();
    expect(stored.config.translationProfiles[0].name).toBe("Last label");
  });

  it("does not let an older save replace typing that occurred during the write", async () => {
    const { get } = await mount(), name = get("l4r-speech-name");
    let release!: () => void;
    stored.save.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    edit(name, "first"); await settle();
    edit(name, "second"); await settle(); expect(stored.save).toHaveBeenCalledOnce();
    release(); await settle();
    expect(stored.save).toHaveBeenCalledTimes(2);
    expect(name.value).toBe("second"); expect(stored.config.speechProfiles[0].name).toBe("second");
    key(get("l4r-translation-gloss-mode")); await settle(); expect(get("l4r-speech-name").value).toBe("first");
  });

  it("queues repeated undo keys during a slow save without losing steps", async () => {
    const { get } = await mount(), name = get("l4r-speech-name"), original = name.value;
    edit(name, "first"); await settle();
    let release!: () => void;
    stored.save.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    edit(name, "second"); await settle();
    const picker = get("l4r-translation-gloss-mode");
    key(picker); key(picker); release(); await settle();
    expect(stored.config.speechProfiles[0].name).toBe(original);
    key(picker); await settle(); expect(stored.config.speechProfiles[0].name).toBe(original);
    get("l4r-dictionary-folder").emit("keydown", { key: "y", ctrlKey: true }); await settle(); expect(get("l4r-speech-name").value).toBe("first");
    get("l4r-dictionary-folder").emit("keydown", { key: "y", ctrlKey: true }); await settle(); expect(get("l4r-speech-name").value).toBe("second");
  });

  it("lets the user discard an invalid draft, then retry a failed undo without losing the snapshot", async () => {
    const { get } = await mount(), control = () => get("l4r-translation-gloss-mode");
    edit(control(), "phrase"); await settle();
    edit(get("l4r-preferred-phrases"), "unfinished"); await settle();
    expect(get("l4r-save-state").dataset.state).toBe("error");
    expect(stored.save).toHaveBeenCalledOnce();
    key(control()); await settle(); expect(get("l4r-preferred-phrases").value).toBe("");
    expect(control().value).toBe("phrase");
    stored.save.mockRejectedValueOnce(new Error("Simulated write failure"));
    key(control()); await settle();
    expect(control().value).toBe("phrase"); expect(get("l4r-save-state").dataset.state).toBe("saved");
    key(control()); await settle();
    expect(control().value).toBe("word"); expect(get("l4r-save-state").dataset.state).toBe("saved");
  });

  it("never sends a partially typed key to discovery or stores it on a debounce timer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { get, fetcher } = await mount(); fetcher.mockClear();
    const input = get("l4r-translation-" + "key");
    edit(input, "unfinished-secret", "input"); await vi.advanceTimersByTimeAsync(3000);
    expect(fetcher).not.toHaveBeenCalled(); expect(stored.save).not.toHaveBeenCalled();
    expect(key(input)).not.toHaveBeenCalled();
    edit(input, "", "input"); await settle();
  });

  it("does not save a partial key or cancelled model when the settings window closes mid-edit", async () => {
    const { get } = await mount();
    const input = get("l4r-translation-" + "key");
    edit(input, "unfinished", "input"); input.emit("compositionend");
    dispose?.(); await settle();
    expect(stored.save).not.toHaveBeenCalled();
    const second = await mount(), model = second.get("l4r-translation-model");
    model.emit("dblclick"); edit(model, "incomplete", "input");
    dispose?.(); await settle();
    expect(stored.save).not.toHaveBeenCalled();
  });

  it("keeps history bounded, strips every credential, and does not restore erased secrets", () => {
    const history = new PreferenceHistory(), config = structuredClone(stored.config);
    config.fish.key = "old-legacy-a"; config.translation.key = "old-legacy-b";
    expect(JSON.stringify(historySnapshot(config))).not.toMatch(/old-legacy|speech-test|translation-test|keyEndpoint/);
    for (let i = 0; i < 40; i++) { config.speechProfiles[0].name = String(i); history.record(config); }
    config.speechProfiles[0].key = ""; config.translationProfiles[0].key = "";
    for (let i = 39; i >= 10; i--) {
      const snapshot = history.target("undo", config)!;
      expect(snapshot.speechProfiles[0]).toMatchObject({ name: String(i), key: "" });
      expect(snapshot.translationProfiles[0].key).toBe("");
      history.record(config, "undo");
    }
    expect(history.can("undo")).toBe(false); history.clear(); expect(history.can("redo")).toBe(false);
  });

  it.each([true, false])("collapses all dictionary settings with entries off, local voice %s", async local => {
    const source = { kind: "folder", audio: "/local/voices", accent: "uk" } as const;
    stored.config.selectionLocalSpeech = local;
    stored.config.pronunciationDictionary = source;
    stored.config.dictionaryDarkMode = stored.config.expandDictionaryAudio = false;
    const readFolder = vi.fn(async () => [] as string[]);
    vi.stubGlobal("IOUtils", { stat: async () => ({ type: "directory" }), getChildren: readFolder });
    vi.stubGlobal("PathUtils", { join: (...parts: string[]) => parts.join("/") });
    const { get } = await mount(), panel = get("l4r-selection-dictionary");
    const box = get("l4r-dictionary-name").parentElement!, dark = get("l4r-dictionary-dark-mode");
    const accent = get("l4r-dictionary-accent"), expand = get("l4r-expand-dictionary-audio");
    const visible = (open: boolean) => {
      expect(box.hidden).toBe(!open);
      expect(dark.parentElement!.hidden).toBe(!open);
      expect(box.contains(get("l4r-dictionary-folder"))).toBe(true);
      expect(box.contains(get("l4r-dictionary-status"))).toBe(true);
      expect(box.contains(get("l4r-selection-speech-excluded-languages"))).toBe(false);
      expect(accent.parentElement!.hidden).toBe(!open || !local);
      expect(expand.parentElement!.hidden).toBe(!open || !local);
    };
    visible(false); expect(readFolder).not.toHaveBeenCalled();
    panel.checked = true; panel.emit("change"); visible(true); await settle();
    expect(readFolder).toHaveBeenCalledOnce();
    panel.checked = false; panel.emit("change"); visible(false); await settle();
    expect(stored.config.selectionDictionaryEnabled).toBe(false);
    expect(stored.config.pronunciationDictionary).toEqual(source);
    expect(stored.config.selectionLocalSpeech).toBe(local);
    key(panel); await settle(); visible(true);
    expect(accent.value).toBe("uk"); expect(expand.checked).toBe(false); expect(dark.checked).toBe(false);
    key(panel, { key: "y" }); await settle(); visible(false);
    expect(stored.config.pronunciationDictionary).toEqual(source);
    expect(stored.local).not.toHaveBeenCalled();
  });

  it("keeps the dictionary collapsed if a folder check finishes after the switch is turned off", async () => {
    stored.config.pronunciationDictionary = { kind: "folder", audio: "/local/voices", accent: "us" };
    let finish!: (paths: string[]) => void;
    const pending = new Promise<string[]>(resolve => { finish = resolve; });
    vi.stubGlobal("IOUtils", { stat: async () => ({ type: "directory" }), getChildren: async () => pending });
    vi.stubGlobal("PathUtils", { join: (...parts: string[]) => parts.join("/") });
    const { get } = await mount(), panel = get("l4r-selection-dictionary");
    const status = get("l4r-dictionary-status"), box = status.parentElement!;
    panel.checked = true; panel.emit("change"); await settle();
    expect(status.dataset.result).toBe("checking"); expect(box.hidden).toBe(false);
    panel.checked = false; panel.emit("change"); await settle();
    finish([]); await settle();
    expect(status.dataset.result).toBe("error"); expect(box.hidden).toBe(true);
    const local = get("l4r-selection-local-speech");
    for (const checked of [false, true]) {
      local.checked = checked; local.emit("change"); await settle();
      expect(box.hidden).toBe(true);
    }
  });

  it("silently persists and reverses the entry panel separately from speech", async () => {
    stored.config.selectionLocalSpeech = false;
    const { get, invalidate } = await mount();
    const panel = get("l4r-selection-dictionary");
    expect(get("l4r-save-state").hidden).toBe(true); expect(get("l4r-save-state").textContent).toBe("");
    panel.checked = true; panel.emit("change"); await settle();
    expect(stored.config.selectionDictionaryEnabled).toBe(true);
    expect(get("l4r-dictionary-status").textContent).toMatch(/MDX/u);
    expect(invalidate).toHaveBeenCalledWith("controls");
    expect(invalidate).not.toHaveBeenCalledWith("selectionSpeech");
    key(panel); await settle(); expect(panel.checked).toBe(false);
    key(panel, { key: "y" }); await settle(); expect(panel.checked).toBe(true);
    expect(stored.config.selectionLocalSpeech).toBe(false);
  });

  it("saves only the entry appearance, keeping speech and translations running across undo and redo", async () => {
    stored.config.selectionDictionaryEnabled = true;
    const { get, invalidate } = await mount();
    const dark = get("l4r-dictionary-dark-mode");
    expect(dark.checked).toBe(true); expect(dark.parentElement!.hidden).toBe(false);
    dark.checked = false; dark.emit("change"); await settle();
    expect(stored.config.dictionaryDarkMode).toBe(false);
    expect(invalidate.mock.calls).toEqual([["controls"]]);
    key(dark); await settle(); expect(stored.config.dictionaryDarkMode).toBe(true); expect(dark.checked).toBe(true);
    key(dark, { shiftKey: true }); await settle();
    expect(stored.config.dictionaryDarkMode).toBe(false); expect(dark.checked).toBe(false);
    expect(stored.config.selectionDictionaryEnabled).toBe(true);
    expect(stored.local).not.toHaveBeenCalled();
    expect(invalidate.mock.calls).toEqual([["controls"], ["controls"], ["controls"]]);
    const panel = get("l4r-selection-dictionary");
    panel.checked = false; panel.emit("change"); await settle();
    expect(dark.parentElement!.hidden).toBe(true);
    panel.checked = true; panel.emit("change"); await settle();
    expect(dark.parentElement!.hidden).toBe(false); expect(dark.checked).toBe(false);
    expect(stored.config.dictionaryDarkMode).toBe(false);
  });

  it("uses a validated folder, changes accent, undoes removal and rejects a bad replacement", async () => {
    stored.config.selectionDictionaryEnabled = true;
    let path = "/local/voices";
    class Picker { init() {} returnCancel = -1; file = path; async show() { return 0; } }
    vi.stubGlobal("ChromeUtils", { importESModule: () => ({ FilePicker: Picker }) });
    vi.stubGlobal("PathUtils", { join: (...parts: string[]) => parts.join("/") });
    const clip = new Uint8Array(60); clip.set([73, 68, 51]);
    vi.stubGlobal("IOUtils", { stat: async (value: string) => ({ type: value === "/local/voices" ? "directory" : "file" }),
      getChildren: async (value: string) => [value + "/water.mp3"], exists: async (value: string) => value === "/local/voices/water.mp3",
      read: async () => clip });
    const { get, invalidate } = await mount();
    get("l4r-dictionary-folder").click(); await settle();
    expect(stored.config.pronunciationDictionary).toEqual({ kind: "folder", accent: "us", audio: path });
    expect(get("l4r-dictionary-name").textContent).toBe("voices");
    const expanded = get("l4r-expand-dictionary-audio");
    expect(expanded.checked).toBe(true); expect(expanded.parentElement!.hidden).toBe(false);
    expanded.checked = false; expanded.emit("change"); await settle();
    expect(stored.config.expandDictionaryAudio).toBe(false);
    key(expanded); await settle(); expect(expanded.checked).toBe(true); expect(stored.config.expandDictionaryAudio).toBe(true);
    key(expanded, { shiftKey: true }); await settle(); expect(expanded.checked).toBe(false);
    expect(stored.config.expandDictionaryAudio).toBe(false);
    expect(invalidate).toHaveBeenCalledWith("selectionSpeech");
    edit(get("l4r-dictionary-accent"), "uk"); await settle();
    get("l4r-dictionary-remove").click(); await settle();
    expect(stored.config.pronunciationDictionary).toBeUndefined();
    key(get("l4r-dictionary-folder")); await settle();
    expect(stored.config.pronunciationDictionary?.accent).toBe("uk");
    path = "/invalid"; get("l4r-dictionary-folder").click(); await settle();
    expect(stored.config.pronunciationDictionary?.audio).toBe("/local/voices");
    const notice = get("l4r-dictionary-status");
    expect(notice.dataset.result).toBe("error");
    expect(notice.textContent).toMatch(/保留原词典|Previous dictionary kept/u);
    get("l4r-dictionary-check").click(); await settle();
    expect(notice.dataset.result).toBe("partial");
    expect(notice.textContent).toMatch(/water/u);
    expect(get("l4r-dictionary-name").textContent).toBe("voices");
    expect(expanded.checked).toBe(false); expect(stored.config.expandDictionaryAudio).toBe(false);
  });
});
