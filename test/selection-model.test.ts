import { describe, expect, it } from "vitest";
import { buildDocument } from "../src/document";
import { completeAnalysisSelection, fragmentSentence, mappedSelection, normalizeSelectionText } from "../src/selection-model";

const model = buildDocument({ content: [{ content: [{ text: "The model works well. However, it needs more data." }] },
  { content: [{ text: "Another paragraph follows." }] }] }, "selection-test");

describe("native source selection mapping", () => {
  it("ignores first and last partial sentences without dropping an enclosed complete sentence", () => {
    const all = buildDocument({ content: [{ content: [{ text: "First sentence ends. Middle sentence is complete. Last sentence begins here." }] }] }, "edges");
    const fragments = all.sentences.map((sentence, index) => ({ sentence, start: index === 0 ? 6 : 0, end: index === 2 ? 13 : sentence.text.length }));
    const selected = { text: fragments.map(f => f.sentence.text.slice(f.start, f.end)).join(" "), kind: "paragraph" as const, fragments };
    expect(completeAnalysisSelection(selected)).toEqual({ text: all.sentences[1].text, sentences: [all.sentences[1].text], skippedFragments: 2 });
  });
  it("does not treat a partial sentence ending in a period as complete or guess unmapped boundaries", () => {
    const sentence = model.sentences[1];
    expect(completeAnalysisSelection({ text: sentence.text.slice(9), kind: "sentence", fragments: [{ sentence, start: 9, end: sentence.text.length }] }).sentences).toEqual([]);
    expect(completeAnalysisSelection({ text: sentence.text, kind: "sentence", fragments: [] }).unavailable).toContain("边界");
  });
  it("maps a word to its precise source offsets and contextual fragment", () => {
    const selected = mappedSelection(model, [{ start: [0, 0, 4], end: [0, 0, 9] }], "model")!;
    expect(selected.kind).toBe("word"); expect(selected.fragments).toHaveLength(1);
    expect(selected.fragments[0]).toEqual({ sentence: model.sentences[0], start: 4, end: 9 });
    const fragment = fragmentSentence(selected.fragments[0]);
    expect(fragment.text).toBe("model"); expect(fragment.paragraphStart).toBe(4);
    expect(fragment.paragraphText).toBe(model.sentences[0].paragraphText);
    expect(fragment.tokens[0].text).toBe("model");
  });
  it("recognizes a whole sentence without requiring its final punctuation", () => {
    const selected = mappedSelection(model, [{ start: [0, 0, 0], end: [0, 0, 20] }], "The model works well")!;
    expect(selected.kind).toBe("sentence");
    expect(fragmentSentence(selected.fragments[0])).toBe(model.sentences[0]);
  });
  it("maps backward and multi-page ranges in document order for warming", () => {
    const selected = mappedSelection(model, [{ start: [1, 0, 26], end: [1, 0, 0] }, { start: [0, 0, 0], end: [0, 0, 49] }],
      "The model works well. However, it needs more data.\nAnother paragraph follows.")!;
    expect(selected.kind).toBe("paragraph");
    expect(selected.fragments.map(f => f.sentence.id)).toEqual(model.sentences.map(s => s.id));
    expect(selected.fragments.map(fragmentSentence)).toEqual(model.sentences);
  });
  it("refines a coarse mapper hit within its candidate sentence", () => {
    const selected = mappedSelection(model, [{ start: [0, 0, 0], end: [0, 0, 21] }], "model")!;
    expect(selected.text).toBe("model"); expect(selected.fragments[0].start).toBe(4);
    expect(selected.fragments[0].end).toBe(9);
  });
  it("does not prewarm a guessed occurrence when repeated text is ambiguous", () => {
    const repeated = buildDocument({ content: [{ content: [{ text: "One model compares another model." }] }] }, "repeated");
    const selected = mappedSelection(repeated, [{ start: [0, 0, 0], end: [0, 0, 33] }], "model")!;
    expect(selected.text).toBe("model"); expect(selected.fragments).toEqual([]);
  });
  it("keeps unmappable text translatable without falsely claiming a cache match", () => {
    const selected = mappedSelection(model, [], "A separate selected sentence.")!;
    expect(selected.kind).toBe("sentence"); expect(selected.fragments).toEqual([]);
    expect(mappedSelection(model, [], " . ")).toBeUndefined();
  });
  it("normalizes PDF whitespace, ligatures and line-wrapped hyphenation", () => {
    expect(normalizeSelectionText("  A ﬁne inter-\nnational model\u00ad. ")).toBe("A fine international model.");
  });
});
