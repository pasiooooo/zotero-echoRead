import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReaderController } from "../src/main";
import { defaultConfig } from "../src/profiles";
import { loadConfig, setSelectionTranslationEnabled, setTranslationEnabled } from "../src/settings";
import type { ProfileConfig } from "../src/types";

vi.mock("../src/settings", async importOriginal => ({
  ...await importOriginal<typeof import("../src/settings")>(),
  loadConfig: vi.fn(),
  setTranslationEnabled: vi.fn(async () => {}),
  setSelectionTranslationEnabled: vi.fn(async () => {})
}));

function configuration(withTranslator: boolean): ProfileConfig {
  const config = defaultConfig(); config.consented = true; config.translationEnabled = false;
  Object.assign(config.speechProfiles[0], { key: "sandbox-speech-key", model: "sandbox-speech" });
  Object.assign(config.translationProfiles[0], { excludedLanguages: ["zh"],
    key: withTranslator ? "sandbox-translation-key" : "", model: withTranslator ? "sandbox-translation" : "",
    baseUrl: withTranslator ? "https://translation.example/v1" : "" });
  return config;
}

function controller() {
  return Object.assign(Object.create(ReaderController.prototype), {
    disposed: false, epoch: 0, controlsRevision: 0,
    translationExcluded: false, translationBusy: false, translationButton: { disabled: false },
    selectionBusy: false, selectionButton: { disabled: false },
    language: "en", languageOverride: "", reader: { itemID: 1 }, status: { textContent: "", title: "" }
  });
}

beforeEach(() => {
  vi.mocked(loadConfig).mockReset(); vi.mocked(setTranslationEnabled).mockClear();
  vi.mocked(setSelectionTranslationEnabled).mockClear();
  vi.stubGlobal("Zotero", { Items: { getAsync: async () => ({ getField: () => "en" }) } });
});

describe("independent selection translation switch", () => {
  it("enables selection with listening translation off and no speech profile", async () => {
    const config = configuration(true); config.selectionTranslationEnabled = false;
    config.speechProfiles = []; config.activeSpeechProfileId = "";
    vi.mocked(loadConfig).mockResolvedValue(config);
    const reader = controller(); await reader.toggleSelectionTranslation();
    expect(setSelectionTranslationEnabled).toHaveBeenCalledExactlyOnceWith(true);
    expect(setTranslationEnabled).not.toHaveBeenCalled();
    expect(reader.status.textContent).toBe("");
  });
  it("disables selection even if its provider was removed without changing the listening switch", async () => {
    const config = configuration(false); config.selectionTranslationEnabled = true; config.translationEnabled = true;
    vi.mocked(loadConfig).mockResolvedValue(config);
    const reader = controller(); await reader.toggleSelectionTranslation();
    expect(setSelectionTranslationEnabled).toHaveBeenCalledExactlyOnceWith(false);
    expect(setTranslationEnabled).not.toHaveBeenCalled();
    expect(reader.status.textContent).toBe("");
  });
  it("does not enable a stale selection context after changing language", async () => {
    let finish!: (config: ProfileConfig) => void;
    vi.mocked(loadConfig).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const reader = controller(), pending = reader.toggleSelectionTranslation();
    reader.epoch++; reader.languageOverride = "zh"; reader.translationExcluded = true;
    finish({ ...configuration(true), selectionTranslationEnabled: false }); await pending;
    expect(setSelectionTranslationEnabled).not.toHaveBeenCalled();
    expect(reader.selectionButton.disabled).toBe(true);
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("translation toggle follows the current reader language", () => {
  it("cancels a pending enable when the reader changes to an excluded source language", async () => {
    let resolve!: (value: ProfileConfig) => void;
    vi.mocked(loadConfig).mockReturnValue(new Promise<ProfileConfig>(done => { resolve = done; }));
    const reader = controller(), pending = reader.toggleTranslation();
    // A language-picker change stops the old context and refreshes the exclusion state.
    reader.epoch++; reader.controlsRevision++; reader.languageOverride = "zh"; reader.translationExcluded = true;
    resolve(configuration(false)); await pending;
    expect(setTranslationEnabled).not.toHaveBeenCalled();
    expect(reader.translationButton.disabled).toBe(true);
    expect(reader.translationBusy).toBe(false);
  });

  it("enables translation when the source context remains eligible and its service is configured", async () => {
    vi.mocked(loadConfig).mockResolvedValue(configuration(true));
    const reader = controller(); await reader.toggleTranslation();
    expect(setTranslationEnabled).toHaveBeenCalledExactlyOnceWith(true);
    expect(reader.status.textContent).toBe("");
    expect(reader.translationButton.disabled).toBe(false);
    expect(reader.translationBusy).toBe(false);
  });

  it("can re-enable translation-only reading without a speech profile", async () => {
    const config = configuration(true); config.speechProfiles = []; config.activeSpeechProfileId = "";
    vi.mocked(loadConfig).mockResolvedValue(config);
    const reader = controller(); await reader.toggleTranslation();
    expect(setTranslationEnabled).toHaveBeenCalledExactlyOnceWith(true);
    expect(reader.status.textContent).toBe("");
  });

  it("leaves the global translation preference alone when the current source is excluded", async () => {
    vi.mocked(loadConfig).mockResolvedValue(configuration(false));
    const reader = controller(); reader.languageOverride = "zh"; reader.translationExcluded = true;
    reader.translationButton.disabled = true;
    await reader.toggleTranslation();
    expect(setTranslationEnabled).not.toHaveBeenCalled();
    expect(reader.translationButton.disabled).toBe(true);
    expect(reader.status.textContent).toBe("");
  });
});
