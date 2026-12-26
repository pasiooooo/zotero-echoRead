// SPDX-License-Identifier: AGPL-3.0-only
import { Mp3Stream, type StreamEvents } from "./mp3-stream";
import type { AudioOutput } from "./engine";
import type { SpeechClip } from "./types";

const WARMUP_MS = 150;
// System voices have no network lead time. Open the output before the
// first consonant and keep silence running briefly across the OS handoff.
const LOCAL_WARMUP_MS = 250;
const IDLE_SUSPEND_MS = 4000;

function hasSignal(buffer: AudioBuffer): boolean {
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    if (buffer.getChannelData(c).some(value => Math.abs(value) > 0.0001)) return true;
  }
  return false;
}

export class HtmlAudioOutput implements AudioOutput {
  ended = () => {};
  error = (_message: string) => {};
  private audio: HTMLAudioElement;
  private url?: string;
  private next?: { clip: SpeechClip; url: string; audio: HTMLAudioElement };
  private context?: AudioContext;
  private word?: AudioBufferSourceNode;
  private live?: Mp3Stream;
  private complete?: SpeechClip;
  private generation = 0;
  private warmUntil = 0;
  private warming?: Promise<void>;
  private suspendTimer?: ReturnType<typeof setTimeout>;
  constructor(private doc: Document) {
    this.audio = this.createAudio();
  }
  private createAudio(): HTMLAudioElement {
    const audio = this.doc.createElement("audio");
    audio.addEventListener("ended", () => {
      if (audio !== this.audio || !this.url) return;
      this.markWarm();
      this.ended();
    });
    audio.addEventListener("error", () => {
      if (audio === this.next?.audio) this.preload();
      else if (audio === this.audio && this.url) this.error("Audio decoding failed. Retry this sentence.");
    });
    audio.preservesPitch = true;
    return audio;
  }
  /** Prepare only the next complete, cached file. Loading never plays audio. */
  preload(clip?: SpeechClip): void {
    if (clip === this.next?.clip) return;
    if (this.next) {
      const old = this.next; this.next = undefined;
      old.audio.removeAttribute("src"); old.audio.load(); URL.revokeObjectURL(old.url);
    }
    if (!clip || !clip.audio.size) return;
    try {
      const audio = this.createAudio();
      const url = URL.createObjectURL(clip.audio);
      this.next = { clip, url, audio };
      audio.preload = "auto"; audio.src = url; audio.load();
    } catch { this.preload(); } // The normal load path remains available.
  }
  get currentTime(): number { return this.live?.started ? this.live.currentTime : this.audio.currentTime; }
  set currentTime(value: number) { this.audio.currentTime = value; }
  openStream(events: StreamEvents): Mp3Stream | undefined {
    const win = this.doc.defaultView;
    if (!win?.AudioDecoder || !win.EncodedAudioChunk || this.audio.playbackRate !== 1) return;
    this.prepare();
    if (!this.context) return;
    this.live?.discard();
    let refreshed = false;
    const stream: Mp3Stream = new Mp3Stream(win, this.context, {
      initialBufferSeconds: events.initialBufferSeconds,
      canPlay: () => {
        if (this.live !== stream || this.audio.playbackRate !== 1 || !events.canPlay()) return false;
        // A slow provider can outlast the device's idle timeout.
        if (!refreshed && !this.warming && this.warmUntil && Date.now() >= this.warmUntil && this.context?.state === "running") {
          refreshed = true;
          void this.prepare()?.then(() => stream.pump());
        }
        return !this.warming;
      },
      playing: timings => events.playing(timings)
    }, () => {
      if (this.live !== stream) return;
      this.markWarm(); this.ended();
    }, () => { if (this.live === stream) this.switchToFile(true); });
    this.live = stream;
    void this.warming?.then(() => stream.pump());
    return stream;
  }
  load(clip: SpeechClip): void {
    if (this.live?.started && !this.live.discarded && this.audio.playbackRate === 1) {
      this.complete = clip;
      void this.live.finish();
      return;
    }
    this.loadFile(clip);
  }
  private loadFile(clip: SpeechClip): void {
    const offset = this.live?.started ? this.live.currentTime : 0;
    this.live?.discard(); this.live = undefined; this.complete = undefined;
    this.generation++; this.stopWord();
    this.audio.pause();
    if (this.url) URL.revokeObjectURL(this.url);
    if (this.next?.clip === clip && !this.next.audio.error) {
      this.audio = this.next.audio; this.url = this.next.url; this.next = undefined;
    } else {
      this.url = URL.createObjectURL(clip.audio);
      this.audio.src = this.url;
    }
    if (offset > 0) this.audio.currentTime = offset;
  }
  // Seeking and pitch-preserving changes of speed belong to the native
  // element. Continue at the decoded position, never replay the prefix.
  private switchToFile(play: boolean): void {
    if (!this.complete) return;
    this.loadFile(this.complete);
    const token = this.generation;
    if (play) void this.audio.play().catch(() => {
      if (token === this.generation) this.error("Audio could not be resumed. Retry this sentence.");
    });
  }
  // Start the silent device warm-up alongside synthesis. Playback always
  // checks its own generation after waiting, even when it shares a warm-up.
  async prepareLocalSpeech(): Promise<void> {
    this.prepare(LOCAL_WARMUP_MS);
    await this.warming;
    if (this.context?.state === "running") this.markWarm();
  }
  prepare(delay = WARMUP_MS): Promise<void> | undefined {
    if (this.warming || (this.context?.state === "running" && Date.now() < this.warmUntil)) return this.warming;
    this.warming = this.ensureWarm(delay).finally(() => { this.warming = undefined; });
    return this.warming;
  }
  // Short local clips should render on the same device stream that received
  // the warm-up. A separate media element can finish a word before its own
  // output device wakes up. Retain that path for formats Web Audio rejects.
  async playRecording(audio: Blob, current: () => boolean): Promise<void> {
    const token = ++this.generation;
    const active = () => token === this.generation && current();
    const context = this.context;
    if (context?.state === "running" && context.decodeAudioData) {
      let buffer: AudioBuffer | undefined;
      try { buffer = await context.decodeAudioData(await audio.arrayBuffer()); }
      catch { /* The HTML decoder may still support this codec. */ }
      if (!active()) return;
      if (buffer && context.state === "running") {
        // An empty but decodable clip must not suppress the next recording.
        if (!buffer.duration || buffer.duration > 12 || !hasSignal(buffer)) throw new Error("Empty or invalid recording");
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        this.word = source;
        source.onended = () => {
          if (this.word !== source || token !== this.generation) return;
          this.word = undefined;
          source.disconnect(); this.markWarm(); this.ended();
        };
        source.start(context.currentTime + 0.015);
        return;
      }
    }
    if (!active()) return;
    this.loadFile({ audio, timings: [], granularity: "none" });
    this.setRate(1);
    await this.play();
  }
  private stopWord(): void {
    const source = this.word;
    if (!source) return;
    this.word = undefined; source.onended = null;
    try { source.stop(); } catch { /* The document may have closed. */ }
    source.disconnect();
  }
  async play(): Promise<void> {
    if (this.live?.started && !this.live.discarded) return;
    const token = ++this.generation;
    this.prepare();
    await this.warming;
    if (token !== this.generation || !this.url) return;
    await this.audio.play();
    if (token === this.generation) this.markWarm();
  }
  pause(): void {
    this.generation++; this.stopWord();
    this.live?.discard(); this.switchToFile(false);
    this.audio.pause();
    this.markWarm();
  }
  stop(keep?: SpeechClip): void {
    if (this.next?.clip !== keep) this.preload();
    this.generation++; this.stopWord();
    this.live?.discard(); this.live = undefined; this.complete = undefined;
    this.audio.pause();
    this.audio.removeAttribute("src"); this.audio.load();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
    this.scheduleSuspend();
  }
  setRate(rate: number): void {
    if (rate !== 1 && this.live?.started) this.switchToFile(true);
    this.audio.playbackRate = rate;
  }
  private markWarm(): void {
    this.warmUntil = Date.now() + IDLE_SUSPEND_MS;
    this.scheduleSuspend();
  }
  private scheduleSuspend(): void {
    if (this.suspendTimer) clearTimeout(this.suspendTimer);
    if (!this.context) return;
    this.suspendTimer = setTimeout(() => {
      this.suspendTimer = undefined;
      if (!this.word && (!this.live || this.live.discarded) && this.audio.paused && this.context && this.context.state === "running") {
        void this.context.suspend().catch(() => {});
      }
    }, IDLE_SUSPEND_MS);
  }
  private async ensureWarm(delay: number): Promise<void> {
    if (this.suspendTimer) { clearTimeout(this.suspendTimer); this.suspendTimer = undefined; }
    const Ctor = (this.doc.defaultView as (Window & { AudioContext?: typeof AudioContext }) | null)?.AudioContext;
    if (!Ctor) return;
    try {
      this.context ??= new Ctor();
      if (this.context.state !== "running") {
        // A blocked Web Audio context must not also block HTML audio forever.
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const resumed = await Promise.race([this.context.resume().then(() => true),
            new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 500); })]);
          if (!resumed) return;
        } finally { if (timer !== undefined) clearTimeout(timer); }
      }
      const frames = Math.max(1, Math.round(this.context.sampleRate * ((delay + 300) / 1000)));
      const source = this.context.createBufferSource();
      source.buffer = this.context.createBuffer(1, frames, this.context.sampleRate);
      source.connect(this.context.destination);
      source.start();
      await new Promise<void>(resolve => setTimeout(resolve, delay));
      this.markWarm();
    } catch { /* AudioContext is best-effort; never block HTMLAudioElement playback. */ }
  }
}
