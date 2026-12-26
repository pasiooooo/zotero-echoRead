// SPDX-License-Identifier: AGPL-3.0-only
import { FISH_SHORT_TEXT } from "./fish";
import { cancelled } from "./http";
import type { Recording } from "./dictionary";
import { playRecording, speakLocally } from "./local-speech";
import { SourceUnits } from "./source-units";
import type { AudioOutput, Providers } from "./engine";
import { normalizeSelectionText } from "./selection-model";
import type { SentenceRef, SpeechClip, Timing, TokenRef } from "./types";

export type PronunciationStatus = "loading" | "playing" | "ready" | "error";
const BYTE_LIMIT = 8 * 1024 * 1024;
export const SELECTION_SPEECH_LIMIT = 4096;
export interface SelectionSpeechTracking { sentence: SentenceRef; window: Window; tokens(ids: string[]): void; recordingStarted?(accent?: Recording["accent"], baseForm?: string): void }
interface CachedClip { clip: SpeechClip; tokens: TokenRef[] }

/** One short selection, without document context, engine prefetch or translation. */
export class SelectionSpeech {
  private request?: AbortController;
  private output?: AudioOutput;
  private revision = 0;
  private cache = new Map<string, CachedClip>();
  private cacheBytes = 0;
  private cacheEpoch = 0;
  private frame?: { window: Window; id: number };
  private clearTokens?: () => void;
  constructor(private createOutput: () => AudioOutput, private allowed: () => boolean) {}

  // Reuse a completed short clip across reading and selection only when
  // the provider certifies the same request shape for both modes.
  wrap(providers: Providers): Providers {
    const scope = providers.audioScope;
    if (!scope) return providers;
    return { ...providers, speech: async (sentence, signal, stream) => {
      cancelled(signal);
      if (sentence.text.length > FISH_SHORT_TEXT) return providers.speech(sentence, signal, stream);
      const key = JSON.stringify([scope, sentence.text]);
      const cached = this.lookup(key, sentence, true);
      if (cached) return cached;
      const epoch = this.cacheEpoch;
      const clip = await providers.speech(sentence, signal, stream);
      if (!signal.aborted && epoch === this.cacheEpoch && clip.reusableAcrossModes && clip.identity === scope) this.remember(key, sentence, clip);
      return clip;
    } };
  }
  private lookup(key: string, sentence: SentenceRef, reading = false): SpeechClip | undefined {
    const entry = this.cache.get(key);
    if (!entry || reading && !entry.clip.reusableAcrossModes) return;
    const { clip, tokens } = entry;
    // Identical characters can have different token boundaries in two PDFs.
    if (tokens.length !== sentence.tokens.length || tokens.some((token, i) => {
      const other = sentence.tokens[i];
      return token.start !== other.start || token.end !== other.end || token.text !== other.text;
    })) return;
    this.cache.delete(key); this.cache.set(key, entry);
    if (tokens.every((token, i) => token.id === sentence.tokens[i].id)) return clip;
    const ids = new Map(tokens.map((token, i) => [token.id, sentence.tokens[i].id]));
    return { ...clip, timings: clip.timings.map(timing => {
      const mapped = timing.tokenIds.map(id => ids.get(id));
      return { ...timing, tokenIds: mapped.every((id): id is string => !!id) ? mapped : [] };
    }) };
  }
  private remember(key: string, sentence: SentenceRef, clip: SpeechClip): void {
    if (clip.audio.size > BYTE_LIMIT) return;
    this.cacheBytes -= this.cache.get(key)?.clip.audio.size || 0;
    this.cache.delete(key);
    this.cache.set(key, { clip, tokens: sentence.tokens });
    this.cacheBytes += clip.audio.size;
    while (this.cache.size > 128 || this.cacheBytes > BYTE_LIMIT) {
      const oldest = this.cache.keys().next().value!;
      this.cacheBytes -= this.cache.get(oldest)!.clip.audio.size;
      this.cache.delete(oldest);
    }
  }

  async pronounce(text: string, providers: Providers | { localLanguage: string; recording?: Promise<Recording | undefined>; recordingOnly?: boolean }, update: (status: PronunciationStatus, message?: string) => void, tracking?: SelectionSpeechTracking): Promise<void> {
    this.stop();
    if (!this.allowed()) return;
    const source = normalizeSelectionText(text);
    if (!source || source.length > SELECTION_SPEECH_LIMIT) {
      update("error", `请缩短发音选区（最多 ${SELECTION_SPEECH_LIMIT} 字符）。`); return;
    }
    const revision = this.revision, controller = this.request = new AbortController();
    const current = () => revision === this.revision && !controller.signal.aborted && this.allowed();
    update("loading");
    if ("localLanguage" in providers) {
      try {
        if (!tracking || tracking.sentence.text !== source) throw new Error("无法定位本机发音选区。");
        let recording = providers.recording && await providers.recording.catch(() => undefined);
        if (!current()) return;
        const started = () => { if (current()) update("playing"); };
        let played = false;
        for (let attempt = 0; recording && current() && attempt < 3; attempt++) {
          played = await playRecording(recording, tracking, () => this.output ||= this.createOutput(),
            controller.signal, current, started);
          if (played || !current() || providers.recordingOnly || !recording.alternative || attempt === 2) break;
          recording = await recording.alternative().catch(() => undefined);
        }
        if (!played && current() && providers.recordingOnly) throw new Error("无法播放这条词典录音。");
        if (!played && current()) await speakLocally(tracking, providers.localLanguage, controller.signal, current, started);
        if (current()) update("ready");
      } catch (error) {
        if (current()) update("error", error instanceof Error ? error.message : "本机发音失败。");
      }
      return;
    }
    const key = JSON.stringify([providers.audioScope || "", source]);
    const sentence: SentenceRef = tracking?.sentence.text === source ? { ...tracking.sentence, paragraphText: source, contextComplete: false } : { id: "selection-pronunciation", text: source, paragraphId: "selection-pronunciation",
      paragraphText: source, paragraphStart: 0, contextComplete: false, tokens: [], units: SourceUnits.empty(source.length) };
    try {
      let clip = providers.audioScope ? this.lookup(key, sentence) : undefined;
      let playing = false, ended = false;
      let timings: Timing[] = [];
      const indices = new Map(sentence.tokens.map((token, index) => [token.id, index]));
      const played = (values: Timing[]) => {
        if (!current() || ended) return;
        if (!playing) { playing = true; update("playing"); }
        if (!tracking || tracking.sentence.text !== source) return;
        timings = values.filter(timing => Number.isFinite(timing.start) && Number.isFinite(timing.end) && timing.start >= 0 && timing.end > timing.start
          && timing.tokenIds.length && timing.tokenIds.every((id, index) => indices.has(id)
            && (index === 0 || indices.get(id)! === indices.get(timing.tokenIds[index - 1])! + 1)));
        if (this.frame) return;
        const highlight = (ids: string[]) => {
          try { tracking.tokens(ids); }
          catch { /* A PDF page can disappear between animation frames. */ }
        };
        this.clearTokens = () => highlight([]);
        let last = "";
        const tick = () => {
          this.frame = undefined;
          if (!current()) { if (revision === this.revision) this.stop(); return; }
          const time = this.output!.currentTime;
          const ids = timings.find(timing => time >= timing.start && time < timing.end)?.tokenIds || [];
          const next = ids.join("|"); if (last !== next) { last = next; highlight(ids); }
          if (timings.length && current()) this.frame = { window: tracking.window, id: tracking.window.requestAnimationFrame(tick) };
        };
        tick();
      };
      if (!clip) {
        const stream = providers.streaming ? (this.output ||= this.createOutput()).openStream?.({ canPlay: current, playing: played }) : undefined;
        clip = stream ? await providers.speech(sentence, controller.signal, stream) : await providers.speech(sentence, controller.signal);
        if (!current()) { if (revision === this.revision) this.stop(); return; }
        if (providers.audioScope && (!clip.identity || clip.identity === providers.audioScope)) this.remember(key, sentence, clip);
      }
      if (!current()) return;
      const output = this.output ||= this.createOutput();
      output.ended = () => { if (current()) { ended = true; this.stopTracking(); output.stop(); update("ready"); } };
      output.error = message => { if (current()) { ended = true; this.stopTracking(); output.stop(); update("error", message); } };
      output.load(clip); output.setRate(1);
      await output.play();
      if (current() && !ended) played(clip.timings);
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
  clear(): void { this.stop(); this.cacheEpoch++; this.cache.clear(); this.cacheBytes = 0; }
}
