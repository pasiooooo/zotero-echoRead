import { fc, cases } from "./properties";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDocument } from "../src/document";
import { defaultConfig } from "../src/profiles";
import type { ProfileConfig, SentenceInsight, SpeechClip } from "../src/types";
import type { AudioOutput, Providers } from "../src/engine";
import type { ReaderSelection } from "../src/zotero-adapter";

const state = vi.hoisted(() => ({ config: undefined as unknown as ProfileConfig, popups: [] as any[] }));
vi.mock("../src/settings", () => ({ loadConfig: async () => state.config,
  requireTranslationConfigured: () => { if (!state.config.translationProfiles[0]?.key) throw new Error("translation missing"); },
  requireSpeechConfigured: () => { if (!state.config.speechProfiles[0]?.key) throw new Error("speech missing"); } }));
vi.mock("../src/selection-popup", () => ({ SelectionPopup: class {
  translated = vi.fn(); analyzed = vi.fn(); pronunciation = vi.fn(); highlight = vi.fn(); handleKey = () => false; selectedText = () => ""; failed = vi.fn(); retrying = vi.fn(); dispose = vi.fn(); contains = () => false;
  constructor(readonly selection: ReaderSelection, _close: unknown, readonly retry: () => void, _obstacles: unknown, readonly speech: unknown, readonly translatedEnabled: boolean) { state.popups.push(this); }
} }));
import { SelectionReader } from "../src/selection-reader";
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
function fixture(documentLanguage = "en") {
  state.config = defaultConfig(); state.config.speechProfiles[0].key = "test"; state.config.translationProfiles[0].key = "test"; state.popups = [];
  let active = false;
  const window = { addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as Window;
  const selection = { window, text: "word", kind: "word", fragments: [], anchor: { left: 0, right: 1, top: 0, bottom: 1 } } as ReaderSelection;
  const providers: Providers = { audioScope: "scope", speech: vi.fn(async () => ({ audio: new Blob(["clip"]), timings: [] })),
    insight: vi.fn(async () => ({ translation: "译文", glosses: [], contextTruncated: false })) };
  const audio: AudioOutput = { currentTime: 0, ended() {}, error() {}, load: vi.fn(), play: vi.fn(async () => {}), pause() {}, stop: vi.fn(), setRate() {} };
  const factory = vi.fn(() => providers), createAudio = vi.fn(() => audio);
  const adapter = { selection: () => selection, selectionObstacles: () => [], releasePanelPointer: vi.fn() };
  const reader = new SelectionReader({ prepare: async () => adapter as any,
    language: async () => documentLanguage, selected: () => true, providerFactory: factory, createAudio, playbackActive: () => active, beforePronunciation: vi.fn() });
  reader.bind([window]);
  const read = async () => { await (reader as any).read(window, (reader as any).revision, selection); await settle(); };
  return { reader, read, selection, providers, audio, factory, createAudio, adapter, window, activate: () => { active = true; reader.stopSpeech(); } };
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe("selection reader pronunciation lifecycle", () => {
  it("protects panel text gestures from same-window listeners without cancelling browser selection", async () => {
    const f = fixture(); await f.read(); vi.stubGlobal("Cu", { waiveXrays: (value: unknown) => value });
    state.popups[0].contains = () => true;
    const event = { target: { ownerDocument: { defaultView: f.window } }, stopImmediatePropagation: vi.fn(), preventDefault: vi.fn() };
    (f.reader as any).down(event);
    expect(f.adapter.releasePanelPointer).toHaveBeenCalledWith(f.window); expect(event.stopImmediatePropagation).toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled(); expect((f.reader as any).timer).toBeUndefined(); f.reader.dispose();
  });
  it("starts audio even when the translation request never finishes", async () => {
    const f = fixture(); f.providers.insight = vi.fn(() => new Promise<SentenceInsight>(() => {}));
    await f.read(); expect(f.audio.play).toHaveBeenCalledOnce();
    expect(state.popups[0].translated).not.toHaveBeenCalled(); f.reader.dispose();
  });
  it("speaks while translation is switched off and never creates a translation session", async () => {
    const f = fixture(); state.config.selectionTranslationEnabled = false; f.reader.setEnabled(false);
    await f.read(); expect(f.providers.speech).toHaveBeenCalledOnce(); expect(f.providers.insight).not.toHaveBeenCalled();
    expect(state.popups[0].translatedEnabled).toBe(false); expect(f.factory).toHaveBeenCalledWith(state.config, { language: "en", selectionSpeech: true });
    f.reader.dispose();
  });
  it("keeps pronunciation independent of a missing translator and translation independent of missing speech", async () => {
    const f = fixture(); state.config.translationProfiles[0].key = "";
    await f.read(); expect(f.providers.speech).toHaveBeenCalledOnce(); expect(state.popups[0].failed).toHaveBeenCalledWith("translation", "translation missing");
    f.reader.reset(); state.config.translationProfiles[0].key = "test"; state.config.speechProfiles[0].key = "";
    await f.read(); expect(state.popups[1].translated).toHaveBeenCalledWith("译文", true);
    expect(state.popups[1].pronunciation).toHaveBeenCalledWith("error", "speech missing"); f.reader.dispose();
  });
  it("blocks pronunciation during listening including a pending request when listening starts", async () => {
    const f = fixture(); let finish!: (value: SpeechClip) => void;
    f.providers.speech = vi.fn(() => new Promise<SpeechClip>(resolve => { finish = resolve; }));
    await f.read(); const signal = vi.mocked(f.providers.speech).mock.calls[0][1];
    f.activate(); expect(signal.aborted).toBe(true); finish({ audio: new Blob(["clip"]), timings: [] }); await settle();
    expect(f.createAudio).not.toHaveBeenCalled(); f.reader.dismiss(); await f.read();
    expect(f.providers.speech).toHaveBeenCalledOnce(); expect(state.popups.at(-1).speech).toBeUndefined(); f.reader.dispose();
  });
  it("keeps Chinese selections silent by default while translation still follows its own setting", async () => {
    const f = fixture(); f.selection.text = "岩石变形"; f.reader.setEnabled(true);
    await f.read(); expect(f.providers.speech).not.toHaveBeenCalled(); expect(state.popups[0].speech).toBeUndefined();
    expect(state.popups[0].translated).toHaveBeenCalledWith("译文", true); f.reader.dispose();
  });
  it("speaks an English term quoted in a Chinese document and every language once the list is cleared", async () => {
    const quoted = fixture("zh"); quoted.selection.text = "deformation"; state.config.selectionTranslationEnabled = false; quoted.reader.setEnabled(false);
    await quoted.read(); expect(quoted.providers.speech).toHaveBeenCalledOnce(); quoted.reader.dispose();
    const cleared = fixture(); cleared.selection.text = "岩石变形"; state.config.selectionSpeechExcludedLanguages = [];
    await cleared.read(); expect(cleared.providers.speech).toHaveBeenCalledOnce(); cleared.reader.dispose();
  });
  it("honors a disabled pronunciation preference while leaving selected-word translation available", async () => {
    const f = fixture(); state.config.selectionSpeechEnabled = false;
    await f.read(); expect(f.providers.speech).not.toHaveBeenCalled(); expect(f.createAudio).not.toHaveBeenCalled();
    expect(state.popups[0].translated).toHaveBeenCalledWith("译文", true); f.reader.dispose();
  });
});

it("1.2.0/2 1.3.1/6 — retries only failed analysis in place with or without a pronunciation service", async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), fc.integer({ min: 1, max: 6 }), fc.nat(1000), async (speech, retries, n) => {
    const f = fixture(), text = "Faults slip " + n + " times.";
    if (!speech) state.config.speechProfiles[0].key = "";
    const sentence = buildDocument({ content: [{ content: [{ text }] }] }, "retry").sentences[0];
    Object.assign(f.selection, { text, kind: "sentence", fragments: [{ sentence, start: 0, end: text.length }] });
    f.providers.selectionAnalysis = vi.fn().mockRejectedValueOnce(new Error("Bad indices"))
      .mockResolvedValue({ summary: "", blocks: [{ text, role: "主句", meaning: "断层滑动" }] });
    try {
      await f.read();
      const panel = state.popups[0];
      expect(panel.failed).toHaveBeenCalledWith("analysis", "Bad indices", undefined);
      expect(panel.translated).toHaveBeenCalledWith("译文", true);
      for (let i = 0; i < retries; i++) panel.retry();
      await settle();
      expect(panel.retrying).toHaveBeenCalledOnce();
      expect(panel.analyzed).toHaveBeenCalledOnce();
      expect(panel.dispose).not.toHaveBeenCalled();
      expect(f.providers.speech).toHaveBeenCalledTimes(Number(speech));
      expect(f.providers.insight).toHaveBeenCalledOnce();
      expect(f.providers.selectionAnalysis).toHaveBeenCalledTimes(2);
    } finally { f.reader.dispose(); }
  }), cases(18));
});

it("1.3.0/5 1.3.1/7 — a panel drag leaves the native range selectable and copies just the highlighted text", async () => {
  vi.stubGlobal("Cu", { waiveXrays: (value: unknown) => value });
  await fc.assert(fc.asyncProperty(fc.string({ minLength: 1, maxLength: 80 }), fc.nat(6), async (text, moves) => {
    const f = fixture();
    try {
      await f.read();
      const panel = state.popups[0];
      panel.contains = () => true; panel.selectedText = () => text;
      const event = { target: { ownerDocument: { defaultView: f.window } }, stopPropagation: vi.fn(), preventDefault: vi.fn(),
        stopImmediatePropagation: vi.fn(), clipboardData: { clearData: vi.fn(), setData: vi.fn() } };
      const reader = f.reader as any;
      reader.down(event);
      for (let i = 0; i < moves; i++) reader.panelMove(event);
      panel.contains = () => false;
      reader.up(event);
      expect(event.stopPropagation).toHaveBeenCalledTimes(moves + 1);
      expect(event.preventDefault).not.toHaveBeenCalled();
      reader.panelCopy(event);
      expect(event.clipboardData.setData).toHaveBeenCalledWith("text/plain", text);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(reader.timer).toBeUndefined();
      f.reader.dismiss();
      f.selection.text = "selected again"; await f.read();
      expect(state.popups).toHaveLength(2);
    } finally { f.reader.dispose(); }
  }), cases(16));
});
