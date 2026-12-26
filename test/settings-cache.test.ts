import { fc, cases } from "./properties";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultConfig, profileIdentity } from "../src/profiles";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
const PREF = "extensions.listening4reading.config";
const SPEECH_KEY = ["fixture", "speech", "key"].join("-");
const TRANSLATION_KEY = ["fixture", "translation", "key"].join("-");

function environment() {
  const config = defaultConfig(); config.consented = true;
  config.speechProfiles[0].model = "speech-model";
  Object.assign(config.translationProfiles[0], { baseUrl: "https://translate.example/v1", model: "translation-model" });
  const prefs = new Map([[PREF, JSON.stringify(config)]]);
  const logins = [
    { username: "profile:" + profileIdentity(config.speechProfiles[0]), password: SPEECH_KEY },
    { username: "profile:" + profileIdentity(config.translationProfiles[0]), password: TRANSLATION_KEY }
  ];
  let available = true;
  const observers = new Set<{ observe(): void }>();
  const notify = () => { for (const observer of observers) observer.observe(); };
  const findLogins = vi.fn(() => { if (!available) throw new Error("Unavailable"); return [...logins]; });
  const addLoginAsync = vi.fn(async (login: typeof logins[number]) => { logins.push(login); notify(); });
  const services = {
    prefs: { getStringPref: vi.fn((key: string, fallback: string) => prefs.get(key) ?? fallback),
      setStringPref: vi.fn((key: string, value: string) => { prefs.set(key, value); }) },
    logins: { findLogins, addLoginAsync,
      modifyLogin: (old: typeof logins[number], login: typeof logins[number]) => { logins.splice(logins.indexOf(old), 1, login); notify(); },
      removeLogin: (login: typeof logins[number]) => { logins.splice(logins.indexOf(login), 1); notify(); } },
    obs: { addObserver: vi.fn((observer: { observe(): void }) => { observers.add(observer); }),
      removeObserver: vi.fn((observer: { observe(): void }) => { observers.delete(observer); }) }
  };
  vi.stubGlobal("Services", services); vi.stubGlobal("Ci", { nsILoginInfo: {} });
  vi.stubGlobal("Cc", { "@mozilla.org/login-manager/loginInfo;1": { createInstance: () => ({
    init(_origin: string, _form: unknown, _realm: string, username: string, password: string) { Object.assign(this, { username, password }); }
  }) } });
  return { config, prefs, logins, services, findLogins, observers, notify, available: (value: boolean) => { available = value; } };
}

describe("configuration and vault snapshots", () => {
  it("enables both dictionary options for older profiles without rewriting them, and retains opt-out on reload", async () => {
    const env = environment(), settings = await import("../src/settings");
    const stored = JSON.parse(env.prefs.get(PREF)!); delete stored.dictionaryDarkMode; delete stored.expandDictionaryAudio;
    env.prefs.set(PREF, JSON.stringify(stored));
    const draft = await settings.loadConfig();
    expect(draft.dictionaryDarkMode).toBe(true); expect(draft.expandDictionaryAudio).toBe(true);
    expect(env.services.prefs.setStringPref).not.toHaveBeenCalled();
    draft.dictionaryDarkMode = false; draft.expandDictionaryAudio = false;
    await settings.saveConfig(draft);
    settings.disposeSettingsCache();
    expect(await settings.loadConfig()).toMatchObject({ dictionaryDarkMode: false, expandDictionaryAudio: false });
    expect(JSON.parse(env.prefs.get(PREF)!)).toMatchObject({ dictionaryDarkMode: false, expandDictionaryAudio: false, selectionDictionaryEnabled: false });
  });
  it("persists a route change from an older profile without touching saved voices, keys or other toggles", async () => {
    const env = environment(), settings = await import("../src/settings");
    const stored = JSON.parse(env.prefs.get(PREF)!); delete stored.selectionLocalSpeech;
    stored.speechProfiles[0].voices.en.voiceId = "custom-en";
    env.prefs.set(PREF, JSON.stringify(stored));
    expect((await settings.loadConfig()).selectionLocalSpeech).toBe(true);
    const writing = settings.setSelectionLocalSpeech(false);
    expect((await settings.loadConfig()).selectionLocalSpeech).toBe(false); await writing;
    expect(JSON.parse(env.prefs.get(PREF)!)).toEqual({ ...stored, selectionLocalSpeech: false });
    expect(env.services.logins.addLoginAsync).not.toHaveBeenCalled();
    await Promise.all([settings.setSelectionLocalSpeech(true), settings.setSelectionTranslationEnabled(false),
      settings.setSelectionLocalSpeech(false), settings.setTranslationEnabled(false)]);
    settings.disposeSettingsCache();
    expect(await settings.loadConfig()).toMatchObject({ selectionLocalSpeech: false,
      selectionTranslationEnabled: false, translationEnabled: false, fish: { key: SPEECH_KEY, referenceId: "custom-en" } });
  });

  it.each([true, false])("keeps the newer route when an older preferences window saves a draft (%s)", async initial => {
    environment();
    const settings = await import("../src/settings");
    await settings.setSelectionLocalSpeech(initial);
    const draft = await settings.loadConfig();
    draft.settingsLanguage = "en-US";
    await Promise.all([settings.setSelectionLocalSpeech(!initial), settings.saveConfig(draft, { preserveLocalSpeech: true })]);
    expect(draft.selectionLocalSpeech).toBe(initial);
    settings.disposeSettingsCache();
    expect(await settings.loadConfig()).toMatchObject({ settingsLanguage: "en-US", selectionLocalSpeech: !initial });
  });

  it("saves only the local voice flag when no other settings have ever been saved", async () => {
    const env = environment(), settings = await import("../src/settings"); env.prefs.clear();
    await settings.setSelectionLocalSpeech(false);
    expect(JSON.parse(env.prefs.get(PREF)!)).toEqual({ selectionLocalSpeech: false });
    expect(env.findLogins).not.toHaveBeenCalled();
    expect((await settings.loadConfig()).selectionLocalSpeech).toBe(false);
  });

  it("coalesces concurrent reads and avoids rereading the vault for later selections", async () => {
    const env = environment(), settings = await import("../src/settings");
    const values = await Promise.all(Array.from({ length: 30 }, () => settings.loadConfig()));
    await settings.loadConfig(); await settings.loadConfig();
    expect(env.findLogins).toHaveBeenCalledTimes(1);
    expect(values.every(value => value.translation.key === TRANSLATION_KEY)).toBe(true);
    expect(env.services.obs.addObserver).toHaveBeenCalledTimes(1);
  });

  it("returns isolated nested drafts so a caller cannot change the next reader's settings", async () => {
    environment(); const settings = await import("../src/settings");
    const first = await settings.loadConfig(), second = await settings.loadConfig();
    first.speechProfiles[0].voices.en.voiceId = "unsaved-voice";
    first.translationProfiles[0].key = "unsaved-key"; first.buffering.seconds = 10;
    first.selectionSpeechExcludedLanguages.push("en"); first.translation.key = "unsaved-projection";
    expect(second.speechProfiles[0].voices.en.voiceId).toBe("");
    expect(await settings.loadConfig()).toMatchObject({ buffering: { seconds: 120 }, translation: { key: TRANSLATION_KEY },
      selectionSpeechExcludedLanguages: ["zh"] });
  });

  it("makes saved settings and credentials visible on the next load", async () => {
    const env = environment(), settings = await import("../src/settings");
    const draft = await settings.loadConfig(); draft.translationProfiles[0].key = "replacement-key";
    draft.speechProfiles[0].voices.en.voiceId = "saved-voice"; draft.selectionTranslationEnabled = false;
    await settings.saveConfig(draft);
    expect(await settings.loadConfig()).toMatchObject({ selectionTranslationEnabled: false,
      translation: { key: "replacement-key" }, speechProfiles: [{ voices: { en: { voiceId: "saved-voice" } } }] });
    expect(env.prefs.get(PREF)).not.toContain("replacement-key");
  });

  it("detects config-editor changes and rejects invalid new schemas despite a populated cache", async () => {
    const env = environment(), settings = await import("../src/settings");
    await settings.loadConfig();
    env.config.selectionSpeechEnabled = false; env.prefs.set(PREF, JSON.stringify(env.config));
    expect((await settings.loadConfig()).selectionSpeechEnabled).toBe(false);
    env.prefs.set(PREF, '{"schemaVersion":999}');
    await expect(settings.loadConfig()).rejects.toThrow(/版本/);
    env.prefs.set(PREF, "broken JSON");
    await expect(settings.loadConfig()).rejects.toThrow(/JSON/);
  });

  it("uses vault notifications to refresh keys changed outside the plugin", async () => {
    const env = environment(), settings = await import("../src/settings");
    const draft = await settings.loadConfig(); await settings.saveConfig(draft); await settings.loadConfig();
    env.logins.find(login => login.username.includes("translation"))!.password = "outside-replacement"; env.notify();
    expect((await settings.loadConfig()).translation.key).toBe("outside-replacement");
  });

  it("discards a pending old read when a credential is deleted", async () => {
    const env = environment(), settings = await import("../src/settings");
    const stale = settings.loadConfig(); await Promise.resolve();
    const deletion = settings.removeProfileCredentials(env.config.speechProfiles[0]);
    const [loaded] = await Promise.all([stale, deletion]);
    expect(loaded.fish.key).toBe(""); expect(loaded.translation.key).toBe(TRANSLATION_KEY);
    expect((await settings.loadConfig()).fish.key).toBe("");
  });

  it("does not restore deleted keys when a Zotero 11 login query settles after deletion", async () => {
    const env = environment(), settings = await import("../src/settings");
    let resolve!: (result: typeof env.logins) => void;
    const pending = new Promise<typeof env.logins>(done => { resolve = done; });
    const search = vi.fn(async () => [...env.logins]).mockReturnValueOnce(pending);
    Object.assign(env.services.logins, { searchLoginsAsync: search });
    const snapshot = [...env.logins], stale = settings.loadConfig();
    await Promise.resolve(); expect(search).toHaveBeenCalledOnce();
    await settings.removeProfileCredentials(env.config.speechProfiles[0]);
    resolve(snapshot);
    expect(await stale).toMatchObject({ fish: { key: "" }, translation: { key: TRANSLATION_KEY } });
    expect((await settings.loadConfig()).fish.key).toBe("");
    expect(env.findLogins).not.toHaveBeenCalled();
  });

  it("waits for an asynchronous save before clearing so saved credentials cannot reappear", async () => {
    const env = environment(), settings = await import("../src/settings");
    const draft = await settings.loadConfig(); env.logins.length = 0; env.notify();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    env.services.logins.addLoginAsync.mockImplementation(async login => { started(); await held; env.logins.push(login); env.notify(); });
    const save = settings.saveConfig(draft); await entered;
    const clear = settings.clearCredentials(), reading = settings.loadConfig();
    release(); await Promise.all([save, clear]);
    expect(await reading).toMatchObject({ fish: { key: "" }, translation: { key: "" } });
    expect(env.logins).toHaveLength(0);
  });

  it("does not cache a failed vault read and immediately recovers when the vault becomes readable", async () => {
    const env = environment(), settings = await import("../src/settings"); env.available(false);
    expect((await settings.loadConfig()).translation.key).toBe(""); expect(settings.credentialWarning).toContain("不可用");
    env.available(true);
    expect((await settings.loadConfig()).translation.key).toBe(TRANSLATION_KEY); expect(settings.credentialWarning).toBe("");
  });

  it("invalidates cached secrets even when clearing the unavailable vault fails", async () => {
    const env = environment(), settings = await import("../src/settings"); await settings.loadConfig(); env.available(false);
    await expect(settings.clearCredentials()).rejects.toThrow(/无法确认/);
    expect(await settings.loadConfig()).toMatchObject({ fish: { key: "" }, translation: { key: "" } });
  });

  it("keeps session-only keys through unrelated vault notifications and still reports their lifetime", async () => {
    const env = environment(), settings = await import("../src/settings"), draft = await settings.loadConfig();
    env.available(false); await settings.saveConfig(draft); env.notify();
    expect(await settings.loadConfig()).toMatchObject({ fish: { key: SPEECH_KEY }, translation: { key: TRANSLATION_KEY } });
    expect(settings.credentialWarning).toContain("本次");
  });

  it("releases the observer and can register it again after a plugin restart", async () => {
    const env = environment(), settings = await import("../src/settings"); await settings.loadConfig();
    settings.disposeSettingsCache(); expect(env.observers.size).toBe(0);
    await settings.loadConfig(); expect(env.observers.size).toBe(1);
    expect(env.services.obs.addObserver).toHaveBeenCalledTimes(2); expect(env.findLogins).toHaveBeenCalledTimes(2);
  });

  it("cancels an old load during unload instead of recreating the disposed snapshots", async () => {
    const env = environment(), settings = await import("../src/settings");
    const stale = settings.loadConfig(); await Promise.resolve(); settings.disposeSettingsCache();
    await expect(stale).rejects.toThrow(/卸载/); expect(env.observers.size).toBe(0);
    expect((await settings.loadConfig()).translation.key).toBe(TRANSLATION_KEY);
    expect(env.observers.size).toBe(1);
  });
});

it("case-request-limits — concurrent settings drafts and vault invalidations never leak edits into subsequent loads", async () => {
  const env = environment(), settings = await import("../src/settings");
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 12 }), async invalidate => {
    for (const [i, change] of invalidate.entries()) {
      if (change) { env.logins[1].password = "changed-" + i; env.notify(); }
      const [draft, other] = await Promise.all([settings.loadConfig(), settings.loadConfig()]);
      draft.translationProfiles[0].key = "draft";
      expect(other.translationProfiles[0].key).toBe(env.logins[1].password);
      expect((await settings.loadConfig()).translation.key).toBe(env.logins[1].password);
    }
  }), cases(20));
});

it("autosaving unrelated preferences respects the latest toolbar state and a cleared vault", async () => {
  const env = environment(), settings = await import("../src/settings");
  const baseline = await settings.loadConfig(), draft = structuredClone(baseline);
  draft.speechProfiles[0].name = "new label";
  const op = vi.spyOn(env.services.logins, "modifyLogin");
  await settings.setTranslationEnabled(false);
  await settings.setSelectionSpeechEnabled(false);
  await settings.saveConfig(draft, { baseline, preserveLocalSpeech: true });
  expect(op).not.toHaveBeenCalled();
  expect(await settings.loadConfig()).toMatchObject({ translationEnabled: false, selectionSpeechEnabled: false });
  await settings.clearCredentials();
  expect(env.logins).toHaveLength(0);
  await settings.saveConfig(draft, { baseline, preserveLocalSpeech: true });
  expect(env.logins).toHaveLength(0);
  expect(await settings.loadConfig()).toMatchObject({ fish: { key: "" }, translation: { key: "" } });
  expect(env.prefs.get(PREF)).not.toContain(SPEECH_KEY);
});
