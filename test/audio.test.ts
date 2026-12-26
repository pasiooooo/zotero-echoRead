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
