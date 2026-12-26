// SPDX-License-Identifier: AGPL-3.0-only
import { buildDocument } from "./document";
import { Lru, Pool, type Providers } from "./engine";
import { cancelled } from "./http";
import { insightKey, RequestCache, SharedInsightCache } from "./insight-cache";
import { ANALYSIS_CONTEXT_LIMIT, SELECTION_ANALYSIS_PROMPT_VERSION, SELECTION_TEXT_LIMIT, type SelectionAnalysis, type SelectionAnalysisRequest } from "./selection-analysis";
import { completeAnalysisSelection, fragmentSentence, normalizeSelectionText, type SelectionFragment, type TextSelection } from "./selection-model";
import { SELECTION_TRANSLATION_PROMPT_VERSION, type SelectionTranslationRequest } from "./selection-translation";
import { contextualWindow, oversizedWordMeaning } from "./translation";
import type { SentenceInsight, SentenceRef } from "./types";

const WARM_LIMIT = 16;

export class SelectionService {
  readonly scope: string;
  private insights: SharedInsightCache;
  private paragraphs: RequestCache<SelectionTranslationRequest, string>;
  private analysisCache: RequestCache<SelectionAnalysisRequest, SelectionAnalysis>;
  private warmers = new Map<string, AbortController>();
  // Background sentence fills must not displace recent explicit word lookups.
  // Only small, fully resolved results are retained, with the exact context.
  private lookups = new Lru<string>(128);
  private revision = 0;
  constructor(private providers: Providers, concurrency = 2) {
    this.scope = providers.insightScope || providers.cacheScope || "";
    const queue = new Pool(concurrency);
    this.insights = new SharedInsightCache((sentence, signal, attempts, progress) =>
      queue.run(() => providers.insight(sentence, signal, attempts, progress), signal), signal => {
        queue.markForeground(signal);
        if (queue.full && !queue.isActive(signal)) this.insights.yieldBackground(signal, candidate => queue.isActive(candidate));
      }, this.scope);
    this.paragraphs = new RequestCache(64, request => JSON.stringify([this.scope, SELECTION_TRANSLATION_PROMPT_VERSION, request.text]), (request, signal) => {
      if (!providers.selectionTranslation) throw new Error("当前翻译服务不支持整段划词翻译。");
      return providers.selectionTranslation(request, signal);
    });
    this.analysisCache = new RequestCache<SelectionAnalysisRequest, SelectionAnalysis>(64,
      request => JSON.stringify([this.scope, SELECTION_ANALYSIS_PROMPT_VERSION, request.kind, request.text, request.sentences, request.context]),
      (request, signal) => this.providers.selectionAnalysis!(request, signal));
  }

  wrap(providers: Providers): Providers {
    // Sentence-level requests let every playback path use the same selection cache.
    return { ...providers, insight: (sentence, signal, attempts, progress) => this.insights.get(sentence, signal, attempts ?? 2, progress) };
  }

  async translate(selection: TextSelection, signal: AbortSignal, onProgress?: (translation: string) => void): Promise<string> {
    const { text, check } = this.begin(selection, signal);
    if (selection.kind === "paragraph") {
      const translation = await this.paragraphs.get({ text }, signal);
      check(); onProgress?.(translation); check();
      // Earlier warmers in this batch would be evicted before the queue could start them.
      for (const fragment of selection.fragments.slice(-WARM_LIMIT)) this.warm(fragment.sentence);
      return translation;
    }
    const fragments = selection.fragments.length ? selection.fragments : this.unmapped(text);
    const parts = fragments.map(() => "");
    const progress = (index: number, text: string) => {
      check();
      if (parts[index] === text) return;
      parts[index] = text;
      const firstMissing = parts.findIndex(part => !part);
      const ready = parts.slice(0, firstMissing < 0 ? parts.length : firstMissing).join(" ");
      if (ready) onProgress?.(ready);
    };
    // Subscribe foreground work first. Only the bounded warmers survive popup dismissal.
    const selected = fragments.map(async (fragment, index) => {
      const target = fragmentSentence(fragment);
      const partial = target !== fragment.sentence;
      const key = partial && target.text.length <= 256 && target.paragraphText.length <= 8192 ? insightKey(target) : "";
      const cached = partial && this.insights.peek(fragment.sentence);
      const hit = key && this.lookups.get(key) || cached && this.gloss(fragment, cached);
      if (hit) { progress(index, hit); return hit; }
      const pending = this.insights.get(target, signal, 2, value => progress(index, value.translation));
      const canWarm = index >= fragments.length - WARM_LIMIT;
      // A full-sentence selection and its warm-up share one request. For a
      // fragment, let the visible result finish before sending extra context.
      if (!partial && canWarm) this.warm(fragment.sentence);
      const { translation } = await pending;
      check();
      if (key && translation.length <= 1024) this.lookups.set(key, translation);
      progress(index, translation);
      if (partial && canWarm) { check(); this.warm(fragment.sentence); }
      return translation;
    });
    const result = await Promise.all(selected);
    check(); return result.join(" ");
  }

  async analyze(selection: TextSelection, signal: AbortSignal): Promise<SelectionAnalysis> {
    const { check } = this.begin(selection, signal);
    if (selection.kind === "word") throw new Error("请选择句子或段落进行结构分析。");
    const complete = completeAnalysisSelection(selection);
    if (!complete.sentences.length) return { summary: "", blocks: [], sentences: [], skippedFragments: complete.skippedFragments, unavailable: complete.unavailable };
    if (!this.providers.selectionAnalysis) throw new Error("当前翻译服务不支持结构分析。");
    const context = selection.kind === "sentence" && complete.text.length <= ANALYSIS_CONTEXT_LIMIT
      ? contextualWindow(selection.fragments[0].sentence, ANALYSIS_CONTEXT_LIMIT).text : "";
    const value = await this.analysisCache.get({ kind: selection.kind, text: complete.text, sentences: complete.sentences, context }, signal);
    check();
    return { ...value, ...(complete.skippedFragments ? { skippedFragments: complete.skippedFragments } : {}) };
  }

  cancelSelection(): void {
    this.revision++;
    for (const controller of this.warmers.values()) controller.abort();
    this.warmers.clear(); this.paragraphs.cancelPending();
    this.analysisCache.cancelPending();
  }

  cachedGlosses(sentence: SentenceRef) { return this.insights.peek(sentence)?.glosses; }
  cancelPending(): void { this.cancelSelection(); this.insights.cancelPending(); }

  clear(): void { this.cancelPending(); this.insights.clear(); this.lookups.clear(); this.paragraphs.clear(); this.analysisCache.clear(); }

  private warm(sentence: SentenceRef): void {
    const key = insightKey(sentence);
    if (this.warmers.has(key)) return;
    while (this.warmers.size >= WARM_LIMIT) {
      const [oldest, controller] = this.warmers.entries().next().value!;
      this.warmers.delete(oldest); controller.abort();
    }
    const controller = new AbortController(); this.warmers.set(key, controller);
    void this.insights.get(sentence, controller.signal).catch(() => {}).finally(() => {
      if (this.warmers.get(key) === controller) this.warmers.delete(key);
    });
  }

  private begin(selection: TextSelection, signal: AbortSignal) {
    cancelled(signal);
    const text = selection.text.length <= SELECTION_TEXT_LIMIT && normalizeSelectionText(selection.text);
    if (!text) throw new Error(`请选择不超过 ${SELECTION_TEXT_LIMIT} 字符的文字。`);
    const revision = this.revision;
    return { text, check: () => {
      if (signal.aborted || revision !== this.revision) throw new Error("Request cancelled");
    } };
  }
  private unmapped(text: string): SelectionFragment[] {
    const model = buildDocument({ content: [{ content: [{ text }] }] }, "selection");
    if (!model.sentences.length) throw new Error("选区没有可翻译的文字。");
    return model.sentences.map(sentence => ({ sentence, start: 0, end: sentence.text.length }));
  }
  private gloss(fragment: SelectionFragment, insight: SentenceInsight): string | undefined {
    const { sentence, start, end } = fragment;
    const tokens = sentence.tokens.filter(token => token.start >= start && token.end <= end);
    if (!tokens.length || normalizeSelectionText(sentence.text.slice(tokens[0].start, tokens.at(-1)!.end))
      !== normalizeSelectionText(sentence.text.slice(start, end))) return;
    const ids = tokens.map(token => token.id);
    const meaning = insight.glosses.find(gloss => gloss.tokenIds.length === ids.length && gloss.tokenIds.every((id, index) => id === ids[index]))?.meaning;
    if (meaning && ids.length === 1 && oversizedWordMeaning(tokens[0].text, meaning)) return;
    return meaning;
  }
}
