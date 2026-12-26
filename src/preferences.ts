// SPDX-License-Identifier: AGPL-3.0-only
import { credentialWarning, clearCredentials, loadConfig, removeProfileCredentials, saveConfig } from "./settings";
import { PLUGIN_NAME } from "./branding";
import { builtinVoices, discoverModels, discoverSpeechModels, discoverVoices } from "./discovery";
import { copySpeechProfile, DEFAULT_SHORTCUTS, languageCode, newSpeechProfile, profileIdentity, voiceLanguages, translationTargetLanguage, normalizeExcludedLanguages, normalizeSpeechExcludedLanguages, translationGlossMode } from "./profiles";
import { knownLanguages, scanLanguages } from "./languages";
import { eventShortcut } from "./shortcuts";
import { button, html, iconButton, installStyle } from "./ui";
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
  installStyle(doc);
  let config = await loadConfig(), disposed = false, revision = 0;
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
  const root = html(doc, "section"); root.className = "l4r-settings";
  const text = (parent: Element, value: string, tag: "p" | "h2" | "h3" = "p") => {
    const node = html(doc, tag); node.textContent = value; parent.append(node); return node;
  };
  const group = (parent: Element, className: string) => { const node = html(doc, "div"); node.className = className; parent.append(node); return node; };
  const field = (parent: Element, label: string, value = "", type = "text", id?: string) => {
    const wrapper = html(doc, "label"); wrapper.textContent = label;
    const input = html(doc, "input"); input.type = type; input.autocomplete = "off"; input.value = value;
    if (id) input.id = id;
    wrapper.append(input); parent.append(wrapper); return input;
  };
  const select = (parent: Element, label: string, options: [string, string][], value: string, id?: string) => {
    const wrapper = html(doc, "label"); wrapper.textContent = label;
    const input = html(doc, "select"); if (id) input.id = id; input.setAttribute("aria-label", label);
    for (const [id, name] of options) { const o = html(doc, "option"); o.value = id; o.textContent = name; input.append(o); }
    input.value = value; wrapper.append(input); parent.append(wrapper); return input;
  };
  const checkbox = (parent: Element, label: string, checked: boolean, id?: string) => {
    const wrapper = html(doc, "label"); wrapper.className = "l4r-check";
    const input = html(doc, "input"); input.type = "checkbox"; input.checked = checked; if (id) input.id = id;
    const copy = html(doc, "span"); copy.textContent = label; wrapper.append(input, copy); parent.append(wrapper); return input;
  };
  const details = (parent: Element, label: string) => {
    const node = html(doc, "details"), summary = html(doc, "summary"); summary.textContent = label; node.append(summary); parent.append(node);
    return group(node, "l4r-fields l4r-details-body");
  };
  const modelField = (parent: Element, value: string, id: string, catalogId: string, onSelect: () => void) => {
    const field = html(doc, "div"); field.className = "l4r-model-field";
    const label = html(doc, "label"); label.textContent = "模型";
    const picker = createModelPicker(win, value, id, catalogId, onSelect);
    label.htmlFor = id; field.append(label, picker.element); parent.append(field); modelPickers.add(picker);
    return picker;
  };
  const syncName = (input: HTMLInputElement, picker: HTMLSelectElement, id: string) => {
    const sync = () => {
      for (const option of picker.children) if ((option as HTMLOptionElement).value === id) option.textContent = input.value.trim() || "未命名配置";
    };
    input.addEventListener("input", sync); input.addEventListener("change", sync);
  };
  const message = html(doc, "p"); message.className = "l4r-settings-message"; message.setAttribute("role", "status"); message.textContent = credentialWarning;
  const showError = (error: unknown) => { if (!disposed) message.textContent = error instanceof Error ? error.message : String(error); };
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
        picker.setModels([]); picker.setError("填写服务地址和密钥后会自动获取模型，也可双击编辑。"); return;
      }
      let identity: string;
      try { identity = publicCatalog ? profileIdentity(snapshot) : checkEndpoint(snapshot); }
      catch (error) { picker.setModels([]); picker.setError(error instanceof Error ? error.message : String(error)); return; }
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
          picker.setModels([]); picker.setError("获取模型失败：" + (error instanceof Error ? error.message : String(error)));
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
  const title = group(root, "l4r-heading");
  if (typeof rootURI === "string") { const image = html(doc, "img"); image.src = rootURI.replace(/\/$/u, "") + "/content/icons/icon.png"; image.alt = ""; title.append(image); }
  text(title, PLUGIN_NAME, "h2");
  const tabs = group(root, "l4r-tabs"); tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", `${PLUGIN_NAME} 设置`);
  const panels: HTMLElement[] = [], tabButtons: HTMLButtonElement[] = [];
  const showTab = (index: number) => {
    for (const picker of modelPickers) picker.close();
    panels.forEach((panel, i) => { panel.hidden = i !== index; tabButtons[i].setAttribute("aria-selected", String(i === index)); tabButtons[i].tabIndex = i === index ? 0 : -1; });
  };
  for (const [index, name] of ["语音", "翻译", "阅读"].entries()) {
    const tab = button(doc, name, name + "设置", () => showTab(index)); tab.id = `l4r-tab-${index}`; tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", `l4r-panel-${index}`); tabs.append(tab); tabButtons.push(tab);
    const panel = html(doc, "section"); panel.id = `l4r-panel-${index}`; panel.setAttribute("role", "tabpanel"); panel.setAttribute("aria-labelledby", tab.id);
    root.append(panel); panels.push(panel);
    tab.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault(); const next = event.key === "Home" ? 0 : event.key === "End" ? 2 : (index + (event.key === "ArrowRight" ? 1 : 2)) % 3;
      showTab(next); tabButtons[next].focus();
    });
  }
  showTab(0);
  const [speechSection, translationSection, readingSection] = panels;
  const speechRow = group(speechSection, "l4r-profile-row");
  const speechSelect = select(speechRow, "语音配置", [], "", "l4r-speech-profile");
  const speechActions = group(speechRow, "");
  const speechPanel = group(speechSection, "l4r-fields");
  let takeSpeech = () => {}, drawVoices: (collect?: boolean) => void = () => {};
  const translationRow = group(translationSection, "l4r-profile-row");
  const translationSelect = select(translationRow, "翻译配置", [], "", "l4r-translation-profile");
  const translationActions = group(translationRow, ""), translationPanel = group(translationSection, "l4r-fields");
  const refreshProfileSelectors = () => {
    for (const [element, profiles, id] of [[speechSelect, config.speechProfiles, config.activeSpeechProfileId], [translationSelect, config.translationProfiles, config.activeTranslationProfileId]] as const) {
      element.replaceChildren(); for (const p of profiles) { const o = html(doc, "option"); o.value = p.id; o.textContent = p.name; element.append(o); } element.value = id;
    }
  };
  function renderSpeech() {
    disposeSpeechModels(); disposeSpeechModels = () => {};
    revision++; speechPanel.replaceChildren();
    const p = config.speechProfiles.find(v => v.id === config.activeSpeechProfileId);
    if (!p) { takeSpeech = drawVoices = () => {}; readSpeech = () => undefined; text(speechPanel, "添加语音配置，连接你的朗读服务。"); return; }
    const name = field(speechPanel, "配置名称", p.name, "text", "l4r-speech-name"); name.parentElement!.className = "l4r-profile-name"; syncName(name, speechSelect, p.id);
    const protocol = select(speechPanel, "语音服务", [["fish", "Fish Audio"], ["openai-realtime", "OpenAI Realtime"], ["openai-speech", "OpenAI 兼容 Speech"], ["index", "IndexTTS"]], p.protocol, "l4r-speech-protocol");
    const base = field(speechPanel, "服务地址", p.baseUrl, "url", "l4r-speech-url");
    const connection = group(speechPanel, "l4r-grid");
    const key = field(connection, "API Key", "", "password", "l4r-speech-key"); key.placeholder = p.key ? "已保存，留空保留" : "输入服务密钥";
    const modelRow = group(connection, "l4r-model-row");
    const picker = modelField(modelRow, p.model, "l4r-speech-model", "l4r-speech-model-catalog", () => {
      takeSpeech(); if (p.protocol.startsWith("openai")) { p.voiceCatalog = builtinVoices(p); drawVoices(); } updateDirty();
    });
    const model = picker.input;
    const heading = group(speechPanel, "l4r-subheading"); text(heading, "朗读音色", "h3");
    const voices = group(speechPanel, "l4r-voices"), voiceSelects = new Map<string, HTMLSelectElement>();
    const collectVoices = () => { for (const [lang, input] of voiceSelects) p.voices[lang] = { voiceId: input.value, repeatVoiceIds: p.voices[lang]?.repeatVoiceIds || [] }; };
    const random = checkbox(speechPanel, "重听时随机换音色", p.randomRepeat !== false, "l4r-random-repeat");
    random.title = "自动选择同语言音色，只影响当前句重听；连续朗读保持选定音色。";
    const advanced = details(speechPanel, "更多语音选项");
    const fallback = field(advanced, "默认语言", p.defaultLanguage, "text", "l4r-speech-default-language");
    fallback.title = "条目未填写语言时使用，例如 en、zh。";
    const instructions = p.protocol === "openai-speech" ? field(advanced, "声音风格（可选）", p.instructions || "") : undefined;
    if (p.protocol !== "fish") text(advanced, p.protocol === "index" ? "连接已部署的 IndexTTS bridge；当前支持句级同步。" : "当前接口支持句级同步。", "p");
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
        const options: [string, string][] = [["", p.protocol === "fish" ? "服务默认音色" : "选择音色"]];
        for (const voice of list) options.push([voice.id, voice.name + (!voice.languages.length ? "（语言未标注）" : "")]);
        if (choice.voiceId && !list.some(v => v.id === choice.voiceId)) options.push([choice.voiceId, "已保存 · " + choice.voiceId]);
        const row = group(voices, "l4r-voice-row"), label = html(doc, "label"), langName = html(doc, "span");
        langName.className = "l4r-language-name"; langName.textContent = lang === "zh" ? "中文" : lang === "en" ? "英文" : lang;
        label.append(langName); row.append(label);
        const input = html(doc, "select"); input.dataset.language = lang; input.setAttribute("aria-label", langName.textContent + "朗读音色");
        for (const [id, value] of options) { const o = html(doc, "option"); o.value = id; o.textContent = value; input.append(o); }
        input.value = choice.voiceId; label.append(input); voiceSelects.set(lang, input);
        row.append(iconButton(doc, "settings", "手填音色", "手动填写 " + lang + " 音色 ID", () => {
          const id = win.prompt("音色 ID", input.value); if (id === null) return;
          collectVoices(); p.voices[lang] = { ...p.voices[lang], voiceId: id.trim() };
          if (id.trim() && !p.voiceCatalog.some(v => v.id === id.trim())) p.voiceCatalog.push({ id: id.trim(), name: id.trim(), languages: [lang] });
          drawVoices(false); updateDirty();
        }));
      }
    };
    drawVoices();
    const refresh = button(doc, "刷新音色", "获取音色名称，保留当前选择", () => run(async () => {
      takeSpeech(); const version = revision, snapshot = structuredClone(p), identity = checkEndpoint(snapshot); refresh.disabled = true;
      try {
        const result = await request(signal => discoverVoices(snapshot, signal, fetcher));
        if (disposed || version !== revision || !matchesRequest(readSpeech(), identity, snapshot.key)) return;
        const old = p.voiceCatalog;
        p.voiceCatalog = result.voices.map(v => ({ ...v, languages: v.languages.length ? v.languages : old.find(o => o.id === v.id)?.languages || [] }));
        for (const v of old) if (!p.voiceCatalog.some(o => o.id === v.id)) p.voiceCatalog.push(v);
        refresh.title = `已获取 ${result.voices.length} 个音色${result.limited ? "，目录可能不完整" : ""}`; drawVoices();
      } finally { if (!disposed) refresh.disabled = false; }
    })); heading.append(refresh);
    let reloadModels = () => {};
    const refreshModels = iconButton(doc, "refresh", "刷新模型", "刷新语音模型列表", () => reloadModels());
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
  speechActions.append(iconButton(doc, "plus", "新增", "新增语音配置", () => run(() => { takeSpeech(); const p = newSpeechProfile(); config.speechProfiles.push(p); config.activeSpeechProfileId = p.id; refreshProfileSelectors(); renderSpeech(); })));
  speechActions.append(iconButton(doc, "copy", "复制", "复制配置但不复制密钥", () => run(() => { takeSpeech(); const p = config.speechProfiles.find(v => v.id === config.activeSpeechProfileId); if (!p) return; const copy = copySpeechProfile(p); config.speechProfiles.push(copy); config.activeSpeechProfileId = copy.id; refreshProfileSelectors(); renderSpeech(); })));
  speechActions.append(iconButton(doc, "trash", "删除", "删除语音配置", () => run(() => {
    const p = config.speechProfiles.find(v => v.id === config.activeSpeechProfileId); if (!p || !win.confirm(`删除语音配置“${p.name}”？保存后生效。`)) return;
    removed.push(p); config.speechProfiles = config.speechProfiles.filter(v => v !== p); config.activeSpeechProfileId = config.speechProfiles[0]?.id || ""; refreshProfileSelectors(); renderSpeech();
  })));
  speechSelect.addEventListener("change", () => run(() => { const id = speechSelect.value; try { takeSpeech(); config.activeSpeechProfileId = id; renderSpeech(); } finally { speechSelect.value = config.activeSpeechProfileId; } }));

  let takeTranslation = () => {};
  function renderTranslation() {
    disposeTranslationModels(); disposeTranslationModels = () => {};
    translationPanel.replaceChildren(); const p = config.translationProfiles.find(v => v.id === config.activeTranslationProfileId);
    if (!p) { takeTranslation = () => {}; readTranslation = () => undefined; text(translationPanel, "添加兼容 OpenAI 的翻译接口。"); return; }
    const name = field(translationPanel, "配置名称", p.name, "text", "l4r-translation-name"); name.parentElement!.className = "l4r-profile-name"; syncName(name, translationSelect, p.id);
    const base = field(translationPanel, "服务地址", p.baseUrl, "url", "l4r-translation-url"); base.placeholder = "https://…/v1";
    const key = field(translationPanel, "API Key", "", "password", "l4r-translation-key"); key.placeholder = p.key ? "已保存，留空保留" : "输入服务密钥";
    const modelRow = group(translationPanel, "l4r-model-row");
    const picker = modelField(modelRow, p.model, "l4r-translation-model", "l4r-translation-model-catalog", () => updateDirty());
    const model = picker.input;
    const languageRow = group(translationPanel, "l4r-grid");
    const target = field(languageRow, "目标语言", p.targetLanguage || "zh", "text", "l4r-translation-target-language");
    target.placeholder = "zh"; target.title = "句译与词义使用的语言，如 zh、en、ja、zh-Hant；留空使用 zh（简体中文）。";
    const excluded = field(languageRow, "排除的文献语言", (p.excludedLanguages || []).join(", "), "text", "l4r-translation-excluded-languages");
    excluded.placeholder = "zh"; excluded.title = "多个语言用逗号分隔；留空默认 zh。zh 同时匹配 zh-CN、zh-TW。按条目语言或工具栏的本次覆盖判断，跳过句译与词义，继续朗读。";
    const glossMode = select(translationPanel, "词义模式", [["word", "单个词"], ["phrase", "允许按语义组合词组"]], translationGlossMode(p.glossMode), "l4r-translation-gloss-mode");
    glossMode.title = "默认逐个单词释义；允许词组时，由模型按语义组合连续词，不拼接无关释义。";
    readTranslation = () => withKey({ ...p, name: name.value.trim(), baseUrl: base.value.trim(), model: model.value.trim(), targetLanguage: draftTargetLanguage(target.value),
      excludedLanguages: draftExcludedLanguages(excluded.value.split(/[,，;；、\s]+/u).filter(Boolean)), glossMode: translationGlossMode(glossMode.value) }, key.value);
    takeTranslation = () => { Object.assign(p, readTranslation()); };
    bindKeyInput(key, readTranslation);
    let reloadModels = () => {};
    const refresh = iconButton(doc, "refresh", "刷新模型", "刷新翻译模型列表", () => reloadModels());
    refresh.dataset.action = "refresh-translation-models"; modelRow.append(refresh);
    const discovery = attachModelDiscovery(picker, refresh, readTranslation, [base, key], (snapshot, signal) => discoverModels(snapshot.baseUrl, snapshot.key, signal, fetcher));
    reloadModels = discovery.refresh; disposeTranslationModels = discovery.dispose;
  }
  translationActions.append(iconButton(doc, "plus", "新增", "新增翻译配置", () => run(() => { takeTranslation(); const p = { id: crypto.randomUUID(), name: "新的翻译接口", baseUrl: "", key: "", model: "", targetLanguage: "zh", excludedLanguages: ["zh"], glossMode: "word" as const }; config.translationProfiles.push(p); config.activeTranslationProfileId = p.id; refreshProfileSelectors(); renderTranslation(); })));
  translationActions.append(iconButton(doc, "copy", "复制", "复制翻译配置，不复制密钥", () => run(() => { takeTranslation(); const p = config.translationProfiles.find(v => v.id === config.activeTranslationProfileId); if (!p) return; const copy = { ...p, id: crypto.randomUUID(), name: p.name + " 副本", key: "", keyEndpoint: undefined }; config.translationProfiles.push(copy); config.activeTranslationProfileId = copy.id; refreshProfileSelectors(); renderTranslation(); })));
  translationActions.append(iconButton(doc, "trash", "删除", "删除翻译配置", () => run(() => { const p = config.translationProfiles.find(v => v.id === config.activeTranslationProfileId); if (!p || !win.confirm(`删除翻译配置“${p.name}”？保存后生效。`)) return; removed.push(p); config.translationProfiles = config.translationProfiles.filter(v => v !== p); config.activeTranslationProfileId = config.translationProfiles[0]?.id || ""; refreshProfileSelectors(); renderTranslation(); })));
  translationSelect.addEventListener("change", () => run(() => { const id = translationSelect.value; try { takeTranslation(); config.activeTranslationProfileId = id; renderTranslation(); } finally { translationSelect.value = config.activeTranslationProfileId; } }));
  const translated = checkbox(translationSection, "听读时显示上下文翻译与词义", config.translationEnabled, "l4r-translation-enabled");
  translationSection.insertBefore(translated.parentElement!, translationRow);
  const selectionTranslated = checkbox(translationSection, "鼠标划词翻译与结构分析", config.selectionTranslationEnabled, "l4r-selection-translation-enabled");
  translationSection.insertBefore(selectionTranslated.parentElement!, translationRow);

  const selectionSpeech = checkbox(readingSection, "仅划选时自动发音（听读及暂停期间停用）", config.selectionSpeechEnabled, "l4r-selection-speech-enabled");
  const speechExcluded = field(readingSection, "不自动发音的语言", config.selectionSpeechExcludedLanguages.join(", "), "text", "l4r-selection-speech-excluded-languages");
  speechExcluded.placeholder = "留空则所有语言都发音";
  text(readingSection, "使用当前语音配置，仅发送选中的词、句或段落；关闭划词翻译后仍可发音。语言按选中文字的书写系统判断，无法判断时使用文献语言；多个语言代码用逗号分隔，如 zh, ja。");
  text(readingSection, "快捷键", "h3");
  const shortcuts = new Map<ShortcutAction, HTMLInputElement>(), shortcutRows = group(readingSection, "l4r-shortcuts");
  for (const [action, label] of [["toggle", "开始／暂停"], ["previous", "上一句"], ["repeat", "重听当前句"], ["next", "下一句"], ["stop", "退出听读"]] as [ShortcutAction, string][]) {
    const labelNode = html(doc, "label"); labelNode.textContent = label; labelNode.htmlFor = "l4r-key-" + action; shortcutRows.append(labelNode);
    const input = html(doc, "input"); input.id = labelNode.htmlFor; input.type = "text"; input.value = config.shortcuts[action]; input.dataset.action = action; input.readOnly = true;
    input.title = action === "stop" ? "Esc 始终退出听读" : "按下新快捷键，Backspace 清空";
    input.addEventListener("keydown", event => { event.preventDefault(); if (action === "stop") return; if (event.key === "Backspace" || event.key === "Delete") input.value = ""; else if (!event.isComposing) input.value = eventShortcut(event) || input.value; updateDirty(); });
    shortcutRows.append(input); shortcuts.set(action, input);
  }
  readingSection.append(button(doc, "恢复默认", "恢复默认快捷键", () => { for (const [action, input] of shortcuts) input.value = DEFAULT_SHORTCUTS[action]; updateDirty(); }));
  const buffering = details(readingSection, "预加载"), budgets = group(buffering, "l4r-grid");
  const audioConcurrency = field(budgets, "语音并发", String(config.buffering.audioConcurrency), "number");
  const translationConcurrency = field(budgets, "翻译并发", String(config.buffering.translationConcurrency), "number");
  const seconds = field(budgets, "音频预算（秒）", String(config.buffering.seconds), "number");
  const bytes = field(budgets, "内存预算（MiB）", String(config.buffering.bytes / 1024 / 1024), "number");
  for (const input of [audioConcurrency, translationConcurrency]) { input.min = "1"; input.max = "8"; input.step = "1"; }
  seconds.min = "10"; seconds.max = "600"; bytes.min = "1"; bytes.max = "128";
  const maintenance = details(readingSection, "缓存与密钥"), actions = group(maintenance, "l4r-maintenance");
  actions.append(button(doc, "清空缓存", "停止播放并清空内存缓存", () => { invalidate(); message.textContent = "已清空缓存。"; }));
  actions.append(button(doc, "清除密钥", "清除此插件的所有密钥", () => run(async () => {
    if (!win.confirm("清除此插件所有配置的密钥？")) return;
    takeSpeech(); takeTranslation();
    invalidate(); for (const r of requests) r.abort();
    for (const p of [...config.speechProfiles, ...config.translationProfiles]) p.key = "";
    renderSpeech(); renderTranslation(); await clearCredentials(); message.textContent = "已清除所有密钥。";
  })));
  const consentPanel = details(readingSection, "服务发送范围");
  const consent = checkbox(consentPanel, "允许向所选服务发送朗读句子、鼠标选区，以及翻译与结构分析所需的相邻上下文和词表。声音由 AI 生成。", config.consented, "l4r-consent");
  // First setup makes this required choice visible, without repeating it on every visit.
  if (!config.consented) { consentPanel.parentElement!.setAttribute("open", ""); showTab(2); }
  root.append(message); const footer = html(doc, "footer"); root.append(footer);
  readCommon = draft => ({ ...draft, translationEnabled: translated.checked, selectionTranslationEnabled: selectionTranslated.checked, selectionSpeechEnabled: selectionSpeech.checked,
    selectionSpeechExcludedLanguages: draftSpeechExcludedLanguages(splitLanguages(speechExcluded.value)), consented: consent.checked,
    buffering: { audioConcurrency: Number(audioConcurrency.value), translationConcurrency: Number(translationConcurrency.value), seconds: Number(seconds.value), bytes: Number(bytes.value) * 1024 * 1024 },
    shortcuts: Object.fromEntries([...shortcuts].map(([action, input]) => [action, input.value])) as ProfileConfig["shortcuts"] });
  const save = button(doc, "保存", "保存全部设置", () => run(async () => {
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
      message.textContent = credentialWarning || "已保存。";
    } finally { saving = false; updateDirty(); }
  })); save.id = "l4r-save"; save.className = "l4r-primary"; footer.append(save);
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
