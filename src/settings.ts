// SPDX-License-Identifier: AGPL-3.0-only
import { chatEndpoint } from "./http";
import { activeSpeech, activeTranslation, defaultConfig, profileIdentity, projectConfig, upgradeConfig, translationEnabledForLanguage } from "./profiles";
import { validateShortcuts } from "./shortcuts";
import type { Config, ProfileConfig, SpeechProfile, TranslationProfile } from "./types";

const PREF = "extensions.listening4reading.config";
const ORIGIN = "https://listening4reading.invalid";
const REALM = "Listening4Reading API keys";
const sessionKeys = new Map<string, string>();
const sessionOnlyKeys = new Set<string>();
export let credentialWarning = "";

let revision = 0;
let lifetime = 0;
// A delayed login query belongs only to the read that started it. An invalidated
// read must never repopulate the next settings snapshot with obsolete credentials.
interface VaultRead { keys?: Map<string, string>; warning: string }
interface Snapshot { config: ProfileConfig; warning: string }
interface ConfigRead { raw: string; revision: number; promise: Promise<Snapshot> }
let cached: (Snapshot & { raw: string; revision: number }) | undefined;
let reading: ConfigRead | undefined;
let mutationWrite: Promise<void> = Promise.resolve();
let observingLogins = false;
function invalidateSettings(): void { revision++; cached = undefined; reading = undefined; }
const loginObserver = { observe() {
  // Explicit session-only keys survive unrelated vault notifications.
  for (const name of sessionKeys.keys()) if (!sessionOnlyKeys.has(name)) sessionKeys.delete(name);
  invalidateSettings();
} };
function observeLogins(): void {
  if (!observingLogins && Services.obs?.addObserver) {
    Services.obs.addObserver(loginObserver, "passwordmgr-storage-changed"); observingLogins = true;
  }
}
/** Release the observer and credential snapshots when the plugin is unloaded. */
export function disposeSettingsCache(): void {
  if (observingLogins) Services.obs.removeObserver(loginObserver, "passwordmgr-storage-changed");
  observingLogins = false; lifetime++; invalidateSettings(); sessionKeys.clear(); sessionOnlyKeys.clear(); credentialWarning = "";
}
function mutate(action: () => Promise<void>): Promise<void> {
  const activeLifetime = lifetime;
  const write = mutationWrite.then(async () => {
    invalidateSettings();
    try { await action(); } finally {
      invalidateSettings();
      if (activeLifetime !== lifetime) { sessionKeys.clear(); sessionOnlyKeys.clear(); credentialWarning = ""; }
    }
  });
  mutationWrite = write.catch(() => {}); return write;
}

type Profile = SpeechProfile | TranslationProfile;
const keyName = (profile: Profile) => "profile:" + profileIdentity(profile);
async function findStoredLogins(): Promise<any[]> {
  if (typeof Services.logins.searchLoginsAsync === "function") {
    return await Services.logins.searchLoginsAsync({ origin: ORIGIN, httpRealm: REALM });
  }
  return Services.logins.findLogins(ORIGIN, null, REALM);
}
async function modifyStoredLogin(oldLogin: any, newLogin: any): Promise<void> {
  if (typeof Services.logins.modifyLoginAsync === "function") {
    await Services.logins.modifyLoginAsync(oldLogin, newLogin);
  } else {
    Services.logins.modifyLogin(oldLogin, newLogin);
  }
}
async function removeStoredLogin(login: any): Promise<void> {
  if (typeof Services.logins.removeLoginAsync === "function") {
    await Services.logins.removeLoginAsync(login);
  } else {
    Services.logins.removeLogin(login);
  }
}
async function getKey(name: string, vault: VaultRead): Promise<string> {
  if (sessionKeys.has(name)) {
    if (sessionOnlyKeys.has(name)) vault.warning = "登录管理器不可用：密钥仅在本次 Zotero 会话中保存。";
    return sessionKeys.get(name)!;
  }
  try {
    vault.keys ??= new Map((await findStoredLogins()).map(login => [login.username, login.password]));
    return vault.keys.get(name) || "";
  }
  catch { vault.warning = "登录管理器不可用：密钥仅在本次 Zotero 会话中保存。"; return ""; }
}
async function putKey(name: string, key: string): Promise<void> {
  if (!key) return;
  sessionKeys.set(name, key);
  try {
    const old = (await findStoredLogins()).find((login: any) => login.username === name);
    const login = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
    login.init(ORIGIN, null, REALM, name, key, "", "");
    if (old) await modifyStoredLogin(old, login);
    else await Services.logins.addLoginAsync(login);
    sessionOnlyKeys.delete(name);
  } catch { sessionOnlyKeys.add(name); credentialWarning = "登录管理器不可用：密钥仅在本次 Zotero 会话中保存，不会写入明文配置。"; }
}
function storedText(): string { return Services.prefs.getStringPref(PREF, "{}"); }
function readStored(raw = storedText()): any {
  try { return JSON.parse(raw); }
  catch { throw new Error("本机配置 JSON 无效，已保留原值，请先修复而非覆盖。"); }
}
// Metadata needs only the saved UI language. Never open the login manager
// or migrate a legacy configuration just to display it in the add-ons list.
export function watchSettingsLanguage(apply: (value?: string) => void): () => void {
  const observer = { observe() {
    let language: string | undefined;
    try { language = readStored()?.settingsLanguage; }
    catch { /* Keep invalid settings intact and follow Zotero for now. */ }
    apply(language);
  } };
  observer.observe();
  Services.prefs.addObserver(PREF, observer);
  return () => Services.prefs.removeObserver(PREF, observer);
}

function profiles(config: ProfileConfig): Profile[] { return [...config.speechProfiles, ...config.translationProfiles]; }
function validate(config: ProfileConfig): void {
  if (config.schemaVersion !== 2) throw new Error("不支持的配置版本。");
  if (!Array.isArray(config.speechProfiles) || !Array.isArray(config.translationProfiles)) throw new Error("配置列表无效。");
  const ids = new Set<string>();
  for (const profile of profiles(config)) {
    if (!profile.id || ids.has(profile.id) || typeof profile.name !== "string" || !profile.name.trim()) throw new Error("配置 ID 或名称无效／重复。");
    ids.add(profile.id);
    if (profile.baseUrl) profileIdentity(profile);
    if ("protocol" in profile && !["fish", "openai-realtime", "openai-speech", "index"].includes(profile.protocol)) throw new Error("未知语音协议。");
  }
  validateShortcuts(config.shortcuts);
  for (const field of ["audioConcurrency", "translationConcurrency"] as const) {
    if (!Number.isInteger(config.buffering[field]) || config.buffering[field] < 1 || config.buffering[field] > 8) throw new Error("并发必须为 1–8 的整数。");
  }
  if (!Number.isFinite(config.buffering.seconds) || config.buffering.seconds < 10 || config.buffering.seconds > 600
    || !Number.isFinite(config.buffering.bytes) || config.buffering.bytes < 1024 * 1024 || config.buffering.bytes > 128 * 1024 * 1024) throw new Error("预加载预算无效。");
}
export async function loadConfig(): Promise<ProfileConfig> {
  observeLogins();
  const activeLifetime = lifetime;
  for (;;) {
    const barrier = mutationWrite; await barrier;
    if (activeLifetime !== lifetime) throw new Error("插件已卸载，设置读取已取消。");
    if (barrier !== mutationWrite) continue;
    // A cheap string comparison also catches config-editor writes outside this module.
    const raw = storedText(), epoch = revision;
    if (cached?.raw === raw && cached.revision === epoch) {
      credentialWarning = cached.warning; return structuredClone(cached.config);
    }
    let job = reading;
    if (!job || job.raw !== raw || job.revision !== epoch) {
      job = { raw, revision: epoch, promise: readConfig(raw) };
      reading = job;
    }
    let snapshot: Snapshot;
    try { snapshot = await job.promise; }
    catch (error) { if (raw !== storedText()) continue; throw error; }
    finally { if (reading === job) reading = undefined; }
    if (activeLifetime !== lifetime) throw new Error("插件已卸载，设置读取已取消。");
    if (epoch !== revision || barrier !== mutationWrite || raw !== storedText()) continue;
    // A failed vault read must be tried again on the next load so transient outages recover.
    if (!snapshot.warning) cached = { ...snapshot, raw, revision: epoch };
    credentialWarning = snapshot.warning; return structuredClone(snapshot.config);
  }
}
async function readConfig(raw: string): Promise<Snapshot> {
  const vault: VaultRead = { warning: "" }, epoch = revision;
  const stored = readStored(raw);
  if (stored.schemaVersion != null && stored.schemaVersion !== 2) throw new Error("不支持的配置版本，未覆盖本机设置。");
  if (stored.schemaVersion === 2) {
    const config = { ...defaultConfig(), ...stored,
      selectionTranslationEnabled: stored.selectionTranslationEnabled ?? (stored.translationEnabled !== false) } as ProfileConfig;
    validate(config);
    for (const profile of profiles(config)) {
      profile.key = profile.baseUrl ? await getKey(keyName(profile), vault) : "";
      profile.keyEndpoint = profile.baseUrl ? profileIdentity(profile) : undefined;
    }
    return { config: projectConfig(config), warning: vault.warning };
  }
  const legacy: Config = {
    translationEnabled: stored.translationEnabled, selectionTranslationEnabled: stored.selectionTranslationEnabled,
    selectionSpeechEnabled: stored.selectionSpeechEnabled, selectionLocalSpeech: stored.selectionLocalSpeech,
    selectionDictionaryEnabled: stored.selectionDictionaryEnabled, dictionaryDarkMode: stored.dictionaryDarkMode,
    expandDictionaryAudio: stored.expandDictionaryAudio, pronunciationDictionary: stored.pronunciationDictionary,
    fish: { key: await getKey("fish", vault), model: stored.fish?.model || "", referenceId: stored.fish?.referenceId || "" },
    translation: { key: stored.translation?.baseUrl ? await getKey("translation:" + chatEndpoint(stored.translation.baseUrl), vault) : "",
      baseUrl: stored.translation?.baseUrl || "", model: stored.translation?.model || "" }, consented: stored.consented === true };
  const config = upgradeConfig(legacy);
  // Only migrate an actual legacy record; merely opening settings does not write prefs.
  if ((stored.fish || stored.translation) && !vault.warning && epoch === revision && raw === storedText()) {
    await saveConfig(config); vault.warning = credentialWarning;
  }
  for (const profile of profiles(config)) profile.keyEndpoint = profile.baseUrl ? profileIdentity(profile) : undefined;
  return { config, warning: vault.warning };
}
export async function saveConfig(value: Config, { preserveLocalSpeech = false, baseline }: {
  preserveLocalSpeech?: boolean; baseline?: ProfileConfig;
} = {}): Promise<void> {
  // Take the caller's draft now, before any preceding asynchronous write finishes.
  const config = upgradeConfig(value);
  return mutate(async () => {
    const stored = readStored();
    if (stored.schemaVersion != null && stored.schemaVersion !== 2) throw new Error("不支持的配置版本，未覆盖本机设置。");
    // A draft open in another window may predate the last immediate switch.
    // Resolve this under the write barrier, after all earlier toggles.
    if (preserveLocalSpeech) config.selectionLocalSpeech = stored.selectionLocalSpeech ?? config.selectionLocalSpeech;
    if (baseline) {
      // Do not revert toolbar switches changed since this pane opened.
      for (const flag of ["translationEnabled", "selectionTranslationEnabled", "selectionSpeechEnabled"] as const) {
        if (config[flag] === baseline[flag] && typeof stored[flag] === "boolean") config[flag] = stored[flag];
      }
    }
    validate(config);
    credentialWarning = "";
    for (const profile of profiles(config)) {
      if (profile.key && profile.keyEndpoint && profileIdentity(profile) !== profile.keyEndpoint) throw new Error("接口地址改变后请重新明确填写密钥，不能沿用原接口凭据。");
    }
    const serializable = JSON.parse(JSON.stringify(config));
    delete serializable.fish; delete serializable.translation;
    for (const profile of [...serializable.speechProfiles, ...serializable.translationProfiles]) { delete profile.key; delete profile.keyEndpoint; }
    // Stage every credential before the single preference commit, leaving legacy data intact on failure.
    for (const profile of profiles(config)) {
      if (!profile.baseUrl || !profile.key) continue;
      const name = keyName(profile);
      // Editing a display setting must not rewrite or resurrect saved logins.
      if (baseline && profiles(baseline).some(p => p.id === profile.id && p.baseUrl && keyName(p) === name && p.key === profile.key)) continue;
      await putKey(name, profile.key);
    }
    Services.prefs.setStringPref(PREF, JSON.stringify(serializable));
  });
}
// Apply just one saved flag inside the same write barrier as full saves.
// Never persist an open preferences draft or rewrite credentials for a toggle.
function setToggle(field: "translationEnabled" | "selectionTranslationEnabled" | "selectionSpeechEnabled" | "selectionLocalSpeech", enabled: boolean): Promise<void> {
  return mutate(async () => {
    const stored = readStored();
    if (!stored || typeof stored !== "object" || Array.isArray(stored)
      || stored.schemaVersion != null && stored.schemaVersion !== 2) throw new Error("不支持的配置版本，未覆盖本机设置。");
    if (stored.schemaVersion === 2) validate({ ...defaultConfig(), ...stored });
    // Preserve the historical independent selection setting on its first write.
    if (field === "translationEnabled") stored.selectionTranslationEnabled ??= stored.translationEnabled !== false;
    Services.prefs.setStringPref(PREF, JSON.stringify({ ...stored, [field]: enabled }));
  });
}
export const setTranslationEnabled = (enabled: boolean): Promise<void> => setToggle("translationEnabled", enabled);
export const setSelectionTranslationEnabled = (enabled: boolean): Promise<void> => setToggle("selectionTranslationEnabled", enabled);
export const setSelectionLocalSpeech = (enabled: boolean): Promise<void> => setToggle("selectionLocalSpeech", enabled);
export const setSelectionSpeechEnabled = (enabled: boolean): Promise<void> => setToggle("selectionSpeechEnabled", enabled);
export async function removeProfileCredentials(profile: Profile): Promise<void> {
  const name = keyName(profile);
  return mutate(async () => {
    sessionKeys.delete(name); sessionOnlyKeys.delete(name);
    try {
      for (const login of await findStoredLogins()) if (login.username === name) await removeStoredLogin(login);
    } catch { throw new Error("本次会话密钥已清除，但无法确认登录管理器中的密钥已删除。"); }
  });
}
export async function clearCredentials(): Promise<void> {
  return mutate(async () => {
    sessionKeys.clear(); sessionOnlyKeys.clear();
    try { for (const login of await findStoredLogins()) await removeStoredLogin(login); }
    catch { throw new Error("本次会话密钥已清除，但登录管理器不可用，无法确认持久密钥已删除。"); }
  });
}
function requireService(config: ProfileConfig, service: "speech" | "translation"): void {
  if (!config.consented) throw new Error("请先在设置中确认服务发送范围。");
  const speech = service === "speech", profile = speech ? activeSpeech(config) : activeTranslation(config);
  if (!profile.key || !profile.model || !profile.baseUrl) throw new Error(speech
    ? "请先配置语音服务的密钥／令牌、地址与模型。" : "请先配置翻译接口、密钥与模型，或关闭翻译。");
  if (speech) profileIdentity(profile);
  else chatEndpoint(profile.baseUrl);
}
export function requireConfigured(value: Config, sourceLanguage = ""): void {
  const config = upgradeConfig(value);
  requireService(config, "speech");
  if (translationEnabledForLanguage(config, sourceLanguage)) requireService(config, "translation");
}
export const requireSpeechConfigured = (value: Config) => requireService(upgradeConfig(value), "speech");
export const requireTranslationConfigured = (value: Config) => requireService(upgradeConfig(value), "translation");
