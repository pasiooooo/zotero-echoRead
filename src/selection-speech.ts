// SPDX-License-Identifier: AGPL-3.0-only
import { SourceUnits } from "./source-units";
import type { AudioOutput, Providers } from "./engine";
import { normalizeSelectionText } from "./selection-model";
import type { SentenceRef, SpeechClip } from "./types";

export type PronunciationStatus = "loading" | "playing" | "ready" | "error";
const BYTE_LIMIT = 8 * 1024 * 1024;
export const SELECTION_SPEECH_LIMIT = 4096;
export interface SelectionSpeechTracking { sentence: SentenceRef; window: Window; tokens(ids: string[]): void }
interface CachedClip { clip: SpeechClip; ids: string[] }

/** One short selection, without document context, engine prefetch or translation. */
export class SelectionSpeech {
  private request?: AbortController;
  private output?: AudioOutput;
  private revision = 0;
  private cache = new Map<string, CachedClip>();
  private frame?: { window: Window; id: number };
  private clearTokens?: () => void;
  constructor(private createOutput: () => AudioOutput, private allowed: () => boolean) {}

  async pronounce(text: string, providers: Providers, update: (status: PronunciationStatus, message?: string) => void, tracking?: SelectionSpeechTracking): Promise<void> {
    this.stop();
    if (!this.allowed()) return;
    const source = normalizeSelectionText(text);
    if (!source || source.length > SELECTION_SPEECH_LIMIT) {
      update("error", `请缩短发音选区（最多 ${SELECTION_SPEECH_LIMIT} 字符）。`); return;
    }
    const revision = this.revision, controller = this.request = new AbortController();
    const current = () => revision === this.revision && !controller.signal.aborted && this.allowed();
    const key = JSON.stringify([providers.audioScope || "", source]);
    const sentence: SentenceRef = tracking?.sentence.text === source ? { ...tracking.sentence, paragraphText: source, contextComplete: false } : { id: "selection-pronunciation", text: source, paragraphId: "selection-pronunciation",
      paragraphText: source, paragraphStart: 0, contextComplete: false, tokens: [], units: SourceUnits.empty(source.length) };
    update("loading");
    try {
      const cached = providers.audioScope ? this.cache.get(key) : undefined;
      let clip: SpeechClip | undefined;
      if (cached) {
        this.cache.delete(key); this.cache.set(key, cached);
        const ids = new Map(cached.ids.map((id, index) => [id, sentence.tokens[index]?.id]));
        clip = { ...cached.clip, timings: cached.clip.timings.map(timing => {
          const mapped = timing.tokenIds.map(id => ids.get(id));
          return { ...timing, tokenIds: mapped.every((id): id is string => !!id) ? mapped : [] };
        }) };
      }
      else {
        clip = await providers.speech(sentence, controller.signal);
        if (!current()) return;
        if (providers.audioScope && clip.audio.size <= BYTE_LIMIT) {
          this.cache.set(key, { clip, ids: sentence.tokens.map(token => token.id) });
          let bytes = [...this.cache.values()].reduce((total, value) => total + value.clip.audio.size, 0);
          while (this.cache.size > 16 || bytes > BYTE_LIMIT) {
            const oldest = this.cache.keys().next().value!;
            bytes -= this.cache.get(oldest)!.clip.audio.size; this.cache.delete(oldest);
          }
        }
      }
      if (!current()) return;
      const output = this.output ||= this.createOutput();
      let ended = false;
      output.ended = () => { if (current()) { ended = true; this.stopTracking(); output.stop(); update("ready"); } };
      output.error = message => { if (current()) { ended = true; this.stopTracking(); output.stop(); update("error", message); } };
      output.load(clip); output.setRate(1);
      await output.play();
      if (current() && !ended) {
        update("playing");
        if (tracking && tracking.sentence.text === source) {
          const indices = new Map(sentence.tokens.map((token, index) => [token.id, index]));
          const timings = clip.timings.filter(timing => Number.isFinite(timing.start) && Number.isFinite(timing.end) && timing.start >= 0 && timing.end > timing.start
            && timing.tokenIds.length && timing.tokenIds.every((id, index) => indices.has(id)
              && (index === 0 || indices.get(id)! === indices.get(timing.tokenIds[index - 1])! + 1)));
          // Highlighting is optional. A missing PDF mapping must not turn
          // successfully playing audio into a pronunciation error.
          const highlight = (ids: string[]) => {
            try { tracking.tokens(ids); }
            catch { /* A PDF page can disappear between animation frames. */ }
          };
          this.clearTokens = () => highlight([]);
          let last = "";
          const tick = () => {
            this.frame = undefined;
            if (!current()) { if (revision === this.revision) this.stop(); return; }
            const ids = timings.find(timing => output.currentTime >= timing.start && output.currentTime < timing.end)?.tokenIds || [];
            const next = ids.join("|"); if (last !== next) { last = next; highlight(ids); }
            if (timings.length) this.frame = { window: tracking.window, id: tracking.window.requestAnimationFrame(tick) };
          };
          tick();
        }
      }
      else if (revision === this.revision) output.stop();
    } catch (error) {
      if (current()) { this.stopTracking(); this.output?.stop(); update("error", error instanceof Error ? error.message : String(error)); }
    }
  }
  private stopTracking(): void {
    if (this.frame) this.frame.window.cancelAnimationFrame(this.frame.id);
    this.frame = undefined; this.clearTokens?.(); this.clearTokens = undefined;
  }
  stop(): void { this.revision++; this.request?.abort(); this.request = undefined; this.stopTracking(); this.output?.stop(); }
  clear(): void { this.stop(); this.cache.clear(); }
}
