// SPDX-License-Identifier: AGPL-3.0-only
import { clearDictionary } from "./dictionary";
import { bindAddonDescription } from "./addon-description";
import { WindowBindings } from "./window-bindings";
import { HtmlAudioOutput } from "./audio";
import { PLUGIN_NAME } from "./branding";
import { Engine, type PlaybackState } from "./engine";
import { disposeSettingsCache, loadConfig, requireConfigured, requireTranslationConfigured, setSelectionTranslationEnabled, setTranslationEnabled } from "./settings";
import { activeSpeech, DEFAULT_SHORTCUTS, repeatVoice, resolveVoice, languageCode, translationEnabledForLanguage, selectionTranslationEnabledForLanguage, translationExcludedForLanguage, type ResolvedVoice } from "./profiles";
import { createProviders, type ProviderFactory } from "./providers";
import { itemLanguage, knownLanguages } from "./languages";
import { iconButton, iconSelect, installStyle, Overlay, setButtonIcon } from "./ui";
import { mountPreferences } from "./preferences";
import { shortcutAction } from "./shortcuts";
import { ZoteroAdapter } from "./zotero-adapter";
import { SelectionReader } from "./selection-reader";
import { mountToolbarControls, ToolbarLayout, unmountToolbarControls } from "./toolbar-layout";
import type { DocumentModel, Fetcher, ProfileConfig, ShortcutMap, SpeechProfile } from "./types";

const ID = "listening4reading@local";
export type { Providers as ProviderPair } from "./engine";
export type { ProviderFactory } from "./providers";
let factory: ProviderFactory = createProviders;
const controllers = new Set<ReaderController>();
let active: ReaderController | undefined;
let observer: string | undefined;
let running = false;
let paneID: string | undefined;
let unbindDescription: (() => void) | undefined;
const preferenceViews = new Map<Window, () => void>();

export class ReaderController {
  readonly controls: HTMLDivElement;
  readonly toolbarLayout: ToolbarLayout;
  engine?: Engine;
  adapter?: ZoteroAdapter;
  model?: DocumentModel;
  private overlay?: Overlay;
  private selectionReader?: SelectionReader;
  private selectionEscape = false;
  private mainButton: HTMLButtonElement;
  private status: HTMLSpanElement;
  private followButton: HTMLButtonElement;
  private translationButton: HTMLButtonElement;
  private selectionButton: HTMLButtonElement;
  private languageSelect: HTMLSelectElement;
  private shortcuts: ShortcutMap = { ...DEFAULT_SHORTCUTS };
  private config?: ProfileConfig;
  private profile?: SpeechProfile;
  private baseVoice?: ResolvedVoice;
  private lastVoice = "";
  private language = "";
  private languageOverride = "";
  private controlsRevision = 0;
  private translationExcluded = false;
  private translationBusy = false;
  private selectionBusy = false;
  private restartIndex?: number;
  private follow = true;
  private sentenceId?: string;
  private epoch = 0;
  private loading = false;
  private disposed = false;
  private frame = 0;
  private rate = 1;
  private unsubscribe?: () => void;
  private documentReady?: Promise<void>;
  private warmTimer = 0;
  private frameObserver?: MutationObserver;
  private frameDocuments = new Set<Document>();
  private bindingTimer = 0;
  private pendingContextMenu?: { window: Window; x: number; y: number; expires: number };
  private contextMenuTimer = 0;
  private manual = () => {
    this.follow = false; this.followButton.setAttribute("aria-pressed", "false");
    this.followButton.title = "回到朗读处并恢复跟随";
  };
  private manualKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && this.selectionReader?.dismiss()) {
      this.selectionEscape = event.type !== "keyup";
      event.preventDefault(); event.stopPropagation(); return;
    }
    const action = shortcutAction(event, this.shortcuts);
    if (action && this.selectionReader?.handleWordShortcut(action)) {
      event.preventDefault(); event.stopImmediatePropagation(); return;
    }
    if (this.selectionReader?.handlePanelKey(event)) return;
    if (action && this.selected() && (action === "toggle" || active === this && (this.loading || this.engine?.state.sentence || this.engine?.state.status === "complete"))) {
      event.preventDefault(); event.stopPropagation();
      if (action === "toggle") void this.toggle();
      else if (action === "stop") this.stop();
      else { this.useEventView(event); void this.jump(action === "previous" ? -1 : action === "next" ? 1 : 0); }
      return;
    }
    if (["PageDown", "PageUp", "ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) this.manual();
  };
  private exitKeyUp = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    if (this.selectionEscape) { this.selectionEscape = false; event.preventDefault(); event.stopPropagation(); return; }
    this.manualKey(event);
  };
  private refreshBindings = () => {
    this.bindReaderEvents();
    // Zotero assigns a new PDF window inside its webviewerloaded handler.
    // Recheck after that handler has finished, including while playback is paused.
    if (!this.bindingTimer && !this.disposed) this.bindingTimer = this.doc.defaultView?.setTimeout(() => {
      this.bindingTimer = 0; this.bindReaderEvents();
    }, 0) || 0;
  };
  private sourcePointerDown = (event: PointerEvent) => {
    const node = event.target as Node | null;
    const target = node?.nodeType === 3 ? node.parentElement : node as Element | null;
    if (active !== this || !this.engine || !["playing", "paused", "buffering"].includes(this.engine.state.status)
      || event.button !== 0 || !event.ctrlKey || event.altKey || event.metaKey || event.shiftKey
      || (event.pointerType && event.pointerType !== "mouse") || !target?.closest?.(".page,.textLayer")
      || target.closest(".annotation,.l4r-layer,.l4r-controls,input,textarea,button,select")) return;
    this.useEventView(event);
    const index = this.adapter?.indexAtPoint(event.clientX, event.clientY);
    if (index === undefined || !this.adapter) return;
    event.preventDefault(); event.stopPropagation();
    this.pendingContextMenu = { window: this.adapter.window, x: event.clientX, y: event.clientY, expires: Date.now() + 600 };
    this.doc.defaultView?.clearTimeout(this.contextMenuTimer);
    this.contextMenuTimer = this.doc.defaultView?.setTimeout(() => { this.pendingContextMenu = undefined; this.contextMenuTimer = 0; }, 600) || 0;
    const epoch = this.epoch;
    this.adapter.window.setTimeout(() => {
      if (this.disposed || this.epoch !== epoch || active !== this) return;
      void this.engine?.jump(index, true);
    }, 0);
  };
  private sourceContextMenu = (event: MouseEvent) => {
    const pending = this.pendingContextMenu, win = (event.target as Node | null)?.ownerDocument?.defaultView;
    if (!pending || !win || Cu.waiveXrays(win) !== pending.window || !event.ctrlKey || Date.now() > pending.expires
      || Math.abs(event.clientX - pending.x) > 4 || Math.abs(event.clientY - pending.y) > 4) return;
    // Suppress only the context menu belonging to this consumed Ctrl-click.
    event.preventDefault(); event.stopPropagation(); this.pendingContextMenu = undefined;
  };
  private toolbarPointerDown = (event: PointerEvent) => {
    const target = event.target as Element | null, control = target?.closest?.("button") as HTMLButtonElement | null;
    if (event.button !== 0 || !control || control.disabled) return;
    // Keep reader-level pointer focus handling away from plugin buttons. The
    // subsequent click remains the sole activation event; selects stay native.
    // A pointer press must not paint the keyboard focus ring.
    event.stopPropagation(); control.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
  };
  private unloaded = () => this.dispose();

  private keyWindows = new WindowBindings({ keydown: this.manualKey, keyup: this.exitKeyUp });
  private contentWindows = new WindowBindings({ wheel: this.manual, touchstart: this.manual,
    pointerdown: this.sourcePointerDown, contextmenu: this.sourceContextMenu });

  constructor(readonly reader: any, private doc: Document) {
    installStyle(doc);
    this.controls = doc.createElement("div"); this.controls.className = "l4r-controls";
    this.controls.setAttribute("role", "group"); this.controls.setAttribute("aria-label", `${PLUGIN_NAME} 听读控制`);
    this.mainButton = iconButton(doc, "play", "听读", "从选区或当前可见句开始听读", () => { void this.toggle(); });
    this.mainButton.dataset.action = "toggle";
    const previous = iconButton(doc, "previous", "上一句", "上一句 [", () => { void this.jump(-1); }); previous.dataset.action = "previous";
    const repeat = iconButton(doc, "repeat", "重听", "重复当前句 '（英文单引号）", () => { void this.jump(0); }); repeat.dataset.action = "repeat";
    const next = iconButton(doc, "next", "下一句", "下一句 ]", () => { void this.jump(1); }); next.dataset.action = "next";
    const stop = iconButton(doc, "stop", "停止", "停止听读及预取请求", () => this.stop()); stop.dataset.action = "stop";
    const speed = doc.createElement("select"); speed.title = "播放速度"; speed.setAttribute("aria-label", "播放速度");
    for (const rate of [0.75, 1, 1.5, 2]) {
      const option = doc.createElement("option"); option.value = String(rate); option.textContent = `${rate}×`; option.selected = rate === 1; speed.append(option);
    }
    speed.addEventListener("change", () => { this.rate = Number(speed.value); this.engine?.setRate(this.rate); });
    this.followButton = iconButton(doc, "follow", "跟随朗读", "回到当前句并恢复自动跟随", () => {
      this.follow = true; this.followButton.setAttribute("aria-pressed", "true"); this.followButton.title = "正在跟随朗读";
      if (this.engine?.state.sentence) this.adapter?.follow(this.engine.state.sentence);
    });
    this.followButton.setAttribute("aria-pressed", "true"); this.followButton.dataset.action = "follow";
    this.translationButton = iconButton(doc, "translate", "听读翻译", "开启／关闭听读时的上下文翻译与词义", () => { void this.toggleTranslation(); });
    this.translationButton.dataset.action = "translate";
    this.selectionButton = iconButton(doc, "selectionTranslate", "划词翻译", "开启／关闭鼠标划词翻译与结构分析", () => { void this.toggleSelectionTranslation(); });
    this.selectionButton.dataset.action = "selection-translate";
    const language = this.languageSelect = doc.createElement("select"); language.title = "本次文档语言覆盖；未覆盖时使用父条目语言"; language.setAttribute("aria-label", language.title);
    this.setLanguages();
    language.addEventListener("change", () => { this.restartIndex = this.engine?.state.index; this.stop(); this.resetEngine(); this.languageOverride = language.value; this.updateLanguageLabel(); void this.reloadControls(); });
    this.status = doc.createElement("span"); this.status.className = "l4r-status"; this.status.setAttribute("role", "status");
    this.controls.append(previous, this.mainButton, repeat, next, stop, speed, this.followButton, this.translationButton, this.selectionButton, iconSelect(doc, "language", language), this.status);
    this.controls.addEventListener("pointerdown", this.toolbarPointerDown);
    this.toolbarLayout = new ToolbarLayout(this.controls);
    let pronunciation: HtmlAudioOutput | undefined;
    const selectionAudio = () => pronunciation ??= new HtmlAudioOutput((this.reader._window || Zotero.getMainWindow()).document);
    this.selectionReader = new SelectionReader({
      prepare: async () => { await this.prepareDocument(); return this.adapter!; },
      language: async () => this.languageOverride || await itemLanguage(this.reader.itemID),
      selected: () => this.selected(), providerFactory: (config, context) => factory(config, context),
      createAudio: selectionAudio,
      playbackActive: () => [...controllers].some(controller => controller.loading || !!controller.engine
        && !["idle", "complete"].includes(controller.engine.state.status)),
      beforePronunciation: local => {
        for (const controller of controllers) if (controller !== this) controller.selectionReader?.stopSpeech();
        if (local) return selectionAudio().prepareLocalSpeech();
        selectionAudio().prepare();
      }
    });
    doc.defaultView?.addEventListener("unload", this.unloaded, { once: true });
    this.bindReaderEvents();
    doc.defaultView?.addEventListener("focus", this.refreshBindings, true);
    doc.defaultView?.addEventListener("load", this.refreshBindings, true);
    for (const frameDoc of [doc, this.reader._iframeWindow?.document].filter(Boolean) as Document[]) {
      if (this.frameDocuments.has(frameDoc) || !frameDoc.addEventListener) continue;
      frameDoc.addEventListener("webviewerloaded", this.refreshBindings, true); this.frameDocuments.add(frameDoc);
    }
    const Observer = (doc.defaultView as any)?.MutationObserver;
    if (Observer && doc.documentElement) {
      this.frameObserver = new Observer((records: MutationRecord[]) => {
        if (records.some(record => !this.controls.contains(record.target))) this.refreshBindings();
      });
      this.frameObserver!.observe(doc.documentElement, Cu.cloneInto({ childList: true, subtree: true }, doc.defaultView));
    }
    this.warmTimer = doc.defaultView?.setTimeout(() => this.warmIfVisible(), 350) || 0;
    controllers.add(this);
    void this.reloadControls();
  }
  async settings(): Promise<void> {
    if (paneID) await Zotero.Utilities.Internal.openPreferences(paneID);
  }
  settingsChanged(change?: "selectionSpeech" | "controls"): void {
    if (change === "controls") { void this.reloadControls(); return; }
    if (change === "selectionSpeech") { this.selectionReader?.stopSpeech(); return; }
    this.restartIndex = this.engine?.state.index; this.stop(); this.resetEngine(); void this.reloadControls();
  }
  private selected(): boolean {
    const owner = this.reader._window || Zotero.getMainWindow();
    const tab = owner?.Zotero_Tabs?.selectedID;
    return !tab || !Zotero.Reader.getByTabID || Zotero.Reader.getByTabID(tab) === this.reader;
  }
  private bindReaderEvents(): void {
    if (this.disposed) return;
    if (this.adapter?.ensureView() && this.overlay) {
      this.overlay.dispose(); this.overlay = new Overlay(this.adapter);
      if (this.engine) this.overlay.update(this.engine.state);
    }
    // PDF windows exist before SDT is ready. Bind Esc while local preparation is pending.
    const inner = this.reader._internalReader && Cu.waiveXrays(this.reader._internalReader);
    const content = [...new Set([...(this.adapter?.readerWindows() || []), this.reader._iframeWindow,
      inner?._primaryView?._iframeWindow, inner?._secondaryView?._iframeWindow].filter(Boolean).map(win => Cu.waiveXrays(win) as Window))].filter(win => !win.closed);
    const windows = new Set([this.doc.defaultView, this.reader._window || Zotero.getMainWindow?.(), ...content].filter(Boolean) as Window[]);
    this.keyWindows.sync(windows);
    this.contentWindows.sync(new Set(content));
    this.selectionReader?.bind(content);
  }
  private useEventView(event: Event): void {
    const target = event.target as Node | null;
    const win = target?.ownerDocument?.defaultView;
    if (!win || !this.adapter?.useView(win)) return;
    this.overlay?.dispose(); this.overlay = new Overlay(this.adapter);
    if (this.engine) this.overlay.update(this.engine.state);
  }
  private async reloadControls(): Promise<void> {
    const revision = ++this.controlsRevision;
    try {
      const config = await loadConfig(), sourceLanguage = this.languageOverride || await itemLanguage(this.reader.itemID);
      if (this.disposed || revision !== this.controlsRevision) return;
      this.engine?.setSmoothPlayback(config.smoothPlayback);
      if (this.config) this.config.smoothPlayback = config.smoothPlayback;
      this.translationExcluded = translationExcludedForLanguage(config, sourceLanguage);
      this.shortcuts = config.shortcuts; this.translationButton.setAttribute("aria-pressed", String(translationEnabledForLanguage(config, sourceLanguage)));
      this.translationButton.disabled = this.translationBusy || this.translationExcluded;
      const selectionEnabled = selectionTranslationEnabledForLanguage(config, sourceLanguage);
      this.selectionButton.setAttribute("aria-pressed", String(selectionEnabled));
      this.selectionButton.disabled = this.selectionBusy || this.translationExcluded;
      this.selectionReader?.setEnabled(selectionEnabled);
      this.selectionReader?.setSpeechEnabled(config.selectionSpeechEnabled);
      this.selectionReader?.setDictionary(config);
      this.setLanguages(Object.keys(config.speechProfiles.find(p => p.id === config.activeSpeechProfileId)?.voices || {}));
      this.updateLanguageLabel();
      this.translationButton.title = this.translationExcluded ? `文献语言 ${languageCode(sourceLanguage)} 已排除翻译；可在翻译设置中调整。`
        : config.translationEnabled ? "关闭听读翻译与词义" : "开启听读翻译与词义";
      this.selectionButton.title = this.translationExcluded ? `文献语言 ${languageCode(sourceLanguage)} 已排除翻译；可在翻译设置中调整。`
        : selectionEnabled ? "关闭鼠标划词翻译与结构分析" : "开启鼠标划词翻译与结构分析";
      const labels: Record<string, string> = { previous: "上一句", repeat: "重听", next: "下一句", stop: "停止" };
      for (const control of this.controls.querySelectorAll("button")) {
        const action = control.dataset.action as keyof ShortcutMap | undefined;
        if (action && labels[action]) { control.title = `${labels[action]} ${this.shortcuts[action] || "（未设快捷键）"}`; control.setAttribute("aria-label", labels[action]); }
      }
      this.mainButton.title = "开始／暂停 " + (config.shortcuts.toggle || "（未设快捷键）");
    } catch (error) { if (!this.disposed) this.status.textContent = String(error); }
  }
  private setLanguages(extra: string[] = []): void {
    this.languageSelect.replaceChildren();
    for (const code of new Set(["", ...knownLanguages(), ...extra])) {
      const option = this.doc.createElement("option"); option.value = code; option.textContent = code || "条目语言"; this.languageSelect.append(option);
    }
    this.languageSelect.value = this.languageOverride;
  }
  private updateLanguageLabel(): void {
    const label = this.languageOverride || "条目语言";
    this.languageSelect.title = `文献语言：${label}；选择本次听读语言`;
    this.languageSelect.setAttribute("aria-label", this.languageSelect.title);
  }
  private toggleTranslation() { return this.changeTranslation("translationEnabled"); }
  private toggleSelectionTranslation() { return this.changeTranslation("selectionTranslationEnabled"); }
  private async changeTranslation(key: "translationEnabled" | "selectionTranslationEnabled"): Promise<void> {
    const selection = key === "selectionTranslationEnabled";
    const button = selection ? this.selectionButton : this.translationButton;
    const busy = selection ? "selectionBusy" : "translationBusy";
    if (this.translationExcluded || this[busy]) return;
    const epoch = this.epoch;
    this[busy] = true; button.disabled = true;
    try {
      const config = await loadConfig(), enabled = !config[key];
      if (this.disposed || epoch !== this.epoch) return;
      const language = this.languageOverride || (!selection && this.engine ? this.language : await itemLanguage(this.reader.itemID));
      if (this.disposed || epoch !== this.epoch || translationExcludedForLanguage(config, language)) return;
      if (enabled) requireTranslationConfigured(config);
      await (selection ? setSelectionTranslationEnabled : setTranslationEnabled)(enabled);
      for (const controller of controllers) {
        if (controller.config) controller.config[key] = enabled;
        if (selection) controller.selectionReader?.setEnabled(enabled && !controller.translationExcluded);
        else if (controller.config) controller.engine?.setTranslationEnabled(translationEnabledForLanguage(controller.config, controller.language));
        void controller.reloadControls();
      }
    } catch (error) { this.status.textContent = String(error); this.status.title = String(error); }
    finally { this[busy] = false; button.disabled = this.translationExcluded; }
  }
  warmIfVisible(): void {
    if (this.disposed || !this.selected()) return;
    void this.prepareDocument().catch(() => {});
  }
  private prepareDocument(): Promise<void> {
    if (this.documentReady) return this.documentReady;
    this.documentReady = (async () => {
      const adapter = new ZoteroAdapter(this.reader);
      const model = await adapter.load();
      if (!this.disposed) {
        this.adapter = adapter; this.model = model;
        this.bindReaderEvents();
      }
    })().catch(error => { this.documentReady = undefined; throw error; });
    return this.documentReady;
  }
  private resetEngine(): void {
    this.engine?.clearCaches(); this.unsubscribe?.();
    this.unsubscribe = undefined; this.engine = undefined;
    this.selectionReader?.reset();
  }
  async toggle(): Promise<void> {
    if (this.disposed) return;
    for (const controller of controllers) controller.selectionReader?.stopSpeech();
    if (this.loading) { this.stop(); return; }
    const state = this.engine?.state;
    if (state?.status === "playing" || state?.status === "buffering") { this.engine!.pause(); return; }
    if (state?.status === "paused") { await this.engine!.resume(); return; }
    if (state?.status === "error") { await this.engine!.jump(state.index); return; }
    if (active && active !== this) active.stop();
    active = this;
    const epoch = ++this.epoch; this.loading = true; setButtonIcon(this.mainButton, "stop", "取消准备"); this.status.textContent = "准备文档…";
    try {
      const [config, sourceLanguage] = await Promise.all([loadConfig(), this.languageOverride || itemLanguage(this.reader.itemID)]);
      if (this.disposed || epoch !== this.epoch) return;
      requireConfigured(config, sourceLanguage);
      await this.prepareDocument();
      if (this.disposed || epoch !== this.epoch) return;
      if (!this.overlay) {
        this.overlay = new Overlay(this.adapter!);
      }
      if (epoch !== this.epoch || this.disposed) return;
      if (!this.engine) {
        this.language = sourceLanguage;
        if (epoch !== this.epoch || this.disposed) return;
        this.config = config; this.profile = activeSpeech(config); this.baseVoice = resolveVoice(this.profile, this.language); this.lastVoice = this.baseVoice.voiceId;
        const concurrency = this.profile.protocol === "index" ? 1 : config.buffering.audioConcurrency;
        const providers = factory(config, { language: this.language, voice: this.baseVoice });
        this.engine = new Engine(new HtmlAudioOutput((this.reader._window || Zotero.getMainWindow()).document), this.selectionReader?.wrap(providers, config.buffering.translationConcurrency) || providers,
          { ...config.buffering, audioConcurrency: concurrency, translationEnabled: translationEnabledForLanguage(config, this.language),
            smoothPlayback: config.smoothPlayback, glossMode: config.translation.glossMode });
        this.unsubscribe = this.engine.subscribe(state => this.render(state));
      }
      this.engine.setRate(this.rate);
      this.follow = true; this.followButton.setAttribute("aria-pressed", "true"); this.followButton.title = "正在跟随朗读";
      this.loading = false;
      const index = this.restartIndex ?? this.adapter!.startIndex(); this.restartIndex = undefined;
      await this.engine.start(this.model!, index);
    } catch (error) {
      if (epoch === this.epoch && !this.disposed) {
        setButtonIcon(this.mainButton, "play", "听读");
        this.status.textContent = error instanceof Error ? error.message : String(error);
        this.status.title = this.status.textContent;
      }
    } finally { if (epoch === this.epoch) this.loading = false; }
  }
  private async jump(delta: number): Promise<void> {
    if (this.engine && this.model) {
      for (const controller of controllers) controller.selectionReader?.stopSpeech();
      if (active && active !== this) active.stop();
      active = this;
      const index = delta === 0 ? Math.min(this.engine.state.index, this.model.sentences.length - 1) : this.engine.state.index + delta;
      if (delta === 0 && this.profile && this.baseVoice && this.config) {
        const voice = repeatVoice(this.profile, this.baseVoice, this.lastVoice); this.lastVoice = voice.voiceId;
        if (voice.voiceId === this.baseVoice.voiceId && voice.version === this.baseVoice.version) await this.engine.repeat();
        else {
          const providers = factory(this.config, { language: this.language, voice });
          await this.engine.repeat({ speech: providers.speech, cacheScope: providers.audioScope || JSON.stringify(voice) });
        }
      } else await this.engine.jump(Math.max(0, index));
    }
  }
  stop(): void {
    this.selectionReader?.cancelPending();
    this.epoch++; this.loading = false; this.engine?.stop();
    setButtonIcon(this.mainButton, "play", "听读"); this.status.textContent = "";
    if (active === this) active = undefined;
  }
  dismissSelection(): void { this.selectionReader?.dismiss(); }
  private render(state: PlaybackState): void {
    if (this.disposed) return;
    const playing = state.status === "playing" || state.status === "buffering";
    setButtonIcon(this.mainButton, playing ? "pause" : "play", playing ? "暂停" : state.status === "paused" ? "继续" : state.status === "error" ? "重试" : "听读");
    const labels = { idle: "", buffering: "准备听读…", playing: `${state.index + 1}/${this.model?.sentences.length || ""}`, paused: "已暂停", error: "准备失败", complete: "听读完成" };
    this.status.textContent = labels[state.status] + (state.insightError ? " · 译文失败" : "");
    this.status.title = state.error || state.insightError || `${labels[state.status]} · ${this.profile?.name || ""} · ${this.lastVoice || "默认音色"} · ${this.baseVoice?.language || ""}${state.wordTimestamps ? " · 逐词对齐" : state.granularity === "phrase" ? " · 短语对齐" : " · 无逐词时间戳"}${this.baseVoice?.fallback ? "（条目未标语言，使用配置默认值）" : ""}`;
    if (state.sentence && this.sentenceId !== state.sentence.id) {
      this.sentenceId = state.sentence.id;
      if (this.follow) this.adapter?.follow(state.sentence);
    }
    if (!state.sentence) this.sentenceId = undefined;
    this.overlay?.update(state);
    if (state.status === "playing") this.ensureTick();
    else if (this.frame) { this.doc.defaultView?.cancelAnimationFrame(this.frame); this.frame = 0; }
  }
  private ensureTick() {
    if (this.frame || this.disposed) return;
    this.frame = this.doc.defaultView!.requestAnimationFrame(() => {
      this.frame = 0;
      this.engine?.tick();
      if (this.engine?.state.status === "playing") this.ensureTick();
    });
  }
  dispose(): void {
    if (this.disposed) return;
    this.stop(); this.resetEngine(); this.disposed = true; this.overlay?.dispose(); this.selectionReader?.dispose();
    if (this.frame) this.doc.defaultView?.cancelAnimationFrame(this.frame);
    this.contentWindows.clear(); this.keyWindows.clear();
    this.frameObserver?.disconnect();
    for (const frameDoc of this.frameDocuments) frameDoc.removeEventListener("webviewerloaded", this.refreshBindings, true);
    this.frameDocuments.clear(); this.doc.defaultView?.clearTimeout(this.bindingTimer);
    this.doc.defaultView?.removeEventListener("unload", this.unloaded);
    this.doc.defaultView?.removeEventListener("focus", this.refreshBindings, true);
    this.doc.defaultView?.removeEventListener("load", this.refreshBindings, true);
    this.doc.defaultView?.clearTimeout(this.warmTimer);
    this.doc.defaultView?.clearTimeout(this.contextMenuTimer); this.pendingContextMenu = undefined;
    this.controls.removeEventListener("pointerdown", this.toolbarPointerDown);
    this.toolbarLayout.dispose();
    this.doc.getElementById("l4r-style")?.remove();
    unmountToolbarControls(this.controls); controllers.delete(this);
  }
}

const renderToolbar = (event: any) => {
  if (!running || event.reader.type !== "pdf") return;
  try {
    for (const old of controllers) {
      if (old.reader !== event.reader) continue;
      if (old.controls.ownerDocument === event.doc) { event.append(old.controls); old.toolbarLayout.schedule(); return; }
      old.dispose();
    }
    const controller = new ReaderController(event.reader, event.doc);
    event.append(controller.controls); controller.toolbarLayout.schedule();
  } catch (error) {
    // A UI failure must never prevent Zotero from opening the original PDF.
    Zotero.logError(new Error(`${PLUGIN_NAME} toolbar failed: ${String(error)}`));
  }
};

export function getControllers(): ReaderController[] { return [...controllers]; }

export async function startup(options: { providerFactory?: ProviderFactory; voiceFetcher?: Fetcher } = {}): Promise<void> {
  running = true;
  factory = options.providerFactory || createProviders;
  Zotero.Listening4Reading = {
    loadPreferences: async (win: Window) => {
      preferenceViews.get(win)?.();
      const dispose = await mountPreferences(win, change => { for (const controller of controllers) controller.settingsChanged(change); }, options.voiceFetcher);
      if (!running) { dispose(); return; }
      preferenceViews.set(win, dispose);
      win.addEventListener("unload", () => preferenceViews.delete(win), { once: true });
    }
  };
  paneID = await Zotero.PreferencePanes.register({ id: "listening4reading-preferences", pluginID: ID,
    label: PLUGIN_NAME, image: rootURI + "content/icon.svg", src: rootURI + "content/preferences.xhtml",
    stylesheets: [rootURI + "content/preferences.css"], scripts: [rootURI + "content/preferences.js"] });
  Zotero.Reader.registerEventListener("renderToolbar", renderToolbar, ID);
  observer = Zotero.Notifier.registerObserver({
    notify(event: string, type: string, ids: string[], extraData: unknown) {
      if (type !== "tab" || (event !== "select" && event !== "close")) return;
      for (const controller of controllers) {
        // Zotero 11 delivers tab notifications from every main window.
        const tabs = controller.reader._window?.Zotero_Tabs;
        if (tabs?.isOwnTabEvent && !ids.some(id => tabs.isOwnTabEvent(extraData, id))) continue;
        if (active === controller) controller.stop();
        controller.dismissSelection();
        if (event === "select") controller.warmIfVisible();
      }
    }
  }, ["tab"], ID);
  if (typeof ChromeUtils !== "undefined") {
    try {
      const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      const addon = await AddonManager.getAddonByID(ID);
      if (!running) return;
      if (addon?.id === ID) unbindDescription = bindAddonDescription(addon);
    } catch (error) { Zotero.logError(error); }
  }
  // Each already open reader is handled on its own: one that fails or is slow to initialise
  // must not leave the remaining readers without controls.
  await Promise.all([...Zotero.Reader._readers].map(async (reader: any) => {
    try {
      if (reader.type !== "pdf") return;
      await reader._initPromise;
      if (!running) return;
      const doc = reader._iframeWindow?.document;
      if (doc?.querySelector(".toolbar") && !doc.querySelector(".l4r-controls")) {
        const controller = new ReaderController(reader, doc);
        mountToolbarControls(doc, controller.controls); controller.toolbarLayout.schedule();
      }
    } catch (error) { Zotero.logError(new Error(`${PLUGIN_NAME} could not attach to an open reader: ${String(error)}`)); }
  }));
}

export async function shutdown(): Promise<void> {
  running = false;
  unbindDescription?.(); unbindDescription = undefined;
  Zotero.Reader.unregisterEventListener("renderToolbar", renderToolbar);
  if (observer) Zotero.Notifier.unregisterObserver(observer);
  observer = undefined;
  for (const controller of [...controllers]) controller.dispose();
  for (const dispose of preferenceViews.values()) dispose();
  preferenceViews.clear();
  if (paneID) Zotero.PreferencePanes.unregister(paneID);
  paneID = undefined;
  clearDictionary(); disposeSettingsCache();
  delete Zotero.Listening4Reading;
}
