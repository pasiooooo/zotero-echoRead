import { fc, cases } from "./properties";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDocument } from "../src/document";
import { defaultConfig } from "../src/profiles";
import { createProviders } from "../src/providers";
import { clearDictionary } from "../src/dictionary";
import type { ProfileConfig, SentenceInsight, SpeechClip } from "../src/types";
import type { AudioOutput, Providers } from "../src/engine";
import type { ReaderSelection } from "../src/zotero-adapter";

const state = vi.hoisted(() => ({ config: undefined as unknown as ProfileConfig, popups: [] as any[] }));
vi.mock("../src/settings", () => ({ loadConfig: async () => state.config,
  requireTranslationConfigured: () => { if (!state.config.translationProfiles[0]?.key) throw new Error("translation missing"); },
  requireSpeechConfigured: () => { if (!state.config.consented || !state.config.speechProfiles[0]?.key) throw new Error("speech missing"); } }));
vi.mock("../src/selection-popup", () => ({ SelectionPopup: class {
  setDictionaryDarkMode = vi.fn(); schedulePlacement = vi.fn(); showDictionary = vi.fn(); translated = vi.fn(); analyzed = vi.fn(); pronunciation = vi.fn(); highlight = vi.fn(); handleKey = () => false; selectedText = () => ""; failed = vi.fn(); retrying = vi.fn(); dispose = vi.fn(); contains = () => false;
  cancelLookup = vi.fn();
  retarget = vi.fn((selection: ReaderSelection, retry: () => void, speech: unknown, translatedEnabled: boolean) => {
    Object.assign(this, { selection, retry, speech, translatedEnabled });
  });
  constructor(public selection: ReaderSelection, _close: unknown, public retry: () => void, _obstacles: unknown, public speech: unknown, public translatedEnabled: boolean) { state.popups.push(this); }
} }));
import { SelectionReader } from "../src/selection-reader";
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
function fixture(documentLanguage = "en") {
  state.config = defaultConfig(); state.config.consented = true; state.config.selectionLocalSpeech = false; state.config.speechProfiles[0].key = "test"; state.config.translationProfiles[0].key = "test"; state.popups = [];
  let active = false;
  const window = { addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as Window;
  const selection = { window, text: "word", kind: "word", fragments: [], anchor: { left: 0, right: 1, top: 0, bottom: 1 } } as ReaderSelection;
  const providers: Providers = { audioScope: "scope", speech: vi.fn(async () => ({ audio: new Blob(["clip"]), timings: [] })),
    insight: vi.fn(async () => ({ translation: "译文", glosses: [], contextTruncated: false })) };
  const audio: AudioOutput = { currentTime: 0, ended() {}, error() {}, load: vi.fn(), play: vi.fn(async () => {}), pause() {}, stop: vi.fn(), setRate() {} };
  const factory = vi.fn(() => providers), createAudio = vi.fn(() => audio);
  const adapter = { selection: (): ReaderSelection | undefined => selection, selectionObstacles: () => [], releasePanelPointer: vi.fn() };
  const reader = new SelectionReader({ prepare: async () => adapter as any,
    language: async () => documentLanguage, selected: () => true, providerFactory: factory, createAudio, playbackActive: () => active, beforePronunciation: vi.fn() });
  reader.bind([window]);
  const read = async () => { await (reader as any).read(window, (reader as any).revision, selection); await settle(); };
  return { reader, read, selection, providers, audio, factory, createAudio, adapter, window, activate: () => { active = true; reader.stopSpeech(); } };
}
afterEach(() => { clearDictionary(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe("word navigation lifecycle", () => {
  function navigationFixture() {
    const f = fixture(), model = buildDocument({ content: [{ content: [{ text:
      "We take into account risks in the north and south polar regions." }] }] }, "selection-navigation");
    const sentence = model.sentences[0];
    Object.assign(f.selection, { text: "We", fragments: [{ sentence, start: 0, end: 2 }] });
    const selectWord = vi.fn(async (window: Window, fragment: typeof f.selection.fragments[number]) => ({
      ...f.selection, window, text: fragment.sentence.text.slice(fragment.start, fragment.end), fragments: [fragment]
    }));
    Object.assign(f.adapter, { model, selectWord });
    state.config.translation.glossMode = "phrase";
    f.reader.setEnabled(false);
    return { ...f, selectWord, sentence };
  }
  it("switches service on and off as brackets enter and leave a phrase with local speech enabled", async () => {
    const f = navigationFixture(); state.config.selectionLocalSpeech = true;
    const before = vi.fn(); (f.reader as any).options.beforePronunciation = before;
    await f.read();
    const staleReplay = state.popups[0].speech.replay;
    expect(f.providers.speech).not.toHaveBeenCalled();
    expect(f.reader.handleWordShortcut("next")).toBe(true); await settle();
    const panel = state.popups[0];
    staleReplay(); await settle();
    expect(vi.mocked(f.providers.speech).mock.calls[0][1].aborted).toBe(false);
    expect(panel.selection).toMatchObject({ kind: "word", text: "take into account" });
    expect(panel.voiceSource).toBe("Fish Audio");
    expect(vi.mocked(f.providers.speech).mock.calls[0][0].text).toBe("take into account");
    f.reader.handleWordShortcut("repeat"); await settle();
    expect(f.providers.speech).toHaveBeenCalledOnce(); expect(f.audio.play).toHaveBeenCalledTimes(2);
    f.reader.handleWordShortcut("next"); await settle();
    expect(panel.selection.text).toBe("risks"); expect(panel.voiceSource).toBe("本机快读");
    expect(before.mock.calls.map(args => args[0])).toEqual([true, false, false, true]);
    expect(f.providers.speech).toHaveBeenCalledOnce(); expect(state.popups).toHaveLength(1);
    f.reader.dispose();
  });
  it("only reads the last target after fast navigation and replays it without another lookup", async () => {
    const f = navigationFixture(); await f.read();
    expect(f.reader.handleWordShortcut("next")).toBe(true);
    expect(f.reader.handleWordShortcut("next")).toBe(true); await settle();
    expect(state.popups).toHaveLength(1);
    const panel = state.popups[0];
    expect(panel.retarget).toHaveBeenCalledOnce();
    expect(panel.selection.text).toBe("risks");
    expect(panel.dispose).not.toHaveBeenCalled();
    expect(f.reader.handleWordShortcut("previous")).toBe(true); await settle();
    expect(state.popups.at(-1).selection.text).toBe("take into account");
    const calls = vi.mocked(f.providers.speech).mock.calls.length;
    expect(f.reader.handleWordShortcut("repeat")).toBe(true); await settle();
    expect(f.providers.speech).toHaveBeenCalledTimes(calls); expect(f.providers.insight).not.toHaveBeenCalled();
    expect(f.audio.play).toHaveBeenCalledTimes(4);
    f.reader.dispose();
  });
  it("keeps one panel and ignores late translations, errors and retries from the previous word", async () => {
    const f = navigationFixture(); f.reader.setEnabled(true);
    let old!: (result: SentenceInsight) => void;
    f.providers.insight = vi.fn(async sentence => {
      if (sentence.text === "We") return new Promise<SentenceInsight>(resolve => { old = resolve; });
      return { translation: sentence.text, glosses: [], contextTruncated: false };
    });
    await f.read();
    const panel = state.popups[0], retry = panel.retry;
    expect(f.reader.handleWordShortcut("next")).toBe(true); await settle();
    expect(panel.selection.text).toBe("take into account");
    old({ translation: "stale", glosses: [], contextTruncated: false }); retry(); await settle();
    expect(state.popups).toEqual([panel]);
    expect(panel.translated).toHaveBeenLastCalledWith("take into account", true);
    expect(panel.translated.mock.calls.flat()).not.toContain("stale");
    expect(panel.failed).not.toHaveBeenCalled();
    expect(panel.dispose).not.toHaveBeenCalled();
    f.reader.dispose();
    expect(panel.dispose).toHaveBeenCalledOnce();
  });
  it("closes an invalid target and cannot resurrect a panel dismissed during a move", async () => {
    const f = navigationFixture(); await f.read();
    const panel = state.popups[0];
    f.selectWord.mockRejectedValueOnce(new Error("reader closed"));
    expect(f.reader.handleWordShortcut("next")).toBe(true); await settle();
    expect(panel.dispose).toHaveBeenCalledOnce();
    expect(f.reader.handleWordShortcut("next")).toBe(false);
    await f.read();
    expect(f.reader.handleWordShortcut("next")).toBe(true);
    expect(f.reader.dismiss()).toBe(true); await settle();
    expect(state.popups[1].retarget).not.toHaveBeenCalled();
    expect(state.popups[1].dispose).toHaveBeenCalledOnce();
    f.reader.dispose();
  });
  it("respects a copied panel selection, an in-flight cancellation and continuous playback", async () => {
    const f = navigationFixture(); await f.read();
    state.popups[0].selectedText = () => "copied";
    expect(f.reader.handleWordShortcut("next")).toBe(false); expect(f.selectWord).not.toHaveBeenCalled();
    state.popups[0].selectedText = () => "";
    expect(f.reader.handleWordShortcut("next")).toBe(true); expect(f.reader.dismiss()).toBe(true);
    await settle(); expect(state.popups).toHaveLength(1);
    expect(f.reader.handleWordShortcut("previous")).toBe(false);
    await f.read(); f.activate();
    expect(f.reader.handleWordShortcut("next")).toBe(false); expect(f.reader.handleWordShortcut("repeat")).toBe(false);
    f.reader.dispose();
  });
  it("recognizes a manually selected long preferred term without changing word mode in the profile", async () => {
    const f = navigationFixture(), text = "the north and south polar regions";
    const start = f.sentence.text.indexOf(text);
    state.config.translation.glossMode = "word"; state.config.translation.preferredPhrases = [text];
    Object.assign(f.selection, { text, kind: "sentence", fragments: [{ sentence: f.sentence, start, end: start + text.length }] });
    await f.read(); expect(state.popups[0].selection.kind).toBe("word");
    expect(f.reader.handleWordShortcut("previous")).toBe(true); await settle();
    expect(state.popups.at(-1).selection.text).toBe("in");
    expect(f.reader.handleWordShortcut("next")).toBe(true); await settle();
    expect(state.popups.at(-1).selection.text).toBe(text); expect(state.config.translation.glossMode).toBe("word");
    f.reader.dispose();
  });
});
describe("local word panel", () => {
  const library = { kind: "mdict", index: "/files/dictionary.mdx", accent: "us" } as const;
  it("can open fully offline, stays independent of speech and closes on disconnect", async () => {
    const f = fixture();
    Object.assign(state.config, { selectionSpeechEnabled: false, selectionTranslationEnabled: false, selectionLocalSpeech: false,
      selectionDictionaryEnabled: true, pronunciationDictionary: library, settingsLanguage: "zh-CN" });
    state.config.translationProfiles[0].key = ""; state.config.speechProfiles[0].key = "";
    f.reader.setEnabled(false); f.reader.setSpeechEnabled(false); f.reader.setDictionary(state.config);
    await f.read();
    const popup = state.popups[0];
    expect(popup.showDictionary).toHaveBeenCalledWith(library, false, undefined);
    expect(popup.failed).not.toHaveBeenCalled(); expect(popup.translatedEnabled).toBe(false);
    expect(f.factory).not.toHaveBeenCalled(); expect(f.createAudio).not.toHaveBeenCalled();
    expect(popup.setDictionaryDarkMode).toHaveBeenCalledWith(true);
    f.reader.setDictionary({ ...state.config, dictionaryDarkMode: false });
    expect(popup.setDictionaryDarkMode).toHaveBeenLastCalledWith(false);
    f.reader.setDictionary(state.config); expect(popup.dispose).not.toHaveBeenCalled();
    expect(popup.setDictionaryDarkMode).toHaveBeenLastCalledWith(true);
    expect(popup.showDictionary).toHaveBeenCalledOnce();
    f.reader.setDictionary({ ...state.config, selectionDictionaryEnabled: false });
    expect(popup.dispose).toHaveBeenCalledOnce(); f.reader.dispose();
  });
  it("still opens the local entry with an unavailable translator and during continuous speech", async () => {
    const f = fixture(); f.activate();
    Object.assign(state.config, { selectionDictionaryEnabled: true, pronunciationDictionary: library, settingsLanguage: "en-US" });
    state.config.translationProfiles[0].key = "";
    await f.read();
    expect(state.popups[0].showDictionary).toHaveBeenCalledWith(library, true, undefined);
    expect(state.popups[0].failed).toHaveBeenCalledWith("translation", "translation missing");
    expect(f.providers.speech).not.toHaveBeenCalled(); f.reader.dispose();
  });
  it("invalidates an old IPA control before it can reach a newly selected service", async () => {
    const f = fixture();
    const local = { ...library, audio: "/files/archive.mdd" };
    Object.assign(state.config, { selectionLocalSpeech: true, selectionDictionaryEnabled: true, pronunciationDictionary: local });
    f.reader.setEnabled(false); f.reader.setDictionary(state.config);
    const route = vi.spyOn((f.reader as any).speech, "pronounce").mockResolvedValue(undefined);
    await f.read();
    const play = state.popups[0].showDictionary.mock.calls[0][2];
    expect(typeof play).toBe("function"); expect(route).toHaveBeenCalledOnce();
    play("us/word.mp3"); await settle();
    expect(route.mock.calls.at(-1)![1]).toMatchObject({ localLanguage: "en", recordingOnly: true });
    state.config.selectionLocalSpeech = false; play("us/word.mp3"); await settle();
    state.config.selectionLocalSpeech = true; state.config.pronunciationDictionary = library;
    play("us/word.mp3"); await settle();
    f.activate(); state.config.pronunciationDictionary = local; play("us/word.mp3"); await settle();
    expect(route).toHaveBeenCalledTimes(2); expect(f.factory).not.toHaveBeenCalled();
    f.reader.dispose();
  });
  it("uses only an opted-in single word panel", async () => {
    const a = fixture(); state.config.pronunciationDictionary = library; await a.read();
    expect(state.popups[0].showDictionary).not.toHaveBeenCalled(); a.reader.dispose();
    const b = fixture();
    Object.assign(state.config, { selectionDictionaryEnabled: true, pronunciationDictionary: library });
    Object.assign(b.selection, { kind: "sentence", text: "Two words." });
    await b.read(); expect(state.popups[0].showDictionary).not.toHaveBeenCalled(); b.reader.dispose();
  });
});

describe("selection reader pronunciation lifecycle", () => {
  it("protects panel text gestures from same-window listeners without cancelling browser selection", async () => {
    const f = fixture(); await f.read(); vi.stubGlobal("Cu", { waiveXrays: (value: unknown) => value });
    state.popups[0].contains = () => true;
    const event = { target: { ownerDocument: { defaultView: f.window } }, stopImmediatePropagation: vi.fn(), preventDefault: vi.fn() };
    (f.reader as any).down(event);
    expect(f.adapter.releasePanelPointer).toHaveBeenCalledWith(f.window); expect(event.stopImmediatePropagation).toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled(); expect((f.reader as any).timer).toBeUndefined(); f.reader.dispose();
  });
  it("keeps the current word audible when only the viewer height changes", async () => {
    const f = fixture(); await f.read();
    const card = state.popups[0];
    f.adapter.selection = () => ({ ...f.selection, anchor: { ...f.selection.anchor } });
    (f.reader as any).moved({ type: "resize", target: f.window });
    expect(card.schedulePlacement).toHaveBeenCalledOnce();
    expect(card.dispose).not.toHaveBeenCalled(); expect(f.audio.stop).not.toHaveBeenCalled();
    expect(f.providers.speech).toHaveBeenCalledOnce();
    (f.reader as any).moved({ type: "scroll", target: f.window });
    expect(card.dispose).toHaveBeenCalledOnce(); expect(f.audio.stop).toHaveBeenCalledOnce();
    f.reader.dispose();
  });
  it.each(["text", "geometry", "pane", "missing"])("cancels on resize if selection changes (%s)", async change => {
    const f = fixture();
    f.selection.selectionRects = [{ ...f.selection.anchor, top: -1 }, f.selection.anchor];
    await f.read();
    const next = { ...f.selection };
    if (change === "text") next.text = "different";
    if (change === "geometry") next.selectionRects = [{ ...f.selection.anchor, top: -2 }, f.selection.anchor];
    if (change === "pane") next.window = {} as Window;
    f.adapter.selection = () => change === "missing" ? undefined : next;
    (f.reader as any).moved({ type: "resize", target: f.window });
    expect(state.popups[0].dispose).toHaveBeenCalledOnce(); expect(f.audio.stop).toHaveBeenCalledOnce();
    f.reader.dispose();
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

describe("device-local selection speech", () => {
  function offline() {
    const f = fixture();
    state.config.selectionLocalSpeech = true; state.config.speechProfiles[0].key = "";
    const remote = { lang: "en-US", default: true, localService: false };
    const local = { lang: "en-GB", default: false, localService: true };
    const utterances: any[] = [];
    class Utterance { constructor(public text: string) {} }
    const engine = { speaking: false, pending: false, paused: false,
      getVoices: vi.fn(() => [remote, local]), speak: vi.fn((u: any) => utterances.push(u)), cancel: vi.fn() };
    Object.assign(f.window, { speechSynthesis: engine, SpeechSynthesisUtterance: Utterance });
    const read = async () => {
      await f.read();
      if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
      else await new Promise(resolve => setTimeout(resolve, 0));
    };
    return { ...f, read, local, engine, remote, utterances };
  }
  it("cancels a cold start on switching, replays through the configured service and switches back", async () => {
    const f = offline();
    let warm!: () => void;
    const before = vi.fn(() => new Promise<void>(resolve => { warm = resolve; }));
    (f.reader as any).options.beforePronunciation = before;
    await f.read();
    expect(f.providers.insight).toHaveBeenCalled(); expect(f.engine.speak).not.toHaveBeenCalled();
    expect(before).toHaveBeenCalledWith(true);
    state.config.selectionLocalSpeech = false; state.config.speechProfiles[0].key = "test";
    f.reader.stopSpeech(); warm(); await settle();
    expect(f.engine.speak).not.toHaveBeenCalled();
    (f.reader as any).options.beforePronunciation = vi.fn();
    state.popups[0].speech.replay(); await settle();
    expect(f.factory).toHaveBeenCalledWith(state.config, { language: "en", selectionSpeech: true });
    expect(state.popups[0].voiceSource).toBe("Fish Audio");
    expect(f.providers.speech).toHaveBeenCalledOnce(); expect(f.audio.play).toHaveBeenCalledOnce();
    expect(f.engine.speak).not.toHaveBeenCalled();
    state.config.selectionLocalSpeech = true; f.reader.stopSpeech();
    state.popups[0].speech.replay(); await settle();
    expect(f.engine.speak).toHaveBeenCalledOnce(); expect(f.providers.speech).toHaveBeenCalledOnce();
    expect(state.popups[0].voiceSource).toBe("本机快读");
    f.reader.dispose();
  });

  function recorded() {
    const f = offline();
    state.config.pronunciationDictionary = { kind: "folder", accent: "uk", audio: "/library" };
    const bytes = new Uint8Array(96); bytes.set([73, 68, 51]);
    vi.stubGlobal("PathUtils", { join: (...paths: string[]) => paths.join("/") });
    const disk = { read: vi.fn(async () => bytes), exists: vi.fn(async (name: string) => name.endsWith("uk/word.mp3")) };
    vi.stubGlobal("IOUtils", disk);
    return { ...f, disk };
  }
  it.each([
    ["take into account", "word"], ["rock   stress", "word"], ["rock,stress", "word"],
    ["The fault slips.", "sentence"], ["Rocks move. Water flows.", "paragraph"]
  ] as const)("uses the configured service for %s without touching local recordings", async (text, kind) => {
    const f = recorded(); state.config.speechProfiles[0].key = "test";
    Object.assign(f.selection, { text, kind }); await f.read();
    const expected = text.replace(/\s+/gu, " ");
    expect(f.providers.speech).toHaveBeenCalledOnce();
    expect(vi.mocked(f.providers.speech).mock.calls[0][0]).toMatchObject({ text: expected, paragraphText: expected, contextComplete: false });
    expect(f.engine.speak).not.toHaveBeenCalled(); expect(f.disk.exists).not.toHaveBeenCalled();
    expect(state.popups[0].voiceSource).toBe("Fish Audio");
    f.reader.dispose();
  });
  it.each(["don't", "rock’s", "well-being", "long‑term", "rock.", "deform-\nation"])("keeps %s on the single-word path", async text => {
    const f = offline(); state.config.speechProfiles[0].key = "test"; f.selection.text = text;
    await f.read(); expect(f.providers.speech).not.toHaveBeenCalled(); expect(f.engine.speak).toHaveBeenCalledOnce();
    f.reader.dispose();
  });
  it.each(["missing", "no-consent", "bad-profile"])("uses the device for a phrase with %s, without requesting speech", async mode => {
    const f = recorded(); f.reader.setEnabled(false); f.selection.text = "no service";
    if (mode !== "missing") state.config.speechProfiles[0].key = "test";
    if (mode === "no-consent") state.config.consented = false;
    if (mode === "bad-profile") f.factory.mockImplementationOnce(() => { throw new Error("Cannot resolve voice"); });
    await f.read();
    expect(f.factory).toHaveBeenCalledTimes(Number(mode === "bad-profile"));
    expect(f.providers.speech).not.toHaveBeenCalled(); expect(f.disk.exists).not.toHaveBeenCalled();
    expect(f.utterances).toHaveLength(1); expect(f.utterances[0]).toMatchObject({ voice: f.local, text: "no service" });
    f.reader.dispose();
  });
  it.each([true, false])("falls back once on a failed phrase, then retries the service on replay (local=%s)", async enabled => {
    const f = recorded(); state.config.speechProfiles[0].key = "test"; state.config.selectionLocalSpeech = enabled;
    f.selection.text = "rock samples";
    const before = vi.fn(); (f.reader as any).options.beforePronunciation = before;
    vi.mocked(f.providers.speech).mockRejectedValueOnce(new Error("Service timed out"));
    await f.read(); const panel = state.popups[0];
    expect(f.providers.speech).toHaveBeenCalledOnce(); expect(f.disk.exists).not.toHaveBeenCalled();
    expect(before.mock.calls.map(args => args[0])).toEqual([false, true]);
    expect(f.utterances).toHaveLength(1); expect(f.utterances[0]).toMatchObject({ voice: f.local, text: f.selection.text });
    expect(panel.voiceSource).toBe("本机语音");
    f.utterances[0].onstart(); f.utterances[0].onend(); await settle();
    expect(panel.pronunciation.mock.calls.map((a: string[]) => a[0])).not.toContain("error");
    expect(panel.pronunciation).toHaveBeenLastCalledWith("ready", undefined);
    panel.speech.replay(); await settle();
    expect(panel.voiceSource).toBe("Fish Audio"); expect(f.providers.speech).toHaveBeenCalledTimes(2);
    expect(f.engine.speak).toHaveBeenCalledOnce(); expect(f.audio.play).toHaveBeenCalledOnce(); f.reader.dispose();
  });
  it("uses the configured Fish model and voice for the phrase alone, recovering on replay after HTTP 401", async () => {
    const f = recorded(); f.reader.setEnabled(false);
    const sentence = buildDocument({ content: [{ content: [{ text: "We study rock samples today." }] }] }, "pdf").sentences[0];
    const text = "rock samples", start = sentence.text.indexOf(text);
    Object.assign(f.selection, { text, fragments: [{ sentence, start, end: start + text.length }] });
    Object.assign(state.config.speechProfiles[0], { key: "test", model: "s2.1-pro-free",
      voices: { en: { voiceId: "configured-voice", repeatVoiceIds: [] } } });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response('data: {"chunk_seq":0,"audio_base64":"AQI="}\n\n'));
    vi.stubGlobal("fetch", fetcher);
    (f.reader as any).options.providerFactory = createProviders;
    try {
      await f.read();
      expect(f.utterances).toHaveLength(1); expect(f.utterances[0]).toMatchObject({ text, voice: f.local });
      f.utterances[0].onend(); await settle();
      state.popups[0].speech.replay();
      await vi.waitFor(() => expect(f.audio.play).toHaveBeenCalledOnce());
      expect(fetcher).toHaveBeenCalledTimes(2);
      for (const [url, init] of fetcher.mock.calls) {
        expect(url).toBe("https://api.fish.audio/v1/tts/stream/with-timestamp");
        expect(new Headers(init?.headers).get("model")).toBe("s2.1-pro-free");
        expect(JSON.parse(String(init?.body))).toMatchObject({ text, reference_id: "configured-voice", condition_on_previous_chunks: false });
        expect(String(init?.body)).not.toMatch(/today|study|library/);
      }
      expect(f.disk.exists).not.toHaveBeenCalled(); expect(f.engine.speak).toHaveBeenCalledOnce();
      expect(state.popups[0].voiceSource).toBe("Fish Audio");
    } finally { f.reader.dispose(); }
  });
  it("does not cache a clip that failed decoding, even if the output reports the failure twice", async () => {
    const f = offline(); f.selection.text = "fault zone"; state.config.speechProfiles[0].key = "test";
    vi.mocked(f.audio.play).mockImplementationOnce(async () => { f.audio.error("decoder error"); throw new Error("play rejected"); });
    await f.read();
    expect(f.utterances).toHaveLength(1);
    f.utterances[0].onend(); await settle();
    state.popups[0].speech.replay(); await settle();
    expect(f.providers.speech).toHaveBeenCalledTimes(2); expect(f.engine.speak).toHaveBeenCalledOnce();
    f.audio.error("mid-phrase"); await settle();
    expect(f.engine.speak).toHaveBeenCalledOnce();
    expect(state.popups[0].pronunciation).toHaveBeenLastCalledWith("error", "mid-phrase");
    f.reader.dispose();
  });
  it.each(["empty", "early-end"])("uses the device when the provider clip is unusable (%s)", async mode => {
    const f = offline(); f.selection.text = "soil layers"; state.config.speechProfiles[0].key = "test";
    if (mode === "empty") vi.mocked(f.providers.speech).mockResolvedValueOnce({ audio: new Blob(), timings: [] });
    else vi.mocked(f.audio.load).mockImplementationOnce(() => f.audio.ended());
    await f.read();
    expect(f.audio.play).not.toHaveBeenCalled(); expect(f.engine.speak).toHaveBeenCalledOnce();
    expect(f.utterances[0]).toMatchObject({ text: "soil layers", voice: f.local });
    f.utterances[0].onend(); await settle(); state.popups[0].speech.replay(); await settle();
    expect(f.providers.speech).toHaveBeenCalledTimes(2); expect(f.audio.play).toHaveBeenCalledOnce();
    f.reader.dispose();
  });
  it("never repeats a streamed prefix after a broken connection", async () => {
    const f = offline(); f.selection.text = "stress drop"; state.config.speechProfiles[0].key = "test";
    f.providers.streaming = true;
    f.audio.openStream = events => {
      events.playing([]);
      return { started: true, push() {}, pump() {}, alignment() {}, discard() {} };
    };
    vi.mocked(f.providers.speech).mockRejectedValueOnce(new Error("Stream stopped"));
    await f.read();
    expect(f.engine.speak).not.toHaveBeenCalled();
    expect(state.popups[0].pronunciation).toHaveBeenLastCalledWith("error", "Stream stopped"); f.reader.dispose();
  });
  it.each(["dismiss", "playback", "warmup", "replay"])("cancels a pending fallback on %s", async action => {
    const f = offline(); f.selection.text = "old phrase"; state.config.speechProfiles[0].key = "test";
    let fail!: (e: Error) => void;
    let warm!: () => void;
    (f.reader as any).options.beforePronunciation = (local: boolean) => local ? new Promise<void>(resolve => { warm = resolve; }) : undefined;
    vi.mocked(f.providers.speech).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await f.read(); expect(f.engine.speak).not.toHaveBeenCalled();
    if (action === "dismiss") f.reader.dismiss();
    if (action === "playback") f.activate();
    fail(new Error("stale")); await settle();
    if (action === "warmup" || action === "replay") {
      if (action === "warmup") f.reader.dismiss(); else state.popups[0].speech.replay();
      warm(); await settle();
    } else expect(warm).toBeUndefined();
    expect(f.engine.speak).not.toHaveBeenCalled();
    expect(f.audio.play).toHaveBeenCalledTimes(Number(action === "replay")); f.reader.dispose();
  });
  it("keeps excluded languages off and recognizes multiple words without spaces when enabled", async () => {
    const f = offline(); state.config.speechProfiles[0].key = "test"; f.reader.setEnabled(false);
    f.selection.text = "我们今天学习英语"; await f.read();
    expect(f.providers.speech).not.toHaveBeenCalled(); expect(f.engine.speak).not.toHaveBeenCalled();
    state.config.selectionSpeechExcludedLanguages = []; await f.read();
    expect(f.providers.speech).toHaveBeenCalledOnce(); expect(f.engine.speak).not.toHaveBeenCalled();
    f.reader.dispose();
  });
  it("does not use a remote system voice when the provider and device are both unavailable", async () => {
    vi.useFakeTimers(); const f = offline();
    try {
      f.engine.getVoices.mockReturnValue([f.remote]); f.selection.text = "deep rocks";
      state.config.speechProfiles[0].key = "test"; state.config.selectionLocalSpeech = false;
      vi.mocked(f.providers.speech).mockRejectedValueOnce(new Error("Service unavailable"));
      await f.read(); await vi.advanceTimersByTimeAsync(650);
      expect(f.providers.speech).toHaveBeenCalledOnce(); expect(f.engine.speak).not.toHaveBeenCalled();
      expect(state.popups[0].pronunciation).toHaveBeenLastCalledWith("error", expect.stringContaining("未找到本机 en"));
    } finally { f.reader.dispose(); vi.useRealTimers(); }
  });
  it("plays a library hit once without either synthesizer or extra translations", async () => {
    const f = recorded(); await f.read();
    expect(state.popups[0].voiceSource).toBe("词典英音");
    expect(f.audio.play).toHaveBeenCalledOnce(); expect(f.engine.speak).not.toHaveBeenCalled();
    expect(f.providers.speech).not.toHaveBeenCalled(); expect(f.providers.insight).toHaveBeenCalledOnce();
    f.audio.ended(); await settle();
    expect(state.popups[0].pronunciation).toHaveBeenLastCalledWith("ready", undefined);
    f.reader.dispose();
  });
  it.each(["absent", "bad-data", "decode-error", "load-timeout"])("falls back only to a device voice on %s", async mode => {
    vi.useFakeTimers();
    const f = recorded();
    try {
      if (mode === "absent") f.disk.exists.mockResolvedValue(false);
      if (mode === "bad-data") f.disk.read.mockResolvedValue(new Uint8Array(5));
      if (mode === "decode-error") vi.mocked(f.audio.play).mockRejectedValue(new Error("not playable"));
      if (mode === "load-timeout") vi.mocked(f.audio.play).mockImplementation(() => new Promise<void>(() => {}));
      await f.read(); await vi.advanceTimersByTimeAsync(1810);
      expect(f.engine.speak).toHaveBeenCalledOnce(); expect(f.utterances[0].text).toBe("word");
      expect(f.providers.speech).not.toHaveBeenCalled(); expect(state.popups[0].voiceSource).toBe("本机快读");
    } finally { f.reader.dispose(); vi.useRealTimers(); }
  });
  it("never repeats a recording after a decoder fails mid-word", async () => {
    const f = recorded(); await f.read(); f.audio.error("interrupted"); await settle();
    expect(state.popups[0].pronunciation).toHaveBeenLastCalledWith("error", expect.stringContaining("中断"));
    expect(f.engine.speak).not.toHaveBeenCalled(); expect(f.audio.play).toHaveBeenCalledOnce();
    f.reader.dispose();
  });
  it("cancels a pending hit when the local switch is turned off and then routes replay to the configured provider", async () => {
    const f = recorded();
    let resolve!: (value: Uint8Array<ArrayBuffer>) => void;
    f.disk.read.mockImplementation(() => new Promise<Uint8Array<ArrayBuffer>>(done => { resolve = done; }));
    await f.read(); state.config.selectionLocalSpeech = false; state.config.speechProfiles[0].key = "test";
    const valid = new Uint8Array(96); valid.set([73, 68, 51]);
    f.reader.stopSpeech(); resolve(valid); await settle();
    expect(f.engine.speak).not.toHaveBeenCalled(); expect(f.createAudio).not.toHaveBeenCalled();
    state.popups[0].speech.replay(); await settle();
    expect(state.popups[0].voiceSource).toBe("Fish Audio"); expect(f.providers.speech).toHaveBeenCalledOnce();
    expect(f.disk.read).toHaveBeenCalledOnce(); f.reader.dispose();
  });
  it("uses only a matching local voice, keeps translation and clears the old highlight on finish", async () => {
    const f = offline(); await f.read();
    expect(f.providers.speech).not.toHaveBeenCalled(); expect(f.createAudio).not.toHaveBeenCalled();
    expect(f.providers.insight).toHaveBeenCalled();
    const u = f.utterances[0]; expect(u.voice).toBe(f.local); expect(u.text).toBe("word");
    expect(u.lang).toBe(f.local.lang); u.onstart(); u.onboundary({ name: "word", charIndex: 0 });
    expect(state.popups[0].pronunciation).toHaveBeenCalledWith("playing", undefined);
    u.onend(); await settle(); expect(state.popups[0].pronunciation).toHaveBeenLastCalledWith("ready", undefined);
    f.reader.dispose(); expect(f.engine.cancel).not.toHaveBeenCalled();
  });
  it("cancels its own utterance on close and suppresses a late callback after reselecting", async () => {
    const f = offline(); await f.read();
    const first = f.utterances[0], late = first.onend;
    f.reader.dismiss(); expect(f.engine.cancel).toHaveBeenCalledOnce(); expect(first.onstart).toBeNull();
    await f.read(); expect(f.utterances.length).toBe(2); late(); await settle();
    expect(state.popups[1].pronunciation).toHaveBeenLastCalledWith("loading", undefined);
    f.activate(); expect(f.engine.cancel).toHaveBeenCalledTimes(2);
    expect(f.utterances[1].onend).toBeNull(); f.reader.dispose();
  });
  it("does not transmit the text if no offline voice is installed or choose another language", async () => {
    vi.useFakeTimers();
    try {
      const f = offline(); f.reader.setEnabled(false);
      f.engine.getVoices.mockReturnValue([f.remote, { ...f.local, lang: "fr" }]);
      await f.read(); await vi.advanceTimersByTimeAsync(800);
      expect(f.engine.speak).not.toHaveBeenCalled(); expect(f.factory).not.toHaveBeenCalled();
      expect(state.popups[0].pronunciation).toHaveBeenLastCalledWith("error", expect.stringContaining("本机 en"));
      f.reader.dispose();
    } finally { vi.useRealTimers(); }
  });
  it("waits for an asynchronously populated voice list and does not cancel unrelated speech", async () => {
    vi.useFakeTimers();
    try {
      const f = offline(); f.reader.setEnabled(false); f.engine.getVoices.mockReturnValueOnce([]);
      await f.read(); expect(f.engine.speak).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(80); expect(f.engine.speak).toHaveBeenCalledOnce();
      f.utterances[0].onend(); await settle(); f.reader.dismiss();
      f.engine.speaking = true; await f.read(); await vi.advanceTimersByTimeAsync(250);
      expect(f.engine.speak).toHaveBeenCalledOnce(); expect(f.engine.cancel).not.toHaveBeenCalled();
      expect(state.popups[1].pronunciation).toHaveBeenCalledWith("error", expect.stringContaining("正忙"));
      f.reader.dispose();
    } finally { vi.useRealTimers(); }
  });
  it("stops waiting on dismissal and times out an unresponsive local engine without network requests", async () => {
    vi.useFakeTimers();
    try {
      const f = offline(); f.reader.setEnabled(false); f.engine.getVoices.mockReturnValueOnce([]);
      await f.read(); f.reader.dismiss(); await vi.advanceTimersByTimeAsync(800);
      expect(f.engine.speak).not.toHaveBeenCalled(); await f.read(); await vi.advanceTimersByTimeAsync(5100);
      expect(f.engine.cancel).toHaveBeenCalledOnce(); expect(f.factory).not.toHaveBeenCalled();
      expect(state.popups[1].pronunciation).toHaveBeenCalledWith("error", expect.stringContaining("超时"));
      f.reader.dispose();
    } finally { vi.useRealTimers(); }
  });
});

describe("first sentence translation priority", () => {
  function held() {
    const f = fixture(), text = "Water flows downhill.";
    const sentence = buildDocument({ content: [{ content: [{ text }] }] }, "priority").sentences[0];
    Object.assign(f.selection, { text, kind: "sentence", fragments: [{ sentence, start: 0, end: text.length }] });
    let publish!: (value: SentenceInsight) => void, finish!: (value: SentenceInsight) => void;
    f.providers.insight = vi.fn((_s, _signal, _attempts, progress) => {
      publish = progress!; return new Promise<SentenceInsight>(resolve => { finish = resolve; });
    });
    f.providers.selectionAnalysis = vi.fn(async () => ({ summary: "ok", blocks: [] }));
    const value = { translation: "水往低处流。", glosses: [], contextTruncated: false };
    return { ...f, publish: () => publish(value), finish: () => finish(value) };
  }
  it("shows the first sentence before analysis, without waiting for word meanings", async () => {
    const f = held(); await f.read();
    expect(f.providers.insight).toHaveBeenCalledOnce(); expect(f.providers.selectionAnalysis).not.toHaveBeenCalled();
    f.publish(); await settle();
    expect(state.popups[0].translated).toHaveBeenCalledWith("水往低处流。");
    expect(f.providers.selectionAnalysis).toHaveBeenCalledOnce();
    f.finish(); await settle();
    expect(f.providers.selectionAnalysis).toHaveBeenCalledOnce(); f.reader.dispose();
  });
  it.each([true, false])("bounds the delay on a stalled provider and respects dismissal (%s)", async dismissed => {
    vi.useFakeTimers();
    try {
      const f = held(); await f.read();
      if (dismissed) f.reader.dismiss();
      await vi.advanceTimersByTimeAsync(1300);
      expect(f.providers.selectionAnalysis).toHaveBeenCalledTimes(dismissed ? 0 : 1);
      f.finish(); await settle(); f.reader.dispose();
    } finally { vi.useRealTimers(); }
  });
});
