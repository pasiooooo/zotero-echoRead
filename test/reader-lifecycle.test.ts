import { fc, cases } from "./properties";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReaderController, shutdown, startup } from "../src/main";

describe("reader settings lifecycle", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("warms only the selected reader rather than parsing every background PDF", () => {
    const reader = {};
    const prepareDocument = vi.fn(async () => {});
    const selected = vi.fn(() => ({}));
    vi.stubGlobal("Zotero", { getMainWindow: () => ({ Zotero_Tabs: { selectedID: "tab" } }), Reader: { getByTabID: selected } });
    const controller = Object.assign(Object.create(ReaderController.prototype), { reader, prepareDocument });
    controller.warmIfVisible();
    expect(prepareDocument).not.toHaveBeenCalled();
    selected.mockReturnValue(reader);
    controller.warmIfVisible();
    expect(prepareDocument).toHaveBeenCalledTimes(1);
  });
  it("drops providers holding old keys whenever settings invalidate the engine", () => {
    const clearCaches = vi.fn();
    const unsubscribe = vi.fn();
    const controller = Object.assign(Object.create(ReaderController.prototype), {
      engine: { clearCaches }, unsubscribe
    });
    controller.resetEngine();
    expect(clearCaches).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(controller.engine).toBeUndefined();
    expect(controller.unsubscribe).toBeUndefined();
  });
});

describe("standalone reader focus", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("recognizes a standalone PDF window independently of the main library tab", () => {
    const reader = { _window: {} };
    const prepareDocument = vi.fn(async () => {});
    vi.stubGlobal("Zotero", { getMainWindow: () => ({ Zotero_Tabs: { selectedID: "library" } }), Reader: { getByTabID: () => undefined } });
    const controller = Object.assign(Object.create(ReaderController.prototype), { reader, prepareDocument });
    expect(controller.selected()).toBe(true);
    controller.warmIfVisible(); expect(prepareDocument).toHaveBeenCalledOnce();
  });
});

describe("attaching to readers that were open before the plugin started", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("continues with the remaining readers when one fails to initialise", async () => {
    const later = vi.fn(() => null), logError = vi.fn();
    const broken = { type: "pdf", _initPromise: Promise.reject(new Error("reader closed while loading")) };
    const healthy = { type: "pdf", _initPromise: Promise.resolve(), _iframeWindow: { document: { querySelector: later } } };
    vi.stubGlobal("rootURI", "chrome://test/");
    vi.stubGlobal("Zotero", { logError, PreferencePanes: { register: async () => "pane", unregister: () => {} },
      Notifier: { registerObserver: () => "observer", unregisterObserver: () => {} },
      Reader: { _readers: [broken, healthy], registerEventListener: () => {}, unregisterEventListener: () => {} } });
    try {
      await expect(startup()).resolves.toBeUndefined();
      expect(later).toHaveBeenCalledWith(".toolbar"); expect(logError).toHaveBeenCalledTimes(1);
    } finally { await shutdown(); }
  });
});

it("1.4.3/4 case-translation-resilience / case-branding — a failing reader cannot block other PDFs and every error uses the product name", async () => {
  vi.stubGlobal("rootURI", "chrome://test/");
  try {
    await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 10 }), async failures => {
      const attach = vi.fn(() => null), logError = vi.fn(), register = vi.fn(async (_opts: any) => "pane");
      const readers = failures.map(fail => ({ type: "pdf", _initPromise: fail ? Promise.reject(Error("closed")) : Promise.resolve(),
        _iframeWindow: { document: { querySelector: attach } } }));
      vi.stubGlobal("Zotero", { logError, PreferencePanes: { register, unregister() {} },
        Notifier: { registerObserver() {}, unregisterObserver() {} },
        Reader: { _readers: readers, registerEventListener() {}, unregisterEventListener() {} } });
      try {
        await startup();
        const name = register.mock.calls[0][0].label;
        expect(name).toBe("Zotero EchoRead");
        expect(attach).toHaveBeenCalledTimes(failures.filter(f => !f).length);
        expect(logError).toHaveBeenCalledTimes(failures.filter(Boolean).length);
        for (const [error] of logError.mock.calls) expect(error.message.startsWith(name)).toBe(true);
      } finally { await shutdown(); }
    }), cases(20));
  } finally { vi.unstubAllGlobals(); }
});
