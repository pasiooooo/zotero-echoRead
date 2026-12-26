// SPDX-License-Identifier: AGPL-3.0-only
import type { Timing } from "./types";

/** Optional foreground path. Only the final validated clip may be cached. */
export interface SpeechStream {
  readonly started: boolean;
  push(bytes: Uint8Array): void;
  alignment(read: () => Timing[]): void;
  pump(): void;
  discard(): void;
}
export interface StreamEvents {
  /** A continuous session needs more headroom than a single word. */
  initialBufferSeconds?: number;
  canPlay(): boolean;
  playing(timings: Timing[]): void;
}

/** An in-flight Fish request may become the playhead before the response
 * ends. Keep references to a bounded prefix of the provider's existing
 * packets, without creating a decoder, output or second network request.
 * Only the engine can attach this to the current playback generation. */
export class PendingSpeech implements SpeechStream {
  private data: Uint8Array[] = [];
  private bytes = 0;
  private latest?: () => Timing[];
  private sink?: SpeechStream;
  private closed = false;
  get joinable(): boolean { return !this.closed && !this.sink; }
  get started(): boolean { return !!this.sink?.started; }
  push(packet: Uint8Array): void {
    if (this.closed || !packet.length) return;
    if (this.sink) { this.sink.push(packet); return; }
    if (this.data.length >= 256 || this.bytes + packet.length > 64 * 1024) { this.discard(); return; }
    this.data.push(packet); this.bytes += packet.length;
  }
  alignment(read: () => Timing[]): void {
    if (this.closed) return;
    if (this.sink) this.sink.alignment(read);
    else this.latest = read;
  }
  attach(sink: SpeechStream): void {
    if (!this.joinable) return;
    this.sink = sink;
    if (this.latest) sink.alignment(this.latest);
    for (const part of this.data) sink.push(part);
    this.data = []; this.latest = undefined;
  }
  pump(): void { this.sink?.pump(); }
  discard(): void {
    if (this.closed) return;
    this.closed = true; this.data = []; this.latest = undefined;
    this.sink?.discard();
  }
}

type Codecs = Pick<typeof globalThis, "AudioDecoder" | "EncodedAudioChunk">;
const V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

/** The WebCodecs MP3 input unit is a Layer III frame, not an SSE packet.
 * Never scan forward through unknown data. Unsupported input can
 * still use the complete clip via the platform's normal media element. */
export function mp3Frame(bytes: Uint8Array, at: number) {
  const b = bytes[at + 1], c = bytes[at + 2], version = b >> 3 & 3;
  if (bytes[at] !== 255 || (b & 0xe6) !== 0xe2 || version === 1) return;
  const kbps = (version === 3 ? V1 : V2)[c >> 4];
  const sampleRate = [44100, 48000, 32000][c >> 2 & 3] / (version === 3 ? 1 : version === 2 ? 2 : 4);
  if (!kbps || !sampleRate) return;
  const samples = version === 3 ? 1152 : 576;
  const length = Math.floor(samples * 125 * kbps / sampleRate) + (c >> 1 & 1);
  return { length, samples, sampleRate, channels: bytes[at + 3] >> 6 === 3 ? 1 : 2 };
}

export class Mp3Stream implements SpeechStream {
  started = false;
  discarded = false;
  private tail: Uint8Array = new Uint8Array();
  private tagRemaining = 0;
  private tagSeen = false;
  private decoder?: AudioDecoder;
  private sampleRate = 0;
  private channels = 0;
  private submitted = 0;
  private frames: AudioData[] = [];
  private samples = 0;
  private nodes = new Set<AudioBufferSourceNode>();
  private until = 0;
  private duration = 0;
  private stoppedAt?: number;
  private finished = false;
  private pendingTiming?: () => Timing[];
  private timingTimer?: ReturnType<typeof setTimeout>;

  constructor(private codec: Codecs, private context: AudioContext, private events: StreamEvents,
    private ended: () => void, private fallback: () => void) {}

  get currentTime(): number {
    // A network stall must not advance the highlight through missing speech.
    return this.stoppedAt ?? Math.max(0, this.duration - Math.max(0, this.until - this.context.currentTime));
  }
  alignment(read: () => Timing[]): void {
    if (this.discarded || this.finished) return;
    this.pendingTiming = read;
    // Timing-only events may arrive after the decoder already drained.
    if (this.started && this.timingTimer === undefined) this.timingTimer = setTimeout(() => {
      this.timingTimer = undefined;
      if (this.pendingTiming && !this.discarded) this.notify();
    }, 32);
  }
  private notify(): void {
    const read = this.pendingTiming; this.pendingTiming = undefined;
    try { this.events.playing(read?.() || []); }
    catch { /* A disappearing view must not interrupt valid speech. */ }
  }

  push(bytes: Uint8Array): void {
    if (this.discarded || this.finished || !bytes.length) return;
    try {
      if (this.tagRemaining) {
        const skip = Math.min(bytes.length, this.tagRemaining);
        bytes = bytes.subarray(skip); this.tagRemaining -= skip;
        if (!bytes.length) return;
      }
      let data = bytes;
      if (this.tail.length) {
        data = new Uint8Array(this.tail.length + bytes.length);
        data.set(this.tail); data.set(bytes, this.tail.length);
      }
      // Fish may prefix the first MP3 frame with an ID3v2.3/2.4 tag.
      // Skip its declared synchsafe size without retaining the tag body.
      // The complete clip keeps the original bytes for native playback.
      if (!this.decoder && !this.tagSeen && data[0] === 73 && data[1] === 68 && data[2] === 51) {
        if (data.length < 10) { this.tail = data.slice(); return; }
        const version = data[3], flags = data[5];
        if ((version !== 3 && version !== 4) || data[4] === 255 || flags & (version === 4 ? 15 : 31)
          || (data[6] | data[7] | data[8] | data[9]) & 128) return this.fail();
        const size = (data[6] << 21) + (data[7] << 14) + (data[8] << 7) + data[9];
        if (size > 65536) return this.fail();
        const end = 10 + size + (flags & 16 ? 10 : 0);
        this.tagSeen = true;
        this.tagRemaining = Math.max(0, end - data.length);
        data = data.subarray(end);
      }
      let offset = 0;
      while (offset + 4 <= data.length) {
        const header = mp3Frame(data, offset);
        if (!header) return this.fail();
        if (offset + header.length > data.length) break;
        const { sampleRate, channels, samples } = header;
        if (!this.decoder) {
          this.sampleRate = sampleRate; this.channels = channels;
          this.decoder = new this.codec.AudioDecoder({ output: frame => this.receive(frame), error: () => this.fail() });
          this.decoder.configure({ codec: "mp3", sampleRate, numberOfChannels: channels });
        }
        // Bound both decoder backlog and queued PCM. A fast, already complete
        // response is cheaper to play normally than to decode twice in memory.
        if (sampleRate !== this.sampleRate || channels !== this.channels || this.decoder.decodeQueueSize >= 256) return this.fail();
        this.decoder.decode(new this.codec.EncodedAudioChunk({ type: "key", timestamp: Math.round(1e6 * this.submitted / sampleRate),
          data: data.subarray(offset, offset + header.length) as Uint8Array<ArrayBuffer> }));
        offset += header.length; this.submitted += samples;
      }
      this.tail = data.slice(offset);
    } catch { this.fail(); }
  }

  private receive(frame: AudioData): void {
    if (this.discarded) { frame.close(); return; }
    if (frame.sampleRate !== this.sampleRate || frame.numberOfChannels !== this.channels) {
      frame.close(); this.fail(); return;
    }
    this.frames.push(frame); this.samples += frame.numberOfFrames;
    if (this.samples > this.sampleRate * 3 || this.until - this.context.currentTime > 15) return this.fail();
    this.pump();
  }
  pump(): void {
    if (this.discarded || !this.samples) return;
    if (!this.finished && this.samples / this.sampleRate < (this.started ? .08 : this.events.initialBufferSeconds ?? .18)) return;
    if (!this.started && (!this.events.canPlay() || this.context.state !== "running")) return;
    try {
      const buffer = this.context.createBuffer(this.channels, this.samples, this.sampleRate);
      for (let channel = 0; channel < this.channels; channel++) {
        const plane = buffer.getChannelData(channel);
        let offset = 0;
        for (const frame of this.frames) {
          frame.copyTo(plane.subarray(offset, offset + frame.numberOfFrames), { format: "f32-planar", planeIndex: channel });
          offset += frame.numberOfFrames;
        }
      }
      this.releaseFrames();
      const node = this.context.createBufferSource();
      node.buffer = buffer; node.connect(this.context.destination);
      node.onended = () => { this.nodes.delete(node); node.disconnect(); this.checkEnd(); };
      this.nodes.add(node);
      const when = Math.max(this.context.currentTime, this.until);
      node.start(when);
      this.until = when + buffer.duration; this.duration += buffer.duration;
      const notify = !this.started || this.pendingTiming;
      this.started = true;
      if (notify) this.notify();
    } catch { this.fail(); }
  }

  // The caller now owns a complete clip, with final authoritative timings.
  async finish(): Promise<void> {
    if (this.discarded || !this.started || !this.decoder || this.tail.length) return this.fail();
    this.pendingTiming = undefined;
    try {
      await this.decoder.flush();
      if (this.discarded) return;
      this.decoder.close(); this.finished = true;
      this.pump(); this.checkEnd();
    } catch { this.fail(); }
  }
  private checkEnd(): void {
    if (!this.discarded && this.finished && !this.nodes.size) { this.discard(); this.ended(); }
  }
  private releaseFrames(): void {
    for (const frame of this.frames) frame.close();
    this.frames = []; this.samples = 0;
  }
  private fail(): void {
    if (this.discarded) return;
    this.discard();
    if (this.started) this.fallback();
  }
  discard(): void {
    if (this.discarded) return;
    this.stoppedAt = this.currentTime; this.discarded = true;
    if (this.timingTimer !== undefined) clearTimeout(this.timingTimer);
    this.pendingTiming = undefined; this.tail = new Uint8Array();
    if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    this.releaseFrames();
    for (const node of this.nodes) {
      node.onended = null;
      try { node.stop(); } catch { /* not yet scheduled */ }
      node.disconnect();
    }
    this.nodes.clear();
  }
}
