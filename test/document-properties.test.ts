// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it, vi } from "vitest";
import { fc, cases } from "./properties";
import { buildDocument, MAX_SENTENCE_CHARS, MAX_SENTENCE_TOKENS, sentenceRanges, sourceSpans } from "../src/document";
import { mappedSelection, selectionKind, sourceCandidateIndices } from "../src/selection-model";
import { contextualWindow } from "../src/translation";
import { ZoteroAdapter } from "../src/zotero-adapter";

const block = (text: string, links = {}) => ({ content: [{ text }], ...links });
const count = fc.integer({ min: 1, max: 900 });
const sample = fc.array(fc.constantFrom("ﬁ", "𝒜", "👩‍🚀", "α", "测", "a-\nb", "a", "  ", "!", "\u00ad", "①", "\t"), { maxLength: 30 })
  .map(words => "Start " + words.join("") + " end. Next sentence.");
const cmp = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
};

it("case-source-mapping / case-request-limits — native candidates agree with exhaustive UTF-16 bounds, including reordered chains", () => {
  fc.assert(fc.property(fc.array(sample, { minLength: 2, maxLength: 12 }), fc.boolean(),
    fc.array(fc.tuple(fc.nat(100), fc.nat(100), fc.nat(100), fc.nat(100)), { maxLength: 10 }), (texts, reversed, queries) => {
      const last = texts.length - 1;
      const content = texts.map((text, i) => block(text, !reversed ? {} : i === last ? { nextPart: [0] } : i === 0 ? { previousPart: [last] } : {}));
      const model = buildDocument({ content }, "p");
      const ranges = queries.map(([a, b, c, d]) => {
        const [start, end] = [[a % texts.length, 0, b], [c % texts.length, 0, d]].sort(cmp);
        return { start, end };
      });
      const expected = model.sentences.flatMap(({ units }, i) => {
        const points = Array.from({ length: units.length }, (_, j) => units.at(j)).filter(p => !!p);
        return ranges.some(r => points.some(p => cmp([...p.ref, p.end], r.start) > 0)
          && points.some(p => cmp([...p.ref, p.start], r.end) < 0)) ? [i] : [];
      });
      expect(sourceCandidateIndices(model, ranges)).toEqual(expected);
      expect(sourceCandidateIndices(model, [...ranges].reverse())).toEqual(expected);
    }), cases(150));
});

it("ordered single-range lookup reads at most logarithmically many sentence edges plus the matches", () => {
  fc.assert(fc.property(count, fc.nat(), (n, offset) => {
    const model = buildDocument({ content: Array.from({ length: n }, () => block("One short sentence.")) }, "index");
    const i = offset % n;
    let reads = 0;
    model.sentences = new Proxy(model.sentences, { get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    } });
    expect(sourceCandidateIndices(model, [{ start: [i, 0, 2], end: [i, 0, 4] }])).toEqual([i]);
    expect(reads).toBeLessThanOrEqual(Math.ceil(Math.log2(n + 1)) + 2);
  }), cases(20));
});

it("1.4.4/3 1.4.2/1 case-figure-labels / case-request-limits — labels and initials stay attached but the next ordinary sentence does not", () => {
  fc.assert(fc.property(fc.constantFrom("Fig.", "figs.", "Sect.", "Eqs.", "Suppl. Fig.", "Tab.", "App."),
    fc.constantFrom("S", "A", "B", ""), count, fc.boolean(), (label, letter, n, parenthesis) => {
      const ref = label + " " + letter + n;
      const sentence = "J. Smith measured strain " + (parenthesis ? "(see " + ref + ")" : "in " + ref) + " under load.";
      const text = sentence + " The value was " + n + ".4.";
      expect(sentenceRanges(text).map(r => text.slice(r.start, r.end))).toEqual([sentence, "The value was " + n + ".4."]);
      expect(selectionKind(sentence, [])).toBe("sentence");
    }), cases());
});

it("1.4.3/2 case-translation-resilience — unpunctuated text conserves content, token identities and context under both hard limits", () => {
  fc.assert(fc.property(count, fc.constantFrom("word ", "a, ", "a; ", "岩", "🙂", "x", "𐐀 ", "🪨; "), fc.nat(1900), (n, unit, limit) => {
    const text = "Alpha " + unit.repeat(n) + " omega";
    const { sentences } = buildDocument({ content: [block(text)] }, "long");
    expect(sentences.map(s => s.text).join("").replaceAll(" ", "")).toBe(text.replaceAll(" ", ""));
    const ids = new Set<string>();
    for (const s of sentences) {
      expect(s.text.length <= MAX_SENTENCE_CHARS && s.tokens.length <= MAX_SENTENCE_TOKENS).toBe(true);
      expect(s.units.length).toBe(s.text.length);
      expect(!/[\ud800-\udfff]/u.test(s.text)).toBe(true);
      const window = contextualWindow(s, limit);
      expect(window.text.length).toBeLessThanOrEqual(Math.max(limit, s.text.length));
      expect(window.text.slice(s.paragraphStart - window.start, s.paragraphStart - window.start + s.text.length)).toBe(s.text);
      for (const token of s.tokens) {
        if (ids.has(token.id) || s.text.slice(token.start, token.end) !== token.text) throw Error("Token identity mismatch");
        ids.add(token.id);
      }
    }
  }), cases(100));
});

it("1.3.1/7 a repeated selection maps by position in either direction, with no guess on an ambiguous block", () => {
  fc.assert(fc.property(fc.integer({ min: 2, max: 32 }), fc.nat(), (n, at) => {
    const text = "term ".repeat(n) + "end.", model = buildDocument({ content: [block(text)] }, "repeat");
    const i = (at % n) * 5;
    for (const [a, b] of [[i, i + 4], [i + 4, i]]) {
      const selection = mappedSelection(model, [{ start: [0, 0, a], end: [0, 0, b] }], "term")!;
      expect(selection.fragments.map(f => [f.start, f.end])).toEqual([[i, i + 4]]);
    }
    expect(mappedSelection(model, [{ start: [0, 0, 0], end: [0, 0, text.length] }], "term")!.fragments).toEqual([]);
  }), cases());
});

it("1.5.0/2 no token IDs and an empty token list never share a PDF position cache entry", () => {
  vi.stubGlobal("Cu", { waiveXrays: (v: unknown) => v, cloneInto: (v: unknown) => v });
  try {
    fc.assert(fc.property(fc.array(fc.boolean(), { minLength: 2, maxLength: 15 }), sequence => {
      const adapter = new ZoteroAdapter({ _iframeWindow: {} });
      Object.assign(adapter, { sdt: { mapper: { textNodeSpansToSourcePosition: () => ({ pageIndex: 0, rects: [[1, 2, 3, 4]] }) } } });
      const sentence = buildDocument({ content: [block("Test.")] }, "empty").sentences[0];
      for (const empty of sequence) expect(adapter.positions(sentence, empty ? [] : undefined)).toHaveLength(empty ? 0 : 1);
    }), cases());
  } finally { vi.unstubAllGlobals(); }
});

it("sharing paragraph layouts preserves independent source paths and exact ICU offsets", () => {
  const intl = new Intl.Segmenter("en", { granularity: "word" });
  const word = fc.stringMatching(/^[a-zA-Z0-9]{1,12}$/);
  fc.assert(fc.property(fc.array(word, { minLength: 1, maxLength: 40 }), fc.constantFrom(".", "!", "?", ""), (pieces, mark) => {
    const text = pieces.join(" ") + mark;
    const expected = [...intl.segment(text)].filter(s => s.isWordLike);
    const content = [block(text), block(text), block("Some other sentence."), block(text)];
    const model = buildDocument({ content }, "same");
    for (const i of [0, 1, 3]) {
      const s = model.sentences[i];
      const copy = { ...s };
      expect(copy.tokens).toBe(s.tokens);
      expect(copy.tokens).toEqual(expected.map(({ segment, index }, n) => ({
        id: s.id + ":w" + n, text: segment, start: index, end: index + segment.length
      })));
      expect(s.units.at(0)!.node).toBe(content[i].content[0]);
      expect(s.units.at(-1)).toMatchObject({ ref: [i, 0], end: text.length });
    }
    expect(model.sentences[0].tokens).not.toBe(model.sentences[1].tokens);
  }), cases(80));
});

it("slicing shared UTF-16 storage never exposes neighboring sentence offsets", () => {
  const edge = fc.oneof(fc.integer({ min: -12, max: 18 }), fc.constantFrom(-0.5, NaN, Infinity, -Infinity, 0.5));
  fc.assert(fc.property(edge, edge, fc.boolean(), (start, end, complex) => {
    const body = complex ? "One ﬁeld." : "One field.";
    const { units } = buildDocument({ content: [block("Before. " + body + " After.")] }, "s").sentences[1];
    const expected = Array.from({ length: units.length }, (_, i) => units.at(i)).slice(start, end);
    const view = units.slice(start, end);
    expect(view.startAt(-1)).toBeUndefined();
    expect(view.endAt(view.length)).toBeUndefined();
    const visited: number[] = [];
    view.forEachSource((_node, _start, _end, i) => visited.push(i), -1, view.length + 1);
    expect(visited).toEqual(expected.map((_, i) => i));
    expect(Array.from({ length: view.length }, (_, i) => view.at(i))).toEqual(expected);
  }), cases(100));
});

it("1.5.0/4 0.2.1/2 case-ctrl-click / case-reader-lifecycle — a linked sentence remains reachable on every continuation page", () => {
  fc.assert(fc.property(fc.integer({ min: 2, max: 8 }), fc.nat(), (pages, offset) => {
    const content = [block("Intro.")];
    for (let i = 1; i <= pages; i++) content.push(block(i === pages ? "end." : "linked", {
      ...(i > 1 ? { previousPart: [i - 1] } : {}), ...(i < pages ? { nextPart: [i + 1] } : {})
    }));
    const model = buildDocument({ content }, "pages"), adapter = new ZoteroAdapter({});
    const page = 2 + offset % (pages - 1);
    Object.assign(adapter, {
      model, view: {}, blockPages: new Map(content.map((_, i) => [i, new Set([i])])),
      window: { innerWidth: 100, innerHeight: 100, PDFViewerApplication: {
        pdfViewer: { _getVisiblePages: () => ({ views: [{ id: page + 1 }] }) }
      } },
      positions: (s: unknown) => s === model.sentences[1] ? [{ left: 1, right: 5, top: 1, bottom: 5 }] : [],
      screenRects: (boxes: unknown) => boxes
    });
    expect(adapter.startIndex()).toBe(1);
    expect(adapter.indexAtPoint(3, 3)).toBe(1);
  }), cases(25));
});

it("1.4.4/2 — long punctuation tails and paired surrogates preserve all offsets within the speech limit", () => {
  fc.assert(fc.property(fc.constantFrom("🪨", "—", ";", "🎧", "－", "；", "、"), fc.integer({ min: 1200, max: 3500 }),
    (symbol, length) => {
      const raw = "Read " + symbol.repeat(length);
      const model = buildDocument({ content: [block(raw)] }, "tail");
      expect(model.sentences.map(s => s.text).join("").replaceAll(" ", "")).toBe(raw.normalize("NFKC").replaceAll(" ", ""));
      for (const s of model.sentences) {
        expect(s.text.length).toBeLessThanOrEqual(MAX_SENTENCE_CHARS);
        expect(s.text).not.toMatch(/[\ud800-\udfff]/u);
        const a = s.units.at(0)!, b = s.units.at(-1)!;
        expect(raw.slice(a.start, b.end).normalize("NFKC")).toBe(s.text);
      }
    }), cases(18));
});

it("plain and padded academic text agrees with ICU on every unambiguous sentence edge", () => {
  const intl = new Intl.Segmenter("en", { granularity: "sentence" });
  fc.assert(fc.property(fc.array(fc.tuple(fc.constantFrom("Several", "These", "Wang", "Important"),
    fc.stringMatching(/^[a-z0-9]{1,11}$/), fc.constantFrom(".", "?", "!")), { minLength: 1, maxLength: 15 }),
    fc.constantFrom("", "\n", "  ", "\t "), (parts, pad) => {
      const text = parts.map(([noun, tail, end]) => noun + " show " + tail + end).join(" ");
      const model = buildDocument({ content: [block(pad + text + pad)] }, "padded");
      expect(model.sentences.map(s => [s.text, s.units.at(0)!.start])).toEqual(
        [...intl.segment(text)].map(part => [part.segment.trim(), part.index + pad.length]));
    }), cases(120));
});

it("linear source mapping agrees with character-by-character normalization and adjacent token merging", () => {
  fc.assert(fc.property(fc.array(fc.constantFrom("测试", "岩石", "数据", "alpha", "β", "移動", " ", "A", "-", ",", "15", "ϕ"),
    { minLength: 1, maxLength: 25 }), fc.nat(), fc.nat(), (words, a, b) => {
    const text = ("Rocks " + words.join("") + " shift.").replace(/ +/gu, " ").normalize("NFKC");
    const fast = buildDocument({ content: [block(text)] }, "linear");
    // An empty second node forces the full normalization path while preserving all text positions.
    const reference = buildDocument({ content: [{ content: [{ text }, { text: "" }] }] }, "linear");
    const s = fast.sentences[0], t = reference.sentences[0];
    expect(s.units.linear).toBe(true);
    expect(t.units.linear).toBe(false);
    expect(s.tokens).toEqual(t.tokens);
    const ids = s.tokens.filter((_, i) => (i + a) % 3 !== 0).map(token => token.id);
    expect(sourceSpans(s, ids)).toEqual(sourceSpans(t, ids));
    const x = a % text.length, y = b % text.length, range = { start: [0, 0, Math.min(x, y)], end: [0, 0, Math.max(x, y) + 1] };
    const native = text.slice(range.start[2], range.end[2]);
    const summarize = (model: typeof fast) => mappedSelection(model, [range], native)?.fragments.map(f => [f.start, f.end]);
    expect(summarize(fast)).toEqual(summarize(reference));
  }), cases(150));
});

it("1.5.0/4 — splitting a PDF node inside a surrogate pair never reads past either UTF-16 source", () => {
  fc.assert(fc.property(fc.constantFrom("𝒜", "🙂", "𝑎", "𝟝", "𠀀"), fc.nat(50), fc.nat(50), (glyph, a, b) => {
    const prefix = "First " + "A ".repeat(a), suffix = " β".repeat(b) + " end.";
    const text = prefix + glyph + suffix, boundary = prefix.length + 1;
    const parts = [{ text: text.slice(0, boundary) }, { text: text.slice(boundary) }];
    const model = buildDocument({ content: [{ content: parts }] }, "split");
    expect(model.sentences.map(s => s.text).join(" ")).toBe(text);
    const spans = model.sentences.flatMap(s => sourceSpans(s));
    expect(spans.map(({ start, end, ref }) => [start, end, ref[1]])).toEqual([[0, boundary, 0], [0, text.length - boundary, 1]]);
    expect(spans.map(span => span.node.text!.slice(span.start, span.end)).join("")).toBe(text);
  }), cases(90));
});
