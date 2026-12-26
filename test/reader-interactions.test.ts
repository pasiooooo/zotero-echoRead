import { fc, cases } from "./properties";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_NAME } from "../src/branding";
import { buildDocument } from "../src/document";
import { defaultConfig } from "../src/profiles";
import { ReaderController, shutdown, startup } from "../src/main";
import { ZoteroAdapter } from "../src/zotero-adapter";

vi.mock("../src/settings", () => ({
  loadConfig: vi.fn(async () => defaultConfig()), requireConfigured: vi.fn(), setTranslationEnabled: vi.fn(), disposeSettingsCache: vi.fn()
}));
vi.mock("../src/audio", () => ({ HtmlAudioOutput: class {} }));
vi.mock("../src/ui", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/ui")>();
  return { ...actual, installStyle: vi.fn(),
    iconButton: (doc: Document, _icon: string, label: string, title: string, action: () => void) => {
      const button = doc.createElement("button"); button.textContent = label; button.title = title;
      button.setAttribute("aria-label", label); button.addEventListener("click", action); return button;
    }, iconSelect: (doc: Document, name: string, select: HTMLSelectElement) => {
      const wrapper = doc.createElement("span"); wrapper.dataset.icon = name; wrapper.append(select); return wrapper;
    }, setButtonIcon: (button: HTMLElement, icon: string, label?: string) => {
      button.dataset.icon = icon; if (label) button.setAttribute("aria-label", label);
    }, Overlay: class { update() {} dispose() {} }
  };
});
vi.mock("../src/engine", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/engine")>();
  return { ...actual, Engine: class {
    state: any = { status: "idle", index: 0, tokenIds: [], wordTimestamps: false, translationEnabled: true };
    model: any; listener = (_state: any) => {};
    subscribe(listener: (state: any) => void) { this.listener = listener; return () => {}; }
    emit(change: any) { Object.assign(this.state, change); this.listener(this.state); }
    async start(model: any, index: number) { this.model = model; this.emit({ index, status: "playing", sentence: model.sentences[index] }); }
    async jump(index: number, preservePaused = false) {
      this.emit({ index, sentence: this.model.sentences[index], status: preservePaused && this.state.status === "paused" ? "paused" : "playing" });
    }
    stop() { this.emit({ status: "idle", sentence: undefined }); }
    pause() { this.emit({ status: "paused" }); }
    async resume() { this.emit({ status: "playing" }); }
    clearCaches() { this.stop(); }
    setRate() {}
    tick() {}
  } };
});

class FakeWindow {
  listeners = new Map<string, Set<(event: any) => void>>();
  document = new FakeDocument(this); innerWidth = 800; innerHeight = 600;
  setTimeout = setTimeout; clearTimeout = clearTimeout;
  requestAnimationFrame = () => 1; cancelAnimationFrame = () => {};
  addEventListener(type: string, listener: any) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: any) { this.listeners.get(type)?.delete(listener); }
  emit(type: string, event: any) { for (const listener of this.listeners.get(type) || []) listener(event); }
}
class FakeElement {
  nodeType = 1; dataset: Record<string, string> = {}; attrs = new Map<string, string>(); children: FakeElement[] = [];
  parentElement?: FakeElement; className = ""; textContent = ""; title = ""; value = ""; style = {};
  listeners = new Map<string, (event?: any) => void>();
  focus = vi.fn();
  constructor(readonly tagName: string, readonly ownerDocument: FakeDocument) {}
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  append(...children: FakeElement[]) { children.forEach(child => { child.parentElement = this; this.children.push(child); }); }
  replaceChildren(...children: FakeElement[]) { this.children = []; this.append(...children); }
  addEventListener(type: string, action: any) { this.listeners.set(type, action); }
  removeEventListener(type: string, action: any) { if (this.listeners.get(type) === action) this.listeners.delete(type); }
  querySelectorAll(selector: string): FakeElement[] {
    return this.children.flatMap(child => [...(child.tagName === selector ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  closest(selector: string): FakeElement | undefined {
    if (selector.split(",").some(part => part.trim() === this.tagName || part.trim().startsWith(".") && this.className.split(" ").includes(part.trim().slice(1)))) return this;
    return this.parentElement?.closest(selector);
  }
  remove() {}
}
class FakeDocument {
  constructor(readonly defaultView: FakeWindow) {}
  createElement(tag: string) { return new FakeElement(tag, this); }
  getElementById() { return undefined; }
}
function event(target: FakeElement, values: Record<string, unknown> = {}) {
  return { target, button: 0, clientX: 150, clientY: 140, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...values };
}

const model = buildDocument({ content: [{ content: [{ text: "First sentence. Second sentence." }] }] }, "interactions");
const mounted: ReaderController[] = [];
function setup(standalone = false) {
  const main = new FakeWindow(), outer = new FakeWindow(), content = new FakeWindow(), secondary = new FakeWindow();
  const owner = standalone ? new FakeWindow() : main;
  const nativeViews = { _primaryView: { _iframeWindow: content, getSelectionPosition: () => undefined }, _secondaryView: { _iframeWindow: secondary } as any };
  const reader = { _iframeWindow: outer, _window: owner, _internalReader: nativeViews };
  Object.assign(main, { Zotero_Tabs: { selectedID: "test" } });
  vi.stubGlobal("Zotero", { getMainWindow: () => main, Reader: { getByTabID: () => standalone ? undefined : reader }, Items: { getAsync: async () => ({ getField: () => "en" }) } });
  vi.stubGlobal("Cu", { waiveXrays: (value: unknown) => value });
  vi.spyOn(ZoteroAdapter.prototype, "load").mockImplementation(async function (this: ZoteroAdapter) {
    Object.assign(this, { model, window: content, view: nativeViews._primaryView,
      inner: nativeViews,
      positions: (s: { id: string }) => [{ id: s.id }],
      screenRects: (positions: { id: string }[]) => [{ left: 100, right: 300,
        top: positions[0].id === model.sentences[0].id ? 100 : 130,
        bottom: positions[0].id === model.sentences[0].id ? 120 : 150 }], follow: () => {}, startIndex: () => 0 });
    return model;
  });
  const controller = new ReaderController(reader, outer.document as unknown as Document); mounted.push(controller);
  const page = content.document.createElement("div"); page.className = "page";
  const canvas = content.document.createElement("canvas"); page.append(canvas);
  return { controller, main, owner, outer, content, secondary, canvas };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const controller of mounted.splice(0)) controller.dispose();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});
describe("reader event integration", () => {
  it("ignores Zotero 11 tab changes in another window without stopping audio or clearing the selection", async () => {
    const { controller, owner } = setup();
    vi.stubGlobal("rootURI", "chrome://test/");
    const registerObserver = vi.fn((_observer: any) => "observer");
    Object.assign(Zotero, { PreferencePanes: { register: async () => "pane", unregister() {} },
      Notifier: { registerObserver, unregisterObserver() {} } });
    Object.assign(Zotero.Reader, { _readers: [], registerEventListener() {}, unregisterEventListener() {} });
    Object.assign((owner as any).Zotero_Tabs, { isOwnTabEvent: (extra: any, id: string) => extra[id].windowID === "here" });
    try {
      await startup(); await controller.toggle();
      const dismiss = vi.spyOn(controller, "dismissSelection"), { notify } = registerObserver.mock.calls[0][0];
      for (const event of ["select", "close"]) notify(event, "tab", ["library"], { library: { windowID: "other" } });
      expect(dismiss).not.toHaveBeenCalled(); expect(controller.engine!.state.status).toBe("playing");
      notify("select", "tab", ["here-tab"], { "here-tab": { windowID: "here" } });
      expect(dismiss).toHaveBeenCalledOnce(); expect(controller.engine!.state.status).toBe("idle");
    } finally { await shutdown(); }
  });
  it("jumps only on Ctrl plus left pointer press and preserves paused intent", async () => {
    const { controller, content, canvas } = setup();
    await controller.toggle(); controller.engine!.pause();
    for (const [type, modifiers] of [["click", {}], ["dblclick", {}], ["pointerdown", {}],
      ["pointerdown", { ctrlKey: true, metaKey: true }], ["pointerdown", { ctrlKey: true, altKey: true }],
      ["pointerdown", { ctrlKey: true, shiftKey: true }], ["pointerdown", { ctrlKey: true, button: 2 }]] as const) {
      content.emit(type, event(canvas, modifiers)); await vi.advanceTimersByTimeAsync(0);
      expect(controller.engine!.state.index).toBe(0);
    }
    const press = event(canvas, { ctrlKey: true, pointerType: "mouse" });
    content.emit("pointerdown", press); await vi.advanceTimersByTimeAsync(0);
    expect(controller.engine!.state.index).toBe(1); expect(controller.engine!.state.status).toBe("paused");
    expect(press.preventDefault).toHaveBeenCalledOnce(); expect(press.stopPropagation).toHaveBeenCalledOnce();
    const blank = event(canvas, { ctrlKey: true, clientX: 500, clientY: 105 });
    content.emit("pointerdown", blank); await vi.advanceTimersByTimeAsync(0);
    expect(controller.engine!.state.index).toBe(1);
    expect(blank.preventDefault).not.toHaveBeenCalled();
    const nativeMenu = event(canvas, { ctrlKey: true, button: 2 });
    content.emit("contextmenu", nativeMenu);
    expect(nativeMenu.preventDefault).toHaveBeenCalledOnce();
    const ordinaryMenu = event(canvas, { button: 2 });
    content.emit("contextmenu", ordinaryMenu);
    expect(ordinaryMenu.preventDefault).not.toHaveBeenCalled();
  });
  it("keeps toolbar activation on one click and isolates button pointer focus", async () => {
    const { controller } = setup();
    const toggle = [...controller.controls.querySelectorAll<HTMLButtonElement>("button")].find(b => b.dataset.action === "toggle") as any;
    const press = event(toggle);
    (controller.controls as any).listeners.get("pointerdown")?.(press);
    expect(press.stopPropagation).toHaveBeenCalledOnce(); expect(press.preventDefault).not.toHaveBeenCalled();
    expect(toggle.focus).toHaveBeenCalledOnce();
    toggle.listeners.get("click")(event(toggle, { detail: 1 })); await vi.advanceTimersByTimeAsync(0);
    expect(controller.engine!.state.status).toBe("playing");
    toggle.listeners.get("click")(event(toggle, { detail: 1 }));
    expect(controller.engine!.state.status).toBe("paused");
    const picker = (controller as any).languageSelect;
    const pickerPress = event(picker);
    (controller.controls as any).listeners.get("pointerdown")?.(pickerPress);
    expect(pickerPress.stopPropagation).not.toHaveBeenCalled();
  });
  it("exits from the main window, toolbar picker and secondary PDF frame, including keyup fallback", async () => {
    const { controller, main, outer, secondary } = setup();
    const picker = outer.document.createElement("select");
    for (const [win, type] of [[main, "keydown"], [outer, "keydown"], [secondary, "keyup"]] as const) {
      await controller.toggle(); expect(controller.engine!.state.status).toBe("playing");
      win.emit(type, event(picker, { key: "Escape", defaultPrevented: true }));
      expect(controller.engine!.state.status).toBe("idle");
    }
    controller.dispose();
    expect(main.listeners.get("keydown")?.size).toBe(0);
    expect(secondary.listeners.get("keyup")?.size).toBe(0);
  });
  it("allows Escape to cancel document preparation before an engine exists", async () => {
    const { controller, main, outer } = setup();
    let finish!: (value: typeof model) => void;
    vi.mocked(ZoteroAdapter.prototype.load).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = controller.toggle(); await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    main.emit("keydown", event(outer.document.createElement("button"), { key: "Escape" }));
    finish(model); await pending;
    expect(controller.engine).toBeUndefined();
    expect((controller as any).loading).toBe(false);
  });
  it("keeps a cancelled start stopped when document language metadata resolves later", async () => {
    const { controller, main, outer } = setup();
    let finishLanguage!: (item: { getField: () => string }) => void;
    const languageLookup = new Promise(resolve => { finishLanguage = resolve; });
    Zotero.Items.getAsync = vi.fn(() => languageLookup);
    const pending = controller.toggle(); await Promise.resolve();
    main.emit("keydown", event(outer.document.createElement("button"), { key: "Escape" }));
    finishLanguage({ getField: () => "en" }); await pending;
    expect(controller.engine).toBeUndefined(); expect((controller as any).loading).toBe(false);
    expect(ZoteroAdapter.prototype.load).not.toHaveBeenCalled();
  });
  it("receives Esc in a standalone reader without taking shortcuts from the main library window", async () => {
    const { controller, main, owner } = setup(true);
    await controller.toggle();
    owner.emit("keydown", event(owner.document.createElement("button"), { key: "Escape" }));
    expect(controller.engine!.state.status).toBe("idle");
    main.emit("keydown", event(main.document.createElement("button"), { key: "r", altKey: true }));
    expect(controller.engine!.state.status).toBe("idle");
  });
  it("binds a secondary PDF frame created after playback has been paused", async () => {
    const { controller, outer } = setup();
    await controller.toggle(); controller.engine!.pause();
    const secondary = new FakeWindow();
    (controller.adapter as any).inner._secondaryView = { _iframeWindow: secondary };
    outer.emit("load", event(outer.document.createElement("iframe")));
    secondary.emit("keydown", event(secondary.document.createElement("canvas"), { key: "Escape" }));
    expect(controller.engine!.state.status).toBe("idle");
    controller.dispose();
    expect(secondary.listeners.get("keydown")?.size).toBe(0);
    expect(outer.listeners.get("load")?.size).toBe(0);
  });
  it("returns to the primary view and removes listeners when the selected split closes", async () => {
    const { controller, outer, content, secondary } = setup();
    await controller.toggle(); controller.engine!.pause();
    controller.adapter!.useView(secondary as unknown as Window);
    (controller.adapter as any).inner._secondaryView = undefined;
    outer.emit("load", event(outer.document.createElement("iframe")));
    expect(controller.adapter!.window).toBe(content);
    expect(secondary.listeners.get("keydown")?.size).toBe(0);
    expect(secondary.listeners.get("pointerdown")?.size).toBe(0);
  });
  it("accepts Escape from PDF content while SDT preparation is still pending", async () => {
    const { controller, content } = setup();
    let finish!: (value: typeof model) => void;
    vi.mocked(ZoteroAdapter.prototype.load).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = controller.toggle(); await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    content.emit("keydown", event(content.document.createElement("canvas"), { key: "Escape" }));
    expect((controller as any).loading).toBe(false);
    finish(model); await pending;
    expect(controller.engine).toBeUndefined();
  });
});

it("0.2.1/2 0.2.1/3 case-ctrl-click / case-reader-lifecycle / case-branding — only a unique Ctrl-left hit jumps, Esc and disposal work across frames", async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), fc.boolean(), fc.boolean(), fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 15 })),
    fc.constantFrom("keydown", "keyup"), async (standalone, hit, paused, mask, key) => {
      const { controller, content, canvas, secondary, outer } = setup(standalone);
      try {
        expect((controller.controls as any).attrs.get("aria-label")).toBe(PLUGIN_NAME + " 听读控制");
        await controller.toggle();
        if (paused) controller.engine!.pause();
        const press = event(canvas, { ctrlKey: true, button: mask & 1, metaKey: !!(mask & 2),
          altKey: !!(mask & 4), shiftKey: !!(mask & 8), clientX: hit ? 150 : 600 });
        content.emit("pointerdown", press); await vi.advanceTimersByTimeAsync(0);
        const jump = hit && mask === 0;
        expect(controller.engine!.state).toMatchObject({ index: Number(jump), status: paused ? "paused" : "playing" });
        expect(press.preventDefault).toHaveBeenCalledTimes(Number(jump));
        secondary.emit(key, event(outer.document.createElement("select"), { key: "Escape" }));
        expect(controller.engine!.state.status).toBe("idle");
      } finally {
        controller.dispose();
        for (const win of [secondary, content]) expect([...win.listeners.values()].every(set => !set.size)).toBe(true);
      }
    }), cases(35));
});

it("case-ctrl-click — each toolbar click changes playback exactly once regardless of pointer focus", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 2, maxLength: 8 }), async presses => {
    const { controller } = setup();
    const button = [...controller.controls.querySelectorAll<HTMLButtonElement>("button")].find(b => b.dataset.action === "toggle") as any;
    try {
      for (const [index, pointer] of presses.entries()) {
        if (pointer) (controller.controls as any).listeners.get("pointerdown")(event(button));
        expect(controller.engine?.state.status).toBe(index ? index % 2 ? "playing" : "paused" : undefined);
        button.listeners.get("click")(event(button, { detail: Number(pointer) }));
        await vi.advanceTimersByTimeAsync(0);
        expect(controller.engine!.state.status).toBe(index % 2 ? "paused" : "playing");
      }
    } finally { controller.dispose(); }
  }), cases(16));
});

it("0.1.1/5 — repeated warmups load the active local PDF once and never start playback", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 12 }), async active => {
    const { controller, main } = setup();
    const load = vi.mocked(ZoteroAdapter.prototype.load);
    load.mockClear();
    const lookup = Zotero.Reader.getByTabID;
    try {
      let requested = false;
      for (const visible of active) {
        Zotero.Reader.getByTabID = visible ? lookup : () => undefined;
        requested ||= visible;
        controller.warmIfVisible();
        await vi.advanceTimersByTimeAsync(5);
        expect(load).toHaveBeenCalledTimes(Number(requested));
        expect(controller.engine).toBeUndefined();
        expect(main).toBe(Zotero.getMainWindow());
      }
    } finally { controller.dispose(); }
  }), cases(16));
});

it("1.4.0/1 1.4.0/2 0.1.1/1 — pointer focus stays inside each non-draggable playback control", async () => {
  const { CSS } = await import("../src/ui");
  expect(CSS).toContain(".l4r-controls,.l4r-controls *{-moz-window-dragging:no-drag}");
  expect(CSS).toMatch(/\.l4r-controls :focus-visible\{[^}]*outline-offset:-2px/u);
  const { controller } = setup(), root = controller.controls as any;
  const buttons = (Array.from(controller.controls.querySelectorAll("button")) as any[]);
  const actions = ["previous", "toggle", "repeat", "next", "stop"];
  expect(buttons.slice(0, 5).map(b => b.dataset.action)).toEqual(actions);
  try {
    fc.assert(fc.property(fc.constantFrom(...actions), fc.nat(99), (action, index) => {
      const button = buttons.find(b => b.dataset.action === action);
      const press = event(button);
      root.listeners.get("pointerdown")(press);
      expect(press.stopPropagation).toHaveBeenCalledOnce();
      expect(button.focus).toHaveBeenCalledWith({ preventScroll: true, focusVisible: false });
      (controller as any).render({ status: "playing", index, tokenIds: [], translationEnabled: true });
      expect(root.children.slice(0, 5)).toEqual(buttons.slice(0, 5));
    }), cases(18));
  } finally { controller.dispose(); }
});
