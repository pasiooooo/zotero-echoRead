// SPDX-License-Identifier: AGPL-3.0-only
import { credentialWarning, clearCredentials, loadConfig, removeProfileCredentials, saveConfig, setSelectionLocalSpeech } from "./settings";
import { normalizeTerm, preferredPhrases } from "./gloss-units";
import { chooseDictionary, checkDictionary, clearDictionary, usableDictionary, type LibraryCheck } from "./dictionary";
import { audioDecoder, libraryProblem, libraryStatus } from "./dictionary-status";
import { historySnapshot, PreferenceHistory, type Direction } from "./preferences-history";
import { PLUGIN_NAME } from "./branding";
import { builtinVoices, discoverModels, discoverSpeechModels, discoverVoices } from "./discovery";
import { copySpeechProfile, DEFAULT_SHORTCUTS, languageCode, newSpeechProfile, profileIdentity, voiceLanguages, translationTargetLanguage, normalizeExcludedLanguages, normalizeSpeechExcludedLanguages, translationGlossMode } from "./profiles";
import { knownLanguages, scanLanguages } from "./languages";
import { eventShortcut } from "./shortcuts";
import { button, html, icon, iconButton, type IconName } from "./ui";
import { notice, preferenceLabels, settingsLanguage, type Caption } from "./preferences-language";
import { createModelPicker } from "./model-picker";
import type { Fetcher, ProfileConfig, ShortcutAction, SpeechProfile, TranslationProfile } from "./types";

function draftTargetLanguage(value?: string): string {
  try { return translationTargetLanguage(value); } catch { return value?.trim() || ""; }
}
function draftExcludedLanguages(values: string[] = []): string[] {
  const supplied = values.filter(value => value.trim());
  return supplied.length ? [...new Set(supplied.map(value => languageCode(value) || value.trim().toLowerCase()))].sort() : ["zh"];
}
function draftSpeechExcludedLanguages(values: string[] = []): string[] {
  return [...new Set(values.filter(value => value.trim()).map(value => languageCode(value) || value.trim().toLowerCase()))].sort();
}
const splitLanguages = (value: string) => value.split(/[,，;；、\s]+/u).filter(Boolean);
function configSignature(config: ProfileConfig): string {
  return JSON.stringify({
    settingsLanguage: settingsLanguage(config.settingsLanguage),
    smoothPlayback: config.smoothPlayback, selectionLocalSpeech: config.selectionLocalSpeech, selectionDictionaryEnabled: !!config.selectionDictionaryEnabled,
    dictionaryDarkMode: config.dictionaryDarkMode !== false, expandDictionaryAudio: config.expandDictionaryAudio !== false,
    pronunciationDictionary: config.pronunciationDictionary,
    activeSpeechProfileId: config.activeSpeechProfileId, activeTranslationProfileId: config.activeTranslationProfileId,
    speechProfiles: config.speechProfiles.map(p => ({ id: p.id, name: p.name.trim(), protocol: p.protocol, baseUrl: p.baseUrl.trim(), key: p.key, model: p.model.trim(),
      defaultLanguage: languageCode(p.defaultLanguage) || p.defaultLanguage.trim(), randomRepeat: p.randomRepeat !== false, instructions: (p.instructions || "").trim(),
      voices: Object.entries(p.voices).filter(([, choice]) => choice.voiceId || choice.repeatVoiceIds.length)
        .sort(([a], [b]) => a.localeCompare(b)).map(([language, choice]) => [language, choice.voiceId, choice.repeatVoiceIds]) })),
    translationProfiles: config.translationProfiles.map(({ id, name, baseUrl, key, model, targetLanguage, excludedLanguages, glossMode, preferredPhrases: phrases }) => ({ id, name: name.trim(), baseUrl: baseUrl.trim(), key, model: model.trim(),
      targetLanguage: draftTargetLanguage(targetLanguage), excludedLanguages: draftExcludedLanguages(excludedLanguages), glossMode: translationGlossMode(glossMode),
      phrases: phrases?.map(normalizeTerm) || [] })),
    translationEnabled: config.translationEnabled, selectionTranslationEnabled: config.selectionTranslationEnabled, selectionSpeechEnabled: config.selectionSpeechEnabled,
    selectionSpeechExcludedLanguages: draftSpeechExcludedLanguages(config.selectionSpeechExcludedLanguages), consented: config.consented,
    shortcuts: Object.entries(config.shortcuts).sort(([a], [b]) => a.localeCompare(b)),
    buffering: [config.buffering.audioConcurrency, config.buffering.translationConcurrency, config.buffering.seconds, config.buffering.bytes]
  });
}

export type SettingsChange = "selectionSpeech" | "controls";
function notifyChange(before: ProfileConfig, after: ProfileConfig, invalidate: (change?: SettingsChange) => void) {
  // Changing a label, keyboard shortcut or local recording should not flush
  // preloaded audio or interrupt a sentence currently being read.
  const services = (c: ProfileConfig) => configSignature({ ...c, settingsLanguage: "auto",
    speechProfiles: c.speechProfiles.map(p => ({ ...p, name: "" })),
    translationProfiles: c.translationProfiles.map(p => ({ ...p, name: "" })),
    smoothPlayback: true, selectionLocalSpeech: true, selectionDictionaryEnabled: false, dictionaryDarkMode: true,
    expandDictionaryAudio: true, pronunciationDictionary: undefined, shortcuts: DEFAULT_SHORTCUTS,
    selectionSpeechExcludedLanguages: [], selectionSpeechEnabled: true, selectionTranslationEnabled: true });
  if (services(before) !== services(after)) { invalidate(); return; }
  if (before.selectionLocalSpeech !== after.selectionLocalSpeech || before.expandDictionaryAudio !== after.expandDictionaryAudio ||
    JSON.stringify(before.pronunciationDictionary) !== JSON.stringify(after.pronunciationDictionary) ||
    JSON.stringify(before.selectionSpeechExcludedLanguages) !== JSON.stringify(after.selectionSpeechExcludedLanguages)) invalidate("selectionSpeech");
  if (before.selectionDictionaryEnabled !== after.selectionDictionaryEnabled || before.dictionaryDarkMode !== after.dictionaryDarkMode ||
    JSON.stringify(before.pronunciationDictionary) !== JSON.stringify(after.pronunciationDictionary) ||
    before.smoothPlayback !== after.smoothPlayback || before.selectionSpeechEnabled !== after.selectionSpeechEnabled || before.selectionTranslationEnabled !== after.selectionTranslationEnabled ||
    JSON.stringify(before.shortcuts) !== JSON.stringify(after.shortcuts)) invalidate("controls");
}

export async function mountPreferences(win: Window, invalidate: (change?: SettingsChange) => void, fetcher?: Fetcher): Promise<() => void> {
  const doc = win.document, host = doc.getElementById("l4r-settings-content");
  if (!host) throw new Error(`${PLUGIN_NAME} preferences container missing`);
  let config = await loadConfig(), disposed = false, revision = 0;
  const locale = (typeof Zotero !== "undefined" && Zotero.locale) || doc.documentElement?.lang || "zh-CN";
  const labels = preferenceLabels(settingsLanguage(config.settingsLanguage), locale);
  const { bind, t } = labels;
  let saving = false, switching = false, restoring = false, updateDirty = () => {};
  let readSpeech: () => SpeechProfile | undefined = () => undefined, readTranslation: () => TranslationProfile | undefined = () => undefined;
  let readCommon = (draft: ProfileConfig) => draft;
  const explicitKeys = new Map<string, { value: string; endpoint: string }>();
  const modelCatalogs = new Map<string, { key: string; models: string[] }>();
  const modelPickers = new Set<ReturnType<typeof createModelPicker>>();
  let disposeSpeechModels = () => {}, disposeTranslationModels = () => {};
  const keyScope = (profile: SpeechProfile | TranslationProfile) => {
    try { return profileIdentity(profile); }
    catch { return JSON.stringify([profile.id, "protocol" in profile ? profile.protocol : "translation", profile.baseUrl.trim()]); }
  };
  const withKey = <T extends SpeechProfile | TranslationProfile>(profile: T, input: string): T => {
    const value = input.trim(); if (!value) return profile;
    const binding = explicitKeys.get(profile.id);
    return { ...profile, key: value, keyEndpoint: binding?.value === value ? binding.endpoint : "unconfirmed-key-input" };
  };
  const bindKeyInput = (input: HTMLInputElement, read: () => SpeechProfile | TranslationProfile | undefined) => {
    const bind = () => {
      const profile = read(); if (!profile) return;
      const value = input.value.trim();
      if (value) explicitKeys.set(profile.id, { value, endpoint: keyScope(profile) });
      else explicitKeys.delete(profile.id);
    };
    input.addEventListener("input", bind); input.addEventListener("change", bind);
  };
  const readDraft = (): ProfileConfig => {
    const speech = readSpeech(), translation = readTranslation();
    return readCommon({ ...config,
      speechProfiles: config.speechProfiles.map(p => p.id === speech?.id ? speech : p),
      translationProfiles: config.translationProfiles.map(p => p.id === translation?.id ? translation : p) });
  };
  const checkEndpoint = (profile: SpeechProfile | TranslationProfile) => {
    const identity = profileIdentity(profile);
    if (profile.key && profile.keyEndpoint !== identity) throw new Error("接口地址已改变，请填写新服务的密钥。");
    return identity;
  };
  const matchesRequest = (profile: SpeechProfile | TranslationProfile | undefined, identity: string, key?: string) => {
    try { return !!profile && profileIdentity(profile) === identity && (key === undefined || profile.key === key); }
    catch { return false; }
  };
  const lifetime = new AbortController(), requests = new Set<AbortController>();
  const root = html(doc, "main"); root.className = "l4r-settings"; root.lang = labels.language;
  const group = (parent: Element, className: string) => {
    const node = html(doc, "div"); node.className = className; parent.append(node); return node;
  };
  const text = (parent: Element, value: Caption, tag: "p" | "h1" | "span" | "small" = "p") => {
    const node = bind(html(doc, tag), { text: value }); parent.append(node); return node;
  };
  const action = (parent: Element, label: Caption, title: Caption, click: () => void) => {
    const node = bind(button(doc, "", "", click), { text: label, title, aria: title });
    parent.append(node); return node;
  };
  const tool = (glyph: IconName, title: Caption, click: () => void) =>
    bind(iconButton(doc, glyph, t(title), t(title), click), { title, aria: title });
  const section = (parent: Element, id: string, glyph: IconName, title: Caption) => {
    const block = group(parent, "l4r-section");
    const heading = group(block, "l4r-subheading"), h2 = html(doc, "h2");
    h2.id = "l4r-heading-" + id; h2.append(icon(doc, glyph)); text(h2, title, "span"); heading.append(h2);
    const body = group(block, "l4r-group");
    body.setAttribute("role", "group"); body.setAttribute("aria-labelledby", h2.id);
    return { block, heading, body };
  };
  const row = (parent: Element, label: Caption) => {
    const wrapper = html(doc, "label"); wrapper.className = "l4r-option";
    text(wrapper, label, "span"); parent.append(wrapper); return wrapper;
  };
  const field = (parent: Element, label: Caption, value = "", type = "text", id?: string) => {
    const wrapper = row(parent, label);
    const input = html(doc, "input"); input.type = type; input.autocomplete = "off"; input.value = value;
    input.setAttribute("no-native", "true");
    if (id) input.id = id;
    wrapper.append(input); return input;
  };
  const select = (parent: Element, label: Caption, options: [string, Caption][], value: string, id?: string) => {
    const wrapper = row(parent, label), input = bind(html(doc, "select"), { aria: label });
    if (id) input.id = id;
    for (const [id, name] of options) {
      const o = bind(html(doc, "option"), { text: name }); o.value = id; input.append(o);
    }
    input.value = value; wrapper.append(input); return input;
  };
  const checkbox = (parent: Element, label: Caption, checked: boolean, id: string, help?: Caption) => {
    const wrapper = html(doc, "label"); wrapper.className = "l4r-option l4r-check";
    const copy = html(doc, "span"); text(copy, label, "span");
    const input = bind(html(doc, "input"), { aria: label });
    input.setAttribute("no-native", "true");
    input.type = "checkbox"; input.checked = checked; input.id = id; input.setAttribute("role", "switch");
    if (help) {
      const hint = text(copy, help, "small"); hint.id = id + "-help";
      input.setAttribute("aria-describedby", hint.id);
    }
    wrapper.append(copy, input); parent.append(wrapper); return input;
  };
  const details = (parent: Element, label: Caption) => {
    const node = html(doc, "details"), summary = bind(html(doc, "summary"), { text: label });
    node.append(summary); parent.append(node); return group(node, "l4r-details-body");
  };
  const modelField = (parent: Element, value: string, id: string, catalogId: string, onSelect: () => void) => {
    const label = bind(html(doc, "label"), { text: ["模型", "Model"] });
    const picker = createModelPicker(win, value, id, catalogId, onSelect, labels);
    label.htmlFor = id; parent.append(label, picker.element); modelPickers.add(picker);
    return picker;
  };
  const syncName = (input: HTMLInputElement, picker: HTMLSelectElement, id: string) => {
    const sync = () => {
      for (const option of picker.children) if ((option as HTMLOptionElement).value === id) option.textContent = input.value.trim() || t(["未命名配置", "Untitled profile"]);
    };
    input.addEventListener("input", sync); input.addEventListener("change", sync);
  };
  const message = html(doc, "p"); message.className = "l4r-settings-message"; message.setAttribute("role", "status");
  const status = (value: Caption, error = false) => {
    if (disposed) return;
    message.dataset.error = String(error); bind(message, { text: value });
  };
  status(notice(credentialWarning), !!credentialWarning);
  const showError = (error: unknown) => status(notice(error), true);
  const run = (task: () => void | Promise<void>, edits = true) => {
    void Promise.resolve().then(task).catch(showError).finally(() => { if (edits) updateDirty(); });
  };
  const request = async <T>(task: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal): Promise<T> => {
    const abort = new AbortController(); requests.add(abort); const timer = win.setTimeout(() => abort.abort(), 60_000);
    const cancel = () => abort.abort(); parent?.addEventListener("abort", cancel, { once: true });
    if (parent?.aborted || lifetime.signal.aborted) abort.abort();
    try { return await task(abort.signal); } finally { win.clearTimeout(timer); requests.delete(abort); parent?.removeEventListener("abort", cancel); }
  };
  const attachModelDiscovery = <T extends SpeechProfile | TranslationProfile>(picker: ReturnType<typeof createModelPicker>, refresh: HTMLButtonElement,
    read: () => T | undefined, sources: HTMLInputElement[], discover: (profile: T, signal: AbortSignal) => Promise<string[]>) => {
    let inactive = false, sequence = 0, timer = 0, activeRequest: AbortController | undefined;
    const cancel = () => {
      sequence++; if (timer) win.clearTimeout(timer); timer = 0;
      activeRequest?.abort(); activeRequest = undefined;
      picker.setLoading(false); refresh.disabled = false;
    };
    const load = async (force = false, cacheOnly = false) => {
      if (inactive || disposed) return;
      cancel(); const version = sequence, profile = read();
      if (!profile) return;
      const snapshot = structuredClone(profile), publicCatalog = "protocol" in snapshot && snapshot.protocol === "fish";
      if (!snapshot.baseUrl || !publicCatalog && !snapshot.key) {
        picker.setModels([]); picker.setError(["填写服务地址和密钥后会自动获取模型，也可双击编辑。", "Enter an endpoint and key to load models, or double-click to type."]); return;
      }
      let identity: string;
      try { identity = publicCatalog ? profileIdentity(snapshot) : checkEndpoint(snapshot); }
      catch (error) { picker.setModels([]); picker.setError(notice(error)); return; }
      const key = publicCatalog ? "" : snapshot.key, cached = modelCatalogs.get(identity);
      if (!force && cached?.key === key) { picker.setModels(cached.models); picker.setError(""); return; }
      if (cacheOnly) return;
      const abort = activeRequest = new AbortController(); picker.setLoading(true); picker.setError(""); refresh.disabled = true;
      try {
        const models = await request(signal => discover(snapshot, signal), abort.signal);
        if (inactive || disposed || version !== sequence || !picker.catalog.isConnected
          || !matchesRequest(read(), identity, publicCatalog ? undefined : snapshot.key)) return;
        modelCatalogs.set(identity, { key, models }); picker.setModels(models);
      } catch (error) {
        if (!inactive && !disposed && version === sequence && !abort.signal.aborted) {
          const reason = notice(error);
          const [zh, en] = typeof reason === "string" ? [reason, reason] : reason;
          picker.setModels([]); picker.setError(["获取模型失败：" + zh, "Could not load models. " + en]);
        }
      } finally {
        if (!inactive && version === sequence) { activeRequest = undefined; picker.setLoading(false); refresh.disabled = false; }
      }
    };
    const schedule = () => {
      cancel(); picker.setModels([]); picker.setError("");
      timer = win.setTimeout(() => { timer = 0; void load(); }, 350);
    };
    const onInput = (event: Event) => {
      if ((event.target as HTMLInputElement).id.endsWith("-key")) { cancel(); picker.setModels([]); }
      else schedule();
    };
    for (const source of sources) { source.addEventListener("input", onInput); source.addEventListener("change", schedule); }
    const cacheOnly = restoring;
    void Promise.resolve().then(() => load(false, cacheOnly));
    return {
      refresh: () => { void load(true); },
      dispose: () => {
        inactive = true; cancel();
        for (const source of sources) { source.removeEventListener("input", onInput); source.removeEventListener("change", schedule); }
        modelPickers.delete(picker); picker.dispose();
      }
    };
  };
  const header = html(doc, "header"); root.append(header);
  const title = group(header, "l4r-heading");
  if (typeof rootURI === "string") {
    const image = html(doc, "img"); image.src = rootURI + "content/icon.svg"; image.alt = "";
    image.width = image.height = 40; title.append(image);
  }
  const intro = group(title, "l4r-intro"); text(intro, PLUGIN_NAME, "h1");
  text(intro, ["逐句朗读 PDF，同步显示译文。", "Listen to PDFs with synced translations."]);
  const language = select(header, ["界面语言", "Interface language"], [
    ["auto", ["跟随 Zotero", "Follow Zotero"]], ["en-US", "English"], ["zh-CN", "简体中文"]
  ], settingsLanguage(config.settingsLanguage), "l4r-settings-language");
  language.parentElement!.className = "l4r-language";
  language.addEventListener("change", () => labels.switchTo(root, settingsLanguage(language.value)));
  const tabs = group(root, "l4r-tabs"); tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", PLUGIN_NAME);
  const panels: HTMLElement[] = [], tabButtons: HTMLButtonElement[] = [];
  const showTab = (index: number) => {
    for (const picker of modelPickers) picker.close();
    panels.forEach((panel, i) => { panel.hidden = i !== index; tabButtons[i].setAttribute("aria-selected", String(i === index)); tabButtons[i].tabIndex = i === index ? 0 : -1; });
  };
  const tabNames: Caption[] = [["语音", "Speech"], ["翻译", "Translation"], ["阅读", "Reading"]];
  for (const [index, name] of tabNames.entries()) {
    const tab = action(tabs, name, name, () => showTab(index));
    tab.id = `l4r-tab-${index}`; tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", `l4r-panel-${index}`); tabButtons.push(tab);
    const panel = html(doc, "section"); panel.id = `l4r-panel-${index}`; panel.setAttribute("role", "tabpanel"); panel.setAttribute("aria-labelledby", tab.id);
    root.append(panel); panels.push(panel);
    tab.addEventListener("keydown", event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault(); const next = event.key === "Home" ? 0 : event.key === "End" ? 2 : (index + (event.key === "ArrowRight" ? 1 : 2)) % 3;
      showTab(next); tabButtons[next].focus();
    });
  }
  showTab(0);
  const [speechSection, translationSection, readingSection] = panels;
  const profileControls = (parent: Element, id: string, label: Caption) => {
    const row = group(parent, "l4r-profile-row");
    const picker = select(row, label, [], "", "l4r-" + id + "-profile");
    const actions = group(row, "l4r-tools");
    const fields = group(parent, "l4r-fields");
    return { picker, actions, fields };
  };
  const speechSettings = section(speechSection, "speech", "wave", ["语音服务", "Speech service"]);
  const { picker: speechSelect, actions: speechActions, fields: speechPanel } =
    profileControls(speechSettings.body, "speech", ["语音配置", "Speech profile"]);
  const voiceSettings = section(speechSection, "voices", "volume", ["朗读音色", "Voices"]);
  let voiceRefresh: HTMLButtonElement | undefined;
  let takeSpeech = () => {}, drawVoices: (collect?: boolean) => void = () => {};
  const display = section(translationSection, "display", "translate", ["翻译与解析", "Translation and analysis"]).body;
  const translated = checkbox(display, ["听读时显示上下文翻译与词义", "Show translations and word meanings while reading"],
    config.translationEnabled, "l4r-translation-enabled");
  const smooth = checkbox(display, ["优先流畅播放", "Prioritize smooth playback"], config.smoothPlayback, "l4r-smooth-playback", [
    "首句等译文。自动续读时，音频就绪后最多再等 1.5 秒，迟到的译文仅补到当前句。关闭后每句都等译文。",
    "Wait for the first translation. Between sentences, wait up to 1.5 seconds after audio is ready. Show late translations only for the current sentence. Turn off to wait every time."
  ]);
  const selectionTranslated = checkbox(display, ["鼠标划词翻译与结构分析", "Translate and analyze selected text"],
    config.selectionTranslationEnabled, "l4r-selection-translation-enabled");
  const translationSettings = section(translationSection, "translation", "language", ["翻译服务", "Translation service"]);
  const { picker: translationSelect, actions: translationActions, fields: translationPanel } =
    profileControls(translationSettings.body, "translation", ["翻译配置", "Translation profile"]);
  const refreshProfileSelectors = () => {
    for (const [element, profiles, id] of [[speechSelect, config.speechProfiles, config.activeSpeechProfileId], [translationSelect, config.translationProfiles, config.activeTranslationProfileId]] as const) {
      element.disabled = !profiles.length;
      const tools = element === speechSelect ? speechActions : translationActions;
      // The first action creates a profile and remains available for an empty list.
      for (const child of Array.from(tools.children).slice(1)) (child as HTMLButtonElement).disabled = !profiles.length;
      element.replaceChildren(); for (const p of profiles) { const o = html(doc, "option"); o.value = p.id; o.textContent = p.name; element.append(o); } element.value = id;
    }
  };
  function renderSpeech() {
    disposeSpeechModels(); disposeSpeechModels = () => {};
    revision++; speechPanel.replaceChildren();
    const p = config.speechProfiles.find(v => v.id === config.activeSpeechProfileId);
    const { heading, body } = voiceSettings;
    voiceSettings.block.hidden = !p;
    voiceRefresh?.remove(); body.replaceChildren();
    if (!p) {
      takeSpeech = drawVoices = () => {}; readSpeech = () => undefined;
      text(speechPanel, ["点击加号添加语音配置，连接朗读服务。", "Click + to connect a speech service."]); return;
    }
    const name = field(speechPanel, ["配置名称", "Profile name"], p.name, "text", "l4r-speech-name");
    syncName(name, speechSelect, p.id);
    const protocol = select(speechPanel, ["服务类型", "Provider"], [["fish", "Fish Audio"], ["openai-realtime", "OpenAI Realtime"],
      ["openai-speech", ["OpenAI 兼容 Speech", "OpenAI-compatible Speech"]], ["index", "IndexTTS"]], p.protocol, "l4r-speech-protocol");
    const base = field(speechPanel, ["服务地址", "Endpoint"], p.baseUrl, "url", "l4r-speech-url");
    const key = field(speechPanel, "API Key", "", "password", "l4r-speech-key");
    bind(key, { placeholder: p.key ? ["已保存，留空保留", "Saved. Leave blank to keep."] : ["输入服务密钥", "Enter your API key"] });
    const modelRow = group(speechPanel, "l4r-model-row");
    const picker = modelField(modelRow, p.model, "l4r-speech-model", "l4r-speech-model-catalog", () => {
      takeSpeech(); if (p.protocol.startsWith("openai")) { p.voiceCatalog = builtinVoices(p); drawVoices(); } updateDirty();
    });
    const model = picker.input;
    const voices = group(body, "l4r-voices"), voiceSelects = new Map<string, HTMLSelectElement>();
    const collectVoices = () => { for (const [lang, input] of voiceSelects) p.voices[lang] = { voiceId: input.value, repeatVoiceIds: p.voices[lang]?.repeatVoiceIds || [] }; };
    const random = checkbox(body, ["重听时随机换音色", "Randomize the voice on replay"], p.randomRepeat !== false, "l4r-random-repeat",
      ["只在重听当前句时切换同语言音色，连续朗读保持原音色。", "Only replays use a different voice in the same language."]);
    const advanced = details(body, ["更多语音选项", "More speech options"]);
    const fallback = field(advanced, ["默认语言", "Default language"], p.defaultLanguage, "text", "l4r-speech-default-language");
    bind(fallback, { title: ["条目未填写语言时使用，例如 en、zh。", "Used when the item has no language, e.g. en or zh."] });
    const instructions = p.protocol === "openai-speech" ? field(advanced, ["声音风格（可选）", "Voice style (optional)"], p.instructions || "") : undefined;
    if (p.protocol !== "fish") text(advanced, p.protocol === "index" ?
      ["连接已部署的 IndexTTS bridge，支持句级同步。", "Connect to a deployed IndexTTS bridge for sentence-level tracking."] :
      ["当前接口支持句级同步。", "This service supports sentence-level tracking."]);
    readSpeech = () => {
      const choices = { ...p.voices }; for (const [lang, input] of voiceSelects) choices[lang] = { voiceId: input.value, repeatVoiceIds: p.voices[lang]?.repeatVoiceIds || [] };
      return withKey({ ...p, voices: choices, name: name.value.trim(), baseUrl: base.value.trim(), model: model.value.trim(), defaultLanguage: languageCode(fallback.value) || fallback.value.trim(), randomRepeat: random.checked,
        ...(instructions ? { instructions: instructions.value.trim() } : {}) }, key.value);
    };
    takeSpeech = () => { Object.assign(p, readSpeech()); };
    bindKeyInput(key, readSpeech);
    drawVoices = (collect = true) => {
      if (collect) collectVoices(); voices.replaceChildren(); voiceSelects.clear();
      for (const lang of [...new Set([...knownLanguages(), ...Object.keys(p.voices), languageCode(fallback.value) || "en"])].sort()) {
        const choice = p.voices[lang] || { voiceId: "", repeatVoiceIds: [] }, list = voiceLanguages(p.voiceCatalog, lang);
        const options: [string, Caption][] = [["", p.protocol === "fish" ? ["服务默认音色", "Service default"] : ["选择音色", "Choose a voice"]]];
        for (const voice of list) options.push([voice.id, voice.languages.length ? voice.name :
          [voice.name + "（语言未标注）", voice.name + " (language unknown)"]]);
        if (choice.voiceId && !list.some(v => v.id === choice.voiceId)) options.push([choice.voiceId, ["已保存 · " + choice.voiceId, "Saved · " + choice.voiceId]]);
        const row = group(voices, "l4r-voice-row"), label = html(doc, "label");
        label.className = "l4r-option";
        const language: [string, string] = lang === "zh" ? ["中文", "Chinese"] : lang === "en" ? ["英文", "English"] : [lang, lang];
        const langName = bind(html(doc, "span"), { text: language });
        label.append(langName); row.append(label);
        const input = html(doc, "select"); input.dataset.language = lang; bind(input, { aria: [language[0] + "朗读音色", language[1] + " voice"] });
        for (const [id, value] of options) { const o = bind(html(doc, "option"), { text: value }); o.value = id; input.append(o); }
        input.value = choice.voiceId; label.append(input); voiceSelects.set(lang, input);
        row.append(tool("edit", ["手动填写 " + lang + " 音色 ID", "Enter the " + lang + " voice ID"], () => {
          const id = win.prompt(t(["音色 ID", "Voice ID"]), input.value); if (id === null) return;
          collectVoices(); p.voices[lang] = { ...p.voices[lang], voiceId: id.trim() };
          if (id.trim() && !p.voiceCatalog.some(v => v.id === id.trim())) p.voiceCatalog.push({ id: id.trim(), name: id.trim(), languages: [lang] });
          drawVoices(false); updateDirty();
        }));
      }
    };
    drawVoices();
    const refresh = action(heading, ["刷新音色", "Refresh voices"], ["刷新音色列表，保留当前选择", "Refresh voices without changing selections"], () => run(async () => {
      takeSpeech(); const version = revision, snapshot = structuredClone(p), identity = checkEndpoint(snapshot); refresh.disabled = true;
      try {
        const result = await request(signal => discoverVoices(snapshot, signal, fetcher));
        if (disposed || version !== revision || !matchesRequest(readSpeech(), identity, snapshot.key)) return;
        const old = p.voiceCatalog;
        p.voiceCatalog = result.voices.map(v => ({ ...v, languages: v.languages.length ? v.languages : old.find(o => o.id === v.id)?.languages || [] }));
        for (const v of old) if (!p.voiceCatalog.some(o => o.id === v.id)) p.voiceCatalog.push(v);
        bind(refresh, { text: ["刷新音色", "Refresh voices"], aria: ["刷新音色", "Refresh voices"], title: [
          `已获取 ${result.voices.length} 个音色${result.limited ? "，目录可能不完整" : ""}`,
          `Loaded ${result.voices.length} voices${result.limited ? " (partial list)" : ""}`] });
        drawVoices();
      } finally { if (!disposed) refresh.disabled = false; }
    }, false));
    voiceRefresh = refresh;
    let reloadModels = () => {};
    const refreshModels = tool("refresh", ["刷新语音模型列表", "Refresh speech models"], () => reloadModels());
    refreshModels.dataset.action = "refresh-speech-models"; modelRow.append(refreshModels);
    const discovery = attachModelDiscovery(picker, refreshModels, readSpeech, [base, key], (snapshot, signal) => discoverSpeechModels(snapshot, signal, fetcher));
    reloadModels = discovery.refresh; disposeSpeechModels = discovery.dispose;
    key.addEventListener("change", () => { if (key.value.trim() && p.protocol === "fish") refresh.click(); });
    model.addEventListener("change", () => run(() => { takeSpeech(); if (p.protocol.startsWith("openai")) { p.voiceCatalog = builtinVoices(p); drawVoices(); } }));
    protocol.addEventListener("change", () => run(() => {
      collectVoices(); p.name = name.value.trim(); p.protocol = protocol.value as SpeechProfile["protocol"];
      p.baseUrl = p.protocol === "fish" ? "https://api.fish.audio" : p.protocol === "index" ? "http://127.0.0.1:7861" : "https://api.openai.com/v1";
      p.key = ""; delete p.keyEndpoint; p.model = "";
      explicitKeys.delete(p.id);
      p.voices = { en: { voiceId: "", repeatVoiceIds: [] }, zh: { voiceId: "", repeatVoiceIds: [] } };
      p.voiceCatalog = p.protocol.startsWith("openai") ? builtinVoices(p) : []; renderSpeech();
    }));
    if (p.protocol.startsWith("openai") && !p.voiceCatalog.length) { p.voiceCatalog = builtinVoices(p); drawVoices(); }
    if (!restoring && p.protocol === "fish" && p.key) refresh.click();
  }
  speechActions.append(tool("plus", ["新增语音配置", "Add speech profile"], () => run(() => { takeSpeech(); const p = newSpeechProfile(); config.speechProfiles.push(p); config.activeSpeechProfileId = p.id; refreshProfileSelectors(); renderSpeech(); })));
  speechActions.append(tool("copy", ["复制配置但不复制密钥", "Duplicate speech profile without its key"], () => run(() => { takeSpeech(); const p = config.speechProfiles.find(v => v.id === config.activeSpeechProfileId); if (!p) return; const copy = copySpeechProfile(p); copy.name = p.name + t([" 副本", " copy"]); config.speechProfiles.push(copy); config.activeSpeechProfileId = copy.id; refreshProfileSelectors(); renderSpeech(); })));
  speechActions.append(tool("trash", ["删除语音配置", "Delete speech profile"], () => run(() => {
    const p = config.speechProfiles.find(v => v.id === config.activeSpeechProfileId); if (!p || !win.confirm(t([`删除语音配置“${p.name}”？对应密钥将一并移除，撤销仅恢复设置。`, `Delete speech profile “${p.name}”? Undo restores settings only, without the key.`]))) return;
    config.speechProfiles = config.speechProfiles.filter(v => v !== p); config.activeSpeechProfileId = config.speechProfiles[0]?.id || ""; refreshProfileSelectors(); renderSpeech();
  })));
  speechSelect.addEventListener("change", () => run(() => { const id = speechSelect.value; try { takeSpeech(); config.activeSpeechProfileId = id; renderSpeech(); } finally { speechSelect.value = config.activeSpeechProfileId; } }));

  let takeTranslation = () => {};
  function renderTranslation() {
    disposeTranslationModels(); disposeTranslationModels = () => {};
    translationPanel.replaceChildren(); const p = config.translationProfiles.find(v => v.id === config.activeTranslationProfileId);
    if (!p) { takeTranslation = () => {}; readTranslation = () => undefined; text(translationPanel, ["点击加号添加兼容 OpenAI 的翻译接口。", "Click + to add an OpenAI-compatible translation service."]); return; }
    const name = field(translationPanel, ["配置名称", "Profile name"], p.name, "text", "l4r-translation-name"); syncName(name, translationSelect, p.id);
    const base = field(translationPanel, ["服务地址", "Endpoint"], p.baseUrl, "url", "l4r-translation-url"); base.placeholder = "https://…/v1";
    const key = field(translationPanel, "API Key", "", "password", "l4r-translation-key");
    bind(key, { placeholder: p.key ? ["已保存，留空保留", "Saved. Leave blank to keep."] : ["输入服务密钥", "Enter your API key"] });
    const modelRow = group(translationPanel, "l4r-model-row");
    const picker = modelField(modelRow, p.model, "l4r-translation-model", "l4r-translation-model-catalog", () => updateDirty());
    const model = picker.input;
    const target = field(translationPanel, ["目标语言", "Translate into"], p.targetLanguage || "zh", "text", "l4r-translation-target-language");
    bind(target, { placeholder: "zh", title: ["句译与词义使用的语言，如 zh、en、ja、zh-Hant。留空使用 zh（简体中文）。",
      "For translations and definitions, e.g. en, ja or zh-Hant. Blank defaults to zh (Simplified Chinese)."] });
    const excluded = field(translationPanel, ["排除的文献语言", "Skip translation for"], (p.excludedLanguages || []).join(", "), "text", "l4r-translation-excluded-languages");
    bind(excluded, { placeholder: "zh", title: ["按文献语言或本次覆盖跳过翻译，朗读不受影响。多个语言用逗号分隔，留空默认 zh，包含 zh-CN、zh-TW。",
      "Skip translation by item language or current override. Separate codes with commas. Blank defaults to zh, including zh-CN and zh-TW. Audio is unaffected."] });
    const glossMode = select(translationPanel, ["词义模式", "Word meanings"], [["word", ["单个词", "Single words"]],
      ["phrase", ["允许按语义组合词组", "Allow meaningful phrases"]]], translationGlossMode(p.glossMode), "l4r-translation-gloss-mode");
    bind(glossMode, { aria: ["词义模式", "Word meanings"], title: ["自动识别常用搭配和术语，AI 可根据上下文补充。无需填写自定义短语。",
      "Automatically group expressions and technical terms. AI can identify more in context. No custom list needed."] });
    const preferred = field(translationPanel, ["优先合并的短语", "Preferred phrases"], (p.preferredPhrases || []).join(", "), "text", "l4r-preferred-phrases");
    bind(preferred, { placeholder: ["可选，留空也会自动识别", "Optional. Automatic detection is on."],
      title: ["补充专业术语或固定搭配。用逗号分隔，最多 64 个，每个 2–8 词。只匹配当前句中的连续原文。",
        "Add technical terms or expressions, separated by commas. Up to 64 phrases of 2–8 words. Only contiguous source text is matched."] });
    const showPreferred = () => { preferred.parentElement!.hidden = glossMode.value !== "phrase"; };
    glossMode.addEventListener("change", showPreferred); showPreferred();
    readTranslation = () => withKey({ ...p, name: name.value.trim(), baseUrl: base.value.trim(), model: model.value.trim(), targetLanguage: draftTargetLanguage(target.value),
      excludedLanguages: draftExcludedLanguages(excluded.value.split(/[,，;；、\s]+/u).filter(Boolean)), glossMode: translationGlossMode(glossMode.value),
      preferredPhrases: [...new Set(preferred.value.split(/[,，;；、\n]/u).map(value => value.trim()).filter(Boolean))] }, key.value);
    takeTranslation = () => { Object.assign(p, readTranslation()); };
    bindKeyInput(key, readTranslation);
    let reloadModels = () => {};
    const refresh = tool("refresh", ["刷新翻译模型列表", "Refresh translation models"], () => reloadModels());
    refresh.dataset.action = "refresh-translation-models"; modelRow.append(refresh);
    const discovery = attachModelDiscovery(picker, refresh, readTranslation, [base, key], (snapshot, signal) => discoverModels(snapshot.baseUrl, snapshot.key, signal, fetcher));
    reloadModels = discovery.refresh; disposeTranslationModels = discovery.dispose;
  }
  translationActions.append(tool("plus", ["新增翻译配置", "Add translation profile"], () => run(() => { takeTranslation(); const p = { id: crypto.randomUUID(), name: t(["新的翻译接口", "New translation service"]), baseUrl: "", key: "", model: "", targetLanguage: "zh", excludedLanguages: ["zh"], glossMode: "word" as const }; config.translationProfiles.push(p); config.activeTranslationProfileId = p.id; refreshProfileSelectors(); renderTranslation(); })));
  translationActions.append(tool("copy", ["复制翻译配置，不复制密钥", "Duplicate translation profile without its key"], () => run(() => { takeTranslation(); const p = config.translationProfiles.find(v => v.id === config.activeTranslationProfileId); if (!p) return; const copy = { ...p, id: crypto.randomUUID(), name: p.name + t([" 副本", " copy"]), key: "", keyEndpoint: undefined }; config.translationProfiles.push(copy); config.activeTranslationProfileId = copy.id; refreshProfileSelectors(); renderTranslation(); })));
  translationActions.append(tool("trash", ["删除翻译配置", "Delete translation profile"], () => run(() => { const p = config.translationProfiles.find(v => v.id === config.activeTranslationProfileId); if (!p || !win.confirm(t([`删除翻译配置“${p.name}”？对应密钥将一并移除，撤销仅恢复设置。`, `Delete translation profile “${p.name}”? Undo restores settings only, without the key.`]))) return; config.translationProfiles = config.translationProfiles.filter(v => v !== p); config.activeTranslationProfileId = config.translationProfiles[0]?.id || ""; refreshProfileSelectors(); renderTranslation(); })));
  translationSelect.addEventListener("change", () => run(() => { const id = translationSelect.value; try { takeTranslation(); config.activeTranslationProfileId = id; renderTranslation(); } finally { translationSelect.value = config.activeTranslationProfileId; } }));
  const privacy = section(readingSection, "privacy", "shield", ["服务发送范围", "Data sharing"]).body;
  const consent = checkbox(privacy, ["允许向所选服务发送内容", "Allow sending content to selected services"], config.consented, "l4r-consent", [
    "听读会发送句子。划选发音会发送选中的词组或句子，关闭单词本机快读后也会发送单词。翻译和分析还可能发送上下文和词表。服务语音由 AI 生成。",
    "Speech services receive sentences and multi-word selections, plus single words when local voice is off. Translation and analysis may also send context and vocabulary. Service voices are AI-generated."
  ]);
  if (!config.consented) showTab(2);
  const selection = section(readingSection, "selection", "selectionTranslate", ["划选与查词", "Selection and dictionary"]).body;
  const selectionSpeech = checkbox(selection, ["仅划选时自动发音", "Speak selected text"], config.selectionSpeechEnabled, "l4r-selection-speech-enabled", [
    "词组、句子和段落优先使用所选语音服务，服务不可用时改用本机语音。连续听读或暂停时停用。",
    "Phrases, sentences and paragraphs use your speech service first, then a system voice if unavailable. Inactive during continuous playback or pause."
  ]);
  const localSpeech = checkbox(selection, ["单词本机快读", "Use a local voice for single words"], config.selectionLocalSpeech, "l4r-selection-local-speech", [
    "划选单个英文单词时先播放词典录音，找不到录音时使用本机语音。关闭后单词也用所选语音服务。",
    "For one English word, play its dictionary recording or use a system voice if missing. Turn off to use your speech service for single words too."
  ]);
  const showEntry = checkbox(selection, ["显示本地词典释义", "Show local dictionary entries"], config.selectionDictionaryEnabled === true,
    "l4r-selection-dictionary", ["开启后可设置词典，在语境翻译上方显示词条。关闭后，本机快读仍可使用已选词典的录音。",
      "Set up a dictionary and show entries above the translation. Turning this off keeps local recordings available."]);
  const dictionaryDark = checkbox(selection, ["词典自适应深色模式", "Adapt dictionary to dark mode"], config.dictionaryDarkMode !== false,
    "l4r-dictionary-dark-mode", ["跟随 Zotero 切换词条配色。关闭后保留词典原配色。",
      "Follow Zotero’s appearance. Turn off to keep the dictionary’s original colors."]);
  const dictionaryBox = group(selection, "l4r-dictionary");
  const dictionaryTools = group(dictionaryBox, "l4r-dictionary-tools");
  text(dictionaryTools, ["本地词典", "Local dictionary"], "span");
  let library = usableDictionary(config.pronunciationDictionary) ? config.pronunciationDictionary : undefined;
  let checking = false, picking = false, checkId = 0, checked: LibraryCheck | undefined, failure: Caption | undefined;
  let saved = structuredClone(config);
  const check = async (kind?: "mdict" | "folder" | "audio") => {
    if (disposed || picking) return;
    const id = ++checkId, before = library;
    picking = !!kind; checking = !kind; failure = undefined; showLibrary();
    try {
      const value = !kind ? library : await chooseDictionary(win, kind, library?.accent || "us", {
        index: t(["选择 MDict 词典（MDX）", "Choose an MDict dictionary (MDX)"]),
        audio: t(["选择配套发音资源（MDD）", "Choose the matching audio archive (MDD)"]),
        folder: t(["选择词典或单词录音文件夹", "Choose a dictionary or word recordings folder"])
      }, library);
      if (!value || disposed || id !== checkId || before !== library) return;
      checking = true; showLibrary();
      const result = await checkDictionary(value, audioDecoder(win));
      if (disposed || id !== checkId || before !== library) return;
      checked = result;
      if (kind) { library = result.source; updateDirty(); }
      if (!kind || JSON.stringify(before) === JSON.stringify(result.source)) clearDictionary();
    } catch (error) {
      if (disposed || id !== checkId) return;
      if (!kind) { checked = undefined; clearDictionary(); }
      failure = libraryProblem(error, !!kind && !!library);
    } finally {
      if (!disposed && id === checkId) {
        checking = picking = false; showLibrary();
        if (kind && !checked && !failure && library) void check();
      }
    }
  };
  const chooseFolder = action(dictionaryTools, ["选文件夹", "Folder…"], ["选择含 MDX 词典或单词录音的文件夹", "Choose a folder with an MDX dictionary or recordings"], () => { void check("folder"); });
  chooseFolder.id = "l4r-dictionary-folder";
  const chooseIndex = action(dictionaryTools, ["选词典", "MDX…"], ["选择 MDX 文件，自动查找配套 MDD", "Choose MDX and detect its companion MDD"], () => { void check("mdict"); });
  chooseIndex.id = "l4r-dictionary-mdict";
  const linkArchive = action(dictionaryTools, ["配套 MDD", "MDD…"], ["从其他位置选择配套资源", "Choose the matching archive from another location"], () => { void check("audio"); });
  linkArchive.id = "l4r-dictionary-mdd";
  const recheck = action(dictionaryTools, ["重新检测", "Recheck"], ["重新验证当前文件和样本录音", "Check the current files and a sample recording again"], () => { void check(); });
  recheck.id = "l4r-dictionary-check";
  const removeLibrary = action(dictionaryTools, ["移除", "Remove"], ["移除关联，保留原文件", "Disconnect without deleting any files"], () => {
    checkId++; library = checked = failure = undefined; checking = picking = false; showLibrary(); updateDirty();
  });
  removeLibrary.id = "l4r-dictionary-remove";
  const libraryName = text(dictionaryBox, "", "small"); libraryName.id = "l4r-dictionary-name";
  const libraryState = text(dictionaryBox, "", "small"); libraryState.id = "l4r-dictionary-status"; libraryState.setAttribute("role", "status");
  const accent = select(dictionaryBox, ["首选口音", "Preferred accent"], [["us", ["美音", "American"]], ["uk", ["英音", "British"]]], library?.accent || "us", "l4r-dictionary-accent");
  const expandedAudio = checkbox(dictionaryBox, ["尝试其他口音和词形", "Try other accents and word forms"],
    config.expandDictionaryAudio !== false, "l4r-expand-dictionary-audio", [
      "先找所选词的首选口音，再试其他口音和原形（如 studies → study）。都找不到时用本机语音。关闭后只按原词匹配录音文件名。",
      "Try your preferred accent, then other accents and the base form (studies → study) before using the system voice. Turn off to match filenames to the selected word only."
    ]);
  accent.addEventListener("change", () => {
    if (library) {
      library = { ...library, accent: accent.value === "uk" ? "uk" : "us" };
      checked = undefined; void check();
    }
  });
  function showLibrary() {
    dictionaryBox.hidden = dictionaryDark.parentElement!.hidden = !showEntry.checked;
    chooseIndex.disabled = chooseFolder.disabled = removeLibrary.disabled = picking;
    recheck.disabled = picking || checking;
    linkArchive.disabled = picking;
    linkArchive.hidden = library?.kind !== "mdict" || !!library.audio && !failure && (!checked || !!checked.recorded);
    accent.disabled = picking;
    removeLibrary.hidden = recheck.hidden = !library;
    expandedAudio.parentElement!.hidden = accent.parentElement!.hidden = dictionaryBox.hidden || !library?.audio || !localSpeech.checked;
    accent.value = library?.accent || "us";
    const label = (path: string) => path.split(/[\\/]/u).at(-1)!;
    const resolved = checked?.source || library;
    bind(libraryName, { text: resolved ? (resolved.kind === "folder" ? label(resolved.audio) :
      [label(resolved.index), resolved.audio && label(resolved.audio)].filter(Boolean).join(" · "))
      : ["支持欧路词典可用的 MDict 词典（MDX 词条、MDD 资源），也可选含 word.mp3 等录音的目录。",
        "Use an MDict dictionary compatible with Eudic (MDX entries and MDD resources), or a folder of recordings such as word.mp3."] });
    const applied = JSON.stringify(saved.pronunciationDictionary) === JSON.stringify(library)
      && !!saved.selectionDictionaryEnabled === showEntry.checked && saved.selectionLocalSpeech === localSpeech.checked
      && saved.selectionSpeechEnabled === selectionSpeech.checked;
    const info = libraryStatus(checked, showEntry.checked, localSpeech.checked && selectionSpeech.checked, applied, selectionSpeech.checked);
    libraryState.dataset.result = checking ? "checking" : failure ? "error" : info.result;
    bind(libraryState, { text: checking ? ["正在检查词条和录音…", "Checking entries and recordings…"] : failure || info.caption });
    libraryState.hidden = !checking && !failure && !info.caption;
  }
  function refreshLibrary() {
    showLibrary();
    if (showEntry.checked && library && !checked && !checking && !picking) void check();
  }
  showEntry.addEventListener("change", refreshLibrary);
  selectionSpeech.addEventListener("change", showLibrary);
  const speechExcluded = field(selection, ["不自动发音的语言", "Skip speech for"], config.selectionSpeechExcludedLanguages.join(", "), "text", "l4r-selection-speech-excluded-languages");
  bind(speechExcluded, { placeholder: ["留空则所有语言都发音", "Leave blank to include all languages"],
    title: ["根据选中文字的书写系统判断，无法判断时使用文献语言。多个语言代码用逗号分隔，如 zh, ja。",
      "Detected from the writing system, falling back to the item language. Separate codes with commas, e.g. zh, ja."] });
  const shortcuts = new Map<ShortcutAction, HTMLInputElement>();
  const shortcutRows = section(readingSection, "shortcuts", "keyboard", ["快捷键", "Keyboard shortcuts"]);
  text(shortcutRows.body, ["划词时按「词义模式」逐词或逐组移动。手动选中已识别的短语后，也会按词组移动。",
    "Selection shortcuts follow Word meanings. Selecting a recognized phrase also enables phrase navigation."], "small").className = "l4r-shortcut-hint";
  const shortcutNames: [ShortcutAction, Caption][] = [
    ["toggle", ["开始／暂停", "Play or pause"]], ["previous", ["上一句或上一个词", "Previous sentence or word"]],
    ["repeat", ["重听当前句或选词", "Replay sentence or selection"]], ["next", ["下一句或下一个词", "Next sentence or word"]], ["stop", ["退出听读", "Stop playback"]]
  ];
  for (const [action, label] of shortcutNames) {
    const input = field(shortcutRows.body, label, config.shortcuts[action], "text", "l4r-key-" + action);
    input.className = "l4r-shortcut"; input.dataset.action = action; input.readOnly = true;
    bind(input, { title: action === "stop" ? ["Esc 始终退出听读", "Esc always stops playback"] :
      ["按下新快捷键，Backspace 清空", "Press a new shortcut. Backspace clears it."] });
    input.addEventListener("keydown", event => {
      if (event.key === "Tab" || event.isComposing || (event.ctrlKey || event.metaKey) && /^(z|y)$/iu.test(event.key)) return;
      event.preventDefault();
      if (action === "stop") return;
      input.value = event.key === "Backspace" || event.key === "Delete" ? "" : eventShortcut(event) || input.value;
      updateDirty();
    });
    shortcuts.set(action, input);
  }
  action(shortcutRows.heading, ["恢复默认", "Reset"], ["恢复默认快捷键", "Reset keyboard shortcuts"], () => {
    for (const [action, input] of shortcuts) input.value = DEFAULT_SHORTCUTS[action]; updateDirty();
  });
  const advanced = section(readingSection, "advanced", "settings", ["高级选项", "Advanced"]).body;
  const budgets = details(advanced, ["预加载", "Preloading"]);
  const audioConcurrency = field(budgets, ["语音并发", "Speech concurrency"], String(config.buffering.audioConcurrency), "number");
  const translationConcurrency = field(budgets, ["翻译并发", "Translation concurrency"], String(config.buffering.translationConcurrency), "number");
  const seconds = field(budgets, ["音频预算（秒）", "Audio limit (seconds)"], String(config.buffering.seconds), "number");
  const bytes = field(budgets, ["内存预算（MiB）", "Memory limit (MiB)"], String(config.buffering.bytes / 1024 / 1024), "number");
  for (const input of [audioConcurrency, translationConcurrency]) { input.min = "1"; input.max = "8"; input.step = "1"; }
  seconds.min = "10"; seconds.max = "600"; bytes.min = "1"; bytes.max = "128";
  const maintenance = details(advanced, ["缓存与密钥", "Cache and API keys"]), actions = group(maintenance, "l4r-maintenance");
  action(actions, ["清空缓存", "Clear cache"], ["停止播放并清空内存缓存", "Stop playback and clear cached data"], () => {
    clearDictionary(); invalidate(); status(["已清空缓存。", "Cache cleared."]);
  });
  action(actions, ["清除密钥", "Remove keys"], ["清除此插件的所有密钥", "Remove all EchoRead API keys"], () => run(async () => {
    if (!win.confirm(t(["清除此插件所有配置的密钥？", "Remove API keys from all EchoRead profiles?"]))) return;
    stopTimer(); clearing = true; scheduled = again = false; pendingHistory.length = 0;
    takeSpeech(); takeTranslation();
    invalidate(); for (const r of requests) r.abort();
    explicitKeys.clear(); modelCatalogs.clear(); history.clear();
    for (const value of [config, saved]) {
      for (const p of [...value.speechProfiles, ...value.translationProfiles]) p.key = "";
      value.fish.key = value.translation.key = "";
    }
    renderSpeech(); renderTranslation();
    try { await clearCredentials(); status(["已清除所有密钥。", "All API keys removed."]); }
    finally { clearing = false; }
  })).className = "l4r-danger";
  root.append(message);
  readCommon = draft => ({ ...draft, settingsLanguage: settingsLanguage(language.value),
    translationEnabled: translated.checked, smoothPlayback: smooth.checked, selectionTranslationEnabled: selectionTranslated.checked, selectionSpeechEnabled: selectionSpeech.checked,
    selectionLocalSpeech: localSpeech.checked, selectionDictionaryEnabled: showEntry.checked, dictionaryDarkMode: dictionaryDark.checked,
    expandDictionaryAudio: expandedAudio.checked, pronunciationDictionary: library,
    selectionSpeechExcludedLanguages: draftSpeechExcludedLanguages(splitLanguages(speechExcluded.value)), consented: consent.checked,
    buffering: { audioConcurrency: Number(audioConcurrency.value), translationConcurrency: Number(translationConcurrency.value), seconds: Number(seconds.value), bytes: Number(bytes.value) * 1024 * 1024 },
    shortcuts: Object.fromEntries([...shortcuts].map(([action, input]) => [action, input.value])) as ProfileConfig["shortcuts"] });
  const history = new PreferenceHistory();
  let timer = 0, scheduled = false, again = false, clearing = false, editingDraft = false;
  const pendingHistory: Direction[] = [];
  const auto = text(root, "", "small"); auto.id = "l4r-save-state"; auto.hidden = true;
  const busy = () => saving || switching || clearing;
  const changed = () => configSignature(readDraft()) !== configSignature(saved);
  const state = (value: "saved" | "pending" | "saving" | "error") => {
    if (disposed) return;
    auto.dataset.state = value;
    if (checked) showLibrary();
    localSpeech.disabled = busy();
  };
  const stopTimer = () => { if (timer) win.clearTimeout(timer); timer = 0; };
  const apply = (value: ProfileConfig) => {
    editingDraft = false;
    config = structuredClone(value);
    explicitKeys.clear();
    language.value = settingsLanguage(config.settingsLanguage);
    smooth.checked = config.smoothPlayback;
    translated.checked = config.translationEnabled; selectionTranslated.checked = config.selectionTranslationEnabled;
    selectionSpeech.checked = config.selectionSpeechEnabled; consent.checked = config.consented;
    localSpeech.checked = config.selectionLocalSpeech; showEntry.checked = !!config.selectionDictionaryEnabled;
    dictionaryDark.checked = config.dictionaryDarkMode !== false;
    expandedAudio.checked = config.expandDictionaryAudio !== false;
    library = usableDictionary(config.pronunciationDictionary) ? config.pronunciationDictionary : undefined;
    checkId++; checking = picking = false; checked = failure = undefined; refreshLibrary();
    speechExcluded.value = config.selectionSpeechExcludedLanguages.join(", ");
    for (const [action, input] of shortcuts) input.value = config.shortcuts[action];
    audioConcurrency.value = String(config.buffering.audioConcurrency);
    translationConcurrency.value = String(config.buffering.translationConcurrency);
    seconds.value = String(config.buffering.seconds);
    bytes.value = String(config.buffering.bytes / 1024 / 1024);
    restoring = true;
    try { refreshProfileSelectors(); renderSpeech(); renderTranslation(); }
    finally { restoring = false; }
    labels.switchTo(root, settingsLanguage(config.settingsLanguage));
  };
  function normalize(draft: ProfileConfig) {
    for (const profile of draft.speechProfiles) {
      const lang = languageCode(profile.defaultLanguage);
      if (!lang) throw new Error("默认语言应为语言代码或名称，如 en、zh、English。");
      profile.defaultLanguage = lang;
    }
    draft.selectionSpeechExcludedLanguages = normalizeSpeechExcludedLanguages(draft.selectionSpeechExcludedLanguages);
    for (const profile of draft.translationProfiles) {
      profile.targetLanguage = translationTargetLanguage(profile.targetLanguage);
      profile.excludedLanguages = normalizeExcludedLanguages(profile.excludedLanguages);
      profile.glossMode = translationGlossMode(profile.glossMode);
      if (profile.preferredPhrases?.length) {
        const phrases = preferredPhrases(profile.preferredPhrases);
        if (phrases.length !== profile.preferredPhrases.length) {
          throw new Error(t(["请用逗号分隔不同短语。最多 64 个，每个 2–8 词且不超过 96 个字符。",
            "Separate distinct phrases with commas. Up to 64 phrases of 2–8 words and 96 characters each."]));
        }
        profile.preferredPhrases = phrases;
      }
    }
    for (const p of [...draft.speechProfiles, ...draft.translationProfiles]) {
      if (p.baseUrl || p.key) checkEndpoint(p);
    }
  }
  // Keep the editor and caret alive on ordinary writes. Never replace new
  // keystrokes with the result of an older, asynchronous Login Manager write.
  function synchronize(value: ProfileConfig) {
    for (const [input, key] of [[translated, "translationEnabled"], [selectionTranslated, "selectionTranslationEnabled"],
      [selectionSpeech, "selectionSpeechEnabled"], [localSpeech, "selectionLocalSpeech"]] as const) input.checked = value[key];
    config.selectionLocalSpeech = value.selectionLocalSpeech;
    config.selectionDictionaryEnabled = showEntry.checked = !!value.selectionDictionaryEnabled;
    config.dictionaryDarkMode = dictionaryDark.checked = value.dictionaryDarkMode !== false;
    config.expandDictionaryAudio = expandedAudio.checked = value.expandDictionaryAudio !== false; showLibrary();
    for (const p of [...config.speechProfiles, ...config.translationProfiles]) {
      const speech = "protocol" in p;
      const next = (speech ? value.speechProfiles : value.translationProfiles).find(profile => profile.id === p.id);
      if (!next) continue;
      p.key = next.key; p.keyEndpoint = next.keyEndpoint;
      if (p.id !== (speech ? config.activeSpeechProfileId : config.activeTranslationProfileId)) continue;
      const key = doc.getElementById("l4r-" + (speech ? "speech" : "translation") + "-key") as HTMLInputElement | null;
      if (key && p.key && doc.activeElement !== key) {
        key.value = ""; explicitKeys.delete(p.id);
        bind(key, { placeholder: ["已保存，留空保留", "Saved. Leave blank to keep."] });
      }
    }
    const target = doc.getElementById("l4r-translation-target-language") as HTMLInputElement | null;
    if (target && target.value.trim() && target !== doc.activeElement) target.value = draftTargetLanguage(target.value);
    const excluded = doc.getElementById("l4r-translation-excluded-languages") as HTMLInputElement | null;
    if (excluded && excluded.value.trim() && excluded !== doc.activeElement) {
      excluded.value = draftExcludedLanguages(splitLanguages(excluded.value)).join(", ");
    }
  }
  const finish = () => {
    if (clearing) return;
    while (pendingHistory.length && !disposed && !busy()) move(pendingHistory.shift()!);
    if (again && !busy()) {
      again = false; void flush();
    }
  };
  async function flush(direction?: Direction) {
    stopTimer(); scheduled = false;
    if (busy()) { again = true; return; }
    const before = saved, edit = configSignature(readDraft());
    const draft = direction ? history.target(direction, before) : structuredClone(readDraft());
    if (!draft || !direction && edit === configSignature(before)) { state("saved"); return; }
    saving = true; state("saving");
    const deleted = [...before.speechProfiles, ...before.translationProfiles].filter(profile =>
      ![...draft.speechProfiles, ...draft.translationProfiles].some(p => p.id === profile.id));
    try {
      normalize(draft);
      if (direction && draft.selectionLocalSpeech !== before.selectionLocalSpeech &&
        configSignature({ ...draft, selectionLocalSpeech: before.selectionLocalSpeech }) === configSignature(before)) {
        await setSelectionLocalSpeech(draft.selectionLocalSpeech);
      } else {
        await saveConfig(draft, { preserveLocalSpeech: !direction || draft.selectionLocalSpeech === before.selectionLocalSpeech, baseline: before });
      }
      if (clearing) return;
      const latest = await loadConfig();
      if (clearing) return;
      if (!disposed && (direction || configSignature(historySnapshot(before)) !== configSignature(historySnapshot(draft)))) {
        history.record(before, direction, draft);
      }
      saved = latest;
      if (!disposed && configSignature(readDraft()) === edit) {
        if (direction) apply(latest); else synchronize(latest);
      }
      if (JSON.stringify(before.pronunciationDictionary) !== JSON.stringify(latest.pronunciationDictionary) ||
        before.selectionLocalSpeech !== latest.selectionLocalSpeech && !latest.selectionLocalSpeech) clearDictionary();
      notifyChange(before, latest, invalidate);
      if (!disposed) status(credentialWarning ? notice(credentialWarning) : "", !!credentialWarning);
      for (const p of deleted) if (p.baseUrl) await removeProfileCredentials(p);
    } catch (error) {
      showError(error);
    } finally {
      saving = false;
      if (!clearing && !disposed) state(changed() ? (again || timer ? "pending" : "error") : "saved");
      finish();
    }
  }
  function move(direction: Direction) {
    if (disposed || clearing) return;
    stopTimer();
    if (busy()) { if (pendingHistory.length < 30) pendingHistory.push(direction); return; }
    if (changed()) {
      if (direction === "undo") { apply(saved); state("saved"); status(""); }
      return;
    }
    if (history.can(direction)) void flush(direction);
  }
  const schedule = (mode: "soon" | "text" | "edit") => {
    if (disposed || clearing) return;
    stopTimer(); editingDraft = mode === "edit";
    if (!changed() && !busy()) {
      if (auto.dataset.state === "error") status("");
      state("saved"); return;
    }
    state(busy() ? "saving" : "pending");
    if (editingDraft) { scheduled = again = false; return; }
    if (mode === "text") timer = win.setTimeout(() => { void flush(); }, 420);
    else if (!scheduled) {
      scheduled = true;
      void Promise.resolve().then(() => { if (scheduled && !disposed && !timer) void flush(); else scheduled = false; });
    }
  };
  updateDirty = () => schedule("soon");
  localSpeech.addEventListener("change", () => {
    if (busy() || disposed) return;
    const enabled = localSpeech.checked;
    if (enabled === saved.selectionLocalSpeech) return;
    switching = true; state("saving"); showLibrary();
    void setSelectionLocalSpeech(enabled).then(() => {
      if (!disposed) history.record(saved, undefined, { ...saved, selectionLocalSpeech: enabled });
      saved.selectionLocalSpeech = config.selectionLocalSpeech = enabled;
      if (!enabled) clearDictionary();
      invalidate("selectionSpeech");
    }, error => {
      localSpeech.checked = saved.selectionLocalSpeech; showLibrary(); showError(error);
    }).finally(() => {
      switching = false; if (!disposed) state(changed() ? "pending" : "saved"); finish();
    });
  });
  root.addEventListener("input", event => {
    const input = event.target as HTMLInputElement;
    if (input === localSpeech) return;
    // Never commit a partial secret, a composing character or a model edit
    // which the picker still allows the user to cancel with Escape.
    const editing = input.id.endsWith("-key") || input.id.endsWith("-model") && !input.readOnly;
    schedule(editing || (event as InputEvent).isComposing ? "edit" : "text");
  });
  root.addEventListener("compositionend", event => {
    const input = event.target as HTMLInputElement;
    schedule(input.id.endsWith("-key") || input.id.endsWith("-model") && !input.readOnly ? "edit" : "text");
  });
  root.addEventListener("change", event => { if (event.target !== localSpeech) updateDirty(); });
  root.addEventListener("focusout", () => { if (timer) updateDirty(); });
  root.addEventListener("keydown", event => {
    if (event.altKey || event.isComposing || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    const target = event.target as HTMLInputElement;
    if (target.tagName.toLowerCase() === "input" && !target.readOnly && target.type !== "checkbox" &&
      (target.id.endsWith("-key") || target.id.endsWith("-model") || changed())) return;
    event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation?.();
    move(key === "y" || event.shiftKey ? "redo" : "undo");
  }, true);
  refreshProfileSelectors(); renderSpeech(); renderTranslation(); host.replaceChildren(root);
  state("saved");
  refreshLibrary();
  void scanLanguages(lifetime.signal, () => { if (!disposed) drawVoices(); }).catch(error => { if (!lifetime.signal.aborted) showError(error); });
  const dispose = () => {
    if (disposed) return;
    if (!editingDraft && (timer || scheduled || !busy() && changed())) void flush();
    disposed = true; stopTimer(); scheduled = false; lifetime.abort(); revision++; disposeSpeechModels(); disposeTranslationModels();
    history.clear(); pendingHistory.length = 0; explicitKeys.clear(); modelCatalogs.clear();
    for (const request of requests) request.abort(); win.removeEventListener("unload", dispose);
  };
  win.addEventListener("unload", dispose, { once: true }); return dispose;
}
