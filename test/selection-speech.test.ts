import { fc, cases } from "./properties";
import { describe, expect, it, vi } from "vitest";
import type { AudioOutput, Providers } from "../src/engine";
import { SelectionSpeech } from "../src/selection-speech";
import type { SpeechClip } from "../src/types";

const clip = (): SpeechClip => ({ audio: new Blob(["audio"]), timings: [] });
function fixture() {
  let allowed = true;
  const output: AudioOutput = { currentTime: 0, ended: () => {}, error: () => {},
    load: vi.fn(), play: vi.fn(async () => {}), pause: vi.fn(), stop: vi.fn(), setRate: vi.fn() };
  const createOutput = vi.fn(() => output);
  const providers: Providers = { audioScope: "voice-en-v1", speech: vi.fn(async () => clip()), insight: vi.fn() };
  const service = new SelectionSpeech(createOutput, () => allowed), update = vi.fn();
  return { service, output, createOutput, providers, update, block: () => { allowed = false; } };
}
describe("standalone selection pronunciation", () => {
  it("sends only the selected text without waiting for translation or creating playback prefetch", async () => {
    const f = fixture();
    await f.service.pronounce("a selected phrase", f.providers, f.update);
    expect(f.providers.speech).toHaveBeenCalledOnce();
    const sentence = vi.mocked(f.providers.speech).mock.calls[0][0];
    expect(sentence).toMatchObject({ text: "a selected phrase", paragraphText: "a selected phrase", tokens: [], contextComplete: false });
    expect(sentence.units.length).toBe(sentence.text.length);
    expect(Array.from({ length: sentence.units.length }, (_, index) => sentence.units.at(index))).toEqual(Array(sentence.text.length).fill(null));
    expect(f.providers.insight).not.toHaveBeenCalled();
    expect(f.output.play).toHaveBeenCalledOnce(); expect(f.output.setRate).toHaveBeenCalledWith(1);
    expect(f.update.mock.calls.map(call => call[0])).toEqual(["loading", "playing"]);
    f.output.ended(); expect(f.update).toHaveBeenLastCalledWith("ready");
  });
  it("rejects playback while listening or paused, including a state change before audio returns", async () => {
    const f = fixture(); let resolve!: (clip: SpeechClip) => void;
    f.providers.speech = vi.fn(() => new Promise<SpeechClip>(done => { resolve = done; }));
    const pending = f.service.pronounce("word", f.providers, f.update);
    f.block(); resolve(clip()); await pending;
    expect(f.createOutput).not.toHaveBeenCalled();
    await f.service.pronounce("another", f.providers, f.update);
    expect(f.providers.speech).toHaveBeenCalledOnce();
  });
  it("aborts old selections and never plays a late response after dismissal", async () => {
    const f = fixture(); let resolve!: (clip: SpeechClip) => void;
    f.providers.speech = vi.fn(() => new Promise<SpeechClip>(done => { resolve = done; }));
    const pending = f.service.pronounce("old word", f.providers, f.update);
    const signal = vi.mocked(f.providers.speech).mock.calls[0][1];
    f.service.stop(); expect(signal.aborted).toBe(true);
    resolve(clip()); await pending; expect(f.createOutput).not.toHaveBeenCalled();
  });
  it("reuses a bounded memory clip only for the same text and speech identity", async () => {
    const f = fixture();
    await f.service.pronounce("word", f.providers, f.update);
    await f.service.pronounce("word", f.providers, f.update);
    expect(f.providers.speech).toHaveBeenCalledOnce();
    await f.service.pronounce("word", { ...f.providers, audioScope: "voice-en-v2" }, f.update);
    expect(f.providers.speech).toHaveBeenCalledTimes(2);
    f.service.clear(); await f.service.pronounce("word", f.providers, f.update);
    expect(f.providers.speech).toHaveBeenCalledTimes(3);
  });
  it("isolates speech errors and limits long selections before requesting audio", async () => {
    const f = fixture();
    await f.service.pronounce("x".repeat(4097), f.providers, f.update);
    expect(f.providers.speech).not.toHaveBeenCalled(); expect(f.update).toHaveBeenCalledWith("error", expect.stringContaining("4096"));
    f.providers.speech = vi.fn(async () => { throw new Error("speech unavailable"); });
    await f.service.pronounce("word", f.providers, f.update);
    expect(f.update).toHaveBeenLastCalledWith("error", "speech unavailable"); expect(f.providers.insight).not.toHaveBeenCalled();
  });
});

it("1.2.0/1 — only the latest eligible pronunciation can reach the audio output", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 9 }), fc.constantFrom("stop", "clear", "block", "play"), fc.boolean(),
    async (count, action, reverse) => {
      const f = fixture(), replies: Array<() => void> = [];
      f.providers.speech = vi.fn(() => new Promise<SpeechClip>(resolve => { replies.push(() => resolve(clip())); }));
      const pending = Array.from({ length: count }, (_, i) => f.service.pronounce("word " + i, f.providers, f.update));
      if (action === "block") f.block();
      else if (action !== "play") f.service[action]();
      for (const finish of reverse ? replies.reverse() : replies) finish();
      await Promise.all(pending);
      expect(f.output.play).toHaveBeenCalledTimes(Number(action === "play"));
      expect(vi.mocked(f.providers.speech).mock.calls.slice(0, -1).every(([, signal]) => signal.aborted)).toBe(true);
      f.service.clear();
    }), cases(20));
});
