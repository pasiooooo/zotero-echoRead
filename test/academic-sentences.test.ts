// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { buildDocument, sentenceRanges, sourceSpans } from "../src/document";
import { mappedSelection, selectionKind } from "../src/selection-model";

const split = (text: string) => sentenceRanges(text).map(range => text.slice(range.start, range.end));
const academicSentences = [
  "For plots shaded by taller trees, the soil sensors recorded a steady drop in temperature during the afternoon (figs. S9 to S11), although the time between the first sign of shade and the lowest temperature varied from minutes to hours.",
  "The U.S. Geological Survey mapped the fault.",
  "U.S. Geological Survey researchers mapped the fault.",
  "J. Smith and R. A. Fisher studied the fault.",
  "J. Smith and R.A. Fisher studied the fault.",
  "R. A. Fisher disagreed with J. Smith.",
  "R.A. Fisher with J. Smith studied the fault.",
  "The experiment was conducted by J. Smith.",
  "The experiment was conducted with J. Smith.",
  "The model follows from J. Smith and R. A. Fisher.",
  "Sect. 3.2 describes the method.",
  "Sects. 3.2 and 4.1 describe the method.",
  "Suppl. Fig. 3 shows the data.",
  "See Suppl. Tab. IV for the data.",
  "App. A. describes the method.",
  "Apps. A and B describe the method.",
  "Eq. A2 describes the relation.",
  "Eqs. A2 and A3 describe the relation.",
  "Refs. 4 and 5 agree (cf. Tab. II).",
  "Kim et al. Disagreed with the proposed model.",
  "Smith et al. Reported different results.",
  "J. Smith et al. Reported different results.",
  "Wang and Kim et al. Reported different results.",
  "Garcia-Marquez et al. Reported different results.",
  "Dr. Smith reported the result.",
  "The deformation occurs, e.g. under increasing pressure.",
  "The ratio remains constant, i.e. independent of pressure."
];

describe("academic abbreviations preserve genuine sentence boundaries", () => {
  it.each(academicSentences)("keeps this academic sentence whole: %s", sentence => {
    expect(split(`${sentence} The next result differs.`)).toEqual([sentence, "The next result differs."]);
  });

  it.each([
    ["Wang et al.", "The result differs."],
    ["The pH was 7.4.", "The reaction continued."],
    ["The sample contains vitamin C.", "The control differs."],
    ["The sample contains vitamin C.", "Results confirm the finding."],
    ["The material contains component B.", "Differences are significant."],
    ["Eq. A.", "Results confirm the finding."],
    ["App. A.", "Additional data are available."],
    ["Fig. A.", "Measurements differ."],
    ["The event began at 5 a.m.", "The next day was quiet."],
    ["The event ended at 5 p.m.", "This result differs."],
    ["The fluid enters the U.S.", "It returns later."],
    ["The samples came from the U.S.", "Results confirm the finding."],
    ["The study was conducted in the U.S.", "Measurements differ."],
    ["Samples are labelled A.", "Next we repeat the experiment."],
    ["We discuss Fig. A.", "The control differs."],
    ["The result agrees (see Fig. 3).", "Further work is required."],
    ["A measured value is 3.", "Another measurement differs."],
    ["Wang et al.", "Indeed, the result differs."],
    ["Wang et al.", "Based on those results, we repeat the experiment."],
    ["Previous results were reported by Wang et al.", "Increased pressure led to fracture."],
    ["The method follows Smith et al.", "Reduced noise improves precision."],
    ["The dataset was compiled by Kim et al.", "Observed rates exceeded estimates."],
    ["The small sample was red.", "The large sample was blue."]
  ])("retains the native boundary between %s and %s", (first, second) => {
    expect(split(`${first} ${second}`)).toEqual([first, second]);
  });

  it("keeps Chinese punctuation and mixed-language decimals independent of English initials", () => {
    expect(split("该值为 7.4。反应继续！还有问题吗？没有。"))
      .toEqual(["该值为 7.4。", "反应继续！", "还有问题吗？", "没有。"]);
  });

  it("keeps independent ranges and source text when one segmenter is reused", () => {
    const first = "  U.S. Geological Survey mapped the fault.  The result differs.  ";
    const ranges = sentenceRanges(first);
    expect(split("J. Smith reported it. It was repeated.")).toEqual(["J. Smith reported it.", "It was repeated."]);
    expect(ranges.map(range => first.slice(range.start, range.end)))
      .toEqual(["U.S. Geological Survey mapped the fault.", "The result differs."]);
    expect(sentenceRanges(" \n\t ")).toEqual([]);
  });
});

describe("selection and playback share academic boundaries and source identities", () => {
  it.each([
    "U.S. Geological Survey researchers mapped the fault.",
    "J. Smith and R. A. Fisher studied the fault.",
    "Sect. 3.2 describes the method.",
    "Suppl. Fig. 3 shows the data.",
    "App. A. describes the method.",
    "Kim et al. Disagreed with the proposed model."
  ])("classifies a complete academic sentence as a sentence before canonical mapping: %s", text => {
    expect(selectionKind(text, [])).toBe("sentence");
    expect(selectionKind(`${text} The next result differs.`, [])).toBe("paragraph");
  });

  it("preserves exact original offsets across text nodes and distinguishes repeated initials", () => {
    const parts = ["J. Smith and ", "R. A. Fisher studied the fault. ", "J. Smith reported different results."];
    const nodes = parts.map(text => ({ text })), document = buildDocument({ content: [{ content: nodes }] }, "academic-source");
    expect(document.sentences.map(sentence => sentence.text)).toEqual([
      "J. Smith and R. A. Fisher studied the fault.", "J. Smith reported different results."
    ]);
    expect(document.sentences[0].paragraphText).toBe(parts.join(""));
    expect(nodes.map(node => node.text)).toEqual(parts);
    for (const sentence of document.sentences) {
      expect(sourceSpans(sentence).map(span => span.node.text!.slice(span.start, span.end)).join("")).toBe(sentence.text);
      expect(sentence.tokens.every(token => sentence.text.slice(token.start, token.end) === token.text)).toBe(true);
    }
    const firstName = document.sentences[0].tokens.find(token => token.text === "Smith")!;
    const secondName = document.sentences[1].tokens.find(token => token.text === "Smith")!;
    expect(firstName.id).not.toBe(secondName.id);
    expect(sourceSpans(document.sentences[0], [firstName.id])).toMatchObject([{ ref: [0, 0], start: 3, end: 8 }]);
    expect(sourceSpans(document.sentences[1], [secondName.id])).toMatchObject([{ ref: [0, 2], start: 3, end: 8 }]);
    const selected = mappedSelection(document, [{ start: [0, 0, 0], end: [0, 1, parts[1].trimEnd().length] }], document.sentences[0].text)!;
    expect(selected.kind).toBe("sentence");
    expect(selected.fragments).toEqual([{ sentence: document.sentences[0], start: 0, end: document.sentences[0].text.length }]);
  });
});
