import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDocument, MAX_SENTENCE_CHARS, sourceSpans } from "../src/document";
import { Engine, type AudioOutput } from "../src/engine";
import { mappedSelection, sourceCandidateIndices } from "../src/selection-model";
import { ZoteroAdapter } from "../src/zotero-adapter";
import type { DocumentModel, SentenceInsight, SpeechClip } from "../src/types";

const block = (text: string, links = {}) => ({ content: [{ text }], ...links });
const document = (...texts: string[]) => buildDocument({ content: texts.map(text => block(text)) }, "performance");
const flush = async () => { for (let n = 0; n < 70; n++) await Promise.resolve(); };
const translated: SentenceInsight = { translation: "译文", glosses: [], contextTruncated: false };
const clip: SpeechClip = { audio: new Blob(["synthetic"]), duration: 4, timings: [] };
const engines: Engine[] = [];
class Output implements AudioOutput {
  currentTime = 0; ended = () => {}; error = (_message: string) => {};
  load = vi.fn(); play = vi.fn(async () => {}); pause = vi.fn();
  stop = vi.fn(() => { this.currentTime = 0; }); setRate = vi.fn();
}
const engine = (output: Output, ...args: ConstructorParameters<typeof Engine> extends [unknown, ...infer Rest] ? Rest : never) => {
  const result = new Engine(output, ...args); engines.push(result); return result;
};
afterEach(() => { engines.splice(0).forEach(value => value.stop()); vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Count actual source-unit reads without changing their contents or source identity. */
function counted(model: DocumentModel) {
  const reads = model.sentences.map(() => 0);
  model.sentences.forEach((sentence, index) => {
    const visit = sentence.units.forEachSource.bind(sentence.units);
    vi.spyOn(sentence.units, "forEachSource").mockImplementation((callback, start, end) =>
      visit((source, begin, finish, offset) => { reads[index]++; callback(source, begin, finish, offset); }, start, end));
  });
  return { model, reads };
}

describe("source bounds retain exact native offsets", () => {
  it.each([
    { spelling: "selected", linear: true },
    { spelling: "ﬁnal", linear: false }
  ])("maps $spelling text with exact offsets and scans only when normalization requires it", ({ spelling, linear }) => {
    const measured = counted(document(...Array.from({ length: 80 }, (_, n) => `Sentence ${n} has a ${spelling} word.`)));
    expect(measured.model.sentences.every(s => s.units.linear === linear)).toBe(true);
    const target = 67, range = { start: [target, 0, 0], end: [target, 0, 200] };
    expect(sourceCandidateIndices(measured.model, [range])).toEqual([target]);
    expect(measured.reads.every(reads => reads === 0)).toBe(true);
    for (let n = 0; n < 20; n++) {
      expect(sourceCandidateIndices(measured.model, [range])).toEqual([target]);
      const sentence = measured.model.sentences[target];
      const result = mappedSelection(measured.model, [range], sentence.text)!;
      expect(result.fragments[0].sentence).toBe(sentence);
      expect(result.fragments.map(f => [f.start, f.end])).toEqual([[0, sentence.text.length]]);
    }
    measured.reads.forEach((value, index) => expect(value).toBe(index === target && !linear
      ? measured.model.sentences[target].units.length * 20 : 0));
  });

  it("uses the replacement model's bounds instead of reusing the previous document's source paths", () => {
    const old = document("Old text has one sentence."), replacement = document("Header text.", "New target is here.");
    expect(sourceCandidateIndices(old, [{ start: [0, 0, 0], end: [0, 0, 100] }])).toEqual([0]);
    expect(sourceCandidateIndices(replacement, [{ start: [1, 0, 0], end: [1, 0, 100] }])).toEqual([1]);
    expect(mappedSelection(replacement, [{ start: [1, 0, 0], end: [1, 0, 100] }], "New target is here.")?.fragments[0].sentence)
      .toBe(replacement.sentences[1]);
  });

  it("maps reciprocal chains whose source order runs backward and selections spanning pages", () => {
    const model = buildDocument({ content: [block("resumes here.", { previousPart: [2] }), block("Unrelated sentence."),
      block("Linked content", { nextPart: [0] })] }, "reordered");
    expect(model.sentences.map(sentence => sentence.text)).toEqual(["Linked content resumes here.", "Unrelated sentence."]);
    const tail = mappedSelection(model, [{ start: [0, 0, 0], end: [0, 0, 7] }], "resumes")!;
    expect(tail.fragments[0]).toMatchObject({ sentence: model.sentences[0], start: 15, end: 22 });
    const whole = mappedSelection(model, [{ start: [2, 0, 14], end: [2, 0, 0] }, { start: [0, 0, 0], end: [0, 0, 13] }],
      "Linked content resumes here.")!;
    expect(whole.fragments).toHaveLength(1); expect(whole.fragments[0].sentence).toBe(model.sentences[0]);
  });

  it("preserves UTF-16 offsets for supplementary characters and expanded ligatures with independent output spans", () => {
    const model = document("𝒜 ﬁ ①."), sentence = model.sentences[0];
    expect(sentence.text).toBe("A fi 1.");
    expect(sourceSpans(sentence, [sentence.tokens[0].id])).toMatchObject([{ start: 0, end: 2 }]);
    expect(sourceSpans(sentence, [sentence.tokens[1].id])).toMatchObject([{ start: 3, end: 4 }]);
    const copied = sourceSpans(sentence, [sentence.tokens[1].id]); copied[0].ref[0] = 99; copied[0].end = 99;
    expect(sourceSpans(sentence, [sentence.tokens[1].id])).toMatchObject([{ ref: [0, 0], start: 3, end: 4 }]);
    const selected = mappedSelection(model, [{ start: [0, 0, 3], end: [0, 0, 4] }], "ﬁ")!;
    expect(selected.text).toBe("fi"); expect(selected.fragments[0]).toMatchObject({ start: 2, end: 4 });
  });

  it("locates repeated native selections through the adapter and rejects a gap after the source ends", () => {
    vi.stubGlobal("Cu", { waiveXrays: (value: unknown) => value, cloneInto: (value: unknown) => value });
    const model = document("First sentence. Second sentence."), adapter = new ZoteroAdapter({ _iframeWindow: {} });
    let offset = 19;
    Object.assign(adapter, { model, view: { getSelectionPosition: () => ({}) },
      sdt: { mapper: { sourceToSDTPosition: () => ({ start: [0, 0, offset] }) } } });
    for (let n = 0; n < 20; n++) expect(adapter.selectionIndex()).toBe(1);
    offset = model.sentences[1].paragraphText.length; expect(adapter.selectionIndex()).toBeUndefined();
    adapter.model = document("Replacement sentence."); offset = 2; expect(adapter.selectionIndex()).toBe(0);
  });

  it("bounds long symbol spans by UTF-16 length while preserving the source text surrounding them", () => {
    const text = "Start " + "🙂".repeat(900) + " end.", model = document(text);
    expect(model.sentences.length).toBeGreaterThan(1);
    for (const sentence of model.sentences) {
      expect(sentence.text.length).toBeLessThanOrEqual(MAX_SENTENCE_CHARS);
      expect(sentence.units.length).toBe(sentence.text.length);
      expect(/^[\udc00-\udfff]|[\ud800-\udbff]$/u.test(sentence.text)).toBe(false);
    }
    expect(model.sentences.map(sentence => sentence.text).join("").replace(/\s/gu, ""))
      .toBe(text.replace(/\s/gu, ""));
  });

  it("continues skipping whole punctuation-only source sentences", () => {
    expect(document("!?!", "🙂".repeat(900)).sentences).toEqual([]);
    expect(document("!?!", "Words remain readable.", "🙂".repeat(900)).sentences.map(sentence => sentence.text))
      .toEqual(["Words remain readable."]);
  });
});

describe("rolling preparation and translation failures", () => {
  it("does not run a queued retry if later speculative failures reach the failure limit", async () => {
    vi.useFakeTimers();
    const model = document(...Array.from({ length: 6 }, (_, n) => `Sentence ${n} works.`)), output = new Output();
    const rejectors = new Map<number, (error: Error) => void>(), indices: number[] = [];
    const value = engine(output, { speech: async () => clip, insight: sentence => {
      const index = model.sentences.indexOf(sentence); indices.push(index);
      if (!index) return Promise.reject(new Error("Current translation failed"));
      return new Promise<SentenceInsight>((_resolve, reject) => { rejectors.set(index, reject); });
    } }, { translationConcurrency: 3 });
    await value.start(model, 0); await flush();
    expect(value.state).toMatchObject({ status: "playing", insightError: "Current translation failed" });
    rejectors.get(1)!(new Error("Speculative one failed")); rejectors.get(2)!(new Error("Speculative two failed"));
    await flush(); await vi.advanceTimersByTimeAsync(3001);
    expect(indices.filter(index => index === 0)).toHaveLength(1);
    expect(value.state.status).toBe("playing");
  });

  it("retains the next long clip under a 10-second budget instead of repeatedly requesting it", async () => {
    const model = document("Word ".repeat(70).trim() + " end.", "Next sentence is long.", "Another sentence follows.", "Final sentence.");
    const output = new Output(), requests = new Map<string, number>();
    const value = engine(output, { speech: async sentence => {
      requests.set(sentence.id, (requests.get(sentence.id) || 0) + 1); return { ...clip, duration: 20 };
    }, insight: async () => translated }, { seconds: 10, translationEnabled: false });
    await value.start(model, 0); await flush();
    for (let index = 0; index < model.sentences.length; index++) {
      expect(value.state).toMatchObject({ status: "playing", index });
      for (let time = 1; time < 6; time++) { output.currentTime = time; value.tick(); await flush(); }
      output.ended(); await flush();
    }
    expect(value.state.status).toBe("complete");
    expect([...requests.values()]).toEqual(model.sentences.map(() => 1));
  });

  it("widens the rolling window at 2x and advances it across paragraph boundaries", async () => {
    const model = document(...Array.from({ length: 10 }, (_, n) => `Sample number ${n} alpha beta gamma delta epsilon zeta eta theta iota.`));
    const output = new Output(), calls: number[] = [];
    const value = engine(output, { speech: async sentence => { calls.push(model.sentences.indexOf(sentence));
      return { ...clip, duration: sentence.tokens.length / 2.7 }; }, insight: async () => translated }, { translationEnabled: false });
    await value.start(model, 0); await flush(); expect(calls).toEqual([0, 1]);
    value.setRate(2); output.currentTime = 0.5; value.tick(); await flush();
    expect(calls).toEqual([0, 1, 2, 3, 4]);
    output.ended(); await flush();
    expect(value.state).toMatchObject({ status: "playing", index: 1 }); expect(calls).toEqual([0, 1, 2, 3, 4, 5]);
    expect(new Set(model.sentences.slice(0, 6).map(sentence => sentence.paragraphId)).size).toBe(6);
  });

  it("ignores the old sentence's late glossary stream after advancing to the next sentence", async () => {
    const model = document("First sentence stays separate.", "Second sentence stays separate."), output = new Output();
    const progress = new Map<number, (value: SentenceInsight) => void>(), finish = new Map<number, (value: SentenceInsight) => void>();
    const value = engine(output, { speech: async () => clip, insight: (sentence, _signal, _attempts, onProgress) => {
      const index = model.sentences.indexOf(sentence); progress.set(index, onProgress!);
      onProgress!({ ...translated, translation: `译文 ${index}` });
      return new Promise<SentenceInsight>(resolve => { finish.set(index, resolve); });
    } });
    try {
      await value.start(model, 0); await flush(); expect(value.state.insight?.translation).toBe("译文 0");
      output.ended(); await flush(); expect(value.state).toMatchObject({ index: 1, insight: { translation: "译文 1" } });
      progress.get(0)!({ ...translated, translation: "旧译文和后续上下文", glosses: [{ tokenIds: [model.sentences[0].tokens[0].id], meaning: "旧词义" }] });
      await flush(); expect(value.state).toMatchObject({ status: "playing", index: 1, insight: { translation: "译文 1", glosses: [] } });
    } finally { finish.forEach(resolve => resolve(translated)); value.stop(); await flush(); }
  });
});
