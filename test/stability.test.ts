import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDocument, MAX_SENTENCE_CHARS, MAX_SENTENCE_TOKENS } from "../src/document";
import { Engine, type AudioOutput } from "../src/engine";
import type { SentenceInsight, SpeechClip } from "../src/types";

const paragraph = (sentences: number) => Array.from({ length: sentences }, (_, i) => `Sentence number ${i} alpha beta gamma delta.`).join(" ");
const model = (...paragraphs: string[]) => buildDocument({ content: paragraphs.map(text => ({ content: [{ text }] })) }, "doc");
const insight: SentenceInsight = { translation: "这是译文。", glosses: [], contextTruncated: false };
const clip: SpeechClip = { audio: new Blob(["audio"]), timings: [] };
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
class Output implements AudioOutput {
  currentTime = 0;
  ended = () => {};
  error = (_message: string) => {};
  load = vi.fn();
  play = vi.fn(async () => {});
  pause = vi.fn();
  stop = vi.fn(() => { this.currentTime = 0; });
  setRate() {}
}

describe("a failing translation never interrupts listening", () => {
  afterEach(() => vi.useRealTimers());
  it("keeps reading the sentence aloud and reports the missing translation", async () => {
    const output = new Output();
    const engine = new Engine(output, { speech: async () => clip, insight: async s => {
      if (s.text.includes("number 1")) throw new Error("API request failed (HTTP 429)");
      return insight;
    } });
    await engine.start(model(paragraph(4)), 0); await flush();
    output.ended(); await flush();
    try {
      expect(engine.state).toMatchObject({ status: "playing", index: 1, insightError: "API request failed (HTTP 429)" });
      expect(engine.state.insight).toBeUndefined(); expect(engine.state.error).toBeUndefined();
      expect(output.load).toHaveBeenCalledTimes(2);
      output.ended(); await flush();
      expect(engine.state).toMatchObject({ status: "playing", index: 2, insight });
      expect(engine.state.insightError).toBeUndefined();
    } finally { engine.stop(); }
  });
  it("retries the current translation in the background once the service recovers", async () => {
    vi.useFakeTimers();
    const output = new Output(); let healthy = false;
    const translated = vi.fn(async () => { if (!healthy) throw new Error("Translation unavailable"); return insight; });
    const engine = new Engine(output, { speech: async () => clip, insight: translated });
    try {
      await engine.start(model("Only one sentence here."), 0);
      expect(engine.state).toMatchObject({ status: "playing", insightError: "Translation unavailable" });
      healthy = true; await vi.advanceTimersByTimeAsync(10_000);
      expect(engine.state.insight).toEqual(insight); expect(engine.state.insightError).toBeUndefined();
      expect(engine.state.status).toBe("playing");
    } finally { engine.stop(); }
  });
  it("stops speculative translation and background retries while the service keeps failing", async () => {
    vi.useFakeTimers();
    const output = new Output();
    const translated = vi.fn(async () => { throw new Error("Unauthorized"); });
    const engine = new Engine(output, { speech: async () => clip, insight: translated });
    try {
      await engine.start(model(paragraph(12)), 0); await vi.advanceTimersByTimeAsync(10_000);
      for (let n = 0; n < 6; n++) { output.ended(); await vi.advanceTimersByTimeAsync(10_000); }
      const settled = translated.mock.calls.length;
      output.ended(); await vi.advanceTimersByTimeAsync(10_000);
      expect(engine.state).toMatchObject({ status: "playing", index: 7 });
      // One attempt when the playhead arrives; nothing speculative, nothing repeated.
      expect(translated.mock.calls.length - settled).toBe(1);
    } finally { engine.stop(); }
  });
  it("still refuses to start a sentence whose audio cannot be produced", async () => {
    const output = new Output();
    const engine = new Engine(output, { speech: async () => { throw new Error("Speech unavailable"); }, insight: async () => insight });
    await engine.start(model("Only one sentence here."), 0);
    expect(engine.state).toMatchObject({ status: "error", error: "Speech unavailable" }); expect(output.play).not.toHaveBeenCalled();
    engine.stop();
  });
});

describe("a sentence whose prefetch failed gets a fresh attempt when playback reaches it", () => {
  it("retries speech that failed while it was still speculative", async () => {
    const output = new Output(); let healthy = false;
    const speech = vi.fn(async (s: { text: string }) => { if (s.text.includes("number 2") && !healthy) throw new Error("HTTP 503"); return clip; });
    const engine = new Engine(output, { speech, insight: async () => insight }, { translationEnabled: false });
    await engine.start(model(paragraph(4)), 0); await flush();
    output.ended(); await flush();
    healthy = true; output.ended(); await flush();
    try { expect(engine.state).toMatchObject({ status: "playing", index: 2 }); expect(engine.state.error).toBeUndefined(); }
    finally { engine.stop(); }
  });
  it("retries a translation that failed while it was still speculative", async () => {
    const output = new Output(); let healthy = false;
    const translated = vi.fn(async (s: { text: string }) => { if (s.text.includes("number 2") && !healthy) throw new Error("HTTP 503"); return insight; });
    const engine = new Engine(output, { speech: async () => clip, insight: translated });
    await engine.start(model(paragraph(4)), 0); await flush();
    output.ended(); await flush();
    healthy = true; output.ended(); await flush();
    try { expect(engine.state).toMatchObject({ status: "playing", index: 2, insight }); expect(engine.state.insightError).toBeUndefined(); }
    finally { engine.stop(); }
  });
  it("reports the error after that single fresh attempt also fails", async () => {
    const output = new Output();
    const speech = vi.fn(async (s: { text: string }) => { if (s.text.includes("number 1")) throw new Error("HTTP 503"); return clip; });
    const engine = new Engine(output, { speech, insight: async () => insight }, { translationEnabled: false });
    await engine.start(model(paragraph(4)), 0); await flush();
    output.ended(); await flush();
    expect(engine.state).toMatchObject({ status: "error", index: 1, error: "HTTP 503" });
    expect(speech.mock.calls.filter(([s]) => s.text.includes("number 1"))).toHaveLength(2);
    engine.stop();
  });
});

describe("text without sentence punctuation stays within what a speech service accepts", () => {
  const table = Array.from({ length: 400 }, (_, i) => `Sample ${i} 12.5 0.83 yes`).join(" ");
  it("cuts an unpunctuated block into bounded pieces without losing or reordering text", () => {
    const sentences = model("A normal sentence comes first.", table, "Text continues after the table.").sentences;
    expect(sentences[0].text).toBe("A normal sentence comes first."); expect(sentences.at(-1)!.text).toBe("Text continues after the table.");
    const pieces = sentences.slice(1, -1);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(piece.tokens.length).toBeLessThanOrEqual(MAX_SENTENCE_TOKENS); expect(piece.text.length).toBeLessThanOrEqual(MAX_SENTENCE_CHARS);
      expect(piece.units).toHaveLength(piece.text.length); expect(piece.paragraphText.slice(piece.paragraphStart, piece.paragraphStart + piece.text.length)).toBe(piece.text);
    }
    expect(pieces.map(piece => piece.text).join(" ")).toBe(table);
    expect(new Set(sentences.map(sentence => sentence.id)).size).toBe(sentences.length);
  });
  it("prefers clause punctuation over an arbitrary word gap", () => {
    const clause = (n: number) => `clause ${n} ` + "word ".repeat(28).trim();
    const text = Array.from({ length: 8 }, (_, n) => clause(n)).join(", ") + ".";
    const pieces = model(text).sentences;
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces.slice(0, -1)) expect(piece.text.endsWith(",")).toBe(true);
    for (const piece of pieces) expect(piece.text.startsWith("clause")).toBe(true);
  });
  it("cuts long text that has no spaces at word boundaries", () => {
    const text = "这是一个没有任何标点的超长段落内容".repeat(60);
    const pieces = model(text).sentences;
    expect(pieces.length).toBeGreaterThan(1); expect(pieces.map(piece => piece.text).join("")).toBe(text);
    for (const piece of pieces) expect(piece.tokens.length).toBeLessThanOrEqual(MAX_SENTENCE_TOKENS);
  });
  it("cuts a single unbroken run by length", () => {
    const run = "ACGT".repeat(1000), pieces = model(`Sequence ${run} ends here.`).sentences;
    expect(pieces.map(piece => piece.text).join("").replace(/\s/gu, "")).toBe(`Sequence${run}endshere.`);
    for (const piece of pieces) expect(piece.text.length).toBeLessThanOrEqual(MAX_SENTENCE_CHARS);
  });
  it("leaves ordinary long academic sentences whole", () => {
    const text = "For plots shaded by taller trees, the soil sensors recorded a steady drop in temperature during the afternoon (figs. S9 to S11), although the time between the first sign of shade and the lowest temperature varied from minutes to hours; this pattern, which we also found in gardens across the valley, suggests that the duration of direct sunlight and the amount of water in the upper soil both influence the daily cooling cycle.";
    expect(model(text).sentences.map(sentence => sentence.text)).toEqual([text]);
  });
  it("reads through the block instead of stopping with a budget error", async () => {
    const output = new Output(), sent: number[] = [];
    const document = model("A normal sentence comes first.", table, "Text continues after the table.");
    const engine = new Engine(output, { speech: async s => { sent.push(s.text.length); return { ...clip, granularity: "none" as const }; }, insight: async () => insight }, { translationEnabled: false });
    await engine.start(document, 0); await flush();
    for (let index = 1; index < document.sentences.length; index++) {
      output.ended(); await flush();
      expect(engine.state).toMatchObject({ status: "playing", index });
    }
    expect(Math.max(...sent)).toBeLessThanOrEqual(MAX_SENTENCE_CHARS); engine.stop();
  });
  it("plays an ordinary long sentence under the smallest preload budget", async () => {
    const output = new Output();
    const engine = new Engine(output, { speech: async () => ({ ...clip, granularity: "none" as const }), insight: async () => insight }, { translationEnabled: false, seconds: 10 });
    await engine.start(model("Word ".repeat(34).trim() + " end."), 0);
    expect(engine.state.status).toBe("playing"); expect(engine.state.error).toBeUndefined(); engine.stop();
  });
});
