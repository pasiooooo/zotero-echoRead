// SPDX-License-Identifier: AGPL-3.0-only
import { preferredPhrases } from "./gloss-units";
import { apiRoot } from "./http";
import type { Config, GlossMode, ProfileConfig, SpeechProfile, TranslationProfile, Voice } from "./types";

export const DEFAULT_SHORTCUTS = { toggle: "Alt+R", previous: "[", repeat: "'", next: "]", stop: "Escape" };
export const DEFAULT_BUFFERING = { audioConcurrency: 2, translationConcurrency: 2, seconds: 120, bytes: 32 * 1024 * 1024 };
const names: Record<string, string> = { english: "en", chinese: "zh", 中文: "zh", 汉语: "zh", 英语: "en", japanese: "ja", 日本語: "ja", spanish: "es", arabic: "ar", german: "de", french: "fr", multilingual: "mul" };
export function languageCode(value: string): string | undefined {
  const text = value?.trim().toLowerCase();
  if (Object.hasOwn(names, text)) return names[text];
  if (!/^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/.test(text || "")) return;
  try { return new Intl.Locale(text.replace(/_/g, "-")).language; } catch { return; }
}
export function translationTargetLanguage(value?: string): string {
  const text = value == null || value === "" ? "zh" : typeof value === "string" ? value.trim() || "zh" : "";
  if (Object.hasOwn(names, text.toLowerCase())) return names[text.toLowerCase()];
  if (/^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i.test(text)) {
    try { return new Intl.Locale(text.replace(/_/g, "-")).toString(); } catch {}
  }
  throw new Error("目标语言应为语言代码，如 zh、en、ja、zh-Hant。");
}
export function isSimplifiedChinese(language: string): boolean {
  try {
    const locale = new Intl.Locale(language.replace(/_/g, "-"));
    return locale.language === "zh" && locale.script !== "Hant" && !["TW", "HK", "MO"].includes(locale.region || "");
  } catch { return language.toLowerCase() === "zh"; }
}
function excludedLanguages(values: string[] | undefined, speech: boolean): string[] {
  if (values === undefined) return ["zh"];
  const label = speech ? "不发音的语言" : "排除语言", example = speech ? "zh、ja" : "zh、en";
  if (!Array.isArray(values) || values.some(value => typeof value !== "string")) {
    throw new Error(label + "应为语言代码列表，如 " + example + "。");
  }
  const codes = new Set<string>();
  for (const value of values) {
    if (!value.trim()) continue;
    const code = languageCode(value);
    if (!code) throw new Error(label + "应为语言代码，如 " + example + "；多个语言用逗号分隔。");
    codes.add(code);
  }
  return codes.size || speech ? [...codes].sort() : ["zh"];
}
export const normalizeExcludedLanguages = (values?: string[]) => excludedLanguages(values, false);
/** An empty pronunciation exclusion list means speak every language. */
export const normalizeSpeechExcludedLanguages = (values?: string[]) => excludedLanguages(values, true);
const CJK_LANGUAGES = new Set(["zh", "ja", "ko"]);
/** Infers the language of selected text from its script, falling back to the document language. */
export function selectionTextLanguage(text: string, documentLanguage: string): string | undefined {
  const count = (pattern: RegExp) => text.match(pattern)?.length || 0;
  const kana = count(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu), hangul = count(/\p{Script=Hangul}/gu);
  const han = count(/\p{Script=Han}/gu), latin = count(/\p{Script=Latin}/gu);
  const documentCode = languageCode(documentLanguage);
  if (kana && kana + han >= latin) return "ja";
  if (hangul && hangul >= latin) return "ko";
  if (han && han >= latin) return documentCode === "ja" ? "ja" : "zh";
  // Latin words quoted in a Chinese, Japanese or Korean paper are not in the document language.
  if (latin && documentCode && CJK_LANGUAGES.has(documentCode)) return;
  return documentCode;
}
export function selectionSpeechEnabledForText(config: ProfileConfig, text: string, documentLanguage: string): boolean {
  const language = selectionTextLanguage(text, documentLanguage);
  return config.selectionSpeechEnabled && !(language && normalizeSpeechExcludedLanguages(config.selectionSpeechExcludedLanguages).includes(language));
}
export function translationGlossMode(value?: string): GlossMode {
  if (value === undefined || value === "" || value === "word") return "word";
  if (value === "phrase") return "phrase";
  throw new Error("词义模式应为单个词或允许词组。");
}
export function translationExcludedForLanguage(config: ProfileConfig, metadata: string): boolean {
  const source = languageCode(metadata);
  const profile = config.translationProfiles.find(p => p.id === config.activeTranslationProfileId);
  return !!source && normalizeExcludedLanguages(profile?.excludedLanguages).includes(source);
}
export function translationEnabledForLanguage(config: ProfileConfig, metadata: string): boolean {
  return config.translationEnabled && !translationExcludedForLanguage(config, metadata);
}
export function selectionTranslationEnabledForLanguage(config: ProfileConfig, metadata: string): boolean {
  return config.selectionTranslationEnabled && !translationExcludedForLanguage(config, metadata);
}
export function newSpeechProfile(id: string = crypto.randomUUID()): SpeechProfile {
  return { id, name: "Fish Audio", protocol: "fish", baseUrl: "https://api.fish.audio", key: "", model: "",
    defaultLanguage: "en", voices: { en: { voiceId: "", repeatVoiceIds: [] }, zh: { voiceId: "", repeatVoiceIds: [] } }, voiceCatalog: [], randomRepeat: true };
}
export function defaultConfig(): ProfileConfig {
  return { schemaVersion: 2, speechProfiles: [newSpeechProfile("legacy-fish")],
    translationProfiles: [{ id: "legacy-translation", name: "上下文翻译", baseUrl: "", model: "", key: "", targetLanguage: "zh", excludedLanguages: ["zh"], glossMode: "word" }],
    activeSpeechProfileId: "legacy-fish", activeTranslationProfileId: "legacy-translation", translationEnabled: true, selectionTranslationEnabled: true, selectionSpeechEnabled: true,
    smoothPlayback: true, selectionLocalSpeech: true, selectionDictionaryEnabled: false, dictionaryDarkMode: true, expandDictionaryAudio: true,
    selectionSpeechExcludedLanguages: ["zh"],
    shortcuts: { ...DEFAULT_SHORTCUTS }, buffering: { ...DEFAULT_BUFFERING }, consented: false,
    fish: { key: "", model: "", referenceId: "" }, translation: { key: "", baseUrl: "", model: "", targetLanguage: "zh", glossMode: "word" } };
}
export function upgradeConfig(value: Config): ProfileConfig {
  if (value.schemaVersion === 2) return projectConfig(structuredClone(value) as ProfileConfig);
  const result = defaultConfig();
  Object.assign(result.speechProfiles[0], { key: value.fish?.key || "", model: value.fish?.model || "" });
  result.speechProfiles[0].voices.en.voiceId = value.fish?.referenceId || "";
  if (value.translation) Object.assign(result.translationProfiles[0], value.translation);
  result.translationEnabled = value.translationEnabled ?? true;
  result.selectionTranslationEnabled = value.selectionTranslationEnabled ?? (value.translationEnabled !== false);
  result.selectionSpeechEnabled = value.selectionSpeechEnabled ?? true;
  result.smoothPlayback = value.smoothPlayback ?? true;
  result.pronunciationDictionary = value.pronunciationDictionary;
  result.selectionDictionaryEnabled = value.selectionDictionaryEnabled === true;
  result.dictionaryDarkMode = value.dictionaryDarkMode !== false;
  result.expandDictionaryAudio = value.expandDictionaryAudio !== false;
  result.selectionLocalSpeech = value.selectionLocalSpeech ?? true;
  if (value.selectionSpeechExcludedLanguages) result.selectionSpeechExcludedLanguages = value.selectionSpeechExcludedLanguages;
  result.consented = value.consented === true;
  return projectConfig(result);
}
export function activeSpeech(config: ProfileConfig): SpeechProfile {
  const profile = config.speechProfiles.find(p => p.id === config.activeSpeechProfileId);
  if (!profile) throw new Error("请选择有效的语音配置。");
  return profile;
}
export function activeTranslation(config: ProfileConfig): TranslationProfile {
  const profile = config.translationProfiles.find(p => p.id === config.activeTranslationProfileId);
  if (!profile) throw new Error("请选择有效的翻译配置。");
  return profile;
}
export function projectConfig(config: ProfileConfig): ProfileConfig {
  // Preserve the former shared switch when upgrading an existing profile.
  config.selectionTranslationEnabled ??= config.translationEnabled !== false;
  if (typeof config.selectionTranslationEnabled !== "boolean") throw new Error("划词翻译开关无效。");
  config.selectionSpeechEnabled ??= true;
  config.smoothPlayback ??= true;
  if (typeof config.smoothPlayback !== "boolean") throw new Error("播放优先级设置无效。");
  config.selectionLocalSpeech ??= true;
  config.selectionDictionaryEnabled = config.selectionDictionaryEnabled === true;
  config.dictionaryDarkMode = config.dictionaryDarkMode !== false;
  config.expandDictionaryAudio = config.expandDictionaryAudio !== false;
  if (typeof config.selectionLocalSpeech !== "boolean") throw new Error("本机快读开关无效。");
  if (typeof config.selectionSpeechEnabled !== "boolean") throw new Error("划选发音开关无效。");
  config.selectionSpeechExcludedLanguages = normalizeSpeechExcludedLanguages(config.selectionSpeechExcludedLanguages);
  for (const profile of config.translationProfiles) {
    profile.targetLanguage = translationTargetLanguage(profile.targetLanguage);
    profile.excludedLanguages = normalizeExcludedLanguages(profile.excludedLanguages);
    profile.glossMode = translationGlossMode(profile.glossMode);
    if (profile.preferredPhrases) profile.preferredPhrases = preferredPhrases(profile.preferredPhrases);
  }
  const speech = config.speechProfiles.find(p => p.id === config.activeSpeechProfileId);
  const translation = config.translationProfiles.find(p => p.id === config.activeTranslationProfileId);
  config.fish = { key: speech?.protocol === "fish" ? speech.key : "", model: speech?.model || "", referenceId: speech?.voices[speech.defaultLanguage]?.voiceId || "" };
  config.translation = translation ? { key: translation.key, baseUrl: translation.baseUrl, model: translation.model, targetLanguage: translation.targetLanguage, glossMode: translation.glossMode,
    ...(translation.preferredPhrases?.length ? { preferredPhrases: translation.preferredPhrases } : {}) }
    : { key: "", baseUrl: "", model: "", targetLanguage: "zh", glossMode: "word" };
  return config;
}
export function profileIdentity(profile: SpeechProfile | TranslationProfile): string {
  return JSON.stringify([profile.id, "protocol" in profile ? profile.protocol : "translation", apiRoot(profile.baseUrl).toString()]);
}
export interface ResolvedVoice { voiceId: string; language: string; version: string; fallback: boolean }
export function resolveVoice(profile: SpeechProfile, metadata: string): ResolvedVoice {
  const code = languageCode(metadata);
  const language = code || profile.defaultLanguage;
  const selection = profile.voices[language];
  if (!selection) throw new Error(`请先在语音设置中配置 ${language} 音色，未自动改用其他语言。`);
  const voiceId = selection.voiceId;
  const voice = profile.voiceCatalog.find(v => v.id === voiceId);
  if (voice?.languages.length && !voice.languages.includes(language) && !voice.languages.includes("mul")) throw new Error(`选定音色未标记为支持 ${language}，请检查音色归类。`);
  return { voiceId, language, version: voice?.version || "", fallback: !code };
}
export function repeatVoice(profile: SpeechProfile, base: ResolvedVoice, last = base.voiceId, random = Math.random): ResolvedVoice {
  if (profile.randomRepeat === false) return base;
  // The catalog is the pool. Unknown-language voices stay out unless they are
  // the explicitly selected base voice for this language.
  let ids = [...new Set([base.voiceId, ...profile.voiceCatalog.filter(voice =>
    voice.languages.includes(base.language) || voice.languages.includes("mul")).map(voice => voice.id)])].filter(Boolean);
  const others = ids.filter(id => id !== last);
  if (others.length) ids = others;
  if (!ids.length) return base;
  const voiceId = ids[Math.min(ids.length - 1, Math.floor(random() * ids.length))];
  return { ...base, voiceId, version: profile.voiceCatalog.find(v => v.id === voiceId)?.version || "" };
}
export function copySpeechProfile(profile: SpeechProfile, id: string = crypto.randomUUID()): SpeechProfile {
  const result = structuredClone(profile);
  result.id = id; result.name += " 副本"; result.key = ""; delete result.keyEndpoint;
  return result;
}
export function voiceLanguages(voices: Voice[], language: string): Voice[] {
  return voices.filter(voice => !voice.languages.length || voice.languages.includes(language) || voice.languages.includes("mul"));
}
