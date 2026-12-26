// SPDX-License-Identifier: AGPL-3.0-only
import type { AudioOutput, Providers } from "./engine";
import type { ProviderFactory } from "./providers";
import { languageCode, selectionSpeechEnabledForText, selectionTextLanguage, selectionTranslationEnabledForLanguage } from "./profiles";
import { loadConfig, requireSpeechConfigured, requireTranslationConfigured } from "./settings";
import { SELECTION_TEXT_LIMIT } from "./selection-analysis";
import { WindowBindings } from "./window-bindings";
import { SelectionPopup } from "./selection-popup";
import { SelectionService } from "./selection-service";
import { entryRecording, lookupRecording, usableDictionary } from "./dictionary";
import { resolveSettingsLanguage, settingsLanguage } from "./preferences-language";
import { SelectionSpeech } from "./selection-speech";
import { hasMultipleWords, selectionSpeechSentence } from "./selection-model";
import { WordNavigation } from "./selection-navigation";
import { shortcutAction } from "./shortcuts";
import type { ProfileConfig, ShortcutAction, ShortcutMap } from "./types";
import type { ReaderSelection, ZoteroAdapter } from "./zotero-adapter";

interface SelectionReaderOptions {
  prepare(): Promise<ZoteroAdapter>;
  language(): Promise<string>;
  selected(): boolean;
  providerFactory: ProviderFactory;
  createAudio(): AudioOutput;
  playbackActive(): boolean;
  beforePronunciation(local: boolean): void | Promise<void>;
}

/** Reader-local selection lifecycle with pronunciation separate from sentence playback. */
export class SelectionReader {
  private service?: SelectionService;
  private popup?: SelectionPopup;
  private adapter?: ZoteroAdapter;
  private request?: AbortController;
  private retryFailed?: () => void;
  private timer?: { window: Window; id: number };
  private revision = 0;
  private disposed = false;
  private enabled = true;
  private speechEnabled = true;
  private dictionary = "";
  private speech: SelectionSpeech;
  private pronunciationRevision = 0;
  private moving = false;
  private navigation?: { words: WordNavigation; window: Window };
  private shortcuts?: ShortcutMap;
  private gesture?: Window;
  private panelGesture?: Window;
  constructor(private options: SelectionReaderOptions) {
    this.speech = new SelectionSpeech(options.createAudio, () => !this.disposed && this.speechEnabled && this.options.selected() && !options.playbackActive());
  }
  private windowOf(event: Event): Window | undefined {
    const win = (event.target as Node | null)?.ownerDocument?.defaultView;
    return win ? Cu.waiveXrays(win) : undefined;
  }
  private source(event: MouseEvent): boolean {
    const node = event.target as Node | null;
    const target = node?.nodeType === 3 ? node.parentElement : node as Element | null;
    return event.button === 0 && !event.ctrlKey && !event.metaKey && !event.altKey
      && !("pointerType" in event && event.pointerType && event.pointerType !== "mouse")
      && !!target?.closest?.(".page,.textLayer")
      && !target.closest(".annotation,.l4r-layer,input,textarea,button,select,[contenteditable=true]");
  }
  private down = (event: MouseEvent) => {
    if (this.popup?.contains(event.target as Node)) {
      this.panelGesture = this.windowOf(event);
      if (this.panelGesture) this.adapter?.releasePanelPointer?.(this.panelGesture);
      // Stop later capture listeners on this same window as well as ancestors.
      event.stopImmediatePropagation(); return;
    }
    this.dismiss();
    this.gesture = (this.enabled || !!this.dictionary || this.speechEnabled && !this.options.playbackActive()) && this.source(event) && this.options.selected() ? this.windowOf(event) : undefined;
  };
  private up = (event: MouseEvent) => {
    const win = this.windowOf(event);
    if ((this.panelGesture === win && !!win) || this.popup?.contains(event.target as Node)) {
      this.panelGesture = undefined; event.stopPropagation(); return;
    }
    // The drag may end in the viewer gutter after starting on source text.
    if (this.disposed || !win || win !== this.gesture || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey
      || ("pointerType" in event && event.pointerType && event.pointerType !== "mouse")) return;
    if (this.timer) this.timer.window.clearTimeout(this.timer.id);
    const revision = this.revision;
    // Native selection is committed by Zotero's bubbling pointerup handler.
    // Coalesce pointerup/mouseup on the next task, after the native handler.
    // A microtask can still run before Zotero commits the selected range.
    this.timer = { window: win, id: win.setTimeout(() => {
      this.timer = undefined; this.gesture = undefined;
      void this.read(win, revision);
    }, 0) };
  };
  private panelMove = (event: Event) => {
    if (this.panelGesture || this.popup?.contains(event.target as Node)) event.stopPropagation();
  };
  private panelCopy = (event: ClipboardEvent) => {
    const text = this.popup?.selectedText();
    if (text && event.clipboardData) {
      event.clipboardData.clearData(); event.clipboardData.setData("text/plain", text); event.preventDefault(); event.stopImmediatePropagation();
    }
  };
  private moved = (event: Event) => {
    // PDF/browser auto-scroll is part of the current drag. Read its final range
    // after pointerup instead of cancelling the settling selection timer.
    if (this.gesture || this.panelGesture || this.moving) return;
    // Zotero can resize the viewer as the toolbar settles after opening a
    // PDF. Keep the current audio if the native selection stayed in place.
    if (event.type === "resize" && this.popup) {
      const previous = this.popup.selection;
      const next = this.adapter?.selection(previous.window);
      if (next && next.text === previous.text && next.window === previous.window) {
        const before = previous.selectionRects || [previous.anchor], after = next.selectionRects || [next.anchor];
        if (before.length === after.length && before.every((r, i) => r.left === after[i].left
          && r.right === after[i].right && r.top === after[i].top && r.bottom === after[i].bottom)) {
          this.popup.schedulePlacement();
          return;
        }
      }
    }
    if ((this.popup || this.timer || this.request) && !this.popup?.contains(event.target as Node)) this.dismiss();
  };
  private unloaded = (event: Event) => {
    const win = (event.currentTarget || this.windowOf(event)) as Window | undefined;
    if (win && (this.popup?.selection.window === win || this.navigation?.window === win)) this.dismiss();
  };
  private windows = new WindowBindings({
    pointerdown: this.down, mousedown: this.down, pointerup: this.up, mouseup: this.up,
    pointermove: this.panelMove, mousemove: this.panelMove, contextmenu: this.panelMove,
    copy: this.panelCopy, scroll: this.moved
  }, { resize: this.moved, unload: this.unloaded });
  bind(windows: Window[]): void {
    if (!this.disposed) this.windows.sync(new Set(windows), win => {
      if (this.popup?.selection.window === win || this.timer?.window === win || this.navigation?.window === win) this.dismiss();
    });
  }
  wrap(providers: Providers, concurrency: number): Providers {
    const scope = providers.insightScope || providers.cacheScope || "";
    if (this.service && this.service.scope !== scope) { this.service.clear(); this.service = undefined; }
    this.service ||= new SelectionService(providers, concurrency);
    return this.service.wrap(this.speech.wrap(providers));
  }
  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) { this.dismiss(); this.service?.cancelSelection(); }
  }
  setDictionary(config: ProfileConfig): void {
    this.shortcuts = config.shortcuts;
    const next = config.selectionDictionaryEnabled && usableDictionary(config.pronunciationDictionary)
      ? JSON.stringify(config.pronunciationDictionary) : "";
    if (this.dictionary && this.dictionary !== next) this.dismiss();
    this.dictionary = next;
    if (next) this.popup?.setDictionaryDarkMode(config.dictionaryDarkMode !== false);
  }
  setSpeechEnabled(enabled: boolean): void { this.speechEnabled = enabled; if (!enabled) this.stopSpeech(); }
  stopSpeech(): void { this.pronunciationRevision++; this.speech.stop(); this.popup?.highlight([]); this.popup?.pronunciation("ready"); }
  handlePanelKey(event: KeyboardEvent): boolean { return this.popup?.handleKey(event) || false; }
  handleWordShortcut(action: ShortcutAction): boolean {
    const popup = this.popup, navigation = this.navigation;
    if (this.disposed || !this.options.selected() || this.options.playbackActive() ||
      (!navigation && popup?.selection.kind !== "word") || popup?.selectedText()) return false;
    if (action === "repeat") {
      if (!this.moving && popup && this.speechEnabled) void this.pronounce(popup.selection, this.revision);
      return true;
    }
    if (action === "stop") return this.dismiss();
    if ((action !== "previous" && action !== "next") || !navigation || !this.adapter) return false;
    const target = navigation.words.step(action === "previous" ? -1 : 1);
    if (!target) return true; // Do not fall through to sentence playback at an edge.
    const adapter = this.adapter;
    // selectWord may scroll across pages. Invalidate jobs immediately, but
    // keep the mounted surface and the keyboard cursor until the latest
    // selection has been resolved (including a burst of bracket presses).
    this.cancelRead();
    this.moving = true;
    this.popup?.cancelLookup();
    const revision = this.revision;
    const current = () => !this.disposed && revision === this.revision && this.options.selected() && !this.options.playbackActive();
    void adapter.selectWord(navigation.window, target, current).then(selection => {
      if (current() && selection) return this.read(navigation.window, revision, selection);
      if (revision === this.revision) this.dismiss();
    }).catch(() => { if (revision === this.revision) this.dismiss(); });
    return true;
  }

  private async read(win: Window, revision: number, captured?: ReaderSelection): Promise<void> {
    const speechRevision = this.pronunciationRevision;
    try {
      const [adapter, config, language] = await Promise.all([this.options.prepare(), loadConfig(), this.options.language()]);
      if (this.disposed || revision !== this.revision) return;
      if (!this.options.selected() || !this.windows.has(win) || this.moving && this.options.playbackActive()) {
        if (this.moving) this.dismiss();
        return;
      }
      const translated = this.enabled && selectionTranslationEnabledForLanguage(config, language);
      this.speechEnabled = config.selectionSpeechEnabled;
      let selection = captured || adapter.selection(win);
      if (!selection) return;
      let navigation = this.navigation;
      if (!navigation && selection.fragments.length === 1 && adapter.model &&
        (selection.kind === "word" || selection.text.length <= 96)) {
        const words = new WordNavigation(adapter.model, selection.fragments[0], config.translation.glossMode === "phrase",
          config.translation.preferredPhrases, sentence => this.service?.cachedGlosses(sentence));
        // A long preferred expression (up to eight words) can otherwise be
        // classified as a sentence merely because of its word count.
        if (words.selectedPhrase && selection.kind !== "word") selection = { ...selection, kind: "word" };
        if (selection.kind === "word") navigation = { words, window: win };
      }
      const pronounced = this.speechEnabled && !this.options.playbackActive() && selectionSpeechEnabledForText(config, selection.text, language);
      const library = config.selectionDictionaryEnabled && selection.kind === "word"
        && usableDictionary(config.pronunciationDictionary) ? config.pronunciationDictionary : undefined;
      if (!translated && !pronounced && !library) { this.dismiss(); return; }
      this.adapter = adapter;
      this.shortcuts = config.shortcuts;
      this.navigation = navigation;
      const retry = () => { if (this.revision === revision) this.retry(selection); };
      const speech = pronounced ? { replay: () => { void this.pronounce(selection, revision); } } : undefined;
      if (this.moving && this.popup && this.popup.selection.window === win && this.popup.selection.kind === "word") {
        this.popup.retarget(selection, retry, speech, translated);
      } else {
        this.popup?.dispose();
        this.popup = new SelectionPopup(selection, () => this.dismiss(), retry, () => adapter.selectionObstacles(win), speech, translated);
      }
      this.moving = false;
      if (pronounced && speechRevision === this.pronunciationRevision) void this.pronounce(selection, revision, { config, language, adapter });
      if (library) {
        const en = resolveSettingsLanguage(settingsLanguage(config.settingsLanguage), typeof Zotero === "undefined" ? "en-US" : Zotero.locale) === "en-US";
        const play = pronounced && config.selectionLocalSpeech && library.audio
          ? (key: string) => { void this.pronounce(selection, revision, undefined, { key, source: JSON.stringify(library) }); } : undefined;
        this.popup.onWordKey = event => {
          const action = this.shortcuts && shortcutAction(event, this.shortcuts);
          if (action && this.handleWordShortcut(action)) { event.preventDefault(); event.stopPropagation(); }
        };
        void this.popup.showDictionary(library, en, play);
        this.popup.setDictionaryDarkMode(config.dictionaryDarkMode !== false);
      }
      if (!translated) return;
      if (selection.text.length > SELECTION_TEXT_LIMIT) throw new Error(`选区过长，请分段选择（最多 ${SELECTION_TEXT_LIMIT} 字符）。`);
      requireTranslationConfigured(config);
      const providers = this.options.providerFactory(config, { language, translationOnly: true });
      const scope = providers.insightScope || providers.cacheScope || "";
      if (this.service && this.service.scope !== scope) { this.service.clear(); this.service = undefined; }
      this.service ||= new SelectionService(providers, config.buffering.translationConcurrency);
      this.start(selection, revision);
    } catch (error) {
      if (revision !== this.revision || this.disposed) return;
      if (this.moving) { this.dismiss(); return; }
      if (!this.popup) this.navigation = undefined;
      const message = error instanceof Error ? error.message : String(error);
      this.popup?.failed("translation", message);
      if (this.popup?.selection.kind !== "word") this.popup?.failed("analysis", message);
    }
  }
  private async pronounce(selection: ReaderSelection, revision: number, prepared?: { config: ProfileConfig; language: string; adapter: ZoteroAdapter },
    entry?: { key: string; source: string }): Promise<void> {
    if (!this.popup || this.disposed || revision !== this.revision) return;
    const popup = this.popup, pronunciationRevision = ++this.pronunciationRevision;
    // Stop a pending fallback before a replay waits for the latest settings.
    if (!prepared) this.speech.stop();
    const current = () => !this.disposed && revision === this.revision && pronunciationRevision === this.pronunciationRevision
      && popup === this.popup && this.options.selected() && !this.options.playbackActive();
    try {
      const [config, language] = prepared ? [prepared.config, prepared.language] : await Promise.all([loadConfig(), this.options.language()]);
      if (!current() || !selectionSpeechEnabledForText(config, selection.text, language)) return;
      if (entry && (!config.selectionLocalSpeech || !config.selectionDictionaryEnabled ||
        JSON.stringify(config.pronunciationDictionary) !== entry.source)) return;
      const sentence = selectionSpeechSentence(selection);
      // Explicit dictionary controls play their own recordings, never a
      // service request for the selected text or the dictionary contents.
      const multiple = !entry && hasMultipleWords(sentence);
      let service: Providers | undefined;
      if (!entry && (multiple || !config.selectionLocalSpeech)) {
        try {
          requireSpeechConfigured(config);
          service = this.options.providerFactory(config, { language, selectionSpeech: true });
        } catch (error) {
          if (!multiple) throw error;
          // No consent, missing credentials, or no usable profile for this language.
        }
      }
      if (!service && prepared && this.enabled) {
        // Starting a system voice can synchronously block the viewer. Let
        // translation submit its request or publish a cache hit first.
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (!current()) return;
      }
      const adapter = prepared?.adapter || await this.options.prepare();
      if (!current()) return;
      const localLanguage = selectionTextLanguage(selection.text, language)
        || languageCode(config.speechProfiles.find(p => p.id === config.activeSpeechProfileId)?.defaultLanguage || "") || "en";
      // Open the index alongside the silent device warm-up. Nothing from
      // the dictionary enters the provider, text cache or continuous reader.
      const library = config.pronunciationDictionary;
      const providers = service ?? {
        localLanguage, recordingOnly: !!entry,
        recording: entry && library ? entryRecording(library, entry.key)
          : !multiple && library ? lookupRecording(library, sentence.text, localLanguage, config.expandDictionaryAudio !== false) : undefined
      };
      const protocol = config.speechProfiles.find(profile => profile.id === config.activeSpeechProfileId)?.protocol;
      const deviceLabel = multiple ? "本机语音" : "本机快读";
      popup.voiceSource = !service ? deviceLabel : protocol === "fish" ? "Fish Audio"
        : protocol === "openai-realtime" ? "Realtime" : protocol === "index" ? "IndexTTS" : "语音服务";
      const warmup = this.options.beforePronunciation(!service);
      if (warmup) {
        popup.pronunciation("loading");
        await warmup;
        if (!current()) return;
      }
      await this.speech.pronounce(selection.text, providers, (status, message) => {
        if (current()) popup.pronunciation(status, message);
      }, { sentence, window: selection.window, fallback: multiple && service ? {
        localLanguage,
        prepare: () => {
          popup.voiceSource = deviceLabel;
          popup.pronunciation("loading");
          return this.options.beforePronunciation(true);
        }
      } : undefined, recordingStarted: (accent, baseForm) => {
        const name = accent === "uk" ? "词典英音" : accent === "us" ? "词典美音" : "词典发音";
        if (current()) popup.voiceSource = baseForm ? name + " · " + baseForm : name;
      }, tokens: ids => {
        if (!current()) return;
        popup.highlight(!entry && ids.length && sentence.units.hasSources ? adapter.screenRects(adapter.positions(sentence, ids), selection.window) : []);
      } });
    } catch (error) {
      if (current()) popup?.pronunciation("error", error instanceof Error ? error.message : String(error));
    }
  }
  private retry(selection: ReaderSelection): void {
    if (this.retryFailed) { this.retryFailed(); return; }
    // Buttons may collapse Zotero's native selection. Retry the text the user
    // can still see in this popup, while revalidating the current configuration.
    this.dismiss(); void this.read(selection.window, this.revision, selection);
  }
  private start(selection: ReaderSelection, revision: number): void {
    const controller = this.request = new AbortController(), popup = this.popup!, service = this.service!;
    const current = () => !controller.signal.aborted && revision === this.revision && !this.disposed;
    const failed = new Set<"translation" | "analysis">();
    // A sentence analysis can be much larger than the translation. Give the
    // first visible text priority even on a single-worker gateway. Never wait
    // for the entire glossary, and keep analysis available during an outage.
    let pendingAnalysis = selection.kind === "sentence";
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const clearFallback = () => { if (fallback !== undefined) clearTimeout(fallback); fallback = undefined; };
    const startAnalysis = () => {
      if (!pendingAnalysis || !current()) return;
      pendingAnalysis = false; clearFallback(); run("analysis");
    };
    const run = (part: "translation" | "analysis") => {
      const job = part === "analysis"
        ? service.analyze(selection, controller.signal).then(result => { if (current()) popup.analyzed(result); })
        : service.translate(selection, controller.signal, text => { if (current() && text) { popup.translated(text); startAnalysis(); } })
          .then(text => { if (current()) { popup.translated(text, true); startAnalysis(); } });
      void job.catch(error => {
        if (!current()) return;
        if (part === "translation") startAnalysis();
        failed.add(part);
        popup.failed(part, error instanceof Error ? error.message : String(error),
          typeof error?.responseExcerpt === "string" ? error.responseExcerpt : undefined);
      });
    };
    this.retryFailed = () => {
      if (!current() || !failed.size || !this.options.selected()) return;
      for (const part of failed) { popup.retrying(part); run(part); }
      failed.clear();
    };
    if (pendingAnalysis) {
      fallback = setTimeout(startAnalysis, 1200);
      controller.signal.addEventListener("abort", clearFallback, { once: true });
    }
    run("translation");
    if (selection.kind === "paragraph") run("analysis");
  }
  private cancelRead(): void {
    this.revision++;
    if (this.timer) this.timer.window.clearTimeout(this.timer.id);
    this.timer = undefined; this.gesture = undefined; this.panelGesture = undefined;
    this.request?.abort(); this.request = undefined; this.retryFailed = undefined;
    this.speech.stop();
  }
  dismiss(): boolean {
    const hadSelection = !!(this.popup || this.timer || this.request || this.navigation);
    this.moving = false; this.navigation = undefined;
    this.cancelRead();
    this.popup?.dispose(); this.popup = undefined;
    return hadSelection;
  }
  reset(): void { this.dismiss(); this.adapter = undefined; this.speech.clear(); this.service?.clear(); this.service = undefined; }
  cancelPending(): void { this.dismiss(); this.service?.cancelPending(); }
  dispose(): void {
    this.disposed = true; this.reset();
    this.windows.clear();
  }
}
