// SPDX-License-Identifier: AGPL-3.0-only
import type { AudioOutput } from "./engine";
import type { SpeechClip } from "./types";

const WARMUP_MS = 150;
const IDLE_SUSPEND_MS = 4000;

export class HtmlAudioOutput implements AudioOutput {
  ended = () => {};
  error = (_message: string) => {};
  private audio: HTMLAudioElement;
  private url?: string;
  private context?: AudioContext;
  private generation = 0;
  private warmUntil = 0;
  private suspendTimer?: ReturnType<typeof setTimeout>;
  constructor(private doc: Document) {
    this.audio = doc.createElement("audio");
    this.audio.addEventListener("ended", () => {
      this.markWarm();
      this.ended();
    });
    this.audio.addEventListener("error", () => { if (this.url) this.error("Audio decoding failed. Retry this sentence."); });
    this.audio.preservesPitch = true;
  }
  get currentTime(): number { return this.audio.currentTime; }
  set currentTime(value: number) { this.audio.currentTime = value; }
  load(clip: SpeechClip): void {
    this.generation++;
    this.audio.pause();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(clip.audio);
    this.audio.src = this.url;
  }
  async play(): Promise<void> {
    const token = ++this.generation;
    await this.ensureWarm(token);
    if (token !== this.generation || !this.url) return;
    await this.audio.play();
    if (token === this.generation) this.markWarm();
  }
  pause(): void {
    this.generation++;
    this.audio.pause();
    this.markWarm();
  }
  stop(): void {
    this.generation++;
    this.audio.pause();
    this.audio.removeAttribute("src"); this.audio.load();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
    this.scheduleSuspend();
  }
  setRate(rate: number): void { this.audio.playbackRate = rate; }
  private markWarm(): void {
    this.warmUntil = Date.now() + IDLE_SUSPEND_MS;
    this.scheduleSuspend();
  }
  private scheduleSuspend(): void {
    if (this.suspendTimer) clearTimeout(this.suspendTimer);
    if (!this.context) return;
    this.suspendTimer = setTimeout(() => {
      this.suspendTimer = undefined;
      if (this.audio.paused && this.context && this.context.state === "running") {
        void this.context.suspend().catch(() => {});
      }
    }, IDLE_SUSPEND_MS);
  }
  private async ensureWarm(token: number): Promise<void> {
    if (this.suspendTimer) { clearTimeout(this.suspendTimer); this.suspendTimer = undefined; }
    const Ctor = (this.doc.defaultView as (Window & { AudioContext?: typeof AudioContext }) | null)?.AudioContext;
    if (!Ctor) return;
    if (this.context?.state === "running" && Date.now() < this.warmUntil) return;
    try {
      this.context ??= new Ctor();
      if (this.context.state !== "running") await this.context.resume();
      if (token !== this.generation || !this.url) return;
      const frames = Math.max(1, Math.round(this.context.sampleRate * (WARMUP_MS / 1000)));
      const source = this.context.createBufferSource();
      source.buffer = this.context.createBuffer(1, frames, this.context.sampleRate);
      source.connect(this.context.destination);
      source.start();
      await new Promise<void>(resolve => setTimeout(resolve, WARMUP_MS));
    } catch { /* AudioContext is best-effort; never block HTMLAudioElement playback. */ }
  }
}
