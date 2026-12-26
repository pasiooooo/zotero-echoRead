// SPDX-License-Identifier: AGPL-3.0-only
import { credentialWarning, clearCredentials, loadConfig, removeProfileCredentials, saveConfig } from "./settings";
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
    activeSpeechProfileId: config.activeSpeechProfileId, activeTranslationProfileId: config.activeTranslationProfileId,
    speechProfiles: config.speechProfiles.map(p => ({ id: p.id, name: p.name.trim(), protocol: p.protocol, baseUrl: p.baseUrl.trim(), key: p.key, model: p.model.trim(),
      defaultLanguage: languageCode(p.defaultLanguage) || p.defaultLanguage.trim(), randomRepeat: p.randomRepeat !== false, instructions: (p.instructions || "").trim(),
      voices: Object.entries(p.voices).filter(([, choice]) => choice.voiceId || choice.repeatVoiceIds.length)
        .sort(([a], [b]) => a.localeCompare(b)).map(([language, choice]) => [language, choice.voiceId, choice.repeatVoiceIds]) })),
    translationProfiles: config.translationProfiles.map(({ id, name, baseUrl, key, model, targetLanguage, excludedLanguages, glossMode }) => ({ id, name: name.trim(), baseUrl: baseUrl.trim(), key, model: model.trim(),
      targetLanguage: draftTargetLanguage(targetLanguage), excludedLanguages: draftExcludedLanguages(excludedLanguages), glossMode: translationGlossMode(glossMode) })),
    translationEnabled: config.translationEnabled, selectionTranslationEnabled: config.selectionTranslationEnabled, selectionSpeechEnabled: config.selectionSpeechEnabled,
    selectionSpeechExcludedLanguages: draftSpeechExcludedLanguages(config.selectionSpeechExcludedLanguages), consented: config.consented,
    shortcuts: Object.entries(config.shortcuts).sort(([a], [b]) => a.localeCompare(b)),
    buffering: [config.buffering.audioConcurrency, config.buffering.translationConcurrency, config.buffering.seconds, config.buffering.bytes]
  });
}

export async function mountPreferences(win: Window, invalidate: () => void, fetcher?: Fetcher): Promise<() => void> {
  const doc = win.document, host = doc.getElementById("l4r-settings-content");
  if (!host) throw new Error(`${PLUGIN_NAME} preferences container missing`);
  let config = await loadConfig(), disposed = false, revision = 0;
  const locale = (typeof Zotero !== "undefined" && Zotero.locale) || doc.documentElement?.lang || "zh-CN";
  const labels = preferenceLabels(settingsLanguage(config.settingsLanguage), locale);
  const { bind, t } = labels;
  let savedSignature = configSignature(config), saving = false, updateDirty = () => {};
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
  const removed: (SpeechProfile | TranslationProfile)[] = [];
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
  const run = (task: () => void | Promise<void>) => { void Promise.resolve().then(task).catch(showError).finally(() => updateDirty()); };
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
    const load = async (force = false) => {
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
    for (const source of sources) { source.addEventListener("input", schedule); source.addEventListener("change", schedule); }
    void Promise.resolve().then(() => load());
    return {
      refresh: () => { void load(true); },
      dispose: () => {
        inactive = true; cancel();
        for (const source of sources) { source.removeEventListener("input", schedule); source.removeEventListener("change", schedule); }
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
  text(intro, ["逐句听读 PDF，划选文字查看翻译和解析。", "Listen to PDFs and translate selected text."]);
  const language = select(header, ["设置语言", "Settings language"], [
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
    }));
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
    if (p.protocol === "fish" && p.key) refresh.click();
  }
  speechActions.append(tool("plus", ["新增语音配置", "Add speech profile"], () => run(() => { takeSpeech(); const p = newSpeechProfile(); config.speechProfiles.push(p); config.activeSpeechProfileId = p.id; refreshProfileSelectors(); renderSpeech(); })));
  speechActions.append(tool("copy", ["复制配置但不复制密钥", "Duplicate speech profile without its key"], () => run(() => { takeSpeech(); const p = config.speechProfiles.find(v => v.id === config.activeSpeechProfileId); if (!p) return; const copy = copySpeechProfile(p); copy.name = p.name + t([" 副本", " copy"]); config.speechProfiles.push(copy); config.activeSpeechProfileId = copy.id; refreshProfileSelectors(); renderSpeech(); })));
  speechActions.append(tool("trash", ["删除语音配置", "Delete speech profile"], () => run(() => {
    const p = config.speechProfiles.find(v => v.id === config.activeSpeechProfileId); if (!p || !win.confirm(t([`删除语音配置“${p.name}”？保存后生效。`, `Delete speech profile “${p.name}” on save?`]))) return;
    removed.push(p); config.speechProfiles = config.speechProfiles.filter(v => v !== p); config.activeSpeechProfileId = config.speechProfiles[0]?.id || ""; refreshProfileSelectors(); renderSpeech();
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
    bind(glossMode, { aria: ["词义模式", "Word meanings"], title: ["默认逐个单词释义。允许词组时，模型可按语义组合相邻的词。",
      "Show single words by default, or let the model group adjacent words into phrases."] });
    readTranslation = () => withKey({ ...p, name: name.value.trim(), baseUrl: base.value.trim(), model: model.value.trim(), targetLanguage: draftTargetLanguage(target.value),
      excludedLanguages: draftExcludedLanguages(excluded.value.split(/[,，;；、\s]+/u).filter(Boolean)), glossMode: translationGlossMode(glossMode.value) }, key.value);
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
  translationActions.append(tool("trash", ["删除翻译配置", "Delete translation profile"], () => run(() => { const p = config.translationProfiles.find(v => v.id === config.activeTranslationProfileId); if (!p || !win.confirm(t([`删除翻译配置“${p.name}”？保存后生效。`, `Delete translation profile “${p.name}” on save?`]))) return; removed.push(p); config.translationProfiles = config.translationProfiles.filter(v => v !== p); config.activeTranslationProfileId = config.translationProfiles[0]?.id || ""; refreshProfileSelectors(); renderTranslation(); })));
  translationSelect.addEventListener("change", () => run(() => { const id = translationSelect.value; try { takeTranslation(); config.activeTranslationProfileId = id; renderTranslation(); } finally { translationSelect.value = config.activeTranslationProfileId; } }));
  const privacy = section(readingSection, "privacy", "shield", ["服务发送范围", "Data sharing"]).body;
  const consent = checkbox(privacy, ["允许向所选服务发送内容", "Allow sending content to selected services"], config.consented, "l4r-consent", [
    "朗读会发送句子或选区。翻译和结构分析还可能发送相邻上下文和词表。声音由 AI 生成。",
    "Speech sends sentences or selections. Translation and analysis may also send nearby context and vocabulary. Voices are AI-generated."
  ]);
  if (!config.consented) showTab(2);
  const selection = section(readingSection, "selection", "selectionTranslate", ["划选发音", "Selection speech"]).body;
  const selectionSpeech = checkbox(selection, ["仅划选时自动发音", "Speak selected text"], config.selectionSpeechEnabled, "l4r-selection-speech-enabled", [
    "只发送选中文字，使用当前语音配置。听读或暂停时停用，关闭划词翻译后仍可发音。",
    "Sends just the selection to your speech service. Works without translation, except during playback or pause."
  ]);
  const speechExcluded = field(selection, ["不自动发音的语言", "Skip speech for"], config.selectionSpeechExcludedLanguages.join(", "), "text", "l4r-selection-speech-excluded-languages");
  bind(speechExcluded, { placeholder: ["留空则所有语言都发音", "Leave blank to include all languages"],
    title: ["根据选中文字的书写系统判断，无法判断时使用文献语言。多个语言代码用逗号分隔，如 zh, ja。",
      "Detected from the writing system, falling back to the item language. Separate codes with commas, e.g. zh, ja."] });
  const shortcuts = new Map<ShortcutAction, HTMLInputElement>();
  const shortcutRows = section(readingSection, "shortcuts", "keyboard", ["快捷键", "Keyboard shortcuts"]);
  const shortcutNames: [ShortcutAction, Caption][] = [
    ["toggle", ["开始／暂停", "Play or pause"]], ["previous", ["上一句", "Previous sentence"]],
    ["repeat", ["重听当前句", "Replay sentence"]], ["next", ["下一句", "Next sentence"]], ["stop", ["退出听读", "Stop playback"]]
  ];
  for (const [action, label] of shortcutNames) {
    const input = field(shortcutRows.body, label, config.shortcuts[action], "text", "l4r-key-" + action);
    input.className = "l4r-shortcut"; input.dataset.action = action; input.readOnly = true;
    bind(input, { title: action === "stop" ? ["Esc 始终退出听读", "Esc always stops playback"] :
      ["按下新快捷键，Backspace 清空", "Press a new shortcut. Backspace clears it."] });
    input.addEventListener("keydown", event => {
      if (event.key === "Tab" || event.isComposing) return;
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
    invalidate(); status(["已清空缓存。", "Cache cleared."]);
  });
  action(actions, ["清除密钥", "Remove keys"], ["清除此插件的所有密钥", "Remove all EchoRead API keys"], () => run(async () => {
    if (!win.confirm(t(["清除此插件所有配置的密钥？", "Remove API keys from all EchoRead profiles?"]))) return;
    takeSpeech(); takeTranslation();
    invalidate(); for (const r of requests) r.abort();
    for (const p of [...config.speechProfiles, ...config.translationProfiles]) p.key = "";
    renderSpeech(); renderTranslation(); await clearCredentials(); status(["已清除所有密钥。", "All API keys removed."]);
  })).className = "l4r-danger";
  root.append(message); const footer = html(doc, "footer"); root.append(footer);
  readCommon = draft => ({ ...draft, settingsLanguage: settingsLanguage(language.value),
    translationEnabled: translated.checked, selectionTranslationEnabled: selectionTranslated.checked, selectionSpeechEnabled: selectionSpeech.checked,
    selectionSpeechExcludedLanguages: draftSpeechExcludedLanguages(splitLanguages(speechExcluded.value)), consented: consent.checked,
    buffering: { audioConcurrency: Number(audioConcurrency.value), translationConcurrency: Number(translationConcurrency.value), seconds: Number(seconds.value), bytes: Number(bytes.value) * 1024 * 1024 },
    shortcuts: Object.fromEntries([...shortcuts].map(([action, input]) => [action, input.value])) as ProfileConfig["shortcuts"] });
  const save = action(footer, ["保存", "Save"], ["保存全部设置", "Save all settings"], () => run(async () => {
    saving = true; updateDirty();
    try {
      takeSpeech(); takeTranslation(); config = readCommon(config);
      for (const profile of config.speechProfiles) {
        const language = languageCode(profile.defaultLanguage);
        if (!language) throw new Error("默认语言应为语言代码或名称，如 en、zh、English。");
        profile.defaultLanguage = language;
      }
      config.selectionSpeechExcludedLanguages = normalizeSpeechExcludedLanguages(config.selectionSpeechExcludedLanguages);
      for (const profile of config.translationProfiles) {
        profile.targetLanguage = translationTargetLanguage(profile.targetLanguage);
        profile.excludedLanguages = normalizeExcludedLanguages(profile.excludedLanguages);
        profile.glossMode = translationGlossMode(profile.glossMode);
      }
      for (const profile of [...config.speechProfiles, ...config.translationProfiles]) {
        if (profile.baseUrl) checkEndpoint(profile);
      }
      await saveConfig(config); invalidate();
      for (const p of removed.splice(0)) if (p.baseUrl) await removeProfileCredentials(p);
      config = await loadConfig(); explicitKeys.clear(); savedSignature = configSignature(config); refreshProfileSelectors(); renderSpeech(); renderTranslation();
      status(credentialWarning ? notice(credentialWarning) : ["已保存。", "Settings saved."], !!credentialWarning);
    } finally { saving = false; updateDirty(); }
  })); save.id = "l4r-save"; save.className = "l4r-primary";
  updateDirty = () => { if (!disposed) save.disabled = saving || configSignature(readDraft()) === savedSignature; };
  root.addEventListener("input", updateDirty); root.addEventListener("change", updateDirty);
  refreshProfileSelectors(); renderSpeech(); renderTranslation(); host.replaceChildren(root);
  updateDirty();
  void scanLanguages(lifetime.signal, () => { if (!disposed) drawVoices(); }).catch(error => { if (!lifetime.signal.aborted) showError(error); });
  const dispose = () => {
    disposed = true; lifetime.abort(); revision++; disposeSpeechModels(); disposeTranslationModels();
    for (const request of requests) request.abort(); win.removeEventListener("unload", dispose);
  };
  win.addEventListener("unload", dispose, { once: true }); return dispose;
}
