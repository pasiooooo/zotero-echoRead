import { afterEach, describe, expect, it, vi } from "vitest";
import { HtmlAudioOutput } from "../src/audio";

function makeAudioDoc(withContext = true) {
  const events: string[] = [];
  const listeners = new Map<string, () => void>();
  const audio: any = {
    src: "",
    paused: true,
    currentTime: 0,
    playbackRate: 1,
    preservesPitch: false,
    addEventListener: (name: string, fn: () => void) => listeners.set(name, fn),
    play: vi.fn(async () => { audio.paused = false; events.push("audio.play"); }),
    pause: vi.fn(() => { audio.paused = true; }),
    removeAttribute: vi.fn(() => { audio.src = ""; }),
    load: vi.fn()
  };
  let contextState: AudioContextState = "suspended";
  const suspend = vi.fn(async () => { contextState = "suspended"; });
  const resume = vi.fn(async () => { contextState = "running"; events.push("context.resume"); });
  const start = vi.fn(() => { events.push("silence.start"); });
  class FakeAudioContext {
    sampleRate = 48000;
    destination = {};
    get state() { return contextState; }
    resume = resume;
    suspend = suspend;
    createBuffer = vi.fn((channels: number, length: number, rate: number) => ({ channels, length, rate }));
    createBufferSource = vi.fn(() => ({ buffer: null, connect: vi.fn(), start }));
  }
  const doc = {
    createElement: () => audio,
    defaultView: withContext ? { AudioContext: FakeAudioContext } : {}
  } as unknown as Document;
  return { doc, audio, events, listeners, resume, suspend, start };
}

describe("HtmlAudioOutput warm-up", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });


  async function warmed() {
    vi.useFakeTimers();
    const f = makeAudioDoc(true), out = new HtmlAudioOutput(f.doc);
    const ready = out.prepareLocalSpeech();
    await vi.advanceTimersByTimeAsync(260); await ready;
    const source = { connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null as (() => void) | null };
    const buffer = { duration: 0.4, numberOfChannels: 1, getChannelData: () => new Float32Array([0, 0.5, -0.1]) };
    const decode = vi.fn(async () => buffer);
    const context = (out as unknown as { context: AudioContext }).context;
    Object.assign(context, { currentTime: 3, decodeAudioData: decode, createBufferSource: vi.fn(() => source) });
    out.ended = vi.fn();
    return { ...f, out, buffer, decode, source };
  }

  it("plays dictionary speech on the warmed stream, without suspending it mid-word", async () => {
    const { out, source, audio, suspend } = await warmed();
    await out.playRecording(new Blob(["clip"]), () => true);
    expect(audio.play).not.toHaveBeenCalled();
    expect(source.start).toHaveBeenCalledExactlyOnceWith(3.015);
    await vi.advanceTimersByTimeAsync(4100); expect(suspend).not.toHaveBeenCalled();
    const ended = source.onended!; ended(); ended();
    expect(out.ended).toHaveBeenCalledOnce(); expect(source.disconnect).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(4100); expect(suspend).toHaveBeenCalledOnce();
  });

  it("cancels before decoding resolves, and detaches the previous onended when replaced", async () => {
    const { out, source, audio } = await warmed();
    const pending = out.playRecording(new Blob(["old"]), () => true);
    out.stop(); await pending;
    expect(source.start).not.toHaveBeenCalled(); expect(audio.play).not.toHaveBeenCalled();
    await out.playRecording(new Blob(["new"]), () => true);
    const ended = source.onended!;
    out.stop(); ended();
    expect(source.stop).toHaveBeenCalledOnce(); expect(out.ended).not.toHaveBeenCalled();
  });

  it("rejects a completely silent clip without first reporting playback", async () => {
    const { out, source, audio, buffer } = await warmed();
    buffer.getChannelData = () => new Float32Array(1000);
    await expect(out.playRecording(new Blob(["empty"]), () => true)).rejects.toThrow(/invalid recording/u);
    expect(source.start).not.toHaveBeenCalled(); expect(audio.play).not.toHaveBeenCalled(); out.stop();
  });

  it("retains HTML playback when a codec is unavailable and suppresses it after cancellation", async () => {
    const { out, source, audio, decode } = await warmed();
    decode.mockRejectedValue(new Error("unsupported"));
    await out.playRecording(new Blob(["other"]), () => false);
    expect(audio.play).not.toHaveBeenCalled();
    await out.playRecording(new Blob(["other"]), () => true);
    expect(source.start).not.toHaveBeenCalled(); expect(audio.play).toHaveBeenCalledOnce(); out.stop();
  });
  it("warms up the audio device with brief silence on cold start and skips delay while warm", async () => {
    vi.useFakeTimers();
    const { doc, events, listeners, start, resume } = makeAudioDoc(true);
    const out = new HtmlAudioOutput(doc);
    out.load({ audio: new Blob(["a"]), timings: [] });
    const first = out.play();
    await vi.advanceTimersByTimeAsync(150);
    await first;
    expect(events).toEqual(["context.resume", "silence.start", "audio.play"]);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);

    listeners.get("ended")?.();
    out.load({ audio: new Blob(["b"]), timings: [] });
    await out.play();
    expect(start).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["context.resume", "silence.start", "audio.play", "audio.play"]);
  });

  it("cancels pending playback if stopped during warm-up", async () => {
    vi.useFakeTimers();
    const { doc, audio } = makeAudioDoc(true);
    const out = new HtmlAudioOutput(doc);
    out.load({ audio: new Blob(["a"]), timings: [] });
    const pending = out.play();
    out.stop();
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    expect(audio.play).not.toHaveBeenCalled();
  });

  it("plays directly when AudioContext is unavailable", async () => {
    const { doc, audio } = makeAudioDoc(false);
    const out = new HtmlAudioOutput(doc);
    out.load({ audio: new Blob(["a"]), timings: [] });
    await out.play();
    expect(audio.play).toHaveBeenCalledTimes(1);
  });
});

describe("parallel device preparation", () => {
  afterEach(() => vi.useRealTimers());
  it("warms a cold device before a system voice and skips the wait on quick repeats", async () => {
    vi.useFakeTimers();
    const { doc, start, suspend, audio } = makeAudioDoc();
    const out = new HtmlAudioOutput(doc);
    const speak = vi.fn();
    const first = out.prepareLocalSpeech().then(speak);
    await vi.advanceTimersByTimeAsync(249); expect(speak).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); await first;
    await vi.advanceTimersByTimeAsync(3000); await out.prepareLocalSpeech().then(speak);
    await vi.advanceTimersByTimeAsync(1200);
    expect(speak).toHaveBeenCalledTimes(2); expect(start).toHaveBeenCalledOnce();
    expect(suspend).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000); expect(suspend).toHaveBeenCalledOnce();
    const next = out.prepareLocalSpeech().then(speak);
    await vi.advanceTimersByTimeAsync(249); expect(speak).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1); await next;
    expect(speak).toHaveBeenCalledTimes(3); expect(start).toHaveBeenCalledTimes(2);
    expect(audio.play).not.toHaveBeenCalled();
  });
  it("overlaps one warm-up with synthesis and does not let an old play win", async () => {
    vi.useFakeTimers();
    const { doc, audio, start, resume, suspend } = makeAudioDoc();
    const out = new HtmlAudioOutput(doc);
    out.prepare(); out.prepare();
    out.load({ audio: new Blob(["first"]), timings: [] });
    const previous = out.play();
    out.stop(); out.prepare();
    await vi.advanceTimersByTimeAsync(200); await previous;
    expect(audio.play).not.toHaveBeenCalled();
    out.load({ audio: new Blob(["second"]), timings: [] });
    await out.play();
    expect(start).toHaveBeenCalledOnce(); expect(resume).toHaveBeenCalledOnce();
    expect(audio.play).toHaveBeenCalledOnce();
    out.stop(); await vi.advanceTimersByTimeAsync(4100); expect(suspend).toHaveBeenCalledOnce();
  });
  it("lets the media element play when audio context resume never settles", async () => {
    vi.useFakeTimers();
    const { doc, audio, resume } = makeAudioDoc();
    resume.mockImplementationOnce(() => new Promise(() => {}));
    const out = new HtmlAudioOutput(doc);
    out.prepare(); out.load({ audio: new Blob(["test"]), timings: [] });
    const playing = out.play();
    await vi.advanceTimersByTimeAsync(501); await playing;
    expect(audio.play).toHaveBeenCalledOnce(); out.stop();
  });
});

describe("successor media preparation", () => {
  function setup() {
    const first = makeAudioDoc(false), next = makeAudioDoc(false);
    const doc = { defaultView: {}, createElement: vi.fn().mockReturnValueOnce(first.audio).mockReturnValue(next.audio) };
    const output = new HtmlAudioOutput(doc as unknown as Document);
    const clip = { audio: new Blob(["next"]), timings: [] };
    return { first, next, doc, output, clip };
  }
  it("adopts the cached successor without a second load or stale ended events", async () => {
    const { first, next, doc, output, clip } = setup();
    output.ended = vi.fn();
    output.load({ audio: new Blob(["first"]), timings: [] }); await output.play();
    output.preload(clip); output.preload(clip);
    expect(doc.createElement).toHaveBeenCalledTimes(2);
    expect(next.audio.load).toHaveBeenCalledOnce(); expect(next.audio.play).not.toHaveBeenCalled();
    const url = next.audio.src; expect(url).toMatch(/^blob:/);
    output.stop(clip); output.load(clip); await output.play();
    expect(next.audio.src).toBe(url); expect(next.audio.load).toHaveBeenCalledOnce(); expect(next.audio.play).toHaveBeenCalledOnce();
    first.listeners.get("ended")!(); expect(output.ended).not.toHaveBeenCalled();
    next.listeners.get("ended")!(); expect(output.ended).toHaveBeenCalledOnce();
    output.stop();
  });
  it.each(["load error", "stop", "jump"])("releases unused audio without failing the current sentence on %s", reason => {
    const { next, output, clip } = setup(); output.error = vi.fn();
    output.preload(clip); const url = next.audio.src;
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    try {
      if (reason === "load error") next.listeners.get("error")!();
      else if (reason === "stop") output.stop();
      else output.stop({ ...clip });
      expect(revoke).toHaveBeenCalledWith(url); expect(next.audio.src).toBe("");
      expect(output.error).not.toHaveBeenCalled(); expect(next.audio.play).not.toHaveBeenCalled();
    } finally { revoke.mockRestore(); }
  });
});
