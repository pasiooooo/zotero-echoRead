// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import { Mp3Stream, PendingSpeech, mp3Frame, type SpeechStream, type StreamEvents } from "../src/mp3-stream";
import { buildDocument } from "../src/document";
import { Engine, type AudioOutput } from "../src/engine";
import { parseFishStream, synthesize } from "../src/fish";
import type { SentenceInsight, SentenceRef, SpeechClip } from "../src/types";

const model = buildDocument({ content: [{ content: [{ text: "Granite deforms." }] }] }, "live");
const sentence = model.sentences[0];
const fixture = { key: "fixture", model: "mock", referenceId: "" };
const frame = () => {
  const data = new Uint8Array(192); data.set([0xff, 0xf3, 0x84, 0xc4]); return data;
};
function codecs(initialBufferSeconds?: number) {
  const closed = vi.fn(), decoded: number[] = [];
  class Decoder {
    state = "configured";
    decodeQueueSize = 0;
    constructor(private callbacks: AudioDecoderInit) {}
    configure() {}
    decode(chunk: EncodedAudioChunk) {
      decoded.push(chunk.timestamp);
      this.callbacks.output({ numberOfFrames: 576, sampleRate: 24000, numberOfChannels: 1,
        copyTo: vi.fn(), close: closed } as unknown as AudioData);
    }
    async flush() {}
    close() { this.state = "closed"; }
  }
  class Encoded { constructor(init: EncodedAudioChunkInit) { Object.assign(this, init); } }
  const nodes: any[] = [];
  const context = { currentTime: 1, state: "running", destination: {},
    createBuffer: (_channels: number, length: number, rate: number) => ({ duration: length / rate, getChannelData: () => new Float32Array(length) }),
    createBufferSource: () => {
      const node = { start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn() };
      nodes.push(node); return node;
    }
  };
  const play = vi.fn(), end = vi.fn(), fallback = vi.fn();
  let ready = false;
  const live = new Mp3Stream({ AudioDecoder: Decoder, EncodedAudioChunk: Encoded } as unknown as typeof globalThis,
    context as unknown as AudioContext, { initialBufferSeconds, canPlay: () => ready, playing: play }, end, fallback);
  return { live, nodes, context, closed, decoded, play, end, fallback, allow: () => { ready = true; live.pump(); } };
}

describe("bounded foreground MP3 playback", () => {
  it("handles Layer III frame lengths, padding and channel modes, rejecting reserved headers", () => {
    expect(mp3Frame(frame(), 0)).toEqual({ length: 192, channels: 1, sampleRate: 24000, samples: 576 });
    expect(mp3Frame(Uint8Array.of(255, 251, 82, 0), 0)).toEqual({ length: 209, channels: 2, sampleRate: 44100, samples: 1152 });
    expect(mp3Frame(Uint8Array.of(255, 227, 132, 0), 0)).toEqual({ length: 384, channels: 2, sampleRate: 12000, samples: 576 });
    for (const data of [[73,68,51,0],[255,235,132,0],[255,251,252,0],[255,251,12,0],[255,249,132,0]]) {
      expect(mp3Frame(Uint8Array.from(data), 0)).toBeUndefined();
    }
  });
  it("joins split packets, waits for permission, freezes time during gaps and drains a short tail", async () => {
    const f = codecs();
    for (let n = 0; n < 10; n++) for (const byte of frame()) f.live.push(Uint8Array.of(byte));
    const timing = { tokenIds: ["a"], start: 0, end: .2 };
    f.live.alignment(() => [timing]);
    expect(f.decoded).toEqual(Array.from({ length: 10 }, (_, i) => 24000 * i));
    expect(f.play).not.toHaveBeenCalled(); expect(f.nodes).toHaveLength(0);
    f.allow(); expect(f.play).toHaveBeenCalledWith([timing]); expect(f.nodes).toHaveLength(1);
    expect(f.nodes[0].start).toHaveBeenCalledWith(1);
    f.context.currentTime = 1.8; expect(f.live.currentTime).toBeCloseTo(.24);
    f.nodes[0].onended(); expect(f.end).not.toHaveBeenCalled();
    f.live.push(frame()); await f.live.finish();
    expect(f.nodes).toHaveLength(2); expect(f.nodes[1].start).toHaveBeenCalledWith(1.8);
    expect(f.closed).toHaveBeenCalledTimes(11);
    f.nodes[1].onended(); expect(f.end).toHaveBeenCalledOnce();
    expect(f.fallback).not.toHaveBeenCalled();
  });
  it.each([3, 4])("skips a fragmented ID3v2.%i header and body before decoding, even with a false sync word", version => {
    const tag = new Uint8Array(10 + 257 + (version === 4 ? 10 : 0));
    tag.set([73, 68, 51, version, 0, version === 4 ? 16 : 0, 0, 0, 2, 1]);
    tag.set(frame(), 12);
    for (const width of [1, 3, 10, 48, 1024, 4096]) {
      const bytes = Uint8Array.from([...tag, ...Array.from({ length: 10 }, () => [...frame()]).flat()]);
      const f = codecs(); f.allow();
      for (let start = 0; start < bytes.length; start += width) f.live.push(bytes.subarray(start, start + width));
      expect(f.live.started).toBe(true);
      expect(f.decoded).toHaveLength(10); expect(f.decoded[0]).toBe(0);
      f.live.discard();
    }
  });
  it("rejects unsupported ID3 headers or oversized tags without searching for a sync word", () => {
    for (const rest of [[5,0,0,0,0,0,0], [3,0,16,0,0,0,0], [4,0,0,0,0,0,128], [4,0,0,0,4,0,1]]) {
      const f = codecs(); f.allow();
      f.live.push(Uint8Array.of(73,68,51,...rest,...frame()));
      expect(f.live.discarded).toBe(true); expect(f.decoded).toHaveLength(0);
    }
  });
  it("publishes late alignment without another audio packet and cancels pending events on stop", async () => {
    vi.useFakeTimers();
    try {
      const f = codecs(); f.allow();
      for (let i = 0; i < 10; i++) f.live.push(frame());
      const timing = { tokenIds: ["word"], start: 0, end: .2 };
      f.live.alignment(() => [timing]);
      await vi.advanceTimersByTimeAsync(35);
      expect(f.play).toHaveBeenLastCalledWith([timing]);
      f.live.alignment(() => []); f.live.discard();
      await vi.advanceTimersByTimeAsync(35);
      expect(f.play).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
  it("never starts after cancellation, including a late permission or alignment event", () => {
    const f = codecs();
    for (let i = 0; i < 10; i++) f.live.push(frame());
    f.live.discard(); f.allow(); f.live.push(frame());
    expect(f.play).not.toHaveBeenCalled(); expect(f.closed).toHaveBeenCalledTimes(10);
    expect(f.nodes).toHaveLength(0); expect(f.fallback).not.toHaveBeenCalled();
  });
  it("recovers an interrupted stream at the played offset without letting old nodes signal completion", () => {
    const f = codecs(); f.allow();
    for (let i = 0; i < 10; i++) f.live.push(frame());
    f.context.currentTime += .07;
    f.live.push(Uint8Array.of(0,0,0,0)); f.live.discard();
    expect(f.nodes[0].stop).toHaveBeenCalledOnce(); expect(f.nodes[0].onended).toBeNull();
    expect(f.live.currentTime).toBeCloseTo(.07); expect(f.fallback).toHaveBeenCalledOnce(); expect(f.end).not.toHaveBeenCalled();
  });
  it("drops the optional preview for unsupported input or excess buffered data", () => {
    const f = codecs(); f.live.push(new Uint8Array(12));
    expect(f.live.discarded).toBe(true); expect(f.fallback).not.toHaveBeenCalled();
    const other = codecs();
    for (let i = 0; i < 180; i++) other.live.push(frame());
    expect(other.live.discarded).toBe(true); expect(other.closed.mock.calls.length).toBeLessThan(130);
  });
});

describe("Fish streaming and complete clip validation", () => {
  it("streams the original bytes, supports fragmented Unicode and finishes on DONE without waiting for socket close", async () => {
    const push = vi.fn(), alignment = vi.fn(), cancel = vi.fn();
    const stream = { push, alignment, started: false, discard: vi.fn(), pump: vi.fn() };
    const text = 'data: {"audio_base64":"AQI="}\r\ndata: {"audio_base64":"Aw==",\r\ndata: "note":"岩石","alignment":{"segments":[{"text":"Granite","start":0,"end":0.3}]}}\r\n\r\ndata: [DONE]\r\n\r\n';
    const response = new Response(new ReadableStream({
      start(c) { for (const byte of new TextEncoder().encode(text)) c.enqueue(Uint8Array.of(byte)); }, cancel
    }));
    const result = await synthesize(sentence, fixture, new AbortController().signal, async (_url, init) => {
      expect(JSON.parse(String(init.body))).toMatchObject({ latency: "low", chunk_length: 100, format: "mp3" });
      return response;
    }, { stream });
    expect(push).toHaveBeenCalledTimes(2); expect(alignment).toHaveBeenCalledOnce(); expect(cancel).toHaveBeenCalledOnce();
    expect(alignment.mock.calls[0][0]()).toEqual(result.timings);
    expect(new Uint8Array(await result.audio.arrayBuffer())).toEqual(Uint8Array.of(1,2,3));
    expect(parseFishStream(text).audio).toEqual(Uint8Array.of(1,2,3));
  });
  it("does not retry or duplicate a prefix already played if a late error occurs", async () => {
    const stream: SpeechStream = { push: vi.fn(), alignment: vi.fn(), started: true, discard: vi.fn(), pump: vi.fn() };
    const fetcher = vi.fn(async () => new Response('data: {"audio_base64":"AQI="}\n\nevent: error\n\n'));
    await expect(synthesize(sentence, fixture, new AbortController().signal, fetcher, { stream })).rejects.toThrow(/failed/);
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("discards a rejected prefix before a retry when nothing has played", async () => {
    const stream = { push: vi.fn(), alignment: vi.fn(), started: false, discard: vi.fn(), pump: vi.fn() };
    const fetcher = vi.fn(async () => new Response(fetcher.mock.calls.length === 1 ?
      'data: {"audio_base64":"AQI="}\n\nevent: error\n\n' : 'data: {"audio_base64":"Aw=="}\n'));
    const clip = await synthesize(sentence, fixture, new AbortController().signal, fetcher, { stream });
    expect(fetcher).toHaveBeenCalledTimes(2); expect(stream.discard).toHaveBeenCalledOnce();
    expect(new Uint8Array(await clip.audio.arrayBuffer())).toEqual(Uint8Array.of(3));
  });
  it("rejects broken frames and invalid base64, including a truncated tail", () => {
    for (const value of ['data: {"audio_base64":"!*"}', 'data: {"audio_base64":"AQI="}\n\ndata: {"error"', "event: error"]) {
      expect(() => parseFishStream(value)).toThrow();
    }
  });
});

it("only permits a foreground preview after the active sentence translation is ready", async () => {
  let events!: StreamEvents, deliver!: (v: SentenceInsight) => void, finish!: (v: SpeechClip) => void;
  let previews = 0;
  const feed = { started: false, push: vi.fn(), alignment: vi.fn(), discard: vi.fn(), pump: () => {
    if (events.canPlay()) { feed.started = true; events.playing([{ tokenIds: [sentence.tokens[0].id], start: 0, end: .4 }]); }
  } };
  const output: AudioOutput = { openStream: e => { events = e; return feed; }, currentTime: .1, ended() {}, error() {},
    load: vi.fn(), play: async () => {}, pause() {}, stop() {}, setRate() {} };
  const m = { sentences: [sentence, { ...sentence, id: "other" }] };
  const player = new Engine(output, { streaming: true,
    speech: async (_s, _signal, stream) => {
      if (stream) { previews++; return new Promise<SpeechClip>(r => { finish = r; }); }
      return { audio: new Blob(), timings: [] };
    },
    insight: async s => s === sentence ? new Promise(r => { deliver = r; }) : { translation: "预取", glosses: [], contextTruncated: false }
  });
  const pending = player.start(m, 0);
  await vi.waitFor(() => expect(deliver).toBeDefined());
  feed.pump(); expect(feed.started).toBe(false); expect(player.state.status).toBe("buffering");
  deliver({ translation: "岩石", glosses: [], contextTruncated: false });
  await vi.waitFor(() => expect(player.state.status).toBe("playing"));
  player.tick(); expect(player.state.tokenIds).toEqual([sentence.tokens[0].id]); expect(player.state.insight?.translation).toBe("岩石");
  expect(previews).toBe(1); expect(output.load).not.toHaveBeenCalled();
  finish({ audio: new Blob(["mp3"]), timings: [] }); await pending;
  expect(output.load).toHaveBeenCalledOnce(); player.stop();
  expect(events.canPlay()).toBe(false);
});

describe("handoff between consecutive Fish sentences", () => {
  it("keeps packets silent until activation, uses the latest timing and streams in order", () => {
    const queued = new PendingSpeech(), target = codecs(.55);
    const time = [{ tokenIds: ["only"], start: 0, end: .4 }];
    queued.alignment(() => []); queued.alignment(() => time);
    for (let i = 0; i < 19; i++) queued.push(frame());
    target.allow(); expect(target.decoded).toHaveLength(0);
    queued.attach(target.live);
    expect(target.decoded).toHaveLength(19); expect(queued.started).toBe(false);
    expect(target.nodes).toHaveLength(0);
    for (let i = 0; i < 4; i++) queued.push(frame());
    expect(target.play).toHaveBeenCalledWith(time);
    expect(queued.started).toBe(true);
    expect(target.decoded).toEqual(Array.from({ length: 23 }, (_, i) => i * 24000));
    queued.discard(); queued.push(frame());
    expect(target.decoded).toHaveLength(23);
    expect(target.nodes[0].stop).toHaveBeenCalledOnce();
  });

  it.each(["bytes", "packets", "rejected"])("uses the complete file when an intact prefix is unavailable (%s)", reason => {
    const queued = new PendingSpeech(), target = codecs();
    if (reason === "bytes") queued.push(new Uint8Array(65537));
    else if (reason === "packets") for (let i = 0; i < 257; i++) queued.push(Uint8Array.of(i));
    else queued.discard();
    expect(queued.joinable).toBe(false);
    queued.attach(target.live); queued.push(frame()); target.allow();
    expect(target.decoded).toHaveLength(0); expect(target.nodes).toHaveLength(0);
  });

  it.each(["finish", "fail", "stop"])("plays the next prefix before the final packet without duplicate requests (%s)", async action => {
    const next = { ...sentence, id: "next" }, model = { sentences: [sentence, next] };
    const clip = { audio: new Blob(["speech"]), timings: [] };
    const sources: ReturnType<typeof codecs>[] = [];
    let finish!: (clip: SpeechClip) => void, reject!: (e: Error) => void, events!: StreamEvents;
    const output: AudioOutput = { currentTime: .1, ended() {}, error() {}, load: vi.fn(), play: async () => {},
      pause: () => sources.at(-1)?.live.discard(), stop: () => sources.at(-1)?.live.discard(), setRate() {},
      openStream: e => {
        const target = codecs(e.initialBufferSeconds); events = e;
        target.play.mockImplementation(e.playing);
        sources.push(target);
        const live = target.live, original = live.pump.bind(live);
        live.pump = () => { if (e.canPlay() && !live.started) { live.pump = original; target.allow(); } else original(); };
        return live;
      } };
    const speech = vi.fn(async (s: SentenceRef, _signal: AbortSignal, stream?: SpeechStream) => {
      if (s === sentence) return clip;
      stream!.alignment(() => [{ tokenIds: [s.tokens[0].id], start: 0, end: .4 }]);
      for (let i = 0; i < 25; i++) stream!.push(frame());
      return new Promise<SpeechClip>((resolve, fail) => { finish = resolve; reject = fail; });
    });
    const engine = new Engine(output, { speech, streaming: true, prefetchStreaming: true,
      insight: async s => ({ translation: s.id, glosses: [], contextTruncated: false }) });
    await engine.start(model, 0);
    expect(sources).toHaveLength(1); expect(sources[0].decoded).toHaveLength(0);
    expect(speech).toHaveBeenCalledTimes(2); expect(engine.state.sentence).toBe(sentence);
    output.ended();
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(engine.state.status).toBe("playing"); expect(engine.state.sentence).toBe(next);
    expect(engine.state.insight?.translation).toBe("next");
    expect(sources).toHaveLength(2); expect(sources[1].decoded).toHaveLength(25);
    engine.tick(); expect(engine.state.tokenIds).toEqual([next.tokens[0].id]);
    expect(output.load).toHaveBeenCalledOnce();
    if (action === "stop") engine.stop();
    if (action === "fail") reject(new Error("late packet failure")); else finish(clip);
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(speech).toHaveBeenCalledTimes(2);
    expect(engine.state.status).toBe(action === "fail" ? "error" : action === "stop" ? "idle" : "playing");
    if (action === "finish") expect(output.load).toHaveBeenCalledTimes(2);
    engine.stop(); expect(events.canPlay()).toBe(false);
  });
});
