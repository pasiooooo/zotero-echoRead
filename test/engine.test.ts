import { fc, cases } from "./properties";
import { describe, expect, it, vi } from "vitest";
import { buildDocument } from "../src/document";
import { Engine, type AudioOutput } from "../src/engine";
import { analyze } from "../src/translation";
import type { StreamEvents } from "../src/mp3-stream";
import { HttpError } from "../src/http";
import type { SentenceInsight, SpeechClip } from "../src/types";

const document = () => buildDocument({ content: [{ content: [{ text: "The rock deforms. The sample fractures. The model works. More data help." }] }] }, "doc");
const insight: SentenceInsight = { translation: "这是译文。", glosses: [], contextTruncated: false };
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
class Output implements AudioOutput {
  currentTime = 0;
  rate = 1;
  ended = () => {};
  error = (_message: string) => {};
  load = vi.fn();
  play = vi.fn(async () => {});
  pause = vi.fn();
  stop = vi.fn(() => { this.currentTime = 0; });
  setRate(rate: number) { this.rate = rate; }
}
const clip: SpeechClip = { audio: new Blob(["audio"]), timings: [] };

describe("playback is a sentence-scoped state machine", () => {
  it("starts with a complete streamed translation without waiting for slower word meanings", async () => {
    const full = deferred<SentenceInsight>(), output = new Output();
    const engine = new Engine(output, { speech: async () => clip, insight: async (_s, _signal, _attempts, progress) => {
      progress?.(insight); return full.promise;
    } });
    const started = engine.start(document(), 0); await flush();
    try {
      expect(engine.state.status).toBe("playing");
      expect(engine.state.insight?.translation).toBe(insight.translation);
      expect(output.play).toHaveBeenCalledTimes(1);
    } finally { full.resolve(insight); await started; engine.stop(); }
  });
  it("plays from real completion-stream bytes and enriches the current word meaning in the same request", async () => {
    const model = buildDocument({ content: [{ content: [{ text: "The rock deforms." }] }] }, "stream");
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder(), output = new Output();
    const stream = new ReadableStream<Uint8Array>({ start(value) { body = value; } });
    const fetcher = vi.fn(async () => new Response(stream, { headers: { "Content-Type": "text/event-stream" } }));
    const config = { key: "test", model: "test", baseUrl: "https://example.test/v1" };
    const engine = new Engine(output, { speech: async () => clip, insight: (s, signal, attempts, progress) => analyze(s, config, signal, fetcher, attempts, progress) });
    const enqueue = (content: string) => body.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`));
    const started = engine.start(model, 0); await flush();
    enqueue('{"translation":"岩石发生形变。","glosses":[');
    await flush();
    expect(engine.state.status).toBe("playing"); expect(engine.state.insight?.translation).toBe("岩石发生形变。");
    enqueue('{"tokenIds":["w1"],"meaning":"岩石"}]}'); body.enqueue(encoder.encode("data: [DONE]\n\n"));
    body.close(); await started; await flush();
    expect(engine.state.insight?.glosses[0].tokenIds).toEqual([model.sentences[0].tokens[1].id]);
    expect(output.play).toHaveBeenCalledTimes(1); expect(fetcher).toHaveBeenCalledTimes(1); engine.stop();
  });
  it("does not overwrite completed word meanings with an earlier translation snapshot when audio arrives later", async () => {
    const audio = deferred<SpeechClip>(), output = new Output(), model = document();
    const full = { ...insight, glosses: [{ tokenIds: [model.sentences[0].tokens[1].id], meaning: "岩石" }] };
    const engine = new Engine(output, { speech: () => audio.promise, insight: async (_s, _signal, _attempts, progress) => { progress?.(insight); return full; } });
    const started = engine.start(model, 0); await flush();
    expect(engine.state.insight?.glosses).toEqual(full.glosses); audio.resolve(clip); await started;
    expect(engine.state.insight?.glosses).toEqual(full.glosses); engine.stop();
  });
  it("does not replace new word meanings with the ready snapshot when translation is switched on mid-playback", async () => {
    const model = buildDocument({ content: [{ content: [{ text: "The rock deforms." }] }] }, "toggle-stream");
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder(), output = new Output();
    const stream = new ReadableStream<Uint8Array>({ start(value) { body = value; } });
    const config = { key: "test", model: "test", baseUrl: "https://example.test/v1" };
    const engine = new Engine(output, { speech: async () => clip,
      insight: (s, signal, attempts, progress) => analyze(s, config, signal, async () => new Response(stream, { headers: { "Content-Type": "text/event-stream" } }), attempts, progress)
    }, { translationEnabled: false });
    await engine.start(model, 0); engine.setTranslationEnabled(true);
    const frames = ['{"translation":"岩石发生形变。","glosses":[', '{"tokenIds":["w1"],"meaning":"岩石"}]}']
      .map(content => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join("");
    body.enqueue(encoder.encode(frames)); await flush();
    try { expect(engine.state.insight?.glosses[0].meaning).toBe("岩石"); }
    finally { body.enqueue(encoder.encode("data: [DONE]\n\n")); body.close(); await flush(); engine.stop(); }
  });
  it("bounds speculative translation to the next three sentences and advances that horizon with playback", async () => {
    const model = buildDocument({ content: [{ content: [{ text: Array.from({ length: 20 }, (_, i) => `Sentence number ${i} is meaningful.`).join(" ") }] }] }, "many");
    const output = new Output(), translated = vi.fn(async () => insight);
    const engine = new Engine(output, { speech: async () => clip, insight: translated });
    await engine.start(model, 0); await flush(); expect(translated).toHaveBeenCalledTimes(4);
    output.ended(); await flush(); expect(translated).toHaveBeenCalledTimes(5); engine.stop();
  });
  it("reuses a ready streamed translation while its glossary is still being generated", async () => {
    const full = deferred<SentenceInsight>(), output = new Output();
    const translated = vi.fn(async (_s, _signal, _attempts, progress) => { progress?.(insight); return full.promise; });
    const engine = new Engine(output, { speech: async () => clip, insight: translated });
    const started = engine.start(document(), 0); await flush(); const calls = translated.mock.calls.length;
    await engine.jump(0); expect(translated).toHaveBeenCalledTimes(calls);
    full.resolve(insight); await started; engine.stop();
  });
  it.each(["stop", "translation off"])("re-fetches an interrupted glossary tail after %s instead of permanently caching an unfinished stream", async interruption => {
    const model = buildDocument({ content: [{ content: [{ text: "The rock deforms." }] }] }, "cancelled-tail");
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder(), output = new Output();
    const first = new ReadableStream<Uint8Array>({ start(value) { body = value; } });
    const frame = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
    const fetcher = vi.fn(async () => new Response(fetcher.mock.calls.length === 1 ? first
      : frame('{"translation":"岩石发生形变。","glosses":[{"tokenIds":["w1"],"meaning":"岩石"}]}') + "data: [DONE]\n\n",
    { headers: { "Content-Type": "text/event-stream" } }));
    const config = { key: "test", model: "interrupted-tail", baseUrl: "https://example.test/v1" };
    const engine = new Engine(output, { speech: async () => clip,
      insight: (s, signal, attempts, progress) => analyze(s, config, signal, fetcher, attempts, progress) });
    try {
      const started = engine.start(model, 0); await flush();
      body.enqueue(encoder.encode(frame('{"translation":"岩石发生形变。","glosses":[')));
      await started; expect(engine.state.insight?.glosses).toEqual([]);
      if (interruption === "stop") { engine.stop(); await flush(); await engine.start(model, 0); }
      else { engine.setTranslationEnabled(false); await flush(); engine.setTranslationEnabled(true); }
      await flush();
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(engine.state.insight?.glosses).toEqual([{ tokenIds: [model.sentences[0].tokens[1].id], meaning: "岩石" }]);
      engine.stop(); await engine.start(model, 0); await flush();
      expect(fetcher).toHaveBeenCalledTimes(2); // Only completed results survive subsequent restarts.
    } finally { engine.stop(); }
  });
  it("records translation readiness before a deliberately delayed glossary tail", async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    const model = buildDocument({ content: [{ content: [{ text: "A timing sample." }] }] }, "timing"), output = new Output();
    const engine = new Engine(output, { speech: async () => clip, insight: (_s, _signal, _attempts, progress) => new Promise(resolve => {
      setTimeout(() => progress?.(insight), 100); setTimeout(() => resolve(insight), 2000);
    }) });
    try {
      const started = engine.start(model, 0); await vi.advanceTimersByTimeAsync(100); await started;
      expect(engine.state.status).toBe("playing"); expect(engine.metrics.firstReadyMs).toBe(100);
      expect(engine.metrics.translationReadyMs).toEqual([{ index: 0, ms: 100 }]);
      await vi.advanceTimersByTimeAsync(1900); expect(engine.metrics.firstReadyMs).toBe(100);
    } finally { engine.stop(); vi.useRealTimers(); }
  });
  it("prioritizes a newly selected sentence over already running speculative translations", async () => {
    const model = buildDocument({ content: [{ content: [{ text: Array.from({ length: 8 }, (_, i) => `The result number ${i} is stable.`).join(" ") }] }] }, "priority");
    const output = new Output(), calls: number[] = [];
    const engine = new Engine(output, { speech: async () => clip, insight: async (s, signal) => {
      const index = model.sentences.indexOf(s); calls.push(index);
      if ([0, 3].includes(index)) return insight;
      await new Promise<void>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
      return insight;
    } });
    await engine.start(model, 0); await flush(); expect(calls).toContain(2);
    const jumped = engine.jump(3); await flush();
    try { expect(engine.state.status).toBe("playing"); expect(calls).toContain(3); }
    finally { engine.stop(); await jumped; }
  });
  it("ignores a late glossary progress callback after stop", async () => {
    let progress: ((value: SentenceInsight) => void) | undefined;
    const full = deferred<SentenceInsight>(), output = new Output();
    const engine = new Engine(output, { speech: async () => clip, insight: async (_s, _signal, _attempts, callback) => { progress = callback; return full.promise; } });
    const started = engine.start(document(), 0); await flush(); engine.stop(); progress?.(insight); full.resolve(insight); await started;
    expect(engine.state.status).toBe("idle"); expect(engine.state.insight).toBeUndefined(); expect(output.play).not.toHaveBeenCalled();
  });
  it("finishes on next after the last sentence, and can return to the last sentence", async () => {
    const model = document();
    const engine = new Engine(new Output(), { speech: async () => clip, insight: async () => insight });
    await engine.start(model, model.sentences.length - 1);
    await engine.jump(model.sentences.length);
    expect(engine.state.status).toBe("complete");
    expect(engine.state.index).toBe(model.sentences.length);
    await engine.jump(engine.state.index - 1);
    expect(engine.state.status).toBe("playing");
    engine.stop();
  });
  it("prepares a rolling window and replenishes it as playback advances", async () => {
    const model = buildDocument({ content: [{ content: [{ text: "One sentence. Two sentences. Three sentences. Four sentences. Five sentences. Six sentences. Seven sentences. Eight sentences." }] }] }, "long");
    const output = new Output();
    const speech = vi.fn(async () => clip);
    const engine = new Engine(output, { speech, insight: async () => insight });
    await engine.start(model, 0); await flush();
    expect(speech).toHaveBeenCalledTimes(6);
    output.ended(); await flush();
    expect(speech).toHaveBeenCalledTimes(7);
    expect(engine.state.index).toBe(1);
    engine.stop();
  });
  it("supports speech-only listening without invoking translation", async () => {
    const analyze = vi.fn(async () => insight);
    const engine = new Engine(new Output(), { speech: async () => clip, insight: analyze }, { translationEnabled: false });
    await engine.start(document(), 0); await flush();
    expect(engine.state.status).toBe("playing"); expect(engine.state.insight).toBeUndefined(); expect(analyze).not.toHaveBeenCalled();
    engine.stop();
  });
  it("disabling translation unblocks buffering without canceling prepared audio", async () => {
    const pending = deferred<SentenceInsight>();
    const output = new Output();
    const engine = new Engine(output, { speech: async () => clip, insight: () => pending.promise });
    const started = engine.start(document(), 0); await flush();
    engine.setTranslationEnabled(false); await started;
    expect(engine.state.status).toBe("playing"); expect(engine.state.insight).toBeUndefined();
    pending.resolve(insight); await flush(); expect(engine.state.insight).toBeUndefined(); engine.stop();
  });
  it("clears the previous token through timestamp gaps", async () => {
    const model = document(), output = new Output();
    const engine = new Engine(output, { speech: async () => ({ ...clip, timings: [{ start: 0, end: 0.2, tokenIds: [model.sentences[0].tokens[0].id] }] }), insight: async () => insight });
    await engine.start(model, 0); output.currentTime = 0.1; engine.tick();
    expect(engine.state.tokenIds).toHaveLength(1); output.currentTime = 0.5; engine.tick();
    expect(engine.state.tokenIds).toEqual([]); engine.stop();
  });
  it("obeys configurable concurrency and defers distant paragraphs", async () => {
    const model = buildDocument({ content: [
      { content: [{ text: Array.from({ length: 16 }, (_, i) => `This is a substantial first paragraph sentence number ${i}.`).join(" ") }] },
      { content: [{ text: "The next paragraph is separate." }] }
    ] }, "paragraphs");
    const gate = deferred<void>(); let active = 0, maximum = 0;
    const speech = vi.fn(async () => { active++; maximum = Math.max(active, maximum); await gate.promise; active--; return clip; });
    const engine = new Engine(new Output(), { speech, insight: async () => insight }, { audioConcurrency: 3, translationConcurrency: 1, seconds: 20 });
    const started = engine.start(model, 0); await flush(); expect(active).toBe(3);
    gate.resolve(); await started; await flush(); expect(maximum).toBe(3);
    expect(speech.mock.calls.length).toBeLessThan(model.sentences.length); engine.stop();
  });
  it("repeat voice overrides affect only the repeat and preserve sentence translation", async () => {
    const speech = vi.fn(async () => clip), special = vi.fn(async () => ({ ...clip, identity: "alternate" }));
    const analyze = vi.fn(async () => insight), output = new Output();
    const engine = new Engine(output, { speech, insight: analyze });
    await engine.start(document(), 0); await flush(); const analyzed = analyze.mock.calls.length;
    await engine.repeat({ speech: special, cacheScope: "alternate" });
    expect(special).toHaveBeenCalledTimes(1); expect(analyze.mock.calls.length).toBe(analyzed);
    output.ended(); await flush(); expect(engine.state.index).toBe(1); expect(special).toHaveBeenCalledTimes(1); engine.stop();
  });
  it("does not repeatedly charge for a failed future translation on every audio tick", async () => {
    const output = new Output();
    const analyze = vi.fn(async (s: { text: string }) => { if (!s.text.startsWith("The rock")) throw new Error("Unauthorized"); return insight; });
    const engine = new Engine(output, { speech: async () => clip, insight: analyze });
    await engine.start(document(), 0); await flush(); const count = analyze.mock.calls.length;
    for (let n = 1; n <= 5; n++) { output.currentTime = n; engine.tick(); await flush(); }
    expect(analyze.mock.calls.length).toBe(count);
    // Reaching the sentence pays for exactly one fresh attempt and reads it aloud either way.
    output.ended(); await flush(); expect(analyze.mock.calls.length).toBe(count + 1);
    expect(engine.state).toMatchObject({ status: "playing", index: 1, insightError: "Unauthorized" }); engine.stop();
  });
  it("rejects a single clip over the memory budget without playing it", async () => {
    const output = new Output();
    const engine = new Engine(output, { speech: async () => ({ ...clip, audio: new Blob([new Uint8Array(2000)]) }), insight: async () => insight }, { bytes: 1000 });
    await engine.start(document(), 0); expect(engine.state.status).toBe("error"); expect(output.play).not.toHaveBeenCalled(); engine.stop();
  });
  it("prioritizes a new current repeat ahead of queued speculative audio", async () => {
    const gate = deferred<void>(); const calls: string[] = [];
    const engine = new Engine(new Output(), { speech: async s => {
      calls.push(s.text); if (s.text !== "The rock deforms.") await gate.promise; return clip;
    }, insight: async () => insight });
    await engine.start(document(), 0); await flush();
    const repeated = engine.repeat({ cacheScope: "new-voice", speech: async () => { calls.push("alternate"); return clip; } });
    gate.resolve(); await repeated; await flush();
    expect(calls.indexOf("alternate")).toBeLessThan(calls.indexOf("More data help.")); engine.stop();
  });
  it("keeps successful cross-paragraph translations cached when a neighbouring prefetch fails", async () => {
    const model = buildDocument({ content: [
      { content: [{ text: "The rock deforms. The sample fractures." }] },
      { content: [{ text: "The model works. More data help." }] }
    ] }, "isolated-prefetch"), output = new Output();
    const analyze = vi.fn(async (sentence: typeof model.sentences[number]) => {
      if (sentence === model.sentences[2]) throw new Error("Future translation unavailable");
      return { ...insight, translation: `译文 ${sentence.id}` };
    });
    const engine = new Engine(output, { speech: async () => clip, insight: analyze });
    try {
      await engine.start(model, 0); await flush(); expect(analyze).toHaveBeenCalledTimes(4);
      output.ended(); await flush();
      expect(engine.state.insight?.translation).toBe(`译文 ${model.sentences[1].id}`);
      await engine.jump(3); await flush();
      expect(engine.state.insight?.translation).toBe(`译文 ${model.sentences[3].id}`);
      expect(analyze).toHaveBeenCalledTimes(4);
      await engine.jump(2); await flush();
      expect(engine.state).toMatchObject({ status: "playing", index: 2, insightError: "Future translation unavailable" });
      expect(analyze.mock.calls.filter(([sentence]) => sentence === model.sentences[2])).toHaveLength(2);
      expect(analyze).toHaveBeenCalledTimes(5);
    } finally { engine.stop(); }
  });
  it("keeps a queued current translation, cancels old speculative work and respects translation concurrency", async () => {
    const model = buildDocument({ content: [{ content: [{ text: Array.from({ length: 8 }, (_, index) =>
      `The result number ${index} is stable.`).join(" ") }] }] }, "translation-window"), output = new Output();
    const pending = new Map<number, ReturnType<typeof deferred<SentenceInsight>>>(), calls: number[] = [], aborted: number[] = [];
    let active = 0, maximum = 0;
    const engine = new Engine(output, { speech: async () => clip, insight: async (sentence, signal, _attempts, progress) => {
      const index = model.sentences.indexOf(sentence); calls.push(index); active++; maximum = Math.max(maximum, active);
      try {
        if (![1, 2].includes(index) || calls.filter(call => call === index).length > 1) return { ...insight, translation: `译文 ${index}` };
        const gate = deferred<SentenceInsight>(); pending.set(index, gate);
        return await new Promise<SentenceInsight>((resolve, reject) => {
          signal.addEventListener("abort", () => { aborted.push(index); reject(new Error("Request cancelled")); }, { once: true });
          void gate.promise.then(value => { progress?.(value); resolve(value); });
        });
      } finally { active--; }
    } }, { translationConcurrency: 2 });
    try {
      await engine.start(model, 0); await flush(); expect(calls).toEqual([0, 1, 2]);
      await engine.jump(3); await flush();
      expect(engine.state).toMatchObject({ status: "playing", index: 3, insight: { translation: "译文 3" } });
      expect(calls.filter(index => index === 3)).toHaveLength(1);
      expect(aborted.sort()).toEqual([1, 2]); expect(maximum).toBe(2);
      for (const [index, gate] of pending) gate.resolve({ ...insight, translation: `过期译文 ${index}` });
      await flush(); expect(engine.state.insight?.translation).toBe("译文 3");
      await engine.jump(1); await flush();
      expect(calls.filter(index => index === 1)).toHaveLength(2);
      expect(engine.state.insight?.translation).toBe("译文 1"); expect(maximum).toBe(2);
    } finally { engine.stop(); }
  });
  it("reuses in-flight preparation when jumping to the next sentence", async () => {
    const next = deferred<SentenceInsight>();
    const output = new Output();
    const analyze = vi.fn((s: { text: string }) => s.text.startsWith("The sample") ? next.promise : Promise.resolve(insight));
    const engine = new Engine(output, { speech: async () => clip, insight: analyze });
    await engine.start(document(), 0); await flush();
    const jumped = engine.jump(1); await flush();
    expect(analyze.mock.calls.filter(([s]) => s.text.startsWith("The sample"))).toHaveLength(1);
    next.resolve(insight); await jumped;
    expect(engine.state.index).toBe(1);
    expect(engine.state.status).toBe("playing");
    engine.stop();
  });
  it("repeats from the cached current sentence without paying for new requests", async () => {
    const output = new Output();
    const speech = vi.fn(async () => clip);
    const engine = new Engine(output, { speech, insight: async () => insight });
    await engine.start(document(), 0); await flush();
    const count = speech.mock.calls.length;
    output.currentTime = 0.5;
    await engine.jump(0); await flush();
    expect(speech).toHaveBeenCalledTimes(count);
    expect(output.currentTime).toBe(0);
    engine.stop();
  });
  it("waits for a valid translation even when audio is already ready", async () => {
    const translated = deferred<SentenceInsight>();
    const output = new Output();
    const engine = new Engine(output, { speech: async () => clip, insight: () => translated.promise });
    const start = engine.start(document(), 0);
    await flush();
    expect(engine.state.status).toBe("buffering");
    expect(output.play).not.toHaveBeenCalled();
    translated.resolve(insight);
    await start;
    expect(engine.state.status).toBe("playing");
    expect(output.play).toHaveBeenCalledTimes(1);
    engine.stop();
  });
  it("keeps a phrase across a short internal gap without inventing a word timestamp", async () => {
    const model = document(), output = new Output();
    const ids = model.sentences[0].tokens.map(t => t.id);
    const timed = { ...clip, timings: [
      { start: 0, end: 0.2, tokenIds: [ids[0]] },
      { start: 0.32, end: 0.5, tokenIds: [ids[1]] },
      { start: 0.58, end: 0.95, tokenIds: [ids[2]] }
    ] };
    const result = { ...insight, glosses: [{ tokenIds: ids.slice(0, 2), meaning: "该岩石" }] };
    const engine = new Engine(output, { speech: async () => timed, insight: async () => result }, { glossMode: "phrase" });
    await engine.start(model, 0);
    output.currentTime = 0.25; engine.tick();
    expect(engine.state.tokenIds).toEqual([]); expect(engine.state.phraseGap).toEqual(ids.slice(0, 2));
    output.currentTime = 0.4; engine.tick();
    expect(engine.state.tokenIds).toEqual([ids[1]]); expect(engine.state.phraseGap).toBeUndefined();
    output.currentTime = 0.54; engine.tick();
    expect(engine.state.tokenIds).toEqual([]); expect(engine.state.phraseGap).toBeUndefined();
    output.currentTime = 0.25; engine.tick(); engine.setTranslationEnabled(false);
    expect(engine.state.phraseGap).toBeUndefined();
    engine.stop();
  });
  it("uses audio position, not wall-clock time or rate-scaled timestamps", async () => {
    const model = document();
    const output = new Output();
    const timed = { ...clip, timings: [
      { start: 0, end: 0.4, tokenIds: [model.sentences[0].tokens[0].id] },
      { start: 0.4, end: 1, tokenIds: [model.sentences[0].tokens[1].id] }
    ] };
    const engine = new Engine(output, { speech: async () => timed, insight: async () => insight });
    await engine.start(model, 0);
    output.currentTime = 0.6; engine.tick();
    expect(engine.state.tokenIds).toEqual([model.sentences[0].tokens[1].id]);
    engine.setRate(2); engine.tick();
    expect(output.rate).toBe(2);
    expect(engine.state.tokenIds).toEqual([model.sentences[0].tokens[1].id]);
    engine.pause();
    expect(engine.state.status).toBe("paused");
    await engine.resume();
    expect(engine.state.status).toBe("playing");
    engine.stop();
  });
  it("cannot resurrect playback after stop when an old request finishes late", async () => {
    const translated = deferred<SentenceInsight>();
    const output = new Output();
    const engine = new Engine(output, { speech: async () => clip, insight: () => translated.promise });
    const start = engine.start(document(), 0);
    await flush(); engine.stop(); translated.resolve(insight); await start;
    expect(engine.state.status).toBe("idle");
    expect(output.play).not.toHaveBeenCalled();
  });
  it("clears the previous sentence's translation before a jump", async () => {
    const translated = deferred<SentenceInsight>();
    const output = new Output();
    const engine = new Engine(output, {
      speech: async () => clip,
      insight: s => s.text.startsWith("The rock") ? Promise.resolve(insight) : translated.promise
    });
    await engine.start(document(), 0);
    const jump = engine.jump(1); await flush();
    expect(engine.state.index).toBe(1);
    expect(engine.state.insight).toBeUndefined();
    translated.resolve({ ...insight, translation: "下一句译文。" }); await jump;
    expect(engine.state.insight!.translation).toBe("下一句译文。");
    engine.stop();
  });
  it("reads the sentence aloud and reports the missing translation instead of stopping", async () => {
    const output = new Output();
    const engine = new Engine(output, { speech: async () => clip, insight: async () => { throw new Error("Translation unavailable"); } });
    await engine.start(document(), 0);
    expect(engine.state).toMatchObject({ status: "playing", insightError: "Translation unavailable" });
    expect(engine.state.insight).toBeUndefined(); expect(engine.state.error).toBeUndefined();
    expect(output.play).toHaveBeenCalledTimes(1);
    engine.stop(); expect(engine.state.insightError).toBeUndefined();
  });
  it("never activates a prefetched sentence simply because it finishes first", async () => {
    const current = deferred<SentenceInsight>();
    const output = new Output();
    const engine = new Engine(output, {
      speech: async () => clip,
      insight: s => s.text.startsWith("The rock") ? current.promise : Promise.resolve({ ...insight, translation: "Future" })
    });
    const start = engine.start(document(), 0); await flush();
    expect(engine.state.insight).toBeUndefined();
    current.resolve(insight); await start;
    expect(engine.state.insight!.translation).toBe(insight.translation);
    engine.stop();
  });
  it("bounds each provider to two concurrent requests", async () => {
    const gate = deferred<void>();
    let active = 0;
    let maximum = 0;
    const output = new Output();
    const engine = new Engine(output, { speech: async () => {
      active++; maximum = Math.max(maximum, active); await gate.promise; active--; return clip;
    }, insight: async () => insight });
    const start = engine.start(document(), 0); await flush();
    expect(active).toBe(2);
    gate.resolve(); await start; await flush();
    expect(maximum).toBe(2);
    engine.stop();
  });
  it("does not pause a new clip when an old play promise resolves late", async () => {
    const oldPlay = deferred<void>();
    const output = new Output();
    output.play.mockImplementationOnce(() => oldPlay.promise);
    const engine = new Engine(output, { speech: async () => clip, insight: async () => insight });
    const first = engine.start(document(), 0); await flush();
    await engine.jump(1);
    const pauses = output.pause.mock.calls.length;
    oldPlay.resolve(); await first;
    expect(engine.state.status).toBe("playing");
    expect(output.pause).toHaveBeenCalledTimes(pauses);
    engine.stop();
  });
  it("cannot mark a new buffering sentence as playing when an old play promise resolves", async () => {
    const oldPlay = deferred<void>();
    const nextTranslation = deferred<SentenceInsight>();
    const output = new Output();
    output.play.mockImplementationOnce(() => oldPlay.promise);
    const engine = new Engine(output, {
      speech: async () => clip,
      insight: s => s.text.startsWith("The rock") ? Promise.resolve(insight) : nextTranslation.promise
    });
    const first = engine.start(document(), 0); await flush();
    const second = engine.jump(1); await flush();
    oldPlay.resolve(); await first;
    expect(engine.state.status).toBe("buffering");
    nextTranslation.resolve(insight); await second;
    expect(engine.state.status).toBe("playing");
    engine.stop();
  });
});

it("0.2.1/4 case-buffering / case-early-translation / case-reader-lifecycle — live translation unlocks playback, late progress cannot cross stop or toggle", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }), fc.boolean(),
    async (switches, stop) => {
      const output = new Output(), full = deferred<SentenceInsight>();
      const callbacks: ((value: SentenceInsight) => void)[] = [];
      const model = buildDocument({ content: [{ content: [{ text: "One sentence." }] }] }, "live");
      const engine = new Engine(output, { speech: async () => clip, insight: async (_s, _signal, _a, publish) => {
        callbacks.push(publish!); publish!(insight);
        return full.promise;
      } }, { translationConcurrency: 8 });
      const started = engine.start(model, 0);
      try {
        await flush(); expect(engine.state.status).toBe("playing");
        expect(engine.state.insight).toEqual(insight);
        for (const enabled of switches) { engine.setTranslationEnabled(enabled); await flush(); }
        if (stop) engine.stop();
        for (const publish of callbacks) publish({ ...insight, translation: "late" });
        await flush();
        expect(engine.state.insight?.translation).toBe(!stop && switches.at(-1) ? "late" : undefined);
        expect(engine.state.status).toBe(stop ? "idle" : "playing");
      } finally { full.resolve(insight); await started; engine.stop(); }
    }), cases(25));
});

it("1.4.4/1 1.4.4/4 1.4.3/3 case-translation-resilience / case-request-limits / case-streaming — translation outages respect the retry cap, audio budget and rolling horizon", async () => {
  vi.useFakeTimers();
  try {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 18 }), fc.constantFrom(.75, 1, 1.5, 2),
      fc.integer({ min: 10, max: 25 }), fc.boolean(), async (count, rate, seconds, long) => {
        const model = buildDocument({ content: Array.from({ length: count }, (_, i) =>
          ({ content: [{ text: "Sentence " + i + " " + "word ".repeat(long ? 70 : 4) + "ends." }] })) }, "outage");
        const output = new Output(), audio: string[] = [], calls: string[] = [];
        const engine = new Engine(output, {
          speech: async s => { audio.push(s.id); return { ...clip, duration: long ? seconds + 10 : s.tokens.length / 2.7 }; },
          insight: async s => { calls.push(s.id); throw Error("offline"); }
        }, { seconds });
        try {
          engine.setRate(rate); await engine.start(model, 0); await flush();
          expect(engine.state).toMatchObject({ status: "playing", insightError: "offline" });
          expect(audio.length).toBeLessThanOrEqual(6); expect(calls.length).toBeLessThanOrEqual(4);
          for (const t of [1, 2, 3]) { output.currentTime = t; engine.tick(); await flush(); }
          const failures = calls.length;
          await vi.advanceTimersByTimeAsync(6100);
          const retries = Number(failures < 3);
          expect(calls).toHaveLength(failures + retries);
          expect(calls.filter(id => id === model.sentences[0].id)).toHaveLength(1 + retries);
          if (long) expect(audio).toEqual(model.sentences.slice(0, 2).map(s => s.id));
          output.ended(); await flush();
          expect(engine.state).toMatchObject({ index: 1, status: "playing" });
          expect(calls.filter(id => id === model.sentences[1].id)).toHaveLength(2);
        } finally { engine.stop(); }
      }), cases(30));
  } finally { vi.useRealTimers(); }
});

it("1.5.0/4 0.2.1/4 0.2.0/3 — re-enabling translation and immediately jumping never restarts abandoned speculative work", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 6, max: 15 }), fc.integer({ min: 1, max: 4 }), async (target, times) => {
    const model = buildDocument({ content: Array.from({ length: target + 2 }, (_, i) => ({ content: [{ text: "Item " + i + "." }] })) }, "jump");
    const calls: number[] = [];
    let jumping = false;
    const engine = new Engine(new Output(), {
      speech: async () => clip, insight: async (s, signal) => {
        const i = model.sentences.indexOf(s);
        if (jumping) { calls.push(i); return { ...insight, translation: String(i) }; }
        if (!i) return insight;
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
      }
    });
    try {
      await engine.start(model, 0); await flush();
      jumping = true;
      for (let i = 0; i < times; i++) { engine.setTranslationEnabled(false); engine.setTranslationEnabled(true); }
      await engine.jump(target); await flush();
      expect(calls.filter(i => i < target)).toEqual([]);
      expect(calls.filter(i => i === target)).toHaveLength(1);
      expect(engine.state.insight?.translation).toBe(String(target));
    } finally { engine.stop(); }
  }), cases(12));
});

it("1.4.3/1 0.2.0/3 — failed speech prefetch waits for the playhead and gets exactly one fresh try", async () => {
  await fc.assert(fc.asyncProperty(fc.nat(20), fc.boolean(), async (ticks, recovers) => {
    const model = document(), output = new Output();
    let attempts = 0;
    const engine = new Engine(output, { speech: async s => {
      if (s === model.sentences[1] && (++attempts === 1 || !recovers)) throw Error("offline");
      return clip;
    }, insight: async () => insight });
    try {
      await engine.start(model, 0); await flush();
      for (let i = 0; i < ticks; i++) { output.currentTime += .3; engine.tick(); await flush(); }
      expect(attempts).toBe(1);
      output.ended(); await flush();
      expect(engine.state.status).toBe(recovers ? "playing" : "error");
      expect(attempts).toBe(2);
    } finally { engine.stop(); }
  }), cases(20));
});

it("0.1.1/4 0.2.0/2 — nearby jumps share one request per sentence and repeat voices stay in their own cache", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 1, maxLength: 8 }),
    fc.integer({ min: 1, max: 3 }), async (voices, limit) => {
      const model = document(), output = new Output(), held = deferred<void>();
      const calls: string[] = [], active = [0, 0], peaks = [0, 0];
      const wait = async (service: number) => {
        peaks[service] = Math.max(peaks[service], ++active[service]);
        await held.promise; active[service]--;
      };
      const engine = new Engine(output, {
        audioScope: "base", speech: async s => { calls.push("audio:" + s.id); await wait(0); return clip; },
        insight: async s => { calls.push("text:" + s.id); await wait(1); return insight; }
      }, { audioConcurrency: limit, translationConcurrency: limit });
      try {
        const pending = engine.start(model, 0); await flush();
        const jump = engine.jump(1); held.resolve(); await Promise.all([pending, jump]); await flush();
        expect(peaks.every(p => p <= limit)).toBe(true);
        for (const voice of voices) await engine.repeat({ cacheScope: "other-" + voice, speech: async s => {
          calls.push(voice + ":" + s.id); return { ...clip, identity: String(voice) };
        } });
        await engine.repeat();
        expect(output.load).toHaveBeenLastCalledWith(clip);
        output.ended(); await flush();
        expect(engine.state.index).toBe(2);
        expect(output.load).toHaveBeenLastCalledWith(clip);
        expect(calls.filter(s => s.endsWith(model.sentences[1].id))).toHaveLength(2 + new Set(voices).size);
        expect(calls).toEqual([...new Set(calls)]);
      } finally { held.resolve(); engine.stop(); }
    }), cases(20));
});

it("1.5.0/6 1.4.4/4 — underestimated speculative clips cannot evict the immediate successor or trigger repeat billing", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 10, max: 22 }), fc.integer({ min: 4, max: 9 }), async (seconds, count) => {
    const model = buildDocument({ content: Array.from({ length: count }, (_, i) => ({ content: [{ text: "Sentence " + i + "." }] })) }, "long-ahead");
    const output = new Output(), calls: number[] = [];
    const engine = new Engine(output, { speech: async s => {
      const index = model.sentences.indexOf(s);
      calls.push(index);
      return { ...clip, duration: index ? seconds + 1 : 2 };
    }, insight: async () => insight }, { seconds, translationEnabled: false });
    try {
      await engine.start(model, 0); await flush();
      for (let t = 0; t < 6; t++) { output.currentTime = t * .3; engine.tick(); await flush(); }
      expect(calls.filter(i => i === 1)).toHaveLength(1);
      output.ended(); await flush();
      expect(engine.state).toMatchObject({ status: "playing", index: 1 });
      expect(calls.filter(i => i === 1)).toHaveLength(1);
    } finally { engine.stop(); }
  }), cases(12));
});

it("retains nearby past sentences for rewind without requesting audio or translation again", async () => {
  const m = document(), output = new Output(), speech = vi.fn(async (_s: typeof m.sentences[number]) => clip);
  const translation = vi.fn(async (_s: typeof m.sentences[number]) => insight);
  const engine = new Engine(output, { speech, insight: translation });
  await engine.start(m, 0); await flush();
  await engine.jump(3); await flush(); await engine.jump(0); await flush();
  expect(speech.mock.calls.filter(([s]) => s.id === m.sentences[0].id)).toHaveLength(1);
  expect(translation.mock.calls.filter(([s]) => s.id === m.sentences[0].id)).toHaveLength(1);
  expect(engine.state.status).toBe("playing"); engine.stop();
});

it("reserves space for the next local sentence before distant audio after a backward jump", async () => {
  const model = buildDocument({ content: Array.from({ length: 10 }, (_, i) => ({ content: [{ text: "Layer " + i + "." }] })) }, "back");
  const output = new Output(), calls: number[] = [];
  const engine = new Engine(output, {
    speech: async s => {
      const i = model.sentences.indexOf(s); calls.push(i);
      return { ...clip, audio: new Blob([new Uint8Array(i >= 8 ? 565000 : 50000)]) };
    },
    insight: async () => insight
  }, { bytes: 1140000 });
  try {
    await engine.start(model, 8); await flush();
    expect(calls).toEqual([8, 9]);
    await engine.jump(0); await flush();
    expect(calls).toContain(1);
    output.ended(); await flush();
    expect(engine.state).toMatchObject({ status: "playing", index: 1 });
    expect(calls.filter(i => i === 1)).toHaveLength(1);
  } finally { engine.stop(); }
});

describe("continuous playback when the translator is slow", () => {
  const available = (n: number) => ({ ...insight, translation: "译文 " + n });
  function pair(smoothPlayback = true, delayAudio = false) {
    const o = new Output(), first = deferred<SentenceInsight>(), second = deferred<SentenceInsight>(), audio = deferred<SpeechClip>();
    const model = document();
    const translator = vi.fn(async (s: typeof model.sentences[number]) => {
      const n = model.sentences.indexOf(s);
      return n === 0 ? first.promise : n === 1 ? second.promise : available(n);
    });
    const e = new Engine(o, { speech: async s => delayAudio && s === model.sentences[1] ? audio.promise : clip,
      insight: translator }, { smoothPlayback });
    return { o, e, model, first, second, audio, translator };
  }
  it("waits for the first sentence and limits only the transition from playable audio", async () => {
    vi.useFakeTimers();
    const { o, e, model, first, second, audio, translator } = pair(true, true);
    try {
      const start = e.start(model, 0); await vi.advanceTimersByTimeAsync(26_000);
      expect(o.play).not.toHaveBeenCalled(); first.resolve(available(0)); await start;
      o.ended(); await vi.advanceTimersByTimeAsync(9000);
      expect(o.play).toHaveBeenCalledOnce(); expect(e.state.insight).toBeUndefined();
      audio.resolve(clip); await vi.advanceTimersByTimeAsync(1499);
      expect(o.play).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(o.play).toHaveBeenCalledTimes(2); expect(e.state.status).toBe("playing");
      expect(e.state.insight).toBeUndefined(); expect(e.metrics.boundaryWaitMs).toEqual([10500]);
      second.resolve(available(1)); await flush();
      expect(e.state.insight).toEqual(available(1));
      expect(translator.mock.calls.filter(([s]) => s === model.sentences[1])).toHaveLength(1);
      expect(o.play).toHaveBeenCalledTimes(2);
    } finally { e.stop(); vi.useRealTimers(); }
  });
  it("lets a live change to the wait policy reuse the original audio, deadline and translation request", async () => {
    vi.useFakeTimers();
    const { e, first, second, o, translator, model } = pair(false);
    try {
      const start = e.start(model, 0); first.resolve(available(0)); await start; o.ended();
      await vi.advanceTimersByTimeAsync(500); e.setSmoothPlayback(true);
      await vi.advanceTimersByTimeAsync(999); expect(o.play).toHaveBeenCalledOnce();
      e.setSmoothPlayback(false);
      await vi.advanceTimersByTimeAsync(5000); expect(o.play).toHaveBeenCalledOnce();
      e.setSmoothPlayback(true); await vi.advanceTimersByTimeAsync(1);
      expect(o.play).toHaveBeenCalledTimes(2);
      expect(e.state.insight).toBeUndefined();
      second.resolve(available(1)); await flush();
      expect(e.state.insight).toEqual(available(1));
      expect(translator.mock.calls.filter(([s]) => s === model.sentences[1])).toHaveLength(1);
      e.setSmoothPlayback(false); expect(e.state.status).toBe("playing");
      expect(o.play).toHaveBeenCalledTimes(2);
    } finally { e.stop(); vi.useRealTimers(); }
  });
  it.each(["strict", "jump", "repeat"])("still waits for a translation on %s", async kind => {
    vi.useFakeTimers();
    const { o, e, model, first, second } = pair(kind !== "strict");
    try {
      first.resolve(available(0)); await e.start(model, 0);
      if (kind === "strict") o.ended();
      else if (kind === "jump") void e.jump(1);
      else { o.ended(); await vi.advanceTimersByTimeAsync(1500); void e.repeat(); }
      const count = kind === "repeat" ? 2 : 1;
      await vi.advanceTimersByTimeAsync(26_000);
      expect(o.play).toHaveBeenCalledTimes(count); expect(e.state.status).toBe("buffering");
      second.resolve(available(1)); await flush();
      expect(e.state.insight).toEqual(available(1)); expect(o.play).toHaveBeenCalledTimes(count + 1);
    } finally { e.stop(); vi.useRealTimers(); }
  });
  it.each(["stop", "next", "jump", "disable", "pause"])("does not replay or overwrite another sentence on %s", async action => {
    vi.useFakeTimers();
    const { o, e, model, first, second } = pair();
    try {
      first.resolve(available(0)); await e.start(model, 0); o.ended(); await flush();
      if (action === "stop") e.stop();
      if (action === "jump") await e.jump(2);
      if (action === "disable") e.setTranslationEnabled(false);
      if (action === "pause") e.pause();
      await vi.advanceTimersByTimeAsync(1600);
      if (action === "next") { o.ended(); await flush(); }
      const plays = o.play.mock.calls.length;
      second.resolve(available(1)); await vi.advanceTimersByTimeAsync(26_000);
      expect(o.play).toHaveBeenCalledTimes(plays);
      if (action === "next" || action === "jump") {
        expect(e.state.index).toBe(2); expect(e.state.insight).toEqual(available(2));
      } else if (action === "pause") {
        expect(e.state.status).toBe("paused"); expect(plays).toBe(1); expect(e.state.insight).toEqual(available(1));
        await e.resume(); expect(o.play).toHaveBeenCalledTimes(2);
      } else {
        expect(e.state.insight).toBeUndefined();
        expect(e.state.status).toBe(action === "stop" ? "idle" : "playing");
      }
    } finally { e.stop(); expect(vi.getTimerCount()).toBe(0); vi.useRealTimers(); }
  });
  it("opens a buffered stream once at the same deadline even when the final clip has not arrived", async () => {
    vi.useFakeTimers();
    const o = new Output(), model = document();
    const audio = deferred<SpeechClip>(), late = deferred<SentenceInsight>();
    let events!: StreamEvents;
    const stream = { started: false, push() {}, alignment() {}, discard() {}, pump: vi.fn(() => {
      if (!stream.started && events.canPlay()) { stream.started = true; events.playing([]); }
    }) };
    const output = Object.assign(o, { openStream: (v: StreamEvents) => { events = v; return stream; } });
    const e = new Engine(output, { streaming: true, prefetchStreaming: true,
      speech: async s => s === model.sentences[1] ? audio.promise : clip,
      insight: async s => s === model.sentences[1] ? late.promise : available(0) });
    try {
      await e.start(model, 0); o.ended(); await flush();
      // Only an actually playable prefix may arm the deadline.
      await vi.advanceTimersByTimeAsync(8000); expect(e.state.status).toBe("buffering");
      stream.started = false; stream.pump(); await vi.advanceTimersByTimeAsync(1499);
      expect(stream.started).toBe(false); await vi.advanceTimersByTimeAsync(1);
      expect(e.state.status).toBe("playing"); expect(e.state.insight).toBeUndefined();
      late.resolve(available(1)); await flush(); expect(e.state.insight).toEqual(available(1));
      audio.resolve(clip); await flush(); expect(e.state.insight).toEqual(available(1));
    } finally { e.stop(); vi.useRealTimers(); }
  });
  it("does not repeat authentication failures in the background", async () => {
    vi.useFakeTimers();
    const o = new Output(), model = document();
    const failing = vi.fn(async () => { throw new HttpError(401); });
    const e = new Engine(o, { speech: async () => clip, insight: failing });
    try {
      await e.start({ ...model, sentences: model.sentences.slice(0, 1) }, 0);
      await vi.advanceTimersByTimeAsync(90_000);
      expect(failing).toHaveBeenCalledOnce(); expect(o.play).toHaveBeenCalledOnce();
    } finally { e.stop(); vi.useRealTimers(); }
  });
});
