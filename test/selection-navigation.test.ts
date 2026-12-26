// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { buildDocument } from "../src/document";
import { WordNavigation } from "../src/selection-navigation";
import type { Gloss } from "../src/types";

function navigation(text: string, initial: string, phrases = false, preferred?: string[], cached?: number[][]) {
  const model = buildDocument({ content: [{ content: [{ text }] }] }, "navigation");
  const sentence = model.sentences[0], start = sentence.text.indexOf(initial);
  if (start < 0) throw new Error("Initial span not found");
  const learned: Gloss[] | undefined = cached?.map(indices => ({
    tokenIds: indices.map(i => sentence.tokens[i].id), meaning: "example"
  }));
  const cursor = new WordNavigation(model, { sentence, start, end: start + initial.length }, phrases,
    preferred, s => s === sentence ? learned : undefined);
  return (direction: -1 | 1) => {
    const t = cursor.step(direction);
    if (t) expect(t.ids).toEqual(t.sentence.tokens.filter(w => w.start >= t.start && w.end <= t.end).map(w => w.id));
    return t && t.sentence.text.slice(t.start, t.end);
  };
}

describe("selection shortcuts", () => {
  const sample = "We take into account risks. We take into account costs.";
  it("walks the actual occurrence, skipping punctuation and stopping at document boundaries", () => {
    const step = navigation(sample, "We");
    expect(step(-1)).toBeUndefined();
    for (const word of ["take", "into", "account", "risks", "We", "take", "into", "account", "costs"]) expect(step(1)).toBe(word);
    expect(step(1)).toBeUndefined(); expect(step(-1)).toBe("account");
  });
  it("honors phrase mode and keeps the current group intact going either way", () => {
    const step = navigation(sample, "We", true);
    for (const word of ["take into account", "risks", "We", "take into account"]) expect(step(1)).toBe(word);
    expect(step(-1)).toBe("We"); expect(step(-1)).toBe("risks"); expect(step(-1)).toBe("take into account");
  });
  it("keeps phrase navigation after manually selecting a known expression in word mode", () => {
    const step = navigation(sample, "take into account");
    expect(step(1)).toBe("risks"); expect(step(-1)).toBe("take into account");
    expect(navigation(sample, "We take")(1)).toBe("into");
  });
  it("can move to a preferred term and a two-word expression in the next sentence", () => {
    const step = navigation("Watch the tracer plume. Take off. Return home.", "the", true, ["tracer plume"]);
    expect(step(1)).toBe("tracer plume"); expect(step(1)).toBe("Take off"); expect(step(1)).toBe("Return");
    expect(step(-1)).toBe("Take off");
  });
  it("uses cached, contiguous glosses without crossing punctuation, skipping words or overriding preferred terms", () => {
    const text = "We select amber quartz, green slate today.";
    expect(navigation(text, "select", true, [], [[2, 3]])(1)).toBe("amber quartz");
    expect(navigation(text, "select", true, [], [[2, 4]])(1)).toBe("amber");
    expect(navigation(text, "amber", true, [], [[3, 4]])(1)).toBe("quartz");
    expect(navigation(text, "select", true, ["amber quartz"], [[1, 2]])(1)).toBe("amber quartz");
    expect(navigation(text, "select", false, [], [[2, 3]])(1)).toBe("amber");
  });
});
