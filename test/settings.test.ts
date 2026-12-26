import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

function environment(available: boolean) {
  const prefs = new Map<string, string>();
  const logins: any[] = [];
  vi.stubGlobal("Services", {
    prefs: { getStringPref: (k: string, fallback: string) => prefs.get(k) ?? fallback, setStringPref: (k: string, value: string) => prefs.set(k, value) },
    logins: {
      findLogins: () => { if (!available) throw new Error("Unavailable"); return logins; },
      addLoginAsync: async (login: any) => { logins.push(login); },
      modifyLogin: (old: any, login: any) => { logins.splice(logins.indexOf(old), 1, login); },
      removeLogin: (old: any) => { logins.splice(logins.indexOf(old), 1); }
    }
  });
  vi.stubGlobal("Ci", { nsILoginInfo: {} });
  vi.stubGlobal("Cc", { "@mozilla.org/login-manager/loginInfo;1": {
    createInstance: () => ({ init(origin: string, _form: unknown, realm: string, username: string, password: string) {
      Object.assign(this, { origin, realm, username, password });
    } })
  } });
  return { prefs, logins };
}
const config = {
  fish: { key: "test-fish-secret", model: "explicit-model", referenceId: "voice" },
  translation: { key: "test-translation-secret", baseUrl: "https://translate.example/v1", model: "custom" }, consented: true
};

describe("device-local credentials", () => {
  it("persists independent toolbar switches without losing concurrent updates", async () => {
    environment(true);
    const settings = await import("../src/settings");
    await settings.saveConfig(config);
    await Promise.all([settings.setTranslationEnabled(false), settings.setSelectionTranslationEnabled(false), settings.setSelectionSpeechEnabled(false)]);
    expect(await settings.loadConfig()).toMatchObject({ translationEnabled: false, selectionTranslationEnabled: false, selectionSpeechEnabled: false });
    await settings.setSelectionTranslationEnabled(true);
    expect(await settings.loadConfig()).toMatchObject({ translationEnabled: false, selectionTranslationEnabled: true });
  });
  it("allows pronunciation with a configured speech service and no translator", async () => {
    environment(true);
    const settings = await import("../src/settings"), { upgradeConfig } = await import("../src/profiles");
    const current = upgradeConfig(config); current.translationProfiles = []; current.activeTranslationProfileId = "";
    expect(() => settings.requireSpeechConfigured(current)).not.toThrow();
    expect(() => settings.requireTranslationConfigured(current)).toThrow(/翻译/);
    current.consented = false; expect(() => settings.requireSpeechConfigured(current)).toThrow(/发送范围/);
  });
  it("keeps selection off when loading an older profile with the shared translation switch disabled", async () => {
    const { prefs } = environment(true);
    const settings = await import("../src/settings"), { upgradeConfig } = await import("../src/profiles");
    const stored = upgradeConfig(config) as any; delete stored.selectionTranslationEnabled; stored.translationEnabled = false;
    prefs.set("extensions.listening4reading.config", JSON.stringify(stored));
    expect((await settings.loadConfig()).selectionTranslationEnabled).toBe(false);
  });
  it("allows selection translation with no speech profile and still requires translation consent", async () => {
    environment(true);
    const settings = await import("../src/settings"), { upgradeConfig } = await import("../src/profiles");
    const current = upgradeConfig(config); current.speechProfiles = []; current.activeSpeechProfileId = "";
    expect(() => settings.requireTranslationConfigured(current)).not.toThrow();
    expect(() => settings.requireConfigured(current, "en")).toThrow(/语音/);
    current.consented = false;
    expect(() => settings.requireTranslationConfigured(current)).toThrow(/发送范围/);
  });
  it("persists per-profile target and normalized excluded languages without requiring new credentials", async () => {
    environment(true);
    const settings = await import("../src/settings"), { upgradeConfig } = await import("../src/profiles");
    const current = upgradeConfig(config);
    Object.assign(current.translationProfiles[0], { targetLanguage: "zh_hant", excludedLanguages: ["zh-CN", "Chinese", "ja"], glossMode: "phrase" });
    await settings.saveConfig(current);
    const loaded = await settings.loadConfig();
    expect(loaded.translationProfiles[0]).toMatchObject({ targetLanguage: "zh-Hant", excludedLanguages: ["ja", "zh"], glossMode: "phrase", key: config.translation.key });
    expect(loaded.translation.targetLanguage).toBe("zh-Hant"); expect(loaded.translation.glossMode).toBe("phrase");
  });
  it("allows excluded-language listening without a configured translator but still validates eligible documents", async () => {
    environment(true);
    const settings = await import("../src/settings"), { upgradeConfig } = await import("../src/profiles");
    const current = upgradeConfig(config); current.translationProfiles[0].excludedLanguages = ["zh"];
    current.translationProfiles[0].key = ""; current.translationProfiles[0].baseUrl = ""; current.translationProfiles[0].model = "";
    expect(() => settings.requireConfigured(current, "Chinese")).not.toThrow();
    expect(() => settings.requireConfigured(current, "en")).toThrow(/翻译/);
    expect(() => settings.requireConfigured(current, "")).toThrow(/翻译/);
  });
  it("stores only non-secret configuration in prefs and reloads keys from the login manager", async () => {
    const { prefs, logins } = environment(true);
    const settings = await import("../src/settings");
    await settings.saveConfig(config);
    expect(logins).toHaveLength(2);
    expect([...prefs.values()].join("")).not.toContain("secret");
    vi.resetModules();
    expect(await (await import("../src/settings")).loadConfig()).toMatchObject(config);
  });
  it("falls back to session-only storage, never plaintext prefs", async () => {
    const { prefs } = environment(false);
    const settings = await import("../src/settings");
    await settings.saveConfig(config);
    expect((await settings.loadConfig()).fish.key).toBe(config.fish.key);
    expect(settings.credentialWarning).toContain("本次");
    expect([...prefs.values()].join("")).not.toContain("secret");
    vi.resetModules();
    expect((await (await import("../src/settings")).loadConfig()).fish.key).toBe("");
  });
  it("never loads a translation key saved for a different API endpoint", async () => {
    const { prefs } = environment(true);
    const settings = await import("../src/settings");
    await settings.saveConfig(config);
    const [key, value] = [...prefs.entries()][0];
    const stored = JSON.parse(value);
    stored.translationProfiles[0].baseUrl = "https://another-provider.example/v1";
    prefs.set(key, JSON.stringify(stored));
    vi.resetModules();
    expect((await (await import("../src/settings")).loadConfig()).translation.key).toBe("");
  });
  it("does not report a successful credential deletion when the vault is unavailable", async () => {
    environment(false);
    const settings = await import("../src/settings");
    await expect(settings.clearCredentials()).rejects.toThrow();
  });
  it("migrates legacy preferences and endpoint-bound keys without losing the saved voice", async () => {
    const { prefs, logins } = environment(true);
    prefs.set("extensions.listening4reading.config", JSON.stringify({ ...config, fish: { ...config.fish, key: undefined }, translation: { ...config.translation, key: undefined } }));
    logins.push({ username: "fish", password: config.fish.key }, { username: "translation:https://translate.example/v1/chat/completions", password: config.translation.key });
    const settings = await import("../src/settings");
    const migrated = await settings.loadConfig();
    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.speechProfiles[0].voices.en.voiceId).toBe("voice");
    expect(migrated.translation.key).toBe(config.translation.key);
    expect([...prefs.values()].join("")).not.toContain("secret");
  });
  it("rejects unknown schemas instead of overwriting them", async () => {
    const { prefs } = environment(true);
    prefs.set("extensions.listening4reading.config", '{"schemaVersion":999}');
    const settings = await import("../src/settings");
    await expect(settings.loadConfig()).rejects.toThrow(/version|版本/i);
    expect(prefs.get("extensions.listening4reading.config")).toBe('{"schemaVersion":999}');
  });
  it("allows listening without translation credentials only when translation is disabled", async () => {
    environment(true);
    const settings = await import("../src/settings");
    const { upgradeConfig } = await import("../src/profiles");
    const current = upgradeConfig(config);
    current.translationEnabled = false; current.translationProfiles[0].key = "";
    expect(() => settings.requireConfigured(current)).not.toThrow();
    current.translationEnabled = true;
    expect(() => settings.requireConfigured(current)).toThrow();
  });
  it("cannot reuse a loaded key after changing a profile endpoint", async () => {
    environment(true);
    const settings = await import("../src/settings");
    await settings.saveConfig(config);
    const loaded = await settings.loadConfig();
    loaded.translationProfiles[0].baseUrl = "https://new.example/v1";
    await expect(settings.saveConfig(loaded)).rejects.toThrow(/地址|endpoint/i);
  });
  it("leaves the original legacy record intact if committing the migrated preference fails", async () => {
    const { prefs, logins } = environment(true);
    const legacy = JSON.stringify({ fish: { model: "legacy-model", referenceId: "old-voice" }, consented: true });
    prefs.set("extensions.listening4reading.config", legacy);
    logins.push({ username: "fish", password: config.fish.key });
    const original = Services.prefs.setStringPref;
    Services.prefs.setStringPref = () => { throw new Error("Disk write failed"); };
    const settings = await import("../src/settings");
    await expect(settings.loadConfig()).rejects.toThrow("Disk write failed");
    expect(prefs.get("extensions.listening4reading.config")).toBe(legacy);
    Services.prefs.setStringPref = original;
    expect((await settings.loadConfig()).fish).toMatchObject({ key: config.fish.key, referenceId: "old-voice" });
  });
  it("deletes only the selected profile credential", async () => {
    const { logins } = environment(true);
    const settings = await import("../src/settings");
    await settings.saveConfig(config); const current = await settings.loadConfig();
    await settings.removeProfileCredentials(current.speechProfiles[0]);
    expect(logins).toHaveLength(1); expect((await settings.loadConfig()).translation.key).toBe(config.translation.key);
    expect((await settings.loadConfig()).fish.key).toBe("");
  });
  it("does not commit legacy migration while the vault is temporarily unreadable", async () => {
    const { prefs, logins } = environment(false);
    const legacy = JSON.stringify({ fish: { model: "old", referenceId: "voice" } });
    prefs.set("extensions.listening4reading.config", legacy);
    const key = ["legacy", "vault", "fixture"].join("-");
    logins.push({ username: "fish", password: key });
    const settings = await import("../src/settings");
    await settings.loadConfig();
    expect(prefs.get("extensions.listening4reading.config")).toBe(legacy);
    Services.logins.findLogins = () => logins;
    expect((await settings.loadConfig()).fish.key).toBe(key);
  });
});

it("0.1.1/2 0.1.1/3 — legacy voice choices and local secrets survive migration and independent switch edits", async () => {
  const settings = await import("../src/settings"), { fc, cases } = await import("./properties");
  await fc.assert(fc.asyncProperty(fc.nat(9999), fc.boolean(), fc.boolean(), async (id, speech, translation) => {
    settings.disposeSettingsCache();
    const { prefs, logins } = environment(true), referenceId = id ? "voice-" + id : "";
    prefs.set("extensions.listening4reading.config", JSON.stringify({ fish: { model: "fish", referenceId },
      translation: { baseUrl: config.translation.baseUrl, model: "translation" }, consented: true }));
    logins.push({ username: "fish", password: config.fish.key + id },
      { username: "translation:https://translate.example/v1/chat/completions", password: config.translation.key + id });
    const migrated = await settings.loadConfig();
    expect(migrated.speechProfiles[0].voices.en.voiceId).toBe(referenceId);
    await Promise.all([settings.setTranslationEnabled(translation), settings.setSelectionSpeechEnabled(speech)]);
    settings.disposeSettingsCache();
    expect(await settings.loadConfig()).toMatchObject({ schemaVersion: 2, translationEnabled: translation, selectionSpeechEnabled: speech,
      fish: { referenceId, key: config.fish.key + id }, translation: { key: config.translation.key + id } });
    expect([...prefs.values()].join("")).not.toContain("secret");
  }), cases(20));
});

it("uses Zotero 11 async login manager APIs when synchronous methods are removed", async () => {
  const settings = await import("../src/settings");
  settings.disposeSettingsCache();
  const { logins } = environment(true);
  Services.logins = {
    findLogins: () => { throw new Error("findLogins removed in Zotero 11"); },
    searchLoginsAsync: async (matchData: { origin: string; httpRealm: string }) => {
      expect(matchData).toEqual({ origin: "https://listening4reading.invalid", httpRealm: "Listening4Reading API keys" });
      return [...logins];
    },
    addLoginAsync: async (login: any) => { logins.push(login); },
    modifyLoginAsync: async (old: any, login: any) => { logins.splice(logins.indexOf(old), 1, login); },
    removeLoginAsync: async (old: any) => { logins.splice(logins.indexOf(old), 1); }
  };
  await settings.saveConfig(config);
  expect(logins).toHaveLength(2);
  settings.disposeSettingsCache();
  expect((await settings.loadConfig()).fish.key).toBe(config.fish.key);
  await settings.saveConfig({ ...config, fish: { ...config.fish, key: "updated-zotero11-key" } });
  settings.disposeSettingsCache();
  expect((await settings.loadConfig()).fish.key).toBe("updated-zotero11-key");
  await settings.clearCredentials();
  expect(logins).toHaveLength(0);
});
