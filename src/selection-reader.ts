// SPDX-License-Identifier: AGPL-3.0-only
import type { AudioOutput, Providers } from "./engine";
import type { ProviderFactory } from "./providers";
import { selectionSpeechEnabledForText, selectionTranslationEnabledForLanguage } from "./profiles";
import { loadConfig, requireSpeechConfigured, requireTranslationConfigured } from "./settings";
import { SELECTION_TEXT_LIMIT } from "./selection-analysis";
import { WindowBindings } from "./window-bindings";
import { SelectionPopup } from "./selection-popup";
import { SelectionService } from "./selection-service";
import { SelectionSpeech } from "./selection-speech";
import { selectionSpeechSentence } from "./selection-model";
import type { ProfileConfig } from "./types";
import type { ReaderSelection, ZoteroAdapter } from "./zotero-adapter";

interface SelectionReaderOptions {
  prepare(): Promise<ZoteroAdapter>;
  language(): Promise<string>;
  selected(): boolean;
  providerFactory: ProviderFactory;
  createAudio(): AudioOutput;
  playbackActive(): boolean;
  beforePronunciation(): void;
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
  private speech: SelectionSpeech;
  private pronunciationRevision = 0;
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
    this.gesture = (this.enabled || this.speechEnabled && !this.options.playbackActive()) && this.source(event) && this.options.selected() ? this.windowOf(event) : undefined;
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
    // Coalesce the pointerup/mouseup pair and read its stable range afterwards.
    this.timer = { window: win, id: win.setTimeout(() => {
      this.timer = undefined; this.gesture = undefined;
      void this.read(win, revision);
    }, 80) };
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
    if (this.gesture || this.panelGesture) return;
    if ((this.popup || this.timer || this.request) && !this.popup?.contains(event.target as Node)) this.dismiss();
  };
  private unloaded = (event: Event) => {
    const win = (event.currentTarget || this.windowOf(event)) as Window | undefined;
    if (win && this.popup?.selection.window === win) this.dismiss();
  };
  private windows = new WindowBindings({
    pointerdown: this.down, mousedown: this.down, pointerup: this.up, mouseup: this.up,
    pointermove: this.panelMove, mousemove: this.panelMove, contextmenu: this.panelMove,
    copy: this.panelCopy, scroll: this.moved
  }, { resize: this.moved, unload: this.unloaded });
  bind(windows: Window[]): void {
    if (!this.disposed) this.windows.sync(new Set(windows), win => {
      if (this.popup?.selection.window === win || this.timer?.window === win) this.dismiss();
    });
  }
  wrap(providers: Providers, concurrency: number): Providers {
    const scope = providers.insightScope || providers.cacheScope || "";
    if (this.service && this.service.scope !== scope) { this.service.clear(); this.service = undefined; }
    this.service ||= new SelectionService(providers, concurrency);
    return this.service.wrap(providers);
  }
  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) { this.dismiss(); this.service?.cancelSelection(); }
  }
  setSpeechEnabled(enabled: boolean): void { this.speechEnabled = enabled; if (!enabled) this.stopSpeech(); }
  stopSpeech(): void { this.pronunciationRevision++; this.speech.stop(); this.popup?.highlight([]); this.popup?.pronunciation("ready"); }
  handlePanelKey(event: KeyboardEvent): boolean { return this.popup?.handleKey(event) || false; }
  private async read(win: Window, revision: number, captured?: ReaderSelection): Promise<void> {
    try {
      const [adapter, config, language] = await Promise.all([this.options.prepare(), loadConfig(), this.options.language()]);
      if (this.disposed || revision !== this.revision || !this.options.selected() || !this.windows.has(win)) return;
      const translated = this.enabled && selectionTranslationEnabledForLanguage(config, language);
      this.speechEnabled = config.selectionSpeechEnabled;
      const selection = captured || adapter.selection(win);
      if (!selection) return;
      const pronounced = this.speechEnabled && !this.options.playbackActive() && selectionSpeechEnabledForText(config, selection.text, language);
      if (!translated && !pronounced) return;
      this.adapter = adapter;
      this.popup = new SelectionPopup(selection, () => this.dismiss(), () => this.retry(selection), () => adapter.selectionObstacles(win),
        pronounced ? { replay: () => { void this.pronounce(selection, revision); } } : undefined, translated);
      if (pronounced) void this.pronounce(selection, revision, { config, language, adapter });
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
      const message = error instanceof Error ? error.message : String(error);
      this.popup?.failed("translation", message);
      if (this.popup?.selection.kind !== "word") this.popup?.failed("analysis", message);
    }
  }
  private async pronounce(selection: ReaderSelection, revision: number, prepared?: { config: ProfileConfig; language: string; adapter: ZoteroAdapter }): Promise<void> {
    const popup = this.popup, pronunciationRevision = ++this.pronunciationRevision;
    const current = () => !this.disposed && revision === this.revision && pronunciationRevision === this.pronunciationRevision
      && popup === this.popup && this.options.selected() && !this.options.playbackActive();
    try {
      const [config, language] = prepared ? [prepared.config, prepared.language] : await Promise.all([loadConfig(), this.options.language()]);
      if (!popup || !current() || !selectionSpeechEnabledForText(config, selection.text, language)) return;
      requireSpeechConfigured(config);
      const adapter = prepared?.adapter || await this.options.prepare();
      if (!current()) return;
      const providers = this.options.providerFactory(config, { language, selectionSpeech: true });
      const sentence = selectionSpeechSentence(selection);
      this.options.beforePronunciation();
      await this.speech.pronounce(selection.text, providers, (status, message) => {
        if (current()) popup.pronunciation(status, message);
      }, { sentence, window: selection.window, tokens: ids => {
        if (!current()) return;
        popup.highlight(ids.length && sentence.units.hasSources ? adapter.screenRects(adapter.positions(sentence, ids), selection.window) : []);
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
    const run = (part: "translation" | "analysis") => {
      const job = part === "analysis"
        ? service.analyze(selection, controller.signal).then(result => { if (current()) popup.analyzed(result); })
        : service.translate(selection, controller.signal, text => { if (current()) popup.translated(text); })
          .then(text => { if (current()) popup.translated(text, true); });
      void job.catch(error => {
        if (!current()) return;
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
    run("translation");
    if (selection.kind !== "word") run("analysis");
  }
  dismiss(): boolean {
    const hadSelection = !!(this.popup || this.timer || this.request);
    this.revision++;
    if (this.timer) this.timer.window.clearTimeout(this.timer.id);
    this.timer = undefined; this.gesture = undefined; this.panelGesture = undefined;
    this.request?.abort(); this.request = undefined; this.retryFailed = undefined;
    this.speech.stop();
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
