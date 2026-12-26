// SPDX-License-Identifier: AGPL-3.0-only
import { PendingSpeech, type SpeechStream, type StreamEvents } from "./mp3-stream";
import { cancelled, canRetry, HttpError } from "./http";
import { DEFAULT_BUFFERING, translationGlossMode } from "./profiles";
import type { BufferingConfig, DocumentModel, GlossMode, SentenceInsight, SentenceRef, SpeechClip } from "./types";
import type { SelectionAnalysis, SelectionAnalysisRequest } from "./selection-analysis";
import type { SelectionTranslationRequest } from "./selection-translation";

export interface AudioOutput {
  currentTime: number; ended: () => void; error: (message: string) => void;
  prepare?(): void;
  playRecording?(audio: Blob, current: () => boolean): Promise<void>;
  preload?(clip?: SpeechClip): void;
  openStream?(events: StreamEvents): SpeechStream | undefined;
  load(clip: SpeechClip): void; play(): Promise<void>; pause(): void; stop(keep?: SpeechClip): void; setRate(rate: number): void;
}
export interface PlaybackState {
  status: "idle" | "buffering" | "playing" | "paused" | "error" | "complete";
  index: number; sentence?: SentenceRef; insight?: SentenceInsight; tokenIds: string[];
  wordTimestamps: boolean; granularity?: "none" | "phrase" | "word"; translationEnabled?: boolean; error?: string; insightError?: string;
  glossMode?: GlossMode;
  /** Neighbours inside one short silence. Never used for a timed word highlight. */
  phraseGap?: string[];
}
export interface Providers {
  streaming?: boolean;
  prefetchStreaming?: boolean;
  speech(sentence: SentenceRef, signal: AbortSignal, stream?: SpeechStream): Promise<SpeechClip>;
  insight(sentence: SentenceRef, signal: AbortSignal, attempts?: 1 | 2, onProgress?: (insight: SentenceInsight) => void): Promise<SentenceInsight>;
  selectionAnalysis?(request: SelectionAnalysisRequest, signal: AbortSignal): Promise<SelectionAnalysis>;
  selectionTranslation?(request: SelectionTranslationRequest, signal: AbortSignal): Promise<string>;
  cacheScope?: string; audioScope?: string; insightScope?: string;
}
export interface SpeechOverride { speech: Providers["speech"]; cacheScope: string }
/** The same text may appear twice inside one paragraph with different neighbours. */
export function insightKey(s: SentenceRef, scope = "") {
  return JSON.stringify([scope, s.id, s.text, s.paragraphText, s.paragraphStart, s.contextComplete, s.tokens]);
}
export class Lru<T> {
  private values = new Map<string, T>();
  constructor(private capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 0) throw new RangeError("Invalid cache capacity");
  }
  get(key: string): T | undefined {
    const value = this.values.get(key);
    if (value !== undefined) { this.values.delete(key); this.values.set(key, value); }
    return value;
  }
  set(key: string, value: T): void {
    this.values.delete(key); this.values.set(key, value);
    while (this.values.size > this.capacity) this.values.delete(this.values.keys().next().value!);
  }
  clear(): void { this.values.clear(); }
}
export class Pool {
  private foreground = new WeakSet<AbortSignal>();
  private active = 0;
  private running = new Set<AbortSignal>();
  private queue: { run: () => void; signal: AbortSignal }[] = [];
  constructor(private limit: number) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 8) throw new Error("请求并发必须为 1–8 的整数。");
  }
  run<T>(task: () => Promise<T>, signal: AbortSignal, priority = false): Promise<T> {
    return new Promise((resolve, reject) => {
      const abort = () => { this.queue = this.queue.filter(job => job.run !== run); signal.removeEventListener("abort", abort); reject(new Error("Request cancelled")); };
      const run = () => {
        if (signal.aborted) { abort(); return; }
        this.active++; this.running.add(signal);
        Promise.resolve().then(() => { cancelled(signal); return task(); }).then(resolve, reject).finally(() => {
          signal.removeEventListener("abort", abort); this.running.delete(signal); this.active--; this.drain();
        });
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) { abort(); return; }
      const queued = { run, signal };
      if (priority) this.queue.unshift(queued);
      else {
        this.queue.push(queued);
        if (this.foreground.has(signal)) this.promoteForeground();
      }
      this.drain();
    });
  }
  // A visible selection can subscribe before its warmer enters the queue.
  markForeground(signal: AbortSignal): void {
    this.foreground.add(signal);
    this.promoteForeground();
  }
  private promoteForeground(): void {
    this.queue.sort((a, b) => Number(this.foreground.has(b.signal)) - Number(this.foreground.has(a.signal)));
  }
  prioritize(signal: AbortSignal): void {
    const index = this.queue.findIndex(job => job.signal === signal);
    if (index > 0) this.queue.unshift(this.queue.splice(index, 1)[0]);
  }
  isActive(signal: AbortSignal): boolean { return this.running.has(signal); }
  get full(): boolean { return this.active >= this.limit; }
  private drain() { while (this.active < this.limit && this.queue.length) this.queue.shift()!.run(); }
}
interface Job<T> { index: number; controller: AbortController; promise: Promise<T>; ready?: Promise<T>; latest?: T }
interface AudioJob extends Job<SpeechClip> { pending?: PendingSpeech }
interface CachedAudio { clip: SpeechClip; index: number; seconds: number }
/** After this many consecutive translation failures only the sentence being read is attempted. */
const INSIGHT_FAILURE_LIMIT = 3;
const INSIGHT_RETRY_MS = 3000;
const TRANSLATION_WAIT_MS = 1500;

// One deadline per automatic transition, starting at the first playable
// prefix or complete clip. A late glossary keeps its original request.
class TranslationWait {
  private timer?: ReturnType<typeof setTimeout>;
  private release!: () => void;
  readonly deadline = new Promise<undefined>(resolve => { this.release = () => resolve(undefined); });
  expired = false;
  private closed = false;
  private readyAt?: number;
  private resume?: () => void;
  constructor(private enabled: boolean) {}
  arm(resume: () => void) {
    if (this.closed || this.expired || this.readyAt !== undefined) return;
    this.readyAt = Date.now();
    this.resume = resume;
    this.schedule();
  }
  setEnabled(enabled: boolean) {
    if (enabled === this.enabled || this.closed || this.expired) return;
    this.enabled = enabled;
    this.schedule();
  }
  private schedule() {
    clearTimeout(this.timer);
    if (!this.enabled || this.readyAt === undefined) return;
    // A settings change must never restart the full grace period.
    const elapsed = Math.max(0, Date.now() - this.readyAt);
    this.timer = setTimeout(() => {
      this.expired = true;
      this.release(); this.resume?.();
    }, Math.max(0, TRANSLATION_WAIT_MS - elapsed));
  }
  close() {
    this.closed = true; clearTimeout(this.timer); this.resume = undefined;
  }
}
export class Engine {
  state: PlaybackState = { status: "idle", index: 0, tokenIds: [], wordTimestamps: false, translationEnabled: true };
  readonly metrics = { firstReadyMs: 0, boundaryWaitMs: [] as number[], translationReadyMs: [] as { index: number; ms: number }[], prefetchHits: 0 };
  private model?: DocumentModel;
  private generation = 0;
  private translationEpoch = 0;
  private controller = new AbortController();
  private wantedPlaying = false;
  private clip?: SpeechClip;
  private partialTimings?: SpeechClip["timings"];
  private rate = 1;
  private lastSchedule = -1;
  private listeners = new Set<(state: PlaybackState) => void>();
  private audioCache = new Map<string, CachedAudio>();
  private measured = new WeakMap<SentenceRef, { seconds: number; bytes: number }>();
  private insightCache = new Lru<SentenceInsight>(128);
  private insightKeys = new WeakMap<SentenceRef, string>();
  private audioJobs = new Map<string, AudioJob>();
  private insightJobs = new Map<number, Job<SentenceInsight>>();
  private failures = new Map<string, Error>();
  private insightFailures = new Map<string, Error>();
  private insightStreak = 0;
  private insightRetry?: ReturnType<typeof setTimeout>;
  private firstReady = false;
  private smoothPlayback: boolean;
  private translationWait?: TranslationWait;
  private audioPool: Pool;
  private insightPool: Pool;
  private options: BufferingConfig;
  private latency = 3000;
  constructor(private output: AudioOutput, private providers: Providers, options: Partial<BufferingConfig> & { translationEnabled?: boolean; glossMode?: GlossMode; smoothPlayback?: boolean } = {}) {
    this.options = { ...DEFAULT_BUFFERING, ...options };
    this.audioPool = new Pool(this.options.audioConcurrency); this.insightPool = new Pool(this.options.translationConcurrency);
    this.smoothPlayback = options.smoothPlayback !== false;
    this.state.translationEnabled = options.translationEnabled !== false;
    this.state.glossMode = translationGlossMode(options.glossMode);
    output.ended = () => { if (this.state.status === "playing" && this.wantedPlaying) void this.activate(this.state.index + 1, this.generation, undefined, true); };
    output.error = message => { if (!["idle", "complete"].includes(this.state.status)) this.fail(message); };
  }
  subscribe(listener: (state: PlaybackState) => void): () => void { this.listeners.add(listener); listener(this.state); return () => this.listeners.delete(listener); }
  private update(state: Partial<PlaybackState>) {
    if (state.translationEnabled === false || state.tokenIds && !("phraseGap" in state)) state.phraseGap = undefined;
    this.state = { ...this.state, ...state };
    for (const listener of this.listeners) listener(this.state);
  }
  async start(model: DocumentModel, index: number): Promise<void> {
    this.stop(); this.model = model; this.controller = new AbortController(); this.wantedPlaying = true;
    this.firstReady = false; this.metrics.firstReadyMs = 0; this.metrics.boundaryWaitMs = []; this.metrics.translationReadyMs = []; this.metrics.prefetchHits = 0;
    await this.activate(Math.max(0, index), this.generation);
  }
  async jump(index: number, preservePaused = false, override?: SpeechOverride): Promise<void> {
    if (!this.model) return;
    const paused = preservePaused && !this.wantedPlaying;
    this.generation++; this.wantedPlaying = !paused;
    if (this.controller.signal.aborted) this.controller = new AbortController();
    this.failures.clear(); this.insightFailures.clear();
    await this.activate(Math.max(0, Math.min(index, this.model.sentences.length)), this.generation, override);
  }
  async repeat(override?: SpeechOverride): Promise<void> {
    if (this.model) await this.jump(Math.min(this.state.index, this.model.sentences.length - 1), false, override);
  }
  pause(): void {
    if (!["playing", "buffering"].includes(this.state.status)) return;
    this.wantedPlaying = false; this.output.pause(); this.update({ status: "paused" });
  }
  async resume(): Promise<void> {
    if (this.state.status !== "paused") return;
    this.wantedPlaying = true;
    if (this.clip) await this.play(this.generation); else this.update({ status: "buffering" });
  }
  private endSession(): void {
    this.translationWait?.close(); this.translationWait = undefined;
    this.controller.abort(); this.wantedPlaying = false; this.cancelInsightRetry();
    this.audioJobs.clear(); this.insightJobs.clear(); this.failures.clear(); this.insightFailures.clear();
    this.insightStreak = 0; this.clip = undefined; this.partialTimings = undefined;
    this.output.preload?.();
  }
  stop(): void {
    this.generation++; this.endSession(); this.output.stop();
    this.update({ status: "idle", sentence: undefined, insight: undefined, insightError: undefined, tokenIds: [], wordTimestamps: false, granularity: "none", error: undefined });
  }
  clearCaches(): void { this.stop(); this.audioCache.clear(); this.measured = new WeakMap(); this.insightCache.clear(); }
  setSmoothPlayback(enabled: boolean): void {
    this.smoothPlayback = enabled;
    this.translationWait?.setEnabled(enabled);
  }
  setTranslationEnabled(enabled: boolean): void {
    if (this.state.translationEnabled === enabled) return;
    this.translationEpoch++;
    this.insightFailures.clear(); this.insightStreak = 0; this.cancelInsightRetry();
    for (const job of this.insightJobs.values()) job.controller.abort();
    this.insightJobs.clear(); this.update({ translationEnabled: enabled, insight: undefined, insightError: undefined });
    const index = this.state.index, generation = this.generation;
    if (enabled && this.state.sentence && ["playing", "paused"].includes(this.state.status)) {
      void this.analysis(index).then(insight => {
        if (insight && this.current(index, generation) && this.state.translationEnabled) this.update({ insight: this.latestInsight(index) || insight });
      }).catch(error => this.insightFailed(index, generation, error));
    }
    this.schedule();
  }
  setRate(rate: number): void {
    if (![0.75, 1, 1.5, 2].includes(rate)) throw new Error("Unsupported playback rate");
    this.rate = rate; this.output.setRate(rate);
  }
  tick(): void {
    const timings = this.clip?.timings || this.partialTimings;
    if (!timings || !["playing", "paused"].includes(this.state.status)) return;
    const time = this.output.currentTime;
    const current = timings.find(t => time >= t.start && time < t.end);
    const ids = current?.tokenIds || [];
    let phraseGap: string[] | undefined;
    if (!current && this.state.glossMode === "phrase" && this.state.translationEnabled && this.state.insight) {
      const i = timings.findIndex(t => t.start > time);
      if (i > 0 && timings[i].start - timings[i - 1].end <= 0.16) {
        const left = timings[i - 1].tokenIds.at(-1), right = timings[i].tokenIds[0];
        if (left && right && this.state.insight.glosses.some(g => {
          const position = g.tokenIds.indexOf(left);
          return position >= 0 && g.tokenIds[position + 1] === right;
        })) phraseGap = [left, right];
      }
    }
    if (ids.join("|") !== this.state.tokenIds.join("|") || phraseGap?.join("|") !== this.state.phraseGap?.join("|")) {
      this.update({ tokenIds: ids, phraseGap });
    }
    if (this.state.status === "playing" && Math.abs(this.output.currentTime - this.lastSchedule) >= 0.25) { this.lastSchedule = this.output.currentTime; this.schedule(); }
  }
  private fail(message: string) {
    this.endSession(); this.output.pause();
    this.update({ status: "error", error: message, tokenIds: [], insight: undefined });
  }
  private cancelInsightRetry() { if (this.insightRetry !== undefined) clearTimeout(this.insightRetry); this.insightRetry = undefined; }
  private current(index: number, generation: number): boolean {
    return generation === this.generation && index === this.state.index && !this.controller.signal.aborted
      && !!this.state.sentence && !["idle", "complete", "error"].includes(this.state.status);
  }
  /** A missing translation is reported next to the sentence but never stops it from being read aloud. */
  private insightFailed(index: number, generation: number, error: unknown, retry = true): void {
    if (!this.current(index, generation) || !this.state.translationEnabled) return;
    this.update({ insightError: error instanceof Error ? error.message : "当前句翻译暂不可用" });
    this.cancelInsightRetry();
    // One delayed retry covers a brief outage; a service that keeps failing is asked once per sentence only.
    if (!retry || !canRetry(error) || this.insightStreak >= INSIGHT_FAILURE_LIMIT) return;
    this.insightRetry = setTimeout(() => {
      this.insightRetry = undefined;
      if (!this.current(index, generation) || !this.state.translationEnabled || this.insightStreak >= INSIGHT_FAILURE_LIMIT) return;
      this.insightFailures.delete(this.insightKey(this.model!.sentences[index]));
      void this.analysis(index).then(value => {
        if (value && this.current(index, generation) && this.state.translationEnabled) this.update({ insight: this.latestInsight(index) || value, insightError: undefined });
      }, failure => this.insightFailed(index, generation, failure, false));
    }, Math.max(INSIGHT_RETRY_MS, error instanceof HttpError ? error.retryAfter : 0));
  }
  private async play(generation: number) {
    try {
      await this.output.play(); if (generation !== this.generation) return;
      if (!this.wantedPlaying) { this.output.pause(); return; } this.update({ status: "playing" });
    } catch { if (generation === this.generation && this.wantedPlaying) this.fail("Audio could not be played. Retry this sentence."); }
  }
  private async activate(index: number, generation: number, override?: SpeechOverride, advancing = false): Promise<void> {
    if (generation !== this.generation || !this.model) return;
    this.translationWait?.close(); this.translationWait = undefined;
    const sentence = this.model.sentences[index];
    const audioKey = sentence ? this.audioKey(index, override) : "";
    const next = this.audioCache.get(audioKey);
    if (next) this.output.stop(next.clip); else this.output.stop();
    this.clip = undefined; this.partialTimings = undefined; this.lastSchedule = -1; this.cancelInsightRetry();
    if (!sentence) {
      this.endSession();
      this.update({ status: "complete", index, sentence: undefined, insight: undefined, insightError: undefined, tokenIds: [], wordTimestamps: false, granularity: "none" }); return;
    }
    this.update({ status: this.wantedPlaying ? "buffering" : "paused", index, sentence, insight: undefined, insightError: undefined, error: undefined, tokenIds: [], wordTimestamps: false, granularity: "none" });
    const started = Date.now();
    if (this.wantedPlaying) this.output.prepare?.();
    if (next) this.metrics.prefetchHits++;
    const stale = () => generation !== this.generation || this.controller.signal.aborted || this.state.index !== index;
    const wait = this.translationWait = advancing ? new TranslationWait(this.smoothPlayback) : undefined;
    const audioReady = () => {
      if (stale()) return false;
      if (!this.state.translationEnabled || this.state.insight?.translation || this.state.insightError || wait?.expired) return true;
      wait?.arm(() => { if (!stale()) stream?.pump(); });
      return false;
    };
    // A failure recorded while this sentence was only being prefetched must not decide its fate now:
    // the sentence gets one attempt of its own when the playhead arrives.
    const insightKey = this.state.translationEnabled ? this.insightKey(sentence) : "";
    const joinedAudio = this.audioJobs.get(audioKey), joinedInsight = this.insightJobs.has(index);
    this.failures.delete(audioKey); this.insightFailures.delete(insightKey);
    let ready = false;
    const markReady = () => {
      if (ready) return;
      ready = true;
      const wait = Date.now() - started;
      if (!this.firstReady) { this.metrics.firstReadyMs = wait; this.firstReady = true; } else this.metrics.boundaryWaitMs.push(wait);
    };
    // Only the active sentence can own the output. A queued request may
    // hand over an intact prefix now, without waiting for its final packet.
    const stream: SpeechStream | undefined = !override && this.providers.streaming && this.rate === 1 && this.wantedPlaying && !next
      && (!joinedAudio || joinedAudio.pending?.joinable) ? this.output.openStream?.({
        initialBufferSeconds: .55,
        canPlay: () => this.wantedPlaying && this.rate === 1 && audioReady(),
        playing: timings => {
          if (stale() || this.state.index !== index || !this.wantedPlaying || this.clip) return;
          markReady(); this.partialTimings = timings;
          const granularity = !timings.length ? "none" : timings.some(t => t.tokenIds.length > 1) ? "phrase" : "word";
          if (this.state.status !== "playing" || this.state.granularity !== granularity) {
            this.update({ status: "playing", wordTimestamps: granularity === "word", granularity });
          }
        }
      }) : undefined;
    if (stream) joinedAudio?.pending?.attach(stream);
    const audio = this.audio(index, override, stream).catch(error => {
      // Once any prefix has played, retrying here would repeat the words.
      if (!joinedAudio || stale() || error instanceof HttpError || stream?.started || joinedAudio.pending?.started) throw error;
      this.failures.delete(audioKey); return this.audio(index, override);
    });
    let untranslated = false;
    const insight = this.analysis(index).catch(error => {
      if (!joinedInsight || stale() || error instanceof HttpError) throw error;
      this.insightFailures.delete(insightKey); return this.analysis(index);
    }).then(value => {
      if (!stale() && this.state.translationEnabled && value) {
        this.metrics.translationReadyMs.push({ index, ms: Date.now() - started }); this.update({ insight: this.latestInsight(index) || value });
        stream?.pump();
      }
      return value;
    }).catch(error => {
      untranslated = true; this.insightFailed(index, generation, error);
      if (!stale()) stream?.pump();
      return undefined;
    });
    this.schedule();
    try {
      const clip = await audio;
      if (stale()) return;
      if (wait) audioReady();
      const result = await (wait ? Promise.race([insight, wait.deadline]) : insight);
      if (stale()) return;
      let translated = this.state.translationEnabled ? this.latestInsight(index) || result : undefined;
      if (this.state.translationEnabled && !translated && !untranslated && !wait?.expired) {
        // Translation may have been toggled while preparing audio.
        if (wait) audioReady();
        const current = this.analysis(index);
        try { translated = await (wait ? Promise.race([current, wait.deadline]) : current); }
        catch (error) { this.insightFailed(index, generation, error); }
      }
      if (stale()) return;
      this.partialTimings = undefined; this.clip = clip; this.output.load(clip); this.output.setRate(this.rate);
      this.preloadNext();
      const granularity = clip.granularity || (!clip.timings.length ? "none" : clip.timings.some(t => t.tokenIds.length > 1) ? "phrase" : "word");
      this.update({ insight: this.state.translationEnabled ? translated : undefined, wordTimestamps: granularity === "word", granularity });
      markReady();
      if (this.wantedPlaying) await this.play(generation); else this.update({ status: "paused" });
    } catch (error) { if (!stale()) this.fail(error instanceof Error ? error.message : "Sentence preparation failed"); }
    finally { wait?.close(); if (this.translationWait === wait) this.translationWait = undefined; }
  }
  private audioKey(index: number, override?: SpeechOverride): string {
    const s = this.model!.sentences[index];
    return JSON.stringify([override?.cacheScope || this.providers.audioScope || this.providers.cacheScope || "", s.id, s.text]);
  }
  private insightKey(sentence: SentenceRef): string {
    let key = this.insightKeys.get(sentence);
    if (!key) { key = insightKey(sentence, this.providers.insightScope || this.providers.cacheScope); this.insightKeys.set(sentence, key); }
    return key;
  }
  private latestInsight(index: number): SentenceInsight | undefined {
    return this.insightJobs.get(index)?.latest || this.insightCache.get(this.insightKey(this.model!.sentences[index]));
  }
  private jobController(): AbortController {
    const child = new AbortController(), session = this.controller.signal;
    const abort = () => child.abort(); session.addEventListener("abort", abort, { once: true });
    child.signal.addEventListener("abort", () => session.removeEventListener("abort", abort), { once: true });
    if (session.aborted) child.abort(); return child;
  }
  private estimate(index: number): number {
    const s = this.model!.sentences[index], cached = this.audioCache.get(this.audioKey(index));
    return cached?.seconds ?? this.measured.get(s)?.seconds ?? Math.max(0.6, s.tokens.length / 2.7);
  }
  private preloadNext(): void {
    const next = this.state.index + 1;
    if (!this.clip || !this.output.preload || !this.model) return;
    this.output.preload(this.model.sentences[next] ? this.audioCache.get(this.audioKey(next))?.clip : undefined);
  }
  private storeAudio(key: string, index: number, clip: SpeechClip): void {
    const seconds = clip.duration || Math.max(...clip.timings.map(t => t.end), this.estimate(index));
    // The seconds budget only bounds how far ahead audio is prepared; it never rejects the sentence being read.
    if (clip.audio.size > this.options.bytes) throw new Error("当前句音频超出预加载内存预算，请在设置中提高预算。");
    if (key === this.audioKey(index)) this.measured.set(this.model!.sentences[index], { seconds, bytes: clip.audio.size });
    this.audioCache.set(key, { clip, index, seconds });
    // A late speculative completion must be evictable too. Prefer the playhead
    // and its nearest successor even when the estimates were much too short.
    const current = this.state.index;
    const rank = ([id, entry]: [string, CachedAudio]) => entry.index < current ? this.model!.sentences.length + current - entry.index :
      entry.index === current && id === key ? -1 : entry.index - current;
    let { bytes, seconds: remainingSeconds } = this.options, ahead = 0;
    for (const [id, entry] of [...this.audioCache].sort((a, b) => rank(a) - rank(b))) {
      const future = entry.index > current;
      if (entry.clip.audio.size > bytes || future && ahead > 0 && entry.seconds > remainingSeconds) {
        this.audioCache.delete(id); continue;
      }
      bytes -= entry.clip.audio.size;
      if (future) { remainingSeconds -= entry.seconds; ahead++; }
    }
    this.preloadNext();
  }
  private audio(index: number, override?: SpeechOverride, stream?: SpeechStream): Promise<SpeechClip> {
    const key = this.audioKey(index, override), cached = this.audioCache.get(key);
    if (cached) return Promise.resolve(cached.clip);
    const previous = this.audioJobs.get(key);
    if (previous) { if (index === this.state.index) this.audioPool.prioritize(previous.controller.signal); return previous.promise; }
    if (this.failures.has(key)) return Promise.reject(this.failures.get(key));
    const controller = this.jobController(), started = Date.now();
    const pending = !stream && !override && this.providers.prefetchStreaming && this.output.openStream
      && index !== this.state.index ? new PendingSpeech() : undefined;
    const job: AudioJob = { index, controller, pending, promise: undefined! };
    const feed = stream || pending;
    const speech = override?.speech || this.providers.speech, sentence = this.model!.sentences[index];
    job.promise = this.audioPool.run(() => feed ? speech(sentence, controller.signal, feed) : speech(sentence, controller.signal), controller.signal, index === this.state.index)
      .then(clip => { cancelled(controller.signal); this.latency = this.latency * 0.7 + (Date.now() - started) * 0.3; this.storeAudio(key, index, clip); return clip; })
      .catch(error => { if (!controller.signal.aborted) this.failures.set(key, error); throw error; })
      .finally(() => { if (this.audioJobs.get(key) === job) this.audioJobs.delete(key); controller.abort(); });
    this.audioJobs.set(key, job); return job.promise;
  }
  private async analysis(index: number): Promise<SentenceInsight | undefined> {
    if (!this.state.translationEnabled) return;
    const epoch = this.translationEpoch;
    // Only the new playhead may schedule work after a translation toggle.
    try {
      const result = await this.insight(index);
      if (epoch === this.translationEpoch) return result;
    } catch (error) { if (epoch === this.translationEpoch) throw error; }
  }
  private insight(index: number): Promise<SentenceInsight> {
    const sentence = this.model!.sentences[index], key = this.insightKey(sentence), cached = this.insightCache.get(key);
    if (cached) return Promise.resolve(cached);
    if (this.insightFailures.has(key)) return Promise.reject(this.insightFailures.get(key));
    const previous = this.insightJobs.get(index);
    if (index === this.state.index && this.insightPool.full && (!previous || !this.insightPool.isActive(previous.controller.signal))) {
      const speculative = [...this.insightJobs.values()].filter(job => job.index !== index && this.insightPool.isActive(job.controller.signal))
        .sort((a, b) => Math.abs(b.index - index) - Math.abs(a.index - index))[0];
      if (speculative) {
        speculative.controller.abort();
        this.insightJobs.delete(speculative.index);
      }
    }
    if (previous) { if (index === this.state.index) this.insightPool.prioritize(previous.controller.signal); return previous.ready || previous.promise; }
    const controller = this.jobController();
    const epoch = this.translationEpoch;
    let ready!: (value: SentenceInsight) => void, failed!: (error: unknown) => void;
    const job: Job<SentenceInsight> = { index, controller, promise: undefined!, ready: new Promise((resolve, reject) => { ready = resolve; failed = reject; }) };
    const publish = (value: SentenceInsight) => {
      if (controller.signal.aborted || epoch !== this.translationEpoch) return;
      // A live snapshot unlocks playback, but only a completed request belongs in the reusable cache.
      job.latest = value; ready(value);
      if (this.state.translationEnabled && this.state.sentence?.id === sentence.id && !["idle", "complete", "error"].includes(this.state.status)) this.update({ insight: value, insightError: undefined });
    };
    job.promise = this.insightPool.run(() => this.providers.insight(sentence, controller.signal, undefined, publish), controller.signal, index === this.state.index)
      .then(value => { cancelled(controller.signal); this.insightStreak = 0; this.insightCache.set(key, value); publish(value); return value; })
      .catch(error => { if (!controller.signal.aborted && !job.latest) { this.insightFailures.set(key, error); this.insightStreak++; } failed(error); throw error; })
      .finally(() => { if (this.insightJobs.get(index) === job) this.insightJobs.delete(index); controller.abort(); });
    // Consumers wait only for a complete sentence translation; the same job keeps enriching word meanings.
    void job.promise.catch(() => {});
    this.insightJobs.set(index, job); return job.ready!;
  }
  private candidates(): number[] {
    if (!this.model || !this.state.sentence) return [];
    const index = this.state.index, all = this.model.sentences;
    const horizon = Math.min(this.options.seconds, Math.max(12, this.latency / 1000 * 2 + 3) * this.rate);
    const result = [index]; let seconds = Math.max(0, this.estimate(index) - this.output.currentTime);
    // Keep the immediate successor ready even for a long current sentence; cross paragraph boundaries naturally.
    for (let i = index + 1; i < all.length && result.length < 6; i++) {
      const duration = this.estimate(i);
      if (i > index + 1 && seconds + duration > horizon) break;
      result.push(i); seconds += duration;
    }
    return result;
  }
  private schedule(): void {
    if (!this.model || !this.state.sentence || this.controller.signal.aborted || ["idle", "complete", "error"].includes(this.state.status)) return;
    const wanted = this.candidates(), keep = new Set(wanted);
    for (const [key, job] of this.audioJobs) if (!keep.has(job.index)) { job.controller.abort(); this.audioJobs.delete(key); }
    const translationKeep = new Set(wanted.slice(0, 4));
    for (const [index, job] of this.insightJobs) if (!translationKeep.has(index)) {
      job.controller.abort(); this.insightJobs.delete(index);
    }
    // Keep a small rewind window under the existing byte cap. Already played
    // clips are evicted first by storeAudio, so they never block a successor.
    for (const [key, cached] of this.audioCache) if (cached.index < this.state.index - 32) this.audioCache.delete(key);
    // After a backward jump, distant cached clips are expendable too.
    let reservedBytes = [...this.audioCache.values()].reduce((n, v) => n + (keep.has(v.index) ? v.clip.audio.size : 0), 0);
    for (const index of wanted) {
      if (index === this.state.index) continue;
      const key = this.audioKey(index);
      if (this.audioCache.has(key) || this.audioJobs.has(key)) continue;
      const estimate = this.measured.get(this.model.sentences[index])?.bytes ?? this.estimate(index) * 48000;
      if (reservedBytes + estimate > this.options.bytes) break;
      reservedBytes += estimate; void this.audio(index).catch(() => {});
    }
    if (this.state.translationEnabled && this.insightStreak < INSIGHT_FAILURE_LIMIT) {
      // A small rolling translation horizon avoids generating a whole paragraph after an immediate stop/jump.
      for (const i of translationKeep) {
        if (i === this.state.index || this.insightJobs.has(i)) continue;
        const key = this.insightKey(this.model.sentences[i]);
        if (!this.insightFailures.has(key) && !this.insightCache.get(key)) void this.analysis(i).catch(() => {});
      }
    }
  }
}
