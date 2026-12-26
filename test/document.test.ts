import { describe, expect, it, vi } from "vitest";
import { buildDocument, sourceSpans } from "../src/document";
import { SourceUnits, SourceUnitsBuilder } from "../src/source-units";
import { mappedSelection, selectionSpeechSentence, sourceCandidateIndices } from "../src/selection-model";

const block = (text: string, extra = {}) => ({ type: "paragraph", content: [{ text }], ...extra });

describe("one canonical sentence/token model", () => {
  it("keeps repeated words distinct and retains the full paragraph context", () => {
    const model = buildDocument({ content: [block("The rock is strong. The rock fractures.")] }, "doc");
    expect(model.sentences).toHaveLength(2);
    const sentence = model.sentences[1];
    expect(sentence.paragraphText).toBe("The rock is strong. The rock fractures.");
    const rock = sentence.tokens.find(t => t.text === "rock")!;
    expect(sourceSpans(sentence, [rock.id])).toMatchObject([{ ref: [0, 0], start: 24, end: 28 }]);
    expect(rock.id).not.toBe(model.sentences[0].tokens.find(t => t.text === "rock")!.id);
  });

  it("joins only reciprocal paragraph chains without mutating the source", () => {
    const structure = { content: [
      block("The sample deforms under", { nextPart: [2] }),
      block("Page header", { flowClass: "excluded" }),
      block("loading. This is the result.", { previousPart: [0] })
    ] };
    const before = JSON.stringify(structure);
    const model = buildDocument(structure, "doc");
    expect(model.sentences[0].text).toBe("The sample deforms under loading.");
    expect(sourceSpans(model.sentences[0]).map(s => s.ref)).toEqual([[0, 0], [2, 0]]);
    expect(JSON.stringify(structure)).toBe(before);
  });

  it("maps compatibility ligatures back to one source glyph", () => {
    const sentence = buildDocument({ content: [block("A ﬁne result.")] }, "doc").sentences[0];
    expect(sentence.text).toBe("A fine result.");
    expect(sourceSpans(sentence, [sentence.tokens[1].id])).toMatchObject([{ start: 2, end: 5 }]);
  });

  it("removes soft/line-break hyphens but preserves semantic hyphens", () => {
    const sentence = buildDocument({ content: [block("A micro-\nscopic and well-known re\u00adsult.")] }, "doc").sentences[0];
    expect(sentence.text).toBe("A microscopic and well-known result.");
    expect(sourceSpans(sentence).every(s => s.end > s.start)).toBe(true);
  });

  it("keeps supplementary figure ranges and open parentheses inside one sentence", () => {
    const text = "Earlier sentence. For plots shaded by taller trees, the soil sensors recorded a steady drop in temperature during the afternoon (figs. S9 to S11), although the time between the first sign of shade and the lowest temperature varied from minutes to hours. See Eqs. A2 and A3. Refs. 4 and 5 agree (cf. Tab. II). Done.";
    expect(buildDocument({ content: [block(text)] }, "doc").sentences.map(s => s.text)).toEqual([
      "Earlier sentence.",
      "For plots shaded by taller trees, the soil sensors recorded a steady drop in temperature during the afternoon (figs. S9 to S11), although the time between the first sign of shade and the lowest temperature varied from minutes to hours.",
      "See Eqs. A2 and A3.", "Refs. 4 and 5 agree (cf. Tab. II).", "Done."
    ]);
  });
  it("still splits ordinary sentences after a closed parenthesis or a capitalized word", () => {
    const text = "The fault slipped (Fig. 2). The next event followed. Results are shown in Fig. 3. Strain then increased.";
    expect(buildDocument({ content: [block(text)] }, "doc").sentences.map(s => s.text)).toEqual([
      "The fault slipped (Fig. 2).", "The next event followed.", "Results are shown in Fig. 3.", "Strain then increased."
    ]);
  });
  it("does not split academic abbreviations into false sentences", () => {
    const model = buildDocument({ content: [block("Fig. 2 shows it. Smith et al. report this, e.g. under loading. It works.")] }, "doc");
    expect(model.sentences.map(s => s.text)).toEqual([
      "Fig. 2 shows it.", "Smith et al. report this, e.g. under loading.", "It works."
    ]);
  });

  it("rejects broken/cyclic links and excludes nested excluded content", () => {
    const structure = { content: [
      block("First part", { nextPart: [0], previousPart: [0] }),
      { flowClass: "excluded", content: [block("Private header text.")] },
      block("Second sentence.")
    ] };
    const model = buildDocument(structure, "doc");
    expect(model.sentences.map(s => s.text)).toEqual(["First part", "Second sentence."]);
    expect(model.sentences[0].contextComplete).toBe(false);
  });
});

describe("typed UTF-16 source storage", () => {
  it("retains twelve bytes per normalized unit and one source entry per text node", () => {
    const text = "First sentence. " + "many ".repeat(100) + "ends.", model = buildDocument({ content: [block(text)] }, "typed");
    for (const sentence of model.sentences) {
      expect(sentence.units).toBeInstanceOf(SourceUnits);
      expect(Array.isArray(sentence.units)).toBe(false);
      expect(sentence.units.byteLength).toBe(sentence.text.length * 12);
      expect(sentence.units.sourceCount).toBe(1);
      expect(sentence.units.sourceAt(0)).toBe(model.sentences[0].units.sourceAt(0));
    }
    expect(Object.isFrozen(model.sentences[0].units.sourceAt(0)?.ref)).toBe(true);
  });
  it("preserves both halves of surrogate pairs, NFKC expansion and source output isolation", () => {
    const sentence = buildDocument({ content: [block("X🙂 ﬃ 𝒜 ①.")] }, "unicode").sentences[0];
    expect(sentence.text).toBe("X🙂 ffi A 1.");
    expect(sentence.units.at(1)).toMatchObject({ start: 1, end: 3 });
    expect(sentence.units.at(2)).toMatchObject({ start: 1, end: 3 });
    expect([4, 5, 6].map(index => sentence.units.at(index))).toEqual(Array(3).fill(sentence.units.at(4)));
    expect(sentence.units.at(4)).toMatchObject({ start: 4, end: 5 });
    expect(sentence.units.at(8)).toMatchObject({ start: 6, end: 8 });
    const detached = sentence.units.at(4)!; detached.ref[0] = 90; detached.end = 90;
    expect(sentence.units.at(4)).toMatchObject({ ref: [0, 0], start: 4, end: 5 });
    expect(sentence.units.at(sentence.units.length)).toBeNull();
    expect(sentence.units.slice(-2).at(-1)).toEqual(sentence.units.at(-1));
  });
  it("preserves removed hyphens, collapsed whitespace and unmapped cross-node separators", () => {
    const text = "  inter-\nnational\t \twell-known\u00ad\u200b ";
    const model = buildDocument({ content: [block(text, { nextPart: [1] }), block("tail.", { previousPart: [0] })] }, "normalization");
    const sentence = model.sentences[0];
    expect(sentence.text).toBe("international well-known tail.");
    expect(sentence.units.at(5)).toMatchObject({ start: 9, end: 10 });
    expect(sentence.units.at(13)).toMatchObject({ start: 17, end: 18 });
    expect(sourceSpans(sentence)).toMatchObject([{ ref: [0, 0], start: 2, end: 7 }, { ref: [0, 0], start: 9, end: 18 },
      { ref: [0, 0], start: 20, end: 30 }, { ref: [0, 0], start: 32, end: 33 }, { ref: [1, 0], start: 0, end: 5 }]);
    const joined = buildDocument({ content: [block("join", { nextPart: [1] }), block("words.", { previousPart: [0] })] }, "join").sentences[0];
    expect(joined.units.at(4)).toBeNull(); expect(joined.units.at(5)).toMatchObject({ ref: [1, 0], start: 0 });
  });
  it("reads typed source columns in mapping and highlighting without materializing per-unit spans", () => {
    const model = buildDocument({ content: [block("Canonical text remains unchanged.")] }, "canonical"), sentence = model.sentences[0];
    const accessor = vi.spyOn(sentence.units, "at").mockImplementation(() => { throw new Error("per-character SourceSpan allocation"); });
    const range = { start: [0, 0, 10], end: [0, 0, 14] };
    expect(sourceCandidateIndices(model, [range])).toEqual([0]);
    const selection = mappedSelection(model, [range], "text")!;
    expect(selection.fragments[0].sentence).toBe(sentence);
    const selected = selectionSpeechSentence(selection);
    expect(sourceSpans(selected)).toMatchObject([{ ref: [0, 0], start: 10, end: 14 }]);
    expect(sourceSpans(sentence, [sentence.tokens[1].id])).toMatchObject([{ start: 10, end: 14 }]);
    expect(accessor).not.toHaveBeenCalled();
  });
  it("keeps source offsets across builder growth, deletion and slicing", () => {
    const node = { text: "x".repeat(250) }, builder = new SourceUnitsBuilder(1), id = builder.addSource(node, [9, 2]);
    for (let index = 0; index < 250; index++) builder.append(id, index, index + 1);
    builder.pop(); builder.append(); const units = builder.finish();
    expect(units.length).toBe(250); expect(units.at(248)).toMatchObject({ start: 248, end: 249 });
    expect(units.at(249)).toBeNull(); expect(units.slice(3, 7).at(0)).toMatchObject({ start: 3, end: 4 });
  });
});
